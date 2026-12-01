const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  LEVELING_GATES, DEFAULT_SHIFT, ValidationError, shiftMinutesPerMachine, effectiveShift, dayCapacity,
  loadStatus, buildCapacityConfig, parseSettingsPayload, buildCards, occupancyCalendarRange, parsePlanPayload, isDate, arrivalWorkKey, buildArrivalCards, arrivalEndDate,
  attachRouteLeads, routeLoadBasis,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");
const { createCapacityLevelingRouter, PLAN_METHOD } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter");
const { buildSavedMoveHistory, HISTORY_LIMIT } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingHistory");

const shift = (overrides = {}) => ({ ...DEFAULT_SHIFT, mcLines: 1, specialDays: {}, ...overrides });
const gate = (day = {}, night = {}) => ({ gate: "FVAC", group: "FPC", shifts: { day: shift(day), night: shift(night) } });

test("a 720-minute shift gives 475 minutes with OT closed and 655 with OT open", () => {
  assert.equal(shiftMinutesPerMachine(shift()), 475);
  assert.equal(shiftMinutesPerMachine(shift({ otEnabled: true })), 655);
  assert.equal(shiftMinutesPerMachine(shift({ lunch: false })), 520);
});

test("daily capacity sums both shifts and multiplies by MC and efficiency", () => {
  assert.equal(dayCapacity(gate({ mcLines: 2 }, { mcLines: 2 }), "2026-11-16", true).capacityMin, 1900);
  assert.equal(dayCapacity(gate({ mcLines: 2, otEnabled: true }, { mcLines: 1 }), "2026-11-16", true).capacityMin, 1785);
  assert.equal(dayCapacity(gate({ efficiency: 0.85 }, { enabled: false }), "2026-11-16", true).capacityMin, 403.75);
});

test("missing MC defaults to 1 machine and marks isDefaultMc instead of null capacity", () => {
  const result = dayCapacity(gate({ mcLines: null }), "2026-11-16", true);
  assert.equal(result.capacityMin, 950);
  assert.equal(result.isDefaultMc, true);
  assert.equal(result.shifts.day.isDefaultMc, true);
  assert.equal(result.off, false);
});

test("holidays and closed shifts are OFF; special days override one shift only", () => {
  assert.deepEqual(effectiveShift(shift(), { isWorkingDay: false }), { open: false, otOn: false, capacityMin: 0, isDefaultMc: false });
  assert.equal(dayCapacity(gate(), "2026-11-15", false).off, true);
  const special = gate({ specialDays: { "2026-11-15": "ot", "2026-11-16": "off", "2026-11-17": "work" } }, { otEnabled: true });
  // OT day opens the day shift on a holiday; the night shift keeps following the calendar.
  assert.deepEqual([dayCapacity(special, "2026-11-15", false).capacityMin, dayCapacity(special, "2026-11-15", false).hasOt], [655, true]);
  // Day off closes the day shift only.
  assert.equal(dayCapacity(special, "2026-11-16", true).capacityMin, 655);
  // Normal day runs without OT even though it would otherwise follow the shift default.
  assert.equal(dayCapacity(gate({ otEnabled: true, specialDays: { "2026-11-17": "work" } }, { enabled: false }), "2026-11-17", true).capacityMin, 475);
});

test("load colors switch at 80 and 90 percent", () => {
  assert.deepEqual([80, 80.1, 90, 90.1].map(loadStatus), ["green", "yellow", "yellow", "red"]);
});

const row = (overrides = {}) => ({
  setting_id: "s1", gate_name: "FADL", shift_code: "day", setting_kind: "normal", valid_from: "1900-01-01",
  is_working_day: true, resource_count: null, manpower: 4, regular_minutes_per_shift: 540, ot_enabled: false,
  ot_minutes_per_shift: 180, break1_enabled: true, break1_minutes: 10, break2_enabled: true, break2_minutes: 10,
  lunch_enabled: true, lunch_minutes: 45, efficiency: 1, ...overrides,
});

test("settings cover only leveled gates and special days carry just the day type", () => {
  const config = buildCapacityConfig([
    row({ resource_count: 3 }),
    row({ setting_id: "x1", setting_kind: "exception", valid_from: "2026-11-21", ot_enabled: true, resource_count: 9 }),
    row({ setting_id: "x2", setting_kind: "exception", valid_from: "2026-11-22", is_working_day: false }),
  ]);
  assert.deepEqual(config.map((item) => item.gate), LEVELING_GATES);
  assert.ok(!config.some((item) => ["FFPC", "MFPC", "W/H", "MW/H"].includes(item.gate)));
  const fadl = config.find((item) => item.gate === "FADL");
  assert.deepEqual(fadl.shifts.day.specialDays, { "2026-11-21": "ot", "2026-11-22": "off" });
  // The exception row's stale MC is ignored; the current normal setting applies.
  assert.equal(dayCapacity(fadl, "2026-11-21", false).shifts.day.capacityMin, 3 * 655);
  // Gates without a saved row fall back to the default with OT closed and no MC.
  assert.deepEqual([fadl.shifts.night.otEnabled, fadl.shifts.night.mcLines, fadl.shifts.night.settingId], [false, null, null]);
});

test("settings payload accepts empty MC and rejects impossible shifts", () => {
  const input = { enabled: true, mcLines: "", manpower: null, minPerShift: 540, otEnabled: false, otMinutes: 180,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45 };
  const [parsed] = parseSettingsPayload({ gates: [{ gate: "FIN", shifts: { day: input, night: { ...input, mcLines: 2 } } }] });
  assert.deepEqual([parsed.shifts.day.mcLines, parsed.shifts.night.mcLines, parsed.shifts.day.efficiency], [null, 2, 1]);
  const bad = (patch, gateName = "FIN") => () => parseSettingsPayload({ gates: [{ gate: gateName, shifts: { day: { ...input, ...patch }, night: input } }] });
  assert.throws(bad({ lunchMin: 600 }), ValidationError);
  assert.throws(bad({ minPerShift: 1300 }), ValidationError);
  assert.throws(bad({ mcLines: -1 }), ValidationError);
  assert.throws(bad({}, "FFPC"), ValidationError);
});

const work = (overrides = {}) => ({
  prd_name: "PRD-A", item: "94-1", lot_no: "L001", due_date: "2026-11-25", status: "production plan", qty: 1000,
  sheets: 84, gate_name: "FADL", gate_state: "in_gate", process_group: "EFPC_GEN", prd_category: "FPC",
  current_gate: "FADL", proc_disp: "A", is_hold: false, arrive_by: "2026-11-16", must_out: "2026-11-17",
  prev_gate: "FVAC", prev_must_out: "2026-11-16", next_gate: "FIN", next_must_out: "2026-11-19",
  lead_days: 2, ...overrides,
});

test("cards sit on must_out, a saved move changes that gate only, overdue work loads today", () => {
  const moves = [{ work_key: "LOT|L001|2026-11-25", gate_name: "FADL", original_date: "2026-11-17", planned_date: "2026-11-18" }];
  const { cards, orphanMoves } = buildCards([
    work(),
    work({ gate_name: "FIN", must_out: "2026-11-19" }),
    work({ lot_no: "L002", must_out: "2026-11-10" }),
  ], moves, "2026-11-12");
  assert.deepEqual(cards.map((card) => [card.gate, card.plannedDate, card.moved, card.overdue]), [
    ["FADL", "2026-11-18", true, false], ["FIN", "2026-11-19", false, false], ["FADL", "2026-11-12", false, true],
  ]);
  assert.equal(cards[0].loadMin, 950);
  assert.deepEqual(cards[0].standardShiftMin, { day: 475, night: 475 });
  assert.equal(orphanMoves.length, 0);
});

