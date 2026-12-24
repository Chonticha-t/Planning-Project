// AT-FIN's line plan: the backend Save check (mpLines.js) and the board (frontend mpLines.ts) must agree.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const { pathToFileURL } = require("node:url");
const base = "../routes/10.17.87.244/Planning System/Capacity Leveling";
const { DEFAULT_SHIFT, dayCapacity, buildArrivalCards, arrivalWorkKey } = require(`${base}/capacityLeveling`);
const { createCapacityLevelingRouter, PLAN_METHOD } = require(`${base}/capacityLevelingRouter`);
const { createPlanStore, createMemoryPlanQueries } = require(`${base}/capacityLevelingStore`);
const { mpShifts, planMpLines, boardDays, inOrder, worseMpDays } = require(`${base}/mpLines`);

const utils = path.join(__dirname, "../../Frontend-planning/src/pages/Capacity_Leveling/utils");
const frontend = (name) => import(pathToFileURL(path.join(utils, name)).href);
const GATE = "AT-FIN";
const TODAY = "2026-11-12";
const DAY = "2026-11-16";

// A repeatable random sequence, so a failure can be run again.
const randomFrom = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const shift = (overrides = {}) => ({ ...DEFAULT_SHIFT, mcLines: 1, specialDays: {}, ...overrides });
const gateConfig = (day, night = day) => ({ gate: GATE, group: "FPC", shifts: { day: shift(day), night: shift(night) } });

test("backend and board lay the same lots on the same lines, for random days", async () => {
  const front = await frontend("mpLines.ts");
  const random = randomFrom(7);
  const pick = (list) => list[Math.floor(random() * list.length)];
  let withOver = 0;
  for (let round = 0; round < 400; round += 1) {
    const one = () => ({ mcLines: pick([1, 2, 3, 4]), manpower: pick([null, 4, 6, 8, 12]), otEnabled: random() < 0.3, enabled: random() < 0.9, efficiency: pick([1, 1, 0.9]) });
    const day = dayCapacity(gateConfig(one(), one()), DAY, true);
    const lots = Array.from({ length: Math.floor(random() * 25) }, (_, index) => ({
      id: `L${index}`, loadMin: Math.round((random() < 0.1 ? 440 + random() * 220 : 10 + random() * 200) * 100) / 100,
      mp: pick([1, 2, 3, 4, 6, 7]), night: random() < 0.15,
    }));
    const back = planMpLines(GATE, lots, mpShifts(GATE, day));
    const board = front.planMpLines(GATE, lots, front.mpShifts(GATE, day));
    assert.deepEqual([[...back.placed], back.overLots, back.overMin], [[...board.placed], board.overLots, board.overMin], `round ${round}`);
    if (back.overLots) withOver += 1;
  }
  // OT on some of the lines, today's lines and people included.
  let withSomeOt = 0;
  let withGroups = 0;
  for (let round = 0; round < 600; round += 1) {
    // Half of the OT days give the lines to MP groups, the others leave them to the plan.
    const groups = (lines) => {
      const byMp = {};
      for (let index = 0; index < lines; index += 1) { const mp = pick([1, 2, 3, 4]); byMp[mp] = (byMp[mp] ?? 0) + 1; }
      return byMp;
    };
    const ot = (lines) => ({ specialDays: { [DAY]: "ot" }, specialOtLines: { [DAY]: lines }, ...(random() < 0.5 ? { specialOtMp: { [DAY]: groups(lines) } } : {}) });
    const one = () => ({ mcLines: pick([2, 3, 4]), manpower: pick([null, 6, 8, 12]), efficiency: pick([1, 1, 0.9]),
      ...(random() < 0.7 ? ot(pick([1, 1, 2, 5])) : {}) });
    const day = dayCapacity(gateConfig(one(), one()), DAY, true);
    const lots = Array.from({ length: Math.floor(random() * 25) }, (_, index) => ({
      id: `L${index}`, loadMin: Math.round((random() < 0.2 ? 440 + random() * 200 : 10 + random() * 250) * 100) / 100,
      mp: pick([1, 2, 3, 4]), night: random() < 0.15,
    }));
    const back = planMpLines(GATE, lots, mpShifts(GATE, day));
    const board = front.planMpLines(GATE, lots, front.mpShifts(GATE, day));
    assert.deepEqual([[...back.placed], back.overLots, back.overMin], [[...board.placed], board.overLots, board.overMin], `some OT, round ${round}`);
    assert.equal(back.placed.size + board.over.length, lots.length);
    for (const code of ["day", "night"]) {
      const plan = board.shifts[code];
      const ot = plan.lineList.filter((line) => line.ot);
      assert.ok(ot.length <= (plan.otLines ?? 0), "no more OT lines than opened");
      if (plan.otMp) {
        for (const { mp } of ot) assert.ok(ot.filter((line) => line.mp === mp).length <= (plan.otMp[mp] ?? 0), "a group has only the OT lines it was given");
        if (ot.length) withGroups += 1;
      }
      for (const line of plan.lineList) assert.ok(line.usedMin <= front.mpLineMin(plan, line) + 0.01, "no line runs past its own time");
      if (ot.length) withSomeOt += 1;
    }
  }
  assert.ok(withSomeOt > 50 && withGroups > 50, "the random days use the OT lines, given to groups or not");
  assert.ok(withOver > 50 && withOver < 400, "the random days cover both days that fit and days that do not");
});

