const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  createSharedDraftRouter,
  clearSharedDrafts,
  findUnseenDrafts,
  readDraftVersions,
  parseDraftOp,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingSharedDraft");
const { ValidationError } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");

function makeSharedDraftPool() {
  const rows = new Map();
  const log = [];
  let tableMissing = false;
  let connectError = null;
  const runQuery = async (sql, params = []) => {
    log.push(sql.trim());
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT)/i.test(sql.trim())) {
      return { rows: [] };
    }
    if (tableMissing) {
      throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
    }
    if (sql.includes("SELECT gate_name") && sql.includes("WHERE gate_name = $1")) {
      const row = rows.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (sql.includes("SELECT gate_name") && sql.includes("ANY($1)")) {
      return { rows: params[0].flatMap((gate) => (rows.has(gate) ? [{ ...rows.get(gate) }] : [])) };
    }
    if (sql.includes("ON CONFLICT (gate_name) DO NOTHING")) {
      if (!rows.has(params[0])) {
        rows.set(params[0], {
          gate_name: params[0], base_revision: 0, draft_seq: 0, draft_mode: "normal", moves: {}, board_order: {},
          sync_lots: [], updated_by: params[1], updated_by_name: params[2], updated_at: new Date("2026-12-04T07:00:00.000Z"),
        });
      }
      return { rows: [] };
    }
    if (sql.includes("SELECT gate_name")) {
      return {
        rows: [...rows.values()]
          .sort((a, b) => a.gate_name.localeCompare(b.gate_name))
          .map((r) => ({ ...r })),
      };
    }
    if (sql.includes("INSERT INTO planning.capacity_leveling_shared_draft")) {
      const row = {
        gate_name: params[0],
        base_revision: params[1],
        draft_seq: params[2],
        draft_mode: params[3],
        moves: JSON.parse(params[4]),
        board_order: JSON.parse(params[5]),
        sync_lots: JSON.parse(params[6]),
        updated_by: params[7],
        updated_by_name: params[8],
        updated_at: new Date("2026-12-04T08:00:00.000Z"),
      };
      rows.set(row.gate_name, row);
      return { rows: [{ ...row }] };
    }
    if (sql.includes("UPDATE planning.capacity_leveling_shared_draft") && sql.includes("ANY($1)")) {
      for (const gate of params[0]) {
        const row = rows.get(gate);
        if (row) {
          rows.set(gate, { ...row, draft_seq: row.draft_seq + 1, draft_mode: "normal", moves: {}, board_order: {}, sync_lots: [],
            updated_by: params[1], updated_by_name: params[2] });
        }
      }
      return { rows: [] };
    }
    return { rows: [] };
  };
  return {
    rows,
    log,
    /** Gates with an unsaved change; an emptied gate keeps its row and its number. */
    draftGates: () => [...rows.values()].filter((row) =>
      row.draft_mode !== "normal" || Object.keys(row.moves).length || Object.keys(row.board_order).length).map((row) => row.gate_name),
    setTableMissing(flag) { tableMissing = flag; },
    setConnectError(error) { connectError = error; },
    query: runQuery,
    async connect() {
      if (connectError) throw connectError;
      return { query: runQuery, release() {} };
    },
  };
}

