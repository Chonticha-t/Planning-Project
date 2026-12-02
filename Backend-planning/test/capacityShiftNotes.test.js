// Shift notes: validation, optimistic revisions and two planners editing the same note.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  createShiftNoteRouter, parseShiftNotePayload, NOTE_MAX_LENGTH,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingShiftNotes");
const { ValidationError } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");

const valid = { gate: "FVAC", date: "2026-12-02", shift: "day", note: "Machine 3 down", baseRevision: 0 };

test("payload parsing trims values, lowercases the shift and keeps Thai text", () => {
  assert.deepEqual(parseShiftNotePayload({ ...valid, gate: " AT-FVAC ", shift: " NIGHT ", note: "  เครื่อง 3 เสีย  " }),
    { gate: "AT-FVAC", date: "2026-12-02", shift: "night", note: "เครื่อง 3 เสีย", baseRevision: 0 });
});

test("payload parsing rejects every malformed field with a ValidationError", () => {
  const bad = {
    "missing body": undefined,
    "blank gate": { ...valid, gate: "   " },
    "gate too long": { ...valid, gate: "G".repeat(21) },
    "gate not text": { ...valid, gate: 7 },
    "impossible date": { ...valid, date: "2026-02-30" },
    "dd/mm/yyyy date": { ...valid, date: "02/12/2026" },
    "unknown shift": { ...valid, shift: "evening" },
    "D/S code instead of day": { ...valid, shift: "D/S" },
    "note not text": { ...valid, note: null },
    "note too long": { ...valid, note: "x".repeat(NOTE_MAX_LENGTH + 1) },
    "negative revision": { ...valid, baseRevision: -1 },
    "fractional revision": { ...valid, baseRevision: 1.5 },
    "revision as text": { ...valid, baseRevision: "1" },
    "missing revision": { ...valid, baseRevision: undefined },
  };
  for (const [name, body] of Object.entries(bad)) {
    assert.throws(() => parseShiftNotePayload(body), ValidationError, name);
  }
});

test("a note of exactly the maximum length after trimming is accepted", () => {
  const note = "x".repeat(NOTE_MAX_LENGTH);
  assert.equal(parseShiftNotePayload({ ...valid, note: `  ${note}  ` }).note, note);
});

// A tiny in-memory planning.capacity_leveling_shift_note that honours the router's SQL semantics.
function fakeNotePool() {
  const notes = new Map();
  const calls = [];
  const key = (gate, date, shift) => `${gate}|${date}|${shift}`;
  const row = (note) => ({ note: note.note, revision: String(note.revision), updated_by_name: note.name, updated_at: new Date("2026-12-02T03:00:00Z") });
  const pool = {
    failWith: null,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (pool.failWith) throw pool.failWith;
      const [gate, date, shift] = params;
      if (sql.startsWith("INSERT")) {
        if (notes.has(key(gate, date, shift))) return { rows: [] };
        const note = { note: params[3], revision: 1, by: params[4], name: params[5] };
        notes.set(key(gate, date, shift), note);
        return { rows: [row(note)] };
      }
      if (sql.startsWith("UPDATE")) {
        const note = notes.get(key(gate, date, shift));
        if (!note || note.revision !== params[6]) return { rows: [] };
        Object.assign(note, { note: params[3], revision: note.revision + 1, by: params[4], name: params[5] });
        return { rows: [row(note)] };
      }
      if (sql.startsWith("DELETE")) {
        const note = notes.get(key(gate, date, shift));
        if (!note || note.revision !== params[3]) return { rows: [] };
        notes.delete(key(gate, date, shift));
        return { rows: [{ gate_name: gate }] };
      }
      if (sql.includes("WHERE gate_name = $1 AND note_date")) {
        const note = notes.get(key(gate, date, shift));
        return { rows: note ? [row(note)] : [] };
      }
      return {
        rows: [...notes.entries()].map(([k, note]) => {
          const [gate_name, note_date, shift_code] = k.split("|");
          return { gate_name, note_date, shift_code, ...row(note) };
        }),
      };
    },
  };
  return { pool, notes, calls };
}