test("routing lead into the gate ÷ its processes drives load; first gate and gates outside routing add none", () => {
  const routeRows = [
    // CAD-170S-1A style route: FFPC -5d-> FADL(6 procs) -2d-> FIN(8 procs); routing names FIN as AT-FIN.
    { prd_name: "PRD-A", gate_name: "FFPC", gate_lead_days: 0, total_proc_in_gate: 1 },
    { prd_name: "PRD-A", gate_name: "FADL", gate_lead_days: 5, total_proc_in_gate: 6 },
    { prd_name: "PRD-A", gate_name: "AT-FIN", gate_lead_days: 2, total_proc_in_gate: 8 },
    { prd_name: "PRD-S", gate_name: "MMOT1", gate_lead_days: 0, total_proc_in_gate: 2 },
  ];
  const rows = attachRouteLeads([
    work(),
    work({ lot_no: "L002", gate_name: "FIN" }),
    // PRD-A is routed but never visits FVAC: Summary Gate's category route row has no card, lot or Need WIP.
    work({ lot_no: "L003", gate_name: "FVAC" }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip", gate_name: "FVAC" }),
    work({ lot_no: "L004", prd_name: "PRD-S", gate_name: "MMOT" }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip" }),
    // A product without any routing keeps its rows; nothing proves the gate is skipped.
    work({ lot_no: "L005", prd_name: "PRD-X", gate_name: "FVAC" }),
  ], routeRows);
  assert.deepEqual(rows.map((row) => [row.prd_name, row.gate_name, row.route_lead_days, row.route_total_proc]), [
    ["PRD-A", "FADL", 5, 6], ["PRD-A", "FIN", 2, 8], ["PRD-S", "MMOT", 0, 2], ["PRD-A", "FADL", 5, 6], ["PRD-X", "FVAC", null, null],
  ]);
  const { cards } = buildArrivalCards(rows, [], "2026-11-12");
  // Summary Gate lead_days is still 2 (the arrow out of FADL) and only sets the occupancy window.
  assert.deepEqual(cards.map((card) => [card.gate, card.leadDays, card.loadMin, card.loadReason]), [
    ["FADL", 2, 791.67, "routing"],
    ["FIN", 2, 237.5, "routing"],
    ["MMOT", 2, 0, "first_gate"],
    ["FADL", 2, 0, null],
    ["FVAC", 2, 0, "not_in_routing"],
  ]);
  assert.deepEqual([cards[0].routeLeadDays, cards[0].routeTotalProc], [5, 6]);
  // Rows saved before routing leads were attached keep the earlier rule.
  assert.equal(routeLoadBasis([work()]), null);
  assert.equal(buildArrivalCards([work({ total_proc_in_gate: 4 })], [], "2026-11-12").cards[0].loadMin, 475);
});

test("work without a lot keeps a stable key; missing or invalid lead time is explicit", () => {
  const { cards } = buildCards([
    work({ lot_no: null, status: "need wip" }),
    work({ lot_no: "L003", lead_days: null }),
    work({ lot_no: "L004", lead_days: 0 }),
    work({ lot_no: "L005", lead_days: 367 }),
  ], [], "2026-11-12");
  assert.equal(cards[0].workKey, "NEED|PRD-A|2026-11-25");
  assert.deepEqual(cards.map((card) => [card.leadDays, card.loadMin]), [[2, 950], [null, null], [null, null], [null, null]]);
});

test("moves whose work left the gate are returned as orphans; changed sources are flagged", () => {
  const moves = [
    { work_key: "LOT|L001|2026-11-25", gate_name: "FADL", original_date: "2026-11-16", planned_date: "2026-11-18" },
    { work_key: "LOT|GONE|2026-11-25", gate_name: "FADL", prd_name: "PRD-A", lot_no: "GONE", due_date: "2026-11-25",
      original_date: "2026-11-17", planned_date: "2026-11-18" },
  ];
  const { cards, orphanMoves, undated } = buildCards([work(), work({ lot_no: "L009", must_out: null })], moves, "2026-11-12");
  assert.equal(cards[0].sourceChanged, true);
  assert.deepEqual(orphanMoves.map((move) => move.lotNo), ["GONE"]);
  assert.equal(undated, 1);
});

test("plan payload rejects past dates, unknown gates and repeated cards", () => {
  const move = { workKey: "LOT|L001|2026-11-25", gate: "FADL", plannedDate: "2026-11-18" };
  assert.equal(parsePlanPayload({ baseVersion: 2, moves: [move] }, "2026-11-12").moves.length, 1);
  assert.throws(() => parsePlanPayload({ moves: [{ ...move, plannedDate: "2026-11-11" }] }, "2026-11-12"), ValidationError);
  assert.throws(() => parsePlanPayload({ moves: [{ ...move, gate: "FFPC" }] }, "2026-11-12"), ValidationError);
  assert.throws(() => parsePlanPayload({ moves: [move, move] }, "2026-11-12"), ValidationError);
});

test("board order payload rejects invalid groups, duplicate cards and oversized input", () => {
  const group = { gate: "FADL", date: "2026-11-16", cardIds: ["card-1"] };
  for (const boardCardOrder of [null, {}, [null], [group, group],
    [{ ...group, gate: "UNKNOWN" }], [{ ...group, date: "2026-11-11" }],
    [{ ...group, date: "2026-02-30" }], [{ ...group, cardIds: [] }],
    [{ ...group, cardIds: ["card-1", "card-1"] }], [{ ...group, cardIds: [null] }],
    [{ ...group, cardIds: ["x".repeat(2049)] }], Array(5001).fill(group),
  ]) {
    assert.throws(() => parsePlanPayload({ moves: [], boardCardOrder }, "2026-11-12"), ValidationError);
  }
  assert.deepEqual(parsePlanPayload({ moves: [], boardCardOrder: [group] }, "2026-11-12").boardCardOrder, [group]);
});

// A scripted pool: each query is answered by the first matching rule and recorded.
// Mirrors PLAN_SNAPSHOT_SQL: the version check and only the locked arrival rows.
const snapshotRow = (snapshot) => ({ is_v1: snapshot?.version === 1, arrival_rows: snapshot?.data?.arrivalRows ?? null });

function fakePool(rules) {
  const log = [];
  const query = async (sql, params) => {
    log.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
    const rule = rules.find(([pattern]) => pattern.test(sql));
    if (!rule) return { rows: [] };
    if (rule[1] instanceof Error) throw rule[1];
    return { rows: typeof rule[1] === "function" ? rule[1](params, sql) : rule[1] };
  };
  return { log, query, connect: async () => ({ query, release() {} }) };
}

async function withApi(pool, callback, { admin = true, loadCalendar, cacheOptions, inGateCacheOptions, logLoadPerformance = () => {} } = {}) {
  const app = express();
  app.use(express.json());
  app.use(createCapacityLevelingRouter({
    pool,
    cacheOptions, inGateCacheOptions, logLoadPerformance,
    verifyPlanner: (req, res, next) => (admin ? (req.user = { username: "planner" }, next()) : res.status(401).json({ status: "ERROR" })),
    loadCalendar: loadCalendar ?? (async () => ({ calendar: { isWorking: (date) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0 } })),
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await callback((url, options = {}) => fetch(base + url, {
      ...options, headers: { "Content-Type": "application/json" }, body: options.body && JSON.stringify({ ...(url === "/plan" ? { calculationMethod: PLAN_METHOD } : {}), ...options.body }),
    }));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const orderId = (row, date = row.arrive_by) => JSON.stringify([
  row.gate_name, date, "lot", row.lot_no.trim(),
]);

test("saved history distinguishes date moves from same-day reorder and keeps server identity and version", () => {
  const rows = [work({ lot_no: "L001" }), work({ lot_no: "L002" }), work({ lot_no: "L003" })];
  const cards = buildArrivalCards(rows, [], "2026-11-12").cards;
  const order = [{ gate: "FADL", date: rows[0].arrive_by, cardIds: [orderId(rows[2]), orderId(rows[0]), orderId(rows[1])] }];
  const meta = { planId: "plan-1", planVersion: 1, changedBy: "planner", changedAt: "2026-11-12T03:00:00Z", note: "" };
  const history = buildSavedMoveHistory(cards, cards, [], order, {}, meta);
  assert.deepEqual([history[cards[2].id][0].kind, history[cards[2].id][0].fromPosition, history[cards[2].id][0].toPosition], ["reorder", 3, 1]);
  assert.equal(history[cards[2].id][0].changedBy, "planner");
  assert.equal(history[cards[2].id][0].planVersion, 1);
  const unchanged = buildSavedMoveHistory(cards, cards, order, order, history, { ...meta, planVersion: 2 });
  assert.equal(unchanged[cards[2].id].length, 1);
  const moved = cards.map((card, index) => index === 2 ? { ...card, plannedDate: "2026-11-18" } : card);
  const movedHistory = buildSavedMoveHistory(cards, moved, order, [], history, { ...meta, planId: "plan-2", planVersion: 2 });
  assert.deepEqual(movedHistory[cards[2].id].map(entry => entry.kind), ["date", "reorder"]);
  const returned = buildSavedMoveHistory(moved, cards, [], order, movedHistory, { ...meta, planId: "plan-3", planVersion: 3 });
  assert.deepEqual([returned[cards[2].id][0].fromDate, returned[cards[2].id][0].toDate], ["2026-11-18", "2026-11-16"]);
});

test("history respects source priority and merged physical cards, bounds saved entries and removes departed sources", () => {
  const rows = [work({ lot_no: "L001", pri: 1 }), work({ lot_no: "L002", pri: 2, proc_disp: "FADL" })];
  const cards = buildArrivalCards(rows, [], "2026-11-12").cards;
  const original = [{ gate: "FADL", date: "2026-11-16", cardIds: [orderId(rows[1]), orderId(rows[0])] }];
  const meta = { planId: "plan-1", planVersion: 1, changedBy: "planner", changedAt: "2026-11-12T03:00:00Z" };
  assert.equal(Object.keys(buildSavedMoveHistory(cards, cards, [], original, {}, meta)).length, 0);
  const saved = Array.from({ length: HISTORY_LIMIT + 1 }, (_, i) => ({ id: `entry-${i}` }));
  const history = buildSavedMoveHistory(cards, cards, [], [], { [cards[0].id]: saved, removed: saved }, meta);
  assert.equal(history[cards[0].id].length, HISTORY_LIMIT);
  assert.equal(history.removed, undefined);
  const duplicate = { ...cards[0], id: "allocation-2", workKey: "allocation-2" };
  const merged = [cards[0], duplicate, cards[1]];
  const reordered = [{ ...original[0], cardIds: [orderId(rows[0]), orderId(rows[1])] }];
  const mergedHistory = buildSavedMoveHistory(merged, merged, [], reordered, {}, meta);
  assert.equal(mergedHistory[cards[0].id][0].id, mergedHistory[duplicate.id][0].id);
  assert.deepEqual([mergedHistory[cards[0].id][0].fromPosition, mergedHistory[cards[0].id][0].toPosition], [2, 1]);
});

test("same-day order saves as an immutable version and reloads in another session without date moves", async () => {
  const rows = [work(), work({ lot_no: "L002" })];
  const group = { gate: "FADL", date: "2026-11-16", cardIds: rows.map(row => orderId(row)).reverse() };
  let header;
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/planning_summary_gate/, rows],
    [/INSERT INTO planning\.work_plan \(/, params => {
      header = { plan_id: params[0], plan_group_id: params[1], version_no: params[2],
        created_by: params[8], saved_at: "2026-11-12 12:00", board_card_order: JSON.parse(params[9]).boardCardOrder,
        move_history: JSON.parse(params[9]).moveHistory };
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [], boardCardOrder: [group] } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.orderedGroupCount, 1);
  });
  await withApi(pool, async api => {
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.boardCardOrder, [group]);
    assert.deepEqual([data.cards[1].moveHistory[0].kind, data.cards[1].moveHistory[0].fromPosition,
      data.cards[1].moveHistory[0].toPosition], ["reorder", 2, 1]);
    assert.equal(data.cards[1].moveHistory[0].changedBy, "planner");
    assert.ok(data.cards.every(card => card.plannedDate === card.baseDate && !card.moved));
    // A stale planner cannot overwrite another user's saved order.
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [], boardCardOrder: [] } })).status, 409);
    // Clients predating card order preserve the latest sequence.
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 1, moves: [] } })).status, 200);
    assert.deepEqual(header.board_card_order, [group]);
    assert.equal(header.version_no, 2);
    assert.equal(header.move_history[data.cards[1].id].length, 1);
  });
  assert.ok(!pool.log.some(entry => /INSERT INTO planning\.work_plan_gate_item|^(UPDATE|DELETE)/.test(entry.sql)));
  await withApi(pool, async api => {
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 2, moves: [], boardCardOrder: [] } })).status, 401);
  }, { admin: false });
});

test("forged or stale board identities and mismatched gate/day groups roll back before inserts", async () => {
  const row = work();
  for (const group of [
    { gate: "FADL", date: row.arrive_by, cardIds: ["forged"] },
    { gate: "FIN", date: row.arrive_by, cardIds: [orderId(row)] },
    { gate: "FADL", date: "2026-11-17", cardIds: [orderId(row)] },
  ]) {
    const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [row]]]);
    await withApi(pool, async api => {
      assert.equal((await api("/plan", { method: "POST", body: { moves: [], boardCardOrder: [group] } })).status, 400);
    });
    assert.ok(!pool.log.some(entry => entry.sql.startsWith("INSERT")));
    assert.equal(pool.log.at(-1).sql, "ROLLBACK");
  }
});

test("source changes prune stale saved order and moving a card saves its order at the destination", async () => {
  const row = work({ next_arrive_by: "2026-11-25" });
  const group = { gate: "FADL", date: row.arrive_by, cardIds: [orderId(row), "removed"] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, [{ plan_id: "p1", plan_group_id: "p1", version_no: 1, board_card_order: [group] }]],
    [/planning_summary_gate/, [row]],
  ]);
  await withApi(pool, async api => {
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.boardCardOrder[0].cardIds, [orderId(row)]);
    const target = "2026-11-18";
    const response = await api("/plan", { method: "POST", body: { baseVersion: 1,
      moves: [{ workKey: arrivalWorkKey(row), gate: row.gate_name, plannedDate: target }],
      boardCardOrder: [{ gate: row.gate_name, date: target, cardIds: [orderId(row, target)] }],
    } });
    assert.equal(response.status, 200);
  });
  const header = pool.log.find(entry => entry.sql.startsWith("INSERT INTO planning.work_plan ("));
  assert.deepEqual(JSON.parse(header.params[9]).boardCardOrder[0].cardIds, [orderId(row, "2026-11-18")]);
});

test("load endpoint returns capacity per gate and day with cards from the latest plan", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, [row({ gate_name: "FADL", resource_count: 2 }), row({ setting_id: "s2", gate_name: "FADL", shift_code: "night", resource_count: 2 })]],
    [/FROM planning\.work_plan\b/, [{ plan_id: "p3", plan_group_id: "p1", version_no: 3, note: null, created_by: "planner", saved_at: "2026-11-11 15:00" }]],
    [/FROM planning\.work_plan_gate_item/, [{ work_key: arrivalWorkKey(work()), gate_name: "FADL", original_date: "2026-11-17", planned_date: "2026-11-18" }]],
    [/planning_summary_gate/, [work({ rem_proc_in_gate: 8 })]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-14&stopdate=2026-11-16");
    const { data } = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.days, [
      { date: "2026-11-14", isWorking: true }, { date: "2026-11-15", isWorking: false }, { date: "2026-11-16", isWorking: true },
    ]);
    assert.equal(data.capacity.FADL["2026-11-14"].capacityMin, 1900);
    assert.equal(data.capacity.FADL["2026-11-15"].off, true);
    assert.equal(data.capacity.FVAC["2026-11-14"].capacityMin, 950);
    assert.equal(data.capacity.FVAC["2026-11-14"].isDefaultMc, true);
    assert.equal(data.cards[0].plannedDate, "2026-11-18");
    assert.equal(data.loadBasis, "summary_gate_arrivals_v1");
    assert.equal(data.arrivalRows[0].arrive_by, work().arrive_by);
    assert.equal(data.arrivalRows[0].workKey, data.cards[0].workKey);
    assert.equal(data.arrivalRows[0].rem_proc_in_gate, 8);
    assert.equal(data.cards[0].allocations[0].rem_proc_in_gate, 8);
    assert.deepEqual(data.gates.find((gate) => gate.gate === "FADL").standardShiftMin, { day: 475, night: 475 });
    assert.equal(data.plan.version, 3);
    assert.equal((await api("/load?startdate=2026-11-14&stopdate=2027-11-16")).status, 400);
  });
  const works = pool.log.find((entry) => /planning_summary_gate/.test(entry.sql));
  assert.deepEqual(works.params, [LEVELING_GATES]);
  assert.match(works.sql, /gate_state <> 'passed'/);
  assert.match(works.sql, /w\.lead_days/);
  assert.match(works.sql, /w\.pcs_per_sheet::float8 AS pcs_per_sheet/);
  assert.match(works.sql, /w\.pri/);
  assert.match(works.sql, /w\.rem_proc_in_gate/);
  assert.match(works.sql, /w\.total_proc_in_gate/);
  assert.doesNotMatch(works.sql, /smart_pcap_std_time|SUM\(60|uph/i);
});

test("load reads routing for the shown products, drops never-visited gates and links real neighbours", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work(), work({ lot_no: "L002", prd_name: "PRD-B" }), work({ lot_no: "L003", gate_name: "FVAC" })]],
    [/prd_routing_master/, [{ prd_name: "PRD-A", gate_name: "FADL", gate_lead_days: 5, total_proc_in_gate: 6 }]],
  ]);
  await withApi(pool, async (api) => {
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.cards.map((card) => [card.prdName, card.gate, card.loadMin, card.loadReason]),
      [["PRD-A", "FADL", 791.67, "routing"], ["PRD-B", "FADL", 0, "not_in_routing"]]);
    assert.deepEqual(data.arrivalRows.map((row) => row.route_lead_days), [5, null]);
  });
  const route = pool.log.find((entry) => /prd_routing_master/.test(entry.sql) && !/planning_summary_gate/.test(entry.sql));
  assert.deepEqual(route.params, [["PRD-A", "PRD-B"]]);
  // Summary Gate neighbours skip gates outside the product routing, and the next gate follows them too.
  const works = pool.log.find((entry) => /planning_summary_gate/.test(entry.sql));
  assert.match(works.sql, /rt ON rt\.prd_name = g\.prd_name WHERE rt\.prd_name IS NULL OR g\.gate_name = ANY\(rt\.gates\)/);
  assert.match(works.sql, /WHEN 'AT-FIN' THEN 'FIN'/);
  assert.match(works.sql, /COALESCE\(w\.routed_next_gate, w\.next_gate\) AS next_gate/);
});

