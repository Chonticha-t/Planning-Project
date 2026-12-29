const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  createInGateOrderRouter,
  parseSaveOrderPayload,
  reconcileBeforeOrder,
  computePositionMoves,
  computePinChanges,
  inferItemMeta,
} = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateOrderRouter");

// FVAC's saved Capacity Leveling revisions the queues are ordered from.
const PLAN_R10 = 10;
const PLAN_R11 = 11;
const CARD_A = JSON.stringify(["FVAC", "2026-11-23", "lot", "LOT-A"]);
const CARD_B = JSON.stringify(["FVAC", "2026-11-23", "lot", "LOT-B"]);
const CARD_C = JSON.stringify(["FVAC", "2026-11-23", "need", "NEED|PROD-C|2026-11-30"]);
const CARD_D = JSON.stringify(["FVAC", "2026-11-23", "lot", "LOT-D"]);

test("parseSaveOrderPayload rejects malformed gates, dates, plan revisions, duplicates and control characters", () => {
  const valid = {
    gate: "FVAC",
    date: "2026-11-23",
    planRevision: PLAN_R10,
    baseRevision: 0,
    cardIdsBefore: [CARD_A, CARD_B],
    cardIds: [CARD_B, CARD_A],
    reason: "Priority customer",
  };
  assert.equal(parseSaveOrderPayload(valid).gate, "FVAC");

  for (const bad of [
    { ...valid, gate: "FFPC" },
    { ...valid, date: "2026-02-30" },
    { ...valid, planRevision: 0 },
    { ...valid, planRevision: "10" },
    { ...valid, planRevision: undefined },
    { ...valid, baseRevision: -1 },
    { ...valid, cardIds: [] },
    { ...valid, cardIds: [CARD_A, CARD_A] },
    { ...valid, cardIds: ["\n"] },
    { ...valid, items: [{ cardId: CARD_A, itemKind: "unknown" }] },
    { ...valid, reason: "x".repeat(501) },
  ]) {
    assert.throws(() => parseSaveOrderPayload(bad));
  }
});

test("Option A reconciliation preserves prior saved order across plan versions and computes exact moves", () => {
  // FVAC r10 saved order: [A, B, C]. FVAC r11 removed B and added D at the end: before=[A, C, D].
  // Planner moves D to #1: after=[D, A, C].
  const before = reconcileBeforeOrder([CARD_A, CARD_B, CARD_C], [CARD_A, CARD_C, CARD_D], [CARD_D, CARD_A, CARD_C]);
  assert.deepEqual(before, [CARD_A, CARD_C, CARD_D]);

  const items = new Map([
    [CARD_A, { cardId: CARD_A, lotNo: "LOT-A", prdName: "PROD-A", itemKind: "lot" }],
    [CARD_C, { cardId: CARD_C, lotNo: null, prdName: "PROD-C", itemKind: "need" }],
    [CARD_D, { cardId: CARD_D, lotNo: "LOT-D", prdName: "PROD-D", itemKind: "lot" }],
  ]);
  const moves = computePositionMoves(before, [CARD_D, CARD_A, CARD_C], items);
  assert.deepEqual(
    moves.map((m) => [m.lotNo, m.itemKind, m.fromPosition, m.toPosition, m.direction]),
    [
      ["LOT-D", "lot", 3, 1, "up"],
      ["LOT-A", "lot", 1, 2, "down"],
      [null, "need", 2, 3, "down"],
    ]
  );

  // Identical order produces no moves.
  assert.deepEqual(computePositionMoves([CARD_A, CARD_B], [CARD_A, CARD_B], items), []);

  // Inactive (passedGate / finished) cards are kept in saved card_ids but excluded from 1-based active queue positions.
  const activeMoves = computePositionMoves(
    [CARD_A, CARD_B, CARD_C, CARD_D],
    [CARD_A, CARD_B, CARD_D, CARD_C],
    items,
    [CARD_A, CARD_B],
  );
  assert.deepEqual(
    activeMoves.map((m) => [m.cardId, m.fromPosition, m.toPosition]),
    [
      [CARD_D, 2, 1],
      [CARD_C, 1, 2],
    ]
  );
});

