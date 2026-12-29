const express = require("express");
const zlib = require("node:zlib");
const { promisify } = require("node:util");
const { createInGateRoutingRouter } = require("../Planning In Gate/inGateRouting");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const gzipAsync = promisify(zlib.gzip);
const { createGateTableCache } = require("../Planning Summary Gate/gateTableCache");
const { createCapacityLoadProfiler } = require("./capacityLoadPerformance");
const { createPresenceRouter } = require("./capacityLevelingPresence");
const { createSharedDraftRouter, clearSharedDrafts, findUnseenDrafts, readDraftVersions } = require("./capacityLevelingSharedDraft");
const { createLotNoteRouter } = require("./capacityLevelingLotNotes");
const { createShiftNoteRouter } = require("./capacityLevelingShiftNotes");
const { createLotStatusRouter } = require("./capacityLevelingLotStatus");
const {
  createExcludedNeedWipStore,
  excludedNeedKey,
  filterExcludedNeedWipRows,
} = require("./capacityLevelingExcludedNeedWip");
const { buildLevelingView } = require("./capacityLevelingView");
const { buildSavedMoveHistory } = require("./capacityLevelingHistory");
const { createPlanStore } = require("./capacityLevelingStore");
const {
  cardRowsById, buildRevisionCards, cardsSignature, shiftOverridesSignature, newChanges, restoreChanges, gateView, baselineRowsFor,
} = require("./capacityLevelingPlanMerge");
const {
  LEVELING_GATES, SHIFTS, MC_TYPE_GATES, LINE_MP_GATES, ValidationError,
  isDate, dayCapacity, buildCapacityConfig, parseSettingsPayload, sameShift, sameMcTypes, fitMcNos, dailyMcOverMachines,
  arrivalWorkKey, buildArrivalCards, arrivalEndDate, parseGateSavePayload, resolveBoardCardOrder,
  mergeLiveStatusIntoLockedRows, keepPassedLockedRows, firstDayOfPreviousMonth, attachRouteRuntimes, attachProductMachineMeta, dropUnroutedFromSnapshot,
  consolidateLotArrivals, consolidateLotMoves, carryMovesToNewCards, renameMoveHistory,
} = require("./capacityLeveling");
const { isMpGate, worseMpDays } = require("./mpLines");
const { ROUTED_SUMMARY_GATE_SQL } = require("../Planning Summary Gate/routedGates");

// Arrival dates must never reuse plans saved as release dates. Still sent by the client and checked.
const PLAN_METHOD = "gate_arrival_max_target_v1";
const PLAN_LOCK_KEY = 0x504c4e4c564c; // Serializes capacity and plan writers.
const MAX_RANGE_DAYS = 62;
// Special days older than this are kept on record but no longer read or edited.
const SPECIAL_WINDOW_DAYS = 62;

// One row per gate and shift (planning.capacity_setting) and one row per special date
// (planning.capacity_special_day). Both are changed in place; no history is kept.
const SETTINGS_SQL = `
  SELECT gate_name, shift_code, is_open, mc, mc_types, mc_nos, manpower, shift_minutes::float8, ot_on, ot_minutes::float8,
         break1_on, break1_minutes::float8, break2_on, break2_minutes::float8, lunch_on, lunch_minutes::float8,
         efficiency::float8
  FROM planning.capacity_setting
  WHERE gate_name = ANY($1)`;

const SPECIAL_DAY_SQL = `
  SELECT gate_name, shift_code, to_char(special_date, 'YYYY-MM-DD') AS special_date, day_type, mc, mc_types
  FROM planning.capacity_special_day
  WHERE gate_name = ANY($1) AND special_date >= CURRENT_DATE - ${SPECIAL_WINDOW_DAYS}`;

const UPSERT_SETTING_SQL = `
  INSERT INTO planning.capacity_setting (
    gate_name, shift_code, is_open, mc, mc_types, manpower, shift_minutes, ot_on, ot_minutes,
    break1_on, break1_minutes, break2_on, break2_minutes, lunch_on, lunch_minutes, efficiency,
    updated_by, updated_by_name, mc_nos, updated_at
  ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, CURRENT_TIMESTAMP)
  ON CONFLICT (gate_name, shift_code) DO UPDATE SET
    is_open = EXCLUDED.is_open, mc = EXCLUDED.mc, mc_types = EXCLUDED.mc_types, mc_nos = EXCLUDED.mc_nos,
    manpower = EXCLUDED.manpower,
    shift_minutes = EXCLUDED.shift_minutes, ot_on = EXCLUDED.ot_on, ot_minutes = EXCLUDED.ot_minutes,
    break1_on = EXCLUDED.break1_on, break1_minutes = EXCLUDED.break1_minutes,
    break2_on = EXCLUDED.break2_on, break2_minutes = EXCLUDED.break2_minutes,
    lunch_on = EXCLUDED.lunch_on, lunch_minutes = EXCLUDED.lunch_minutes, efficiency = EXCLUDED.efficiency,
    updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name, updated_at = CURRENT_TIMESTAMP`;

const settingParams = (gate, code, shift, actor, actorName) => [
  gate, code, shift.enabled, shift.mcLines, shift.mcTypes ? JSON.stringify(shift.mcTypes) : null, shift.manpower,
  shift.minPerShift, shift.otEnabled, shift.otMinutes, shift.break1, shift.break1Min, shift.break2, shift.break2Min,
  shift.lunch, shift.lunchMin, shift.efficiency, actor, actorName,
  shift.mcNos?.length ? JSON.stringify(shift.mcNos) : null,
];

// The machines a gate can choose from in Capacity Configuration. A gate with none here shows
// only its MC count. Display order only, so no COLLATE is needed.
const MACHINES_SQL = `
  SELECT DISTINCT TRIM(mc_no) AS mc_no, NULLIF(TRIM(mc_type), '') AS mc_type, TRIM(gate) AS gate
  FROM planning.machines_classify
  WHERE TRIM(gate) = ANY($1) AND NULLIF(TRIM(mc_no), '') IS NOT NULL
  ORDER BY gate, mc_no`;

// Which of the given machines belong to which gate, to check a save.
const MACHINE_GATES_SQL = `
  SELECT DISTINCT TRIM(mc_no) AS mc_no, TRIM(gate) AS gate
  FROM planning.machines_classify
  WHERE TRIM(mc_no) = ANY($1)`;

// The dates of one gate and shift set in one statement: a day type (off / ot / work) and/or a
// machine count for that date (per type too on a gate in MC_TYPE_GATES). A date with neither is
// deleted instead.
const UPSERT_SPECIAL_DAYS_SQL = `
  INSERT INTO planning.capacity_special_day (
    gate_name, shift_code, special_date, day_type, mc, mc_types, updated_by, updated_by_name, updated_at
  )
  SELECT $1, $2, d.special_date, d.day_type, d.mc, d.mc_types, $7, $8, CURRENT_TIMESTAMP
  FROM unnest($3::date[], $4::varchar[], $5::int[], $6::jsonb[]) AS d(special_date, day_type, mc, mc_types)
  ON CONFLICT (gate_name, shift_code, special_date) DO UPDATE SET
    day_type = EXCLUDED.day_type, mc = EXCLUDED.mc, mc_types = EXCLUDED.mc_types, updated_by = EXCLUDED.updated_by,
    updated_by_name = EXCLUDED.updated_by_name, updated_at = CURRENT_TIMESTAMP`;

const DELETE_SPECIAL_DAYS_SQL = `
  DELETE FROM planning.capacity_special_day
  WHERE gate_name = $1 AND shift_code = $2 AND special_date = ANY($3::date[])`;

// Summary Gate already resolves the routing-specific lead time from the gate master.
// Keep every allocation for the arrival grid; board cards group the same physical lot and source arrival date.
// Gates outside the product routing are skipped (see routedGates.js) before previous/next gates are
// linked, so an FFPC -> FIN product links FIN to FFPC rather than to FVAC or FADL.
const WORKS_SQL = `
  WITH base AS (
    SELECT g.*,
           LAG(g.gate_name) OVER w AS prev_gate,
           LAG(g.must_out) OVER w AS prev_must_out,
           LAG(g.arrive_by) OVER w AS prev_arrive_by,
           LEAD(g.arrive_by) OVER w AS next_arrive_by,
           LEAD(g.must_out) OVER w AS next_must_out,
           LEAD(g.gate_name) OVER w AS routed_next_gate
    FROM (${ROUTED_SUMMARY_GATE_SQL}) g
    -- Real lots can have different per-gate pri ranks (e.g. FVAC vs FADL vs FIN), so link sibling gates
    -- by (prd_name, lot_no, due_date, status) and keep pri only for Need WIP / unidentified rows.
    WINDOW w AS (
      PARTITION BY g.prd_name,
                   TRIM(COALESCE(g.lot_no, '')),
                   g.due_date,
                   g.status,
                   CASE
                     WHEN g.gate_state = 'need_wip'
                       OR g.lot_no IS NULL
                       OR TRIM(g.lot_no) = ''
                       OR UPPER(TRIM(g.lot_no)) = 'NEED WIP'
                     THEN g.pri
                     ELSE NULL
                   END
      ORDER BY g.gate_order
    )
  ), works AS (
    SELECT ROW_NUMBER() OVER (ORDER BY gate_order, pri) AS rn, *
    FROM base
    WHERE gate_name = ANY($1) AND gate_state <> 'passed'
  )
  SELECT w.pri, w.gate_order, to_jsonb(w)->>'po_no' AS po_no,
         w.prd_name, w.item, w.lot_no, to_char(w.due_date, 'YYYY-MM-DD') AS due_date, w.status,
         w.pcs_per_sheet::float8 AS pcs_per_sheet,
         w.qty::float8 AS qty, CEIL(w.qty / NULLIF(w.pcs_per_sheet, 0))::float8 AS sheets,
         w.gate_name, w.gate_state, w.process_group, w.prd_category, w.current_gate, w.proc_disp, w.is_hold,
         w.rem_proc_in_gate, w.total_proc_in_gate,
         to_char(w.arrive_by, 'YYYY-MM-DD') AS arrive_by, to_char(w.must_out, 'YYYY-MM-DD') AS must_out,
         to_char(w.prev_arrive_by, 'YYYY-MM-DD') AS prev_arrive_by,
         to_char(w.next_arrive_by, 'YYYY-MM-DD') AS next_arrive_by,
         w.prev_gate, to_char(w.prev_must_out, 'YYYY-MM-DD') AS prev_must_out,
         COALESCE(w.routed_next_gate, w.next_gate) AS next_gate, to_char(w.next_must_out, 'YYYY-MM-DD') AS next_must_out,
         w.lead_days
  FROM works w
  ORDER BY w.rn`;

// Lightweight live status query used when every leveled gate is already saved and no gate is
// syncing/resetting: mergeLiveStatusIntoLockedRows only reads live status columns of real lots
// and skips Need WIP / empty lot_no rows, avoiding expensive WINDOW LAG/LEAD and unused columns.
const LIVE_STATUS_SQL = `
  SELECT g.pri, g.gate_order, to_jsonb(g)->>'po_no' AS po_no,
         g.prd_name, g.item, g.lot_no, to_char(g.due_date, 'YYYY-MM-DD') AS due_date, g.status,
         g.qty::float8 AS qty, CEIL(g.qty / NULLIF(g.pcs_per_sheet, 0))::float8 AS sheets,
         g.gate_name, g.gate_state, g.current_gate, g.proc_disp, g.is_hold,
         g.rem_proc_in_gate, g.total_proc_in_gate
  FROM (${ROUTED_SUMMARY_GATE_SQL}) g
  WHERE g.gate_name = ANY($1)
    AND g.gate_state <> 'passed'
    AND g.gate_state <> 'need_wip'
    AND g.lot_no IS NOT NULL
    AND TRIM(g.lot_no) <> ''
    AND UPPER(TRIM(g.lot_no)) <> 'NEED WIP'`;

const allLeveledGatesSaved = (current) => {
  if (!Array.isArray(current) || current.length < LEVELING_GATES.length) return false;
  const saved = new Set(current.map((row) => row.gate_name));
  return LEVELING_GATES.every((gate) => saved.has(gate));
};