test("a saved plan opened live drops cards at gates the product never visits", async () => {
  const saved = buildArrivalCards([work(), work({ lot_no: "L003", gate_name: "FVAC" })], [], "2026-11-12");
  const snapshot = { version: 1, data: { cards: saved.cards, arrivalRows: [work(), work({ lot_no: "L003", gate_name: "FVAC" })] } };
  const pool = fakePool([
    [/FROM planning\.work_plan p/, [{ plan_id: "11111111-1111-4111-8111-111111111111", version_no: 1, view_snapshot: snapshot,
      board_card_order: [], current_plan_id: "11111111-1111-4111-8111-111111111111" }]],
    [/planning_summary_gate/, [work()]],
    [/prd_routing_master/, [{ prd_name: "PRD-A", gate_name: "FADL", gate_lead_days: 5, total_proc_in_gate: 6 }]],
  ]);
  await withApi(pool, async (api) => {
    const live = await (await api("/plans/11111111-1111-4111-8111-111111111111?live=true")).json();
    assert.deepEqual(live.data.snapshot.cards.map((card) => card.gate), ["FADL"]);
    assert.deepEqual(live.data.snapshot.arrivalRows.map((row) => row.gate_name), ["FADL"]);
    // Without live status the history view still shows the plan exactly as saved.
    const asSaved = await (await api("/plans/11111111-1111-4111-8111-111111111111")).json();
    assert.deepEqual(asSaved.data.snapshot.cards.map((card) => card.gate), ["FADL", "FVAC"]);
  });
});

test("arrival rows retain all allocations and valid arrivals without release dates", async () => {
  const rows = [work(), work({ pri: 2 }), work({ lot_no: "L002", must_out: null }), work({ lot_no: "L003", arrive_by: null })];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rows],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.arrivalRows.length, 4);
    assert.equal(data.cards.length, 2);
    assert.equal(data.undatedCount, 1);
    assert.equal(data.undatedArrivalCount, 1);
    assert.equal(data.duplicateWorkCount, 1);
    assert.equal(data.arrivalRows[2].must_out, null);
    assert.equal(data.arrivalRows[0].arrive_by, rows[0].arrive_by);
  });
});

test("normal reservation ignores OT, MC, efficiency and closed shifts", () => {
  const config = [{ ...gate({ mcLines: 8, efficiency: 0.8, otEnabled: true },
    { minPerShift: 485, enabled: false }), gate: "FADL" }];
  const { cards } = buildCards([work()], [], "2026-11-12", config);
  assert.equal(cards[0].loadMin, 895);
  assert.deepEqual(cards[0].standardShiftMin, { day: 475, night: 420 });
  const zero = [{ ...gate({ minPerShift: 65 }, { minPerShift: 65 }), gate: "FADL" }];
  assert.equal(buildCards([work()], [], "2026-11-12", zero).cards[0].loadMin, null);
});

test("duplicate source rows reserve only one work item per gate and are reported", () => {
  const { cards, duplicates } = buildCards([work(), work(), work({ gate_name: "FIN" })], [], "2026-11-12");
  assert.equal(cards.length, 2);
  assert.equal(duplicates, 1);
});

test("planning calendar covers future releases and rejects unsupported ranges safely", () => {
  const { cards } = buildCards([work({ must_out: "2027-01-15", lead_days: 10 })], [], "2026-11-12");
  const range = occupancyCalendarRange(cards, "2026-11-12", "2026-12-01");
  assert.ok(range.start < "2026-11-12");
  assert.equal(range.end, "2027-01-15");
  assert.throws(() => occupancyCalendarRange([{ ...cards[0], plannedDate: "2099-01-01" }], "2026-11-12", "2026-12-01"), ValidationError);
  assert.equal(isDate("2026-99-99"), false);
  assert.equal(isDate("2026-02-30"), false);
});

test("a legacy UPH plan stays separate and its moved dates are not silently imported", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, (params) => params[0] === "gate_segment_target_uph_v1" ? [{ plan_id: "old", version_no: 7 }] : []],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.plan, null);
    assert.equal(data.legacyPlanAvailable, true);
    assert.equal(data.calculationMethod, PLAN_METHOD);
    assert.equal(data.cards[0].plannedDate, "2026-11-16");
    assert.ok(data.calendarDays[0].date < data.days[0].date);
  });
  assert.ok(!pool.log.some((entry) => /FROM planning\.work_plan_gate_item/.test(entry.sql)));
});

test("moving an arrival with missing master lead time fails without writing a plan", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work({ lead_days: null })]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" }] } });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
  });
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
});

test("the API rejects a direct save onto a closed day before writing", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/plan", { method: "POST", body: {
      baseVersion: 0, moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-15" }],
    } });
    assert.equal(response.status, 400);
  });
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
});

test("the API rejects moving an actual lot with zero normal minutes", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
    [/FROM planning\.capacity_setting/, [row({ regular_minutes_per_shift: 65 }), row({ shift_code: "night", regular_minutes_per_shift: 65 })]],
  ]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" }] } })).status, 400);
  });
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
});

test("missing tables are reported as setup required, not as zero capacity", async () => {
  const pool = fakePool([[/capacity_setting/, Object.assign(new Error("relation missing"), { code: "42P01" })]]);
  await withApi(pool, async (api) => {
    const response = await api("/capacity");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "SCHEMA_NOT_READY");
  });
});

const shiftInput = { enabled: true, mcLines: 2, manpower: 4, minPerShift: 540, otEnabled: false, otMinutes: 180,
  break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1 };

test("capacity saves reject a stale revision under the write lock without changing any settings", async () => {
  let settings = [row()];
  const pool = fakePool([[/FROM planning\.capacity_setting/, () => settings]]);
  await withApi(pool, async api => {
    const initial = (await (await api("/capacity")).json()).data;
    assert.match(initial.revision, /^[a-f0-9]{64}$/);
    settings = [row({ resource_count: 5 })];
    const response = await api("/capacity", { method: "PUT", body: { baseRevision: initial.revision,
      gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] } });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CAPACITY_VERSION_CONFLICT");
    assert.ok(pool.log.some(entry => entry.sql === "ROLLBACK"));
    assert.ok(!pool.log.some(entry => /^(UPDATE|INSERT)/.test(entry.sql)));
    const current = (await (await api("/capacity")).json()).data;
    assert.equal((await api("/capacity", { method: "PUT", body: { baseRevision: current.revision,
      gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] } })).status, 200);
  });
});

test("saving capacity retires only the changed shift and keeps the old row", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    row({ gate_name: "FADL", resource_count: 2 }), row({ setting_id: "s2", gate_name: "FADL", shift_code: "night", resource_count: 2 }),
  ]]]);
  await withApi(pool, async (api) => {
    const response = await api("/capacity", { method: "PUT", body: { gates: [{ gate: "FADL", shifts: {
      day: shiftInput, night: { ...shiftInput, mcLines: 3, otEnabled: true } } }] } });
    assert.equal(response.status, 200);
  });
  const sql = pool.log.map((entry) => entry.sql);
  assert.equal(sql.filter((text) => text.startsWith("UPDATE planning.capacity_setting SET is_active = false")).length, 1);
  assert.deepEqual(pool.log.find((entry) => entry.sql.startsWith("UPDATE")).params, ["s2"]);
  const inserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].params.slice(1, 9), ["FADL", "normal", "1900-01-01", "9999-12-31", "night", true, 3, 4]);
  assert.ok(!sql.some((text) => text.startsWith("DELETE")));
  assert.deepEqual([sql[0], sql.at(-1)], ["BEGIN", "COMMIT"]);
});

test("special days are saved with the settings for that gate and shift only; writes need a login", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    row({ gate_name: "FADL", resource_count: 2 }), row({ setting_id: "s2", gate_name: "FADL", shift_code: "night", resource_count: 2 }),
    row({ setting_id: "x1", gate_name: "FADL", shift_code: "night", setting_kind: "exception", valid_from: "2026-11-21", ot_enabled: true }),
    row({ setting_id: "x2", gate_name: "FADL", shift_code: "night", setting_kind: "exception", valid_from: "2026-11-22", is_working_day: false }),
  ]]]);
  await withApi(pool, async (api) => {
    const body = { gates: [{ gate: "FADL", shifts: {
      day: shiftInput,
      // 21st stays OT, 22nd is cleared, 23rd becomes a day off.
      night: { ...shiftInput, specialDays: { "2026-11-21": "ot", "2026-11-23": "off" } } } }] };
    assert.equal((await api("/capacity", { method: "PUT", body })).status, 200);
    const invalid = { gates: [{ gate: "FADL", shifts: { day: { ...shiftInput, specialDays: { "2026-11-21": "holiday" } }, night: shiftInput } }] };
    assert.equal((await api("/capacity", { method: "PUT", body: invalid })).status, 400);
  });
  const retire = pool.log.filter((entry) => entry.sql.startsWith("UPDATE"));
  assert.equal(retire.length, 1);
  assert.deepEqual(retire[0].params, ["FADL", "night", ["2026-11-22", "2026-11-23"]]);
  const inserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  assert.equal(inserts.length, 1);
  // exception row, night shift, closed for the day.
  assert.deepEqual(inserts[0].params.slice(1, 7), ["FADL", "exception", "2026-11-23", "2026-11-23", "night", false]);
  const blocked = fakePool([]);
  await withApi(blocked, async (api) => {
    assert.equal((await api("/capacity", { method: "PUT", body: {} })).status, 401);
    assert.equal((await api("/plan", { method: "POST", body: {} })).status, 401);
  }, { admin: false });
  assert.equal(blocked.log.length, 0);
});

test("saving a plan creates the next version with only the moved cards", async () => {
  const source = [work()];
  const rules = [
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, [{ plan_id: "p3", plan_group_id: "p1", version_no: 3, note: null, created_by: "planner", saved_at: "x" }]],
    [/FROM planning\.planning_summary_gate/, source],
  ];
  const move = { workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool(rules);
  await withApi(pool, async (api) => {
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 3, moves: [move] } })).status, 200);
  });
  const header = pool.log.find((entry) => entry.sql.startsWith("INSERT INTO planning.work_plan ("));
  assert.deepEqual(header.params.slice(1, 6), ["p1", 4, "p3", "2026-11-12", "2026-11-18"]);
  assert.equal(header.params[8], "planner");
  const item = pool.log.find((entry) => entry.sql.startsWith("INSERT INTO planning.work_plan_gate_item"));
  assert.deepEqual(
    [item.params[2][0], item.params[3][0], item.params[4][0], item.params[10][0], item.params[11][0]],
    [move.workKey, "FADL", "PRD-A", "2026-11-16", "2026-11-18"]
  );
  assert.ok(!pool.log.some((entry) => /^(UPDATE|DELETE)/.test(entry.sql)));

  // A stale version or a card that left Summary Gate rolls back without writing.
  for (const body of [{ baseVersion: 2, moves: [move] }, { baseVersion: 3, moves: [{ ...move, workKey: "LOT|GONE|2026-11-25" }] }]) {
    const stale = fakePool(rules);
    await withApi(stale, async (api) => {
      assert.equal((await api("/plan", { method: "POST", body })).status, 409);
    });
    assert.ok(!stale.log.some((entry) => entry.sql.startsWith("INSERT")));
  }
});


test("arrival cards group physical lots across due dates, retain allocations and do not clamp history", () => {
  const rows = [work(), work({ due_date: "2026-12-01", pri: 2 }), work({ lot_no: "OLD", arrive_by: "2026-11-01" }), work({ lot_no: "NEED WIP", gate_state: "need_wip", pri: 3 })];
  const result = buildArrivalCards(rows, [], "2026-11-12");
  assert.equal(result.cards.length, 3);
  assert.equal(result.cards[0].allocations.length, 2);
  assert.equal(result.cards[0].baseDate, "2026-11-16");
  assert.equal(result.cards[1].plannedDate, "2026-11-01");
  assert.equal(result.cards[2].loadMin, 0);
  assert.equal(arrivalWorkKey(rows[0]), arrivalWorkKey(rows[1]));
  assert.notEqual(arrivalWorkKey(rows[0]), arrivalWorkKey({ ...rows[0], arrive_by: "2026-11-17" }));
});

