const express = require("express");
const router = express.Router();
const { pool_smart } = require("../../config");
const { createCalendarIndex, loadCalendar } = require("../WorkingDayCalendar/workingCalendar");
const { createGateCalendarCache } = require("../WorkingDayCalendar/gateCalendarCache");
const loadGateCalendar = createGateCalendarCache(loadCalendar);
const { createGateTableProfiler } = require("./gateTablePerformance");
const profileGateTable = createGateTableProfiler(pool_smart);
const { createGateTableCache } = require("./gateTableCache");
const { ROUTED_SUMMARY_GATE_SQL } = require("./routedGates");
const { buildGateViewPayload, isValidIsoDate } = require("./gateViewCalc");
const configuredCacheTtl = Number(process.env.PLANNING_GATE_CACHE_TTL_MS ?? 60000);
const configuredCacheMaxMb = Number(process.env.PLANNING_GATE_CACHE_MAX_MB ?? 64);
const gateTableCache = createGateTableCache({
  ttlMs: Number.isFinite(configuredCacheTtl) && configuredCacheTtl >= 0 ? configuredCacheTtl : 60000,
  maxBytes: (Number.isFinite(configuredCacheMaxMb) && configuredCacheMaxMb >= 0 ? configuredCacheMaxMb : 64) * 1024 * 1024,
});

// Helper prevent browser caching
const setNoCache = (res) => {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  });
};

const asStr = (val) => {
  if (Array.isArray(val)) return String(val[0] ?? "").trim();
  return typeof val === "string" ? val.trim() : "";
};

const escapeLike = (str) => str.replace(/[\\%_]/g, "\\$&");

// Read the same working-day source and shift rules as the gate scheduler. shifts is each shift's own
// tbl_date result (D/S, N/S), as Capacity Leveling opens shifts; is_working is true when either is.
router.get("/calendar", async (req, res) => {
  setNoCache(res);
  const start = asStr(req.query.startdate);
  const end = asStr(req.query.stopdate);
  let first;
  let last;
  try {
    first = Date.parse(`${start}T00:00:00Z`);
    last = Date.parse(`${end}T00:00:00Z`);
    if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first > 31 * 86400000) {
      throw new Error("Invalid calendar range");
    }
    createCalendarIndex([], start, end);
  } catch {
    return res.status(400).json({ status: "ERROR", data: [], message: "A valid calendar range of up to 32 days is required." });
  }
  try {
    const { calendar, maxAgeMs } = await loadGateCalendar(start, end, { force: asStr(req.query.refresh) === "true" });
    const days = [];
    for (let date = first; date <= last; date += 86400000) {
      const dateStr = new Date(date).toISOString().slice(0, 10);
      days.push({ date: dateStr, is_working: calendar.isWorking(dateStr), shifts: calendar.shiftsOpen(dateStr) });
    }
    return res.json({ status: "OK", data: days, cache_ttl_ms: maxAgeMs });
  } catch {
    return res.status(503).json({ status: "ERROR", data: [], message: "Unable to load the working-day calendar. Please try again." });
  }
});