test("inferItemMeta extracts lot and need metadata from board card IDs safely", () => {
  assert.deepEqual(inferItemMeta(CARD_A), { cardId: CARD_A, lotNo: "LOT-A", prdName: null, itemKind: "lot" });
  assert.deepEqual(inferItemMeta(CARD_C), { cardId: CARD_C, lotNo: null, prdName: null, itemKind: "need" });
  assert.deepEqual(inferItemMeta("plain-id"), { cardId: "plain-id", lotNo: null, prdName: null, itemKind: "lot" });
});

// Same rule as the view planning.v_in_gate_order_move: pair each card's before/after position,
// count only active cards when any active card moved, otherwise count every card.
function viewMoves(state, historyId) {
  const ranked = (listType) => {
    const cards = state.historyCards.filter((c) => c.history_id === historyId && c.list_type === listType)
      .sort((a, b) => a.queue_position - b.queue_position);
    let activeRank = 0;
    return new Map(cards.map((c) => [c.card_id, { ...c, all: c.queue_position, active: c.is_active ? ++activeRank : null }]));
  };
  const before = ranked("before");
  const pairs = [...ranked("after").values()].filter((a) => before.has(a.card_id))
    .map((a) => ({ a, b: before.get(a.card_id) }));
  const activeMoved = pairs.some(({ a, b }) => a.active !== null && b.active !== null && a.active !== b.active);
  return pairs.map(({ a, b }) => ({
    history_id: historyId, card_id: a.card_id, card_kind: a.card_kind, lot_no: a.lot_no, prd_name: a.prd_name,
    from_position: activeMoved ? b.active : b.all, to_position: activeMoved ? a.active : a.all,
  })).filter((m) => m.from_position !== null && m.to_position !== null && m.from_position !== m.to_position);
}