test("changed source arrival does not silently inherit an old arrival move", () => {
  const original = work();
  const moves = [{ work_key: arrivalWorkKey(original), gate_name: "FADL", original_date: original.arrive_by, planned_date: "2026-11-18" }];
  const changed = buildArrivalCards([work({ arrive_by: "2026-11-17" })], moves, "2026-11-12");
  assert.equal(changed.cards[0].plannedDate, "2026-11-17");
  assert.equal(changed.orphanMoves.length, 1);
});

test("server projects completion forward and honors working days", () => {
  const calendar = { isWorking: date => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0 };
  assert.equal(arrivalEndDate("2026-11-21", 2, calendar), "2026-11-24");
  assert.equal(arrivalEndDate("2026-11-21", 1, calendar), "2026-11-23");
  assert.equal(arrivalEndDate("2026-11-21", null, calendar), null);
});

test("release-date clients cannot save dates as arrival plans", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]]]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { calculationMethod: "gate_max_target_occupancy_v1", baseVersion: 0, moves: [] } });
    assert.equal(response.status, 400);
  });
  assert.ok(!pool.log.some(entry => entry.sql.startsWith("INSERT")));
});

test("an existing occupancy plan is retained but never loaded into the arrival board", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, params => params[0] === "gate_max_target_occupancy_v1" ? [{ plan_id: "old-release", version_no: 4 }] : []],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async api => {
    const response = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    const { data } = await response.json();
    assert.equal(data.legacyPlanAvailable, true);
    assert.equal(data.plan, null);
    assert.equal(data.cards[0].plannedDate, "2026-11-16");
  });
  assert.ok(!pool.log.some(entry => /work_plan_gate_item/.test(entry.sql)));
});

// Gate overlap is a planner warning, not a save error: the server stores the move as requested.
const saveOverlappingMove = async (row, plannedDate) => {
  const stored = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [row]],
    [/INSERT INTO planning\.work_plan_gate_item/, params => {
      for (let i = 0; i < params[2].length; i++) stored.push([params[2][i], params[3][i], params[11][i]]);
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [{ workKey: arrivalWorkKey(row), gate: "FADL", plannedDate }] } });
    assert.equal(response.status, 200);
  });
  assert.deepEqual(stored, [[arrivalWorkKey(row), "FADL", plannedDate]]);
  assert.equal(pool.log.at(-1).sql, "COMMIT");
};

test("saving an arrival that overlaps the next gate is allowed and stored as a warning-only move", async () => {
  await saveOverlappingMove(work({ next_arrive_by: "2026-11-19" }), "2026-11-18");
});

test("arrival save and reload preserve source and planned arrival dates with the new plan method", async () => {
  const rows = [work({ prev_must_out: "2026-11-14", next_arrive_by: "2026-11-21" })];
  let header = null;
  let stored = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/FROM planning\.work_plan_gate_item/, () => stored],
    [/planning_summary_gate/, rows],
    [/INSERT INTO planning\.work_plan \(/, params => { header = { plan_id: params[0], plan_group_id: params[1], version_no: params[2], created_by: params[8], saved_at: "2026-11-12 12:00" }; assert.equal(params[6], PLAN_METHOD); return []; }],
    [/INSERT INTO planning\.work_plan_gate_item/, params => {
      for (let i = 0; i < params[2].length; i++) {
        stored.push({ work_key: params[2][i], gate_name: params[3][i], original_date: params[10][i], planned_date: params[11][i] });
      }
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [{ workKey: arrivalWorkKey(rows[0]), gate: "FADL", plannedDate: "2026-11-18" }] } });
    assert.equal(response.status, 200);
    const load = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    const { data } = await load.json();
    assert.equal(data.plan.version, 1);
    assert.equal(data.cards[0].baseDate, "2026-11-16");
    assert.equal(data.cards[0].plannedDate, "2026-11-18");
    assert.equal(data.arrivalRows[0].arrive_by, "2026-11-16");
    assert.deepEqual(stored.map(move => [move.original_date, move.planned_date]), [["2026-11-16", "2026-11-18"]]);
  });
});


test("same-day handoff is valid when completion equals the next gate arrival", async () => {
  const rows = [work({ prev_must_out: "2026-11-17", next_arrive_by: "2026-11-19" })];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, rows]]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [{ workKey: arrivalWorkKey(rows[0]), gate: "FADL", plannedDate: "2026-11-17" }] } });
    assert.equal(response.status, 200);
  });
  assert.ok(pool.log.some(entry => entry.sql.startsWith("INSERT")));
});

test("arriving before the previous gate finishes is allowed and stored as a warning-only move", async () => {
  await saveOverlappingMove(work({ prev_must_out: "2026-11-18", next_arrive_by: "2026-11-25" }), "2026-11-17");
});

const historyId = (version) => `00000000-0000-4000-8000-${String(version).padStart(12, "0")}`;
const historyRow = (version, activeVersion = 3) => ({
  plan_id: historyId(version), version_no: version, plan_group_id: historyId(1),
  note: `Note ${version}`, created_by: "planner", saved_at: "2026-11-12 10:00",
  current_plan_id: historyId(activeVersion),
});

test("history is paginated newest first, excludes deleted plans and is readable without Admin", async () => {
  const pool = fakePool([[/FROM planning\.work_plan p/, (params, sql) => {
    assert.match(sql, /p\.deleted_at IS NULL/);
    assert.match(sql, /p\.calculation_method = \$1/);
    assert.match(sql, /ORDER BY p\.version_no DESC LIMIT 51/);
    assert.equal(params[0], PLAN_METHOD);
    return Array.from({ length: 55 }, (_, index) => historyRow(55 - index, 55))
      .filter(row => params[1] === null || row.version_no < params[1]).slice(0, 51);
  }]]);
  await withApi(pool, async api => {
    const response = await api("/plans");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { data } = await response.json();
    assert.equal(data.plans.length, 50);
    assert.equal(data.plans[0].version, 55);
    assert.equal(data.plans[0].isActive, true);
    assert.ok(data.plans.slice(1).every(plan => !plan.isActive));
    assert.equal(data.nextBefore, 6);
    const next = (await (await api(`/plans?before=${data.nextBefore}`)).json()).data;
    assert.deepEqual(next.plans.map(plan => plan.version), [5, 4, 3, 2, 1]);
    assert.equal(next.nextBefore, null);
  }, { admin: false });
});

test("history rejects malformed cursors and plan IDs before reading the database", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    for (const cursor of ["0", "-1", "1.5", "abc", "2147483648", "1&before=2"]) {
      assert.equal((await api(`/plans?before=${cursor}`)).status, 400);
    }
    assert.equal((await api("/plans/invalid")).status, 400);
    assert.equal((await api("/plans/invalid", { method: "DELETE" })).status, 400);
  });
  assert.equal(pool.log.length, 0);
});

test("version details use stored overrides and order without reading current source or capacity", async () => {
  const group = { gate: "FADL", date: "2026-11-16", cardIds: [orderId(work())] };
  const pool = fakePool([
    [/FROM planning\.work_plan p/, (params, sql) => {
      assert.deepEqual(params, [PLAN_METHOD, historyId(2)]);
      assert.match(sql, /p\.deleted_at IS NULL/);
      return [{ ...historyRow(2), board_card_order: [group] }];
    }],
    [/FROM planning\.work_plan_gate_item/, [{ work_key: "saved-work", gate_name: "FADL", prd_name: "OLD-PRODUCT",
      lot_no: "OLD-LOT", due_date: "2026-11-25", original_date: "2026-11-16", planned_date: "2026-11-18" }]],
  ]);
  await withApi(pool, async api => {
    const response = await api(`/plans/${historyId(2)}`);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.plan.version, 2);
    assert.equal(data.plan.isActive, false);
    assert.deepEqual(data.boardCardOrder, [group]);
    assert.deepEqual(data.moves[0], { workKey: "saved-work", gate: "FADL", prdName: "OLD-PRODUCT", lotNo: "OLD-LOT",
      dueDate: "2026-11-25", originalDate: "2026-11-16", plannedDate: "2026-11-18" });
  }, { admin: false });
  assert.ok(!pool.log.some(entry => /planning_summary_gate|capacity_setting|^(INSERT|UPDATE|DELETE)/.test(entry.sql)));
});

test("deleted or unrelated versions cannot be viewed and cannot expose their stored items", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    const response = await api(`/plans/${historyId(2)}`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, "PLAN_NOT_FOUND");
  });
  assert.ok(!pool.log.some(entry => /work_plan_gate_item/.test(entry.sql)));
});

test("deleting needs Admin even for direct API calls and active versions are protected", async () => {
  const pool = fakePool([[/FROM planning\.work_plan\b/, [historyRow(3)]]]);
  await withApi(pool, async api => {
    assert.equal((await api(`/plans/${historyId(2)}`, { method: "DELETE" })).status, 401);
  }, { admin: false });
  assert.equal(pool.log.length, 0);
  await withApi(pool, async api => {
    const response = await api(`/plans/${historyId(3)}`, { method: "DELETE" });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "ACTIVE_PLAN");
  });
  assert.ok(pool.log.some(entry => /pg_advisory_xact_lock/.test(entry.sql)));
  assert.ok(!pool.log.some(entry => /^(UPDATE|DELETE)/.test(entry.sql)));
});

test("soft delete records the server actor, is not repeated and never removes plan items", async () => {
  let deleted = false;
  const pool = fakePool([
    [/FROM planning\.work_plan\b/, [historyRow(3)]],
    [/UPDATE planning\.work_plan/, (params, sql) => {
      assert.deepEqual(params, [PLAN_METHOD, historyId(2), "planner"]);
      assert.match(sql, /deleted_at = CURRENT_TIMESTAMP, deleted_by = \$3/);
      assert.match(sql, /deleted_at IS NULL/);
      if (deleted) return [];
      deleted = true;
      return [{ plan_id: historyId(2) }];
    }],
  ]);
  await withApi(pool, async api => {
    assert.equal((await api(`/plans/${historyId(2)}`, { method: "DELETE", body: { deletedBy: "forged" } })).status, 200);
    assert.equal((await api(`/plans/${historyId(2)}`, { method: "DELETE" })).status, 404);
  });
  const lockIndex = pool.log.findIndex(entry => /pg_advisory_xact_lock/.test(entry.sql));
  assert.ok(lockIndex < pool.log.findIndex(entry => /UPDATE/.test(entry.sql)));
  assert.ok(!pool.log.some(entry => /^DELETE|work_plan_gate_item/.test(entry.sql)));
});

