// End-to-end checks of the v2 plan tables against a real PostgreSQL database.
//
// Skipped unless PLANNING_TEST_PG_URL is set. The database name must contain "test" because every
// run empties the v2 tables. Create the schema first with `python manage.py capacity_leveling_v2`
// (smartfactory). Summary Gate, capacity settings and routing are simulated; every query on the
// v2 tables, Planning In Gate queue orders and gate_output_log runs on PostgreSQL.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const PG_URL = process.env.PLANNING_TEST_PG_URL;
const skip = !PG_URL ? "PLANNING_TEST_PG_URL is not set" : false;

const TODAY = "2026-11-12";
const work = (overrides = {}) => ({
  prd_name: "PRD-A", item: "94-1", lot_no: "L001", due_date: "2026-11-25", status: "production plan", qty: 1000,
  sheets: 84, pcs_per_sheet: 12, gate_name: "FADL", gate_state: "coming", process_group: "EFPC_GEN", prd_category: "FPC",
  current_gate: "FVAC", proc_disp: "A", is_hold: false, arrive_by: "2026-11-16", must_out: "2026-11-17",
  prev_gate: "FVAC", prev_must_out: "2026-11-16", next_gate: "FIN", next_must_out: "2026-11-19",
  lead_days: 2, pri: 1, gate_order: 2, ...overrides,
});
const lotOrderId = (gate, date, lot) => JSON.stringify([gate, date, "lot", lot]);

let liveRows = [
  work({ lot_no: "L001", pri: 1 }),
  work({ lot_no: "L002", pri: 2 }),
  work({ lot_no: "L003", pri: 3 }),
  work({ lot_no: "L101", gate_name: "FVAC", arrive_by: "2026-11-17", must_out: "2026-11-18", prev_gate: null,
    next_gate: "FADL", gate_order: 1 }),
];
const FAKE_RULES = [
  [/CURRENT_DATE::text/, () => [{ today: TODAY }]],
  [/FROM planning\.capacity_setting/, () => []],
  [/planning_summary_gate/, () => liveRows],
  [/prd_routing_master/, () => []],
];
// Simulated sources are answered locally; everything else (v2 tables, transactions) goes to PostgreSQL.
const splitPool = (pg) => {
  const run = (target) => async (sql, params) => {
    const rule = FAKE_RULES.find(([pattern]) => pattern.test(sql));
    return rule ? { rows: rule[1](params) } : target.query(sql, params);
  };
  return {
    query: run(pg),
    connect: async () => {
      const client = await pg.connect();
      return { query: run(client), release: () => client.release() };
    },
  };
};

const V2_TABLES = [
  "in_gate_order_history_lot", "in_gate_order_history_card", "in_gate_order_history",
  "in_gate_order_card", "in_gate_order", "capacity_leveling_change",
  "capacity_leveling_revision_card", "capacity_leveling_revision",
  "capacity_leveling_baseline_row",
];
const OUTPUT_LOG_SQL = `CREATE TABLE IF NOT EXISTS planning.gate_output_log (
  output_id bigserial PRIMARY KEY, lot_no varchar(100) NOT NULL, prd_name varchar(150) NOT NULL,
  factory_desc varchar(100), process_group varchar(20), gate_name varchar(100) NOT NULL,
  next_gate varchar(100) NOT NULL, out_at timestamptz NOT NULL, work_date date NOT NULL, shift varchar(3) NOT NULL,
  qty_pcs numeric(28,10), qty_sheets numeric(28,10), pcs_per_sheet numeric(28,10), scan_type varchar(20) NOT NULL,
  source_process varchar(100) NOT NULL, source_seq integer NOT NULL, source_in_date timestamp NOT NULL,
  source_updated_at timestamp, source_timezone varchar(100) NOT NULL, day_start time NOT NULL,
  night_start time NOT NULL, evidence_rule varchar(40) NOT NULL, recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)`;