// In-memory stand-in for the v2 tables: in_gate_order (+ _card, _history, _history_card, _history_lot; moves come from the view)
// and capacity_leveling_revision. Writes inside BEGIN are applied on COMMIT and discarded on ROLLBACK.
function createFakeDb({ schemaMissing = false, failOnQuery = false, pinColumns = true } = {}) {
  const revisions = new Set([`FVAC|${PLAN_R10}`, `FVAC|${PLAN_R11}`]);
  const committed = { orders: new Map(), orderCards: new Map(), histories: [], historyCards: [], historyLots: [] };
  const log = [];
  const copy = (state) => ({
    orders: new Map([...state.orders].map(([key, value]) => [key, { ...value }])),
    orderCards: new Map([...state.orderCards].map(([key, value]) => [key, [...value]])),
    histories: state.histories.map((row) => ({ ...row })),
    historyCards: state.historyCards.map((row) => ({ ...row })),
    historyLots: state.historyLots.map((row) => ({ ...row })),
  });
  const lotsOf = (state, historyId, effect) => state.historyLots
    .filter((lot) => lot.history_id === historyId && lot.capacity_effect === effect)
    .sort((a, b) => a.list_order - b.list_order).map((lot) => lot.lot_label);

  const pool = {
    connect: async () => {
      let tx = null;
      const view = () => tx ?? committed;
      return {
        release() {
          log.push("RELEASE");
        },
        async query(sql, params = []) {
          log.push(sql.trim().split("\n")[0]);
          if (sql.startsWith("BEGIN")) {
            tx = copy(committed);
            return { rows: [] };
          }
          if (sql === "COMMIT") {
            if (tx) Object.assign(committed, tx);
            tx = null;
            return { rows: [] };
          }
          if (sql === "ROLLBACK") {
            tx = null;
            return { rows: [] };
          }
          if (sql.startsWith("SET LOCAL") || sql.includes("pg_advisory_xact_lock")) {
            return { rows: [] };
          }
          if (failOnQuery) {
            throw new Error("Sensitive host=10.17.87.244 password=secret");
          }
          if (sql.includes("information_schema.columns")) return { rows: [{ found: pinColumns && !schemaMissing ? 2 : 0 }] };
          if (!pinColumns && /lot_pins|pin_changes/.test(sql)) {
            throw Object.assign(new Error('column "lot_pins" does not exist'), { code: "42703" });
          }
          if (schemaMissing && /in_gate_order|capacity_leveling_revision/.test(sql)) {
            const err = new Error('relation "planning.in_gate_order" does not exist');
            err.code = "42P01";
            throw err;
          }
          const state = view();
          if (sql.includes("FROM planning.capacity_leveling_revision")) {
            return { rows: revisions.has(`${params[0]}|${params[1]}`) ? [{ revision_no: params[1] }] : [] };
          }
          if (sql.includes("FROM planning.in_gate_order_history h")) {
            const [gate, date, limit] = params;
            const rows = state.histories
              .filter((h) => h.gate_name === gate && h.planned_date === date)
              .sort((a, b) => b.saved_at - a.saved_at || b.revision - a.revision)
              .slice(0, limit)
              .map((h) => ({ ...h,
                pushed_out_lots: lotsOf(state, h.history_id, "pushed_out"),
                now_fit_lots: lotsOf(state, h.history_id, "now_fit") }));
            return { rows };
          }
          if (sql.includes("FROM planning.v_in_gate_order_move")) {
            const rows = params[0].flatMap((historyId) => viewMoves(state, historyId))
              .sort((a, b) => a.to_position - b.to_position || a.card_id.localeCompare(b.card_id))
              .map((m) => ({ ...m, item_kind: m.card_kind }));
            return { rows };
          }
          if (sql.includes("FROM planning.in_gate_order") && sql.includes("FOR UPDATE")) {
            const row = state.orders.get(`${params[0]}|${params[1]}`);
            return { rows: row ? [{ order_id: row.order_id, revision: row.revision, lot_pins: row.lot_pins }] : [] };
          }
          if (sql.includes("SET lot_pins")) {
            const [key, row] = [...state.orders].find(([, value]) => value.order_id === params[0]);
            state.orders.set(key, { ...row, lot_pins: JSON.parse(params[1]) });
            return { rows: [] };
          }
          if (sql.includes("SET pin_changes")) {
            const index = state.histories.findIndex((row) => row.history_id === params[0]);
            state.histories[index] = { ...state.histories[index], pin_changes: JSON.parse(params[1]) };
            return { rows: [] };
          }
          if (sql.includes("SELECT card_id FROM planning.in_gate_order_card")) {
            return { rows: (state.orderCards.get(params[0]) ?? []).map((cardId) => ({ card_id: cardId })) };
          }
          if (sql.includes("FROM planning.in_gate_order o")) {
            const [gate, date, from, to] = params;
            const rows = [...state.orders.values()]
              .filter((r) => (!gate || r.gate_name === gate)
                && (!date || r.planned_date === date)
                && (!from || r.planned_date >= from)
                && (!to || r.planned_date <= to))
              .sort((a, b) => a.planned_date.localeCompare(b.planned_date) || a.gate_name.localeCompare(b.gate_name))
              .map((r) => ({ ...r, card_ids: state.orderCards.get(r.order_id) ?? [] }));
            return { rows };
          }
          if (sql.includes("INSERT INTO planning.in_gate_order (")) {
            const [orderId, gate, date, planRevision, revision, note, actor, actorName] = params;
            const row = { order_id: orderId, gate_name: gate, planned_date: date, plan_revision_no: planRevision, revision,
              note, updated_by: actor, updated_by_name: actorName, updated_at: new Date("2026-11-23T09:00:00.000Z") };
            state.orders.set(`${gate}|${date}`, row);
            return { rows: [row] };
          }
          if (sql.includes("UPDATE planning.in_gate_order")) {
            const [orderId, planRevision, revision, note, actor, actorName] = params;
            const entry = [...state.orders.values()].find((r) => r.order_id === orderId);
            const updated = { ...entry, plan_revision_no: planRevision, revision, note, updated_by: actor,
              updated_by_name: actorName, updated_at: new Date("2026-11-23T09:10:00.000Z") };
            state.orders.set(`${updated.gate_name}|${updated.planned_date}`, updated);
            return { rows: [updated] };
          }
          if (sql.includes("DELETE FROM planning.in_gate_order_card")) {
            state.orderCards.delete(params[0]);
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO planning.in_gate_order_card")) {
            const [orderId, positions, cardIds] = params;
            state.orderCards.set(orderId, positions.map((_, index) => cardIds[index]));
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO planning.in_gate_order_history_card")) {
            const [historyId, listTypes, positions, cardIds, kinds, lotNos, prdNames, actives] = params;
            listTypes.forEach((listType, index) => state.historyCards.push({ history_id: historyId, list_type: listType,
              queue_position: positions[index], card_id: cardIds[index], card_kind: kinds[index], lot_no: lotNos[index],
              prd_name: prdNames[index], is_active: actives[index] }));
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO planning.in_gate_order_history_lot")) {
            const [historyId, effects, orders, labels] = params;
            effects.forEach((effect, index) => state.historyLots.push({ history_id: historyId, capacity_effect: effect,
              list_order: orders[index], lot_label: labels[index] }));
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO planning.in_gate_order_history (")) {
            const [historyId, orderId, gate, date, planRevision, revision, reason, actor, actorName] = params;
            const row = { history_id: historyId, order_id: orderId, gate_name: gate, planned_date: date,
              plan_revision_no: planRevision, revision, reason, saved_by: actor, saved_by_name: actorName,
              saved_at: new Date(Date.parse("2026-11-23T09:00:00.000Z") + revision * 60000) };
            state.histories.push(row);
            return { rows: [row] };
          }
          throw new Error(`Unexpected SQL in test: ${sql}`);
        },
      };
    },
  };

  return {
    pool, log,
    get orders() { return committed.orders; },
    get orderCards() { return committed.orderCards; },
    get histories() { return committed.histories; },
    get historyCards() { return committed.historyCards; },
    get historyLots() { return committed.historyLots; },
    moves: (historyId) => viewMoves(committed, historyId),
  };
}

async function withServer(options, callback) {
  const db = createFakeDb(options);
  const app = express();
  app.use(express.json());
  const verifyPlanner = (req, res, next) => {
    if (options.allowed === false) return res.status(401).json({ status: "ERROR", code: "UNAUTHORIZED" });
    req.user = { username: options.actor ?? "planner_a", role: "planner" };
    return next();
  };
  app.use("/in_gate", createInGateOrderRouter({ pool: db.pool, verifyPlanner }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/in_gate`;
  try {
    await callback(base, db);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("saving In Gate order stores revisioned order + history + moves without modifying work_plan", async () => {
  await withServer({ actor: "chonticha" }, async (base, db) => {
    // Save rev 1 against FVAC r10
    const res1 = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B, CARD_C],
        cardIds: [CARD_B, CARD_A, CARD_C],
        items: [
          { cardId: CARD_A, lotNo: "LOT-A", prdName: "PROD-A", itemKind: "lot" },
          { cardId: CARD_B, lotNo: "LOT-B", prdName: "PROD-B", itemKind: "lot" },
          { cardId: CARD_C, lotNo: null, prdName: "PROD-C", itemKind: "need" },
        ],
        pushedOutLots: ["LOT-A"],
        nowFitLots: ["LOT-B"],
        reason: "Expedite LOT-B",
      }),
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("cache-control"), "no-store");
    const body1 = await res1.json();
    assert.equal(body1.data.order.revision, 1);
    assert.equal(body1.data.order.planRevision, PLAN_R10);
    assert.equal(body1.data.order.updatedBy, "chonticha");
    assert.deepEqual(body1.data.order.cardIds, [CARD_B, CARD_A, CARD_C]);
    assert.equal(body1.data.historyEntry.moves.length, 2);
    assert.deepEqual(body1.data.historyEntry.pushedOut, ["LOT-A"]);
    assert.deepEqual(body1.data.historyEntry.nowFit, ["LOT-B"]);
    // Ensure work_plan was never INSERTed or UPDATEd
    assert.ok(db.log.every((line) => !/^(INSERT|UPDATE|DELETE).*work_plan/i.test(line)));
    // The queue, the before/after lists and the capacity effects are stored as rows, not JSON arrays.
    assert.deepEqual(db.orderCards.get(body1.data.order.orderId), [CARD_B, CARD_A, CARD_C]);
    assert.deepEqual(db.historyCards.map((card) => [card.list_type, card.queue_position, card.card_id, card.card_kind, card.lot_no]), [
      ["before", 1, CARD_A, "lot", "LOT-A"], ["before", 2, CARD_B, "lot", "LOT-B"], ["before", 3, CARD_C, "need", null],
      ["after", 1, CARD_B, "lot", "LOT-B"], ["after", 2, CARD_A, "lot", "LOT-A"], ["after", 3, CARD_C, "need", null],
    ]);
    assert.deepEqual(db.historyLots.map((lot) => [lot.capacity_effect, lot.list_order, lot.lot_label]),
      [["pushed_out", 1, "LOT-A"], ["now_fit", 1, "LOT-B"]]);
    assert.equal(db.histories[0].saved_by_name, "chonticha");

    // Option A: Save rev 2 against a newer FVAC r11 (which added CARD_D)
    const res2 = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R11,
        baseRevision: 1,
        cardIdsBefore: [CARD_B, CARD_A, CARD_C, CARD_D],
        cardIds: [CARD_D, CARD_B, CARD_A, CARD_C],
        items: [
          { cardId: CARD_D, lotNo: "LOT-D", prdName: "PROD-D", itemKind: "lot" },
          { cardId: CARD_B, lotNo: "LOT-B", prdName: "PROD-B", itemKind: "lot" },
          { cardId: CARD_A, lotNo: "LOT-A", prdName: "PROD-A", itemKind: "lot" },
          { cardId: CARD_C, lotNo: null, prdName: "PROD-C", itemKind: "need" },
        ],
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.data.order.revision, 2);
    assert.equal(body2.data.order.planRevision, PLAN_R11);
    assert.equal(body2.data.order.orderId, body1.data.order.orderId); // Same Option A row updated

    // Read active orders & history
    const listRes = await fetch(`${base}/order`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.data.orders.length, 1);
    assert.equal(listBody.data.orders[0].revision, 2);

    const histRes = await fetch(`${base}/order/history?gate=FVAC&date=2026-11-23`);
    assert.equal(histRes.status, 200);
    const histBody = await histRes.json();
    assert.equal(histBody.data.entries.length, 2);
    assert.equal(histBody.data.entries[0].revision, 2);
    assert.equal(histBody.data.entries[0].moves[0].lotId, "LOT-D");
    assert.equal(histBody.data.entries[0].moves[0].from, 4);
    assert.equal(histBody.data.entries[0].moves[0].to, 1);
    assert.equal(histBody.data.entries[1].revision, 1);
    assert.equal(histBody.data.entries[1].reason, "Expedite LOT-B");
  });
});

test("stale baseRevision returns 409 ORDER_VERSION_CONFLICT without overwriting", async () => {
  await withServer({}, async (base, db) => {
    const first = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_B, CARD_A],
      }),
    });
    assert.equal(first.status, 200);

    const conflict = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_A, CARD_B],
      }),
    });
    assert.equal(conflict.status, 409);
    const body = await conflict.json();
    assert.equal(body.code, "ORDER_VERSION_CONFLICT");
    assert.equal(body.currentRevision, 1);
    assert.equal(db.histories.length, 1);
  });
});

test("writes require planner auth while reads remain accessible to Viewers", async () => {
  await withServer({ allowed: false }, async (base, db) => {
    assert.equal((await fetch(`${base}/order`)).status, 200);
    assert.equal((await fetch(`${base}/order/history?gate=FVAC&date=2026-11-23`)).status, 200);
    const write = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIds: [CARD_A, CARD_B],
      }),
    });
    assert.equal(write.status, 401);
    assert.equal(db.histories.length, 0);
  });
});

test("missing tables degrade gracefully on reads and report SCHEMA_NOT_READY on writes", async () => {
  await withServer({ schemaMissing: true }, async (base) => {
    const readOrders = await (await fetch(`${base}/order`)).json();
    assert.deepEqual(readOrders.data.orders, []);
    assert.equal(readOrders.data.schemaReady, false);

    const readHistory = await (await fetch(`${base}/order/history?gate=FVAC&date=2026-11-23`)).json();
    assert.deepEqual(readHistory.data.entries, []);
    assert.equal(readHistory.data.schemaReady, false);

    const writeRes = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_B, CARD_A],
      }),
    });
    assert.equal(writeRes.status, 503);
    assert.equal((await writeRes.json()).code, "SCHEMA_NOT_READY");
  });
});

test("an unknown plan revision returns 404, no-op returns 400, and DB errors hide sensitive details", async () => {
  await withServer({}, async (base) => {
    const missingPlan = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: 99,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_B, CARD_A],
      }),
    });
    assert.equal(missingPlan.status, 404);
    assert.equal((await missingPlan.json()).code, "PLAN_NOT_FOUND");

    const noChanges = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_A, CARD_B],
      }),
    });
    assert.equal(noChanges.status, 400);
    assert.equal((await noChanges.json()).code, "NO_CHANGES");
  });

  await withServer({ failOnQuery: true }, async (base, db) => {
    const res = await fetch(`${base}/order`);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.equal(text.includes("password"), false);
    assert.equal(text.includes("10.17.87.244"), false);
    assert.equal(db.log.at(-1), "RELEASE");
  });
});

test("resetToPlan clears active card_ids while preserving revision lineage, history and allowing later reorders", async () => {
  await withServer({ actor: "planner_reset" }, async (base) => {
    // 1. Resetting before any custom In Gate order exists returns 400 NO_CHANGES
    const emptyReset = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_A, CARD_B],
        resetToPlan: true,
      }),
    });
    assert.equal(emptyReset.status, 400);
    assert.equal((await emptyReset.json()).code, "NO_CHANGES");

    // 2. Save custom order rev 1 ([B, A])
    const save1 = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 0,
        cardIdsBefore: [CARD_A, CARD_B],
        cardIds: [CARD_B, CARD_A],
      }),
    });
    assert.equal(save1.status, 200);

    // 3. Reset back to FVAC r10 order ([A, B]) -> rev 2 with cardIds: []
    const resetRes = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R10,
        baseRevision: 1,
        cardIdsBefore: [CARD_B, CARD_A],
        cardIds: [CARD_A, CARD_B],
        resetToPlan: true,
      }),
    });
    assert.equal(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.equal(resetBody.data.order.revision, 2);
    assert.deepEqual(resetBody.data.order.cardIds, []);
    assert.equal(resetBody.data.historyEntry.reason, "Reset to FVAC Version 10");
    assert.equal(resetBody.data.historyEntry.moves.length, 2);

    // 4. Subsequent reorder after reset works cleanly against baseRevision=2 -> rev 3
    const save3 = await fetch(`${base}/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gate: "FVAC",
        date: "2026-11-23",
        planRevision: PLAN_R11,
        baseRevision: 2,
        cardIdsBefore: [CARD_A, CARD_B, CARD_D],
        cardIds: [CARD_D, CARD_A, CARD_B],
      }),
    });
    assert.equal(save3.status, 200);
    const body3 = await save3.json();
    assert.equal(body3.data.order.revision, 3);
    assert.deepEqual(body3.data.order.cardIds, [CARD_D, CARD_A, CARD_B]);

    // 5. History retains all 3 revisions newest first
    const hist = await (await fetch(`${base}/order/history?gate=FVAC&date=2026-11-23`)).json();
    assert.deepEqual(hist.data.entries.map((e) => e.revision), [3, 2, 1]);
    assert.equal(hist.data.entries[1].reason, "Reset to FVAC Version 10");
  });
});

