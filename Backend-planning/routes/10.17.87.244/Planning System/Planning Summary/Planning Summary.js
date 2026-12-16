const express = require("express");
const router = express.Router();

const { pool_smart } = require("../../config");
const { verifyPlanner } = require("../Auth/Auth");
const { refreshPoCalendarFields } = require("../WorkingDayCalendar/workingCalendar");
const query = (text, params) => pool_smart.query(text, params);

/** Realtime change-poll interval: PLANNING_REALTIME_POLL_MS, default 2500, minimum 1000. */
const realtimePollMs = () => {
  const value = Number(process.env.PLANNING_REALTIME_POLL_MS);
  return Number.isFinite(value) && value > 0 ? Math.max(1000, value) : 2500;
};

// ป้องกัน Browser หรือ Proxy จำค่าเก่าเวลาดึงข้อมูลผ่าน AJAX
const setNoCache = (res) => {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  });
};

// Serializes writers of planning.planning_summary: these routes and smartfactory planning_summary.py,
// which rebuilds the whole table every 5 minutes (its SUMMARY_WRITE_LOCK_KEY). Keep both the same.
// 0x504C4E53554D4D59 is past Number.MAX_SAFE_INTEGER, so it is sent as a bigint string.
const SUMMARY_WRITE_LOCK_KEY = "5786085741084626265";
const SUMMARY_LOCK_TIMEOUT = "30s";

// Call right after BEGIN, before any read: waits while planning_summary.py rebuilds the table.
const lockSummaryWrites = async (client) => {
  await client.query(`SET LOCAL lock_timeout = '${SUMMARY_LOCK_TIMEOUT}'`);
  await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [SUMMARY_WRITE_LOCK_KEY]);
};
const isSummaryBusy = (err) => err?.code === "55P03";
const summaryBusy = (res) =>
  res.status(503).json({
    status: "ERROR",
    code: "SUMMARY_BUSY",
    data: null,
    message: "Planning Summary is being recalculated. Try again in a moment.",
  });

// ── SSE (Server-Sent Events) Real-time Sync ────────────────────────
const sseClients = new Set();