async function withSharedDraftServer(run, { currentRevisions = { FVAC: 3, FIN: 1 } } = {}) {
  const pool = makeSharedDraftPool();
  const broadcasts = [];
  const app = express();
  app.use(express.json());
  const fail = (res, error, message) => {
    if (error instanceof ValidationError) {
      return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    }
    if (error?.code === "42P01") {
      return res.status(503).json({ status: "ERROR", code: "SCHEMA_NOT_READY", message: "Schema missing" });
    }
    return res.status(503).json({ status: "ERROR", code: "UNAVAILABLE", message });
  };
  app.use(
    createSharedDraftRouter({
      pool,
      fail,
      verifyPlanner: (req, res, next) => {
        if (req.headers.authorization !== "Bearer planner") {
          return res.status(401).json({ status: "ERROR" });
        }
        req.user = { username: "tong", full_name: "Tong Jinda", role: "planner" };
        next();
      },
      readCurrentRevision: async (_client, gate) => currentRevisions[gate] ?? 0,
      broadcastDraft: (payload) => broadcasts.push(payload),
    })
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (url, method = "GET", body, auth = true) =>
    fetch(base + url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: "Bearer planner" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    await run({ req, pool, broadcasts, currentRevisions });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const saver = { username: "mali", displayName: "Mali" };

test("parseDraftOp validates move, reorder, sync, reset, and discard payloads", () => {
  const move = parseDraftOp({
    type: "move",
    baseRevision: 3,
    moves: [{ cardId: "w1|FVAC", plannedDate: "2026-12-10", fromDate: "2026-12-04", lotLabel: "2605-001" }],
  });
  assert.equal(move.type, "move");
  assert.equal(move.moves[0].plannedDate, "2026-12-10");
  assert.equal(parseDraftOp({ type: "discard" }).type, "discard");

  for (const bad of [
    null,
    { type: "unknown", baseRevision: 0 },
    { type: "move", baseRevision: -1, moves: [] },
    { type: "move", baseRevision: 1, moves: [] },
    { type: "move", baseRevision: 1, moves: [{ cardId: "w1|FVAC", plannedDate: "2026-02-31" }] },
    { type: "reorder", baseRevision: 1, date: "invalid", cardIds: [] },
  ]) {
    assert.throws(() => parseDraftOp(bad));
  }
});

test("shared draft lifecycle: move, reorder, revert-to-empty, discard, conflict, and broadcast", async () => {
  await withSharedDraftServer(async ({ req, pool, broadcasts, currentRevisions }) => {
    // Unauthenticated writes rejected
    assert.equal(
      (await req("/drafts/FVAC/op", "POST", { type: "discard" }, false)).status,
      401
    );

    // Move creates row, increments draftSeq, and broadcasts
    const m1 = await req("/drafts/FVAC/op", "POST", {
      type: "move",
      baseRevision: 3,
      tabId: "tab-1",
      summary: "moved 2605-001 → 10/12 (FVAC)",
      moves: [{ cardId: "w1|FVAC", plannedDate: "2026-12-10", fromDate: "2026-12-04", lotLabel: "2605-001", product: "PRD-A" }],
    });
    assert.equal(m1.status, 200);
    const m1Body = (await m1.json()).data;
    assert.equal(m1Body.draftSeq, 1);
    assert.equal(m1Body.draft.moves["w1|FVAC"].plannedDate, "2026-12-10");
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0].gate, "FVAC");
    assert.equal(broadcasts[0].actor.displayName, "Tong Jinda");

    // Reorder adds board_order and bumps draftSeq to 2
    const r1 = await req("/drafts/FVAC/op", "POST", {
      type: "reorder",
      baseRevision: 3,
      date: "2026-12-10",
      cardIds: ["card-b", "card-a"],
    });
    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).data.draftSeq, 2);

    // GET /drafts returns FVAC draft
    const listRes = await (await req("/drafts", "GET", undefined, false)).json();
    assert.equal(listRes.data.FVAC.draftSeq, 2);
    assert.deepEqual(listRes.data.FVAC.boardOrder["2026-12-10"], ["card-b", "card-a"]);

    // Reverting both move and reorder leaves no draft
    await req("/drafts/FVAC/op", "POST", {
      type: "move",
      baseRevision: 3,
      moves: [{ cardId: "w1|FVAC", plannedDate: null }],
    });
    const cleared = await (
      await req("/drafts/FVAC/op", "POST", {
        type: "reorder",
        baseRevision: 3,
        date: "2026-12-10",
        cardIds: null,
      })
    ).json();
    assert.equal(cleared.data.draft, null);
    assert.deepEqual(pool.draftGates(), []);

    // Sync + Reset + Discard
    await req("/drafts/FVAC/op", "POST", { type: "sync", baseRevision: 3, syncLots: ["L2", "L1"] });
    assert.deepEqual(pool.rows.get("FVAC").sync_lots, ["L1", "L2"]);
    await req("/drafts/FVAC/op", "POST", { type: "discard" });
    assert.deepEqual(pool.draftGates(), []);

    // Stale baseRevision returns 409 GATE_REVISION_CONFLICT
    currentRevisions.FVAC = 4;
    const stale = await req("/drafts/FVAC/op", "POST", {
      type: "move",
      baseRevision: 3,
      moves: [{ cardId: "w1|FVAC", plannedDate: "2026-12-10" }],
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "GATE_REVISION_CONFLICT");

    // Missing table degrades gracefully on GET /drafts and clearSharedDrafts
    pool.setTableMissing(true);
    const missingGet = await req("/drafts", "GET", undefined, false);
    assert.equal(missingGet.status, 200);
    assert.deepEqual((await missingGet.json()).data, {});
    const client = await pool.connect();
    await clearSharedDrafts(client, ["FVAC"], saver);
    assert.deepEqual(await findUnseenDrafts(client, [{ gate: "FVAC", baseRevision: 4, draftSeq: 0 }]), []);
  });
});