test("a soft-deleted version stays hidden and the next save keeps increasing the version", async () => {
  let latest = historyRow(3);
  let deleted = false;
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan p/, () => [latest, ...(!deleted ? [historyRow(2)] : []), historyRow(1)]],
    [/FROM planning\.work_plan\b/, (params, sql) => {
      assert.ok(!/deleted_at/.test(sql), "the head includes all versions so numbers are never reused");
      return [latest];
    }],
    [/UPDATE planning\.work_plan/, () => { deleted = true; return [{ plan_id: historyId(2) }]; }],
    [/INSERT INTO planning\.work_plan \(/, params => {
      latest = { ...historyRow(params[2], params[2]), plan_id: params[0] };
      assert.equal(params[2], 4);
      assert.equal(params[3], historyId(3));
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    assert.equal((await api(`/plans/${historyId(2)}`, { method: "DELETE" })).status, 200);
    const { data: history } = await (await api("/plans")).json();
    assert.deepEqual(history.plans.map(plan => plan.version), [3, 1]);
    const response = await api("/plan", { method: "POST", body: { baseVersion: 3, moves: [] } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.plan.version, 4);
    assert.equal((await api(`/plans/${latest.plan_id}`, { method: "DELETE" })).status, 409);
  });
  const lockKeys = pool.log.filter(entry => /pg_advisory_xact_lock/.test(entry.sql)).map(entry => entry.params[0]);
  assert.equal(new Set(lockKeys).size, 1, "save and delete use the same database lock");
});

test("history schema errors explain setup and failed deletions roll back", async () => {
  const error = Object.assign(new Error("column missing"), { code: "42703" });
  const pool = fakePool([
    [/FROM planning\.work_plan p/, error],
    [/FROM planning\.work_plan\b/, [historyRow(3)]],
    [/UPDATE planning\.work_plan/, error],
  ]);
  await withApi(pool, async api => {
    for (const [path, options] of [["/plans", {}], [`/plans/${historyId(2)}`, { method: "DELETE" }]]) {
      const response = await api(path, options);
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.equal(body.code, "HISTORY_SCHEMA_NOT_READY");
      assert.match(body.message, /manage\.py Capacity_Leveling/);
    }
  });
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
});


test("saved view survives changed source, capacity and calendar without reading live inputs", async () => {
  let header;
  let stored;
  let sourceRows = [work()];
  let settings = [row({ resource_count: 2 }), row({ setting_id: "night", shift_code: "night", is_working_day: false })];
  const group = { gate: "FADL", date: "2026-11-16", cardIds: [orderId(sourceRows[0])] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan p/, () => [{ ...header, view_snapshot: stored.viewSnapshot }]],
    [/FROM planning\.work_plan\b/, () => header ? [header] : []],
    [/planning_summary_gate/, () => sourceRows],
    [/FROM planning\.capacity_setting/, () => settings],
    [/INSERT INTO planning\.work_plan \(/, params => {
      stored = JSON.parse(params[9]);
      header = { ...historyRow(params[2]), plan_id: params[0], has_snapshot: true };
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    const saved = await api("/plan", { method: "POST", body: {
      baseVersion: 0, moves: [], boardCardOrder: [group], viewSnapshot: { version: 1, data: { forged: true } },
    } });
    assert.equal(saved.status, 200);
    assert.equal(stored.viewSnapshot.version, 1);
    assert.ok(stored.viewSnapshot.capturedAt);
    const view = stored.viewSnapshot.data;
    assert.equal(view.days.length, 28);
    assert.equal(view.today, "2026-11-12");
    assert.equal(view.days[27].date, "2026-12-09");
    assert.equal(view.capacity.FADL["2026-11-16"].capacityMin, 950);
    assert.equal(view.arrivalRows[0].lot_no, "L001");
    assert.deepEqual(view.boardCardOrder, [group]);
    assert.equal(view.forged, undefined);
    const historyResponse = await api("/plans");
    const history = (await historyResponse.json()).data;
    assert.equal(history.plans[0].hasSnapshot, true);
  });
  sourceRows = [work({ lot_no: "NEW-LOT", qty: 9999 })];
  settings = [row({ resource_count: 9 })];
  const readStart = pool.log.length;
  await withApi(pool, async api => {
    const response = await api(`/plans/${header.plan_id}`);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.snapshot.arrivalRows[0].lot_no, "L001");
    assert.equal(data.snapshot.arrivalRows[0].qty, 1000);
    assert.equal(data.snapshot.capacity.FADL["2026-11-16"].capacityMin, 950);
    assert.equal(data.snapshot.plan.planId, header.plan_id);
    assert.equal(data.snapshot.plan.version, 1);
    assert.deepEqual(data.snapshot.boardCardOrder, [group]);
  }, { loadCalendar: async () => { throw new Error("Live calendar must not be read"); } });
  assert.ok(!pool.log.slice(readStart).some(entry => /planning_summary_gate|capacity_setting/.test(entry.sql)));
});

test("a version predating snapshots returns details with no invented historical board", async () => {
  const pool = fakePool([[/FROM planning\.work_plan p/, [historyRow(1)]]]);
  await withApi(pool, async api => {
    const response = await api(`/plans/${historyId(1)}`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.snapshot, null);
  });
});

test("saving a Required reset with zero moves and empty order clears prior overrides in a new version", async () => {
  const source = work();
  let latest = { plan_id: "old-plan", version_no: 5, plan_group_id: "group",
    board_card_order: [{ gate: source.gate_name, date: "2026-11-18", cardIds: [orderId(source, "2026-11-18")] }] };
  const previousMove = { work_key: arrivalWorkKey(source), gate_name: source.gate_name,
    original_date: source.arrive_by, planned_date: "2026-11-18" };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [source]],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD ? [latest] : []],
    [/FROM planning\.work_plan_gate_item/, params => params[0] === "old-plan" ? [previousMove] : []],
    [/INSERT INTO planning\.work_plan \(/, params => {
      const snapshot = JSON.parse(params[9]);
      assert.deepEqual(snapshot.boardCardOrder, []);
      latest = { plan_id: params[0], plan_group_id: params[1], version_no: params[2],
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, note: params[7] };
      return [];
    }],
  ]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    assert.equal((await (await api(url)).json()).data.cards[0].plannedDate, "2026-11-18");
    const saved = await api("/plan", { method: "POST", body: {
      baseVersion: 5, moves: [], boardCardOrder: [], note: "Reset to Required",
    } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).data.plan.version, 6);
    const reloaded = (await (await api(url)).json()).data;
    assert.equal(reloaded.cards[0].plannedDate, source.arrive_by);
    assert.deepEqual(reloaded.boardCardOrder, []);
    assert.equal(reloaded.plan.note, "Reset to Required");
    assert.equal(reloaded.cards[0].moveHistory[0].toDate, source.arrive_by);
  });
  assert.ok(!pool.log.some(entry => /DELETE|UPDATE planning\.work_plan/.test(entry.sql)));
  assert.ok(!pool.log.some(entry => /INSERT INTO planning\.work_plan_gate_item/.test(entry.sql)));
});

test("snapshot capture failure rolls back the save before any version or item is inserted", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [] } });
    assert.equal(response.status, 503);
  }, { loadCalendar: async () => { throw new Error("Calendar unavailable"); } });
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
  assert.ok(!pool.log.some(entry => /^INSERT/.test(entry.sql)));
});

test("load cache reuses a complete view, reports metadata, and expires against the configured clock", async () => {
  let clock = 0;
  const records = [];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    const first = await api(url);
    const initial = await first.json();
    assert.equal(first.headers.get("x-capacity-cache"), "MISS");
    clock = 15000;
    const hit = await api(url);
    assert.equal(hit.headers.get("x-capacity-cache"), "HIT");
    assert.equal(hit.headers.get("x-capacity-cache-age-ms"), "15000");
    assert.match(hit.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await hit.json(), initial);
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 1);
    await new Promise(resolve => setImmediate(resolve));
    const record = records.find(record => record.cacheStatus === "HIT");
    assert.equal(record.queryCount, 3); // Current DB date, current capacity and latest plan.
    assert.equal(record.rowCount, 1);
    assert.ok(record.responseBytes > 0);
    assert.ok(record.totalMs >= 0);
    assert.doesNotMatch(JSON.stringify(records), /PRD-A|L001|SELECT|gate_arrival_max_target_v1/);
    clock = 60000;
    const expired = await api(url);
    assert.equal(expired.headers.get("x-capacity-cache-reason"), "EXPIRED");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 2);
    await api("/load?startdate=2026-11-12&stopdate=2026-11-21");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 3);
  }, { cacheOptions: { now: () => clock }, logLoadPerformance: record => records.push(record) });
});

test("Refresh rereads external source rows and bypasses the working calendar cache", async () => {
  let rows = [work()];
  const calendarCalls = [];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, () => rows]]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    await api(url);
    rows = [work({ qty: 77 })];
    assert.equal((await (await api(url)).json()).data.arrivalRows[0].qty, 1000);
    const refreshed = await api(`${url}&refresh=true`);
    assert.equal(refreshed.headers.get("x-capacity-cache"), "REFRESH");
    assert.equal((await refreshed.json()).data.arrivalRows[0].qty, 77);
    assert.equal(calendarCalls.at(-1).force, true);
    assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
  }, { loadCalendar: async (_from, _to, options = {}) => {
    calendarCalls.push(options);
    return { calendar: { isWorking: () => true } };
  } });
});

test("fresh capacity, plan head and DB day prevent sharing an obsolete view across processes or midnight", async () => {
  let today = "2026-11-12", settings = [row()], header = null;
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today }]],
    [/capacity_setting/, () => settings],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    await api(url);
    settings = [row({ resource_count: 9 })];
    const capacityChanged = await api(url);
    assert.equal(capacityChanged.headers.get("x-capacity-cache"), "MISS");
    header = { plan_id: "other-process-plan", version_no: 2 };
    const planChanged = await api(url);
    assert.equal(planChanged.headers.get("x-capacity-cache"), "MISS");
    assert.equal((await planChanged.json()).data.plan.version, 2);
    today = "2026-11-13";
    const nextDay = await api(url);
    assert.equal(nextDay.headers.get("x-capacity-cache"), "MISS");
    assert.equal((await nextDay.json()).data.today, today);
    assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
  });
});

test("capacity and plan writes invalidate only after COMMIT and retain uncached save validation", async () => {
  for (const target of ["capacity", "plan"]) {
    const pool = fakePool([
      [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
      [/planning_summary_gate/, [work()]],
    ]);
    await withApi(pool, async api => {
      const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
      const finished = "/routing/finished?date=2026-11-12";
      await api(url);
      assert.equal((await api(finished)).headers.get("x-in-gate-cache"), "MISS");
      const before = pool.log.length;
      const saved = await api(`/${target}`, {
        method: target === "capacity" ? "PUT" : "POST",
        body: target === "capacity"
          ? { gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] }
          : { baseVersion: 0, moves: [] },
      });
      assert.equal(saved.status, 200);
      assert.ok(pool.log.slice(before).some(entry => entry.sql === "COMMIT"));
      if (target === "plan") assert.ok(pool.log.slice(before).some(entry => /planning_summary_gate/.test(entry.sql)));
      assert.equal((await api(url)).headers.get("x-capacity-cache"), "MISS");
      assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
      assert.equal((await api(finished)).headers.get("x-in-gate-cache"), target === "plan" ? "MISS" : "HIT");
    });
  }
});

test("Planning In Gate shares Finished reads by date and refreshes cached results on expiry", async () => {
  let clock = 0;
  const pool = fakePool([[/FROM planning\.gate_output_log/, []]]);
  await withApi(pool, async api => {
    const url = "/routing/finished?date=2026-11-12";
    const calls = () => pool.log.filter(entry => /FROM planning\.gate_output_log/.test(entry.sql)).length;
    const replies = await Promise.all(Array.from({ length: 5 }, () => api(url)));
    const payloads = await Promise.all(replies.map(response => response.json()));
    assert.equal(calls(), 1);
    assert.ok(payloads.every(payload => payload.data.checkedAt === payloads[0].data.checkedAt));
    assert.equal((await api(url)).headers.get("x-in-gate-cache"), "HIT");
    assert.equal((await api("/routing/finished?date=2026-11-13")).headers.get("x-in-gate-cache"), "MISS");
    clock = 60000;
    assert.equal((await api(url)).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url + "&refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");
    assert.equal(calls(), 4);
  }, { inGateCacheOptions: { now: () => clock } });
});

test("Planning In Gate caches monthly summaries by scope and keeps detail pinned to the summary cutoff", async () => {
  const pool = fakePool([
    [/JSONB_AGG/i, [{ first_recorded_at: null, last_recorded_at: null, rules: [] }]],
    [/FROM planning\.gate_output_log/, []],
  ]);
  await withApi(pool, async api => {
    const url = "/routing/output/month?month=2026-11&category=ALL";
    const initial = await api(url);
    assert.equal(initial.headers.get("x-in-gate-cache"), "MISS");
    const original = await initial.json();
    const hit = await api(url);
    assert.equal(hit.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual(await hit.json(), original);
    assert.equal((await api(url + "&search=example")).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url.replace("category=ALL", "category=SMT"))).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url + "&refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");
    const query = new URLSearchParams({ month: "2026-11", gate: "FVAC", date: "2026-11-12", asOf: original.data.checkedAt });
    const detail = await api("/routing/output/lots?" + query);
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get("x-in-gate-cache"), null);
    assert.equal((await detail.json()).data.checkedAt, original.data.checkedAt);
  });
});

test("failed transactions do not discard a valid cached view", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work()]],
    [/^COMMIT$/, new Error("Synthetic commit failure")],
  ]);
  await withApi(pool, async api => {
    await api("/load");
    const failed = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [] } });
    assert.equal(failed.status, 503);
    assert.equal(pool.log.at(-1).sql, "ROLLBACK");
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "HIT");
  });
});

test("concurrent capacity viewers share the expensive query and retry failed calendar loads", async () => {
  let calendarReads = 0, failCalendar = true;
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    assert.equal((await api("/load")).status, 503);
    failCalendar = false;
    const before = pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length;
    const responses = await Promise.all(Array.from({ length: 10 }, () => api("/load")));
    assert.ok(responses.every(response => response.status === 200));
    assert.ok(responses.some(response => response.headers.get("x-capacity-cache") === "SHARED"));
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length - before, 1);
    assert.equal(calendarReads, 2);
  }, { loadCalendar: async () => {
    calendarReads++;
    await new Promise(resolve => setTimeout(resolve, 25));
    if (failCalendar) throw new Error("Synthetic calendar outage");
    return { calendar: { isWorking: () => true } };
  } });
});

test("invalid date ranges never run works SQL and disabled load caching remains observable", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    assert.equal((await api("/load?startdate=invalid")).status, 400);
    assert.ok(!pool.log.some(entry => /planning_summary_gate/.test(entry.sql)));
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "BYPASS");
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "BYPASS");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 2);
  }, { cacheOptions: { ttlMs: 0 } });
});