test("v2 tables: gates saved on their own, history, restore, In Gate order and output queries", { skip }, async (t) => {
  const { Pool } = require("pg");
  const pg = new Pool({ connectionString: PG_URL, max: 4 });
  t.after(() => pg.end());
  const dbName = (await pg.query("SELECT current_database() AS name")).rows[0].name;
  assert.match(dbName, /test/i, "refusing to empty the v2 tables of a database whose name lacks 'test'");
  await pg.query(`TRUNCATE ${V2_TABLES.map((name) => `planning.${name}`).join(", ")} RESTART IDENTITY`);
  await pg.query(OUTPUT_LOG_SQL);
  await pg.query("TRUNCATE planning.gate_output_log RESTART IDENTITY");

  const { createCapacityLevelingRouter, PLAN_METHOD } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter");
  const { createInGateOrderRouter } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateOrderRouter");
  const { createFinishedHandler } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateFinished");
  const { createMonthlyOutputRouter } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateMonthly");
  const { arrivalWorkKey } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");

  const pool = splitPool(pg);
  const app = express();
  app.use(express.json());
  const verifyPlanner = (req, _res, next) => { req.user = { username: req.get("x-user") || "planner", full_name: "Planner Name" }; next(); };
  app.use(createCapacityLevelingRouter({ pool, verifyPlanner, cacheOptions: { ttlMs: 0 },
    loadCalendar: async () => {
      const isWorking = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0;
      return { calendar: { isWorking, shiftsOpen: (date) => ({ day: isWorking(date), night: isWorking(date) }) } };
    } }));
  app.use(createInGateOrderRouter({ pool: pg, verifyPlanner }));
  app.get("/finished", createFinishedHandler({ pool: pg }));
  app.use("/output", createMonthlyOutputRouter({ pool: pg }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (url, { method = "GET", body, user } = {}) => {
    const response = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}) },
      body: body && JSON.stringify(url === "/save" ? { calculationMethod: PLAN_METHOD, ...body } : body) });
    return { status: response.status, json: await response.json() };
  };
  const load = async (query = "") => (await api(`/load?startdate=${TODAY}&stopdate=2026-11-25&refresh=true${query}`)).json.data;
  const key = (lot, gate = "FADL", arrive = "2026-11-16") => `LOT:${lot}@${arrive}`;
  const q = async (sql, params) => (await pg.query(sql, params)).rows;
  const gateSave = (gate, baseRevision, { moves = [], boardCardOrder = [], mode = "normal" } = {}) =>
    ({ gate, baseRevision, mode, moves, boardCardOrder });
  const currentRevisions = async () => (await q(`SELECT gate_name, revision_no, save_mode
    FROM planning.v_capacity_leveling_current_revision ORDER BY gate_name`)).map((r) => [r.gate_name, r.revision_no, r.save_mode]);

  // 1. The first save of FADL creates FADL r1 only; other gates keep following Summary Gate.
  assert.deepEqual((await load()).revisions, []);
  assert.equal(arrivalWorkKey(liveRows[0]), key("L001"));
  const moveL001 = { workKey: key("L001"), gate: "FADL", plannedDate: "2026-11-18" };
  let saved = await api("/save", { method: "POST", body: { note: "first", gates: [gateSave("FADL", 0, { moves: [moveL001] })] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(saved.json.data.saved, [{ gate: "FADL", revision: 1 }]);
  assert.deepEqual(await currentRevisions(), [["FADL", 1, "normal"]]);
  assert.deepEqual(await q(`SELECT captured_in_revision_no, reason, row_count, used_by_revisions
    FROM planning.v_capacity_leveling_baseline WHERE gate_name = 'FADL'`),
    [{ captured_in_revision_no: 1, reason: "first_save", row_count: 3, used_by_revisions: "r1" }]);
  const firstCards = await q(`SELECT lot_no, to_char(planned_date, 'YYYY-MM-DD') AS planned_date, shift_days, is_moved
    FROM planning.capacity_leveling_revision_card WHERE gate_name = 'FADL' ORDER BY lot_no`);
  assert.deepEqual(firstCards.map((c) => [c.lot_no, c.planned_date, c.shift_days, c.is_moved]),
    [["L001", "2026-11-18", 2, true], ["L002", "2026-11-16", 0, false], ["L003", "2026-11-16", 0, false]]);
  assert.deepEqual(await q("SELECT saved_by, saved_by_name, note FROM planning.capacity_leveling_revision WHERE gate_name = 'FADL'"),
    [{ saved_by: "planner", saved_by_name: "Planner Name", note: "first" }]);

  // 2. Reload: locked rows, moves and history come back in the previous API shape.
  let data = await load();
  assert.deepEqual(data.revisions.map((r) => [r.gate, r.revision, r.savedByName]), [["FADL", 1, "Planner Name"]]);
  const l001 = data.cards.find((card) => card.lotNo === "L001");
  assert.deepEqual([l001.plannedDate, l001.moved, l001.moveHistory[0].kind, l001.moveHistory[0].changedBy, l001.moveHistory[0].revision],
    ["2026-11-18", true, "date", "planner", 1]);
  assert.ok(data.arrivalRows.filter((row) => row.gate_name === "FADL").every((row) => row.card_key && row.saved_gate_state));

  // 3. Alice reorders FADL; Bob, who loaded the board before, saves FVAC. Different gates never conflict.
  const order16 = { gate: "FADL", date: "2026-11-16", cardIds: [lotOrderId("FADL", "2026-11-16", "L003"), lotOrderId("FADL", "2026-11-16", "L002")] };
  saved = await api("/save", { user: "alice", method: "POST", body: { gates: [gateSave("FADL", 1, { moves: [moveL001], boardCardOrder: [order16] })] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const moveL101 = { workKey: "LOT:L101@2026-11-17", gate: "FVAC", plannedDate: "2026-11-19" };
  saved = await api("/save", { user: "bob", method: "POST", body: { gates: [gateSave("FVAC", 0, { moves: [moveL101] })] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(await currentRevisions(), [["FADL", 2, "normal"], ["FVAC", 1, "normal"]]);
  data = await load();
  assert.deepEqual(data.boardCardOrder, [order16]);
  assert.equal(data.cards.find((card) => card.lotNo === "L101").plannedDate, "2026-11-19");
  const reordered = data.cards.find((card) => card.lotNo === "L003");
  assert.deepEqual([reordered.moveHistory[0].kind, reordered.moveHistory[0].fromPosition, reordered.moveHistory[0].toPosition,
    reordered.moveHistory[0].changedBy, reordered.moveHistory[0].revision], ["reorder", 2, 1, "alice", 2]);

  // 4. Carol, still on FADL r1, changes FADL: rejected without writing anything.
  const before = (await q("SELECT COUNT(*)::int AS n FROM planning.capacity_leveling_revision"))[0].n;
  saved = await api("/save", { method: "POST", body: { gates: [gateSave("FADL", 1, {
    moves: [moveL001, { workKey: key("L002"), gate: "FADL", plannedDate: "2026-11-17" }] })] } });
  assert.equal(saved.status, 409);
  assert.deepEqual([saved.json.code, saved.json.gates], ["GATE_REVISION_CONFLICT", ["FADL"]]);
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM planning.capacity_leveling_revision"))[0].n, before);

  // 5. Saving FADL without changes keeps it on r2.
  saved = await api("/save", { method: "POST", body: { gates: [gateSave("FADL", 2, { moves: [moveL001], boardCardOrder: [order16] })] } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.data, { saved: [], unchanged: ["FADL"], passedKept: [] });
  assert.equal((await q("SELECT COUNT(*)::int AS n FROM planning.capacity_leveling_revision"))[0].n, before);

  // 6. Gate history, an older revision's saved view, the floor's current plan and restore.
  const history = (await api("/gates/FADL/revisions")).json.data.revisions;
  assert.deepEqual(history.map((r) => [r.revision, r.isCurrent, r.hasSnapshot]), [[2, true, true], [1, false, true]]);
  const r1 = (await api("/gates/FADL/revisions/1")).json.data;
  assert.deepEqual(r1.moves.map((m) => [m.workKey, m.plannedDate]), [[key("L001"), "2026-11-18"]]);
  assert.ok(r1.snapshot.cards.every((card) => card.gate === "FADL") && r1.snapshot.revisions[0].revision === 1);
  const floor = await api("/current?compact=true");
  assert.equal(floor.status, 200, JSON.stringify(floor.json));
  assert.deepEqual(floor.json.data.revisions.map((r) => [r.gate, r.revision]), [["FADL", 2], ["FVAC", 1]]);
  const restored = await api("/gates/FADL/revisions/1/restore", { method: "POST", body: { baseRevision: 2 } });
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
  assert.deepEqual(await q(`SELECT revision_no, save_mode, restored_from_revision_no, baseline_revision_no, note
    FROM planning.capacity_leveling_revision WHERE gate_name = 'FADL' AND revision_no = 3`),
  [{ revision_no: 3, save_mode: "restore", restored_from_revision_no: 1, baseline_revision_no: 1, note: "Restored from FADL Version 1" }]);
  assert.deepEqual((await load()).boardCardOrder, []);

  // 7. Update Lots on FADL: a new lot arrives; the sync save takes a new FADL baseline and keeps the moves.
  liveRows = [...liveRows, work({ lot_no: "L004", pri: 4 })];
  data = await load("&sync=FADL");
  assert.ok(data.cards.some((card) => card.lotNo === "L004"));
  saved = await api("/save", { method: "POST", body: { gates: [gateSave("FADL", 3, { mode: "sync", moves: [moveL001], boardCardOrder: [order16] })] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(await q(`SELECT captured_in_revision_no, reason, row_count, used_by_revisions
    FROM planning.v_capacity_leveling_baseline WHERE gate_name = 'FADL' ORDER BY captured_in_revision_no`),
    [{ captured_in_revision_no: 1, reason: "first_save", row_count: 3, used_by_revisions: "r1, r2, r3" },
      { captured_in_revision_no: 4, reason: "sync", row_count: 4, used_by_revisions: "r4" }]);
  // Each revision names the revision whose baseline rows it uses.
  assert.deepEqual(await q(`SELECT gate_name, revision_no, baseline_revision_no, save_mode FROM planning.capacity_leveling_revision
    ORDER BY gate_name, revision_no`),
  [{ gate_name: "FADL", revision_no: 1, baseline_revision_no: 1, save_mode: "normal" }, { gate_name: "FADL", revision_no: 2, baseline_revision_no: 1, save_mode: "normal" },
    { gate_name: "FADL", revision_no: 3, baseline_revision_no: 1, save_mode: "restore" }, { gate_name: "FADL", revision_no: 4, baseline_revision_no: 4, save_mode: "sync" },
    { gate_name: "FVAC", revision_no: 1, baseline_revision_no: 1, save_mode: "normal" }]);
  assert.deepEqual(await q(`SELECT revision_no, COUNT(*)::int AS n FROM planning.capacity_leveling_baseline_row
    WHERE gate_name = 'FADL' GROUP BY revision_no ORDER BY revision_no`), [{ revision_no: 1, n: 3 }, { revision_no: 4, n: 4 }]);
  const current = await q(`SELECT lot_no, to_char(planned_date, 'YYYY-MM-DD') AS planned_date, manual_position, revision_no
    FROM planning.v_capacity_leveling_current_board WHERE gate_name = 'FADL' ORDER BY planned_date, manual_position NULLS LAST, lot_no`);
  assert.deepEqual(current.map((c) => [c.lot_no, c.planned_date, c.manual_position, c.revision_no]),
    [["L003", "2026-11-16", 1, 4], ["L002", "2026-11-16", 2, 4], ["L004", "2026-11-16", null, 4], ["L001", "2026-11-18", null, 4]]);
  const lotHistory = await q(`SELECT change_type, revision_no, saved_by_name FROM planning.v_capacity_leveling_lot_history WHERE lot_no = 'L001'`);
  assert.deepEqual(lotHistory, [{ change_type: "date", revision_no: 1, saved_by_name: "Planner Name" }]);

  // 8. Planning In Gate queue order points to the gate's revision.
  const planRevision = 4;
  const ids = ["L003", "L002", "L004"].map((lot) => lotOrderId("FADL", "2026-11-16", lot));
  const reorderedIds = [ids[2], ids[0], ids[1]];
  let order = await api("/order", { method: "PUT", body: { gate: "FADL", date: "2026-11-16", planRevision,
    baseRevision: 0, cardIds: reorderedIds, cardIdsBefore: ids, pushedOutLots: ["L002"] } });
  assert.equal(order.status, 200, JSON.stringify(order.json));
  assert.deepEqual([order.json.data.order.cardIds, order.json.data.order.planRevision], [reorderedIds, planRevision]);
  const listed = (await api("/order?gate=FADL&date=2026-11-16")).json.data.orders;
  assert.deepEqual(listed.map((o) => [o.cardIds, o.revision, o.planRevision]), [[reorderedIds, 1, planRevision]]);
  const orderHistory = (await api("/order/history?gate=FADL&date=2026-11-16")).json.data.entries;
  assert.deepEqual([orderHistory[0].pushedOut, orderHistory[0].nowFit, orderHistory[0].planRevision, orderHistory[0].moves[0].lotId,
    orderHistory[0].moves[0].from, orderHistory[0].moves[0].to], [["L002"], [], planRevision, "L004", 3, 1]);
  assert.deepEqual(await q(`SELECT list_type, COUNT(*)::int AS n FROM planning.in_gate_order_history_card GROUP BY 1 ORDER BY 1`),
    [{ list_type: "after", n: 3 }, { list_type: "before", n: 3 }]);
  order = await api("/order", { method: "PUT", body: { gate: "FADL", date: "2026-11-16", planRevision,
    baseRevision: 1, cardIds: ids, resetToPlan: true } });
  assert.equal(order.status, 200, JSON.stringify(order.json));
  assert.equal(order.json.data.historyEntry.reason, "Reset to FADL Version 4");
  assert.deepEqual((await api("/order?gate=FADL&date=2026-11-16")).json.data.orders[0].cardIds, []);
  assert.equal((await api("/order", { method: "PUT", body: { gate: "FADL", date: "2026-11-16", planRevision: 99,
    baseRevision: 2, cardIds: ids } })).status, 404);

  // 9. Finished and monthly output follow each gate's current revision (or the plan as of a day).
  await pg.query(`INSERT INTO planning.gate_output_log (lot_no, prd_name, process_group, gate_name, next_gate, out_at, work_date, shift,
      qty_pcs, qty_sheets, scan_type, source_process, source_seq, source_in_date, source_timezone, day_start, night_start, evidence_rule, recorded_at)
    VALUES ('L004', 'PRD-A', 'EFPC_GEN', 'FADL', 'FIN', '2026-11-20T03:00:00Z', '2026-11-20', 'D/S', 10, 1, 'SCAN IN', 'X', 1,
      '2026-11-20 10:00:00', 'Asia/Bangkok', '08:00', '20:00', 'wip_history_plan_v1', '2026-11-20T03:00:00Z')`);
  const finished = await api("/finished?date=2026-11-16");
  assert.equal(finished.status, 200, JSON.stringify(finished.json));
  assert.deepEqual(finished.json.data.rows.map((row) => row.lotNo), ["L004"]);
  const month = await api("/output/month?month=2026-11&plan=current");
  assert.equal(month.status, 200, JSON.stringify(month.json));
  assert.deepEqual(month.json.data.rows.map((row) => [row.gate, row.lots]), [["FADL", 1]]);
  const beforeAnySave = await api("/output/month?month=2026-11&plan=2020-01-01");
  assert.equal(beforeAnySave.status, 200, JSON.stringify(beforeAnySave.json));
  assert.deepEqual(beforeAnySave.json.data.rows, []);
});