const work = (overrides = {}) => ({
  prd_name: "PRD-A", item: "94-1", lot_no: "L001", due_date: "2026-11-25", status: "production plan", qty: 1000,
  sheets: 84, gate_name: GATE, gate_state: "coming", process_group: "EFPC_AUTO", prd_category: "FPC",
  current_gate: "AT-FADL", proc_disp: "A", is_hold: false, arrive_by: DAY, must_out: "2026-11-17",
  prev_gate: "AT-FADL", prev_must_out: "2026-11-15", next_gate: "W/H", next_must_out: "2026-11-19",
  lead_days: 2, pri: 1, rem_proc_in_gate: 1, ...overrides,
});
const orderId = (lotNo, date = DAY, gate = GATE) => JSON.stringify([gate, date, "lot", lotNo]);

test("backend and board put the day's cards in the same order, saved order and lots that reached the gate included", async () => {
  const [{ buildBoardLots, toLotItem }, { applyBoardCardOrder }] =
    await Promise.all([frontend("levelingCalculations.ts"), frontend("boardCardOrder.ts")]);
  const random = randomFrom(11);
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let round = 0; round < 150; round += 1) {
    const rows = Array.from({ length: 12 }, (_, index) => {
      const state = pick(["in_gate", "coming", "coming"]);
      return work({
        lot_no: `L${String(index).padStart(3, "0")}`, pri: pick([1, 2, 3, null]), rem_proc_in_gate: pick([1, 2, 3, null]),
        gate_state: state, current_gate: state === "in_gate" ? GATE : "AT-FADL", proc_disp: pick(["A", GATE]),
        ...(random() < 0.5 ? { saved_gate_state: pick(["in_gate", "coming"]), saved_pri: pick([1, 2, 3]) } : {}),
        route_runtime_hr: 1, route_mp: pick([2, 4]),
      });
    });
    const { cards } = buildArrivalCards(rows, [], TODAY);
    const lots = cards.map(toLotItem);
    const arrivalRows = cards.flatMap((card) => (card.allocations ?? []).map((row) => ({ ...row, workKey: card.workKey })));
    const board = buildBoardLots({ arrivalRows, gates: [{ gate: GATE, group: "FPC", capacity: true }] }, lots);
    const back = boardDays(cards).get(DAY);
    assert.deepEqual(back.map((entry) => entry.id), board.map((lot) => lot.id), `default order, round ${round}`);

    const cardIds = back.map((entry) => entry.id).filter(() => random() < 0.8).sort(() => random() - 0.5);
    const group = new Map([[JSON.stringify([GATE, DAY]), cardIds]]);
    for (const manual of [false, true]) {
      const keys = manual ? new Set(group.keys()) : new Set();
      assert.deepEqual(inOrder(back, cardIds, manual).map((entry) => entry.id),
        applyBoardCardOrder(board, group, keys).map((lot) => lot.id), `saved order, round ${round}, manual ${manual}`);
    }
  }
});