test("/load stays on locked plan until sync=true, /source-check reports unaccepted new lots, and syncFromSource saves them while keeping moves", async () => {
  let today = "2026-11-12";
  const initialRows = [
    work({ lot_no: "L001", gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 8, pri: 1 }),
    work({ lot_no: "L002", gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 3, pri: 2 }),
    work({ lot_no: "L003", gate_name: "FVAC", arrive_by: "2026-11-11", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 1, pri: 3 }),
  ];
  let liveRows = initialRows;
  let settings = [
    row({ gate_name: "FVAC", resource_count: 1 }),
    row({ setting_id: "s2", gate_name: "FVAC", shift_code: "night", is_working_day: false }),
  ];
  let header = null;
  let storedSnapshot = null;
  const movesByPlan = new Map();
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today }]],
    [/FROM planning\.capacity_setting/, () => settings],
    [/AS arrival_rows/, params => header && params[0] === header.plan_id ? [snapshotRow(storedSnapshot)] : []],
    [/GROUP BY g\.gate_name, TRIM\(g\.lot_no\)/, () => liveRows.filter(r => r.gate_state !== "passed" && r.lot_no).map(r => ({
      gate_name: r.gate_name,
      lot_no: r.lot_no,
      prd_name: r.prd_name,
      due_date: r.due_date,
      process_group: r.process_group,
      prd_category: r.prd_category,
      arrive_by: r.arrive_by,
      gate_state: r.gate_state,
    }))],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/FROM planning\.work_plan_gate_item/, params => movesByPlan.get(params[0]) ?? []],
    [/planning_summary_gate/, () => liveRows],
    [/INSERT INTO planning\.work_plan \(/, params => {
      const snapshot = JSON.parse(params[9]);
      storedSnapshot = snapshot.viewSnapshot;
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2], note: params[7],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, has_snapshot: true,
      };
      movesByPlan.set(params[0], []);
      return [];
    }],
    [/INSERT INTO planning\.work_plan_gate_item/, params => {
      const planId = params[0];
      const workKeys = params[2];
      for (let i = 0; i < workKeys.length; i++) {
        movesByPlan.get(planId).push({
          work_key: workKeys[i],
          gate_name: params[3][i],
          lot_no: params[6][i],
          original_date: params[10][i],
          planned_date: params[11][i],
        });
      }
      return [];
    }],
  ]);

  await withApi(pool, async api => {
    const moveL2 = { workKey: arrivalWorkKey(initialRows[1]), gate: "FVAC", plannedDate: "2026-11-16" };
    const pastMove = { workKey: arrivalWorkKey(initialRows[2]), gate: "FVAC", plannedDate: "2026-11-13" };
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [moveL2, pastMove] } })).status, 200);

    // Advance day and add NEW-LOT in live Summary Gate; L001 leaves WIP while L002 and L003 stay.
    today = "2026-11-14";
    liveRows = [
      work({ lot_no: "L002", gate_name: "FVAC", arrive_by: "2026-11-14", rem_proc_in_gate: 99, pri: 1 }),
      work({ lot_no: "L003", gate_name: "FVAC", arrive_by: "2026-11-11", rem_proc_in_gate: 1, pri: 2 }),
      work({ lot_no: "NEW-LOT", gate_name: "FVAC", arrive_by: "2026-11-14", rem_proc_in_gate: 5, pri: 3 }),
    ];
    settings = [
      row({ gate_name: "FVAC", resource_count: 4 }),
      row({ setting_id: "s2", gate_name: "FVAC", shift_code: "night", is_working_day: false }),
    ];

    // Default /load keeps the saved plan locked (NEW-LOT is NOT silently absorbed when switching pages!).
    const lockedLoad = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.deepEqual(lockedLoad.arrivalRows.map(r => r.lot_no), ["L001", "L002", "L003"]);
    assert.equal(lockedLoad.capacity.FVAC["2026-11-14"].capacityMin, 4 * 475);

    // /source-check detects NEW-LOT with its full details so Update Lots (+1) stays visible.
    const check = (await (await api("/source-check")).json()).data;
    assert.deepEqual(check.lotKeys, ["FVAC|L002|2026-11-14", "FVAC|L003|2026-11-11", "FVAC|NEW-LOT|2026-11-14"]);
    assert.equal(check.lots.length, 3);
    assert.equal(check.lots[2].lotNo, "NEW-LOT");
    assert.equal(check.lots[2].prdName, "PRD-A");
    assert.equal(check.lots[2].dueDate, "2026-11-25");
    assert.equal(check.lots[2].processGroup, "EFPC_GEN");
    assert.equal(check.lots[2].arriveBy, "2026-11-14");
    assert.equal(check.latestPlanVersion, 1);

    // Explicit sync=true pulls NEW-LOT while preserving saved moves on L002 and past move on L003.
    const syncedLoad = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20&refresh=true&sync=true")).json()).data;
    assert.deepEqual(syncedLoad.arrivalRows.map(r => r.lot_no), ["L002", "L003", "NEW-LOT"]);
    assert.equal(syncedLoad.cards.find(c => c.lotNo === "L002").plannedDate, "2026-11-16", "saved move is preserved across sync");
    assert.equal(syncedLoad.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-13", "past saved move is preserved");

    // Saving v2 with syncFromSource=true locks the updated lot list (including NEW-LOT) and retains past move on L003.
    const nextMove = { workKey: arrivalWorkKey(liveRows[2]), gate: "FVAC", plannedDate: "2026-11-17" };
    const savedV2 = await api("/plan", { method: "POST", body: { baseVersion: 1, moves: [moveL2, nextMove], syncFromSource: true } });
    assert.equal(savedV2.status, 200);
    assert.equal((await savedV2.json()).data.movedCount, 2);

    const afterSave = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.equal(afterSave.plan.version, 2);
    assert.deepEqual(afterSave.arrivalRows.map(r => r.lot_no), ["L002", "L003", "NEW-LOT"]);
    assert.equal(afterSave.cards.find(c => c.lotNo === "NEW-LOT").plannedDate, "2026-11-17");
    assert.equal(afterSave.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-13");

    // Explicit Reset to Required clears all saved overrides including past moves.
    const savedV3 = await api("/plan", { method: "POST", body: { baseVersion: 2, moves: [], boardCardOrder: [], resetToRequired: true, note: "Reset" } });
    assert.equal(savedV3.status, 200);
    const afterReset = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.equal(afterReset.plan.version, 3);
    assert.equal(afterReset.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-11");
  });
});

test("/plans/:id?live=true (Planning In Gate) keeps saved snapshot lots frozen and merges live WIP status without mutating historical snapshots", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-IG-1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 5, pri: 2 }),
    work({ ...rowBase, lot_no: "LOT-IG-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 10, pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-C-1", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-C-2", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 2 }),
    work({ ...rowBase, lot_no: "LOT-C-3", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 3 }),
  ];
  let liveRows = initialRows;
  let header = null;
  let storedSnapshot = null;
  const savedOrderIds = [
    orderId(initialRows[0]), orderId(initialRows[1]),
    orderId(initialRows[4]), orderId(initialRows[2]), orderId(initialRows[3]),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", resource_count: 2 }), row({ setting_id: "s2", gate_name: "FVAC", shift_code: "night", is_working_day: false })]],
    [/AS arrival_rows/, params => header && params[0] === header.plan_id ? [snapshotRow(storedSnapshot)] : []],
    [/FROM planning\.work_plan p/, params => header && params[1] === header.plan_id ? [{
      ...historyRow(header.version_no, header.version_no),
      plan_id: header.plan_id,
      board_card_order: header.board_card_order,
      view_snapshot: storedSnapshot,
      has_snapshot: true,
    }] : []],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/FROM planning\.work_plan_gate_item/, () => []],
    [/planning_summary_gate/, () => liveRows],
    [/INSERT INTO planning\.work_plan \(/, params => {
      const snapshot = JSON.parse(params[9]);
      storedSnapshot = snapshot.viewSnapshot;
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2], note: params[7],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, has_snapshot: true,
      };
      return [];
    }],
  ]);

  await withApi(pool, async api => {
    const saveV1 = await api("/plan", {
      method: "POST",
      body: { baseVersion: 0, moves: [], boardCardOrder: [{ gate: "FVAC", date: "2026-11-14", cardIds: savedOrderIds }] },
    });
    assert.equal(saveV1.status, 200);

    liveRows = [
      work({ ...rowBase, lot_no: "LOT-IG-1", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FTPK", rem_proc_in_gate: 4, pri: 2, gate_name: "FIN" }),
      work({ ...rowBase, lot_no: "LOT-IG-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 99, pri: 1, is_hold: true }),
      work({ ...rowBase, lot_no: "LOT-C-1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "OTHER", rem_proc_in_gate: 3, pri: 1 }),
      work({ ...rowBase, lot_no: "LOT-C-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 8, pri: 2 }),
      work({ ...rowBase, lot_no: "LOT-C-3", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 3 }),
      work({ ...rowBase, lot_no: "LOT-NEW", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 1, pri: 1 }),
    ];

    // Default /load keeps the 5 saved snapshot lots locked (LOT-NEW waits for explicit Update Lots).
    const loaded = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json()).data;
    assert.deepEqual(loaded.arrivalRows.map(r => r.lot_no), ["LOT-IG-1", "LOT-IG-2", "LOT-C-1", "LOT-C-2", "LOT-C-3"]);

    const logBeforeHistorical = pool.log.length;
    const historical = (await (await api(`/plans/${header.plan_id}`)).json()).data;
    assert.ok(!pool.log.slice(logBeforeHistorical).some(entry => /planning_summary_gate/.test(entry.sql)),
      "/plans/:id without live=true must not read live Summary Gate");
    assert.equal(historical.snapshot.arrivalRows.find(r => r.lot_no === "LOT-C-1").gate_state, "coming");
    assert.equal(historical.snapshot.arrivalRows.find(r => r.lot_no === "LOT-IG-2").is_hold, false);

    // /plans/:id?live=true (used by Planning In Gate) stays frozen to the 5 saved snapshot lots + live WIP status.
    const liveUrl = `/plans/${header.plan_id}?live=true`;
    const firstLive = await api(liveUrl);
    assert.equal(firstLive.headers.get("x-in-gate-cache"), "MISS");
    const livePlan = (await firstLive.json()).data;
    assert.deepEqual(livePlan.snapshot.arrivalRows.map(r => r.lot_no), ["LOT-IG-1", "LOT-IG-2", "LOT-C-1", "LOT-C-2", "LOT-C-3"]);
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").passedGate, true);
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").currentGate, "FIN");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").currentProc, "FTPK");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-C-1").gateState, "in_gate");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-C-1").savedGateState, "coming");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-2").isHold, true);
    const beforeHit = pool.log.length;
    const hit = await api(liveUrl);
    assert.equal(hit.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual((await hit.json()).data, livePlan);
    assert.ok(pool.log.slice(beforeHit).some(entry => /FROM planning\.work_plan p/.test(entry.sql)));
    assert.ok(!pool.log.slice(beforeHit).some(entry => /planning_summary_gate/.test(entry.sql)));
    assert.equal((await api(liveUrl + "&refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");

    // Saving v2 on the locked plan preserves LOT-IG-1 in the snapshot and promotes LOT-C-1 / LOT-C-2.
    const promotedOrder = [
      orderId(initialRows[0]), orderId(initialRows[1]),
      orderId(initialRows[3]), orderId(initialRows[2]), orderId(initialRows[4]),
    ];
    const saveV2 = await api("/plan", {
      method: "POST",
      body: { baseVersion: 1, moves: [], boardCardOrder: [{ gate: "FVAC", date: "2026-11-14", cardIds: promotedOrder }] },
    });
    assert.equal(saveV2.status, 200);
    assert.equal(storedSnapshot.data.arrivalRows.find(r => r.lot_no === "LOT-C-1").saved_gate_state, "in_gate");
    assert.equal(storedSnapshot.data.arrivalRows.find(r => r.lot_no === "LOT-C-2").saved_gate_state, "in_gate");
  });
});

test("board workload formula scales 950 normal minutes by lead_days / total_proc_in_gate", () => {
  const sampleRow = work({ gate_name: "FADL", lead_days: 5, total_proc_in_gate: 3 });
  const arrival = buildArrivalCards([sampleRow], [], "2026-11-12");
  assert.equal(arrival.cards[0].leadDays, 5);
  assert.equal(arrival.cards[0].totalProcInGate, 3);
  assert.equal(arrival.cards[0].loadMin, 1583.33);

  const cards = buildCards([sampleRow], [], "2026-11-12");
  assert.equal(cards.cards[0].loadMin, 1583.33);

  const sixLots = Array.from({ length: 6 }, (_, i) => work({ lot_no: `LOT-${i}`, lead_days: 5, total_proc_in_gate: 3 }));
  const totalLoad = buildArrivalCards(sixLots, [], "2026-11-12").cards.reduce((sum, c) => sum + c.loadMin, 0);
  const eightMcCap = dayCapacity(gate({ mcLines: 8 }, { mcLines: 8 }), "2026-11-16", true).capacityMin;
  assert.equal(eightMcCap, 7600);
  assert.equal(Math.round((totalLoad / eightMcCap) * 100), 125);
});

test("includeOt=false excludes default OT and Special-Day OT overrides while keeping normal, work and off days", () => {
  const cfg = gate(
    { mcLines: 2, otEnabled: true, specialDays: { "2026-11-15": "ot", "2026-11-17": "off", "2026-11-18": "work" } },
    { enabled: false, mcLines: 2, specialDays: { "2026-11-16": "ot", "2026-11-18": "work" } }
  );
  // Working day: Day OT is stripped to 950; Night special "ot" on disabled shift reverts to closed.
  const mon = dayCapacity(cfg, "2026-11-16", true, { includeOt: false });
  assert.deepEqual([mon.capacityMin, mon.hasOt, mon.shifts.day.otOn, mon.shifts.night.open], [950, false, false, false]);
  // Holiday opened via Special-Day "ot": stays OFF before OT.
  const sun = dayCapacity(cfg, "2026-11-15", false, { includeOt: false });
  assert.deepEqual([sun.off, sun.capacityMin, sun.hasOt], [true, 0, false]);
  // Explicit Day Off stays OFF.
  const tue = dayCapacity(cfg, "2026-11-17", true, { includeOt: false });
  assert.deepEqual([tue.off, tue.capacityMin], [true, 0]);
  // Explicit Normal ("work") special day opens closed night shift without OT.
  const wed = dayCapacity(cfg, "2026-11-18", true, { includeOt: false });
  assert.deepEqual([wed.capacityMin, wed.hasOt, wed.shifts.day.open, wed.shifts.night.open], [1900, false, true, true]);
});

test("load endpoint returns pre-OT requiredCapacity alongside OT-enabled capacity", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, [
      row({ gate_name: "FADL", resource_count: 2, ot_enabled: true }),
      row({ setting_id: "s2", gate_name: "FADL", shift_code: "night", resource_count: 2, ot_enabled: true }),
      row({ setting_id: "x1", gate_name: "FADL", shift_code: "day", setting_kind: "exception", valid_from: "2026-11-15", ot_enabled: true }),
    ]],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-14&stopdate=2026-11-16");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.capacity.FADL["2026-11-14"].capacityMin, 2620);
    assert.equal(data.capacity.FADL["2026-11-14"].hasOt, true);
    assert.equal(data.requiredCapacity.FADL["2026-11-14"].capacityMin, 1900);
    assert.equal(data.requiredCapacity.FADL["2026-11-14"].hasOt, false);
    assert.equal(data.capacity.FADL["2026-11-15"].off, false);
    assert.equal(data.capacity.FADL["2026-11-15"].capacityMin, 1310);
    assert.equal(data.requiredCapacity.FADL["2026-11-15"].off, true);
    assert.equal(data.requiredCapacity.FADL["2026-11-15"].capacityMin, 0);
  });
});