test("shared draft reorder op persists and broadcasts nightCardIds without altering schema", async () => {
  await withSharedDraftServer(async ({ req, pool, broadcasts }) => {
    const r1 = await req("/drafts/FVAC/op", "POST", {
      type: "reorder",
      baseRevision: 3,
      date: "2026-12-10",
      cardIds: ["card-a", "card-b"],
      nightCardIds: ["card-b"],
    });
    assert.equal(r1.status, 200);
    const body1 = (await r1.json()).data;
    assert.deepEqual(body1.draft.boardOrder["2026-12-10"], ["card-a", "card-b"]);
    assert.deepEqual(body1.draft.nightOrder["2026-12-10"], ["card-b"]);
    assert.deepEqual(broadcasts.at(-1).draft.nightOrder["2026-12-10"], ["card-b"]);

    // GET /drafts separates clean boardOrder and nightOrder
    const listed = (await (await req("/drafts", "GET", undefined, false)).json()).data;
    assert.deepEqual(Object.keys(listed.FVAC.boardOrder), ["2026-12-10"]);
    assert.deepEqual(listed.FVAC.nightOrder["2026-12-10"], ["card-b"]);

    // Clearing nightCardIds while keeping boardOrder keeps the draft with empty nightOrder
    const r2 = await req("/drafts/FVAC/op", "POST", {
      type: "reorder",
      baseRevision: 3,
      date: "2026-12-10",
      cardIds: ["card-a", "card-b"],
      nightCardIds: null,
    });
    assert.equal(r2.status, 200);
    const body2 = (await r2.json()).data;
    assert.deepEqual(body2.draft.nightOrder, {});
    assert.equal(pool.rows.size, 1);

    // Clearing both removes the draft row
    const r3 = await req("/drafts/FVAC/op", "POST", {
      type: "reorder",
      baseRevision: 3,
      date: "2026-12-10",
      cardIds: null,
      nightCardIds: null,
    });
    assert.equal((await r3.json()).data.draft, null);
    assert.deepEqual(pool.draftGates(), []);
  });
});

const moveTo = (plannedDate) => ({ type: "move", baseRevision: 3, moves: [{ cardId: "w1|FVAC", plannedDate }] });