// Gate load uses only the gate's own process: the last routing step of each gate group
// (rem_proc_in_gate = 1), hours/lot = pcs_lot / uph, using the real uph of that step. The other
// steps of the gate add no load. A gate step without uph uses uph_wc instead: smartfactory
// prd_routing_master copies it, undivided, from the nearest earlier step with uph in the same gate and wc
// (an MFIN whose std time IE recorded as "MINT+MFIN" on the MINT row); uph_wc_from names that step.
// prd_routing_master keeps no runtime column (uph_calc, runtime_per_hr and runtime_per_days were dropped
// on 2026-12-10); runtime_per_hr below is only an alias.
// Every gate group is read so a gate missing from a routed product is known to be never visited.
const ROUTE_RUNTIME_SQL = `
  SELECT prd_name, gate_name,
         (MAX(pcs_lot / NULLIF(COALESCE(NULLIF(uph, 0), uph_wc), 0)) FILTER (WHERE rem_proc_in_gate = 1))::float8 AS runtime_per_hr,
         (MAX(pcs_lot) FILTER (WHERE rem_proc_in_gate = 1))::float8 AS pcs_lot,
         BOOL_OR(UPPER(TRIM(proc_disp)) = 'TF-2') AS has_tf2,
         BOOL_OR(UPPER(TRIM(proc_disp)) = 'AT-TF-2') AS has_at_tf2
  FROM planning.prd_routing_master
  WHERE prd_name = ANY($1::text[])
  GROUP BY prd_name, gate_name`;

// The IE sheet's MP (people working one lot) per product at the LINE_MP_GATES gates. A row names its
// gate in `gate`, or failing that in `process`; when a product has several rows, the one whose process
// is the gate itself wins, then the largest mp. DISTINCT ON only picks one row, so no COLLATE is needed.
const PRODUCT_MP_SQL = `
  SELECT DISTINCT ON (prd_name, gate_name) prd_name, gate_name, mp
  FROM (
    SELECT TRIM(product) AS prd_name, COALESCE(NULLIF(TRIM(gate), ''), TRIM(process)) AS gate_name,
           TRIM(process) AS process, mp::float8 AS mp
    FROM planning.prd_process_resource
    WHERE TRIM(product) = ANY($2::text[])
  ) resource
  WHERE gate_name = ANY($1::text[])
  ORDER BY prd_name, gate_name, (process = gate_name) DESC, mp DESC NULLS LAST`;

const readRouteRows = async (db, prdNames) => {
  const products = [...new Set(prdNames.filter((name) => typeof name === "string" && name))];
  if (!products.length) return [];
  const rows = (await db.query(ROUTE_RUNTIME_SQL, [products])).rows;
  const mpGates = Object.keys(LINE_MP_GATES);
  const mpProducts = [...new Set(rows.filter((row) => mpGates.includes(row.gate_name)).map((row) => row.prd_name))];
  if (!mpProducts.length) return rows;
  // Without the table every product counts its gate's default mp (LINE_MP_GATES).
  const mpRows = await db.query(PRODUCT_MP_SQL, [mpGates, mpProducts]).then((res) => res?.rows ?? [], (error) => {
    console.warn(`[capacity-leveling] prd_process_resource mp unreadable, using default mp: ${error.message}`);
    return [];
  });
  const mpByKey = new Map(mpRows.map((row) => [`${row.prd_name}\u0000${row.gate_name}`, row.mp]));
  return rows.map((row) => (mpGates.includes(row.gate_name)
    ? { ...row, mp: mpByKey.get(`${row.prd_name}\u0000${row.gate_name}`) ?? null }
    : row));
};

// Per-product machine type (planning.prd_process_resource, e.g. AT-FVAC Q-CURE / P-TYPE) and
// fixed machines (planning.prd_process_machine). Both tables are optional master data added in
// DBeaver; missing tables degrade gracefully to empty rows.
const PRODUCT_MC_TYPE_SQL = `
  SELECT DISTINCT TRIM(product) AS prd_name, TRIM(gate) AS gate_name, NULLIF(TRIM(mc_type), '') AS mc_type
  FROM planning.prd_process_resource
  WHERE TRIM(gate) = ANY($1::text[])
    AND TRIM(product) = ANY($2::text[])
    AND NULLIF(TRIM(mc_type), '') IS NOT NULL`;

const PRODUCT_FIXED_MACHINES_SQL = `
  SELECT TRIM(product) AS prd_name, TRIM(process) AS gate_name,
         array_agg(DISTINCT TRIM(mc_no)) AS mc_nos
  FROM planning.prd_process_machine
  WHERE TRIM(process) = ANY($1::text[])
    AND TRIM(product) = ANY($2::text[])
    AND NULLIF(TRIM(mc_no), '') IS NOT NULL
  GROUP BY TRIM(product), TRIM(process)`;

const readProductMachineMeta = async (db, rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return { resourceRows: [], fixedMachineRows: [] };
  const mcTypeGates = Object.keys(MC_TYPE_GATES);
  const typeProducts = [...new Set(
    rows.filter((row) => mcTypeGates.includes(row.gate_name) && typeof row.prd_name === "string" && row.prd_name.trim())
      .map((row) => row.prd_name.trim())
  )];
  const gatesPresent = [...new Set(rows.map((row) => row.gate_name).filter((g) => typeof g === "string" && g))];
  const allProducts = [...new Set(
    rows.map((row) => (typeof row.prd_name === "string" ? row.prd_name.trim() : "")).filter(Boolean)
  )];
  const [resourceRes, fixedRes] = await Promise.all([
    typeProducts.length
      ? db.query(PRODUCT_MC_TYPE_SQL, [mcTypeGates, typeProducts]).catch(() => ({ rows: [] }))
      : Promise.resolve({ rows: [] }),
    gatesPresent.length && allProducts.length
      ? db.query(PRODUCT_FIXED_MACHINES_SQL, [gatesPresent, allProducts]).catch(() => ({ rows: [] }))
      : Promise.resolve({ rows: [] }),
  ]);
  return {
    resourceRows: Array.isArray(resourceRes?.rows) ? resourceRes.rows : [],
    fixedMachineRows: Array.isArray(fixedRes?.rows) ? fixedRes.rows : [],
  };
};

const withProductMachineMeta = async (db, rows) => {
  const { resourceRows, fixedMachineRows } = await readProductMachineMeta(db, rows);
  return attachProductMachineMeta(rows, resourceRows, fixedMachineRows);
};

const withRouteRuntimes = async (db, rows) => attachRouteRuntimes(rows, await readRouteRows(db, rows.map((row) => row.prd_name)));

const SOURCE_CHECK_SQL = `
  SELECT gate_name, lot_no, arrive_by, must_out, prd_name, due_date, process_group, prd_category, gate_state
  FROM (
    SELECT DISTINCT ON (g.gate_name, TRIM(g.lot_no))
           g.gate_name,
           TRIM(g.lot_no) AS lot_no,
           to_char(g.arrive_by, 'YYYY-MM-DD') AS arrive_by,
           to_char(g.must_out, 'YYYY-MM-DD') AS must_out,
           g.prd_name,
           to_char(g.due_date, 'YYYY-MM-DD') AS due_date,
           g.process_group,
           g.prd_category,
           g.gate_state
    FROM (${ROUTED_SUMMARY_GATE_SQL}) g
    WHERE g.gate_name = ANY($1)
      AND g.gate_state <> 'passed'
      AND g.gate_state <> 'need_wip'
      AND g.arrive_by IS NOT NULL
      AND g.lot_no IS NOT NULL
      AND TRIM(g.lot_no) <> ''
      AND UPPER(TRIM(g.lot_no)) <> 'NEED WIP'
    ORDER BY g.gate_name, TRIM(g.lot_no), g.arrive_by ASC, g.must_out ASC NULLS LAST, g.due_date ASC NULLS LAST
  ) dedup
  ORDER BY arrive_by ASC, gate_name ASC, lot_no ASC`;

const SOURCE_CHECK_NEED_WIP_SQL = `
  SELECT g.gate_name,
         TRIM(g.prd_name) AS prd_name,
         to_char(g.due_date, 'YYYY-MM-DD') AS due_date,
         to_char(MIN(g.arrive_by), 'YYYY-MM-DD') AS arrive_by,
         to_char(MIN(g.must_out), 'YYYY-MM-DD') AS must_out,
         SUM(COALESCE(g.qty, 0))::float8 AS qty,
         COUNT(*)::int AS row_count,
         MIN(g.process_group) AS process_group,
         MIN(g.prd_category) AS prd_category
  FROM (${ROUTED_SUMMARY_GATE_SQL}) g
  WHERE g.gate_name = ANY($1)
    AND g.gate_state = 'need_wip'
    AND g.arrive_by IS NOT NULL
    AND g.prd_name IS NOT NULL
    AND TRIM(g.prd_name) <> ''
  GROUP BY g.gate_name, TRIM(g.prd_name), g.due_date
  ORDER BY MIN(g.arrive_by) ASC, g.gate_name ASC, TRIM(g.prd_name) ASC`;

const SOURCE_CHECK_WIP_LOTS_SQL = `
  SELECT DISTINCT TRIM(lot) AS lot_no
  FROM planning.wip_in_process
  WHERE lot IS NOT NULL AND TRIM(lot) <> ''`;

const PENDING_WIP_LOTS_SQL = `
  SELECT DISTINCT TRIM(lot) AS lot_no,
         NULLIF(TRIM(pending_reason), '') AS pending_reason
  FROM planning.wip_in_process
  WHERE UPPER(COALESCE(lot_status, '')) = 'PENDING'
    AND lot IS NOT NULL AND TRIM(lot) <> ''`;

const SOURCE_CHECK_ROUTED_GATES_SQL = `
  SELECT r.prd_name,
         array_agg(DISTINCT CASE r.gate_name WHEN 'MMOT1' THEN 'MMOT' WHEN 'MBLK1' THEN 'MBLK' ELSE r.gate_name END) AS gates
  FROM planning.prd_routing_master r
  WHERE r.prd_name IN (
    SELECT DISTINCT prd_name FROM planning.planning_summary_gate WHERE prd_name IS NOT NULL
    UNION
    SELECT DISTINCT prd_name FROM planning.capacity_leveling_revision_card WHERE prd_name IS NOT NULL
  )
  GROUP BY r.prd_name`;

const SOURCE_CHECK_PASSED_KEYS_SQL = `
  SELECT DISTINCT g.gate_name, TRIM(g.lot_no) AS lot_no
  FROM (${ROUTED_SUMMARY_GATE_SQL}) g
  WHERE g.gate_name = ANY($1)
    AND g.gate_state = 'passed'
    AND g.lot_no IS NOT NULL AND TRIM(g.lot_no) <> ''`;

// WORKS_SQL leaves out the gates a lot already passed. Saved cards still need those rows: a lot past
// its last leveled gate (FIN, AT-FIN, NON-FIN, MFIN) has no later live row, so only its 'passed' row tells
// mergeLiveStatusIntoLockedRows that it passed. Read for the saved gates and lots only.
const PASSED_ROWS_SQL = `
  SELECT g.gate_name, TRIM(g.lot_no) AS lot_no, g.prd_name, g.item, to_jsonb(g)->>'po_no' AS po_no,
         to_char(g.due_date, 'YYYY-MM-DD') AS due_date, g.gate_state, g.current_gate, g.proc_disp, g.is_hold
  FROM (${ROUTED_SUMMARY_GATE_SQL}) g
  WHERE g.gate_state = 'passed'
    AND g.gate_name = ANY($1::text[])
    AND TRIM(g.lot_no) = ANY($2::text[])`;

// A lot that has left WIP (finished into stock) has no Summary Gate row at all, so nothing above shows
// that it passed. smartfactory gate_output_log.py records, once per lot and gate, that a saved lot left the
// gate (the next gate's first scan-in, or the gate's last scan-out); Planning In Gate shows Finish from the
// same rows. The merge reads this only when the lot has no live row at the gate, so a lot that is still
// there, or came back for rework, stays unpassed.
const OUTPUT_LOG_PASSED_SQL = `
  SELECT o.gate_name, o.lot_no, o.prd_name, o.next_gate
  FROM planning.gate_output_log o
  WHERE o.gate_name = ANY($1::text[])
    AND o.lot_no = ANY($2::text[])`;

const outputLogPassedRow = (row) => ({
  gate_name: row.gate_name, lot_no: row.lot_no, prd_name: row.prd_name, item: null, po_no: null, due_date: null,
  // Where the lot went when it left the gate; it may have moved on since, so no process is named.
  gate_state: "passed", current_gate: row.next_gate, proc_disp: null, is_hold: false,
});

