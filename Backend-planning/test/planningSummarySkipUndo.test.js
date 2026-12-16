const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");

const routePath = path.resolve(
  __dirname,
  "../routes/10.17.87.244/Planning System/Planning Summary/Planning Summary.js"
);

function createMockDb(initial = {}) {
  const summaryRows = (initial.summaryRows || []).map((r) => ({ ...r }));
  const wipRows = (initial.wipRows || []).map((r) => ({ ...r }));
  const skipRows = new Map(
    (initial.skipRows || []).map((r) => [r.lot_no, { ...r }])
  );
  const assignRows = new Map(
    (initial.assignRows || []).map((r) => [r.lot_no, { ...r }])
  );
  const poReturnRows = new Set(
    (initial.poReturnRows || []).map((r) => `${String(r.prd_name).trim()}|${r.due_date}`)
  );

  const likePatternToText = (val) =>
    String(val || "")
      .replace(/^%|%$/g, "")
      .replace(/\\([%_\\])/g, "$1")
      .toLowerCase();

  const queries = [];
  const runQuery = async (sql, params = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queries.push(normalized);

    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(normalized)) {
      return { rows: [] };
    }
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)\s+\w+$/i.test(normalized)) {
      return { rows: [] };
    }
    if (/^SET LOCAL lock_timeout/i.test(normalized)) {
      return { rows: [] };
    }
    if (/pg_advisory_xact_lock\(\$1::bigint\)/i.test(normalized)) {
      if (initial.lockError) {
        const err = new Error("canceling statement due to lock timeout");
        err.code = "55P03";
        throw err;
      }
      return { rows: [{}] };
    }
    if (/pg_try_advisory_xact_lock\(\$1::bigint\)/i.test(normalized)) {
      return { rows: [{ locked: !initial.lockBusy }] };
    }
    if (/^SELECT DISTINCT ps\.prd_name FROM planning\.planning_summary ps/i.test(normalized)) {
      return { rows: (initial.conflictProducts || []).map((prd_name) => ({ prd_name })) };
    }
    if (/AS max_updated_at/i.test(normalized)) {
      return { rows: [] };
    }
    if (/^CREATE TABLE IF NOT EXISTS planning\.planning_lot_assign/i.test(normalized)) {
      return { rows: [] };
    }
    if (/^ALTER TABLE planning\.planning_lot_skip\s+ADD COLUMN IF NOT EXISTS lot_snapshot/i.test(normalized)) {
      return { rows: [] };
    }

    if (/FROM planning\.wip_in_process\b.*WHERE (w\.)?prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      // Mirrors the SQL: the gate comes from the routing join, or (old query) from proc_disp
      const gateFromRouting = /planning\.prd_routing_master/i.test(normalized);
      return {
        rows: wipRows
          .filter((r) => r.prd_name === prd_name)
          .map((r) => ({ ...r, gate_name: gateFromRouting ? r.routing_gate ?? null : r.proc_disp ?? null })),
      };
    }

    if (/SELECT lot_no, lot_snapshot AS snapshot FROM planning\.planning_lot_skip WHERE prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      return {
        rows: Array.from(skipRows.values())
          .filter((r) => r.prd_name === prd_name && r.lot_snapshot)
          .map((r) => ({ lot_no: r.lot_no, snapshot: r.lot_snapshot })),
      };
    }

    if (/SELECT to_char\(MIN\(due_date\), 'YYYY-MM-DD'\) AS next_due_date FROM planning\.planning_summary/i.test(normalized)) {
      const [prd_name, due_date] = params;
      const candidates = summaryRows
        .filter(
          (r) =>
            r.prd_name === prd_name &&
            r.due_date > due_date &&
            (!r.status || r.status.toLowerCase() !== "ready")
        )
        .map((r) => r.due_date)
        .sort();
      return { rows: [{ next_due_date: candidates[0] || null }] };
    }

    if (/^INSERT INTO planning\.planning_lot_skip\b/i.test(normalized)) {
      const [prd_name, lot_no, due_date, skipped_due_date, seq, processName, skipped_by] = params;
      const existing = skipRows.get(lot_no);
      const nextSkippedDue =
        existing && existing.skipped_due_date > skipped_due_date
          ? existing.skipped_due_date
          : skipped_due_date;
      skipRows.set(lot_no, {
        prd_name,
        lot_no,
        due_date: due_date || null,
        skipped_due_date: nextSkippedDue,
        seq: seq ?? existing?.seq ?? null,
        process: processName ?? existing?.process ?? null,
        skipped_by,
        updated_at: new Date().toISOString(),
      });
      return { rows: [] };
    }

    if (/FROM planning\.planning_lot_skip\s+WHERE prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      return {
        rows: Array.from(skipRows.values())
          .filter((r) => r.prd_name === prd_name)
          .map((r) => ({
            lot_no: r.lot_no,
            skipped_due_date: r.skipped_due_date,
            seq: r.seq ?? null,
            process: r.process ?? null,
          })),
      };
    }

    if (/FROM planning\.planning_lot_skip\s+WHERE due_date IS NULL/i.test(normalized)) {
      return {
        rows: Array.from(skipRows.values())
          .filter((r) => !r.due_date)
          .map((r) => ({
            prd_name: r.prd_name,
            lot_no: r.lot_no,
            skipped_due_date: r.skipped_due_date,
            due_date: r.due_date,
            seq: r.seq ?? null,
            proc_disp: r.process ?? null,
            lot_snapshot: r.lot_snapshot ?? null,
          })),
      };
    }

    if (/^UPDATE planning\.planning_lot_skip SET due_date = \$2::date/i.test(normalized)) {
      const [lot_no, due_date, snapshotJson] = params;
      const existing = skipRows.get(lot_no);
      if (existing) {
        existing.due_date = due_date || null;
        existing.lot_snapshot = snapshotJson ? JSON.parse(snapshotJson) : null;
      }
      return { rows: [] };
    }

    if (/^DELETE FROM planning\.planning_lot_skip WHERE lot_no = \$1/i.test(normalized)) {
      skipRows.delete(params[0]);
      return { rows: [] };
    }

    if (/^INSERT INTO planning\.planning_lot_assign\b/i.test(normalized)) {
      const [prd_name, lot_no, target_due_date, original_due_date] = params;
      assignRows.set(lot_no, { prd_name, lot_no, target_due_date, original_due_date });
      return { rows: [] };
    }
    if (/^SELECT 1 FROM planning\.so_balance_po_return\b/i.test(normalized)) {
      if (initial.poReturnTableMissing) {
        const err = new Error('relation "planning.so_balance_po_return" does not exist');
        err.code = "42P01";
        throw err;
      }
      const [prd_name, due_date] = params;
      return { rows: poReturnRows.has(`${String(prd_name).trim()}|${due_date}`) ? [{ "?column?": 1 }] : [] };
    }
    if (/^SELECT 1 FROM planning\.planning_summary\b/i.test(normalized)) {
      const [prd_name, due_date] = params;
      const found = summaryRows.some(
        (r) =>
          r.prd_name === prd_name &&
          r.due_date === due_date &&
          (!r.status || r.status.toLowerCase() !== "ready")
      );
      return { rows: found ? [{ "?column?": 1 }] : [] };
    }
    if (/^DELETE FROM planning\.planning_lot_assign WHERE lot_no = \$1/i.test(normalized)) {
      const existing = assignRows.get(params[0]);
      assignRows.delete(params[0]);
      return { rows: existing ? [existing] : [] };
    }

    if (/FROM planning\.planning_lot_assign\s+WHERE prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      return {
        rows: Array.from(assignRows.values())
          .filter((r) => r.prd_name === prd_name)
          .map((r) => ({
            lot_no: r.lot_no,
            target_due_date: r.target_due_date,
            original_due_date: r.original_due_date || null,
          })),
      };
    }

    if (/^DELETE FROM planning\.planning_summary WHERE prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      for (let i = summaryRows.length - 1; i >= 0; i -= 1) {
        const r = summaryRows[i];
        if (
          r.prd_name === prd_name &&
          (!r.status || r.status.toLowerCase() !== "ready")
        ) {
          summaryRows.splice(i, 1);
        }
      }
      return { rows: [] };
    }

    if (/^INSERT INTO planning\.planning_summary\s*\(/i.test(normalized)) {
      const [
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
        yieldVal,
        lot_status,
        lot_problem,
        pending_reason,
      ] = params;
      summaryRows.push({
        prd_name,
        item,
        due_date,
        due_datetime: due_datetime || `${due_date} 00:00:00`,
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
        yield: yieldVal,
        lot_status,
        lot_problem,
        pending_reason,
        updated_at: "2026-11-18 16:00:00",
      });
      return { rows: [] };
    }

    // reallocateProductWithSkips and PO fallback queries for one product
    if (/FROM planning\.planning_summary WHERE prd_name = \$1/i.test(normalized)) {
      const [prd_name] = params;
      const rows = summaryRows
        .filter(
          (r) =>
            r.prd_name === prd_name &&
            (!r.status || r.status.toLowerCase() !== "ready")
        )
        .sort((a, b) => {
          const d = String(a.due_date).localeCompare(String(b.due_date));
          if (d !== 0) return d;
          const sA = a.seq ?? -999999;
          const sB = b.seq ?? -999999;
          if (sB !== sA) return sB - sA;
          return String(a.lot_no || "").localeCompare(String(b.lot_no || ""));
        })
        .map((r) => ({ ...r }));
      if (/LIMIT 1$/i.test(normalized)) {
        return { rows: rows.slice(0, 1) };
      }
      return { rows };
    }

    // GET /table query (supports buildWhereClause filters including waiting-skip EXISTS predicates)
    if (/ROW_NUMBER\(\) OVER/i.test(normalized) && /FROM planning\.planning_summary/i.test(normalized)) {
      const waitingSkipsList = Array.from(skipRows.values()).filter((s) => !s.due_date);

      const searchMatch = normalized.match(/prd_name ILIKE \$(\d+)/i);
      const lotOnlyMatch = !searchMatch ? normalized.match(/lot_no ILIKE \$(\d+)/i) : null;
      const procMatch = normalized.match(/proc_disp = \$(\d+)/i);
      const gateMatch = normalized.match(/gate_name = \$(\d+)/i);
      const lotStatusMatch = normalized.match(/lot_status = \$(\d+)/i);
      const statusMatch = normalized.match(/AND status = \$(\d+)/i);

      const rows = summaryRows
        .filter((r) => {
          if (r.status && r.status.toLowerCase() === "ready") return false;
          const prdWaiting = waitingSkipsList.filter((s) => s.prd_name === r.prd_name);

          if (searchMatch) {
            const needle = likePatternToText(params[Number(searchMatch[1]) - 1]);
            const hitDirect =
              (r.prd_name && r.prd_name.toLowerCase().includes(needle)) ||
              (r.lot_no && r.lot_no.toLowerCase().includes(needle));
            const hitWait =
              !r.lot_no &&
              prdWaiting.some((s) => s.lot_no && s.lot_no.toLowerCase().includes(needle));
            if (!hitDirect && !hitWait) return false;
          } else if (lotOnlyMatch) {
            const needle = likePatternToText(params[Number(lotOnlyMatch[1]) - 1]);
            const hitDirect = r.lot_no && r.lot_no.toLowerCase().includes(needle);
            const hitWait =
              !r.lot_no &&
              prdWaiting.some((s) => s.lot_no && s.lot_no.toLowerCase().includes(needle));
            if (!hitDirect && !hitWait) return false;
          }

          if (statusMatch) {
            const val = params[Number(statusMatch[1]) - 1];
            if (r.status !== val) return false;
          }

          if (procMatch) {
            const val = params[Number(procMatch[1]) - 1];
            const hitDirect = r.proc_disp === val;
            const hitWait = !r.lot_no && prdWaiting.some((s) => s.process === val);
            if (!hitDirect && !hitWait) return false;
          }

          if (gateMatch) {
            const val = params[Number(gateMatch[1]) - 1];
            const hitDirect = r.gate_name === val;
            const hitWait = !r.lot_no && prdWaiting.some((s) => s.process === val);
            if (!hitDirect && !hitWait) return false;
          }

          if (lotStatusMatch) {
            const val = params[Number(lotStatusMatch[1]) - 1];
            const hitDirect = r.lot_status === val;
            const hitWait =
              String(val).toUpperCase() === "PENDING" &&
              !r.lot_no &&
              prdWaiting.length > 0;
            if (!hitDirect && !hitWait) return false;
          }

          return true;
        })
        .sort((a, b) => {
          const d = String(a.due_date).localeCompare(String(b.due_date));
          if (d !== 0) return d;
          const p = String(a.prd_name).localeCompare(String(b.prd_name));
          if (p !== 0) return p;
          const sA = a.seq ?? -999999;
          const sB = b.seq ?? -999999;
          if (sB !== sA) return sB - sA;
          return String(a.lot_no || "").localeCompare(String(b.lot_no || ""));
        })
        .map((r, idx) => {
          const skip = r.lot_no ? skipRows.get(r.lot_no) : null;
          const assign = r.lot_no ? assignRows.get(r.lot_no) : null;
          return {
            ...r,
            id: idx + 1,
            skipped_due_date: skip ? skip.skipped_due_date : null,
            assigned_due_date: assign ? assign.target_due_date : null,
            original_due_date: assign ? assign.original_due_date || null : null,
          };
        });
      return { rows };
    }

    throw new Error(`Unhandled SQL in test mock: ${normalized}`);
  };

  return {
    intervals: [],
    pool: {
      query: runQuery,
      connect: async () => ({
        query: runQuery,
        release() {},
      }),
    },
    state: { summaryRows, skipRows, assignRows, queries },
  };
}