test("saving a plan bulk-inserts deduplicated lot cards into work_plan_lot_card and skips need WIP", async () => {
  let header;
  let insertedLotCards;
  const rows = [
    work({ lot_no: "L001", pcs_per_sheet: 12, qty: 1000, sheets: 84 }),
    work({ lot_no: "L002", gate_name: "FIN", next_gate: "W/H", pcs_per_sheet: 20, qty: 500, sheets: 25 }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip" }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, (params) => (params[0] === PLAN_METHOD && header ? [header] : [])],
    [/planning_summary_gate/, rows],
    [/INSERT INTO planning\.work_plan \(/, (params) => {
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: [], move_history: {},
      };
      return [];
    }],
    [/INSERT INTO planning\.work_plan_lot_card/, (params) => {
      insertedLotCards = params;
      return [];
    }],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [], boardCardOrder: [] } });
    assert.equal(response.status, 200);
  });
  assert.ok(insertedLotCards, "expected bulk insert into planning.work_plan_lot_card");
  assert.equal(insertedLotCards[0], header.plan_id);
  assert.equal(insertedLotCards[1], 1);
  assert.deepEqual(insertedLotCards[2], ["L001", "L002"]);
  assert.deepEqual(insertedLotCards[3], ["FADL", "FIN"]);
  assert.deepEqual(insertedLotCards[4], ["PRD-A", "PRD-A"]);
  assert.deepEqual(insertedLotCards[5], ["FIN", "W/H"]);
  assert.deepEqual(insertedLotCards[6], ["EFPC_GEN", "EFPC_GEN"]);
  assert.deepEqual(insertedLotCards[7], ["2026-11-16", "2026-11-16"]);
  assert.deepEqual(insertedLotCards[8], [1000, 500]);
  assert.deepEqual(insertedLotCards[9], [84, 25]);
  assert.deepEqual(insertedLotCards[10], [12, 20]);
});

test("saving a plan succeeds via savepoint rollback when work_plan_lot_card table is not created yet", async () => {
  let header;
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, (params) => (params[0] === PLAN_METHOD && header ? [header] : [])],
    [/planning_summary_gate/, [work({ lot_no: "L001" })]],
    [/INSERT INTO planning\.work_plan \(/, (params) => {
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: [], move_history: {},
      };
      return [];
    }],
    [/INSERT INTO planning\.work_plan_lot_card/, () => {
      const err = new Error('relation "planning.work_plan_lot_card" does not exist');
      err.code = "42P01";
      throw err;
    }],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [], boardCardOrder: [] } });
    assert.equal(response.status, 200);
  });
  assert.ok(pool.log.some((entry) => entry.sql === "SAVEPOINT sp_work_plan_lot_card"));
  assert.ok(pool.log.some((entry) => entry.sql === "ROLLBACK TO SAVEPOINT sp_work_plan_lot_card"));
  assert.ok(pool.log.some((entry) => entry.sql === "COMMIT"));
});

test("GET /plans/active?live=true&compact=true returns active plan in one call, strips duplicated card allocations, and skips baseline_snapshot on cache HIT", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-A", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 5, pri: 1 }),
  ];
  let header = null;
  let storedSnapshot = null;
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", resource_count: 2 })]],
    [/AS arrival_rows/, params => header && params[0] === header.plan_id ? [snapshotRow(storedSnapshot)] : []],
    [/baseline_snapshot->'viewSnapshot' AS view_snapshot/, params => header && params[1] === header.plan_id ? [{
      ...historyRow(header.version_no, header.version_no),
      plan_id: header.plan_id,
      current_plan_id: header.plan_id,
      board_card_order: header.board_card_order,
      view_snapshot: storedSnapshot,
      has_snapshot: true,
    }] : []],
    [/FROM planning\.work_plan p/, () => header ? [{
      ...historyRow(header.version_no, header.version_no),
      plan_id: header.plan_id,
      current_plan_id: header.plan_id,
      has_snapshot: true,
    }] : []],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && header ? [header] : []],
    [/FROM planning\.work_plan_gate_item/, () => []],
    [/planning_summary_gate/, () => initialRows],
    [/INSERT INTO planning\.work_plan \(/, params => {
      const snapshot = JSON.parse(params[9]);
      storedSnapshot = snapshot.viewSnapshot;
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2], note: params[7],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, has_snapshot: true,
      };
      return [];
    }],
  ]);

  await withApi(pool, async (api) => {
    // Empty state returns null cleanly without 404.
    const empty = await api("/plans/active?live=true&compact=true");
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).data, null);

    // Save v1 then load active plan in a single request.
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [] } })).status, 200);
    const missRes = await api("/plans/active?live=true&compact=true");
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get("x-in-gate-cache"), "MISS");
    const missBody = (await missRes.json()).data;
    assert.equal(missBody.plan.planId, header.plan_id);
    assert.equal(missBody.plan.isActive, true);
    assert.equal(missBody.snapshot.cards.length, 1);
    assert.equal("allocations" in missBody.snapshot.cards[0], false, "compact mode must omit duplicated card.allocations");
    assert.equal(missBody.snapshot.arrivalRows.length, 1);

    // Second request hits cache and must NOT detoast baseline_snapshot or query Summary Gate.
    const beforeHit = pool.log.length;
    const hitRes = await api("/plans/active?live=true&compact=true");
    assert.equal(hitRes.status, 200);
    assert.equal(hitRes.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual((await hitRes.json()).data, missBody);
    const hitQueries = pool.log.slice(beforeHit);
    assert.ok(!hitQueries.some((entry) => /baseline_snapshot/.test(entry.sql)), "cache HIT must not touch baseline_snapshot");
    assert.ok(!hitQueries.some((entry) => /planning_summary_gate/.test(entry.sql)), "cache HIT must not query live Summary Gate");
    assert.ok(!hitQueries.some((entry) => /work_plan_gate_item/.test(entry.sql)), "cache HIT must not re-query moves");
  });
});

test("GET /plans falls back cleanly when has_snapshot generated column does not exist yet", async () => {
  const pool = fakePool([
    [/p\.has_snapshot/, () => {
      const err = new Error('column p.has_snapshot does not exist');
      err.code = "42703";
      throw err;
    }],
    [/FROM planning\.work_plan p/, () => [{ ...historyRow(1, 1), has_snapshot: true }]],
  ]);
  await withApi(pool, async (api) => {
    const first = await api("/plans");
    assert.equal(first.status, 200);
    assert.equal((await first.json()).data.plans[0].hasSnapshot, true);
    const beforeSecond = pool.log.length;
    const second = await api("/plans");
    assert.equal(second.status, 200);
    // Subsequent call remembers the fallback and avoids repeating the failing query.
    assert.ok(!pool.log.slice(beforeSecond).some((entry) => /p\.has_snapshot/.test(entry.sql)));
  });
});

test("saving multiple moved cards bulk-inserts work_plan_gate_item in a single UNNEST query", async () => {
  const rowA = work({ lot_no: "L001", arrive_by: "2026-11-16" });
  const rowB = work({ lot_no: "L002", arrive_by: "2026-11-16" });
  const moveA = { workKey: arrivalWorkKey(rowA), gate: "FADL", plannedDate: "2026-11-17" };
  const moveB = { workKey: arrivalWorkKey(rowB), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, []],
    [/FROM planning\.planning_summary_gate/, [rowA, rowB]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [moveA, moveB] } });
    assert.equal(res.status, 200);
  });
  const itemInserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.work_plan_gate_item"));
  assert.equal(itemInserts.length, 1, "expected a single bulk INSERT query for multiple moved cards");
  assert.match(itemInserts[0].sql, /FROM UNNEST\(/i);
  assert.deepEqual(itemInserts[0].params[2], [moveA.workKey, moveB.workKey]);
  assert.deepEqual(itemInserts[0].params[3], ["FADL", "FADL"]);
  assert.deepEqual(itemInserts[0].params[6], ["L001", "L002"]);
  assert.deepEqual(itemInserts[0].params[10], ["2026-11-16", "2026-11-16"]);
  assert.deepEqual(itemInserts[0].params[11], ["2026-11-17", "2026-11-18"]);
});

test("edge cases: concurrent /plans/active calls coalesce into one load, failed live read does not poison cache, and older plan after new save gets fresh isActive=false", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-E1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 4, pri: 1 }),
  ];
  let failWorks = false;
  let worksCalls = 0;
  const plans = new Map();
  let headId = null;

  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", resource_count: 2 })]],
    [/AS arrival_rows/, params => {
      const p = plans.get(params[0]);
      return p ? [snapshotRow(p.storedSnapshot)] : [];
    }],
    [/baseline_snapshot->'viewSnapshot' AS view_snapshot/, params => {
      const p = plans.get(params[1]);
      return p ? [{
        ...historyRow(p.header.version_no, plans.get(headId).header.version_no),
        plan_id: p.header.plan_id,
        current_plan_id: headId,
        board_card_order: p.header.board_card_order,
        view_snapshot: p.storedSnapshot,
        has_snapshot: true,
      }] : [];
    }],
    [/FROM planning\.work_plan p/, params => {
      if (!headId) return [];
      const targetId = params.length > 1 && isPlanIdLike(params[1]) ? params[1] : headId;
      const p = plans.get(targetId);
      return p ? [{
        ...historyRow(p.header.version_no, plans.get(headId).header.version_no),
        plan_id: p.header.plan_id,
        current_plan_id: headId,
        has_snapshot: true,
      }] : [];
    }],
    [/FROM planning\.work_plan\b/, params => params[0] === PLAN_METHOD && headId ? [plans.get(headId).header] : []],
    [/FROM planning\.work_plan_gate_item/, () => []],
    [/planning_summary_gate/, () => {
      worksCalls++;
      if (failWorks) throw new Error("Simulated Summary Gate outage");
      return initialRows;
    }],
    [/INSERT INTO planning\.work_plan \(/, params => {
      const snapshot = JSON.parse(params[9]);
      const header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2], note: params[7],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, has_snapshot: true,
      };
      plans.set(params[0], { header, storedSnapshot: snapshot.viewSnapshot });
      headId = params[0];
      return [];
    }],
  ]);
  // Add small async delay on works query so concurrent requests overlap in flight.
  const origQuery = pool.query;
  pool.query = async (sql, params) => {
    if (/planning_summary_gate/.test(sql) && !failWorks) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return origQuery(sql, params);
  };
  pool.connect = async () => ({ query: pool.query, release() {} });
  const isPlanIdLike = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

  await withApi(pool, async (api) => {
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [] } })).status, 200);
    const v1Id = headId;

    // 1) Failed live query returns 503 and does NOT poison cache on retry.
    failWorks = true;
    assert.equal((await api("/plans/active?live=true&compact=true")).status, 503);
    failWorks = false;

    // 2) 5 concurrent requests coalesce into 1 Summary Gate query (SHARED).
    const beforeBurst = worksCalls;
    const burst = await Promise.all(Array.from({ length: 5 }, () => api("/plans/active?live=true&compact=true")));
    assert.ok(burst.every(res => res.status === 200));
    assert.equal(worksCalls - beforeBurst, 1, "concurrent /plans/active requests must share one live load");
    assert.ok(burst.some(res => res.headers.get("x-in-gate-cache") === "SHARED"));

    // 3) Saving v2 invalidates cache; reading v1 live reports isActive=false and /plans/active returns v2.
    assert.equal((await api("/plan", { method: "POST", body: { baseVersion: 1, moves: [] } })).status, 200);
    const v2Id = headId;
    assert.notEqual(v2Id, v1Id);

    const activeV2 = await api("/plans/active?live=true&compact=true");
    assert.equal(activeV2.status, 200);
    assert.equal(activeV2.headers.get("x-in-gate-cache"), "MISS");
    const v2Data = (await activeV2.json()).data;
    assert.equal(v2Data.plan.planId, v2Id);
    assert.equal(v2Data.plan.version, 2);
    assert.equal(v2Data.plan.isActive, true);

    const olderV1 = await api(`/plans/${v1Id}?live=true&compact=true`);
    assert.equal(olderV1.status, 200);
    const v1Data = (await olderV1.json()).data;
    assert.equal(v1Data.plan.planId, v1Id);
    assert.equal(v1Data.plan.isActive, false, "older version must report isActive=false even if previously cached as active");
  });
});