const broadcastChange = () => {
  const payload = `data: ${JSON.stringify({ type: "PLANNING_SUMMARY_UPDATED", timestamp: Date.now() })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
      if (typeof client.flush === "function") client.flush();
    } catch {
      sseClients.delete(client);
    }
  }
};

/**
 * 🔄 ฟังก์ชันจัดสรรคิว SO และ WIP ใหม่ตามลำดับ FIFO (seq DESC, lot_no ASC)
 * โดยห้ามนำ Lot ที่อยู่ใน planning.planning_lot_skip ไปลงใน Due Date ที่ <= skipped_due_date
 */
let isAssignTableReady = false;
const ensureAssignTable = async (clientOrQuery) => {
  if (isAssignTableReady) return;
  const runner =
    typeof clientOrQuery.query === "function"
      ? clientOrQuery.query.bind(clientOrQuery)
      : clientOrQuery;
  await runner(`
    CREATE TABLE IF NOT EXISTS planning.planning_lot_assign (
      lot_no VARCHAR(100) PRIMARY KEY,
      prd_name VARCHAR(100) NOT NULL,
      target_due_date DATE NOT NULL,
      original_due_date DATE,
      assigned_by VARCHAR(100),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // Transactional CREATE may roll back when calendar validation fails.
  // Cache only calls made through the autocommit pool query function.
  if (typeof clientOrQuery === "function") isAssignTableReady = true;
};

// เก็บ Snapshot ของ WIP Lot ที่ถูกถอดออกจาก planning_summary ชั่วคราว (เช่น Skip ที่ Due สุดท้าย)
// เพื่อให้การ Undo Skip หรือการจัดสรรรอบถัดไปยังคืนข้อมูล Lot เดิมได้ครบถ้วน
const unallocatedLotSnapshotsByPrd = new Map();

const extractLotSnapshot = (r) => ({
  lot_no: String(r.lot_no).trim(),
  item: r.item ?? null,
  proc_disp: r.proc_disp ?? r.process ?? null,
  seq: r.seq !== null && r.seq !== undefined ? Number(r.seq) : null,
  net_wip_qty: Number(r.net_wip_qty) || 0,
  factory_desc: r.factory_desc ?? null,
  prd_type: r.prd_type ?? null,
  scan_in: r.scan_in || null,
  gate_name: r.gate_name ?? null,
  yield: r.yield !== null && r.yield !== undefined ? Number(r.yield) : null,
  lot_status: r.lot_status || "PENDING",
  lot_problem: r.lot_problem ?? null,
  pending_reason: r.pending_reason ?? null,
  last_due_date: r.due_date || r.skipped_due_date || null,
});

const getProductSnapshotMap = (prdName) => {
  if (!unallocatedLotSnapshotsByPrd.has(prdName)) {
    unallocatedLotSnapshotsByPrd.set(prdName, new Map());
  }
  return unallocatedLotSnapshotsByPrd.get(prdName);
};

let isSkipSnapshotColumnReady = false;
const ensureSkipSnapshotColumn = async (clientOrQuery = query) => {
  if (isSkipSnapshotColumnReady) return;
  const runner =
    typeof clientOrQuery.query === "function"
      ? clientOrQuery.query.bind(clientOrQuery)
      : clientOrQuery;
  await runner(`
    ALTER TABLE planning.planning_lot_skip
      ADD COLUMN IF NOT EXISTS lot_snapshot JSONB;
  `);
  if (typeof clientOrQuery === "function") isSkipSnapshotColumnReady = true;
};

const loadLotSnapshots = async (prdName, clientOrQuery = query) => {
  if (!prdName) return [];
  try {
    await ensureSkipSnapshotColumn(clientOrQuery);
    const runner =
      typeof clientOrQuery.query === "function"
        ? clientOrQuery.query.bind(clientOrQuery)
        : clientOrQuery;
    const res = await runner(
      `
        SELECT lot_no, lot_snapshot AS snapshot
        FROM planning.planning_lot_skip
        WHERE prd_name = $1
          AND lot_snapshot IS NOT NULL
      `,
      [prdName]
    );
    return (res.rows || [])
      .map((r) => {
        const snap = typeof r.snapshot === "string" ? JSON.parse(r.snapshot) : r.snapshot;
        return snap && snap.lot_no ? snap : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
};

const loadWipLotsFromSource = async (prdName, clientOrQuery = query) => {
  if (!prdName) return [];
  try {
    const runner =
      typeof clientOrQuery.query === "function"
        ? clientOrQuery.query.bind(clientOrQuery)
        : clientOrQuery;
    const res = await runner(
      `
        SELECT
          w.lot AS lot_no,
          w.proc_disp,
          w.seq::int4 AS seq,
          w.net_wip_qty::float8 AS net_wip_qty,
          w.factory_desc,
          w.proc_type AS prd_type,
          to_char(w.scan_in, 'YYYY-MM-DD HH24:MI:SS') AS scan_in,
          -- The gate of the lot's routing step, as planning_summary.py takes it (not the process name)
          r.gate_name,
          w.yield::float8 AS yield,
          w.lot_status,
          w.lot_problem,
          w.pending_reason
        FROM planning.wip_in_process w
        LEFT JOIN planning.prd_routing_master r
               ON r.prd_name = w.prd_name
              AND r.seq = w.seq
        WHERE w.prd_name = $1
      `,
      [prdName]
    );
    return (res.rows || [])
      .filter((r) => r.lot_no)
      .map((r) => extractLotSnapshot(r));
  } catch {
    return [];
  }
};

const findCachedLotSnapshot = async (prdName, lotNo, clientOrQuery = query) => {
  const memSnap = unallocatedLotSnapshotsByPrd.get(prdName)?.get(lotNo) || null;
  if (memSnap) return memSnap;
  const dbSnaps = await loadLotSnapshots(prdName, clientOrQuery);
  const dbMatch = dbSnaps.find((s) => s.lot_no === lotNo);
  if (dbMatch) return dbMatch;
  const wipSnaps = await loadWipLotsFromSource(prdName, clientOrQuery);
  return wipSnaps.find((s) => s.lot_no === lotNo) || null;
};

// FIFO order of planning_summary.py (wip_lots.lot_idx); keep both the same, or lots jump between due
// dates when the next 5-minute run overwrites this one: seq DESC, then scan_in ASC NULLS LAST only past
// PRE_FFPC (a lot at PRE_FFPC or without a gate has no scan_in order), then lot ASC. Lot numbers are
// digits of one length, so a plain string compare matches the database's order.
const fifoScanIn = (lot) =>
  lot.gate_name && lot.gate_name !== "PRE_FFPC" && lot.scan_in ? String(lot.scan_in) : null;
const compareLotsFifo = (a, b) => {
  const seqA = a.seq ?? -999999;
  const seqB = b.seq ?? -999999;
  if (seqB !== seqA) return seqB - seqA;
  const scanA = fifoScanIn(a);
  const scanB = fifoScanIn(b);
  if (scanA !== scanB) {
    if (scanA === null) return 1;
    if (scanB === null) return -1;
    return scanA < scanB ? -1 : 1;
  }
  const lotA = String(a.lot_no);
  const lotB = String(b.lot_no);
  return lotA < lotB ? -1 : lotA > lotB ? 1 : 0;
};

const reallocateProductWithSkips = async (client, prdName, options = {}) => {
  const summaryRes = await client.query(
    `
      SELECT
        prd_name,
        item,
        to_char(due_date, 'YYYY-MM-DD') AS due_date,
        to_char(COALESCE(due_datetime, due_date::timestamp), 'YYYY-MM-DD HH24:MI:SS') AS due_datetime,
        to_char(ship_to_p1, 'YYYY-MM-DD') AS ship_to_p1,
        to_char(ship_to_p1_datetime, 'YYYY-MM-DD HH24:MI:SS') AS ship_to_p1_datetime,
        to_char(scan_in, 'YYYY-MM-DD HH24:MI:SS') AS scan_in,
        priority,
        day_left::int4 AS day_left,
        po_bal::float8 AS po_bal,
        inventory::float8 AS inventory,
        net_required_pcs::float8 AS net_required_pcs,
        cal_net_required::float8 AS cal_net_required,
        status,
        lot_no,
        proc_disp,
        seq::int4 AS seq,
        net_wip_qty::float8 AS net_wip_qty,
        rem_wip_qty::float8 AS rem_wip_qty,
        factory_desc,
        prd_type,
        gate_name,
        yield::float8 AS yield,
        lot_status,
        lot_problem,
        pending_reason
      FROM planning.planning_summary
      WHERE prd_name = $1
        AND (status IS NULL OR LOWER(status) != 'ready')
      ORDER BY due_date ASC, seq DESC NULLS LAST, lot_no ASC
    `,
    [prdName]
  );

  const currentRows = summaryRes.rows;
  if (currentRows.length === 0) {
    return { assignedDueDateByLot: new Map(), newSummaryRows: [] };
  }

  const skipRes = await client.query(
    `
      SELECT
        lot_no,
        to_char(skipped_due_date, 'YYYY-MM-DD') AS skipped_due_date,
        seq::int4 AS seq,
        process
      FROM planning.planning_lot_skip
      WHERE prd_name = $1
    `,
    [prdName]
  );

  const skipMap = new Map();
  for (const s of skipRes.rows) {
    if (s.lot_no && s.skipped_due_date) {
      skipMap.set(String(s.lot_no).trim(), s.skipped_due_date);
    }
  }

  await ensureAssignTable(client);

  const assignRes = await client.query(
    `
      SELECT
        lot_no,
        to_char(target_due_date, 'YYYY-MM-DD') AS target_due_date,
        to_char(original_due_date, 'YYYY-MM-DD') AS original_due_date
      FROM planning.planning_lot_assign
      WHERE prd_name = $1
    `,
    [prdName]
  );

  const assignMap = new Map();
  for (const a of assignRes.rows) {
    if (a.lot_no && a.target_due_date) {
      assignMap.set(String(a.lot_no).trim(), {
        target_due_date: a.target_due_date,
        original_due_date: a.original_due_date,
      });
    }
  }

  // 1. จัดกลุ่ม SO ตาม Due Date (เรียง due_date ASC)
  const poMap = new Map();
  for (const r of currentRows) {
    const due = r.due_date;
    if (!poMap.has(due)) {
      poMap.set(due, {
        prd_name: r.prd_name,
        item: r.item,
        due_date: due,
        due_datetime: r.due_datetime || `${due} 00:00:00`,
        ship_to_p1: r.ship_to_p1,
        ship_to_p1_datetime: r.ship_to_p1_datetime || null,
        day_left: r.day_left,
        po_bal: r.po_bal,
        inventory: r.inventory,
        // แปลงเป็นค่าบวกสำหรับใช้คำนวณตัดยอด WIP
        total_needed: Math.abs(Number(r.net_required_pcs) || 0),
        prd_type: r.prd_type,
        base_priority: null,
        base_day_left: null,
        first_priority: r.priority || "Normal",
        first_day_left: r.day_left ?? null,
      });
    }
    const po = poMap.get(due);
    if (!po.item && r.item) po.item = r.item;
    if (!po.prd_type && r.prd_type) po.prd_type = r.prd_type;
    if (!po.ship_to_p1_datetime && r.ship_to_p1_datetime) {
      po.ship_to_p1_datetime = r.ship_to_p1_datetime;
    }

    const st = (r.status || "").toLowerCase().trim();
    if (st === "need wip" || r.gate_name === "PRE_FFPC") {
      if (r.priority) po.base_priority = r.priority;
      if (r.day_left !== null && r.day_left !== undefined) {
        po.base_day_left = r.day_left;
      }
    }
  }

  const poList = Array.from(poMap.values()).sort((a, b) =>
    String(a.due_date).localeCompare(String(b.due_date))
  );

  // ปลด Assign อัตโนมัติสำหรับ Lot ที่ target_due_date หายไปจากแผนแล้ว (เช่น Ready, PO Return, ปิด SO)
  // เพื่อไม่ให้ Lot หายไปจาก planning_summary และกลับเข้าคิว FIFO ปกติ
  const orphanedAssignLotNos = new Set();
  for (const [lotNo, assign] of assignMap.entries()) {
    if (!poMap.has(assign.target_due_date)) {
      orphanedAssignLotNos.add(lotNo);
      assignMap.delete(lotNo);
    }
  }
  if (orphanedAssignLotNos.size > 0) {
    await client.query(
      `
        DELETE FROM planning.planning_lot_assign
        WHERE prd_name = $1
          AND lot_no = ANY($2::text[])
      `,
      [prdName, Array.from(orphanedAssignLotNos)]
    );
  }

  await refreshPoCalendarFields(client, poList);

  // 2. รวบรวม WIP Lots ทั้งหมดของ prd_name นี้ แล้วเรียงตาม FIFO (seq DESC NULLS LAST, lot_no ASC)
  const lotMap = new Map();
  const lastDueByLot = new Map();
  for (const r of currentRows) {
    const lotNo = r.lot_no ? String(r.lot_no).trim() : "";
    if (!lotNo) continue;

    if (!lastDueByLot.has(lotNo)) {
      lastDueByLot.set(lotNo, r.due_date || null);
    }

    if (!lotMap.has(lotNo)) {
      lotMap.set(lotNo, {
        lot_no: lotNo,
        item: r.item,
        proc_disp: r.proc_disp,
        seq: r.seq !== null && r.seq !== undefined ? Number(r.seq) : null,
        net_wip_qty: Number(r.net_wip_qty) || 0,
        remaining_wip: Number(r.net_wip_qty) || 0,
        factory_desc: r.factory_desc,
        prd_type: r.prd_type,
        scan_in: r.scan_in || null,
        gate_name: r.gate_name,
        yield: r.yield,
        lot_status: r.lot_status,
        lot_problem: r.lot_problem,
        pending_reason: r.pending_reason,
      });
    } else {
      const existing = lotMap.get(lotNo);
      const wip = Number(r.net_wip_qty) || 0;
      if (wip > existing.net_wip_qty) {
        existing.net_wip_qty = wip;
        existing.remaining_wip = wip;
      }
      if (!existing.scan_in && r.scan_in) {
        existing.scan_in = r.scan_in;
      }
    }
  }

  // กู้คืนข้อมูล WIP Lot ที่ถูกถอดออกจาก planning_summary ชั่วคราว (เช่น Skip แล้วรอ Due ถัดไป)
  const restoredList = Array.isArray(options.restoredLots)
    ? options.restoredLots.filter(Boolean)
    : [];
  const restoredLotNos = new Set(
    restoredList
      .map((s) => (s?.lot_no ? String(s.lot_no).trim() : ""))
      .filter(Boolean)
  );
  const memorySnapshots = Array.from(
    unallocatedLotSnapshotsByPrd.get(prdName)?.values() || []
  );
  const dbSnapshots = await loadLotSnapshots(prdName, client);
  const sourceWipSnapshots = await loadWipLotsFromSource(prdName, client);
  const baselineList = Array.isArray(options.baselineLots)
    ? options.baselineLots.filter(Boolean)
    : [];

  for (const snap of [
    ...restoredList,
    ...memorySnapshots,
    ...dbSnapshots,
    ...sourceWipSnapshots,
    ...baselineList,
  ]) {
    const lotNo = snap?.lot_no ? String(snap.lot_no).trim() : "";
    if (!lotNo || lotMap.has(lotNo)) continue;

    const isEligible =
      (snap.last_due_date && poMap.has(snap.last_due_date)) ||
      skipMap.has(lotNo) ||
      assignMap.has(lotNo) ||
      orphanedAssignLotNos.has(lotNo) ||
      restoredLotNos.has(lotNo);
    if (!isEligible) continue;

    const wip = Number(snap.net_wip_qty) || 0;
    lotMap.set(lotNo, {
      lot_no: lotNo,
      item: snap.item ?? null,
      proc_disp: snap.proc_disp ?? null,
      seq: snap.seq !== null && snap.seq !== undefined ? Number(snap.seq) : null,
      net_wip_qty: wip,
      remaining_wip: wip,
      factory_desc: snap.factory_desc ?? null,
      prd_type: snap.prd_type ?? null,
      scan_in: snap.scan_in || null,
      gate_name: snap.gate_name ?? null,
      yield: snap.yield !== null && snap.yield !== undefined ? Number(snap.yield) : null,
      lot_status: snap.lot_status || "PENDING",
      lot_problem: snap.lot_problem ?? null,
      pending_reason: snap.pending_reason ?? null,
    });
    lastDueByLot.set(lotNo, snap.last_due_date || null);
  }

  for (const s of skipRes.rows) {
    const lotNo = s.lot_no ? String(s.lot_no).trim() : "";
    if (!lotNo || lotMap.has(lotNo)) continue;
    lotMap.set(lotNo, {
      lot_no: lotNo,
      item: null,
      proc_disp: s.process ?? null,
      seq: s.seq !== null && s.seq !== undefined ? Number(s.seq) : null,
      net_wip_qty: 0,
      remaining_wip: 0,
      factory_desc: null,
      prd_type: null,
      scan_in: null,
      gate_name: null,
      yield: null,
      lot_status: "PENDING",
      lot_problem: null,
      pending_reason: null,
    });
    lastDueByLot.set(lotNo, s.skipped_due_date || null);
  }

  const lotList = Array.from(lotMap.values()).sort(compareLotsFifo);

  // 3. จับคู่ WIP Lots เข้ากับแต่ละ SO ตามลำดับ Due Date และ FIFO
  const newSummaryRows = [];
  const assignedDueDateByLot = new Map();

  for (const po of poList) {
    let poRemaining = po.total_needed;

    // 3.1. จัดสรร WIP Lot ที่ถูกกำหนด (Assign / Insert) มาที่ Due Date นี้โดยตรงก่อนเป็นอันดับแรก
    for (const lot of lotList) {
      if (poRemaining <= 0) break;
      if (lot.remaining_wip <= 0) continue;

      const assignment = assignMap.get(lot.lot_no);
      if (!assignment || assignment.target_due_date !== po.due_date) {
        continue;
      }

      const calNetRequiredBeforeLot = -poRemaining;
      const allocated = Math.min(poRemaining, lot.remaining_wip);
      lot.remaining_wip -= allocated;
      poRemaining -= allocated;
      const remWipQty = lot.remaining_wip - poRemaining;

      const rowPriority =
        lot.gate_name && lot.gate_name !== "PRE_FFPC"
          ? "Normal"
          : po.base_priority;

      const rowDayLeft =
        lot.gate_name && lot.gate_name !== "PRE_FFPC"
          ? null
          : po.base_day_left;

      if (!assignedDueDateByLot.has(lot.lot_no)) {
        assignedDueDateByLot.set(lot.lot_no, po.due_date);
      }

      newSummaryRows.push({
        prd_name: po.prd_name,
        item: lot.item || po.item,
        due_date: po.due_date,
        due_datetime: po.due_datetime,
        ship_to_p1: po.ship_to_p1,
        ship_to_p1_datetime: po.ship_to_p1_datetime,
        scan_in: lot.scan_in || null,
        priority: rowPriority,
        day_left: rowDayLeft,
        po_bal: po.po_bal,
        inventory: po.inventory,
        net_required_pcs: -po.total_needed,
        cal_net_required: calNetRequiredBeforeLot,
        status: "production plan",
        lot_no: lot.lot_no,
        proc_disp: lot.proc_disp,
        seq: lot.seq,
        net_wip_qty: lot.net_wip_qty,
        rem_wip_qty: remWipQty,
        factory_desc: lot.factory_desc,
        prd_type: lot.prd_type || po.prd_type,
        gate_name: lot.gate_name,
        yield: lot.yield,
        lot_status: lot.lot_status,
        lot_problem: lot.lot_problem,
        pending_reason: lot.pending_reason,
      });
    }

    // 3.2. จัดสรร Lot ปกติที่เหลือตามลำดับ FIFO (โดยข้าม Lot ที่มี target_due_date อื่น หรือติด skip_due)
    for (const lot of lotList) {
      if (poRemaining <= 0) break;
      if (lot.remaining_wip <= 0) continue;

      // ถ้า Lot นี้ถูก assign ไปยัง Due Date อื่น ห้ามนำมาใช้กับ Due Date นี้
      const assignment = assignMap.get(lot.lot_no);
      if (assignment && assignment.target_due_date !== po.due_date) {
        continue;
      }

      // กฎ Skip Due: ห้ามนำ Lot ที่ถูก Skip ไปใส่ใน Due Date ที่ <= skipped_due_date
      const skippedDue = skipMap.get(lot.lot_no);
      if (skippedDue && po.due_date <= skippedDue) {
        continue;
      }

      // cal_net_required ก่อนหัก Lot นี้ (ติดลบ ตามสูตร -(a.net_required_pcs - l.elig_start))
      const calNetRequiredBeforeLot = -poRemaining;
      const allocated = Math.min(poRemaining, lot.remaining_wip);
      lot.remaining_wip -= allocated;
      poRemaining -= allocated;
      const remWipQty = lot.remaining_wip - poRemaining;

      const rowPriority =
        lot.gate_name && lot.gate_name !== "PRE_FFPC"
          ? "Normal"
          : po.base_priority;

      const rowDayLeft =
        lot.gate_name && lot.gate_name !== "PRE_FFPC"
          ? null
          : po.base_day_left;

      if (!assignedDueDateByLot.has(lot.lot_no)) {
        assignedDueDateByLot.set(lot.lot_no, po.due_date);
      }

      newSummaryRows.push({
        prd_name: po.prd_name,
        item: lot.item || po.item,
        due_date: po.due_date,
        due_datetime: po.due_datetime,
        ship_to_p1: po.ship_to_p1,
        ship_to_p1_datetime: po.ship_to_p1_datetime,
        scan_in: lot.scan_in || null,
        priority: rowPriority,
        day_left: rowDayLeft,
        po_bal: po.po_bal,
        inventory: po.inventory,
        net_required_pcs: -po.total_needed,
        cal_net_required: calNetRequiredBeforeLot,
        status: "production plan",
        lot_no: lot.lot_no,
        proc_disp: lot.proc_disp,
        seq: lot.seq,
        net_wip_qty: lot.net_wip_qty,
        rem_wip_qty: remWipQty,
        factory_desc: lot.factory_desc,
        prd_type: lot.prd_type || po.prd_type,
        gate_name: lot.gate_name,
        yield: lot.yield,
        lot_status: lot.lot_status,
        lot_problem: lot.lot_problem,
        pending_reason: lot.pending_reason,
      });
    }

    // หากยอดของ Due Date นี้ยังขาดอยู่ ให้แสดงแถว need wip
    if (poRemaining > 0) {
      newSummaryRows.push({
        prd_name: po.prd_name,
        item: po.item,
        due_date: po.due_date,
        due_datetime: po.due_datetime,
        ship_to_p1: po.ship_to_p1,
        ship_to_p1_datetime: po.ship_to_p1_datetime,
        scan_in: null,
        priority: po.base_priority,
        day_left: po.base_day_left,
        po_bal: po.po_bal,
        inventory: po.inventory,
        net_required_pcs: -po.total_needed,
        cal_net_required: -poRemaining,
        status: "need wip",
        lot_no: null,
        proc_disp: null,
        seq: null,
        net_wip_qty: null,
        rem_wip_qty: null,
        factory_desc: null,
        prd_type: po.prd_type,
        gate_name: null,
        yield: null,
        lot_status: null,
        lot_problem: null,
        pending_reason: null,
      });
    }
  }

  // 4. แทนที่แถวของ prd_name นี้ใน planning.planning_summary
  await client.query(
    `
      DELETE FROM planning.planning_summary
      WHERE prd_name = $1
        AND (status IS NULL OR LOWER(status) != 'ready')
    `,
    [prdName]
  );

  for (const row of newSummaryRows) {
    await client.query(
      `
        INSERT INTO planning.planning_summary (
          prd_name,
          item,
          due_date,
          due_datetime,
          ship_to_p1,
          ship_to_p1_datetime,
          scan_in,
          priority,
          day_left,
          po_bal,
          inventory,
          net_required_pcs,
          cal_net_required,
          status,
          lot_no,
          proc_disp,
          seq,
          net_wip_qty,
          rem_wip_qty,
          factory_desc,
          prd_type,
          gate_name,
          yield,
          lot_status,
          lot_problem,
          pending_reason,
          updated_at
        ) VALUES (
          $1, $2, $3::date, COALESCE($4::timestamp, $3::timestamp), $5::date, $6::timestamp, $7::timestamp, $8, $9::int4,
          $10::numeric, $11::numeric, $12::numeric, $13::numeric,
          $14, $15, $16, $17::int4, $18::numeric, $19::numeric,
          $20, $21, $22, $23::numeric, $24, $25, $26, CURRENT_TIMESTAMP
        )
      `,
      [
        row.prd_name,
        row.item,
        row.due_date,
        row.due_datetime,
        row.ship_to_p1,
        row.ship_to_p1_datetime,
        row.scan_in,
        row.priority,
        row.day_left,
        row.po_bal,
        row.inventory,
        row.net_required_pcs,
        row.cal_net_required,
        row.status,
        row.lot_no,
        row.proc_disp,
        row.seq,
        row.net_wip_qty,
        row.rem_wip_qty,
        row.factory_desc,
        row.prd_type,
        row.gate_name,
        row.yield,
        row.lot_status,
        row.lot_problem,
        row.pending_reason,
      ]
    );
  }

  // 5. อัปเดตคอลัมน์ due_date (Due Date ใหม่ที่ย้ายไปลง) และ lot_snapshot ในตาราง planning.planning_lot_skip
  const lotByNo = new Map(lotList.map((lot) => [lot.lot_no, lot]));
  const prdSnapshots = getProductSnapshotMap(prdName);
  await ensureSkipSnapshotColumn(client);

  for (const [lotNo] of skipMap.entries()) {
    const newTargetDue = assignedDueDateByLot.get(lotNo) || null;
    const lot = lotByNo.get(lotNo);
    let snapshotJson = null;
    if (!newTargetDue && lot) {
      const snapshot = extractLotSnapshot({
        ...lot,
        due_date: lastDueByLot.get(lotNo) || skipMap.get(lotNo) || null,
      });
      prdSnapshots.set(lotNo, snapshot);
      snapshotJson = JSON.stringify(snapshot);
    } else if (newTargetDue) {
      prdSnapshots.delete(lotNo);
    }
    await client.query(
      `
        UPDATE planning.planning_lot_skip
        SET due_date = $2::date,
            lot_snapshot = $3::jsonb,
            updated_at = CURRENT_TIMESTAMP
        WHERE lot_no = $1
      `,
      [lotNo, newTargetDue, snapshotJson]
    );
  }

  // 6. อัปเดต in-memory Snapshot สำหรับ Lot ที่ไม่ได้อยู่ใน planning_lot_skip แต่ยังไม่ถูกจัดสรร
  for (const lot of lotList) {
    if (skipMap.has(lot.lot_no)) continue;
    if (assignedDueDateByLot.has(lot.lot_no)) {
      prdSnapshots.delete(lot.lot_no);
    } else {
      const snapshot = extractLotSnapshot({
        ...lot,
        due_date: lastDueByLot.get(lot.lot_no) || null,
      });
      prdSnapshots.set(lot.lot_no, snapshot);
    }
  }

  return { assignedDueDateByLot, newSummaryRows };
};

let lastDbFingerprint = null;
let isCheckingDb = false;

// Backend ตรวจจับการเปลี่ยนแปลงใน Database ทุกๆ 2.5 วินาที (เฉพาะเมื่อมีหน้าเว็บเปิดค้างอยู่)
// ปรับรอบได้ด้วย PLANNING_REALTIME_POLL_MS (ค่าเริ่มต้น 2500, ต่ำสุด 1000)
setInterval(async () => {
  if (sseClients.size === 0 || isCheckingDb) return;
  isCheckingDb = true;

  try {
    // ตรวจสอบว่ามี Lot ที่เคยกด Skip ไว้ถูก Script รายชั่วโมงรีเซ็ตกลับมาที่ <= skipped_due_date หรือไม่
    await ensureAssignTable(query);
    const conflictCheck = await query(`
      SELECT DISTINCT ps.prd_name
      FROM planning.planning_summary ps
      INNER JOIN planning.planning_lot_skip ls ON ls.lot_no = ps.lot_no
      WHERE ps.due_date <= ls.skipped_due_date
        AND UPPER(COALESCE(ps.lot_status, '')) = 'PENDING'
        AND (ps.status IS NULL OR LOWER(ps.status) != 'ready')
      UNION
      SELECT DISTINCT ps.prd_name
      FROM planning.planning_summary ps
      INNER JOIN planning.planning_lot_assign la ON la.lot_no = ps.lot_no
      WHERE ps.due_date != la.target_due_date
        AND (ps.status IS NULL OR LOWER(ps.status) != 'ready')
      UNION
      SELECT DISTINCT la.prd_name
      FROM planning.planning_lot_assign la
      WHERE EXISTS (
        SELECT 1 FROM planning.planning_summary ps2
        WHERE ps2.prd_name = la.prd_name
          AND (ps2.status IS NULL OR LOWER(ps2.status) != 'ready')
      )
      AND NOT EXISTS (
        SELECT 1 FROM planning.planning_summary ps3
        WHERE ps3.prd_name = la.prd_name
          AND ps3.due_date = la.target_due_date
          AND (ps3.status IS NULL OR LOWER(ps3.status) != 'ready')
      )
    `);

    if (conflictCheck.rows.length > 0) {
      const client = await pool_smart.connect();
      try {
        await client.query("BEGIN");
        // Never wait here: while planning_summary.py rebuilds, try again on the next poll
        const { rows: lockRows } = await client.query(
          "SELECT pg_try_advisory_xact_lock($1::bigint) AS locked",
          [SUMMARY_WRITE_LOCK_KEY]
        );
        if (lockRows[0]?.locked !== true) {
          await client.query("ROLLBACK");
          return;
        }
        for (const r of conflictCheck.rows) {
          await reallocateProductWithSkips(client, r.prd_name);
        }
        await client.query("COMMIT");
      } catch {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }

    const queryStr = `
      SELECT
        to_char(MAX(updated_at), 'YYYY-MM-DD HH24:MI:SS.US') AS max_updated_at,
        COUNT(*)::int AS total_rows,
        COALESCE(SUM(net_required_pcs), 0)::float8 AS total_net_required,
        COALESCE(SUM(net_wip_qty), 0)::float8 AS total_net_wip,
        COUNT(*) FILTER (WHERE UPPER(priority) LIKE '%TOP%')::int AS top_count,
        COUNT(*) FILTER (WHERE UPPER(priority) = 'URGENT' OR priority = 'P1')::int AS urgent_count,
        COUNT(*) FILTER (WHERE UPPER(priority) = 'HIGH' OR priority = 'P2')::int AS high_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'WIP')::int AS wip_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'HOLD')::int AS hold_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'PENDING')::int AS pending_count,
        COUNT(*) FILTER (WHERE TRIM(item) LIKE '94%')::int AS fpc_rows
      FROM planning.planning_summary
      WHERE (status IS NULL OR LOWER(status) != 'ready')
    `;
    const { rows } = await query(queryStr);
    const row = rows[0];
    if (row) {
      const fingerprint = [
        row.max_updated_at,
        row.total_rows,
        row.total_net_required,
        row.total_net_wip,
        row.top_count,
        row.urgent_count,
        row.high_count,
        row.wip_count,
        row.hold_count,
        row.pending_count,
        row.fpc_rows,
      ].join("|");

      if (lastDbFingerprint !== null && fingerprint !== lastDbFingerprint) {
        broadcastChange();
      }
      lastDbFingerprint = fingerprint;
    }
  } catch {
    // ป้องกัน background query error รบกวน console
  } finally {
    isCheckingDb = false;
  }
}, realtimePollMs());

// GET /api_p1/planning/planning_summary/stream — ท่อเชื่อมต่อ SSE แบบ Real-time
router.get("/stream", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: "CONNECTED" })}\n\n`);
  if (typeof res.flush === "function") res.flush();

  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(": keep-alive\n\n");
      if (typeof res.flush === "function") res.flush();
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// GET /api_p1/planning/planning_summary/test_notify — สำหรับทดสอบสั่งให้หน้าเว็บอัปเดตข้อมูลทันทีโดยไม่ต้องแก้ DB
router.get("/test_notify", (req, res) => {
  setNoCache(res);
  broadcastChange();
  return res.json({
    status: "OK",
    message: `Broadcasted update event to ${sseClients.size} client(s).`,
    clients_count: sseClients.size,
  });
});

// Helper แปลง query parameter ให้เป็น string ที่ปลอดภัยเสมอ
const asStr = (val) => {
  if (Array.isArray(val)) return String(val[0] ?? "").trim();
  return typeof val === "string" ? val.trim() : "";
};

// Helper ป้องกันอักขระพิเศษ %, _, \ ใน LIKE / ILIKE
const escapeLike = (str) => str.replace(/[\\%_]/g, "\\$&");

// Helper ตรวจสอบวันที่รูปแบบ YYYY-MM-DD ที่ถูกต้องตามปฏิทินจริง
const isValidDateParam = (str) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
};

/**
 * Helper build WHERE conditions for filters
 */
const buildWhereClause = (queryParams) => {
  const prd_name = asStr(queryParams.prd_name);
  const lot_no = asStr(queryParams.lot_no);
  const search = asStr(queryParams.search);
  const status = asStr(queryParams.status);
  const priority = asStr(queryParams.priority);
  const proc_disp = asStr(queryParams.proc_disp || queryParams.process);
  const gate_name = asStr(queryParams.gate_name);
  const lot_status = asStr(queryParams.lot_status);
  const factory_desc = asStr(queryParams.factory_desc);
  const startdate = asStr(queryParams.startdate);
  const stopdate = asStr(queryParams.stopdate);
  const item_prefix = asStr(queryParams.item_prefix || queryParams.type);

  if (startdate && !isValidDateParam(startdate)) {
    return { error: "Invalid startdate format. Expected YYYY-MM-DD." };
  }
  if (stopdate && !isValidDateParam(stopdate)) {
    return { error: "Invalid stopdate format. Expected YYYY-MM-DD." };
  }

  const conditions = [];
  const params = [];

  // ❌ ไม่นำ status = 'ready' มาแสดง
  conditions.push(`(status IS NULL OR LOWER(status) != 'ready')`);

  // 🔍 ค้นหาคำค้นได้ทั้งจากชื่อ Product และ Lot No ในช่องเดียวกัน (รวม Lot ที่ Skip รอ Due ถัดไป)
  const searchTerm = prd_name || search;
  if (searchTerm !== "") {
    params.push(`%${escapeLike(searchTerm)}%`);
    const pIdx = params.length;
    conditions.push(`(
      prd_name ILIKE $${pIdx} ESCAPE '\\'
      OR lot_no ILIKE $${pIdx} ESCAPE '\\'
      OR (
        lot_no IS NULL
        AND EXISTS (
          SELECT 1 FROM planning.planning_lot_skip ls
          WHERE ls.prd_name = planning.planning_summary.prd_name
            AND ls.due_date IS NULL
            AND ls.lot_no ILIKE $${pIdx} ESCAPE '\\'
        )
      )
    )`);
  } else if (lot_no !== "") {
    params.push(`%${escapeLike(lot_no)}%`);
    const pIdx = params.length;
    conditions.push(`(
      lot_no ILIKE $${pIdx} ESCAPE '\\'
      OR (
        lot_no IS NULL
        AND EXISTS (
          SELECT 1 FROM planning.planning_lot_skip ls
          WHERE ls.prd_name = planning.planning_summary.prd_name
            AND ls.due_date IS NULL
            AND ls.lot_no ILIKE $${pIdx} ESCAPE '\\'
        )
      )
    )`);
  }

  if (priority !== "") {
    params.push(priority);
    conditions.push(`priority = $${params.length}`);
  }

  if (item_prefix !== "") {
    params.push(`${escapeLike(item_prefix)}%`);
    conditions.push(`TRIM(item) LIKE $${params.length} ESCAPE '\\'`);
  }

  if (status !== "") {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  if (proc_disp !== "") {
    params.push(proc_disp);
    const pIdx = params.length;
    conditions.push(`(
      proc_disp = $${pIdx}
      OR (
        lot_no IS NULL
        AND EXISTS (
          SELECT 1 FROM planning.planning_lot_skip ls
          WHERE ls.prd_name = planning.planning_summary.prd_name
            AND ls.due_date IS NULL
            AND ls.process = $${pIdx}
        )
      )
    )`);
  }

  if (gate_name !== "") {
    params.push(gate_name);
    const pIdx = params.length;
    conditions.push(`(
      gate_name = $${pIdx}
      OR (
        lot_no IS NULL
        AND EXISTS (
          SELECT 1 FROM planning.planning_lot_skip ls
          WHERE ls.prd_name = planning.planning_summary.prd_name
            AND ls.due_date IS NULL
            AND ls.process = $${pIdx}
        )
      )
    )`);
  }

  if (lot_status !== "") {
    params.push(lot_status);
    const pIdx = params.length;
    conditions.push(`(
      lot_status = $${pIdx}
      OR (
        UPPER($${pIdx}) = 'PENDING'
        AND lot_no IS NULL
        AND EXISTS (
          SELECT 1 FROM planning.planning_lot_skip ls
          WHERE ls.prd_name = planning.planning_summary.prd_name
            AND ls.due_date IS NULL
        )
      )
    )`);
  }

  if (factory_desc !== "") {
    params.push(factory_desc);
    conditions.push(`factory_desc = $${params.length}`);
  }

  if (startdate) {
    params.push(startdate);
    conditions.push(`due_date >= $${params.length}::date`);
  }

  if (stopdate) {
    params.push(stopdate);
    conditions.push(`due_date <= $${params.length}::date`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { whereSql, params };
};

/**
 * 📋 1. GET /table: รายการข้อมูล Planning Summary สำหรับตาราง
 */
router.get("/table", async (req, res) => {
  setNoCache(res);
  const { whereSql, params, error } = buildWhereClause(req.query);
  if (error) {
    return res.status(400).json({
      status: "ERROR",
      data: [],
      message: error,
    });
  }

  try {
    const sql = `
      WITH base AS (
        SELECT
          prd_name,
          item,
          due_date,
          ship_to_p1,
          scan_in,
          priority,
          day_left,
          po_bal,
          inventory,
          net_required_pcs,
          cal_net_required,
          status,
          lot_no,
          proc_disp,
          seq,
          net_wip_qty,
          rem_wip_qty,
          factory_desc,
          prd_type,
          gate_name,
          yield,
          lot_status,
          lot_problem,
          pending_reason,
          updated_at
        FROM planning.planning_summary
        ${whereSql}
      ),
      lot_skip_dedup AS (
        SELECT DISTINCT ON (lot_no)
          lot_no,
          to_char(skipped_due_date, 'YYYY-MM-DD') AS skipped_due_date
        FROM planning.planning_lot_skip
        WHERE lot_no IS NOT NULL
        ORDER BY lot_no
      ),
      lot_assign_dedup AS (
        SELECT DISTINCT ON (lot_no)
          lot_no,
          to_char(target_due_date, 'YYYY-MM-DD') AS assigned_due_date,
          to_char(original_due_date, 'YYYY-MM-DD') AS original_due_date
        FROM planning.planning_lot_assign
        WHERE lot_no IS NOT NULL
        ORDER BY lot_no
      )
      SELECT
        ROW_NUMBER() OVER (ORDER BY b.due_date ASC, b.prd_name ASC, b.seq DESC NULLS LAST, b.lot_no ASC)::int AS id,
        b.prd_name,
        b.item,
        to_char(b.due_date, 'YYYY-MM-DD') AS due_date,
        to_char(b.ship_to_p1, 'YYYY-MM-DD') AS ship_to_p1,
        to_char(b.scan_in, 'YYYY-MM-DD HH24:MI:SS') AS scan_in,
        b.priority,
        b.day_left::int4,
        b.po_bal::float8,
        b.inventory::float8,
        b.net_required_pcs::float8,
        b.cal_net_required::float8,
        b.status,
        b.lot_no,
        b.proc_disp,
        b.seq::int4,
        b.net_wip_qty::float8,
        b.rem_wip_qty::float8,
        b.factory_desc,
        b.prd_type,
        b.gate_name,
        b.yield::float8,
        b.lot_status,
        b.lot_problem,
        b.pending_reason,
        ls.skipped_due_date,
        la.assigned_due_date,
        la.original_due_date,
        to_char(b.updated_at, 'YYYY-MM-DD HH24:MI:SS') AS updated_at
      FROM base b
      LEFT JOIN lot_skip_dedup ls
        ON ls.lot_no = b.lot_no
      LEFT JOIN lot_assign_dedup la
        ON la.lot_no = b.lot_no
      ORDER BY b.due_date ASC, b.prd_name ASC, b.seq DESC NULLS LAST, b.lot_no ASC
    `;

    const { rows } = await query(sql, params);

    // Option A: แนบข้อมูล Lot ที่ถูก Skip แล้วกำลังรอ Due ถัดไปไว้กับแถว "need wip"
    // หรือสร้างแถวรอแสดงผลหาก Due เดิมถูก Lot อื่นเติมเต็มแล้ว เพื่อให้มองเห็นและกด Undo Skip ได้เสมอ
    let waitingSkips = [];
    try {
      await ensureSkipSnapshotColumn();
      const skipWaitRes = await query(
        `
          SELECT
            prd_name,
            lot_no,
            to_char(skipped_due_date, 'YYYY-MM-DD') AS skipped_due_date,
            to_char(due_date, 'YYYY-MM-DD') AS due_date,
            seq::int4 AS seq,
            process AS proc_disp,
            lot_snapshot
          FROM planning.planning_lot_skip
          WHERE due_date IS NULL
          ORDER BY updated_at DESC NULLS LAST, seq DESC NULLS LAST, lot_no ASC
        `
      );
      waitingSkips = skipWaitRes.rows || [];
    } catch {
      waitingSkips = [];
    }

    if (waitingSkips.length > 0) {
      const presentLots = new Set(
        rows.map((r) => (r.lot_no ? String(r.lot_no).trim() : "")).filter(Boolean)
      );
      const dbSnapshotsByPrd = new Map();
      const sourceWipByPrd = new Map();
      const poInfoByPrd = new Map();

      const qSearchTerm = asStr(req.query.prd_name || req.query.search).toLowerCase();
      const qLotNo = asStr(req.query.lot_no).toLowerCase();
      const qStatus = asStr(req.query.status);
      const qPriority = asStr(req.query.priority);
      const qProcDisp = asStr(req.query.proc_disp || req.query.process);
      const qGateName = asStr(req.query.gate_name);
      const qLotStatus = asStr(req.query.lot_status);
      const qFactoryDesc = asStr(req.query.factory_desc);
      const qStartDate = asStr(req.query.startdate);
      const qStopDate = asStr(req.query.stopdate);
      const qItemPrefix = asStr(req.query.item_prefix || req.query.type);

      const resolveSnapshotForSkip = async (skipLot, prdName, lotNo) => {
        if (skipLot?.lot_snapshot) {
          const inlineSnap =
            typeof skipLot.lot_snapshot === "string"
              ? JSON.parse(skipLot.lot_snapshot)
              : skipLot.lot_snapshot;
          if (inlineSnap && inlineSnap.lot_no) return inlineSnap;
        }
        let snap = unallocatedLotSnapshotsByPrd.get(prdName)?.get(lotNo) || null;
        if (!snap) {
          if (!dbSnapshotsByPrd.has(prdName)) {
            dbSnapshotsByPrd.set(prdName, await loadLotSnapshots(prdName));
          }
          snap = dbSnapshotsByPrd.get(prdName).find((s) => s.lot_no === lotNo) || null;
        }
        if (!snap) {
          if (!sourceWipByPrd.has(prdName)) {
            sourceWipByPrd.set(prdName, await loadWipLotsFromSource(prdName));
          }
          snap = sourceWipByPrd.get(prdName).find((s) => s.lot_no === lotNo) || null;
        }
        return snap;
      };

      const resolvePoInfoForProduct = async (prdName) => {
        if (poInfoByPrd.has(prdName)) return poInfoByPrd.get(prdName);
        const existingRow = rows.find((r) => r.prd_name === prdName) || null;
        if (existingRow) {
          poInfoByPrd.set(prdName, { row: existingRow, hasActivePo: true });
          return poInfoByPrd.get(prdName);
        }
        try {
          const poRes = await query(
            `
              SELECT
                prd_name,
                item,
                to_char(due_date, 'YYYY-MM-DD') AS due_date,
                to_char(ship_to_p1, 'YYYY-MM-DD') AS ship_to_p1,
                priority,
                day_left::int4,
                po_bal::float8,
                inventory::float8,
                net_required_pcs::float8,
                factory_desc,
                prd_type,
                to_char(updated_at, 'YYYY-MM-DD HH24:MI:SS') AS updated_at
              FROM planning.planning_summary
              WHERE prd_name = $1
                AND (status IS NULL OR LOWER(status) != 'ready')
              ORDER BY due_date ASC
              LIMIT 1
            `,
            [prdName]
          );
          const poRow = poRes.rows?.[0] || null;
          poInfoByPrd.set(prdName, { row: poRow, hasActivePo: Boolean(poRow) });
          return poInfoByPrd.get(prdName);
        } catch {
          poInfoByPrd.set(prdName, { row: null, hasActivePo: true });
          return poInfoByPrd.get(prdName);
        }
      };

      const applySkipFields = (target, skipLot, lotNo, snapshot) => {
        target.skipped_due_date = skipLot.skipped_due_date;
        target.skipped_lot_no = lotNo;
        target.skipped_lot_status = snapshot?.lot_status || "PENDING";
        target.skipped_lot_net_wip_qty = snapshot?.net_wip_qty ?? null;
        target.skipped_lot_proc_disp =
          snapshot?.proc_disp || skipLot.proc_disp || null;
        target.skipped_lot_gate_name = snapshot?.gate_name || null;
        target.skipped_lot_problem = snapshot?.lot_problem || null;
        target.skipped_pending_reason = snapshot?.pending_reason || null;
      };

      for (const skipLot of waitingSkips) {
        const prdName = skipLot.prd_name;
        const lotNo = skipLot.lot_no ? String(skipLot.lot_no).trim() : "";
        if (!prdName || !lotNo || presentLots.has(lotNo)) continue;

        const targetRow =
          rows.find(
            (r) =>
              r.prd_name === prdName &&
              !r.lot_no &&
              !r.skipped_lot_no &&
              r.due_date === skipLot.skipped_due_date
          ) ||
          [...rows]
            .reverse()
            .find((r) => r.prd_name === prdName && !r.lot_no && !r.skipped_lot_no);

        const snapshot = await resolveSnapshotForSkip(skipLot, prdName, lotNo);

        if (targetRow) {
          applySkipFields(targetRow, skipLot, lotNo, snapshot);
          continue;
        }

        // หากไม่มีแถว need wip (เช่น Lot อื่นเติมเต็มยอด Due Date เดิมแล้ว หรือ filter ตัดแถวออก)
        // ให้ตรวจสอบ filter แล้วสร้างแถวรอเพื่อให้เห็นและกด Undo Skip ได้
        if (qSearchTerm) {
          const matchesSearch =
            prdName.toLowerCase().includes(qSearchTerm) ||
            lotNo.toLowerCase().includes(qSearchTerm);
          if (!matchesSearch) continue;
        } else if (qLotNo) {
          if (!lotNo.toLowerCase().includes(qLotNo)) continue;
        }
        if (qStatus && qStatus.toLowerCase() !== "need wip") continue;
        if (
          qLotStatus &&
          (snapshot?.lot_status || "PENDING").toUpperCase() !== qLotStatus.toUpperCase()
        ) {
          continue;
        }
        if (qProcDisp && (snapshot?.proc_disp || skipLot.proc_disp) !== qProcDisp) continue;
        if (qGateName && (snapshot?.gate_name || skipLot.proc_disp) !== qGateName) continue;

        const { row: poInfo, hasActivePo } = await resolvePoInfoForProduct(prdName);
        if (!hasActivePo) continue;

        const effectiveItem = poInfo?.item ?? snapshot?.item ?? "";
        const effectiveFactory = poInfo?.factory_desc ?? snapshot?.factory_desc ?? "";
        const effectiveDue = poInfo?.due_date || skipLot.skipped_due_date;

        if (qItemPrefix && !String(effectiveItem).trim().startsWith(qItemPrefix)) continue;
        if (qFactoryDesc && effectiveFactory !== qFactoryDesc) continue;
        if (qPriority && poInfo?.priority !== qPriority) continue;
        if (qStartDate && effectiveDue < qStartDate) continue;
        if (qStopDate && effectiveDue > qStopDate) continue;

        const waitingRow = {
          id: rows.length + 1,
          prd_name: prdName,
          item: poInfo?.item ?? snapshot?.item ?? null,
          due_date: effectiveDue,
          ship_to_p1: poInfo?.ship_to_p1 ?? null,
          scan_in: null,
          priority: poInfo?.priority ?? null,
          day_left: poInfo?.day_left ?? null,
          po_bal: poInfo?.po_bal ?? null,
          inventory: poInfo?.inventory ?? null,
          net_required_pcs: poInfo?.net_required_pcs ?? null,
          cal_net_required: 0,
          status: "need wip",
          lot_no: null,
          proc_disp: null,
          seq: null,
          net_wip_qty: null,
          rem_wip_qty: null,
          factory_desc: null,
          prd_type: poInfo?.prd_type ?? snapshot?.prd_type ?? null,
          gate_name: null,
          yield: null,
          lot_status: null,
          lot_problem: null,
          pending_reason: null,
          skipped_due_date: null,
          assigned_due_date: null,
          original_due_date: null,
          updated_at: poInfo?.updated_at ?? null,
        };
        applySkipFields(waitingRow, skipLot, lotNo, snapshot);
        rows.push(waitingRow);
      }
    }

    return res.json({
      status: "OK",
      data: rows,
      message: rows.length > 0 ? "Data found." : "No data found.",
    });
  } catch (err) {
    console.error("Error in GET /planning_summary/table:", err);
    return res.status(500).json({
      status: "ERROR",
      data: [],
      message: err.message || "Internal server error",
    });
  }
});

/**
 * ⏭️ POST /skip_due: กดปุ่ม Skip Due สำหรับ Lot ที่ติดสถานะ PENDING
 * - บันทึกข้อมูลลง planning.planning_lot_skip
 * - ย้าย Lot ที่กด Skip ข้ามไปเกาะที่ Due Date ถัดไปที่ใกล้ที่สุด (หรือเก็บไว้รอหากยังไม่มี Due Date ถัดไป)
 * - ดึง Lot ปกติถัดไปขึ้นมาเสียบแทนที่ Due Date เดิม และเรียงลำดับ FIFO (seq DESC, lot_no ASC) ใหม่
 */
router.post("/skip_due", verifyPlanner, async (req, res) => {
  setNoCache(res);
  const prd_name = asStr(req.body?.prd_name);
  const lot_no = asStr(req.body?.lot_no);
  const due_date = asStr(req.body?.due_date);
  const process = asStr(req.body?.process || req.body?.proc_disp);
  const seqRaw = req.body?.seq;
  const seq =
    seqRaw !== null && seqRaw !== undefined && seqRaw !== ""
      ? Number(seqRaw)
      : null;

  if (!prd_name || !lot_no || !due_date || !isValidDateParam(due_date)) {
    return res.status(400).json({
      status: "ERROR",
      data: null,
      message: "Required fields: prd_name, lot_no, and valid due_date (YYYY-MM-DD).",
    });
  }

  let client;
  try {
    client = await pool_smart.connect();
    await client.query("BEGIN");
    await lockSummaryWrites(client);

    // An Assign Due outranks a skip, so a skip of an assigned lot would change nothing. Skip wins
    // instead, as Assign already removes a lot's skip: whichever the planner did last applies.
    await ensureAssignTable(client);
    const { rows: unassignedRows } = await client.query(
      `DELETE FROM planning.planning_lot_assign WHERE lot_no = $1
       RETURNING to_char(target_due_date, 'YYYY-MM-DD') AS target_due_date`,
      [lot_no]
    );
    const unassignedDue = unassignedRows[0]?.target_due_date || null;

    // 1. ค้นหา Due Date ถัดไปที่ใกล้ที่สุดของสินค้านี้ (> due_date ที่กด Skip)
    const nextDueRes = await client.query(
      `
        SELECT to_char(MIN(due_date), 'YYYY-MM-DD') AS next_due_date
        FROM planning.planning_summary
        WHERE prd_name = $1
          AND due_date > $2::date
          AND (status IS NULL OR LOWER(status) != 'ready')
      `,
      [prd_name, due_date]
    );
    const initialNextDue = nextDueRes.rows[0]?.next_due_date || null;

    // 2. บันทึกหรืออัปเดตลงตาราง planning.planning_lot_skip
    const skippedBy = req.user?.username || "admin";
    await client.query(
      `
        INSERT INTO planning.planning_lot_skip (
          prd_name,
          lot_no,
          due_date,
          skipped_due_date,
          seq,
          process,
          skipped_by,
          updated_at
        )
        VALUES ($1, $2, $3::date, $4::date, $5::int4, $6, $7, CURRENT_TIMESTAMP)
        ON CONFLICT (lot_no) DO UPDATE SET
          prd_name = EXCLUDED.prd_name,
          due_date = EXCLUDED.due_date,
          skipped_due_date = GREATEST(planning.planning_lot_skip.skipped_due_date, EXCLUDED.skipped_due_date),
          seq = COALESCE(EXCLUDED.seq, planning.planning_lot_skip.seq),
          process = COALESCE(EXCLUDED.process, planning.planning_lot_skip.process),
          skipped_by = EXCLUDED.skipped_by,
          updated_at = CURRENT_TIMESTAMP
      `,
      [prd_name, lot_no, initialNextDue, due_date, seq, process || null, skippedBy]
    );

    // 3. คำนวณจับคู่ SO และเรียง FIFO ใหม่สำหรับ prd_name นี้ทันที
    const baselineSnapshot = extractLotSnapshot({
      lot_no,
      due_date,
      seq,
      process,
    });
    const { assignedDueDateByLot } = await reallocateProductWithSkips(
      client,
      prd_name,
      { baselineLots: [baselineSnapshot] }
    );

    const finalTargetDue = assignedDueDateByLot.get(lot_no) || null;

    await client.query("COMMIT");

    // แจ้งเตือนหน้าเว็บผ่าน SSE ให้รีเฟรชตารางทันที
    broadcastChange();

    return res.json({
      status: "OK",
      data: {
        prd_name,
        lot_no,
        skipped_due_date: due_date,
        new_due_date: finalTargetDue,
        seq,
        process: process || null,
        unassigned_due_date: unassignedDue,
      },
      message:
        (finalTargetDue
          ? `Skipped Lot ${lot_no} from ${due_date} to ${finalTargetDue}`
          : `Skipped Lot ${lot_no} from ${due_date} (waiting for next Due Date)`) +
        (unassignedDue ? `. Assign Due to ${unassignedDue} removed.` : ""),
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (isSummaryBusy(err)) return summaryBusy(res);
    console.error("Error in POST /planning_summary/skip_due:", err);
    return res.status(500).json({
      status: "ERROR",
      data: null,
      message: err.message || "Internal server error",
    });
  } finally {
    client?.release();
  }
});

/**
 * ↩️ POST /unskip_due: ยกเลิกการ Skip Due (คืนค่า Lot กลับสู่คิว FIFO ปกติ)
 */
router.post("/unskip_due", verifyPlanner, async (req, res) => {
  setNoCache(res);
  const prd_name = asStr(req.body?.prd_name);
  const lot_no = asStr(req.body?.lot_no);

  if (!prd_name || !lot_no) {
    return res.status(400).json({
      status: "ERROR",
      data: null,
      message: "Required fields: prd_name and lot_no.",
    });
  }

  let client;
  try {
    client = await pool_smart.connect();
    await client.query("BEGIN");
    await lockSummaryWrites(client);

    const restoredSnapshot = await findCachedLotSnapshot(prd_name, lot_no, client);

    await client.query(
      `DELETE FROM planning.planning_lot_skip WHERE lot_no = $1`,
      [lot_no]
    );

    const { assignedDueDateByLot } = await reallocateProductWithSkips(
      client,
      prd_name,
      { restoredLots: restoredSnapshot ? [restoredSnapshot] : [] }
    );

    const restoredDue = assignedDueDateByLot.get(lot_no) || null;

    await client.query("COMMIT");
    broadcastChange();

    return res.json({
      status: "OK",
      data: {
        prd_name,
        lot_no,
        restored_due_date: restoredDue,
      },
      message: restoredDue
        ? `Restored Lot ${lot_no} to Due Date ${restoredDue}`
        : `Restored Lot ${lot_no}`,
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (isSummaryBusy(err)) return summaryBusy(res);
    console.error("Error in POST /planning_summary/unskip_due:", err);
    return res.status(500).json({
      status: "ERROR",
      data: null,
      message: err.message || "Internal server error",
    });
  } finally {
    client?.release();
  }
});

/**
 * 📊 2. GET /summary: ยอดสรุปภาพรวม KPI Cards
 */

/**
 * 📌 POST /assign_wip_due: เจาะจงเลือก Due Date ที่จะนำ WIP Lot ไปแทรก
 */
router.post("/assign_wip_due", verifyPlanner, async (req, res) => {
  setNoCache(res);
  const prd_name = asStr(req.body?.prd_name);
  const lot_no = asStr(req.body?.lot_no);
  const target_due_date = asStr(req.body?.target_due_date);
  const original_due_date = asStr(req.body?.original_due_date);

  if (!prd_name || !lot_no || !target_due_date || !isValidDateParam(target_due_date)) {
    return res.status(400).json({
      status: "ERROR",
      data: null,
      message: "Required fields: prd_name, lot_no, and valid target_due_date (YYYY-MM-DD).",
    });
  }

  let client;
  try {
    client = await pool_smart.connect();
    await client.query("BEGIN");
    await lockSummaryWrites(client);
    await ensureAssignTable(client);

    // ตรวจสอบว่า target_due_date ไม่ถูก mark เป็น PO Return (OPR) อยู่ (ป้องกันชนกับ SO Balance)
    let isPoReturn = false;
    await client.query("SAVEPOINT sp_po_return_check");
    try {
      const poReturnCheck = await client.query(
        `
          SELECT 1
          FROM planning.so_balance_po_return
          WHERE TRIM(prd_name) = $1
            AND due_date = $2::date
          LIMIT 1
        `,
        [prd_name, target_due_date]
      );
      isPoReturn = poReturnCheck.rows.length > 0;
      await client.query("RELEASE SAVEPOINT sp_po_return_check");
    } catch (checkErr) {
      await client.query("ROLLBACK TO SAVEPOINT sp_po_return_check");
      if (checkErr?.code !== "42P01") throw checkErr;
    }
    if (isPoReturn) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        status: "ERROR",
        code: "PO_RETURN_DUE_DATE",
        data: null,
        message:
          "This due date is marked as PO Return and cannot have WIP lots assigned to it.",
      });
    }

    // ตรวจสอบว่า target_due_date ยังมีอยู่ใน Planning Summary (ไม่ใช่ Ready / PO Return / SO ที่ปิดไปแล้ว)
    const dueCheck = await client.query(
      `
        SELECT 1
        FROM planning.planning_summary
        WHERE prd_name = $1
          AND due_date = $2::date
          AND (status IS NULL OR LOWER(status) != 'ready')
        LIMIT 1
      `,
      [prd_name, target_due_date]
    );
    if (dueCheck.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        status: "ERROR",
        code: "DUE_DATE_NOT_AVAILABLE",
        data: null,
        message:
          "Target due date is not active in Planning Summary (it may be Ready, PO Return, or closed).",
      });
    }

    const assignedBy = req.user?.username || "admin";
    await client.query(
      `
        INSERT INTO planning.planning_lot_assign (
          prd_name,
          lot_no,
          target_due_date,
          original_due_date,
          assigned_by,
          updated_at
        )
        VALUES ($1, $2, $3::date, $4::date, $5, CURRENT_TIMESTAMP)
        ON CONFLICT (lot_no) DO UPDATE SET
          prd_name = EXCLUDED.prd_name,
          target_due_date = EXCLUDED.target_due_date,
          original_due_date = COALESCE(EXCLUDED.original_due_date, planning.planning_lot_assign.original_due_date),
          assigned_by = EXCLUDED.assigned_by,
          updated_at = CURRENT_TIMESTAMP
      `,
      [
        prd_name,
        lot_no,
        target_due_date,
        original_due_date && isValidDateParam(original_due_date) ? original_due_date : null,
        assignedBy,
      ]
    );

    // หากเคยติด Skip Due ไว้ ให้ลบออกจาก skip ด้วย เพื่อให้การแทรกวันทำงานได้อย่างถูกต้อง
    await client.query(
      `DELETE FROM planning.planning_lot_skip WHERE lot_no = $1`,
      [lot_no]
    );

    const { assignedDueDateByLot } = await reallocateProductWithSkips(
      client,
      prd_name
    );

    const assignedDue = assignedDueDateByLot.get(lot_no);
    if (!assignedDue || assignedDue !== target_due_date) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        status: "ERROR",
        code: "ASSIGN_NOT_APPLIED",
        data: null,
        message: `Unable to assign Lot ${lot_no} to Due Date ${target_due_date}. The lot may have no remaining WIP or the due date is already filled.`,
      });
    }

    await client.query("COMMIT");
    broadcastChange();

    return res.json({
      status: "OK",
      data: {
        prd_name,
        lot_no,
        target_due_date: assignedDue,
      },
      message: `Successfully inserted Lot ${lot_no} to Due Date ${assignedDue}`,
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (isSummaryBusy(err)) return summaryBusy(res);
    console.error("Error in POST /planning_summary/assign_wip_due:", err);
    return res.status(500).json({
      status: "ERROR",
      data: null,
      message: err.message || "Internal server error",
    });
  } finally {
    client?.release();
  }
});

/**
 * ↩️ POST /unassign_wip_due: ยกเลิกการแทรก WIP Lot (คืนค่าสู่คิว FIFO ปกติ)
 */
router.post("/unassign_wip_due", verifyPlanner, async (req, res) => {
  setNoCache(res);
  const prd_name = asStr(req.body?.prd_name);
  const lot_no = asStr(req.body?.lot_no);

  if (!prd_name || !lot_no) {
    return res.status(400).json({
      status: "ERROR",
      data: null,
      message: "Required fields: prd_name, lot_no.",
    });
  }

  let client;
  try {
    client = await pool_smart.connect();
    await client.query("BEGIN");
    await lockSummaryWrites(client);
    await ensureAssignTable(client);

    const restoredSnapshot = await findCachedLotSnapshot(prd_name, lot_no, client);

    await client.query(
      `DELETE FROM planning.planning_lot_assign WHERE lot_no = $1`,
      [lot_no]
    );

    const { assignedDueDateByLot } = await reallocateProductWithSkips(
      client,
      prd_name,
      { restoredLots: restoredSnapshot ? [restoredSnapshot] : [] }
    );

    const restoredDue = assignedDueDateByLot.get(lot_no) || null;

    await client.query("COMMIT");
    broadcastChange();

    return res.json({
      status: "OK",
      data: {
        prd_name,
        lot_no,
        restored_due_date: restoredDue,
      },
      message: restoredDue
        ? `Restored Lot ${lot_no} to Due Date ${restoredDue}`
        : `Restored Lot ${lot_no} to normal FIFO`,
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (isSummaryBusy(err)) return summaryBusy(res);
    console.error("Error in POST /planning_summary/unassign_wip_due:", err);
    return res.status(500).json({
      status: "ERROR",
      data: null,
      message: err.message || "Internal server error",
    });
  } finally {
    client?.release();
  }
});

router.get("/summary", async (req, res) => {
  setNoCache(res);
  const { whereSql, params, error } = buildWhereClause(req.query);
  if (error) {
    return res.status(400).json({
      status: "ERROR",
      data: {},
      message: error,
    });
  }

  try {
    const sql = `
      SELECT
        COUNT(*)::int AS total_rows,
        COUNT(DISTINCT prd_name)::int AS total_products,
        COUNT(DISTINCT lot_no) FILTER (WHERE lot_no IS NOT NULL AND lot_no <> '')::int AS total_lots,
        COALESCE(SUM(net_required_pcs), 0)::float8 AS total_net_required,
        COALESCE(SUM(net_wip_qty), 0)::float8 AS total_net_wip,
        COUNT(*) FILTER (WHERE UPPER(priority) LIKE '%TOP%')::int AS top_count,
        COUNT(*) FILTER (WHERE UPPER(priority) = 'URGENT' OR priority = 'P1')::int AS urgent_count,
        COUNT(*) FILTER (WHERE UPPER(priority) = 'HIGH' OR priority = 'P2')::int AS high_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'WIP')::int AS wip_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'HOLD')::int AS hold_count,
        COUNT(*) FILTER (WHERE UPPER(lot_status) = 'PENDING')::int AS pending_count,
        to_char(MAX(updated_at), 'YYYY-MM-DD HH24:MI:SS') AS last_updated
      FROM planning.planning_summary
      ${whereSql}
    `;

    const { rows } = await query(sql, params);

    return res.json({
      status: "OK",
      data: rows[0] || {},
      message: "success",
    });
  } catch (err) {
    console.error("Error in GET /planning_summary/summary:", err);
    return res.status(500).json({
      status: "ERROR",
      data: {},
      message: err.message || "Internal server error",
    });
  }
});

/**
 * 🔽 3. GET /distinct_filters: ค่าตัวเลือกสำหรับ Filter Dropdowns (รองรับการกรองตาม item_prefix เหมือนหน้า SO Balance)
 */
router.get("/distinct_filters", async (req, res) => {
  setNoCache(res);
  const item_prefix = asStr(req.query.item_prefix);
  const params = [];
  let itemCondition = "";

  if (item_prefix !== "") {
    params.push(`${escapeLike(item_prefix)}%`);
    itemCondition = ` AND TRIM(item) LIKE $1 ESCAPE '\\'`;
  }

  try {
    const sql = `
      SELECT
        ARRAY(SELECT DISTINCT prd_name FROM planning.planning_summary WHERE prd_name IS NOT NULL AND (status IS NULL OR LOWER(status) != 'ready')${itemCondition} ORDER BY prd_name) AS products,
        ARRAY(
          SELECT DISTINCT lot_no FROM (
            SELECT lot_no FROM planning.planning_summary WHERE lot_no IS NOT NULL AND lot_no <> '' AND (status IS NULL OR LOWER(status) != 'ready')${itemCondition}
            UNION
            SELECT ls.lot_no FROM planning.planning_lot_skip ls WHERE ls.lot_no IS NOT NULL AND ls.lot_no <> ''${item_prefix !== "" ? ` AND EXISTS (SELECT 1 FROM planning.planning_summary ps WHERE ps.prd_name = ls.prd_name AND TRIM(ps.item) LIKE $1 ESCAPE '\\')` : ""}
          ) all_lots
          ORDER BY lot_no
        ) AS lot_nos,
        ARRAY(SELECT DISTINCT status FROM planning.planning_summary WHERE status IS NOT NULL AND status <> '' AND LOWER(status) != 'ready' ORDER BY status) AS statuses,
        ARRAY(SELECT priority FROM planning.planning_summary WHERE priority IS NOT NULL AND priority <> '' AND (status IS NULL OR LOWER(status) != 'ready') GROUP BY priority ORDER BY CASE UPPER(TRIM(priority)) WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'TOP' THEN 3 WHEN 'NEXT WEEK' THEN 4 WHEN 'NEXT PLAN' THEN 5 WHEN 'NORMAL' THEN 6 ELSE 999 END, priority) AS priorities,
        ARRAY(SELECT DISTINCT proc_disp FROM planning.planning_summary WHERE proc_disp IS NOT NULL AND TRIM(proc_disp) <> '' AND (status IS NULL OR LOWER(status) != 'ready')${itemCondition} ORDER BY proc_disp) AS processes,
        ARRAY(SELECT DISTINCT gate_name FROM planning.planning_summary WHERE gate_name IS NOT NULL AND TRIM(gate_name) <> '' AND (status IS NULL OR LOWER(status) != 'ready')${itemCondition} ORDER BY gate_name) AS gate_names,
        ARRAY(SELECT DISTINCT lot_status FROM planning.planning_summary WHERE lot_status IS NOT NULL AND lot_status <> '' AND (status IS NULL OR LOWER(status) != 'ready') ORDER BY lot_status) AS lot_statuses,
        ARRAY(SELECT DISTINCT factory_desc FROM planning.planning_summary WHERE factory_desc IS NOT NULL AND factory_desc <> '' AND (status IS NULL OR LOWER(status) != 'ready') ORDER BY factory_desc) AS factories
    `;

    const { rows } = await query(sql, params);
    const result = rows[0] || {
      products: [],
      lot_nos: [],
      statuses: [],
      priorities: [],
      processes: [],
      gate_names: [],
      lot_statuses: [],
      factories: [],
    };

    return res.json({
      status: "OK",
      data: result,
      message: "success",
    });
  } catch (err) {
    console.error("Error in GET /planning_summary/distinct_filters:", err);
    return res.status(500).json({
      status: "ERROR",
      data: {
        products: [],
        lot_nos: [],
        statuses: [],
        priorities: [],
        processes: [],
        gate_names: [],
        lot_statuses: [],
        factories: [],
      },
      message: err.message || "Internal server error",
    });
  }
});

module.exports = router;