async function withPlanningSummaryApp(db, callback) {
  const context = {
    module: { exports: {} },
    exports: {},
    console,
    process,
    setInterval: (fn) => {
      db.intervals.push(fn);
      return 0;
    },
    clearInterval() {},
    require(name) {
      if (name === "express") return express;
      if (name === "../../config") return { pool_smart: db.pool };
      if (name === "../Auth/Auth") {
        return {
          verifyPlanner: (req, _res, next) => {
            req.user = { username: "planner-test", role: "Planner" };
            next();
          },
        };
      }
      if (name === "../WorkingDayCalendar/workingCalendar") {
        return {
          refreshPoCalendarFields: async (_client, poList) => {
            for (const po of poList) {
              if (po.base_day_left == null) po.base_day_left = po.first_day_left ?? 5;
              if (!po.base_priority) po.base_priority = po.first_priority || "Normal";
            }
          },
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    },
  };

  vm.runInNewContext(fs.readFileSync(routePath, "utf8"), context);
  const app = express();
  app.use(express.json());
  app.use(context.module.exports);

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await callback({
      baseUrl,
      get: async (urlPath) => {
        const res = await fetch(`${baseUrl}${urlPath}`);
        return { status: res.status, body: await res.json() };
      },
      post: async (urlPath, payload) => {
        const res = await fetch(`${baseUrl}${urlPath}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        return { status: res.status, body: await res.json() };
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("skip_due on only Due Date waits on need wip row and unskip_due restores original Lot", async () => {
  const db = createMockDb({
    summaryRows: [
      {
        prd_name: "PROD-A",
        item: "94-001",
        due_date: "2026-11-20",
        due_datetime: "2026-11-20 00:00:00",
        ship_to_p1: "2026-11-19",
        ship_to_p1_datetime: null,
        scan_in: "2026-11-18 08:00:00",
        priority: "Normal",
        day_left: 2,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "production plan",
        lot_no: "LOT-001",
        proc_disp: "PROC-A",
        seq: 10,
        net_wip_qty: 100,
        rem_wip_qty: 0,
        factory_desc: "FAC-1",
        prd_type: "FPC",
        gate_name: "FFPC",
        yield: 99,
        lot_status: "PENDING",
        lot_problem: "Machine down",
        pending_reason: "Waiting maintenance",
        updated_at: "2026-11-18 10:00:00",
      },
    ],
  });

  await withPlanningSummaryApp(db, async (api) => {
    const skipRes = await api.post("/skip_due", {
      prd_name: "PROD-A",
      lot_no: "LOT-001",
      due_date: "2026-11-20",
      seq: 10,
      process: "PROC-A",
    });

    assert.equal(skipRes.status, 200);
    assert.equal(skipRes.body.status, "OK");
    assert.equal(skipRes.body.data.new_due_date, null);
    assert.match(skipRes.body.message, /waiting for next Due Date/);

    // After skip, summary table has need wip row and Option A exposes waiting skipped lot metadata
    const tableAfterSkip = await api.get("/table");
    assert.equal(tableAfterSkip.status, 200);
    assert.equal(tableAfterSkip.body.data.length, 1);
    const waitRow = tableAfterSkip.body.data[0];
    assert.equal(waitRow.status, "need wip");
    assert.equal(waitRow.lot_no, null);
    assert.equal(waitRow.net_wip_qty, null);
    assert.equal(waitRow.skipped_due_date, "2026-11-20");
    assert.equal(waitRow.skipped_lot_no, "LOT-001");
    assert.equal(waitRow.skipped_lot_status, "PENDING");
    assert.equal(waitRow.skipped_lot_net_wip_qty, 100);
    assert.equal(waitRow.skipped_lot_proc_disp, "PROC-A");
    assert.equal(waitRow.skipped_lot_gate_name, "FFPC");
    assert.equal(waitRow.skipped_lot_problem, "Machine down");
    assert.equal(waitRow.skipped_pending_reason, "Waiting maintenance");

    // Filtered views (Lot Status = PENDING or searching by skipped lot number) must still show it
    const pendingFiltered = await api.get("/table?lot_status=PENDING");
    assert.equal(pendingFiltered.status, 200);
    assert.equal(pendingFiltered.body.data.length, 1);
    assert.equal(pendingFiltered.body.data[0].skipped_lot_no, "LOT-001");
    assert.equal(pendingFiltered.body.data[0].skipped_lot_net_wip_qty, 100);
    assert.equal(pendingFiltered.body.data[0].skipped_lot_proc_disp, "PROC-A");

    const lotFiltered = await api.get("/table?prd_name=LOT-001");
    assert.equal(lotFiltered.status, 200);
    assert.equal(lotFiltered.body.data.length, 1);
    assert.equal(lotFiltered.body.data[0].skipped_lot_no, "LOT-001");
    assert.equal(lotFiltered.body.data[0].skipped_lot_net_wip_qty, 100);
    assert.equal(lotFiltered.body.data[0].skipped_lot_proc_disp, "PROC-A");
  });

  // Simulate server restart (fresh router instance, relying on persisted DB snapshot) before Undo
  await withPlanningSummaryApp(db, async (api) => {
    const tableBeforeUndo = await api.get("/table");
    assert.equal(tableBeforeUndo.body.data[0].skipped_lot_no, "LOT-001");

    const undoRes = await api.post("/unskip_due", {
      prd_name: "PROD-A",
      lot_no: "LOT-001",
    });

    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.body.status, "OK");
    assert.equal(undoRes.body.data.restored_due_date, "2026-11-20");

    const tableAfterUndo = await api.get("/table");
    assert.equal(tableAfterUndo.status, 200);
    assert.equal(tableAfterUndo.body.data.length, 1);
    const restoredRow = tableAfterUndo.body.data[0];
    assert.equal(restoredRow.status, "production plan");
    assert.equal(restoredRow.due_date, "2026-11-20");
    assert.equal(restoredRow.lot_no, "LOT-001");
    assert.equal(restoredRow.net_wip_qty, 100);
    assert.equal(restoredRow.proc_disp, "PROC-A");
    assert.equal(restoredRow.gate_name, "FFPC");
    assert.equal(restoredRow.lot_status, "PENDING");
    assert.equal(restoredRow.lot_problem, "Machine down");
    assert.equal(restoredRow.pending_reason, "Waiting maintenance");
    assert.equal(restoredRow.skipped_due_date, null);
  });
});

test("skip_due does not falsely report full next Due Date and unskip_due restores original Due Date", async () => {
  const db = createMockDb({
    summaryRows: [
      {
        prd_name: "PROD-B",
        item: "94-002",
        due_date: "2026-11-20",
        due_datetime: "2026-11-20 00:00:00",
        ship_to_p1: "2026-11-19",
        ship_to_p1_datetime: null,
        scan_in: "2026-11-18 08:00:00",
        priority: "Normal",
        day_left: 2,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "production plan",
        lot_no: "LOT-001",
        proc_disp: "PROC-A",
        seq: 10,
        net_wip_qty: 100,
        rem_wip_qty: 0,
        factory_desc: "FAC-1",
        prd_type: "FPC",
        gate_name: "FFPC",
        yield: 98,
        lot_status: "PENDING",
        lot_problem: "Hold check",
        pending_reason: "QA check",
        updated_at: "2026-11-18 10:00:00",
      },
      {
        prd_name: "PROD-B",
        item: "94-002",
        due_date: "2026-11-25",
        due_datetime: "2026-11-25 00:00:00",
        ship_to_p1: "2026-11-24",
        ship_to_p1_datetime: null,
        scan_in: "2026-11-18 09:00:00",
        priority: "Normal",
        day_left: 7,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "production plan",
        lot_no: "LOT-002",
        proc_disp: "PROC-B",
        seq: 5,
        net_wip_qty: 100,
        rem_wip_qty: 0,
        factory_desc: "FAC-1",
        prd_type: "FPC",
        gate_name: "FFPC",
        yield: 99,
        lot_status: "WIP",
        lot_problem: "",
        pending_reason: "",
        updated_at: "2026-11-18 10:00:00",
      },
    ],
    assignRows: [
      {
        prd_name: "PROD-B",
        lot_no: "LOT-002",
        target_due_date: "2026-11-25",
        original_due_date: "2026-11-25",
      },
    ],
  });

  await withPlanningSummaryApp(db, async (api) => {
    const skipRes = await api.post("/skip_due", {
      prd_name: "PROD-B",
      lot_no: "LOT-001",
      due_date: "2026-11-20",
      seq: 10,
      process: "PROC-A",
    });

    assert.equal(skipRes.status, 200);
    assert.equal(skipRes.body.status, "OK");
    assert.equal(skipRes.body.data.new_due_date, null);
    assert.match(skipRes.body.message, /waiting for next Due Date/);
    assert.doesNotMatch(skipRes.body.message, /2026-11-25/);

    const tableAfterSkip = await api.get("/table");
    assert.equal(tableAfterSkip.body.data.length, 2);
    const due20Row = tableAfterSkip.body.data.find((r) => r.due_date === "2026-11-20");
    const due25Row = tableAfterSkip.body.data.find((r) => r.due_date === "2026-11-25");

    assert.equal(due20Row.status, "need wip");
    assert.equal(due20Row.lot_no, null);
    assert.equal(due20Row.skipped_lot_no, "LOT-001");
    assert.equal(due20Row.skipped_due_date, "2026-11-20");

    assert.equal(due25Row.status, "production plan");
    assert.equal(due25Row.lot_no, "LOT-002");

    const undoRes = await api.post("/unskip_due", {
      prd_name: "PROD-B",
      lot_no: "LOT-001",
    });

    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.body.data.restored_due_date, "2026-11-20");

    const tableAfterUndo = await api.get("/table");
    assert.equal(tableAfterUndo.body.data.length, 2);
    const restored20Row = tableAfterUndo.body.data.find((r) => r.due_date === "2026-11-20");
    assert.equal(restored20Row.status, "production plan");
    assert.equal(restored20Row.lot_no, "LOT-001");
    assert.equal(restored20Row.net_wip_qty, 100);
    assert.equal(restored20Row.skipped_due_date, null);
  });
});

test("skip_due when another Lot fills the Due Date still exposes waiting row across filters and unskip_due restores it", async () => {
  const db = createMockDb({
    summaryRows: [
      {
        prd_name: "PROD-C",
        item: "95-003",
        due_date: "2026-11-26",
        due_datetime: "2026-11-26 00:00:00",
        ship_to_p1: "2026-11-20",
        ship_to_p1_datetime: null,
        scan_in: null,
        priority: "Urgent",
        day_left: -6,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "production plan",
        lot_no: "LOT-PENDING",
        proc_disp: "MFPC",
        seq: 28,
        net_wip_qty: 100,
        rem_wip_qty: 0,
        factory_desc: "P1",
        prd_type: "SMT",
        gate_name: "MFPC",
        yield: 96.46,
        lot_status: "PENDING",
        lot_problem: null,
        pending_reason: "1.1 Demand down",
        updated_at: "2026-11-18 10:00:00",
      },
      {
        prd_name: "PROD-C",
        item: "95-003",
        due_date: "2026-11-26",
        due_datetime: "2026-11-26 00:00:00",
        ship_to_p1: "2026-11-20",
        ship_to_p1_datetime: null,
        scan_in: null,
        priority: "Urgent",
        day_left: -6,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "production plan",
        lot_no: "LOT-FILLER",
        proc_disp: "MFPC",
        seq: 20,
        net_wip_qty: 100,
        rem_wip_qty: 0,
        factory_desc: "P1",
        prd_type: "SMT",
        gate_name: "MFPC",
        yield: 99,
        lot_status: "WIP",
        lot_problem: null,
        pending_reason: null,
        updated_at: "2026-11-18 10:00:00",
      },
    ],
  });

  await withPlanningSummaryApp(db, async (api) => {
    const skipRes = await api.post("/skip_due", {
      prd_name: "PROD-C",
      lot_no: "LOT-PENDING",
      due_date: "2026-11-26",
      seq: 28,
      process: "MFPC",
    });

    assert.equal(skipRes.status, 200);
    assert.equal(skipRes.body.data.new_due_date, null);

    // No need wip row remains in planning_summary because LOT-FILLER satisfied all 100 pcs;
    // GET /table must still synthesize the waiting row so LOT-PENDING never disappears.
    const tableAll = await api.get("/table");
    assert.equal(tableAll.status, 200);
    const fillerRow = tableAll.body.data.find((r) => r.lot_no === "LOT-FILLER");
    const waitingRow = tableAll.body.data.find((r) => r.skipped_lot_no === "LOT-PENDING");
    assert.ok(fillerRow);
    assert.ok(waitingRow);
    assert.equal(waitingRow.status, "need wip");
    assert.equal(waitingRow.lot_no, null);
    assert.equal(waitingRow.net_wip_qty, null);
    assert.equal(waitingRow.skipped_due_date, "2026-11-26");
    assert.equal(waitingRow.skipped_lot_net_wip_qty, 100);
    assert.equal(waitingRow.skipped_lot_proc_disp, "MFPC");

    const pendingOnly = await api.get("/table?lot_status=PENDING");
    assert.equal(pendingOnly.status, 200);
    assert.equal(pendingOnly.body.data.length, 1);
    assert.equal(pendingOnly.body.data[0].skipped_lot_no, "LOT-PENDING");

    const lotSearch = await api.get("/table?prd_name=LOT-PENDING");
    assert.equal(lotSearch.status, 200);
    assert.equal(lotSearch.body.data.length, 1);
    assert.equal(lotSearch.body.data[0].skipped_lot_no, "LOT-PENDING");

    const undoRes = await api.post("/unskip_due", {
      prd_name: "PROD-C",
      lot_no: "LOT-PENDING",
    });
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.body.data.restored_due_date, "2026-11-26");

    const tableRestored = await api.get("/table");
    assert.equal(tableRestored.body.data.length, 1);
    assert.equal(tableRestored.body.data[0].lot_no, "LOT-PENDING");
  });
});

test("reads persisted lot_snapshot directly from planning_lot_skip across restarts", async () => {
  const db = createMockDb({
    summaryRows: [
      {
        prd_name: "PROD-SNAP",
        item: "94-999",
        due_date: "2026-11-28",
        due_datetime: "2026-11-28 00:00:00",
        ship_to_p1: "2026-11-27",
        ship_to_p1_datetime: null,
        scan_in: null,
        priority: "Normal",
        day_left: 4,
        po_bal: 100,
        inventory: 0,
        net_required_pcs: -100,
        cal_net_required: -100,
        status: "need wip",
        lot_no: null,
        proc_disp: null,
        seq: null,
        net_wip_qty: null,
        rem_wip_qty: null,
        factory_desc: null,
        prd_type: "FPC",
        gate_name: null,
        yield: null,
        lot_status: null,
        lot_problem: null,
        pending_reason: null,
        updated_at: "2026-11-18 10:00:00",
      },
    ],
    skipRows: [
      {
        prd_name: "PROD-SNAP",
        lot_no: "LOT-SNAP",
        due_date: null,
        skipped_due_date: "2026-11-28",
        seq: 12,
        process: "FIN",
        lot_snapshot: {
          lot_no: "LOT-SNAP",
          item: "94-999",
          proc_disp: "FIN",
          seq: 12,
          net_wip_qty: 100,
          factory_desc: "FAC-1",
          prd_type: "FPC",
          scan_in: null,
          gate_name: "FIN",
          yield: 98,
          lot_status: "PENDING",
          lot_problem: "Persisted issue",
          pending_reason: "Persisted reason",
          last_due_date: "2026-11-28",
        },
      },
    ],
  });

  await withPlanningSummaryApp(db, async (api) => {
    const tableRes = await api.get("/table");
    assert.equal(tableRes.status, 200);
    assert.equal(tableRes.body.data[0].skipped_lot_no, "LOT-SNAP");
    assert.equal(tableRes.body.data[0].skipped_lot_net_wip_qty, 100);
    assert.equal(tableRes.body.data[0].skipped_lot_problem, "Persisted issue");

    const undoRes = await api.post("/unskip_due", {
      prd_name: "PROD-SNAP",
      lot_no: "LOT-SNAP",
    });
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.body.data.restored_due_date, "2026-11-28");
    assert.equal(db.state.skipRows.has("LOT-SNAP"), false);
  });
});

test("GET /table uses deduplicated LEFT JOIN CTEs instead of per-row correlated subqueries", async () => {
  const db = createMockDb({ summaryRows: [] });

  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.get("/table");
    assert.equal(res.status, 200);
    const tableSql = db.state.queries.find(
      (q) => /ROW_NUMBER\(\) OVER/i.test(q) && /FROM planning\.planning_summary/i.test(q)
    );
    assert.ok(tableSql);
    assert.match(tableSql, /lot_skip_dedup AS \( SELECT DISTINCT ON \(lot_no\)/);
    assert.match(tableSql, /lot_assign_dedup AS \( SELECT DISTINCT ON \(lot_no\)/);
    assert.match(tableSql, /LEFT JOIN lot_skip_dedup ls ON ls\.lot_no = b\.lot_no/);
    assert.match(tableSql, /LEFT JOIN lot_assign_dedup la ON la\.lot_no = b\.lot_no/);
    assert.doesNotMatch(tableSql, /WHERE ls\.lot_no = planning\.planning_summary\.lot_no/);
    assert.doesNotMatch(tableSql, /WHERE la\.lot_no = planning\.planning_summary\.lot_no/);
  });
});

const summaryRow = (overrides) => ({
  prd_name: "PROD-F",
  item: "94-001",
  due_date: "2026-11-20",
  due_datetime: "2026-11-20 00:00:00",
  ship_to_p1: null,
  ship_to_p1_datetime: null,
  scan_in: null,
  priority: "Normal",
  day_left: 2,
  po_bal: 100,
  inventory: 0,
  net_required_pcs: -100,
  cal_net_required: -100,
  status: "production plan",
  lot_no: null,
  proc_disp: "PROC-A",
  seq: 10,
  net_wip_qty: 100,
  rem_wip_qty: 0,
  factory_desc: "FAC-1",
  prd_type: "FPC",
  gate_name: "FADL",
  yield: 99,
  lot_status: "WIP",
  lot_problem: null,
  pending_reason: null,
  updated_at: "2026-11-18 10:00:00",
  ...overrides,
});

const lotsByDue = (db) =>
  Object.fromEntries(
    db.state.summaryRows
      .filter((r) => r.lot_no)
      .map((r) => [r.lot_no, r.due_date])
  );

test("reallocation orders lots like planning_summary.py: seq, then scan_in past PRE_FFPC, then lot", async () => {
  // Same seq at FADL: LOT-200 scanned in first, so it takes the earlier due date even though LOT-100 sorts first.
  const db = createMockDb({
    summaryRows: [
      summaryRow({ lot_no: "LOT-100", scan_in: "2026-11-18 12:00:00" }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: "LOT-200", scan_in: "2026-11-17 08:00:00" }),
    ],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/unskip_due", { prd_name: "PROD-F", lot_no: "LOT-999" });
    assert.equal(res.status, 200);
  });
  assert.deepEqual(lotsByDue(db), { "LOT-200": "2026-11-20", "LOT-100": "2026-11-25" });
});

test("reallocation ignores scan_in at PRE_FFPC and orders those lots by lot number", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ lot_no: "LOT-200", gate_name: "PRE_FFPC", scan_in: "2026-11-17 08:00:00" }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: "LOT-100", gate_name: "PRE_FFPC", scan_in: "2026-11-18 12:00:00" }),
    ],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/unskip_due", { prd_name: "PROD-F", lot_no: "LOT-999" });
    assert.equal(res.status, 200);
  });
  assert.deepEqual(lotsByDue(db), { "LOT-100": "2026-11-20", "LOT-200": "2026-11-25" });
});

test("a lot restored from wip_in_process keeps its routing gate, not its process name", async () => {
  const db = createMockDb({
    summaryRows: [summaryRow({ lot_no: null, status: "need wip", net_wip_qty: null, gate_name: null })],
    wipRows: [{ prd_name: "PROD-F", lot_no: "LOT-300", proc_disp: "FADL1", routing_gate: "FADL", seq: 10, net_wip_qty: 100, lot_status: "WIP" }],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/unskip_due", { prd_name: "PROD-F", lot_no: "LOT-300" });
    assert.equal(res.status, 200);
  });
  const row = db.state.summaryRows.find((r) => r.lot_no === "LOT-300");
  assert.equal(row?.gate_name, "FADL");
});

// Node and planning_summary.py share this lock (planning_summary.py SUMMARY_WRITE_LOCK_KEY = 0x504C4E53554D4D59)
const SUMMARY_WRITE_LOCK_KEY = "5786085741084626265";

const lockCallsAfterBegin = (queries) => {
  const begin = queries.indexOf("BEGIN");
  return queries.slice(begin + 1, begin + 3);
};

for (const [route, body] of [
  ["/skip_due", { prd_name: "PROD-F", lot_no: "LOT-100", due_date: "2026-11-20", seq: 10 }],
  ["/unskip_due", { prd_name: "PROD-F", lot_no: "LOT-100" }],
  ["/assign_wip_due", { prd_name: "PROD-F", lot_no: "LOT-100", target_due_date: "2026-11-25" }],
  ["/unassign_wip_due", { prd_name: "PROD-F", lot_no: "LOT-100" }],
]) {
  test(`${route} takes the planning_summary write lock before it reads or writes`, async () => {
    const db = createMockDb({
      summaryRows: [
        summaryRow({ lot_no: "LOT-100", scan_in: "2026-11-18 12:00:00" }),
        summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: null, status: "need wip", net_wip_qty: null }),
      ],
      assignRows: route === "/unassign_wip_due"
        ? [{ prd_name: "PROD-F", lot_no: "LOT-100", target_due_date: "2026-11-20" }]
        : [],
    });
    let lockParams = null;
    const query = db.pool.query;
    const spy = async (sql, params) => {
      if (/pg_advisory_xact_lock/.test(sql)) lockParams = params;
      return query(sql, params);
    };
    db.pool.query = spy;
    db.pool.connect = async () => ({ query: spy, release() {} });
    await withPlanningSummaryApp(db, async (api) => {
      const res = await api.post(route, body);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });
    const [timeout, lock] = lockCallsAfterBegin(db.state.queries);
    assert.match(timeout, /^SET LOCAL lock_timeout = '30s'$/);
    assert.equal(lock, "SELECT pg_advisory_xact_lock($1::bigint)");
    // lockParams comes from the route's vm context, so compare its items, not the array itself
    assert.deepEqual([...lockParams], [SUMMARY_WRITE_LOCK_KEY]);
  });
}

test("a Skip that waits too long for the rebuild answers 503 SUMMARY_BUSY", async () => {
  const db = createMockDb({
    lockError: true,
    summaryRows: [summaryRow({ lot_no: "LOT-100" })],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/skip_due", { prd_name: "PROD-F", lot_no: "LOT-100", due_date: "2026-11-20" });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "SUMMARY_BUSY");
  });
  assert.equal(db.state.queries.includes("ROLLBACK"), true);
  assert.equal(db.state.queries.some((q) => q.startsWith("INSERT INTO planning.planning_lot_skip")), false);
});

const runConflictPoll = async (db) => {
  // Each app load adds its own timers; run the change poll of the module loaded here.
  const first = db.intervals.length;
  await withPlanningSummaryApp(db, async (api) => {
    // The poll runs only while a page listens on /stream
    const controller = new AbortController();
    const stream = await fetch(`${api.baseUrl}/stream`, { signal: controller.signal });
    try {
      // The first interval is the module's change poll; /stream adds its own heartbeat after it
      await db.intervals[first]();
    } finally {
      controller.abort();
      await stream.body?.cancel().catch(() => {});
    }
  });
};

test("the conflict poll re-allocates under the write lock", async () => {
  const db = createMockDb({
    conflictProducts: ["PROD-F"],
    summaryRows: [summaryRow({ lot_no: "LOT-100" })],
  });
  await runConflictPoll(db);
  // No lock_timeout here: the poll only tries the lock
  const [lock] = lockCallsAfterBegin(db.state.queries);
  assert.equal(lock, "SELECT pg_try_advisory_xact_lock($1::bigint) AS locked");
  assert.equal(db.state.queries.some((q) => q.startsWith("DELETE FROM planning.planning_summary")), true);
});

test("the conflict poll skips its turn while planning_summary.py holds the lock", async () => {
  const db = createMockDb({
    lockBusy: true,
    conflictProducts: ["PROD-F"],
    summaryRows: [summaryRow({ lot_no: "LOT-100" })],
  });
  await runConflictPoll(db);
  assert.equal(db.state.queries.some((q) => q.startsWith("DELETE FROM planning.planning_summary")), false);
  assert.equal(db.state.queries.includes("ROLLBACK"), true);
});

test("skip_due removes the lot's Assign Due, so the skip moves it to the next due date", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ lot_no: "LOT-100", scan_in: "2026-11-18 12:00:00" }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: null, status: "need wip", net_wip_qty: null }),
    ],
    assignRows: [{ prd_name: "PROD-F", lot_no: "LOT-100", target_due_date: "2026-11-20", original_due_date: "2026-11-25" }],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/skip_due", { prd_name: "PROD-F", lot_no: "LOT-100", due_date: "2026-11-20", seq: 10 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.new_due_date, "2026-11-25");
    assert.equal(res.body.data.unassigned_due_date, "2026-11-20");
    assert.match(res.body.message, /Assign Due .* removed/);
  });
  assert.equal(db.state.assignRows.has("LOT-100"), false);
  assert.equal(db.state.skipRows.get("LOT-100")?.skipped_due_date, "2026-11-20");
  assert.deepEqual(lotsByDue(db), { "LOT-100": "2026-11-25" });
});

test("skip_due on a lot without Assign Due reports no removed assignment", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ lot_no: "LOT-100" }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: null, status: "need wip", net_wip_qty: null }),
    ],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/skip_due", { prd_name: "PROD-F", lot_no: "LOT-100", due_date: "2026-11-20", seq: 10 });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.unassigned_due_date, null);
    assert.doesNotMatch(res.body.message, /Assign Due/);
  });
});

test("assign_wip_due rejects a target due date marked as PO Return (OPR) in so_balance_po_return", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ prd_name: "OPR-054S-0B", due_date: "2027-02-01", due_datetime: "2027-02-01 00:00:00", lot_no: "LOT-100", lot_status: "WIP" }),
      summaryRow({ prd_name: "OPR-054S-0B", due_date: "2027-02-03", due_datetime: "2027-02-03 00:00:00", lot_no: null, status: "need wip", net_wip_qty: null }),
    ],
    poReturnRows: [{ prd_name: "OPR-054S-0B", due_date: "2027-02-03" }],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/assign_wip_due", {
      prd_name: "OPR-054S-0B",
      lot_no: "LOT-100",
      target_due_date: "2027-02-03",
      original_due_date: "2027-02-01",
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "PO_RETURN_DUE_DATE");
  });
  assert.equal(db.state.assignRows.size, 0);
  assert.equal(db.state.queries.includes("ROLLBACK"), true);
});

test("assign_wip_due succeeds gracefully when planning.so_balance_po_return table does not exist yet (42P01)", async () => {
  const db = createMockDb({
    poReturnTableMissing: true,
    summaryRows: [
      summaryRow({ lot_no: "LOT-100", lot_status: "WIP" }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: null, status: "need wip", net_wip_qty: null }),
    ],
  });
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/assign_wip_due", {
      prd_name: "PROD-F",
      lot_no: "LOT-100",
      target_due_date: "2026-11-25",
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.target_due_date, "2026-11-25");
  });
  assert.equal(db.state.queries.includes("ROLLBACK TO SAVEPOINT sp_po_return_check"), true);
});

test("assign_wip_due rejects a target due date that is missing or ready in planning_summary", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ lot_no: "LOT-100", lot_status: "WIP" }),
      summaryRow({ due_date: "2026-11-28", due_datetime: "2026-11-28 00:00:00", lot_no: null, status: "ready", net_wip_qty: null }),
    ],
  });
  await withPlanningSummaryApp(db, async (api) => {
    for (const target_due_date of ["2026-11-28", "2026-12-01"]) {
      const res = await api.post("/assign_wip_due", {
        prd_name: "PROD-F",
        lot_no: "LOT-100",
        target_due_date,
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, "DUE_DATE_NOT_AVAILABLE");
    }
  });
  assert.equal(db.state.assignRows.size, 0);
});

test("assign_wip_due rolls back with 409 ASSIGN_NOT_APPLIED instead of fake 200 when the lot cannot be placed", async () => {
  const db = createMockDb({
    summaryRows: [
      summaryRow({ due_date: "2026-11-20", lot_no: "LOT-A", lot_status: "WIP", net_required_pcs: -100, net_wip_qty: 100 }),
      summaryRow({ due_date: "2026-11-25", due_datetime: "2026-11-25 00:00:00", lot_no: "LOT-B", lot_status: "WIP", net_required_pcs: -100, net_wip_qty: 100 }),
    ],
    assignRows: [{ prd_name: "PROD-F", lot_no: "LOT-B", target_due_date: "2026-11-25", original_due_date: "2026-11-25" }],
  });
  // LOT-B (higher seq/same seq earlier? Give LOT-B higher seq) already fills 2026-11-25 completely, so LOT-A cannot fit on 2026-11-25
  db.state.summaryRows[0].seq = 5;
  db.state.summaryRows[1].seq = 20;
  await withPlanningSummaryApp(db, async (api) => {
    const res = await api.post("/assign_wip_due", {
      prd_name: "PROD-F",
      lot_no: "LOT-A",
      target_due_date: "2026-11-25",
    });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, "ASSIGN_NOT_APPLIED");
  });
  assert.equal(db.state.queries.includes("ROLLBACK"), true);
});

test("an Assign whose target needs no WIP is ignored, not deleted, and applies again when the target returns", async () => {
  const db = createMockDb({
    conflictProducts: ["OPR-054S-0B"],
    summaryRows: [
      // Due 2027-02-03 disappeared (e.g. PO Return / Ready / SO closed); 2027-02-01 now shows need wip
      summaryRow({
        prd_name: "OPR-054S-0B",
        due_date: "2027-02-01",
        due_datetime: "2027-02-01 00:00:00",
        status: "need wip",
        lot_no: null,
        net_required_pcs: -100,
        cal_net_required: -100,
        net_wip_qty: null,
      }),
    ],
    assignRows: [
      { prd_name: "OPR-054S-0B", lot_no: "LOT-999", target_due_date: "2027-02-03", original_due_date: "2027-02-01" },
    ],
    wipRows: [
      {
        prd_name: "OPR-054S-0B",
        item: "94001",
        lot_no: "LOT-999",
        proc_disp: "FFPC",
        routing_gate: "FFPC",
        seq: 10,
        net_wip_qty: 100,
        factory_desc: "A1",
        prd_type: "FPC",
        scan_in: "2027-01-10 08:00:00",
        yield: 100,
        lot_status: "WIP",
        lot_problem: null,
        pending_reason: null,
      },
    ],
  });
  await runConflictPoll(db);
  // The Assign is kept, and LOT-999 goes back into FIFO on 2027-02-01 (no fake need wip)
  assert.equal(db.state.assignRows.get("LOT-999")?.target_due_date, "2027-02-03");
  assert.deepEqual(lotsByDue(db), { "LOT-999": "2027-02-01" });
  assert.equal(db.state.summaryRows.some((r) => r.status === "need wip"), false);

  // The target needs WIP again (e.g. stock moved to another order): the kept Assign applies again
  db.state.summaryRows.push(summaryRow({
    prd_name: "OPR-054S-0B",
    due_date: "2027-02-03",
    due_datetime: "2027-02-03 00:00:00",
    status: "need wip",
    lot_no: null,
    net_required_pcs: -100,
    cal_net_required: -100,
    net_wip_qty: null,
  }));
  await runConflictPoll(db);
  assert.deepEqual(lotsByDue(db), { "LOT-999": "2027-02-03" });
});
