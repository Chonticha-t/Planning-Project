const express = require("express");
const { createInGateRoutingRouter } = require("../Planning In Gate/inGateRouting");
const { randomUUID, createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { createGateTableCache } = require("../Planning Summary Gate/gateTableCache");
const { createCapacityLoadProfiler } = require("./capacityLoadPerformance");
const { createPresenceRouter } = require("./capacityLevelingPresence");
const { createLotNoteRouter } = require("./capacityLevelingLotNotes");
const { buildLevelingView } = require("./capacityLevelingView");
const { buildSavedMoveHistory } = require("./capacityLevelingHistory");
const {
  LEVELING_GATES, VALID_RESOURCE_GROUPS, SHIFTS, NORMAL_VALID_FROM, NORMAL_VALID_TO, ValidationError,
  isDate, dayCapacity, buildCapacityConfig, buildCapacityConfigByGroup, parseSettingsPayload, sameShift,
  arrivalWorkKey, buildArrivalCards, arrivalEndDate, parsePlanPayload, resolveBoardCardOrder,
  mergeLiveStatusIntoLockedRows, enrichSnapshotWithLiveStatus, applyCapacityConfigToSnapshot,
  attachRouteLeads, dropUnroutedFromSnapshot,
} = require("./capacityLeveling");
const { ROUTED_SUMMARY_GATE_SQL } = require("../Planning Summary Gate/routedGates");

// Arrival dates must never reuse plans saved as release dates.
const PLAN_METHOD = "gate_arrival_max_target_v1";
const LEGACY_PLAN_METHODS = ["gate_max_target_occupancy_v1", "gate_segment_target_uph_v1"];
const PLAN_LOCK_KEY = 0x504c4e4c564c; // Serializes capacity and plan writers.
const MAX_RANGE_DAYS = 62;
// Special days older than this are kept on record but no longer read or edited.
const SPECIAL_WINDOW_DAYS = 62;

const SETTINGS_SQL = `
  SELECT setting_id, gate_name, resource_group, shift_code, setting_kind, to_char(valid_from, 'YYYY-MM-DD') AS valid_from,
         is_working_day, resource_count, manpower, regular_minutes_per_shift::float8, ot_enabled,
         ot_minutes_per_shift::float8, break1_enabled, break1_minutes::float8, break2_enabled,
         break2_minutes::float8, lunch_enabled, lunch_minutes::float8, efficiency::float8
  FROM planning.capacity_setting
  WHERE is_active AND resource_group = ANY($2) AND gate_name = ANY($1)
    AND (setting_kind = 'normal' OR valid_from >= CURRENT_DATE - ${SPECIAL_WINDOW_DAYS})`;

const INSERT_SETTING_SQL = `
  INSERT INTO planning.capacity_setting (
    setting_id, gate_name, resource_group, resource_unit, setting_kind, valid_from, valid_to,
    shift_code, is_working_day, resource_count, manpower, regular_minutes_per_shift, ot_enabled,
    ot_minutes_per_shift, break1_enabled, break1_minutes, break2_enabled, break2_minutes,
    lunch_enabled, lunch_minutes, efficiency, created_by
  ) VALUES ($1, $2, $21, 'machine', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`;

const settingParams = (gate, code, kind, from, to, shift, actor, resourceGroup = "ALL") => [
  randomUUID(), gate, kind, from, to, code, shift.enabled, shift.mcLines, shift.manpower, shift.minPerShift,
  shift.otEnabled, shift.otMinutes, shift.break1, shift.break1Min, shift.break2, shift.break2Min,
  shift.lunch, shift.lunchMin, shift.efficiency, actor, resourceGroup,
];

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
    WINDOW w AS (PARTITION BY g.prd_name, g.lot_no, g.due_date, g.status, g.pri ORDER BY g.gate_order)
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

// Gate load uses the routing lead time of the arrow into each gate, divided by that gate's processes.
// Every gate group is read so a gate missing from a routed product is known to be never visited.
const ROUTE_LEAD_SQL = `
  SELECT prd_name, gate_name, MAX(gate_lead_days)::int AS gate_lead_days, MAX(total_proc_in_gate)::int AS total_proc_in_gate
  FROM planning.prd_routing_master
  WHERE prd_name = ANY($1::text[])
  GROUP BY prd_name, gate_name`;

const readRouteRows = async (db, prdNames) => {
  const products = [...new Set(prdNames.filter((name) => typeof name === "string" && name))];
  return products.length ? (await db.query(ROUTE_LEAD_SQL, [products])).rows : [];
};

const withRouteLeads = async (db, rows) => attachRouteLeads(rows, await readRouteRows(db, rows.map((row) => row.prd_name)));

const SOURCE_CHECK_SQL = `
  SELECT g.gate_name,
         TRIM(g.lot_no) AS lot_no,
         to_char(g.arrive_by, 'YYYY-MM-DD') AS arrive_by,
         MIN(g.prd_name) AS prd_name,
         to_char(MIN(g.due_date), 'YYYY-MM-DD') AS due_date,
         MIN(g.process_group) AS process_group,
         MIN(g.prd_category) AS prd_category,
         MIN(g.gate_state) AS gate_state
  FROM (${ROUTED_SUMMARY_GATE_SQL}) g
  WHERE g.gate_name = ANY($1)
    AND g.gate_state <> 'passed'
    AND g.gate_state <> 'need_wip'
    AND g.arrive_by IS NOT NULL
    AND g.lot_no IS NOT NULL
    AND TRIM(g.lot_no) <> ''
    AND UPPER(TRIM(g.lot_no)) <> 'NEED WIP'
  GROUP BY g.gate_name, TRIM(g.lot_no), g.arrive_by
  ORDER BY g.arrive_by ASC, g.gate_name ASC, TRIM(g.lot_no) ASC`;

// Find the head by version first so only that one row's large baseline_snapshot is detoasted.
// Projecting snapshot fields before ORDER BY ... LIMIT would detoast every saved version.
const LATEST_PLAN_SQL = `
  SELECT plan_id, plan_group_id, version_no, note, created_by,
         baseline_snapshot->'boardCardOrder' AS board_card_order,
         baseline_snapshot->'moveHistory' AS move_history,
         (baseline_snapshot->'viewSnapshot'->>'version' = '1') AS has_snapshot,
         to_char(created_at, 'YYYY-MM-DD HH24:MI') AS saved_at
  FROM planning.work_plan
  WHERE plan_id = (
    SELECT head.plan_id FROM planning.work_plan head
    WHERE head.calculation_method = $1
    ORDER BY head.version_no DESC
    LIMIT 1
  )`;

// Only the locked arrival rows are needed, not the whole saved view (cards, calendar, capacity).
// The jsonb comparison keeps the exact `version === 1` rule; the inner query detoasts the snapshot once.
const PLAN_SNAPSHOT_SQL = `
  SELECT (s.view_snapshot->'version' = '1'::jsonb) AS is_v1,
         s.view_snapshot->'data'->'arrivalRows' AS arrival_rows
  FROM (
    SELECT baseline_snapshot->'viewSnapshot' AS view_snapshot
    FROM planning.work_plan
    WHERE plan_id = $1
    OFFSET 0
  ) s`;

const lockedRowsFromSnapshot = (snapshot) => (
  snapshot?.version === 1 && Array.isArray(snapshot?.data?.arrivalRows) ? snapshot.data.arrivalRows : null
);

// Shared across requests, so the rows must never be changed in place.
const freezeRows = (rows) => {
  if (!Array.isArray(rows)) return null;
  for (const row of rows) Object.freeze(row);
  return Object.freeze(rows);
};

// A saved plan version is immutable (only INSERTed; deletion only sets deleted_at), so the head
// plan's locked rows are read once per plan_id. A new save has a new plan_id and replaces the entry.
const createLockedRowsReader = () => {
  let entry = null;
  return async (db, latest) => {
    if (!latest) return null;
    if (latest.view_snapshot !== undefined) return lockedRowsFromSnapshot(latest.view_snapshot);
    if (!latest.has_snapshot) return null;
    if (entry?.planId !== latest.plan_id) {
      const current = { planId: latest.plan_id, promise: null };
      current.promise = db.query(PLAN_SNAPSHOT_SQL, [latest.plan_id]).then(({ rows }) => (
        rows[0]?.is_v1 === true ? freezeRows(rows[0].arrival_rows) : null
      ));
      // Errors are not cached: the next request retries.
      current.promise.catch(() => { if (entry === current) entry = null; });
      entry = current;
    }
    return entry.promise;
  };
};

const MOVES_SQL = `
  SELECT work_key, gate_name, prd_name, lot_no, to_char(due_date, 'YYYY-MM-DD') AS due_date,
         to_char(original_date, 'YYYY-MM-DD') AS original_date, to_char(planned_date, 'YYYY-MM-DD') AS planned_date
  FROM planning.work_plan_gate_item
  WHERE plan_id = $1`;

const INSERT_GATE_ITEMS_SQL = `
  INSERT INTO planning.work_plan_gate_item (
    item_id, plan_id, work_key, gate_name, prd_name, item, lot_no, due_date, source_status,
    source_qty, original_date, planned_date
  )
  SELECT u.item_id, $1::uuid, u.work_key, u.gate_name, u.prd_name, u.item, u.lot_no, u.due_date,
         u.source_status, u.source_qty, u.original_date, u.planned_date
  FROM UNNEST(
    $2::uuid[], $3::text[], $4::varchar[], $5::varchar[], $6::varchar[], $7::varchar[],
    $8::date[], $9::varchar[], $10::numeric[], $11::date[], $12::date[]
  ) AS u(item_id, work_key, gate_name, prd_name, item, lot_no, due_date, source_status,
         source_qty, original_date, planned_date)`;

const buildGateItemColumns = (storedMoves, source) => {
  const cols = {
    itemIds: [], workKeys: [], gates: [], prdNames: [], items: [], lotNos: [],
    dueDates: [], sourceStatuses: [], sourceQtys: [], originalDates: [], plannedDates: [],
  };
  for (const move of storedMoves) {
    const row = source.get(`${move.workKey}|${move.gate}`);
    cols.itemIds.push(randomUUID());
    cols.workKeys.push(move.workKey);
    cols.gates.push(move.gate);
    cols.prdNames.push(row.prdName);
    cols.items.push(row.item ?? null);
    cols.lotNos.push(row.lotNo ?? null);
    cols.dueDates.push(row.dueDate || null);
    cols.sourceStatuses.push(row.status ?? null);
    cols.sourceQtys.push(finiteNonNegative(row.qty));
    cols.originalDates.push(row.baseDate);
    cols.plannedDates.push(move.plannedDate);
  }
  return cols;
};

const INSERT_PLAN_LOT_CARDS_SQL = `
  INSERT INTO planning.work_plan_lot_card (
    plan_id, version_no, lot_no, gate_name, prd_name, next_gate,
    process_group, planned_date, qty_pcs, qty_sheets, pcs_per_sheet
  )
  SELECT $1::uuid, $2::integer, u.lot_no, u.gate_name, u.prd_name, u.next_gate,
         u.process_group, u.planned_date, u.qty_pcs, u.qty_sheets, u.pcs_per_sheet
  FROM UNNEST(
    $3::varchar[], $4::varchar[], $5::varchar[], $6::varchar[],
    $7::varchar[], $8::date[], $9::numeric[], $10::numeric[], $11::numeric[]
  ) AS u(lot_no, gate_name, prd_name, next_gate, process_group, planned_date, qty_pcs, qty_sheets, pcs_per_sheet)
  ON CONFLICT (plan_id, lot_no, gate_name, planned_date) DO NOTHING`;

const finiteNonNegative = (value) => {
  const num = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(num) && num >= 0 ? num : null;
};

const finitePositive = (value) => {
  const num = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(num) && num > 0 ? num : null;
};

// Deduplicate lot cards by (lot_no, gate_name, planned_date) for relational indexing.
const buildPlanLotCardColumns = (cards) => {
  const seen = new Set();
  const cols = {
    lotNos: [], gates: [], prdNames: [], nextGates: [],
    processGroups: [], plannedDates: [], qtyPcs: [], qtySheets: [], pcsPerSheet: [],
  };
  for (const card of Array.isArray(cards) ? cards : []) {
    if (card?.kind !== "lot") continue;
    const lotNo = typeof card.lotNo === "string" ? card.lotNo.trim() : "";
    const gateName = typeof card.gate === "string" ? card.gate.trim() : "";
    const prdName = typeof card.prdName === "string" ? card.prdName.trim() : "";
    const plannedDate = card.plannedDate;
    if (!lotNo || !gateName || !prdName || !isDate(plannedDate)) continue;
    const key = `${lotNo}\0${gateName}\0${plannedDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const nextGate = typeof card.nextGate === "string" && card.nextGate.trim() ? card.nextGate.trim() : null;
    const processGroup = typeof card.processGroup === "string" && card.processGroup.trim() ? card.processGroup.trim() : null;
    cols.lotNos.push(lotNo);
    cols.gates.push(gateName);
    cols.prdNames.push(prdName);
    cols.nextGates.push(nextGate);
    cols.processGroups.push(processGroup);
    cols.plannedDates.push(plannedDate);
    cols.qtyPcs.push(finiteNonNegative(card.qty));
    cols.qtySheets.push(finiteNonNegative(card.sheets));
    cols.pcsPerSheet.push(finitePositive(card.allocations?.[0]?.pcs_per_sheet));
  }
  return cols;
};

const planInfo = (row) => (row ? {
  planId: row.plan_id, version: row.version_no, note: row.note, savedBy: row.created_by, savedAt: row.saved_at,
} : null);

// The highest version stays active: only older versions may be soft-deleted.
// Include deleted versions when determining the head so version numbers are never reused.
// Read the boolean has_snapshot column when available so listing 50 plans never detoasts baseline_snapshot.
const HISTORY_META_COLUMNS = `p.plan_id, p.version_no, p.note, p.created_by,
  p.has_snapshot,
  to_char(p.created_at, 'YYYY-MM-DD HH24:MI') AS saved_at,
  (SELECT head.plan_id FROM planning.work_plan head
   WHERE head.calculation_method = $1 ORDER BY head.version_no DESC LIMIT 1) AS current_plan_id`;
const HISTORY_COLUMNS = `p.plan_id, p.version_no, p.note, p.created_by,
  (p.baseline_snapshot->'viewSnapshot'->>'version' = '1') AS has_snapshot,
  to_char(p.created_at, 'YYYY-MM-DD HH24:MI') AS saved_at,
  (SELECT head.plan_id FROM planning.work_plan head
   WHERE head.calculation_method = $1 ORDER BY head.version_no DESC LIMIT 1) AS current_plan_id`;
const historyInfo = (row) => ({ ...planInfo(row), isActive: row.plan_id === row.current_plan_id, hasSnapshot: Boolean(row.has_snapshot) });
const isPlanId = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Compact live snapshot for Planning In Gate: cards already have allocations in arrivalRows,
// and Planning In Gate rebuilds board rows from arrivalRows + cards without needing card.allocations duplicated.
const compactLiveSnapshot = (snapshot) => {
  if (!snapshot || !Array.isArray(snapshot.cards)) return snapshot;
  return {
    ...snapshot,
    cards: snapshot.cards.map(({ allocations: _allocations, ...card }) => card),
  };
};

const createCapacityLevelingRouter = ({ pool, verifyPlanner, loadCalendar, cacheOptions = {}, inGateCacheOptions = {}, logLoadPerformance }) => {
  const router = express.Router();
  const observationCacheOptions = { maxBytes: 16 * 1024 * 1024, ...inGateCacheOptions };
  const finishedCache = createGateTableCache(observationCacheOptions);
  const monthlyCache = createGateTableCache(observationCacheOptions);
  const configuredTtl = Number(process.env.PLANNING_CAPACITY_CACHE_TTL_MS ?? 60000);
  const configuredMb = Number(process.env.PLANNING_CAPACITY_CACHE_MAX_MB ?? 128);
  const maxCacheBytes = (Number.isFinite(configuredMb) && configuredMb >= 0 ? configuredMb : 128) * 1024 * 1024;
  // Use the same memory ceiling as loadCache so large live plan snapshots do not get evicted as OVERSIZE.
  const livePlanCache = createGateTableCache({
    maxEntries: 2,
    maxBytes: maxCacheBytes,
    ...inGateCacheOptions,
  });
  router.use("/routing", createInGateRoutingRouter({ pool, finishedCache, monthlyCache }));
  const loadCache = createGateTableCache({
    ttlMs: Number.isFinite(configuredTtl) && configuredTtl >= 0 ? configuredTtl : 60000,
    maxBytes: maxCacheBytes,
    ...cacheOptions,
  });
  router.use(createPresenceRouter({ pool, verifyPlanner }));
  const readLockedSourceRows = createLockedRowsReader();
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
        message: "Capacity tables are not set up yet. Run python manage.py Capacity_Leveling in smartfactory first." });
    }
    return res.status(503).json({ status: "ERROR", code: "UNAVAILABLE", message });
  };
  // Lot notes save immediately and are read separately, so they never touch /load's cache or plan versions.
  router.use(createLotNoteRouter({ pool, verifyPlanner, fail }));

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

  const parseResourceGroup = (raw) => {
    if (raw === undefined || raw === null || raw === "") return "ALL";
    if (typeof raw !== "string" || !VALID_RESOURCE_GROUPS.includes(raw)) {
      throw new ValidationError("Unknown capacity resource group.");
    }
    return raw;
  };
  const readConfigRows = async (db) => (await db.query(SETTINGS_SQL, [LEVELING_GATES, VALID_RESOURCE_GROUPS])).rows;
  const readConfig = async (db, resourceGroup = "ALL") => buildCapacityConfig(await readConfigRows(db), resourceGroup);
  const readConfigBundle = async (db) => {
    const rows = await readConfigRows(db);
    return {
      config: buildCapacityConfig(rows, "ALL"),
      configByGroup: buildCapacityConfigByGroup(rows),
    };
  };
  const actorOf = (req) => String(req.user?.username || "admin").slice(0, 150);

  const historyFail = (res, error) => {
    if (error?.code === "42703") {
      return res.status(503).json({ status: "ERROR", code: "HISTORY_SCHEMA_NOT_READY",
        message: "Plan history is not set up yet. Run python manage.py Capacity_Leveling in smartfactory to upgrade the tables." });
    }
    return fail(res, error, "Unable to access plan history. Please try again.");
  };

  // Cache immutable saved plan snapshots (and moves/order) by plan_id in a plain in-memory LRU
  // (avoiding JSON.stringify byte-counting of large 20-40MB objects on every cold load).
  const planDetailStore = new Map();
  const MAX_PLAN_DETAIL_ENTRIES = 2;
  const planDetailCache = {
    invalidate() { planDetailStore.clear(); },
  };
  let hasSnapshotColumnAvailable = null;

  const queryPlanMeta = async (sqlWithColumn, sqlFallback, params) => {
    if (hasSnapshotColumnAvailable === false) {
      return pool.query(sqlFallback, params);
    }
    try {
      const result = await pool.query(sqlWithColumn, params);
      hasSnapshotColumnAvailable = true;
      return result;
    } catch (error) {
      if (error?.code === "42703" && /has_snapshot/i.test(error.message || "")) {
        hasSnapshotColumnAvailable = false;
        return pool.query(sqlFallback, params);
      }
      throw error;
    }
  };

  // Detoast baseline_snapshot only ONCE per plan_id via subquery (OFFSET 0), and fetch moves in parallel.
  const loadImmutablePlanDetail = async (planId) => {
    const existing = planDetailStore.get(planId);
    if (existing) {
      planDetailStore.delete(planId);
      planDetailStore.set(planId, existing);
      return existing;
    }
    const promise = (async () => {
      const [planRes, movesRes] = await Promise.all([
        pool.query(`SELECT s.plan_id, s.version_no, s.note, s.created_by, s.saved_at,
            s.baseline_snapshot->'boardCardOrder' AS board_card_order,
            s.baseline_snapshot->'viewSnapshot' AS view_snapshot
          FROM (
            SELECT p.plan_id, p.version_no, p.note, p.created_by,
                   to_char(p.created_at, 'YYYY-MM-DD HH24:MI') AS saved_at,
                   p.baseline_snapshot
            FROM planning.work_plan p
            WHERE p.calculation_method = $1 AND p.plan_id = $2 AND p.deleted_at IS NULL
            OFFSET 0
          ) s`,
        [PLAN_METHOD, planId]),
        pool.query(MOVES_SQL, [planId]),
      ]);
      if (!planRes.rows.length) return null;
      const row = planRes.rows[0];
      const baseSnapshot = row.view_snapshot?.version === 1 && row.view_snapshot?.data
        ? { ...row.view_snapshot.data, plan: planInfo(row) } : null;
      return {
        row,
        moves: movesRes.rows.map((move) => ({ workKey: move.work_key, gate: move.gate_name,
          prdName: move.prd_name, lotNo: move.lot_no, dueDate: move.due_date,
          originalDate: move.original_date, plannedDate: move.planned_date })),
        boardCardOrder: row.board_card_order ?? [],
        baseSnapshot,
      };
    })();
    planDetailStore.set(planId, promise);
    while (planDetailStore.size > MAX_PLAN_DETAIL_ENTRIES) {
      planDetailStore.delete(planDetailStore.keys().next().value);
    }
    promise.then((val) => {
      if (val === null && planDetailStore.get(planId) === promise) planDetailStore.delete(planId);
    }).catch(() => {
      if (planDetailStore.get(planId) === promise) planDetailStore.delete(planId);
    });
    return promise;
  };

  // Pre-serialized live payload cache: stores ONLY one representation per (planId, isActive, compact) key
  // as a JSON string so gateTableCache never wastes CPU running JSON.stringify twice or hitting OVERSIZE.
  const loadLivePlanPayload = async (metaRow, { refresh = false, compact = false } = {}) => {
    const planId = metaRow.plan_id;
    const plan = historyInfo(metaRow);
    const cacheKey = `${planId}|${plan.isActive ? "active" : "older"}|${compact ? "compact" : "full"}`;
    const cached = await livePlanCache.read(cacheKey, async () => {
      // Run immutable snapshot read, live Summary Gate query, and current capacity config in parallel.
      const [detail, worksRes, { config, configByGroup }] = await Promise.all([
        loadImmutablePlanDetail(planId),
        pool.query(WORKS_SQL, [LEVELING_GATES]),
        readConfigBundle(pool),
      ]);
      if (!detail || !detail.baseSnapshot) return null;
      const routes = await readRouteRows(pool, (detail.baseSnapshot.arrivalRows ?? []).map((row) => row.prd_name));
      const enriched = enrichSnapshotWithLiveStatus(
        dropUnroutedFromSnapshot(detail.baseSnapshot, routes),
        worksRes.rows
      );
      let extraCalendarDays = [];
      if (Array.isArray(enriched.calendarDays) && enriched.capacity) {
        const knownDates = new Set(
          [...enriched.calendarDays, ...(enriched.days ?? [])]
            .map((entry) => entry?.date)
            .filter(isDate)
        );
        const missing = [...new Set(
          (enriched.cards ?? [])
            .map((card) => card?.plannedDate)
            .filter((date) => isDate(date) && !knownDates.has(date))
        )].sort();
        if (missing.length > 0) {
          const { calendar } = await loadCalendar(missing[0], missing[missing.length - 1]);
          extraCalendarDays = missing.map((date) => ({ date, isWorking: calendar.isWorking(date) }));
        }
      }
      const liveSnapshot = applyCapacityConfigToSnapshot(enriched, config, extraCalendarDays, configByGroup);
      const snapshot = compact ? compactLiveSnapshot(liveSnapshot) : liveSnapshot;
      return JSON.stringify({
        status: "OK",
        data: {
          plan,
          moves: detail.moves,
          boardCardOrder: detail.boardCardOrder,
          snapshot: { ...snapshot, plan: planInfo(metaRow) },
        },
      });
    }, { force: refresh });
    return cached;
  };

  const buildPlanDetailPayload = async (metaRow, { live = false, refresh = false, compact = false } = {}) => {
    const planId = metaRow.plan_id;
    const plan = historyInfo(metaRow);
    if (live && plan.hasSnapshot) {
      const cached = await loadLivePlanPayload(metaRow, { refresh, compact });
      if (cached.value) {
        return { cacheStatus: cached.status, serializedJson: cached.value };
      }
    }

    const detail = await loadImmutablePlanDetail(planId);
    if (!detail) return null;
    if (detail.baseSnapshot && live) {
      const cached = await loadLivePlanPayload(metaRow, { refresh, compact });
      if (cached.value) {
        return { cacheStatus: cached.status, serializedJson: cached.value };
      }
    }
    return {
      cacheStatus: null,
      data: {
        plan,
        moves: detail.moves,
        boardCardOrder: detail.boardCardOrder,
        snapshot: detail.baseSnapshot ? { ...detail.baseSnapshot, plan: planInfo(metaRow) } : null,
      },
    };
  };

  router.get("/plans", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const before = req.query.before;
      if (before !== undefined && (typeof before !== "string" || !/^[1-9]\d*$/.test(before) ||
        !Number.isSafeInteger(Number(before)) || Number(before) > 2147483647)) {
        throw new ValidationError("The history cursor is invalid.");
      }
      const params = [PLAN_METHOD, before === undefined ? null : Number(before)];
      const whereClause = `FROM planning.work_plan p
        WHERE p.calculation_method = $1 AND p.deleted_at IS NULL
          AND ($2::integer IS NULL OR p.version_no < $2)
        ORDER BY p.version_no DESC LIMIT 51`;
      const { rows } = await queryPlanMeta(
        `SELECT ${HISTORY_META_COLUMNS} ${whereClause}`,
        `SELECT ${HISTORY_COLUMNS} ${whereClause}`,
        params
      );
      return res.json({ status: "OK", data: {
        plans: rows.slice(0, 50).map(historyInfo),
        nextBefore: rows.length > 50 ? rows[49].version_no : null,
      } });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  const sendPlanDetailResult = (res, result) => {
    if (result.cacheStatus) res.set("X-In-Gate-Cache", result.cacheStatus);
    if (result.serializedJson) {
      return res.type("application/json").send(result.serializedJson);
    }
    return res.json({ status: "OK", data: result.data });
  };

  // Single-request endpoint for Planning In Gate to fetch the active plan directly
  // without first calling GET /plans to discover the active planId.
  router.get("/plans/active", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const whereClause = `FROM planning.work_plan p
        WHERE p.calculation_method = $1 AND p.deleted_at IS NULL
        ORDER BY p.version_no DESC LIMIT 1`;
      const { rows } = await queryPlanMeta(
        `SELECT ${HISTORY_META_COLUMNS} ${whereClause}`,
        `SELECT ${HISTORY_COLUMNS} ${whereClause}`,
        [PLAN_METHOD]
      );
      if (!rows.length) return res.json({ status: "OK", data: null });
      const live = req.query.live === "true";
      const refresh = req.query.refresh === "true";
      const compact = req.query.compact === "true";
      const result = await buildPlanDetailPayload(rows[0], { live, refresh, compact });
      if (!result) return res.json({ status: "OK", data: null });
      return sendPlanDetailResult(res, result);
    } catch (error) {
      return historyFail(res, error);
    }
  });

  router.get("/plans/:planId", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!isPlanId(req.params.planId)) throw new ValidationError("The plan ID is invalid.");
      const live = req.query.live === "true";
      const refresh = req.query.refresh === "true";
      const compact = req.query.compact === "true";
      if (live) {
        const whereClause = `FROM planning.work_plan p
          WHERE p.calculation_method = $1 AND p.plan_id = $2 AND p.deleted_at IS NULL`;
        const { rows } = await queryPlanMeta(
          `SELECT ${HISTORY_META_COLUMNS} ${whereClause}`,
          `SELECT ${HISTORY_COLUMNS} ${whereClause}`,
          [PLAN_METHOD, req.params.planId]
        );
        if (!rows.length) return res.status(404).json({ status: "ERROR", code: "PLAN_NOT_FOUND",
          message: "This plan was deleted or is no longer available." });
        const result = await buildPlanDetailPayload(rows[0], { live: true, refresh, compact });
        if (!result) return res.status(404).json({ status: "ERROR", code: "PLAN_NOT_FOUND",
          message: "This plan was deleted or is no longer available." });
        return sendPlanDetailResult(res, result);
      }

      const { rows } = await pool.query(`SELECT ${HISTORY_COLUMNS},
          p.baseline_snapshot->'boardCardOrder' AS board_card_order,
          p.baseline_snapshot->'viewSnapshot' AS view_snapshot
        FROM planning.work_plan p
        WHERE p.calculation_method = $1 AND p.plan_id = $2 AND p.deleted_at IS NULL`,
      [PLAN_METHOD, req.params.planId]);
      if (!rows.length) return res.status(404).json({ status: "ERROR", code: "PLAN_NOT_FOUND",
        message: "This plan was deleted or is no longer available." });
      const moves = (await pool.query(MOVES_SQL, [req.params.planId])).rows;
      const snapshot = rows[0].view_snapshot?.version === 1 && rows[0].view_snapshot?.data
        ? { ...rows[0].view_snapshot.data, plan: planInfo(rows[0]) } : null;
      return res.json({ status: "OK", data: {
        plan: historyInfo(rows[0]),
        moves: moves.map((move) => ({ workKey: move.work_key, gate: move.gate_name,
          prdName: move.prd_name, lotNo: move.lot_no, dueDate: move.due_date,
          originalDate: move.original_date, plannedDate: move.planned_date })),
        boardCardOrder: rows[0].board_card_order ?? [],
        snapshot,
      } });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  router.delete("/plans/:planId", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!isPlanId(req.params.planId)) throw new ValidationError("The plan ID is invalid.");
      const outcome = await inTransaction(async (client) => {
        const latest = (await client.query(LATEST_PLAN_SQL, [PLAN_METHOD])).rows[0];
        if (latest?.plan_id === req.params.planId) return "ACTIVE_PLAN";
        const { rows } = await client.query(`UPDATE planning.work_plan
          SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $3
          WHERE calculation_method = $1 AND plan_id = $2 AND deleted_at IS NULL
          RETURNING plan_id`, [PLAN_METHOD, req.params.planId, actorOf(req)]);
        return rows.length ? "DELETED" : "PLAN_NOT_FOUND";
      });
      if (outcome === "ACTIVE_PLAN") return res.status(409).json({ status: "ERROR", code: outcome,
        message: "The active plan cannot be deleted. Only older versions can be deleted." });
      if (outcome === "PLAN_NOT_FOUND") return res.status(404).json({ status: "ERROR", code: outcome,
        message: "This plan was deleted or is no longer available." });
      loadCache.invalidate();
      planDetailCache.invalidate();
      livePlanCache.invalidate();
      return res.json({ status: "OK", message: "Plan removed from history. The active plan is unchanged." });
    } catch (error) {
      return historyFail(res, error);
    }
  });

  router.get("/capacity", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const resourceGroup = parseResourceGroup(req.query.resourceGroup);
      const gates = await readConfig(pool, resourceGroup);
      return res.json({ status: "OK", data: { gates, resourceGroup, revision: capacityRevision(gates) } });
    } catch (error) {
      return fail(res, error, "Unable to load capacity settings. Please try again.");
    }
  });

  // Changed shifts are retired and re-inserted so earlier settings stay on record. Special days
  // are saved in the same transaction: a day type per date, for that gate, resource group and shift only.
  router.put("/capacity", verifyPlanner, async (req, res) => {
    try {
      const resourceGroup = parseResourceGroup(req.body?.resourceGroup);
      const gates = parseSettingsPayload(req.body);
      const config = await inTransaction(async (client) => {
        const current = await readConfig(client, resourceGroup);
        if (req.body.baseRevision !== undefined && req.body.baseRevision !== capacityRevision(current)) {
          const error = new Error("Someone updated capacity settings. Reopen Capacity Configuration to load the latest settings before saving again.");
          error.code = "CAPACITY_VERSION_CONFLICT";
          throw error;
        }
        for (const gate of gates) {
          const existing = current.find((item) => item.gate === gate.gate);
          for (const code of SHIFTS) {
            const before = existing.shifts[code];
            const { specialDays, ...after } = gate.shifts[code];
            if (!before.settingId || !sameShift(before, after)) {
              if (before.settingId) {
                await client.query(`UPDATE planning.capacity_setting SET is_active = false, updated_at = CURRENT_TIMESTAMP
                  WHERE setting_id = $1`, [before.settingId]);
              }
              await client.query(INSERT_SETTING_SQL, settingParams(
                gate.gate, code, "normal", NORMAL_VALID_FROM, NORMAL_VALID_TO, after, actorOf(req), resourceGroup));
            }
            if (!specialDays) continue;
            const changed = [...new Set([...Object.keys(before.specialDays), ...Object.keys(specialDays)])]
              .filter((date) => before.specialDays[date] !== specialDays[date]);
            // When saving a group for the first time (migrating from 'ALL' fallback), persist all active specialDays for this group.
            const datesToWrite = before.settingId
              ? changed.filter((day) => specialDays[day])
              : Object.keys(specialDays).filter((day) => specialDays[day]);
            if (changed.length) {
              if (resourceGroup === "ALL") {
                await client.query(`UPDATE planning.capacity_setting SET is_active = false, updated_at = CURRENT_TIMESTAMP
                  WHERE is_active AND setting_kind = 'exception' AND resource_group = 'ALL'
                    AND gate_name = $1 AND shift_code = $2 AND valid_from = ANY($3::date[])`, [gate.gate, code, changed]);
              } else {
                await client.query(`UPDATE planning.capacity_setting SET is_active = false, updated_at = CURRENT_TIMESTAMP
                  WHERE is_active AND setting_kind = 'exception' AND resource_group = $4
                    AND gate_name = $1 AND shift_code = $2 AND valid_from = ANY($3::date[])`, [gate.gate, code, changed, resourceGroup]);
              }
            }
            for (const date of datesToWrite) {
              // The table needs a complete row; only the day type is read back from it.
              const row = { ...after, enabled: specialDays[date] !== "off", otEnabled: specialDays[date] === "ot" };
              await client.query(INSERT_SETTING_SQL, settingParams(gate.gate, code, "exception", date, date, row, actorOf(req), resourceGroup));
            }
          }
        }
        return readConfig(client, resourceGroup);
      });
      loadCache.invalidate();
      livePlanCache.invalidate();
      return res.json({ status: "OK", data: { gates: config, resourceGroup, revision: capacityRevision(config) }, message: "Capacity settings saved." });
    } catch (error) {
      if (error.code === "CAPACITY_VERSION_CONFLICT") return res.status(409).json({ status: "ERROR", code: error.code, message: error.message });
      return fail(res, error, "Unable to save capacity settings. Nothing was changed.");
    }
  });

  // Lightweight live lot check so the editor can notify when new lots arrive in Summary Gate while leveling.
  router.get("/source-check", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const [lotsRes, planRes] = await Promise.all([
        pool.query(SOURCE_CHECK_SQL, [LEVELING_GATES]),
        pool.query(LATEST_PLAN_SQL, [PLAN_METHOD]),
      ]);
      const lots = lotsRes.rows.map((row) => ({
        key: `${row.gate_name}|${row.lot_no}|${row.arrive_by ?? ""}`,
        gate: row.gate_name,
        lotNo: row.lot_no,
        prdName: row.prd_name ?? "",
        dueDate: row.due_date ?? "",
        processGroup: row.process_group ?? null,
        prdCategory: row.prd_category ?? null,
        arriveBy: row.arrive_by ?? "",
        gateState: row.gate_state ?? null,
      }));
      const lotKeys = lots.map((item) => item.key);
      const latest = planRes.rows[0];
      return res.json({
        status: "OK",
        data: {
          lotKeys,
          lots,
          totalLots: lotKeys.length,
          latestPlanVersion: latest?.version_no ?? 0,
          latestPlanSavedAt: latest?.saved_at ?? null,
        },
      });
    } catch (error) {
      return fail(res, error, "Unable to check Summary Gate for new lots.");
    }
  });

  // Capacity per gate and day plus live work items from Summary Gate, with the latest saved plan overrides applied.
  router.get("/load", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const profile = createCapacityLoadProfiler(res, pool, { log: logLoadPerformance });
    const db = profile.db;
    try {
      const today = (await db.query("SELECT CURRENT_DATE::text AS today")).rows[0].today;
      const start = typeof req.query.startdate === "string" && req.query.startdate ? req.query.startdate : today;
      if (!isDate(start)) throw new ValidationError("The start date is invalid.");
      // Two weeks by default.
      const end = typeof req.query.stopdate === "string" && req.query.stopdate
        ? req.query.stopdate
        : new Date(Date.parse(`${start}T00:00:00Z`) + 13 * 86400000).toISOString().slice(0, 10);
      if (!isDate(end) || end < start ||
        Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`) > (MAX_RANGE_DAYS - 1) * 86400000) {
        throw new ValidationError(`A valid date range of up to ${MAX_RANGE_DAYS} days is required.`);
      }
      // Small dependency reads stay fresh, including changes made by another backend process.
      const [{ config, configByGroup }, plan] = await Promise.all([
        readConfigBundle(db),
        db.query(LATEST_PLAN_SQL, [PLAN_METHOD]),
      ]);
      const latest = plan.rows[0];
      const force = req.query.refresh === "true";
      const reset = req.query.reset === "true";
      const sync = req.query.sync === "true";
      const useLiveSource = reset || sync;
      const key = JSON.stringify([today, start, end, capacityRevision({ config, configByGroup }), latest?.plan_id ?? null, latest?.version_no ?? 0, ...(reset ? ["reset"] : sync ? ["sync"] : [])]);
      const reading = performance.now();
      const cached = await loadCache.read(key, async () => {
        const lockedRows = useLiveSource ? null : await readLockedSourceRows(db, latest);
        const [works, moves, legacy] = await Promise.all([
          db.query(WORKS_SQL, [LEVELING_GATES]),
          latest ? db.query(MOVES_SQL, [latest.plan_id]).then(result => result.rows) : [],
          latest ? false : Promise.all(LEGACY_PLAN_METHODS.map(method => db.query(LATEST_PLAN_SQL, [method])))
            .then(results => results.some(result => result.rows.length > 0)),
        ]);
        const sourceRows = await withRouteLeads(db, lockedRows ? mergeLiveStatusIntoLockedRows(lockedRows, works.rows) : works.rows);
        return buildLevelingView({ sourceRows, moves, config, configByGroup, today, start, end,
          loadCalendar: force ? (from, to) => loadCalendar(from, to, { force: true }) : loadCalendar,
          history: latest?.move_history, order: latest?.board_card_order,
          plan: planInfo(latest), legacy, calculationMethod: PLAN_METHOD });
      }, { force });
      profile.cache(cached, performance.now() - reading);
      res.set("X-Capacity-Cache", cached.status);
      res.set("X-Capacity-Cache-Reason", cached.reason);
      res.set("X-Capacity-Cache-Age-Ms", String(cached.ageMs));
      return profile.json({ status: "OK", data: cached.value });
    } catch (error) {
      return fail(res, error, "Unable to load gate capacity data. Please try again.");
    }
  });

  // Every immutable version stores date overrides and the shared gate/day card order.
  router.post("/plan", verifyPlanner, async (req, res) => {
    try {
      const today = (await pool.query("SELECT CURRENT_DATE::text AS today")).rows[0].today;
      if (req.body?.calculationMethod !== PLAN_METHOD) throw new ValidationError("Reload the page before saving an arrival plan. Release-date clients are not supported.");
      const { baseVersion, note, moves, boardCardOrder } = parsePlanPayload(req.body, today);
      const resetToRequired = req.body?.resetToRequired === true ||
        (note === "Reset to Required" && moves.length === 0 && Array.isArray(boardCardOrder) && boardCardOrder.length === 0);
      const syncFromSource = req.body?.syncFromSource === true;
      const useLiveSource = resetToRequired || syncFromSource;
      const outcome = await inTransaction(async (client) => {
        const latest = (await client.query(LATEST_PLAN_SQL, [PLAN_METHOD])).rows[0];
        if ((latest?.version_no ?? 0) !== baseVersion) return { conflict: "PLAN_VERSION_CONFLICT" };
        const lockedRows = useLiveSource ? null : await readLockedSourceRows(client, latest);
        const liveRows = (await client.query(WORKS_SQL, [LEVELING_GATES])).rows;
        const sourceRows = await withRouteLeads(client, lockedRows ? mergeLiveStatusIntoLockedRows(lockedRows, liveRows) : liveRows);
        const { config, configByGroup } = await readConfigBundle(client);
        const { cards } = buildArrivalCards(sourceRows, [], today, config);
        const source = new Map(cards.map((card) => [`${card.workKey}|${card.gate}`, card]));
        const missing = moves.filter((move) => !source.has(`${move.workKey}|${move.gate}`));
        if (missing.length) return { conflict: "WORK_NOT_FOUND", missing: missing.length };
        const previousMoves = latest ? (await client.query(MOVES_SQL, [latest.plan_id])).rows : [];
        const submittedKeys = new Set(moves.map((move) => `${move.workKey}|${move.gate}`));
        const retainedPastMoves = !resetToRequired
          ? previousMoves
            .filter((move) => move.planned_date < today && source.has(`${move.work_key}|${move.gate_name}`) && !submittedKeys.has(`${move.work_key}|${move.gate_name}`))
            .map((move) => ({ workKey: move.work_key, gate: move.gate_name, plannedDate: move.planned_date }))
          : [];
        const storedMoves = [...moves, ...retainedPastMoves];
        const gateConfig = new Map(config.map((gate) => [gate.gate, gate]));
        if (moves.length) {
          const moving = moves.map((move) => source.get(`${move.workKey}|${move.gate}`));
          if (moving.some((card) => !card.leadDays || card.loadMin === null || card.kind === "unidentified")) {
            throw new ValidationError("Moved arrivals require valid lead times, normal minutes and a lot or Need WIP identity.");
          }
          const allDates = [today, ...cards.map((card) => card.baseDate), ...storedMoves.map((move) => move.plannedDate)].sort();
          const maxLead = cards.reduce((max, card) => Math.max(max, card.leadDays || 1), 1);
          const calendarEnd = new Date(Date.parse(`${allDates.at(-1)}T00:00:00Z`) + (maxLead * 7 + 14) * 86400000).toISOString().slice(0, 10);
          if (Date.parse(`${calendarEnd}T00:00:00Z`) - Date.parse(`${allDates[0]}T00:00:00Z`) > 3660 * 86400000) {
            throw new ValidationError("The planned arrival exceeds the supported calendar range.");
          }
          const { calendar } = await loadCalendar(allDates[0], calendarEnd);
          for (const move of moves) {
            const card = source.get(`${move.workKey}|${move.gate}`);
            if (dayCapacity(gateConfig.get(move.gate), move.plannedDate, calendar.isWorking(move.plannedDate)).off) {
              throw new ValidationError("Choose an open gate day for every planned arrival.");
            }
            const end = arrivalEndDate(move.plannedDate, card.leadDays, calendar);
            if (!end) throw new ValidationError("The arrival has no complete planning window.");
          }
        }

        const proposedDates = new Map(storedMoves.map((move) => [`${move.workKey}|${move.gate}`, move.plannedDate]));
        const proposedCards = cards.map((card) => ({ ...card,
          plannedDate: proposedDates.get(`${card.workKey}|${card.gate}`) ?? card.baseDate,
        }));
        // Older clients omit order: retain valid saved groups instead of erasing a planner's sequence.
        const order = resolveBoardCardOrder(boardCardOrder ?? latest?.board_card_order, proposedCards, today, boardCardOrder !== undefined);
        const planId = randomUUID();
        const previousCards = buildArrivalCards(sourceRows, previousMoves, today, config).cards;
        const history = buildSavedMoveHistory(previousCards, proposedCards, latest?.board_card_order ?? [], order,
          latest?.move_history, { planId, planVersion: baseVersion + 1, changedBy: actorOf(req),
            changedAt: new Date().toISOString(), note });
        const dates = [today, ...moves.map((move) => move.plannedDate), ...order.map((group) => group.date)].sort();
        const end = new Date(Date.parse(`${today}T00:00:00Z`) + 27 * 86400000).toISOString().slice(0, 10);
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
        const view = await buildLevelingView({ sourceRows: snapshotSourceRows, config, configByGroup, today, start: today, end, loadCalendar,
          moves: storedMoves.map((move) => ({ work_key: move.workKey, gate_name: move.gate,
            original_date: source.get(`${move.workKey}|${move.gate}`).baseDate, planned_date: move.plannedDate })),
          history, order, calculationMethod: PLAN_METHOD });
        await client.query(`INSERT INTO planning.work_plan (
            plan_id, plan_group_id, version_no, previous_plan_id, plan_name, product_group, status,
            horizon_start, horizon_end, source_as_of, calculation_method, note, created_by, baseline_snapshot
          ) VALUES ($1, $2, $3, $4, 'Capacity Leveling', 'ALL', 'draft', $5, $6, CURRENT_TIMESTAMP, $7, $8, $9, $10::jsonb)`,
        [planId, latest?.plan_group_id ?? planId, baseVersion + 1, latest?.plan_id ?? null,
          dates[0], dates[dates.length - 1], PLAN_METHOD, note || null, actorOf(req),
          JSON.stringify({ boardCardOrderVersion: 1, boardCardOrder: order, moveHistory: history,
            viewSnapshot: { version: 1, capturedAt: new Date().toISOString(), data: view } })]);
        if (storedMoves.length) {
          const itemCols = buildGateItemColumns(storedMoves, source);
          await client.query(INSERT_GATE_ITEMS_SQL, [
            planId,
            itemCols.itemIds, itemCols.workKeys, itemCols.gates, itemCols.prdNames, itemCols.items,
            itemCols.lotNos, itemCols.dueDates, itemCols.sourceStatuses, itemCols.sourceQtys,
            itemCols.originalDates, itemCols.plannedDates,
          ]);
        }
        const lotCards = buildPlanLotCardColumns(view.cards);
        if (lotCards.lotNos.length) {
          await client.query("SAVEPOINT sp_work_plan_lot_card");
          try {
            await client.query(INSERT_PLAN_LOT_CARDS_SQL, [
              planId, baseVersion + 1,
              lotCards.lotNos, lotCards.gates, lotCards.prdNames, lotCards.nextGates,
              lotCards.processGroups, lotCards.plannedDates, lotCards.qtyPcs, lotCards.qtySheets, lotCards.pcsPerSheet,
            ]);
            await client.query("RELEASE SAVEPOINT sp_work_plan_lot_card");
          } catch (cardError) {
            if (cardError?.code === "42P01") {
              await client.query("ROLLBACK TO SAVEPOINT sp_work_plan_lot_card");
              await client.query("RELEASE SAVEPOINT sp_work_plan_lot_card");
            } else {
              throw cardError;
            }
          }
        }
        return { plan: planInfo((await client.query(LATEST_PLAN_SQL, [PLAN_METHOD])).rows[0]), orderedGroupCount: order.length };
      });
      if (outcome.conflict === "PLAN_VERSION_CONFLICT") {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict,
          message: "Someone saved a newer plan. Reload the page before saving again." });
      }
      if (outcome.conflict) {
        return res.status(409).json({ status: "ERROR", code: outcome.conflict,
          message: `${outcome.missing} moved card(s) are no longer in Summary Gate. Reload the page before saving again.` });
      }
      loadCache.invalidate();
      finishedCache.invalidate();
      livePlanCache.invalidate();
      return res.json({ status: "OK", data: { plan: outcome.plan, movedCount: moves.length,
        orderedGroupCount: outcome.orderedGroupCount }, message: "Plan saved." });
    } catch (error) {
      return fail(res, error, "Unable to save the plan. Nothing was changed.");
    }
  });

  return router;
};

module.exports = { createCapacityLevelingRouter, PLAN_METHOD };