const readPassedRows = async (db, state) => {
  if (!state?.lockedRows?.length) return [];
  const gates = new Set();
  const lots = new Set();
  for (const row of state.lockedRows) {
    const lot = String(row.lot_no ?? "").trim();
    if (!lot || row.gate_state === "need_wip" || lot.toUpperCase() === "NEED WIP") continue;
    gates.add(row.gate_name);
    lots.add(lot);
  }
  if (!lots.size) return [];
  const params = [[...gates], [...lots]];
  const [summary, outputLog] = await Promise.all([
    db.query(PASSED_ROWS_SQL, params),
    db.query(OUTPUT_LOG_PASSED_SQL, params),
  ]);
  // Output log rows come first: where both exist, the later Summary Gate row wins, as it knows where the lot is now.
  // The merge reads any other row as live status, so keep only rows Summary Gate marks passed.
  return [
    ...outputLog.rows.map(outputLogPassedRow),
    ...summary.rows.filter((row) => row.gate_state === "passed"),
  ];
};

// Public shape of one gate revision: one save of that gate.
const revisionInfo = (row) => ({
  gate: row.gate_name,
  revision: Number(row.revision_no),
  saveMode: row.save_mode,
  restoredFrom: row.restored_from_revision_no === null || row.restored_from_revision_no === undefined
    ? null : Number(row.restored_from_revision_no),
  /** The revision whose baseline rows this revision uses (itself after a first save, sync or reset). */
  baselineRevision: Number(row.baseline_revision_no),
  note: row.note ?? null,
  savedBy: row.saved_by,
  savedByName: row.saved_by_name,
  savedAt: row.saved_at,
  cardCount: Number(row.card_count),
  movedCount: Number(row.moved_count),
  hasSnapshot: Boolean(row.has_snapshot),
  releasedThroughDate: row.released_through_date ?? null,
});
// Which revision every gate is on; any save of any gate changes it.
const revisionFingerprint = (rows) => rows.map((row) => `${row.gate_name}:${row.revision_no}`).join(",");
const publicMoves = (moves) => moves.map((move) => ({ workKey: move.work_key, gate: move.gate_name,
  prdName: move.prd_name, lotNo: move.lot_no, dueDate: move.due_date,
  originalDate: move.original_date, plannedDate: move.planned_date }));

// Saved gates read their locked baseline rows, merged with live Summary Gate status. A gate that has
// never been saved, or is listed in liveGates (Reset to Required / full Update Lots), reads live rows.
// A gate listed in syncLotsByGate keeps its locked baseline rows except for the chosen lot numbers,
// which are replaced/added from live Summary Gate rows (selective per-lot Update Lots).
// passedRows (readPassedRows) only mark locked rows as passed; they never become source rows.
// With keepPassedSince (a date), the replaced locked rows whose lot already passed the gate and whose card is
// planned on or after that date stay in the source (keepPassedLockedRows); /current passes none.
const composeSourceRows = (state, liveRows, liveGates = new Set(), syncLotsByGate = new Map(), passedRows = [],
  keepPassedSince = null, preserveSavedGates = new Set()) => {
  if (!state || state.gates.size === 0) return liveRows;
  const trimmedLotOf = (row) => String(row?.lot_no ?? "").trim();
  const isNeedRow = (row) => {
    const lot = trimmedLotOf(row);
    return row?.gate_state === "need_wip" || !lot || lot.toUpperCase() === "NEED WIP";
  };
  const matchesSelected = (row, selected) => {
    if (!selected || selected.size === 0) return false;
    if (isNeedRow(row)) {
      const prd = String(row?.prd_name ?? "").trim();
      return Boolean(prd && selected.has(`NEED:${prd}`));
    }
    const lotNo = trimmedLotOf(row);
    return Boolean(lotNo && selected.has(lotNo));
  };
  const lockedRows = [];
  const droppedRows = [];
  for (const row of state.lockedRows) {
    const replaced = liveGates.has(row.gate_name) || matchesSelected(row, syncLotsByGate.get(row.gate_name));
    (replaced ? droppedRows : lockedRows).push(row);
  }
  // On Update Lots (sync), retain each replaced real lot's saved_* status from the locked revision
  // so coming -> in_gate promotion continues to work against the gate's saved boardCardOrder.
  // Reset to Required omits preserveSavedGates so cards start fresh from live Summary Gate.
  const preservedByGateLot = new Map();
  if (preserveSavedGates && preserveSavedGates.size > 0 && droppedRows.length > 0) {
    for (const row of droppedRows) {
      if (!preserveSavedGates.has(row.gate_name) || isNeedRow(row)) continue;
      const lotNo = trimmedLotOf(row);
      if (!lotNo) continue;
      const savedState = row.saved_gate_state ?? row.gate_state;
      if (savedState === undefined || savedState === null) continue;
      const key = `${row.gate_name}\u0000${lotNo}`;
      const existing = preservedByGateLot.get(key);
      if (!existing || (existing.saved_gate_state !== "in_gate" && savedState === "in_gate")) {
        preservedByGateLot.set(key, {
          saved_gate_state: savedState,
          saved_current_gate: row.saved_current_gate !== undefined ? row.saved_current_gate : row.current_gate,
          saved_proc_disp: row.saved_proc_disp !== undefined ? row.saved_proc_disp : row.proc_disp,
          saved_rem_proc_in_gate: row.saved_rem_proc_in_gate !== undefined ? row.saved_rem_proc_in_gate : row.rem_proc_in_gate,
          saved_pri: row.saved_pri !== undefined ? row.saved_pri : row.pri,
        });
      }
    }
  }
  const evidenceRows = passedRows.length ? [...liveRows, ...passedRows] : liveRows;
  const locked = mergeLiveStatusIntoLockedRows(lockedRows, evidenceRows);
  if (keepPassedSince && droppedRows.length) {
    const plannedDateByCard = new Map([...(state.gateCards?.values() ?? [])].flat()
      .map((card) => [`${card.card_key}|${card.gate_name}`, card.planned_date]));
    locked.push(...keepPassedLockedRows(droppedRows, evidenceRows, plannedDateByCard, keepPassedSince));
  }
  const unlocked = liveRows.filter((row) => {
    if (!state.gates.has(row.gate_name) || liveGates.has(row.gate_name)) return true;
    const selected = syncLotsByGate.get(row.gate_name);
    return matchesSelected(row, selected);
  }).map((row) => {
    if (!preservedByGateLot.size || isNeedRow(row)) return row;
    const lotNo = trimmedLotOf(row);
    const saved = lotNo ? preservedByGateLot.get(`${row.gate_name}\u0000${lotNo}`) : null;
    return saved ? { ...row, ...saved } : row;
  });
  return unlocked.length ? [...locked, ...unlocked] : locked;
};

// Saved moves and history on the synced gates, with a card whose key changed (a lot's arrive date, a
// Need WIP card's pri) keeping the planner's date on its new card (see carryMovesToNewCards).
const carrySyncedMoves = (state, sourceRows, syncGates) => {
  if (!state) return { moves: [], history: undefined };
  if (!syncGates.size) return { moves: state.moves, history: state.moveHistory };
  const { moves, renamed } = carryMovesToNewCards(state.moves, [...state.gateCards.values()].flat(), sourceRows, syncGates);
  return { moves, history: renameMoveHistory(state.moveHistory, renamed) };
};

// ?syncLots=<json> (GET) or body.syncLots (POST): optional selective per-gate lot list, e.g. {"FVAC":["L001","L002"]}.
const parseSyncLotsQuery = (value) => {
  const result = new Map();
  if (value === undefined || value === null || value === "") return result;
  let parsed;
  if (typeof value === "string") {
    if (value.length > 200000) throw new ValidationError("The selected lots list is invalid.");
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new ValidationError("The selected lots list is invalid.");
    }
  } else if (typeof value === "object" && !Array.isArray(value)) {
    parsed = value;
  } else {
    throw new ValidationError("The selected lots list is invalid.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("The selected lots list is invalid.");
  }
  let total = 0;
  for (const [gate, rawLots] of Object.entries(parsed)) {
    if (!LEVELING_GATES.includes(gate) || !Array.isArray(rawLots)) {
      throw new ValidationError("The selected lots list contains an invalid gate.");
    }
    const set = new Set();
    for (const item of rawLots) {
      if (typeof item !== "string") throw new ValidationError("The selected lots list is invalid.");
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 200) throw new ValidationError("The selected lots list is invalid.");
      set.add(trimmed);
    }
    total += set.size;
    if (total > 5000) throw new ValidationError("Too many selected lots in one request.");
    if (set.size > 0) result.set(gate, set);
  }
  return result;
};

const serializeSyncLotsKey = (syncLotsByGate) =>
  [...syncLotsByGate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([gate, set]) => [gate, [...set].sort()]);

// ?sync= / ?reset=: "true" for every gate, a comma-separated list, or an array of leveled gates (POST /load).
const parseLiveGates = (value) => {
  if (value === undefined || value === null || value === "" || value === "false" || value === false) return [];
  if (value === "true" || value === true) return [...LEVELING_GATES];
  const rawList = Array.isArray(value)
    ? value
    : typeof value === "string"
    ? value.split(",")
    : null;
  if (!rawList) throw new ValidationError("The gate list is invalid.");
  const gates = [
    ...new Set(
      rawList.map((gate) => {
        if (typeof gate !== "string") throw new ValidationError("The gate list is invalid.");
        return gate.trim();
      }).filter(Boolean)
    ),
  ];
  if (!gates.length || gates.some((gate) => !LEVELING_GATES.includes(gate))) throw new ValidationError("The gate list is invalid.");
  return gates;
};
const parseGate = (value) => {
  if (!LEVELING_GATES.includes(value)) throw new ValidationError("Unknown gate.");
  return value;
};
const parseRevisionNo = (value) => {
  if (typeof value !== "string" || !/^[1-9]\d{0,8}$/.test(value)) throw new ValidationError("The version number is invalid.");
  return Number(value);
};
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
// Planning In Gate reads the current plan for about a month on each side of today.
const CURRENT_PAST_DAYS = 31;
const CURRENT_FUTURE_DAYS = 30;

const nameOf = (req) => String(req.user?.full_name || req.user?.username || "admin").trim().slice(0, 150) || "admin";

// Compact live snapshot for Capacity Leveling and Planning In Gate:
// - omits duplicated card.allocations (rehydrated from arrivalRows on the client)
// - omits duplicated capacityByGroup / requiredCapacityByGroup (4x copies of per-gate capacity)
const compactLiveSnapshot = (snapshot) => {
  if (!snapshot || !Array.isArray(snapshot.cards)) return snapshot;
  const {
    capacityByGroup: _capacityByGroup,
    requiredCapacityByGroup: _requiredCapacityByGroup,
    ...rest
  } = snapshot;
  return {
    ...rest,
    cards: snapshot.cards.map(({ allocations: _allocations, ...card }) => card),
  };
};

// Pre-compress cached JSON responses once (in libuv's threadpool) so cache HIT/STALE requests
// send the gzip Buffer directly without re-running compression on the Node event loop, and
// reduce in-memory cache footprint from ~37 MB raw JSON to ~1.5 MB gzip per entry.
const encodeCachedJson = async (payload) => {
  const json = JSON.stringify(payload);
  const gzip = await gzipAsync(json);
  return { gzip, rawBytes: Buffer.byteLength(json), cacheBytes: gzip.length };
};

const sendCachedResponse = (req, res, entry, profile) => {
  const acceptsGzip = typeof req.acceptsEncodings === "function" && Boolean(req.acceptsEncodings("gzip"));
  if (entry && Buffer.isBuffer(entry.gzip)) {
    if (acceptsGzip) {
      if (profile) return profile.json(entry.gzip, { encoding: "gzip" });
      res.set("Content-Encoding", "gzip");
      res.set("Vary", "Accept-Encoding");
      return res.type("application/json").send(entry.gzip);
    }
    const plain = zlib.gunzipSync(entry.gzip).toString("utf8");
    if (profile) return profile.json(plain);
    return res.type("application/json").send(plain);
  }
  if (profile) return profile.json(entry);
  return res.type("application/json").send(entry);
};

