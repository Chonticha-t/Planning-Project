const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const compression = require("compression");
const {
  createPresenceRouter,
  createPresenceStore,
  createActivityStore,
  parseScopes,
  parseActivity,
  PRESENCE_TTL_MS,
  ACTIVITY_TTL_MS,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingPresence");

const tabA = "11111111-1111-4111-8111-111111111111";
const tabB = "22222222-2222-4222-8222-222222222222";
const scope = { kind: "plan", gate: "FVAC", date: "2026-11-12" };
const planner = { username: "planner", full_name: "A Planner", role: "planner" };

// Shared database simulation: independent stores must share identity, expiry and tab ownership.
function database() {
  const rows = new Map();
  let now = Date.now(), unavailable = false;
  return {
    rows,
    advance(ms) { now += ms; },
    fail(value) { unavailable = value; },
    async query(sql, params = []) {
      if (unavailable) throw new Error("Database offline");
      if (sql.startsWith("CREATE TABLE")) return { rows: [] };
      if (sql.includes("INSERT INTO")) {
        rows.set(`${params[0]}|${params[1]}`, { username: params[0], full_name: params[2], role: params[3], scopes: JSON.parse(params[4]), expires_at: params[5].getTime() });
      } else if (sql.includes("DELETE") && sql.includes("username =")) rows.delete(`${params[0]}|${params[1]}`);
      else if (sql.includes("DELETE")) { for (const [key, row] of rows) if (row.expires_at <= now) rows.delete(key); }
      else if (sql.includes("SELECT username")) return { rows: [...rows.values()].filter(row => row.expires_at > now) };
      return { rows: [] };
    },
  };
}

test("editing areas reject forged gates, invalid dates and oversized drafts", () => {
  assert.deepEqual(parseScopes([scope, scope]), [scope]);
  for (const input of [null, [null], [{ ...scope, gate: "UNKNOWN" }], [{ ...scope, date: "2026-02-31" }], [{ ...scope, kind: "sql" }], Array(257).fill(scope)]) assert.throws(() => parseScopes(input));
});

test("workers merge tabs into one user; deleting one lease retains the other and expired editors disappear", async () => {
  const pool = database();
  const workerA = createPresenceStore(pool), workerB = createPresenceStore(pool);
  await workerA.touch(planner, tabA, [scope]);
  await workerB.touch(planner, tabB, [{ ...scope, gate: "FIN" }]);
  assert.equal((await workerA.list()).length, 1);
  assert.equal((await workerB.list())[0].scopes.length, 2);
  await workerA.remove("someone-else", tabB);
  assert.equal(pool.rows.size, 2);
  await workerA.remove(planner.username, tabA);
  assert.equal((await workerB.list())[0].scopes[0].gate, "FIN");
  pool.advance(PRESENCE_TTL_MS + 1);
  assert.deepEqual(await workerA.list(), []);
});

test("idle or cancelled editing removes the tab and leases cannot outlive the login token", async () => {
  const pool = database(), store = createPresenceStore(pool);
  await store.touch({ ...planner, exp: Math.floor(Date.now() / 1000) + 10 }, tabA, [scope]);
  pool.advance(11000);
  assert.deepEqual(await store.list(), []);
  await store.touch(planner, tabB, [scope]);
  await store.touch(planner, tabB, []);
  assert.equal(pool.rows.size, 0);
});

async function withServer(run) {
  const pool = database();
  const app = express();
  app.use(compression());
  app.use(express.json());
  app.use(createPresenceRouter({ pool, verifyPlanner: (req, res, next) => {
    if (req.headers.authorization !== "Bearer test") return res.status(401).json({ status: "ERROR" });
    req.user = planner; next();
  } }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, method = "GET", body, authenticated = true) => fetch(base + url, { method,
    headers: { "Content-Type": "application/json", ...(authenticated ? { Authorization: "Bearer test" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try { await run({ request, pool }); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test("presence API uses authenticated identity and prevents deleting someone else's tab", async () => withServer(async ({ request, pool }) => {
  assert.equal((await request("/presence", "POST", { tabId: tabA, scopes: [scope] }, false)).status, 401);
  assert.equal((await request("/presence", "POST", { tabId: "-".repeat(36), scopes: [scope] })).status, 400);
  assert.equal((await request("/presence", "POST", { tabId: tabA, scopes: [scope], username: "admin", full_name: "Fake" })).status, 200);
  assert.equal([...pool.rows.values()][0].username, "planner");
  assert.equal([...pool.rows.values()][0].full_name, "A Planner");
  await createPresenceStore(pool).touch({ ...planner, username: "other" }, tabB, [scope]);
  await request(`/presence/${tabB}`, "DELETE");
  assert.equal(pool.rows.size, 2);
  await request(`/presence/${tabA}`, "DELETE");
  assert.equal(pool.rows.size, 1);
}));

test("presence events carry the draft numbers, and the editors still arrive when those cannot be read", async () => {
  let readDraftVersions = async () => ({ FVAC: { draftSeq: 7, baseRevision: 3 } });
  const app = express();
  app.use(createPresenceRouter({ pool: database(), verifyPlanner: (_req, _res, next) => next(), readDraftVersions: () => readDraftVersions() }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const firstEvent = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/presence/events`);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("\n\n")) text += (await reader.read()).value;
    await reader.cancel();
    return JSON.parse(text.split("\n")[1].slice("data: ".length));
  };
  try {
    assert.deepEqual(await firstEvent(), { editors: [], activities: [], draftVersions: { FVAC: { draftSeq: 7, baseRevision: 3 } } });
    readDraftVersions = async () => { throw new Error("relation does not exist"); };
    assert.deepEqual(await firstEvent(), { editors: [], activities: [] });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

function presenceReader(response) {
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return {
    async next() {
      let end = buffer.indexOf("\n\n");
      while (end < 0) {
        const part = await reader.read();
        assert.equal(part.done, false, "Expected an editing status event");
        buffer += part.value;
        end = buffer.indexOf("\n\n");
      }
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      assert.match(event, /^event: presence\n/);
      return JSON.parse(event.split("\n")[1].slice("data: ".length)).editors;
    },
    cancel: () => reader.cancel(),
  };
}

test("two tabs share the in-flight snapshot and receive writes without waiting for a poll", { timeout: 5000 }, async () => withServer(async ({ request, pool }) => {
  const query = pool.query.bind(pool);
  let markSnapshotStarted, releaseSnapshot;
  const snapshotStarted = new Promise(resolve => { markSnapshotStarted = resolve; });
  const snapshotBlocked = new Promise(resolve => { releaseSnapshot = resolve; });
  let reads = 0;
  pool.query = async (sql, params) => {
    const result = await query(sql, params);
    if (sql.includes("SELECT username") && ++reads === 1) {
      markSnapshotStarted();
      await snapshotBlocked;
    }
    return result;
  };
  const viewers = await Promise.all([1, 2].map(async () => presenceReader(await request("/presence/events", "GET", undefined, false))));
  await snapshotStarted;
  try {
    assert.equal((await request("/presence", "POST", { tabId: tabA, scopes: [scope] })).status, 200);
    assert.equal(reads, 1);
  } finally { releaseSnapshot(); }
  assert.deepEqual(await Promise.all(viewers.map(viewer => viewer.next())), [[], []]);
  const afterEdit = await Promise.all(viewers.map(viewer => viewer.next()));
  assert.deepEqual(afterEdit.map(editors => editors[0].fullName), ["A Planner", "A Planner"]);
  assert.equal(reads, 2);
  assert.equal((await request(`/presence/${tabA}`, "DELETE")).status, 200);
  assert.deepEqual(await Promise.all(viewers.map(viewer => viewer.next())), [[], []]);
  await Promise.all(viewers.map(viewer => viewer.cancel()));
}));

test("database failures return unavailable and initialization can recover", async () => withServer(async ({ request, pool }) => {
  pool.fail(true);
  assert.equal((await request("/presence", "POST", { tabId: tabA, scopes: [scope] })).status, 503);
  pool.fail(false);
  assert.equal((await request("/presence", "POST", { tabId: tabA, scopes: [scope] })).status, 200);
}));

test("a failed presence stream closes and a new connection can receive status after recovery", { timeout: 5000 }, async () => withServer(async ({ request, pool }) => {
  pool.fail(true);
  const unavailable = await request("/presence/events", "GET", undefined, false);
  assert.equal((await unavailable.body.getReader().read()).done, true);
  pool.fail(false);
  const viewer = presenceReader(await request("/presence/events", "GET", undefined, false));
  assert.deepEqual(await viewer.next(), []);
  await viewer.cancel();
}));

test("presence names fit the shared audit width; long display names are trimmed, usernames are not", async () => {
  const { NAME_MAX_LENGTH } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingPresence");
  const statements = [];
  const pool = database();
  const query = pool.query.bind(pool);
  pool.query = async (sql, params) => { statements.push(sql); return query(sql, params); };
  const store = createPresenceStore(pool);
  await store.touch({ ...planner, full_name: "N".repeat(NAME_MAX_LENGTH + 20) }, tabA, [scope]);
  const ddl = statements.find((sql) => sql.startsWith("CREATE TABLE"));
  assert.ok(ddl.includes(`username VARCHAR(${NAME_MAX_LENGTH})`));
  assert.ok(ddl.includes(`full_name VARCHAR(${NAME_MAX_LENGTH})`));
  const [row] = pool.rows.values();
  assert.equal(row.full_name.length, NAME_MAX_LENGTH);
  assert.equal(row.username, planner.username);
});

test("live board activity validates payloads, expires in memory, and broadcasts via SSE without DB writes", { timeout: 5000 }, async () => {
  assert.equal(parseActivity(null), null);
  assert.deepEqual(
    parseActivity({
      gate: "FVAC",
      action: "dragging",
      cardKeys: ["FVAC|lot|2605-001", "FVAC|lot|2605-001"],
      primaryLabel: "PRD-A · 2605-001",
      targetDate: "2026-11-15",
      reorderCardKey: "FVAC|lot|2605-002",
      reorderPosition: "before",
    }),
    {
      gate: "FVAC",
      action: "dragging",
      cardKeys: ["FVAC|lot|2605-001"],
      primaryLabel: "PRD-A · 2605-001",
      targetDate: "2026-11-15",
      reorderCardKey: "FVAC|lot|2605-002",
      reorderPosition: "before",
    }
  );
  for (const bad of [
    { gate: "UNKNOWN", action: "viewing", cardKeys: [] },
    { gate: "FVAC", action: "teleport", cardKeys: [] },
    { gate: "FVAC", action: "selecting", cardKeys: Array(65).fill("k") },
    { gate: "FVAC", action: "dragging", cardKeys: [], targetDate: "2026-02-31" },
    { gate: "FVAC", action: "dragging", cardKeys: [], reorderCardKey: "FVAC|lot|1", reorderPosition: "middle" },
  ]) {
    assert.throws(() => parseActivity(bad));
  }

  let clock = 1_000_000;
  const activityStore = createActivityStore(() => clock);
  activityStore.set(planner, tabA, parseActivity({ gate: "FVAC", action: "selecting", cardKeys: ["FVAC|lot|1"] }));
  assert.equal(activityStore.list().length, 1);
  clock += ACTIVITY_TTL_MS + 1;
  assert.deepEqual(activityStore.list(), []);

  await withServer(async ({ request, pool }) => {
    let queryCount = 0;
    const origQuery = pool.query.bind(pool);
    pool.query = async (sql, params) => {
      queryCount++;
      return origQuery(sql, params);
    };

    const res = await request("/presence/events", "GET", undefined, false);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const nextEvent = async () => {
      let end = buffer.indexOf("\n\n");
      while (end < 0) {
        const part = await reader.read();
        assert.equal(part.done, false);
        buffer += part.value;
        end = buffer.indexOf("\n\n");
      }
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const [eventLine, dataLine] = chunk.split("\n");
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)),
      };
    };

    const initial = await nextEvent();
    assert.equal(initial.event, "presence");
    assert.deepEqual(initial.data.activities, []);
    const queriesBeforeActivity = queryCount;

    assert.equal((await request("/presence/activity", "POST", { tabId: tabA, activity: { gate: "FVAC", action: "dragging", cardKeys: ["FVAC|lot|2605-001"], targetDate: "2026-11-15" } }, false)).status, 401);
    assert.equal((await request("/presence/activity", "POST", { tabId: tabA, activity: { gate: "FVAC", action: "dragging", cardKeys: ["FVAC|lot|2605-001"], targetDate: "2026-11-15" } })).status, 200);

    // Pure in-memory broadcast: zero DB queries were executed for activity updates.
    assert.equal(queryCount, queriesBeforeActivity);

    const dragEvent = await nextEvent();
    assert.equal(dragEvent.event, "activity");
    assert.equal(dragEvent.data.activities.length, 1);
    assert.equal(dragEvent.data.activities[0].username, "planner");
    assert.equal(dragEvent.data.activities[0].targetDate, "2026-11-15");

    // DELETE /presence/:tabId removes both DB presence and in-memory activity.
    assert.equal((await request(`/presence/${tabA}`, "DELETE")).status, 200);
    const afterLeave = await nextEvent();
    assert.equal(afterLeave.event, "presence");
    assert.deepEqual(afterLeave.data.activities, []);
    await reader.cancel();
  });
});

test("saving or clearing lot and shift notes broadcasts live SSE note events to viewers", { timeout: 5000 }, async () => {
  const { createLotNoteRouter } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingLotNotes");
  const { createShiftNoteRouter } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingShiftNotes");
  const pool = database();
  const lotStore = new Map();
  const shiftStore = new Map();
  const origQuery = pool.query.bind(pool);
  pool.query = async (sql, params = []) => {
    if (sql.includes("planning.capacity_leveling_lot_note")) {
      if (sql.includes("INSERT INTO")) {
        const [lotNo, note, , displayName] = params;
        if (lotStore.has(lotNo)) return { rows: [] };
        const row = { lot_no: lotNo, note, revision: 1, updated_by_name: displayName, updated_at: new Date("2026-12-04T09:00:00Z") };
        lotStore.set(lotNo, row);
        return { rows: [row] };
      }
      if (sql.includes("DELETE FROM")) {
        const [lotNo, rev] = params;
        const cur = lotStore.get(lotNo);
        if (!cur || cur.revision !== rev) return { rows: [] };
        lotStore.delete(lotNo);
        return { rows: [{ lot_no: lotNo }] };
      }
      return { rows: [] };
    }
    if (sql.includes("planning.capacity_leveling_shift_note")) {
      if (sql.includes("INSERT INTO")) {
        const [gate, date, shift, note, , displayName] = params;
        const key = `${gate}|${date}|${shift}`;
        if (shiftStore.has(key)) return { rows: [] };
        const row = { gate_name: gate, note_date: date, shift_code: shift, note, revision: 1, updated_by_name: displayName, updated_at: new Date("2026-12-04T09:01:00Z") };
        shiftStore.set(key, row);
        return { rows: [row] };
      }
      if (sql.includes("DELETE FROM")) {
        const [gate, date, shift, rev] = params;
        const key = `${gate}|${date}|${shift}`;
        const cur = shiftStore.get(key);
        if (!cur || cur.revision !== rev) return { rows: [] };
        shiftStore.delete(key);
        return { rows: [{ gate_name: gate }] };
      }
      return { rows: [] };
    }
    return origQuery(sql, params);
  };

  const app = express();
  app.use(express.json());
  const verifyPlanner = (req, _res, next) => { req.user = planner; next(); };
  const fail = (res, err) => res.status(500).json({ status: "ERROR", message: err.message });
  const presenceRouter = createPresenceRouter({ pool, verifyPlanner });
  const broadcastNote = (payload) => presenceRouter.broadcastNote?.(payload);
  app.use(presenceRouter);
  app.use(createLotNoteRouter({ pool, verifyPlanner, fail, broadcastNote }));
  app.use(createShiftNoteRouter({ pool, verifyPlanner, fail, broadcastNote }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const streamRes = await fetch(`${base}/presence/events`);
    const reader = streamRes.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const nextEvent = async () => {
      let end = buffer.indexOf("\n\n");
      while (end < 0) {
        const part = await reader.read();
        assert.equal(part.done, false);
        buffer += part.value;
        end = buffer.indexOf("\n\n");
      }
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const [eventLine, dataLine] = chunk.split("\n");
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)),
      };
    };

    const initial = await nextEvent();
    assert.equal(initial.event, "presence");

    // 1. Save lot note -> live SSE "note" event
    const saveLotRes = await fetch(`${base}/lot-note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lotNo: "2605-001", note: "Hold for QC", baseRevision: 0 }),
    });
    assert.equal(saveLotRes.status, 200);
    const lotSavedEvent = await nextEvent();
    assert.equal(lotSavedEvent.event, "note");
    assert.equal(lotSavedEvent.data.kind, "lot");
    assert.equal(lotSavedEvent.data.lotNo, "2605-001");
    assert.equal(lotSavedEvent.data.entry.note, "Hold for QC");
    assert.equal(lotSavedEvent.data.entry.revision, 1);

    // 2. Clear lot note -> live SSE "note" event with entry: null
    const clearLotRes = await fetch(`${base}/lot-note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lotNo: "2605-001", note: "", baseRevision: 1 }),
    });
    assert.equal(clearLotRes.status, 200);
    const lotClearedEvent = await nextEvent();
    assert.equal(lotClearedEvent.event, "note");
    assert.deepEqual(lotClearedEvent.data, { kind: "lot", lotNo: "2605-001", entry: null });

    // 3. Save shift note -> live SSE "note" event
    const saveShiftRes = await fetch(`${base}/shift-note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gate: "FVAC", date: "2026-12-04", shift: "day", note: "PM #2", baseRevision: 0 }),
    });
    assert.equal(saveShiftRes.status, 200);
    const shiftSavedEvent = await nextEvent();
    assert.equal(shiftSavedEvent.event, "note");
    assert.equal(shiftSavedEvent.data.kind, "shift");
    assert.equal(shiftSavedEvent.data.gate, "FVAC");
    assert.equal(shiftSavedEvent.data.date, "2026-12-04");
    assert.equal(shiftSavedEvent.data.shift, "day");
    assert.equal(shiftSavedEvent.data.entry.note, "PM #2");

    // 4. Clear shift note -> live SSE "note" event with entry: null
    const clearShiftRes = await fetch(`${base}/shift-note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gate: "FVAC", date: "2026-12-04", shift: "day", note: "", baseRevision: 1 }),
    });
    assert.equal(clearShiftRes.status, 200);
    const shiftClearedEvent = await nextEvent();
    assert.equal(shiftClearedEvent.event, "note");
    assert.deepEqual(shiftClearedEvent.data, {
      kind: "shift",
      gate: "FVAC",
      date: "2026-12-04",
      shift: "day",
      entry: null,
    });

    await reader.cancel();
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