const PIN_A = { cardId: CARD_A, line: "W-42-22", shift: "day", after: CARD_B };
const PIN_B = { cardId: CARD_B, line: "Line 3", shift: "night", after: null };
const ITEMS = [
  { cardId: CARD_A, lotNo: "LOT-A", prdName: "PROD-A", itemKind: "lot" },
  { cardId: CARD_B, lotNo: "LOT-B", prdName: "PROD-B", itemKind: "lot" },
];
const putOrder = (base, body) => fetch(`${base}/order`, {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ gate: "FVAC", date: "2026-11-23", planRevision: PLAN_R10, baseRevision: 0,
    cardIdsBefore: [CARD_A, CARD_B], cardIds: [CARD_A, CARD_B], items: ITEMS, ...body }),
});
const readOrder = async (base) => (await (await fetch(`${base}/order`)).json()).data;
const readHistory = async (base) => (await (await fetch(`${base}/order/history?gate=FVAC&date=2026-11-23`)).json()).data.entries;

test("lots placed by hand are checked: known card, once, a line and a shift", () => {
  const valid = { gate: "FVAC", date: "2026-11-23", planRevision: PLAN_R10, cardIds: [CARD_A, CARD_B] };
  assert.equal(parseSaveOrderPayload(valid).pins, undefined);
  assert.deepEqual(parseSaveOrderPayload({ ...valid, pins: [] }).pins, []);
  assert.deepEqual(parseSaveOrderPayload({ ...valid, pins: [{ ...PIN_A, extra: 1 }, { ...PIN_B, after: undefined }] }).pins, [PIN_A, PIN_B]);
  for (const pins of [
    "x", [null], [[]], [{ ...PIN_A, cardId: CARD_D }], [PIN_A, PIN_A], [{ ...PIN_A, line: " " }], [{ ...PIN_A, line: "x".repeat(101) }],
    [{ ...PIN_A, line: "a\nb" }], [{ ...PIN_A, shift: "over" }], [{ ...PIN_A, after: 4 }],
  ]) assert.throws(() => parseSaveOrderPayload({ ...valid, pins }), JSON.stringify(pins));
});