test("edge case: GET /plans/active returns snapshot=null cleanly when active plan predates snapshots", async () => {
  const pool = fakePool([
    [/FROM planning\.work_plan p/, () => [{
      ...historyRow(1, 1),
      has_snapshot: false,
      board_card_order: [],
      view_snapshot: null,
    }]],
    [/FROM planning\.work_plan_gate_item/, () => []],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/plans/active?live=true&compact=true");
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.plan.version, 1);
    assert.equal(data.plan.hasSnapshot, false);
    assert.equal(data.snapshot, null);
  });
});

test("edge case: buildGateItemColumns sanitizes null/invalid source_qty and empty dueDate without breaking bulk UNNEST insert", async () => {
  const rowNeed = work({ lot_no: null, item: null, status: "need wip", gate_state: "need_wip", qty: 0, due_date: "2026-11-25" });
  const move = { workKey: arrivalWorkKey(rowNeed), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.work_plan\b/, []],
    [/FROM planning\.planning_summary_gate/, [rowNeed]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [move] } });
    assert.equal(res.status, 200);
  });
  const itemInsert = pool.log.find((entry) => entry.sql.startsWith("INSERT INTO planning.work_plan_gate_item"));
  assert.ok(itemInsert);
  assert.deepEqual(itemInsert.params[5], [null]);
  assert.deepEqual(itemInsert.params[6], [null]);
  assert.deepEqual(itemInsert.params[9], [0]);
});

test("saved capacity covers cards outside the 28-day window and live active plan reflects PUT /capacity changes", async () => {
  const pastRow = work({ lot_no: "L-PAST", gate_name: "FADL", arrive_by: "2026-11-02", must_out: "2026-11-04" });
  const futureRow = work({ lot_no: "L-FUTURE", gate_name: "FADL", arrive_by: "2026-12-15", must_out: "2026-12-17" });
  let settings = [
    row({ setting_id: "s1", gate_name: "FADL", shift_code: "day", resource_count: 2 }),
    row({ setting_id: "s2", gate_name: "FADL", shift_code: "night", resource_count: 2 }),
  ];
  let header = null;
  let storedSnapshot = null;
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => settings],
    [/UPDATE planning\.capacity_setting/, (params) => {
      settings = settings.filter((item) => item.setting_id !== params[0]);
      return [];
    }],
    [/INSERT INTO planning\.capacity_setting/, (params) => {
      settings.push({
        setting_id: params[0], gate_name: params[1], setting_kind: params[2], valid_from: params[3],
        shift_code: params[5], is_working_day: params[6], resource_count: params[7], manpower: params[8],
        regular_minutes_per_shift: params[9], ot_enabled: params[10], ot_minutes_per_shift: params[11],
        break1_enabled: params[12], break1_minutes: params[13], break2_enabled: params[14], break2_minutes: params[15],
        lunch_enabled: params[16], lunch_minutes: params[17], efficiency: params[18],
      });
      return [];
    }],
    [/AS arrival_rows/, (params) => (header && params[0] === header.plan_id ? [snapshotRow(storedSnapshot)] : [])],
    [/FROM planning\.work_plan p/, (params) => {
      if (!header) return [];
      if (params.length > 1 && params[1] !== header.plan_id) return [];
      return [{
        ...historyRow(header.version_no, header.version_no),
        plan_id: header.plan_id,
        current_plan_id: header.plan_id,
        board_card_order: header.board_card_order,
        view_snapshot: storedSnapshot,
        has_snapshot: true,
      }];
    }],
    [/FROM planning\.work_plan\b/, (params) => (params[0] === PLAN_METHOD && header ? [header] : [])],
    [/FROM planning\.work_plan_gate_item/, () => []],
    [/planning_summary_gate/, () => [pastRow, futureRow]],
    [/INSERT INTO planning\.work_plan \(/, (params) => {
      const snapshot = JSON.parse(params[9]);
      storedSnapshot = snapshot.viewSnapshot;
      header = {
        plan_id: params[0], plan_group_id: params[1], version_no: params[2], note: params[7],
        created_by: params[8], saved_at: "2026-11-12 12:00",
        board_card_order: snapshot.boardCardOrder, move_history: snapshot.moveHistory, has_snapshot: true,
      };
      return [];
    }],
  ]);

  await withApi(pool, async (api) => {
    const saveRes = await api("/plan", { method: "POST", body: { baseVersion: 0, moves: [] } });
    assert.equal(saveRes.status, 200);
    const savedView = storedSnapshot.data;
    assert.equal(savedView.days.length, 28);
    assert.equal(savedView.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 950);
    assert.equal(savedView.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 950);
    assert.equal(savedView.capacity.FADL["2026-12-15"].shifts.day.capacityMin, 950);
    assert.equal(savedView.capacity.FADL["2026-12-15"].shifts.night.capacityMin, 950);

    // Prime live cache before capacity update
    const beforeCap = await api("/plans/active?live=true&compact=true");
    assert.equal(beforeCap.status, 200);
    assert.equal((await beforeCap.json()).data.snapshot.capacity.FADL["2026-11-02"].capacityMin, 1900);

    // Update capacity: 4 MCs on Day Shift, Night Shift closed
    const capRes = await api("/capacity", {
      method: "PUT",
      body: {
        gates: [{
          gate: "FADL",
          shifts: {
            day: { ...shiftInput, mcLines: 4 },
            night: { ...shiftInput, enabled: false, mcLines: 2 },
          },
        }],
      },
    });
    assert.equal(capRes.status, 200);

    // Live active plan immediately reflects updated capacity without waiting for a new plan save
    const afterCap = await api("/plans/active?live=true&compact=true");
    assert.equal(afterCap.status, 200);
    assert.equal(afterCap.headers.get("x-in-gate-cache"), "MISS");
    const liveData = (await afterCap.json()).data;
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.day.open, true);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 1900);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.night.open, false);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 0);
    assert.equal(liveData.snapshot.capacity.FADL["2026-12-15"].capacityMin, 1900);

    // Non-live historical plan endpoint preserves original saved snapshot capacity
    const historical = (await (await api(`/plans/${header.plan_id}`)).json()).data;
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 950);
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.night.open, true);
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 950);
  });
});

const { parseLotNotePayload, NOTE_MAX_LENGTH } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingLotNotes");
const noteRow = (overrides = {}) => ({
  note: "hold for QA", revision: 1, updated_by_name: "planner", updated_at: new Date("2026-11-30T03:00:00Z"), ...overrides,
});
const lotNoteSql = (pool, verb) => pool.log.filter(entry => new RegExp(`^${verb} .*planning\.capacity_leveling_lot_note`).test(entry.sql));

test("lot note payloads trim text and reject invalid lots, oversized notes and revisions", () => {
  assert.deepEqual(parseLotNotePayload({ lotNo: " L001 ", note: "  hold for QA\n", baseRevision: 2 }),
    { lotNo: "L001", note: "hold for QA", baseRevision: 2 });
  assert.equal(parseLotNotePayload({ lotNo: "L001", note: "   ", baseRevision: 0 }).note, "");
  for (const body of [
    { lotNo: "", note: "x", baseRevision: 0 },
    { lotNo: "   ", note: "x", baseRevision: 0 },
    { lotNo: "L".repeat(101), note: "x", baseRevision: 0 },
    { lotNo: "L001", note: 5, baseRevision: 0 },
    { lotNo: "L001", note: "x".repeat(NOTE_MAX_LENGTH + 1), baseRevision: 0 },
    { lotNo: "L001", note: "x", baseRevision: -1 },
    { lotNo: "L001", note: "x", baseRevision: 1.5 },
    { lotNo: "L001", note: "x" },
  ]) assert.throws(() => parseLotNotePayload(body), ValidationError);
});

test("lot notes save immediately with the token's author and reject stale revisions", async () => {
  const pool = fakePool([
    [/INSERT INTO planning\.capacity_leveling_lot_note/, (params) => [noteRow({ note: params[1] })]],
    [/UPDATE planning\.capacity_leveling_lot_note/, (params) => (params[4] === 1 ? [noteRow({ note: params[1], revision: 2 })] : [])],
    [/DELETE FROM planning\.capacity_leveling_lot_note/, (params) => (params[1] === 3 ? [{ lot_no: params[0] }] : [])],
    [/SELECT .* FROM planning\.capacity_leveling_lot_note/, [noteRow({ note: "newer", revision: 3 })]],
  ]);
  await withApi(pool, async api => {
    const created = await api("/lot-note", { method: "PUT", body: { lotNo: " L001 ", note: " hold for QA ", baseRevision: 0, updatedBy: "forged" } });
    assert.equal(created.status, 200);
    assert.deepEqual((await created.json()).data,
      { note: "hold for QA", revision: 1, updatedBy: "planner", updatedAt: "2026-11-30T03:00:00.000Z" });
    assert.deepEqual(lotNoteSql(pool, "INSERT")[0].params, ["L001", "hold for QA", "planner", "planner"]);

    const updated = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "moved to FIN", baseRevision: 1 } });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).data.revision, 2);
    assert.deepEqual(lotNoteSql(pool, "UPDATE")[0].params, ["L001", "moved to FIN", "planner", "planner", 1]);

    const stale = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "stale edit", baseRevision: 2 } });
    assert.equal(stale.status, 409);
    const conflict = await stale.json();
    assert.equal(conflict.code, "NOTE_CONFLICT");
    assert.deepEqual({ note: conflict.data.note, revision: conflict.data.revision }, { note: "newer", revision: 3 });

    const cleared = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "  ", baseRevision: 3 } });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).data, null);
    assert.deepEqual(lotNoteSql(pool, "DELETE")[0].params, ["L001", 3]);

    const staleClear = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "", baseRevision: 1 } });
    assert.equal(staleClear.status, 409);

    const read = await api("/lot-note?lotNo=L001");
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("cache-control"), "no-store");
    assert.equal((await read.json()).data.note, "newer");
    assert.equal((await api("/lot-note")).status, 400);
    assert.equal((await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x" } })).status, 400);
  });
});

test("clearing a lot note that is already gone succeeds and missing notes read as null", async () => {
  const pool = fakePool([[/capacity_leveling_lot_note/, []]]);
  await withApi(pool, async api => {
    assert.equal((await (await api("/lot-note?lotNo=L404")).json()).data, null);
    const cleared = await api("/lot-note", { method: "PUT", body: { lotNo: "L404", note: "", baseRevision: 2 } });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).data, null);
    const blank = await api("/lot-note", { method: "PUT", body: { lotNo: "L404", note: "", baseRevision: 0 } });
    assert.equal(blank.status, 200);
    assert.equal(lotNoteSql(pool, "DELETE").length, 1);
  });
});

test("lot note writes need a planner and report a missing table as schema not ready", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    assert.equal((await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x", baseRevision: 0 } })).status, 401);
  }, { admin: false });
  assert.equal(lotNoteSql(pool, "INSERT").length, 0);

  const missing = fakePool([[/capacity_leveling_lot_note/, Object.assign(new Error("relation does not exist"), { code: "42P01" })]]);
  await withApi(missing, async api => {
    const read = await api("/lot-note?lotNo=L001");
    assert.equal(read.status, 503);
    assert.equal((await read.json()).code, "SCHEMA_NOT_READY");
    const write = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x", baseRevision: 0 } });
    assert.equal(write.status, 503);
  });
});