async function withNotesApi(run) {
  const { pool, notes, calls } = fakeNotePool();
  const app = express();
  app.use(express.json());
  // verifyPlanner stand-in: the user comes from the header, as a verified token would provide it.
  const verifyPlanner = (req, res, next) => {
    const username = req.get("x-user");
    if (!username) return res.status(401).json({ status: "ERROR", code: "UNAUTHORIZED" });
    req.user = { username, full_name: req.get("x-name") || undefined };
    next();
  };
  const fail = (res, error, message) => {
    if (error instanceof ValidationError) return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    return res.status(503).json({ status: "ERROR", code: "UNAVAILABLE", message });
  };
  app.use(createShiftNoteRouter({ pool, verifyPlanner, fail }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const put = async (body, user = "planner.a", name) => {
    const response = await fetch(`${base}/shift-note`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}), ...(name ? { "x-name": name } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const get = async (search = "") => {
    const response = await fetch(`${base}/shift-notes${search}`);
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
  };
  try { await run({ put, get, pool, notes, calls }); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test("create, update and clear a note while the revision moves forward", async () => withNotesApi(async ({ put, notes }) => {
  const created = await put(valid, "planner.a", "Planner A");
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.data, { note: "Machine 3 down", revision: 1, updatedBy: "Planner A", updatedAt: "2026-12-02T03:00:00.000Z" });
  const updated = await put({ ...valid, note: "Machine 3 fixed", baseRevision: 1 });
  assert.equal(updated.body.data.revision, 2);
  const cleared = await put({ ...valid, note: "   ", baseRevision: 2 });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data, null);
  assert.equal(notes.size, 0);
}));

test("two planners creating the same note: the second gets 409 with the first planner's note", async () => withNotesApi(async ({ put }) => {
  assert.equal((await put(valid, "planner.a")).status, 200);
  const second = await put({ ...valid, note: "Different text" }, "planner.b");
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "NOTE_CONFLICT");
  assert.equal(second.body.data.note, "Machine 3 down", "the latest note is returned so the client can show it");
}));

test("saving on a stale revision is a conflict and does not overwrite the newer note", async () => withNotesApi(async ({ put, notes }) => {
  await put(valid, "planner.a");
  await put({ ...valid, note: "Updated by A", baseRevision: 1 }, "planner.a");
  const stale = await put({ ...valid, note: "Updated by B", baseRevision: 1 }, "planner.b");
  assert.equal(stale.status, 409);
  assert.equal(stale.body.data.revision, 2);
  assert.equal([...notes.values()][0].note, "Updated by A");
}));

test("clearing a note someone else changed is a conflict, clearing a note already gone is not", async () => withNotesApi(async ({ put, notes }) => {
  await put(valid);
  await put({ ...valid, note: "Changed", baseRevision: 1 }, "planner.b");
  const staleClear = await put({ ...valid, note: "", baseRevision: 1 });
  assert.equal(staleClear.status, 409);
  assert.equal(notes.size, 1, "the newer note survives");
  await put({ ...valid, note: "", baseRevision: 2 }, "planner.b");
  const goneAlready = await put({ ...valid, note: "", baseRevision: 2 });
  assert.equal(goneAlready.status, 200);
  assert.equal(goneAlready.body.data, null);
  const neverExisted = await put({ ...valid, shift: "night", note: "", baseRevision: 0 });
  assert.equal(neverExisted.status, 200);
}));

test("updating a note that someone deleted is a conflict carrying no note", async () => withNotesApi(async ({ put }) => {
  await put(valid);
  await put({ ...valid, note: "", baseRevision: 1 }, "planner.b");
  const result = await put({ ...valid, note: "Edit after delete", baseRevision: 1 });
  assert.equal(result.status, 409);
  assert.equal(result.body.data, null);
}));

test("day and night notes of the same gate and date are independent", async () => withNotesApi(async ({ put, get }) => {
  await put(valid);
  assert.equal((await put({ ...valid, shift: "night", note: "Night note" })).status, 200);
  const { body } = await get();
  assert.deepEqual(Object.keys(body.data).sort(), ["FVAC|2026-12-02|day", "FVAC|2026-12-02|night"]);
}));

test("the author comes from the verified user, never from the request body", async () => withNotesApi(async ({ put, calls }) => {
  await put({ ...valid, updated_by: "someone.else", updatedBy: "someone.else" }, "planner.a");
  const insert = calls.find((call) => call.sql.startsWith("INSERT"));
  assert.deepEqual(insert.params.slice(4), ["planner.a", "planner.a"], "full_name falls back to the username");
  assert.equal((await put(valid, null)).status, 401);
}));

test("a very long user name is cut to the column width", async () => withNotesApi(async ({ put, calls }) => {
  await put(valid, "u".repeat(200), "N".repeat(200));
  const insert = calls.find((call) => call.sql.startsWith("INSERT"));
  assert.equal(insert.params[4].length, 150);
  assert.equal(insert.params[5].length, 150);
}));

test("GET filters bind every value as a parameter and validate dates", async () => withNotesApi(async ({ get, calls }) => {
  const injected = await get("?gate=FVAC'%20OR%201=1--");
  assert.equal(injected.status, 200);
  assert.deepEqual(calls.at(-1).params, ["FVAC' OR 1=1--"], "the text is bound, not spliced into SQL");
  assert.doesNotMatch(calls.at(-1).sql, /OR 1=1/);
  assert.equal((await get(`?gate=${"G".repeat(21)}`)).status, 400, "longer than a gate name");
  const filtered = await get("?gate=FVAC&startdate=2026-12-01&stopdate=2026-12-31");
  assert.equal(filtered.status, 200);
  assert.equal(filtered.cache, "no-store");
  const last = calls.at(-1);
  assert.deepEqual(last.params, ["FVAC", "2026-12-01", "2026-12-31"]);
  assert.doesNotMatch(last.sql, /FVAC|2026/);
  assert.equal((await get("?startdate=01/12/2026")).status, 400);
}));

test("a missing notes table reads as no notes, other database errors are 503 without details", async () => withNotesApi(async ({ get, put, pool }) => {
  pool.failWith = Object.assign(new Error("relation planning.capacity_leveling_shift_note does not exist"), { code: "42P01" });
  const missing = await get();
  assert.deepEqual([missing.status, missing.body.data], [200, {}]);
  pool.failWith = Object.assign(new Error("password authentication failed for user smart"), { code: "28P01" });
  const down = await get();
  assert.equal(down.status, 503);
  assert.doesNotMatch(JSON.stringify(down.body), /password|smart/);
  const saveDown = await put(valid);
  assert.equal(saveDown.status, 503);
  assert.doesNotMatch(JSON.stringify(saveDown.body), /password|smart/);
}));