test("a lot placed by hand is saved without changing the queue, and its history says where it went", async () => {
  await withServer({ actor: "chonticha" }, async (base, db) => {
    const saved = await putOrder(base, { pins: [PIN_A] });
    assert.equal(saved.status, 200);
    const { order, historyEntry } = (await saved.json()).data;
    assert.deepEqual(order.pins, [PIN_A]);
    assert.deepEqual(order.cardIds, []); // The queue still follows the plan.
    assert.deepEqual(historyEntry.moves, []);
    const placed = { cardId: CARD_A, lotId: "LOT-A", product: "PROD-A", from: null, to: { line: "W-42-22", shift: "day" } };
    assert.deepEqual(historyEntry.pins, [placed]);

    const read = await readOrder(base);
    assert.equal(read.pinReady, true);
    assert.deepEqual(read.orders[0].pins, [PIN_A]);

    // The same again is not a change.
    const same = await putOrder(base, { baseRevision: 1, pins: [PIN_A] });
    assert.equal(same.status, 400);
    assert.equal((await same.json()).code, "NO_CHANGES");

    // A page that knows no pins reorders the queue: the lot stays where it was put.
    assert.equal((await putOrder(base, { baseRevision: 1, cardIds: [CARD_B, CARD_A] })).status, 200);
    assert.deepEqual((await readOrder(base)).orders[0].pins, [PIN_A]);
    assert.deepEqual((await readOrder(base)).orders[0].cardIds, [CARD_B, CARD_A]);

    // Given back, while another lot is placed: the reordered queue is kept.
    const swap = await putOrder(base, { baseRevision: 2, cardIdsBefore: [CARD_B, CARD_A], cardIds: [CARD_B, CARD_A], pins: [PIN_B] });
    assert.equal(swap.status, 200);
    assert.deepEqual((await swap.json()).data.order.cardIds, [CARD_B, CARD_A]);
    const history = await readHistory(base);
    assert.deepEqual(history.map((entry) => entry.pins.length), [2, 0, 1]);
    assert.deepEqual(history[0].pins.map((change) => [change.lotId, change.from, change.to]), [
      ["LOT-B", null, { line: "Line 3", shift: "night" }], ["LOT-A", { line: "W-42-22", shift: "day" }, null],
    ]);
    assert.equal(db.histories.length, 3);
  });
});