// 1. GET /table: Planning Summary Gate Table Data
// Rows at gates outside the product routing are left out (see routedGates.js), as in Capacity Leveling.
router.get("/table", async (req, res) => {
  setNoCache(res);
  const profile = profileGateTable(res);

  const prd_category = asStr(req.query.prd_category);
  const mustOutColumn = asStr(req.query.skip_holidays) === "false"
    ? "COALESCE(must_out_no_skip, must_out)"
    : "must_out";
  const gate_name = asStr(req.query.gate_name);
  const search = asStr(req.query.search);
  const startdate = asStr(req.query.startdate);
  const stopdate = asStr(req.query.stopdate);

  try {
    const conditions = [];
    const params = [];

    if (prd_category) {
      params.push(prd_category);
      conditions.push(`prd_category = $${params.length}`);
    }
    if (gate_name) {
      params.push(gate_name);
      conditions.push(`gate_name = $${params.length}`);
    }
    if (startdate) {
      params.push(startdate);
      conditions.push(`(${mustOutColumn} IS NULL OR ${mustOutColumn} >= $${params.length}::date)`);
    }
    if (stopdate) {
      params.push(stopdate);
      conditions.push(`${mustOutColumn} <= $${params.length}::date`);
    }
    if (search) {
      params.push(`%${escapeLike(search)}%`);
      conditions.push(`(prd_name ILIKE $${params.length} OR lot_no ILIKE $${params.length} OR item ILIKE $${params.length})`);
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `
      SELECT
        pri,
        prd_name,
        item,
        to_char(due_date, 'YYYY-MM-DD') AS due_date,
        status,
        lot_no,
        qty::float8,
        sheet_per_lot::float8,
        pcs_per_lot::float8,
        pcs_per_sheet::float8,
        allocated_qty::float8,
        net_required_pcs::float8,
        cal_net_required::float8,
        net_wip_qty::float8,
        rem_wip_qty::float8,
        prd_category,
        routing_case,
        first_gate,
        current_gate,
        proc_disp,
        process_group,
        seq,
        step_in_gate,
        total_proc_in_gate,
        rem_proc_in_gate,
        to_char(scan_in, 'YYYY-MM-DD HH24:MI:SS') AS scan_in,
        lot_status,
        lot_problem,
        pending_reason,
        gate_name,
        gate_order,
        next_gate,
        lead_days,
        gate_state,
        to_char(start_by, 'YYYY-MM-DD') AS start_by,
        to_char(arrive_by, 'YYYY-MM-DD') AS arrive_by,
        to_char(must_out, 'YYYY-MM-DD') AS must_out,
        to_char(start_by_no_skip, 'YYYY-MM-DD') AS start_by_no_skip,
        to_char(arrive_by_no_skip, 'YYYY-MM-DD') AS arrive_by_no_skip,
        to_char(must_out_no_skip, 'YYYY-MM-DD') AS must_out_no_skip,
        skipped_holidays,
        is_coming_3d,
        must_out_today,
        is_hold,
        is_late,
        on_time,
        today_action,
        to_char(updated_at, 'YYYY-MM-DD HH24:MI:SS') AS updated_at
      FROM (${ROUTED_SUMMARY_GATE_SQL}) planning_summary_gate
      ${whereClause}
      ORDER BY gate_order ASC, pri ASC
    `;

    const cached = await gateTableCache.read(JSON.stringify([sql, params]), async () => {
      const result = await profile.query(sql, params);
      return result.rows;
    }, { force: asStr(req.query.refresh) === "true" });
    res.set("X-Gate-Cache", cached.status);
    res.set("X-Gate-Cache-Reason", cached.reason);
    res.set("X-Gate-Cache-Age-Ms", String(cached.ageMs));
    profile.cache(cached, params.length > 0);
    return profile.json({
      status: "OK",
      data: cached.value,
      // Uncached responses use the browser's normal refresh interval.
      cache_ttl_ms: ["BYPASS", "OVERSIZE"].includes(cached.status)
        ? null : Math.max(0, cached.stats.ttlMs - cached.ageMs),
      message: "Data retrieved successfully",
    });
  } catch {
    res.status(503);
    return profile.json({
      status: "ERROR",
      data: [],
      message: "Unable to load planning gate data. Please try again.",
    });
  }
});

// 1b. GET /view: Snapshot-backed summary + filtered/paginated table (reduces 39.5 MB payload to ~100 KB)
const VIEW_SNAPSHOT_SQL = `
  SELECT
    pri,
    prd_name,
    item,
    to_char(due_date, 'YYYY-MM-DD') AS due_date,
    status,
    lot_no,
    qty::float8,
    pcs_per_sheet::float8,
    cal_net_required::float8,
    net_wip_qty::float8,
    process_group,
    routing_case,
    first_gate,
    current_gate,
    proc_disp,
    to_char(scan_in, 'YYYY-MM-DD HH24:MI:SS') AS scan_in,
    lot_status,
    gate_name,
    gate_order,
    next_gate,
    lead_days,
    gate_state,
    to_char(start_by, 'YYYY-MM-DD') AS start_by,
    to_char(arrive_by, 'YYYY-MM-DD') AS arrive_by,
    to_char(must_out, 'YYYY-MM-DD') AS must_out,
    to_char(start_by_no_skip, 'YYYY-MM-DD') AS start_by_no_skip,
    to_char(arrive_by_no_skip, 'YYYY-MM-DD') AS arrive_by_no_skip,
    to_char(must_out_no_skip, 'YYYY-MM-DD') AS must_out_no_skip,
    is_hold,
    is_late,
    on_time
  FROM (${ROUTED_SUMMARY_GATE_SQL}) planning_summary_gate
  ORDER BY gate_order ASC, pri ASC
`;

router.get("/view", async (req, res) => {
  setNoCache(res);
  const profile = profileGateTable(res);
  const todayParam = asStr(req.query.today);
  if (todayParam && !isValidIsoDate(todayParam)) {
    res.status(400);
    return profile.json({
      status: "ERROR",
      data: null,
      message: "Invalid today date. Expected YYYY-MM-DD.",
    });
  }

  try {
    const force = asStr(req.query.refresh) === "true";
    const cached = await gateTableCache.read("view:snapshot", async () => {
      const result = await profile.query(VIEW_SNAPSHOT_SQL, []);
      return result.rows;
    }, { force });

    const options = {
      today: todayParam || undefined,
      category: asStr(req.query.category) || "EFPC_GEN",
      planWindow: asStr(req.query.planWindow) || "2w",
      skipHolidays: asStr(req.query.skip_holidays) !== "false",
      selectedProduct: asStr(req.query.selectedProduct),
      search: asStr(req.query.search),
      selectedGate: asStr(req.query.selectedGate),
      selectedDate: asStr(req.query.selectedDate) || null,
      actionTab: asStr(req.query.actionTab) || "all",
      statusFilter: asStr(req.query.statusFilter) || "all",
      lotStatusFilter: asStr(req.query.lotStatusFilter) || "ALL",
      currentProcessFilter: asStr(req.query.currentProcess),
      sortKey: asStr(req.query.sortKey) || "default",
      sortDirection: asStr(req.query.sortDir) || "desc",
      page: asStr(req.query.page) || "1",
      pageSize: asStr(req.query.pageSize) || "50",
    };

    const payload = buildGateViewPayload(cached.value, options);
    const hasFilter = Boolean(
      options.selectedProduct || options.search || options.selectedDate ||
      options.currentProcessFilter || options.statusFilter !== "all" || options.lotStatusFilter !== "ALL"
    );
    res.set("X-Gate-Cache", cached.status);
    res.set("X-Gate-Cache-Reason", cached.reason);
    res.set("X-Gate-Cache-Age-Ms", String(cached.ageMs));
    profile.cache(cached, hasFilter);
    return profile.json({
      status: "OK",
      data: payload,
      cache_ttl_ms: ["BYPASS", "OVERSIZE"].includes(cached.status)
        ? null : Math.max(0, cached.stats.ttlMs - cached.ageMs),
      message: "View retrieved successfully",
    });
  } catch {
    res.status(503);
    return profile.json({
      status: "ERROR",
      data: null,
      message: "Unable to load planning gate data. Please try again.",
    });
  }
});

// 2. GET /summary: Summary KPIs per Gate
router.get("/summary", async (req, res) => {
  setNoCache(res);
  const prd_category = asStr(req.query.prd_category);
  const mustOutColumn = asStr(req.query.skip_holidays) === "false"
    ? "COALESCE(must_out_no_skip, must_out)"
    : "must_out";

  try {
    const params = [];
    const sumConds = [`(${mustOutColumn} IS NULL OR ${mustOutColumn} >= CURRENT_DATE)`];
    if (prd_category) {
      params.push(prd_category);
      sumConds.push(`prd_category = $${params.length}`);
    }
    const where = `WHERE ${sumConds.join(" AND ")}`;

    const sql = `
      SELECT
        gate_name,
        MIN(gate_order) AS gate_order,
        COUNT(*) FILTER (WHERE gate_state = 'in_gate')::int AS in_gate_count,
        COALESCE(SUM(qty) FILTER (WHERE gate_state = 'in_gate'), 0)::float8 AS in_gate_qty,
        COUNT(*) FILTER (WHERE is_coming_3d = TRUE)::int AS coming_3d_count,
        COUNT(*) FILTER (WHERE gate_state = 'need_wip')::int AS need_wip_count,
        COUNT(*) FILTER (WHERE ${mustOutColumn} = CURRENT_DATE)::int AS must_out_today_count,
        COUNT(*) FILTER (WHERE is_hold = TRUE)::int AS hold_count,
        COUNT(*) FILTER (WHERE is_late = TRUE)::int AS late_count
      FROM (${ROUTED_SUMMARY_GATE_SQL}) planning_summary_gate
      ${where}
      GROUP BY gate_name
      ORDER BY MIN(gate_order) ASC
    `;

    const result = await pool_smart.query(sql, params);
    return res.json({
      status: "OK",
      data: result.rows,
    });
  } catch {
    return res.status(503).json({
      status: "ERROR",
      data: [],
      message: "Unable to load planning gate summary. Please try again.",
    });
  }
});

module.exports = router;