test("the draft number never starts again: not after a move back, a discard or a save", async () => {
  await withSharedDraftServer(async ({ req, pool, broadcasts }) => {
    const send = async (op) => (await (await req("/drafts/FVAC/op", "POST", op)).json()).data;
    assert.equal((await send(moveTo("2026-12-10"))).draftSeq, 1);
    assert.deepEqual(await send(moveTo(null)), { gate: "FVAC", draft: null, draftSeq: 2 });
    assert.equal((await send(moveTo("2026-12-11"))).draftSeq, 3);
    assert.deepEqual(await send({ type: "discard" }), { gate: "FVAC", draft: null, draftSeq: 4 });
    assert.equal((await send(moveTo("2026-12-10"))).draftSeq, 5);
    await clearSharedDrafts(await pool.connect(), ["FVAC"], saver);
    assert.equal((await readDraftVersions(pool)).FVAC.updatedByName, "Mali"); // who saved, for screens that missed it
    assert.equal((await send(moveTo("2026-12-11"))).draftSeq, 7);
    // What the other screens receive: every number is higher than the one before.
    assert.deepEqual(broadcasts.map((event) => event.draftSeq), [1, 2, 3, 4, 5, 7]);
  });
});

test("an emptied gate is not listed as a draft, but its number is", async () => {
  await withSharedDraftServer(async ({ req, pool }) => {
    await req("/drafts/FVAC/op", "POST", moveTo("2026-12-10"));
    await req("/drafts/FVAC/op", "POST", moveTo(null));
    await req("/drafts/FIN/op", "POST", { ...moveTo("2026-12-10"), baseRevision: 1 });
    const body = await (await req("/drafts", "GET", undefined, false)).json();
    assert.deepEqual(Object.keys(body.data), ["FIN"]);
    assert.deepEqual(body.versions, {
      FVAC: { draftSeq: 2, baseRevision: 3, updatedByName: "Tong Jinda" },
      FIN: { draftSeq: 1, baseRevision: 1, updatedByName: "Tong Jinda" },
    });
    assert.deepEqual(await readDraftVersions(pool), body.versions);
  });
});

test("the gate's row exists before it is locked, so two first changes at the same moment wait for each other", async () => {
  await withSharedDraftServer(async ({ req, pool }) => {
    await req("/drafts/FVAC/op", "POST", moveTo("2026-12-10"));
    const insert = pool.log.findIndex((sql) => /DO NOTHING/.test(sql));
    const lock = pool.log.findIndex((sql) => /FOR UPDATE/.test(sql));
    assert.ok(insert >= 0 && insert < lock, `insert at ${insert}, lock at ${lock}`);
  });
});

test("no database connection answers 503 instead of leaving the request open", async () => {
  await withSharedDraftServer(async ({ req, pool }) => {
    pool.setConnectError(new Error("timeout exceeded when trying to connect"));
    assert.equal((await req("/drafts/FVAC/op", "POST", moveTo("2026-12-10"))).status, 503);
  });
});

test("findUnseenDrafts names the gates whose latest change the saving screen has not shown", async () => {
  await withSharedDraftServer(async ({ req, pool }) => {
    const client = await pool.connect();
    const unseen = (draftSeq, baseRevision = 3) => findUnseenDrafts(client, [{ gate: "FVAC", baseRevision, draftSeq }]);
    assert.deepEqual(await unseen(0), []); // nobody changed this gate yet
    await req("/drafts/FVAC/op", "POST", moveTo("2026-12-10"));
    await req("/drafts/FVAC/op", "POST", moveTo("2026-12-11"));
    assert.deepEqual(await unseen(2), []);
    assert.deepEqual(await unseen(1), [{ gate: "FVAC", updatedByName: "Tong Jinda" }]);
    assert.deepEqual(await unseen(0), [{ gate: "FVAC", updatedByName: "Tong Jinda" }]);
    assert.deepEqual(await unseen(undefined), []); // a page opened before this check
    assert.deepEqual(await unseen(1, 4), []); // left over from an earlier version
    // A colleague's discard counts too; a screen that shows no draft at all is right about an empty one.
    await req("/drafts/FVAC/op", "POST", { type: "discard" });
    assert.equal((await unseen(2)).length, 1);
    assert.deepEqual(await unseen(0), []);
  });
});