test("reset gives every lot back, also when only lots were placed by hand", async () => {
  await withServer({}, async (base) => {
    assert.equal((await putOrder(base, { pins: [PIN_A] })).status, 200);
    const reset = await putOrder(base, { baseRevision: 1, resetToPlan: true });
    assert.equal(reset.status, 200);
    assert.deepEqual((await readOrder(base)).orders[0].pins, []);
    assert.equal((await readHistory(base))[0].pins[0].to, null);
    const again = await putOrder(base, { baseRevision: 2, resetToPlan: true });
    assert.equal((await again.json()).code, "NO_CHANGES");
  });
});

test("without the pin columns the queue works as before and only placing a lot by hand is refused", async () => {
  await withServer({ pinColumns: false }, async (base, db) => {
    const refused = await putOrder(base, { pins: [PIN_A] });
    assert.equal(refused.status, 503);
    const body = await refused.json();
    assert.equal(body.code, "SCHEMA_NOT_READY");
    assert.match(body.message, /lot_pins/);
    assert.equal(db.histories.length, 0);

    assert.equal((await putOrder(base, { cardIds: [CARD_B, CARD_A], pins: [] })).status, 200);
    const read = await readOrder(base);
    assert.equal(read.pinReady, false);
    assert.equal(read.schemaReady, true);
    assert.deepEqual(read.orders[0].cardIds, [CARD_B, CARD_A]);
    assert.deepEqual(read.orders[0].pins, []);
    assert.deepEqual((await readHistory(base))[0].pins, []);
  });
});

test("a change of place on the same line counts as a change", () => {
  const changes = computePinChanges([PIN_A], [{ ...PIN_A, after: null }], new Map());
  assert.deepEqual(changes, [{ cardId: CARD_A, lotId: "LOT-A", product: "",
    from: { line: "W-42-22", shift: "day" }, to: { line: "W-42-22", shift: "day" } }]);
  assert.deepEqual(computePinChanges([PIN_A], [{ ...PIN_A }], new Map()), []);
});