// One line, 4 people, 445 minutes a shift: each 300-minute lot fills a line, so a day holds one lot in D/S and one in N/S.
const lot = (lotNo, date, overrides = {}) => work({ lot_no: lotNo, arrive_by: date, must_out: "2026-11-27", next_must_out: "2026-11-30", due_date: "2026-12-10", ...overrides });
const LOAD_HR = { "PRD-A": 20, "PRD-LONG": 60 }; // ÷ MP 4 → 300 and 900 line-minutes
const capacityRows = ["day", "night"].flatMap((shift_code) => [GATE, "FADL"].map((gate_name) => ({
  gate_name, shift_code, is_open: true, mc: 1, manpower: 4, shift_minutes: 540, ot_on: false, ot_minutes: 150,
  break1_on: true, break1_minutes: 10, break2_on: true, break2_minutes: 10, lunch_on: true, lunch_minutes: 45, efficiency: 1,
})));

async function withApi(rows, run) {
  const state = { rows };
  const queries = createMemoryPlanQueries();
  const query = async (sql) => {
    if (sql === "BEGIN") queries.begin();
    if (sql === "ROLLBACK") queries.rollback();
    if (/CURRENT_DATE::text/.test(sql)) return { rows: [{ today: TODAY }] };
    if (/capacity_setting/.test(sql)) return { rows: capacityRows };
    if (/prd_routing_master/.test(sql) && /runtime_per_hr/.test(sql)) {
      return { rows: Object.entries(LOAD_HR).flatMap(([prd_name, runtime_per_hr]) =>
        [GATE, "FADL"].map((gate_name) => ({ prd_name, gate_name, runtime_per_hr, pcs_lot: 1000, mp: 4 }))) };
    }
    if (/planning_summary_gate/.test(sql)) return { rows: state.rows };
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const open = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0;
  const app = express();
  app.use(express.json());
  app.use(createCapacityLevelingRouter({
    pool, planStore: createPlanStore(queries), logLoadPerformance: () => {},
    verifyPlanner: (req, res, next) => { req.user = { username: "planner" }; next(); },
    loadCalendar: async () => ({ calendar: { isWorking: open, shiftsOpen: (date) => ({ day: open(date), night: open(date) }) } }),
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const save = async ({ gate = GATE, base: baseRevision = 0, mode = "normal", moves = [], boardCardOrder = [] }) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/save`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ calculationMethod: PLAN_METHOD, gates: [{ gate, baseRevision, mode, moves, boardCardOrder }] }),
    });
    return { status: response.status, body: await response.json() };
  };
  try { await run(save, state, queries.tables); } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const move = (row, plannedDate) => ({ workKey: arrivalWorkKey(row), gate: row.gate_name, plannedDate });

test("a move that puts more work over AT-FIN's lines is refused with 409 and writes nothing", async () => {
  const rows = [lot("L1", DAY), lot("L2", DAY), lot("L3", "2026-11-17")];
  await withApi(rows, async (save, state, tables) => {
    const refused = await save({ moves: [move(rows[2], DAY)] });
    assert.deepEqual([refused.status, refused.body.code], [409, "GATE_OVER_CAPACITY"]);
    assert.deepEqual(refused.body.days, [{ gate: GATE, date: DAY, overLots: 1, overMin: 300, overLotsBefore: 0 }]);
    assert.match(refused.body.message, /AT-FIN was not saved.*16\/11 \(1 lot over\).*Open OT/);
    assert.equal(tables.revisions.length, 0);
    // A day with room takes it.
    assert.equal((await save({ moves: [move(rows[2], "2026-11-18")] })).status, 200);
  });
});

test("a day that is already over can be saved while the planner does not make it worse", async () => {
  const rows = [lot("L1", DAY), lot("L2", DAY), lot("L3", DAY), lot("L4", DAY), lot("L5", "2026-11-17")];
  await withApi(rows, async (save) => {
    assert.equal((await save({ moves: [move(rows[3], "2026-11-18")] })).status, 200, "one of the two over lots moves away");
    const worse = await save({ base: 1, moves: [move(rows[3], "2026-11-18"), move(rows[4], DAY)] });
    assert.deepEqual([worse.status, worse.body.days?.[0].overLots, worse.body.days?.[0].overLotsBefore], [409, 2, 1]);
    assert.equal((await save({ base: 1, moves: [move(rows[3], "2026-11-19")] })).status, 200, "other days still save");
  });
});

test("forcing lots into N/S is a change of the planner, and is refused when N/S cannot take them", async () => {
  const rows = [lot("L1", DAY), lot("L2", DAY)];
  const ids = rows.map((item) => orderId(item.lot_no));
  await withApi(rows, async (save) => {
    const both = await save({ boardCardOrder: [{ gate: GATE, date: DAY, cardIds: ids, nightCardIds: ids }] });
    assert.deepEqual([both.status, both.body.days?.[0].overLots], [409, 1]);
    assert.equal((await save({ boardCardOrder: [{ gate: GATE, date: DAY, cardIds: ids, nightCardIds: [ids[1]] }] })).status, 200);
  });
});

test("reset and sync never stop on work Summary Gate brings in, but the planner's own moves still count", async () => {
  await withApi([lot("L1", DAY)], async (save, state) => {
    assert.equal((await save({ moves: [move(state.rows[0], "2026-11-17")] })).status, 200);
    state.rows = [lot("L1", DAY), lot("L2", DAY), lot("L3", DAY), lot("L4", DAY), lot("L5", "2026-11-17")];
    const worse = await save({ base: 1, mode: "reset", moves: [move(state.rows[4], DAY)] });
    assert.deepEqual([worse.status, worse.body.code], [409, "GATE_OVER_CAPACITY"]);
    const synced = await save({ base: 1, mode: "sync", moves: [move(state.rows[0], "2026-11-17")] });
    assert.equal(synced.status, 200, JSON.stringify(synced.body));
    const reset = await save({ base: 2, mode: "reset" });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
  });
});

test("lots longer than a shift with OT only warn, and other gates save as before", async () => {
  const long = lot("L9", "2026-11-17", { prd_name: "PRD-LONG" });
  await withApi([long], async (save) => assert.equal((await save({ moves: [move(long, DAY)] })).status, 200));
  const fadl = ["L1", "L2", "L3", "L4"].map((lotNo, index) => lot(lotNo, index ? DAY : "2026-11-17", { gate_name: "FADL", process_group: "EFPC_GEN" }));
  await withApi(fadl, async (save) => assert.equal((await save({ gate: "FADL", moves: [move(fadl[0], DAY)] })).status, 200));
});

test("a day the planner did not touch is not checked, even when its lots changed state since the load", () => {
  const cards = (state) => buildArrivalCards(["L1", "L2", "L3"].map((lotNo) =>
    lot(lotNo, DAY, { gate_state: state, route_mp: 4 })), [], TODAY).cards.map((card) => ({ ...card, loadMin: 300 }));
  const capacityOf = () => dayCapacity(gateConfig({ manpower: 4 }), DAY, true);
  const same = { cards: cards("coming"), order: [] };
  assert.deepEqual(worseMpDays(GATE, same, same, TODAY, capacityOf), []);
  const past = { cards: [], order: [] };
  assert.equal(worseMpDays(GATE, past, same, TODAY, capacityOf).length, 1);
  assert.deepEqual(worseMpDays(GATE, past, same, "2026-11-17", capacityOf), [], "days before today are not checked");
});