const createCapacityLevelingRouter = ({ pool, verifyPlanner, loadCalendar, cacheOptions = {}, inGateCacheOptions = {}, logLoadPerformance, planStore }) => {
  const router = express.Router();
  const observationCacheOptions = { maxBytes: 16 * 1024 * 1024, ...inGateCacheOptions };
  const finishedCache = createGateTableCache(observationCacheOptions);
  const monthlyCache = createGateTableCache(observationCacheOptions);
  const configuredTtl = Number(process.env.PLANNING_CAPACITY_CACHE_TTL_MS ?? 60000);
  const configuredSwr = Number(process.env.PLANNING_CAPACITY_CACHE_SWR_MS ?? 0);
  const configuredMb = Number(process.env.PLANNING_CAPACITY_CACHE_MAX_MB ?? 128);
  const maxCacheBytes = (Number.isFinite(configuredMb) && configuredMb >= 0 ? configuredMb : 128) * 1024 * 1024;
  const staleWhileRevalidateMs = Number.isFinite(configuredSwr) && configuredSwr > 0 ? configuredSwr : 0;
  // Use the same memory ceiling as loadCache so large live plan snapshots do not get evicted as OVERSIZE.
  const livePlanCache = createGateTableCache({
    ttlMs: Number.isFinite(configuredTtl) && configuredTtl >= 0 ? configuredTtl : 60000,
    staleWhileRevalidateMs,
    maxEntries: 2,
    maxBytes: maxCacheBytes,
    ...inGateCacheOptions,
  });
  router.use("/routing", createInGateRoutingRouter({ pool, finishedCache, monthlyCache, loadCalendar }));
  const loadRowCounts = new Map();
  const loadCache = createGateTableCache({
    ttlMs: Number.isFinite(configuredTtl) && configuredTtl >= 0 ? configuredTtl : 60000,
    staleWhileRevalidateMs,
    maxBytes: maxCacheBytes,
    ...cacheOptions,
  });
  const presenceRouter = createPresenceRouter({ pool, verifyPlanner, readDraftVersions: () => readDraftVersions(pool) });
  router.use(presenceRouter);
  // v2 plan tables; tests pass an in-memory store with the same row shapes.
  const store = planStore ?? createPlanStore();
  const excludedNeedWipStore = createExcludedNeedWipStore(pool);
  const capacityRevision = (gates) => createHash("sha256").update(JSON.stringify(gates, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value)).digest("hex");

  const fail = (res, error, message) => {
    res.set("Cache-Control", "no-store");
    if (error instanceof ValidationError) {
      return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    }
    // 42P01 / 42703: the capacity tables have not been created or upgraded yet.
    if (error?.code === "42P01" || error?.code === "42703") {
      return res.status(503).json({ status: "ERROR", code: "SCHEMA_NOT_READY",
        message: "Capacity tables are not set up yet. Run python manage.py capacity_leveling_v2 in smartfactory first." });
    }
    return res.status(503).json({ status: "ERROR", code: "UNAVAILABLE", message });
  };
  // Lot and shift notes save immediately and are read separately, so they never touch /load's cache or plan versions.
  const broadcastNote = (payload) => presenceRouter.broadcastNote?.(payload);
  router.use(createLotNoteRouter({ pool, verifyPlanner, fail, broadcastNote }));
  router.use(createShiftNoteRouter({ pool, verifyPlanner, fail, broadcastNote }));
  router.use(createLotStatusRouter({ pool, fail }));
  router.use(createSharedDraftRouter({
    pool,
    verifyPlanner,
    fail,
    readCurrentRevision: async (client, gate) => {
      const rows = await store.readCurrentRevisions(client);
      const cur = rows.find((row) => row.gate_name === gate);
      return Number(cur?.revision_no ?? 0);
    },
    broadcastDraft: (payload) => presenceRouter.broadcastDraft?.(payload),
  }));

  const inTransaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [PLAN_LOCK_KEY]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  // Capacity is set per gate only. The client still names the scope "ALL"; any other group is refused.
  const parseResourceGroup = (raw) => {
    if (raw === undefined || raw === null || raw === "" || raw === "ALL") return "ALL";
    throw new ValidationError("Capacity is set per gate; resource groups are no longer supported.");
  };
  const readConfig = async (db) => {
    if (typeof db?.release === "function") {
      const settings = await db.query(SETTINGS_SQL, [LEVELING_GATES]);
      const specialDays = await db.query(SPECIAL_DAY_SQL, [LEVELING_GATES]);
      return buildCapacityConfig(settings.rows, specialDays.rows);
    }
    const [settings, specialDays] = await Promise.all([
      db.query(SETTINGS_SQL, [LEVELING_GATES]),
      db.query(SPECIAL_DAY_SQL, [LEVELING_GATES]),
    ]);
    return buildCapacityConfig(settings.rows, specialDays.rows);
  };
  const actorOf = (req) => String(req.user?.username || "admin").slice(0, 150);

  const historyFail = (res, error) => fail(res, error, "Unable to access gate history. Please try again.");

  // History of one gate: its revisions, newest first.
  router.get("/gates/:gate/revisions", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const gate = parseGate(req.params.gate);
      const before = req.query.before;
      if (before !== undefined && (typeof before !== "string" || !/^[1-9]\d{0,8}$/.test(before))) {
        throw new ValidationError("The history cursor is invalid.");
      }
      const [rows, current] = await Promise.all([
        store.listRevisions(pool, gate, before === undefined ? null : Number(before)),
        store.readCurrentRevisions(pool),
      ]);
      const currentNo = Number(current.find((row) => row.gate_name === gate)?.revision_no ?? 0);
      return res.json({ status: "OK", data: {
        gate,
        revisions: rows.slice(0, 50).map((row) => ({ ...revisionInfo(row), isCurrent: Number(row.revision_no) === currentNo })),
        nextBefore: rows.length > 50 ? Number(rows[49].revision_no) : null,
      } });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  // One revision of one gate: its moves, its card order and that gate's board as it was saved.
  router.get("/gates/:gate/revisions/:revision", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const gate = parseGate(req.params.gate);
      const revisionNo = parseRevisionNo(req.params.revision);
      const [row, current] = await Promise.all([store.readRevision(pool, gate, revisionNo), store.readCurrentRevisions(pool)]);
      if (!row) {
        return res.status(404).json({ status: "ERROR", code: "REVISION_NOT_FOUND", message: `${gate} Version ${revisionNo} does not exist.` });
      }
      const [state, view] = await Promise.all([store.readBoardState(pool, [row]), store.readRevisionView(pool, gate, revisionNo)]);
      const info = { ...revisionInfo(row),
        isCurrent: current.some((item) => item.gate_name === gate && Number(item.revision_no) === revisionNo) };
      return res.json({ status: "OK", data: {
        revision: info,
        moves: publicMoves(state.moves),
        boardCardOrder: state.boardCardOrder,
        snapshot: view ? { ...view, revisions: [info] } : null,
      } });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  // What /current is made of, and `version`, which names it: two answers of one version differ only in live lot status.
  const readCurrentInputs = async () => {
    const [todayResult, current, config, excludedNeedWips] = await Promise.all([
      pool.query("SELECT CURRENT_DATE::text AS today"),
      store.readCurrentRevisions(pool),
      readConfig(pool),
      excludedNeedWipStore.list(pool).catch(() => []),
    ]);
    const today = todayResult.rows[0].today;
    // Need WIP the planner excluded on the board is left out here too, as in /load and /save.
    const excludedNeedSet = new Set(
      excludedNeedWips.map((item) => excludedNeedKey(item.gate, item.prdName, item.dueDate))
    );
    const version = current.length
      ? capacityRevision([today, config, revisionFingerprint(current), [...excludedNeedSet].sort()]) : null;
    return { today, current, config, excludedNeedSet, version };
  };

  // Screens left open ask this every 30 seconds and load /current again only when the version changed.
  router.get("/current/version", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { version } = await readCurrentInputs();
      return res.json({ status: "OK", data: { version } });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  // The current plan of every gate on one board, for Planning In Gate: each gate's newest revision,
  // with live Summary Gate status and the current capacity settings.
  router.get("/current", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const compact = req.query.compact === "true";
      const { today, current, config, excludedNeedSet, version } = await readCurrentInputs();
      if (!current.length) return res.json({ status: "OK", data: null });
      const key = JSON.stringify(["current", version, compact]);
      const cached = await livePlanCache.read(key, async () => {
        const useLightLiveStatus = allLeveledGatesSaved(current);
        const worksPromise = pool.query(useLightLiveStatus ? LIVE_STATUS_SQL : WORKS_SQL, [LEVELING_GATES]);
        const statePromise = store.readBoardState(pool, current);
        const [works, state, passedRows] = await Promise.all([
          worksPromise,
          statePromise,
          statePromise.then((board) => readPassedRows(pool, board)),
        ]);
        // Saved rows at gates the product's routing no longer visits are left out of the floor view.
        const composed = filterExcludedNeedWipRows(
          composeSourceRows(state, works.rows, undefined, undefined, passedRows), excludedNeedSet);
        const routes = await readRouteRows(pool, composed.map((row) => row.prd_name));
        const routedRows = attachRouteRuntimes(dropUnroutedFromSnapshot({ arrivalRows: composed, cards: [] }, routes).arrivalRows, routes);
        const sourceRows = consolidateLotArrivals(await withProductMachineMeta(pool, routedRows));
        const consolidatedMoves = consolidateLotMoves(state.moves, sourceRows);
        const revisions = current.map(revisionInfo);
        const view = await buildLevelingView({ sourceRows, moves: consolidatedMoves, config, today,
          start: addDays(today, -CURRENT_PAST_DAYS), end: addDays(today, CURRENT_FUTURE_DAYS), loadCalendar,
          history: state.moveHistory, order: state.boardCardOrder, revisions, calculationMethod: PLAN_METHOD,
          includePastOrder: true });
        // Respect each gate's releasedThroughDate cutoff on Planning In Gate (NULL = show all dates).
        const releaseCutoffByGate = new Map(
          revisions.filter((r) => Boolean(r.releasedThroughDate)).map((r) => [r.gate, r.releasedThroughDate])
        );
        let filteredView = view;
        let filteredMoves = publicMoves(consolidatedMoves);
        let filteredOrder = state.boardCardOrder;
        if (releaseCutoffByGate.size > 0) {
          const plannedDateByKey = new Map(view.cards.map((card) => [`${card.workKey}|${card.gate}`, card.plannedDate]));
          filteredView = {
            ...view,
            cards: view.cards.filter((card) => {
              const cutoff = releaseCutoffByGate.get(card.gate);
              return !cutoff || card.plannedDate <= cutoff;
            }),
            arrivalRows: view.arrivalRows.filter((row) => {
              const cutoff = releaseCutoffByGate.get(row.gate_name);
              if (!cutoff) return true;
              const date = plannedDateByKey.get(`${row.workKey}|${row.gate_name}`) ?? row.arrive_by;
              return !date || date <= cutoff;
            }),
            boardCardOrder: (view.boardCardOrder ?? []).filter((group) => {
              const cutoff = releaseCutoffByGate.get(group.gate);
              return !cutoff || group.date <= cutoff;
            }),
          };
          filteredMoves = filteredMoves.filter((move) => {
            const cutoff = releaseCutoffByGate.get(move.gate);
            return !cutoff || move.plannedDate <= cutoff;
          });
          filteredOrder = filteredOrder.filter((group) => {
            const cutoff = releaseCutoffByGate.get(group.gate);
            return !cutoff || group.date <= cutoff;
          });
        }
        return encodeCachedJson({ status: "OK", data: {
          version, revisions, moves: filteredMoves, boardCardOrder: filteredOrder,
          snapshot: compact ? compactLiveSnapshot(filteredView) : filteredView,
        } });
      }, { force: req.query.refresh === "true" });
      if (cached.status) res.set("X-In-Gate-Cache", cached.status);
      return sendCachedResponse(req, res, cached.value);
    } catch (error) {
      return historyFail(res, error);
    }
  });

  router.get("/capacity", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const resourceGroup = parseResourceGroup(req.query.resourceGroup);
      const gates = await readConfig(pool);
      return res.json({ status: "OK", data: { gates, resourceGroup, revision: capacityRevision(gates) } });
    } catch (error) {
      return fail(res, error, "Unable to load capacity settings. Please try again.");
    }
  });

  // The machines of every leveled gate (planning.machines_classify), for choosing which machines a
  // shift runs. Gates without machines are left out; the page then shows only their MC count.
  router.get("/capacity/machines", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { rows } = await pool.query(MACHINES_SQL, [LEVELING_GATES]);
      const machines = rows.map((row) => ({ mcNo: row.mc_no, mcType: row.mc_type ?? null, gate: row.gate }));
      return res.json({ status: "OK", data: { machines } });
    } catch (error) {
      return fail(res, error, "Unable to load the machine list. Please try again.");
    }
  });

  // The machines of the gates whose save sets a Daily MC, to check it. A database without
  // machines_classify checks nothing, as for a gate with no machine listed.
  const readDailyMcMachines = async (gates) => {
    const names = gates.filter((gate) => SHIFTS.some((code) => Object.keys(gate.shifts[code].specialMc ?? {}).length)).map((gate) => gate.gate);
    if (!names.length) return [];
    try {
      return (await pool.query(MACHINES_SQL, [names])).rows;
    } catch (error) {
      if (error?.code === "42P01") return [];
      throw error;
    }
  };

  // Each gate and shift is one capacity_setting row, changed in place when it differs. Special days
  // are one capacity_special_day row per date: changed dates are written, cleared dates deleted;
  // dates the client did not send (older than the editable window) are left as they are.
  router.put("/capacity", verifyPlanner, async (req, res) => {
    try {
      const resourceGroup = parseResourceGroup(req.body?.resourceGroup);
      const gates = parseSettingsPayload(req.body);
      const actor = actorOf(req);
      const actorName = nameOf(req);
      const machines = await readDailyMcMachines(gates);
      const config = await inTransaction(async (client) => {
        const current = await readConfig(client);
        if (req.body.baseRevision !== undefined && req.body.baseRevision !== capacityRevision(current)) {
          const error = new Error("Someone updated capacity settings. Reopen Capacity Configuration to load the latest settings before saving again.");
          error.code = "CAPACITY_VERSION_CONFLICT";
          throw error;
        }
        // Machines: a client that did not send them keeps the stored list (cut to the MC count);
        // a machine newly chosen must be listed for that gate in machines_classify.
        const added = [];
        for (const gate of gates) {
          const existing = current.find((item) => item.gate === gate.gate);
          for (const code of SHIFTS) {
            const shift = gate.shifts[code];
            const stored = existing.shifts[code].mcNos ?? [];
            if (shift.mcNos === undefined) shift.mcNos = fitMcNos(stored, shift.mcLines);
            for (const mcNo of shift.mcNos ?? []) {
              if (!stored.includes(mcNo)) added.push({ gate: gate.gate, code, mcNo });
            }
          }
        }
        if (added.length) {
          const { rows } = await client.query(MACHINE_GATES_SQL, [[...new Set(added.map((item) => item.mcNo))]]);
          const unknown = added.find((item) => !rows.some((row) => row.mc_no === item.mcNo && row.gate === item.gate));
          if (unknown) {
            throw new ValidationError(`${unknown.mcNo} is not a machine of ${unknown.gate} in machines_classify.`);
          }
        }
        for (const gate of gates) {
          const existing = current.find((item) => item.gate === gate.gate);
          for (const code of SHIFTS) {
            const before = existing.shifts[code];
            const { specialDays, specialMc, specialMcTypes, ...after } = gate.shifts[code];
            if (!sameShift(before, after)) {
              await client.query(UPSERT_SETTING_SQL, settingParams(gate.gate, code, after, actor, actorName));
            }
            if (!specialDays && !specialMc) continue;
            const beforeDays = before.specialDays || {};
            const beforeMc = before.specialMc || {};
            const nextDays = specialDays ?? beforeDays;
            const nextMc = specialMc ?? beforeMc;
            const beforeTypes = before.specialMcTypes || {};
            // A client that did not send the types keeps the stored ones while the date's MC is the same.
            const nextTypes = specialMcTypes ??
              Object.fromEntries(Object.entries(beforeTypes).filter(([date]) => beforeMc[date] === nextMc[date]));
            const changed = [...new Set([
              ...Object.keys(beforeDays), ...Object.keys(beforeMc),
              ...Object.keys(nextDays), ...Object.keys(nextMc),
            ])].filter((date) => beforeDays[date] !== nextDays[date] || beforeMc[date] !== nextMc[date] ||
              !sameMcTypes(beforeTypes[date], nextTypes[date])).sort();
            const isSet = (date) => nextDays[date] !== undefined || nextMc[date] !== undefined;
            const cleared = changed.filter((date) => !isSet(date));
            const written = changed.filter(isSet);
            // One count for a gate with machine types would let one type's free machines hide the other's overload.
            const unsplit = MC_TYPE_GATES[gate.gate] &&
              written.find((date) => nextMc[date] !== undefined && !nextTypes[date]);
            if (unsplit) {
              throw new ValidationError(`${gate.gate} ${code} ${unsplit}: enter the Daily MC as ${MC_TYPE_GATES[gate.gate].join(" and ")}.`);
            }
            // A Daily MC stored before this rule stays until it is changed, so it never blocks another save.
            for (const date of written) {
              if (beforeMc[date] === nextMc[date] && sameMcTypes(beforeTypes[date], nextTypes[date])) continue;
              const over = dailyMcOverMachines(gate.gate, nextMc[date], nextTypes[date], machines);
              if (over) throw new ValidationError(`${gate.gate} ${code} ${date}: ${over}.`);
            }
            if (cleared.length) await client.query(DELETE_SPECIAL_DAYS_SQL, [gate.gate, code, cleared]);
            if (written.length) {
              await client.query(UPSERT_SPECIAL_DAYS_SQL, [gate.gate, code, written,
                written.map((date) => nextDays[date] ?? null), written.map((date) => nextMc[date] ?? null),
                written.map((date) => (nextTypes[date] ? JSON.stringify(nextTypes[date]) : null)),
                actor, actorName]);
            }
          }
        }
        return readConfig(client);
      });
      loadCache.invalidate();
      livePlanCache.invalidate();
      return res.json({ status: "OK", data: { gates: config, resourceGroup, revision: capacityRevision(config) }, message: "Capacity settings saved." });
    } catch (error) {
      if (error.code === "CAPACITY_VERSION_CONFLICT") return res.status(409).json({ status: "ERROR", code: error.code, message: error.message });
      return fail(res, error, "Unable to save capacity settings. Nothing was changed.");
    }
  });

  // Lightweight live lot check so the editor can notify when Summary Gate, WIP, or Routing drifts from the saved plan.
  // Every read runs in one read-only snapshot, so a Django rebuild between two reads cannot mix old and new
  // tables, and any failed read fails the whole check: an empty result would read as "every lot / Need WIP
  // removed". The client keeps its last list when the check fails.
  router.get("/source-check", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const lotsRes = await client.query(SOURCE_CHECK_SQL, [LEVELING_GATES]);
      const needRes = await client.query(SOURCE_CHECK_NEED_WIP_SQL, [LEVELING_GATES]);
      const wipRes = await client.query(SOURCE_CHECK_WIP_LOTS_SQL);
      const routedRes = await client.query(SOURCE_CHECK_ROUTED_GATES_SQL);
      const passedRes = await client.query(SOURCE_CHECK_PASSED_KEYS_SQL, [LEVELING_GATES]);
      const excludedNeedWips = await excludedNeedWipStore.list(client);
      await client.query("COMMIT");
      const excludedNeedWipKeys = excludedNeedWips.map((item) =>
        excludedNeedKey(item.gate, item.prdName, item.dueDate)
      );
      const excludedSet = new Set(excludedNeedWipKeys);
      const lots = lotsRes.rows.map((row) => ({
        key: `${row.gate_name}|${row.lot_no}|${row.arrive_by ?? ""}`,
        gate: row.gate_name,
        lotNo: row.lot_no,
        prdName: row.prd_name ?? "",
        dueDate: row.due_date ?? "",
        mustOut: row.must_out ?? "",
        processGroup: row.process_group ?? null,
        prdCategory: row.prd_category ?? null,
        arriveBy: row.arrive_by ?? "",
        gateState: row.gate_state ?? null,
      }));
      const needWips = needRes.rows
        .map((row) => ({
          gate: row.gate_name,
          prdName: row.prd_name ?? "",
          dueDate: row.due_date ?? "",
          arriveBy: row.arrive_by ?? "",
          mustOut: row.must_out ?? "",
          qty: Number(row.qty) || 0,
          rowCount: Number(row.row_count) || 1,
          processGroup: row.process_group ?? null,
          prdCategory: row.prd_category ?? null,
        }))
        .filter((item) => !excludedSet.has(excludedNeedKey(item.gate, item.prdName, item.dueDate)));
      const wipLots = wipRes.rows
        .map((row) => String(row.lot_no ?? "").trim())
        .filter(Boolean);
      const routedGatesByPrd = Object.create(null);
      for (const row of routedRes.rows) {
        if (typeof row.prd_name === "string" && row.prd_name && Array.isArray(row.gates)) {
          routedGatesByPrd[row.prd_name] = row.gates;
        }
      }
      const passedGateLotKeys = passedRes.rows
        .filter((row) => row.gate_name && row.lot_no)
        .map((row) => `${row.gate_name}|${row.lot_no}`);
      const lotKeys = lots.map((item) => item.key);
      return res.json({
        status: "OK",
        data: {
          lotKeys,
          lots,
          totalLots: lotKeys.length,
          needWips,
          wipLots,
          routedGatesByPrd,
          passedGateLotKeys,
          excludedNeedWipKeys,
        },
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      return fail(res, error, "Unable to check Summary Gate for new lots.");
    } finally {
      client?.release();
    }
  });

  // Capacity per gate and day plus work items: each saved gate on its newest revision (locked rows,
  // moves and order), unsaved gates and gates listed in ?sync= / ?reset= on live Summary Gate rows.
  // Supports both GET /load and POST /load (so large syncLots selections never hit HTTP URL/header limits).
  const handleLoad = async (req, res) => {
    res.set("Cache-Control", "no-store");
    const profile = createCapacityLoadProfiler(res, pool, { log: logLoadPerformance });
    const db = profile.db;
    const input =
      req.method === "POST" && req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? { ...req.query, ...req.body }
        : req.query;
    try {
      // Validate explicit query inputs before touching the database, then run small dependency
      // reads (today, capacity settings/special days, current gate revisions) in parallel.
      const hasStart = typeof input.startdate === "string" && input.startdate.length > 0;
      const hasStop = typeof input.stopdate === "string" && input.stopdate.length > 0;
      const hasDays = input.days !== undefined && input.days !== null && input.days !== "";
      const rawRangeDays = hasDays ? Number(input.days) : null;
      if (hasStart && !isDate(input.startdate)) throw new ValidationError("The start date is invalid.");
      if (hasStop && !isDate(input.stopdate)) {
        throw new ValidationError(`A valid date range of up to ${MAX_RANGE_DAYS} days is required.`);
      }
      if (rawRangeDays !== null && (!Number.isInteger(rawRangeDays) || rawRangeDays < 1 || rawRangeDays > MAX_RANGE_DAYS)) {
        throw new ValidationError(`A valid date range of up to ${MAX_RANGE_DAYS} days is required.`);
      }
      const resetGates = new Set(parseLiveGates(input.reset));
      const syncLotsByGate = parseSyncLotsQuery(input.syncLots);
      for (const gate of resetGates) syncLotsByGate.delete(gate);
      const fullSyncGates = parseLiveGates(input.sync).filter((gate) => !resetGates.has(gate) && !syncLotsByGate.has(gate));
      const liveGates = new Set([...resetGates, ...fullSyncGates]);
      const [todayResult, config, current, excludedNeedWips] = await Promise.all([
        db.query("SELECT CURRENT_DATE::text AS today"),
        readConfig(db),
        store.readCurrentRevisions(db),
        excludedNeedWipStore.list(db).catch(() => []),
      ]);
      const excludedNeedSet = new Set(
        excludedNeedWips.map((item) => excludedNeedKey(item.gate, item.prdName, item.dueDate))
      );
      const excludedFingerprint = [...excludedNeedSet].sort().join(",");
      const today = todayResult.rows[0].today;
      const start = hasStart ? input.startdate : today;
      if (!isDate(start)) throw new ValidationError("The start date is invalid.");
      // Two weeks by default, or `days` (1..MAX_RANGE_DAYS) when stopdate is omitted.
      const defaultSpan = (rawRangeDays ?? 14) - 1;
      const end = hasStop
        ? input.stopdate
        : new Date(Date.parse(`${start}T00:00:00Z`) + defaultSpan * 86400000).toISOString().slice(0, 10);
      if (!isDate(end) || end < start ||
        Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`) > (MAX_RANGE_DAYS - 1) * 86400000) {
        throw new ValidationError(`A valid date range of up to ${MAX_RANGE_DAYS} days is required.`);
      }
      const compact = input.compact === true || input.compact === "true";
      const force = input.refresh === true || input.refresh === "true";
      const key = JSON.stringify([today, start, end, capacityRevision(config),
        revisionFingerprint(current), excludedFingerprint, [...resetGates].sort(), [...fullSyncGates].sort(), serializeSyncLotsKey(syncLotsByGate), compact]);
      const reading = performance.now();
      const cached = await loadCache.read(key, async ({ background } = {}) => {
        // Background stale-while-revalidate refreshes use the pool directly so they never touch
        // an already-completed request's profiler counters.
        const queryDb = background ? pool : db;
        const useLightLiveStatus =
          allLeveledGatesSaved(current) && liveGates.size === 0 && syncLotsByGate.size === 0;
        // Saved moves, order and history still apply after Update Lots; only the source rows go live.
        const worksPromise = queryDb.query(useLightLiveStatus ? LIVE_STATUS_SQL : WORKS_SQL, [LEVELING_GATES]);
        const statePromise = current.length ? store.readBoardState(queryDb, current) : Promise.resolve(null);
        const pendingPromise = queryDb.query(PENDING_WIP_LOTS_SQL).catch(() => ({ rows: [] }));
        const [works, state, passedRows, pendingRes] = await Promise.all([
          worksPromise,
          statePromise,
          statePromise.then((board) => readPassedRows(queryDb, board)),
          pendingPromise,
        ]);
        const pendingLots = Object.create(null);
        for (const row of pendingRes.rows || []) {
          if (row.lot_no) pendingLots[row.lot_no] = row.pending_reason ?? null;
        }
        const syncGates = new Set([...fullSyncGates, ...syncLotsByGate.keys()]);
        const sourceRows = filterExcludedNeedWipRows(
          consolidateLotArrivals(
            await withProductMachineMeta(
              queryDb,
              await withRouteRuntimes(queryDb, composeSourceRows(state, works.rows, liveGates, syncLotsByGate, passedRows,
                firstDayOfPreviousMonth(today), syncGates))
            )
          ),
          excludedNeedSet
        );
        const { moves: carriedMoves, history } = carrySyncedMoves(state, sourceRows, syncGates);
        const moves = consolidateLotMoves(carriedMoves, sourceRows);
        const view = await buildLevelingView({ sourceRows, moves, config, today, start, end,
          loadCalendar: force && !background ? (from, to) => loadCalendar(from, to, { force: true }) : loadCalendar,
          history, order: state?.boardCardOrder,
          revisions: current.map(revisionInfo), legacy: false, calculationMethod: PLAN_METHOD });
        view.excludedNeedWips = excludedNeedWips;
        view.pendingLots = pendingLots;
        if (loadRowCounts.size > 32) loadRowCounts.clear();
        loadRowCounts.set(key, view.arrivalRows.length);
        // Strip duplicate card.allocations & capacityByGroup (when ?compact=true) and cache pre-gzipped JSON.
        return encodeCachedJson({ status: "OK", data: compact ? compactLiveSnapshot(view) : view });
      }, { force });
      profile.cache(cached, performance.now() - reading, loadRowCounts.get(key) ?? null);
      res.set("X-Capacity-Cache", cached.status);
      res.set("X-Capacity-Cache-Reason", cached.reason);
      res.set("X-Capacity-Cache-Age-Ms", String(cached.ageMs));
      return sendCachedResponse(req, res, cached.value, profile);
    } catch (error) {
      return fail(res, error, "Unable to load gate capacity data. Please try again.");
    }
  };
  router.get("/load", handleLoad);
  router.post("/load", handleLoad);

  const invalidatePlanCaches = () => {
    loadRowCounts.clear();
    loadCache.invalidate();
    finishedCache.invalidate();
    monthlyCache.invalidate();
    livePlanCache.invalidate();
  };

  // Save gates: one new revision for each chosen gate that changed. Every gate is checked on its own
  // against the revision this client edited, so saving one gate never touches another.
  router.post("/save", verifyPlanner, async (req, res) => {
    try {
      const today = (await pool.query("SELECT CURRENT_DATE::text AS today")).rows[0].today;
      if (req.body?.calculationMethod !== PLAN_METHOD) throw new ValidationError("Reload the page before saving an arrival plan. Release-date clients are not supported.");
      const { note, gates: entries } = parseGateSavePayload(req.body, today);
      const actor = actorOf(req);
      const outcome = await inTransaction(async (client) => {
        const currentRows = await store.readCurrentRevisions(client);
        const current = new Map(currentRows.map((row) => [row.gate_name, row]));
        const stale = entries.filter((entry) => Number(current.get(entry.gate)?.revision_no ?? 0) !== entry.baseRevision);
        if (stale.length) return { conflict: "GATE_REVISION_CONFLICT", gates: stale.map((entry) => entry.gate) };
        const unseen = await findUnseenDrafts(client, entries);
        if (unseen.length) return { conflict: "DRAFT_CHANGED", unseen };
        const state = currentRows.length ? await store.readBoardState(client, currentRows) : null;
        const modes = new Map(entries.map((entry) => [entry.gate, entry.mode]));
        const liveGates = new Set();
        const syncLotsByGate = new Map();
        for (const entry of entries) {
          if (entry.mode === "reset") {
            liveGates.add(entry.gate);
          } else if (entry.mode === "sync") {
            if (entry.syncLots?.length) syncLotsByGate.set(entry.gate, new Set(entry.syncLots));
            else liveGates.add(entry.gate);
          }
        }

        const liveRows = (await client.query(WORKS_SQL, [LEVELING_GATES])).rows;
        const passedRows = await readPassedRows(client, state);
        const excludedNeedWips = await excludedNeedWipStore.list(client).catch(() => []);
        const excludedNeedSet = new Set(
          excludedNeedWips.map((item) => excludedNeedKey(item.gate, item.prdName, item.dueDate))
        );
        const syncGates = new Set(entries.filter((entry) => entry.mode === "sync").map((entry) => entry.gate));
        const sourceRows = filterExcludedNeedWipRows(
          consolidateLotArrivals(
            await withRouteRuntimes(client, composeSourceRows(state, liveRows, liveGates, syncLotsByGate, passedRows,
              firstDayOfPreviousMonth(today), syncGates))
          ),
          excludedNeedSet
        );
        const config = await readConfig(client);
        const { cards } = buildArrivalCards(sourceRows, [], today, config);
        const source = new Map(cards.map((card) => [`${card.workKey}|${card.gate}`, card]));
        // A card that already passed its gate keeps its saved planned date on every save: client moves are ignored.
        const passedKeys = new Set(cards.filter((card) => card.passedGate && modes.has(card.gate))
          .map((card) => `${card.workKey}|${card.gate}`));
        const moves = entries.flatMap((entry) => entry.moves)
          .filter((move) => !passedKeys.has(`${move.workKey}|${move.gate}`));
        const missing = moves.filter((move) => !source.has(`${move.workKey}|${move.gate}`));
        if (missing.length) return { conflict: "WORK_NOT_FOUND", missing: missing.length };
        const { moves: carriedPreviousMoves, history: previousHistory } = carrySyncedMoves(state, sourceRows,
          new Set(entries.filter((entry) => entry.mode === "sync").map((entry) => entry.gate)));
        const previousMoves = consolidateLotMoves(carriedPreviousMoves, sourceRows);
        const submittedKeys = new Set(moves.map((move) => `${move.workKey}|${move.gate}`));
        // Gates not saved now keep every saved move; saved gates keep passed cards' moves, and past moves unless reset.
        const keptMoves = previousMoves.filter((move) => {
          const mode = modes.get(move.gate_name);
          if (mode === undefined) return true;
          const key = `${move.work_key}|${move.gate_name}`;
          if (passedKeys.has(key)) return true;
          return mode !== "reset" && move.planned_date < today && source.has(key) && !submittedKeys.has(key);
        }).map((move) => ({ workKey: move.work_key, gate: move.gate_name, plannedDate: move.planned_date }));
        const storedMoves = [...moves, ...keptMoves];
        // Client moves of passed cards that would have changed their date: reported, so the planner knows
        // the lot passed the gate before the save and kept its date.
        const keptDates = new Map(keptMoves.map((move) => [`${move.workKey}|${move.gate}`, move.plannedDate]));
        const passedKept = entries.flatMap((entry) => entry.moves).flatMap((move) => {
          const key = `${move.workKey}|${move.gate}`;
          if (!passedKeys.has(key)) return [];
          const plannedDate = keptDates.get(key) ?? source.get(key).baseDate;
          return move.plannedDate === plannedDate ? [] : [{ gate: move.gate, lotNo: source.get(key).lotNo ?? null, plannedDate }];
        });
        const gateConfig = new Map(config.map((gate) => [gate.gate, gate]));
        if (moves.length) {
          const moving = moves.map((move) => source.get(`${move.workKey}|${move.gate}`));
          if (moving.some((card) => !card.leadDays || card.loadMin === null || card.kind === "unidentified")) {
            throw new ValidationError("Moved arrivals require valid lead times, normal minutes and a lot or Need WIP identity.");
          }
          const allDates = [today, ...cards.map((card) => card.baseDate), ...storedMoves.map((move) => move.plannedDate)].sort();
          const maxLead = cards.reduce((max, card) => Math.max(max, card.leadDays || 1), 1);
          const calendarEnd = addDays(allDates.at(-1), maxLead * 7 + 14);
          if (Date.parse(`${calendarEnd}T00:00:00Z`) - Date.parse(`${allDates[0]}T00:00:00Z`) > 3660 * 86400000) {
            throw new ValidationError("The planned arrival exceeds the supported calendar range.");
          }
          const { calendar } = await loadCalendar(allDates[0], calendarEnd);
          for (const move of moves) {
            const card = source.get(`${move.workKey}|${move.gate}`);
            if (dayCapacity(gateConfig.get(move.gate), move.plannedDate, calendar.shiftsOpen(move.plannedDate)).off) {
              throw new ValidationError("Choose an open gate day for every planned arrival.");
            }
            if (!arrivalEndDate(move.plannedDate, card.leadDays, calendar)) {
              throw new ValidationError("The arrival has no complete planning window.");
            }
          }
        }

        const proposedDates = new Map(storedMoves.map((move) => [`${move.workKey}|${move.gate}`, move.plannedDate]));
        const proposedCards = cards.map((card) => ({ ...card,
          plannedDate: proposedDates.get(`${card.workKey}|${card.gate}`) ?? card.baseDate,
        }));
        const keptOrder = (state?.boardCardOrder ?? []).filter((group) => !modes.has(group.gate));
        const normalOrder = entries.filter((entry) => entry.mode === "normal").flatMap((entry) => entry.boardCardOrder);
        // Live sync/reset gates re-read Summary Gate at save time; validate tuple format strictly while
        // pruning valid card IDs whose arrive_by or passed state shifted in the background refresh.
        const liveOrder = entries.filter((entry) => entry.mode !== "normal").flatMap((entry) => entry.boardCardOrder);
        const order = [
          ...resolveBoardCardOrder(normalOrder, proposedCards, today, true),
          ...resolveBoardCardOrder(liveOrder, proposedCards, today, "format"),
          ...resolveBoardCardOrder(keptOrder, proposedCards, today),
        ];
        const previousCards = buildArrivalCards(sourceRows, previousMoves, today, config).cards;

        // AT-FIN: a save may not add work over its people and max lines. Reset and sync compare with the reloaded
        // Summary Gate rows, so only the planner's own moves and reorders count (mpLines.js).
        const checked = entries.filter((entry) => isMpGate(entry.gate));
        if (checked.length) {
          const dates = proposedCards.filter((card) => isMpGate(card.gate) && card.plannedDate >= today).map((card) => card.plannedDate).sort();
          const { calendar } = dates.length ? await loadCalendar(dates[0], dates.at(-1)) : {};
          const overDays = checked.flatMap((entry) => worseMpDays(entry.gate,
            entry.mode === "reset" ? { cards, order: [] } : { cards: previousCards, order: state?.boardCardOrder ?? [] },
            { cards: proposedCards, order }, today,
            (date) => dayCapacity(gateConfig.get(entry.gate), date, calendar.shiftsOpen(date))));
          if (overDays.length) return { conflict: "GATE_OVER_CAPACITY", days: overDays };
        }
        const changedAt = new Date().toISOString();
        const rowsByCard = cardRowsById(sourceRows);
        const history = Object.assign(Object.create(null), previousHistory ?? {});
        const planned = [];
        const unchanged = [];
        for (const entry of entries) {
          const cur = current.get(entry.gate);
          const revisionNo = Number(cur?.revision_no ?? 0) + 1;
          const eventId = `${entry.gate}:r${revisionNo}`;
          const onGate = (item) => item.gate === entry.gate;
          const gateCards = proposedCards.filter(onGate);
          const revisionCards = buildRevisionCards(gateCards, order, rowsByCard);
          const nextReleasedThroughDate = entry.releasedThroughDate !== undefined
            ? entry.releasedThroughDate
            : (cur?.released_through_date ?? null);
          const releasedChanged = (cur?.released_through_date ?? null) !== nextReleasedThroughDate;
          // A normal save that changes nothing keeps the gate on its current revision.
          if (cur && entry.mode === "normal" && !releasedChanged
            && cardsSignature(revisionCards) === cardsSignature(state.gateCards.get(entry.gate) ?? [])
            && shiftOverridesSignature(order.filter(onGate)) === shiftOverridesSignature((state?.boardCardOrder ?? []).filter(onGate))) {
            unchanged.push(entry.gate);
            continue;
          }
          const gateHistory = buildSavedMoveHistory(previousCards.filter(onGate), gateCards,
            (state?.boardCardOrder ?? []).filter(onGate), order.filter(onGate), previousHistory,
            { eventId, revision: revisionNo, changedBy: actor, changedAt, note });
          Object.assign(history, gateHistory);
          planned.push({
            entry, cur, revisionNo, cards: revisionCards,
            changes: newChanges(gateCards, gateHistory, eventId),
            releasedThroughDate: nextReleasedThroughDate,
          });
        }
        if (!planned.length) return { saved: [], unchanged, passedKept };

        // Saved view for History (derived cache): each saved gate's board exactly as it is saved now.
        const end = addDays(today, 27);
        const orderedGroups = new Set(order.map((group) => `${group.gate}|${group.date}`));
        const snapshotSourceRows = sourceRows.map((row, index) => {
          if (row.gate_state === "passed" || !isDate(row.arrive_by)) return row;
          const plannedDate = proposedDates.get(`${arrivalWorkKey(row, index)}|${row.gate_name}`) ?? row.arrive_by;
          if (!orderedGroups.has(`${row.gate_name}|${plannedDate}`)) return row;
          return {
            ...row,
            saved_gate_state: row.gate_state,
            saved_current_gate: row.current_gate,
            saved_proc_disp: row.proc_disp,
            saved_rem_proc_in_gate: row.rem_proc_in_gate,
            saved_pri: row.pri,
          };
        });
        const view = await buildLevelingView({ sourceRows: snapshotSourceRows, config, today, start: today, end, loadCalendar,
          moves: storedMoves.map((move) => ({ work_key: move.workKey, gate_name: move.gate,
            original_date: source.get(`${move.workKey}|${move.gate}`)?.baseDate ?? move.plannedDate, planned_date: move.plannedDate })),
          history, order, calculationMethod: PLAN_METHOD });

        await store.saveRevisions(client, planned.map(({ entry, cur, revisionNo, cards: revisionCards, changes, releasedThroughDate }) => ({
          gate: entry.gate, revisionNo, saveMode: entry.mode, restoredFrom: null, note,
          savedBy: actor, savedByName: nameOf(req),
          ...(!cur || entry.mode !== "normal"
            ? { baselineRows: baselineRowsFor(entry.gate, sourceRows) }
            : { baselineRevisionNo: Number(cur.baseline_revision_no) }),
          cards: revisionCards, changes, view: gateView(view, entry.gate),
          releasedThroughDate,
        })));
        await clearSharedDrafts(client, planned.map(({ entry }) => entry.gate), { username: actor, displayName: nameOf(req) });
        return { saved: planned.map(({ entry, revisionNo }) => ({ gate: entry.gate, revision: revisionNo })), unchanged, passedKept };
      });
      if (outcome.conflict === "GATE_REVISION_CONFLICT") {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict, gates: outcome.gates,
          message: `Someone saved ${outcome.gates.join(", ")} after you loaded the board. Refresh the board (your draft is kept) and save again.` });
      }
      if (outcome.conflict === "DRAFT_CHANGED") {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict, gates: outcome.unseen.map((item) => item.gate),
          message: `Not saved: ${outcome.unseen.map((item) => `${item.updatedByName} changed ${item.gate}`).join(", ")} and your board did not show it yet. Refresh the board, check it and save again.` });
      }
      if (outcome.conflict === "GATE_OVER_CAPACITY") {
        const list = outcome.days.slice(0, 5).map((day) =>
          `${day.date.slice(8, 10)}/${day.date.slice(5, 7)} (${day.overLots} lot${day.overLots === 1 ? "" : "s"} over)`).join(", ");
        return res.status(409).json({ status: "ERROR", code: outcome.conflict, days: outcome.days,
          message: `${outcome.days[0].gate} was not saved: your changes put more work over its capacity on ${list}${
            outcome.days.length > 5 ? ` and ${outcome.days.length - 5} more days` : ""}. Open OT, add people or raise the max lines, or move lots, then save again.` });
      }
      if (outcome.conflict) {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict,
          message: `Summary Gate changed while you were editing: ${outcome.missing} moved card(s) no longer match it. Refresh the board (your draft is kept) and save again.` });
      }
      if (outcome.saved.length) {
        invalidatePlanCaches();
        presenceRouter.broadcastPlanSaved?.({
          saved: outcome.saved,
          savedBy: actor,
          savedByName: nameOf(req),
          kind: "save",
        });
      }
      return res.json({ status: "OK", data: { saved: outcome.saved, unchanged: outcome.unchanged, passedKept: outcome.passedKept },
        message: outcome.saved.length ? "Saved." : "No changes to save." });
    } catch (error) {
      return fail(res, error, "Unable to save. Nothing was changed.");
    }
  });

  // Restore: a new revision of the gate that copies an older one (its cards, order and baseline).
  router.post("/gates/:gate/revisions/:revision/restore", verifyPlanner, async (req, res) => {
    try {
      const gate = parseGate(req.params.gate);
      const revisionNo = parseRevisionNo(req.params.revision);
      const baseRevision = req.body?.baseRevision;
      if (!Number.isSafeInteger(baseRevision) || baseRevision < 1) throw new ValidationError("The gate version is invalid.");
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
      const actor = actorOf(req);
      const outcome = await inTransaction(async (client) => {
        const cur = (await store.readCurrentRevisions(client)).find((row) => row.gate_name === gate);
        if (!cur || Number(cur.revision_no) !== baseRevision) return { conflict: "GATE_REVISION_CONFLICT" };
        if (revisionNo >= Number(cur.revision_no)) return { conflict: "ALREADY_CURRENT" };
        const restored = await store.readRevision(client, gate, revisionNo);
        if (!restored) return { notFound: true };
        const restoredCards = await store.readRevisionCards(client, restored);
        const currentCards = await store.readRevisionCards(client, cur);
        const view = await store.readRevisionView(client, gate, revisionNo);
        const next = Number(cur.revision_no) + 1;
        await store.saveRevisions(client, [{ gate, revisionNo: next, saveMode: "restore", restoredFrom: revisionNo,
          note: note || `Restored from ${gate} Version ${revisionNo}`, savedBy: actor, savedByName: nameOf(req),
          baselineRevisionNo: Number(restored.baseline_revision_no), cards: restoredCards,
          changes: restoreChanges(restoredCards, currentCards), view,
          releasedThroughDate: restored.released_through_date ?? null }]);
        await clearSharedDrafts(client, [gate], { username: actor, displayName: nameOf(req) });
        return { revision: next };
      });
      if (outcome.conflict === "GATE_REVISION_CONFLICT") {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict, gates: [gate],
          message: `Someone saved ${gate} after you opened its history. Reload before restoring.` });
      }
      if (outcome.conflict) {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict, message: `${gate} Version ${revisionNo} is already the current plan.` });
      }
      if (outcome.notFound) {
        return res.status(404).json({ status: "ERROR", code: "REVISION_NOT_FOUND", message: `${gate} Version ${revisionNo} does not exist.` });
      }
      invalidatePlanCaches();
      presenceRouter.broadcastPlanSaved?.({
        saved: [{ gate, revision: outcome.revision }],
        savedBy: actor,
        savedByName: nameOf(req),
        kind: "restore",
        restoredFrom: revisionNo,
      });
      return res.json({ status: "OK", data: { gate, revision: outcome.revision, restoredFrom: revisionNo },
        message: `${gate} restored from Version ${revisionNo} as Version ${outcome.revision}.` });
    } catch (error) {
      return fail(res, error, "Unable to restore. Nothing was changed.");
    }
  });

  // Excluded Need WIP (Input WIP) items: planners can remove unwanted Need WIP cards from a gate board and restore them anytime.
  router.post("/excluded-need-wip", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const gate = typeof req.body?.gate === "string" ? req.body.gate.trim() : "";
      const prdName = typeof req.body?.prdName === "string" ? req.body.prdName.trim() : "";
      const dueDate = typeof req.body?.dueDate === "string" ? req.body.dueDate.trim() : "";
      const arriveBy = typeof req.body?.arriveBy === "string" ? req.body.arriveBy.trim() : null;
      const qty = req.body?.qty !== undefined && req.body?.qty !== null ? Number(req.body.qty) : null;
      if (!LEVELING_GATES.includes(gate)) throw new ValidationError("A valid gate is required.");
      if (!prdName) throw new ValidationError("A product name is required.");
      if (!isDate(dueDate)) throw new ValidationError("A valid due date (YYYY-MM-DD) is required.");
      const item = await excludedNeedWipStore.exclude(pool, {
        gate,
        prdName,
        dueDate,
        arriveBy: arriveBy && isDate(arriveBy) ? arriveBy : null,
        qty: Number.isFinite(qty) ? qty : null,
        actor: actorOf(req),
        actorName: nameOf(req),
      });
      invalidatePlanCaches();
      presenceRouter.broadcastNeedWip?.({ action: "exclude", gate, prdName, dueDate, by: actorOf(req), byName: nameOf(req) });
      return res.json({ status: "OK", data: { item } });
    } catch (error) {
      return fail(res, error, "Unable to remove Input WIP from the board.");
    }
  });

  router.delete("/excluded-need-wip", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const gate = typeof req.body?.gate === "string" ? req.body.gate.trim() : "";
      if (!LEVELING_GATES.includes(gate)) throw new ValidationError("A valid gate is required.");
      const restoreAll = req.body?.restoreAll === true;
      if (restoreAll) {
        const count = await excludedNeedWipStore.restoreGate(pool, gate);
        invalidatePlanCaches();
        presenceRouter.broadcastNeedWip?.({ action: "restore", gate, restoreAll: true, by: actorOf(req), byName: nameOf(req) });
        return res.json({ status: "OK", data: { gate, restoredCount: count } });
      }
      const prdName = typeof req.body?.prdName === "string" ? req.body.prdName.trim() : "";
      const dueDate = typeof req.body?.dueDate === "string" ? req.body.dueDate.trim() : "";
      if (!prdName) throw new ValidationError("A product name is required.");
      if (!isDate(dueDate)) throw new ValidationError("A valid due date (YYYY-MM-DD) is required.");
      const restored = await excludedNeedWipStore.restore(pool, { gate, prdName, dueDate });
      invalidatePlanCaches();
      presenceRouter.broadcastNeedWip?.({ action: "restore", gate, prdName, dueDate, by: actorOf(req), byName: nameOf(req) });
      return res.json({ status: "OK", data: { gate, prdName, dueDate, restored } });
    } catch (error) {
      return fail(res, error, "Unable to restore Input WIP to the board.");
    }
  });

  // Lookup lot_status, pending_reason, lot_problem from smart.smart_pln_wip_process_product for Removed-from-WIP lots.
  router.post("/removed-wip-details", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const rawLots = Array.isArray(req.body?.lots) ? req.body.lots : [];
      const lots = [
        ...new Set(
          rawLots
            .map((v) => (typeof v === "string" ? v.trim() : ""))
            .filter(Boolean)
        ),
      ].slice(0, 500);
      if (lots.length === 0) {
        return res.json({ status: "OK", data: { detailsByLot: {} } });
      }
      const result = await pool.query(
        `SELECT DISTINCT ON (TRIM(lot))
           TRIM(lot) AS lot_no,
           NULLIF(TRIM(lot_status), '') AS lot_status,
           NULLIF(TRIM(pending_reason), '') AS pending_reason,
           NULLIF(TRIM(lot_problem), '') AS lot_problem,
           NULLIF(TRIM(proc_disp), '') AS proc_disp
         FROM smart.smart_pln_wip_process_product
         WHERE lot IS NOT NULL AND TRIM(lot) = ANY($1::text[])
         ORDER BY TRIM(lot), in_date DESC NULLS LAST, "row_number" DESC NULLS LAST`,
        [lots]
      );
      const detailsByLot = Object.create(null);
      for (const row of result.rows) {
        if (!row.lot_no) continue;
        detailsByLot[row.lot_no] = {
          lotStatus: row.lot_status ?? null,
          pendingReason: row.pending_reason ?? null,
          lotProblem: row.lot_problem ?? null,
          procDisp: row.proc_disp ?? null,
        };
      }
      return res.json({ status: "OK", data: { detailsByLot } });
    } catch (error) {
      return fail(res, error, "Unable to load removed WIP lot details.");
    }
  });

  // Lookup exact cause for Removed Need WIP items (Not in routing / Covered by WIP / Covered by FG / SO due moved / SO closed).
  router.post("/removed-need-wip-details", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const seen = new Set();
      const items = [];
      for (const raw of rawItems) {
        const gate = typeof raw?.gate === "string" ? raw.gate.trim() : "";
        const prdName = typeof raw?.prdName === "string" ? raw.prdName.trim() : "";
        const dueDate = typeof raw?.dueDate === "string" ? raw.dueDate.trim() : "";
        if (!gate || !prdName || !isDate(dueDate)) continue;
        const key = `${gate}|${prdName}|${dueDate}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ key, gate, prdName, dueDate });
        if (items.length >= 300) break;
      }
      if (items.length === 0) {
        return res.json({ status: "OK", data: { detailsByKey: {} } });
      }

      const uniquePrds = [...new Set(items.map((i) => i.prdName))];
      const prdDueSeen = new Set();
      const prdDuePrds = [];
      const prdDueDates = [];
      for (const item of items) {
        const pdKey = `${item.prdName}|${item.dueDate}`;
        if (prdDueSeen.has(pdKey)) continue;
        prdDueSeen.add(pdKey);
        prdDuePrds.push(item.prdName);
        prdDueDates.push(item.dueDate);
      }

      const [routeRes, wipRes, soRes, movedRes] = await Promise.all([
        pool
          .query(
            `SELECT prd_name,
                    array_agg(DISTINCT CASE gate_name WHEN 'MMOT1' THEN 'MMOT' WHEN 'MBLK1' THEN 'MBLK' ELSE gate_name END) AS gates
             FROM planning.prd_routing_master
             WHERE prd_name = ANY($1::text[])
             GROUP BY prd_name`,
            [uniquePrds]
          )
          .catch(() => ({ rows: [] })),
        pool
          .query(
            `SELECT g.gate_name,
                    TRIM(g.prd_name) AS prd_name,
                    to_char(g.due_date, 'YYYY-MM-DD') AS due_date,
                    COUNT(DISTINCT TRIM(g.lot_no))::int AS lot_count
             FROM planning.planning_summary_gate g
             JOIN unnest($1::text[], $2::text[], $3::date[]) AS req(gate_name, prd_name, due_date)
               ON g.gate_name = req.gate_name
              AND TRIM(g.prd_name) = req.prd_name
              AND g.due_date = req.due_date
             WHERE g.gate_state <> 'need_wip'
               AND g.lot_no IS NOT NULL
               AND TRIM(g.lot_no) <> ''
               AND UPPER(TRIM(g.lot_no)) <> 'NEED WIP'
             GROUP BY g.gate_name, TRIM(g.prd_name), g.due_date`,
            [items.map((i) => i.gate), items.map((i) => i.prdName), items.map((i) => i.dueDate)]
          )
          .catch(() => ({ rows: [] })),
        pool
          .query(
            `SELECT TRIM(b.prd_name) AS prd_name,
                    to_char(b.due_date, 'YYYY-MM-DD') AS due_date,
                    SUM(COALESCE(b.so_bal, 0))::float8 AS so_bal,
                    SUM(COALESCE(b.net_required_pcs, 0))::float8 AS net_required_pcs,
                    BOOL_OR(LOWER(COALESCE(b.status, '')) = 'ready') AS is_ready
             FROM planning.so_balance b
             JOIN unnest($1::text[], $2::date[]) AS req(prd_name, due_date)
               ON TRIM(b.prd_name) = req.prd_name
              AND b.due_date = req.due_date
             GROUP BY TRIM(b.prd_name), b.due_date`,
            [prdDuePrds, prdDueDates]
          )
          .catch(() => ({ rows: [] })),
        pool
          .query(
            `WITH hist AS (
               SELECT DISTINCT
                      h.prd_name,
                      h.due_date AS old_due_date,
                      h.so_no,
                      h.po_no
               FROM planning.so_balance_history_so_no h
               JOIN unnest($1::text[], $2::date[]) AS req(prd_name, due_date)
                 ON TRIM(h.prd_name) = req.prd_name
                AND h.due_date = req.due_date
               WHERE NOT EXISTS (
                 SELECT 1
                 FROM smart.smart_pln_po_so_no c1
                 WHERE c1.prd_name = h.prd_name
                   AND c1.due_date = h.due_date
                   AND c1.so_no = h.so_no
                   AND c1.po_no = h.po_no
               )
             ),
             moved AS (
               SELECT TRIM(hist.prd_name) AS prd_name,
                      to_char(hist.old_due_date, 'YYYY-MM-DD') AS old_due_date,
                      TRIM(hist.so_no) AS so_no,
                      TRIM(COALESCE(hist.po_no, '')) AS po_no,
                      to_char(c2.due_date, 'YYYY-MM-DD') AS new_due_date,
                      SUM(COALESCE(c2.po_bal, 0))::float8 AS po_bal
               FROM hist
               JOIN smart.smart_pln_po_so_no c2
                 ON c2.prd_name = hist.prd_name
                AND c2.so_no = hist.so_no
                AND c2.po_no = hist.po_no
                AND c2.due_date <> hist.old_due_date
               GROUP BY TRIM(hist.prd_name), hist.old_due_date, TRIM(hist.so_no), TRIM(COALESCE(hist.po_no, '')), c2.due_date
             )
             SELECT prd_name,
                    old_due_date,
                    ARRAY_AGG(DISTINCT new_due_date ORDER BY new_due_date) AS moved_to_dates,
                    JSONB_AGG(
                      jsonb_build_object(
                        'soNo', so_no,
                        'poNo', po_no,
                        'dueDate', new_due_date,
                        'poBal', po_bal
                      )
                      ORDER BY new_due_date, so_no, po_no
                    ) AS moves
             FROM moved
             GROUP BY prd_name, old_due_date`,
            [prdDuePrds, prdDueDates]
          )
          .catch(() => ({ rows: [] })),
      ]);

      const routedByPrd = new Map(routeRes.rows.map((r) => [r.prd_name, Array.isArray(r.gates) ? r.gates : []]));
      const wipLotsByKey = new Map(
        wipRes.rows.map((r) => [`${r.gate_name}|${r.prd_name}|${r.due_date}`, Number(r.lot_count) || 0])
      );
      const soByPrdDue = new Map(
        soRes.rows.map((r) => [
          `${r.prd_name}|${r.due_date}`,
          {
            soBal: Number(r.so_bal) || 0,
            netRequired: Number(r.net_required_pcs) || 0,
            isReady: Boolean(r.is_ready),
          },
        ])
      );
      const movedByPrdDue = new Map(
        movedRes.rows.map((r) => [
          `${r.prd_name}|${r.old_due_date}`,
          Array.isArray(r.moved_to_dates) ? r.moved_to_dates.filter(Boolean) : [],
        ])
      );
      // Which SO / PO went to which new due date, ordered by date, SO, PO (plain
      // comparison, so both databases give the same order).
      const movesByPrdDue = new Map(
        movedRes.rows.map((r) => [
          `${r.prd_name}|${r.old_due_date}`,
          (Array.isArray(r.moves) ? r.moves : [])
            .filter((m) => m && m.soNo && m.dueDate)
            .map((m) => ({
              soNo: String(m.soNo),
              poNo: m.poNo ? String(m.poNo) : "",
              dueDate: String(m.dueDate),
              ...(m.poBal !== null && m.poBal !== undefined && Number.isFinite(Number(m.poBal))
                ? { poBal: Number(m.poBal) }
                : {}),
            }))
            .sort((a, b) => {
              for (const k of ["dueDate", "soNo", "poNo"]) {
                if (a[k] < b[k]) return -1;
                if (a[k] > b[k]) return 1;
              }
              return 0;
            }),
        ])
      );

      const detailsByKey = Object.create(null);
      for (const item of items) {
        const pdKey = `${item.prdName}|${item.dueDate}`;
        const routedGates = routedByPrd.get(item.prdName);
        const lotCount = wipLotsByKey.get(item.key) ?? 0;
        const so = soByPrdDue.get(pdKey);
        const movedToDates = movedByPrdDue.get(pdKey) ?? [];

        if (routedGates && routedGates.length > 0 && !routedGates.includes(item.gate)) {
          detailsByKey[item.key] = { reasonCode: "not_in_routing", lotCount: 0, movedToDates: [] };
        } else if (lotCount > 0) {
          detailsByKey[item.key] = { reasonCode: "covered_wip", lotCount, movedToDates: [] };
        } else if (so && so.soBal > 0 && (so.netRequired <= 0 || so.isReady)) {
          detailsByKey[item.key] = { reasonCode: "covered_fg", lotCount: 0, movedToDates: [] };
        } else if (movedToDates.length > 0) {
          detailsByKey[item.key] = {
            reasonCode: "due_moved",
            lotCount: 0,
            movedToDates,
            moves: movesByPrdDue.get(pdKey) ?? [],
          };
        } else if (!so || so.soBal <= 0) {
          detailsByKey[item.key] = { reasonCode: "so_closed", lotCount: 0, movedToDates: [] };
        } else {
          detailsByKey[item.key] = { reasonCode: "no_shortage", lotCount: 0, movedToDates: [] };
        }
      }

      return res.json({ status: "OK", data: { detailsByKey } });
    } catch (error) {
      return fail(res, error, "Unable to load removed Need WIP details.");
    }
  });

  // Product full routing (prd_routing_master) with live WIP lot counts per process (wip_in_process) joined on (prd_name, seq).
  router.get("/product-wip-routing", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const prdName = typeof req.query.prd_name === "string" ? req.query.prd_name.trim() : "";
      const lotNo = typeof req.query.lot_no === "string" ? req.query.lot_no.trim() : "";
      if (!prdName || prdName.length > 150) {
        throw new ValidationError("A valid product name (prd_name) is required.");
      }
      const result = await pool.query(
        `SELECT
           r.seq,
           r.proc_disp,
           r.factory_desc,
           r.gate_name,
           COUNT(DISTINCT w.lot)::int AS lot_count,
           COALESCE(BOOL_OR($2 <> '' AND TRIM(w.lot) = $2), false) AS is_current_lot,
           COALESCE(
             JSON_AGG(
               JSON_BUILD_OBJECT(
                 'lot', TRIM(w.lot),
                 'qty', w.lot_qty::float8,
                 'status', w.lot_status
               ) ORDER BY TRIM(w.lot)
             ) FILTER (WHERE w.lot IS NOT NULL),
             '[]'::json
           ) AS lots
         FROM planning.prd_routing_master r
         LEFT JOIN planning.wip_in_process w
           ON w.prd_name = r.prd_name
          AND w.seq = r.seq
         WHERE r.prd_name = $1
         GROUP BY r.seq, r.proc_disp, r.factory_desc, r.gate_name
         ORDER BY r.seq ASC`,
        [prdName, lotNo]
      );
      const rows = result.rows.map((row) => ({
        seq: Number(row.seq),
        procDisp: row.proc_disp ?? "",
        factoryDesc: row.factory_desc ?? "",
        gateName: row.gate_name ?? "",
        lotCount: Number(row.lot_count ?? 0),
        isCurrentLot: Boolean(row.is_current_lot),
        lots: Array.isArray(row.lots) ? row.lots : [],
      }));
      const totalLots = rows.reduce((sum, item) => sum + item.lotCount, 0);
      const currentSeq = rows.find((item) => item.isCurrentLot)?.seq ?? null;
      return res.json({ status: "OK", data: { prdName, lotNo: lotNo || null, totalLots, currentSeq, rows } });
    } catch (error) {
      return fail(res, error, "Unable to load product WIP routing.");
    }
  });

  return router;
};

module.exports = { createCapacityLevelingRouter, PLAN_METHOD };
