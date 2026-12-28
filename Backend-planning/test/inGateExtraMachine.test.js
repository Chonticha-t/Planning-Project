const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  createInGateExtraMachineRouter, parseOpenPayload, factoryClock,
} = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateExtraMachine");

const at = (iso) => () => new Date(iso);
const AFTERNOON = "2026-12-23T14:00:00+07:00";
const clock = factoryClock(new Date(AFTERNOON));
const body = { gate: "AT-FADL", date: "2026-12-23", mcNo: "W-50-38", startTime: "14:00", runUntil: "day", action: "open" };

// One table in memory, with the unique index on active rows; `noAction` is the table before the action column.
function fakePool({ machines = { "AT-FADL": ["W-50-38", "W-50-50"] }, error, noAction } = {}) {
  const rows = [];
  return { rows, query: async (sql, params) => {
    if (error) throw error;
    if (noAction && /\baction\b/.test(sql)) throw Object.assign(new Error("no column"), { code: "42703" });
    if (sql.includes("machines_classify")) return { rows: (machines[params[0]] ?? []).map((mc_no) => ({ mc_no })) };
    if (sql.includes("INSERT INTO")) {
      const [id, gate, date, mcNo, start, until, by, byName] = params;
      if (rows.some((row) => !row.closed_at && row.gate_name === gate && row.work_date === date && row.mc_no === mcNo)) {
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
      const row = { extra_machine_id: id, gate_name: gate, work_date: date, mc_no: mcNo, start_time: start,
        run_until: until, opened_by: by, opened_by_name: byName, opened_at: new Date(AFTERNOON), closed_at: null,
        action: sql.includes("'close'") ? "close" : undefined };
      rows.push(row);
      return { rows: [row] };
    }
    if (sql.includes("UPDATE")) {
      const row = rows.find((item) => item.extra_machine_id === params[0] && !item.closed_at);
      if (row) Object.assign(row, { closed_by: params[1], closed_by_name: params[2], closed_at: new Date() });
      return { rows: row ? [row] : [] };
    }
    return { rows: rows.filter((row) => row.work_date >= params[0] && row.work_date <= params[1]) };
  } };
}

async function withServer(options, run) {
  const app = express();
  app.use(express.json());
  app.use(createInGateExtraMachineRouter({
    now: at(AFTERNOON),
    verifyPlanner: (req, res, next) => {
      if (!req.headers.authorization) return res.status(401).json({ status: "ERROR", code: "UNAUTHORIZED" });
      req.user = { username: "planner1", full_name: "Planner One" };
      next();
    },
    ...options,
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const call = async (method, path, payload, auth = true) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer t" } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try { await run(call); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test("factory clock: 00:00-07:59 in Bangkok belongs to the evening before", () => {
  assert.deepEqual(factoryClock(new Date("2026-12-23T07:59:00+07:00")), { date: "2026-12-22", minute: 31 * 60 + 59 });
  assert.deepEqual(factoryClock(new Date("2026-12-23T08:00:00+07:00")), { date: "2026-12-23", minute: 480 });
  assert.deepEqual(factoryClock(new Date("2027-01-01T01:30:00+07:00")), { date: "2026-12-31", minute: 25 * 60 + 30 });
});

test("open payload: today or later, a leveled gate that counts machines, and a start before the shift ends", () => {
  assert.deepEqual(parseOpenPayload({ ...body, mcNo: " W-50-38 " }, clock), body);
  assert.equal(parseOpenPayload({ ...body, startTime: "02:00", runUntil: "night" }, clock).startTime, "02:00");
  for (const bad of [
    null, { ...body, gate: "FFPC" }, { ...body, gate: "FIN" }, { ...body, date: "2026-12-22" }, { ...body, date: "2027-06-01" }, { ...body, date: "23/12/2026" },
    { ...body, mcNo: "" }, { ...body, mcNo: "a\nb" }, { ...body, startTime: "24:00" }, { ...body, startTime: "9:00" },
    { ...body, runUntil: "noon" }, { ...body, action: "stop" }, { ...body, startTime: "20:00" }, { ...body, startTime: "02:00" },
  ]) assert.throws(() => parseOpenPayload(bad, clock), { name: "ValidationError" });
  // D/S is over: a start earlier today does not bring it back, and tomorrow's D/S can still be planned.
  const evening = factoryClock(new Date("2026-12-23T21:00:00+07:00"));
  assert.throws(() => parseOpenPayload(body, evening));
  assert.equal(parseOpenPayload({ ...body, date: "2026-12-24", startTime: "08:00" }, evening).date, "2026-12-24");
});

test("AT-FIN's lines follow its MP groups, so none is opened or closed during the shift", async () => {
  for (const action of ["open", "close"]) {
    assert.throws(() => parseOpenPayload({ ...body, gate: "AT-FIN", mcNo: "Line 2", action }, clock), { name: "ValidationError", message: /AT-FIN/ });
  }
  const pool = fakePool();
  await withServer({ pool }, async (call) => {
    assert.equal((await call("POST", "/extra_machine", { ...body, gate: "AT-FIN", mcNo: "Line 2" })).status, 400);
  });
  assert.equal(pool.rows.length, 0);
});

test("open, list, refuse a second opening, close, and keep who did it", async () => {
  const pool = fakePool();
  await withServer({ pool }, async (call) => {
    const opened = await call("POST", "/extra_machine", body);
    assert.equal(opened.status, 200);
    assert.deepEqual({ ...opened.body.data.machine, id: 0, openedAt: 0 },
      { id: 0, gate: "AT-FADL", date: "2026-12-23", mcNo: "W-50-38", action: "open", startTime: "14:00", runUntil: "day", openedBy: "Planner One", openedAt: 0 });
    assert.equal((await call("POST", "/extra_machine", body)).body.code, "ALREADY_CHANGED");
    assert.equal((await call("GET", "/extra_machine?date=2026-12-23", null, false)).body.data.machines.length, 1);
    assert.equal((await call("GET", "/extra_machine?date=2026-12-22")).body.data.machines.length, 0);

    // The planner who comes second is told who was first.
    assert.match((await call("POST", "/extra_machine", body)).body.message, /W-50-38 was already added on this date by Planner One/);

    const path = `/extra_machine/${opened.body.data.machine.id}`;
    assert.equal((await call("DELETE", path)).status, 200);
    assert.equal((await call("DELETE", path)).status, 404);
    // Undone: no longer in force, and the page can say who took it back.
    const after = (await call("GET", "/extra_machine?date=2026-12-23")).body.data;
    assert.deepEqual([after.machines.length, after.undone.map((item) => [item.mcNo, item.undoneBy, typeof item.undoneAt])], [0, [["W-50-38", "Planner One", "string"]]]);
    assert.deepEqual([pool.rows[0].opened_by, pool.rows[0].closed_by], ["planner1", "planner1"]);
    // A closed machine can be opened again.
    assert.equal((await call("POST", "/extra_machine", body)).status, 200);
  });
});

test("the machine must belong to the gate; a gate without a machine list opens an unnamed line", async () => {
  await withServer({ pool: fakePool() }, async (call) => {
    assert.equal((await call("POST", "/extra_machine", { ...body, mcNo: "D-13-49" })).status, 400);
    assert.equal((await call("POST", "/extra_machine", { ...body, mcNo: "Line 3" })).status, 400);
    assert.equal((await call("POST", "/extra_machine", { ...body, gate: "FVAC", mcNo: "Line 7" })).status, 200);
    assert.equal((await call("POST", "/extra_machine", { ...body, gate: "FVAC", mcNo: "W-50-38" })).status, 400);
  });
});

test("a running machine is closed and reopened, an unnamed line too; one change per machine at a time", async () => {
  await withServer({ pool: fakePool() }, async (call) => {
    const closed = await call("POST", "/extra_machine", { ...body, action: "close" });
    assert.deepEqual([closed.status, closed.body.data.machine.action], [200, "close"]);
    assert.equal((await call("POST", "/extra_machine", body)).status, 409);
    assert.equal((await call("POST", "/extra_machine", { ...body, mcNo: "Line 2", action: "close" })).status, 200);
    assert.equal((await call("POST", "/extra_machine", { ...body, mcNo: "X-1", action: "close" })).status, 400);
    const listed = (await call("GET", "/extra_machine?date=2026-12-23")).body.data;
    assert.deepEqual([listed.closeReady, listed.machines.map((item) => item.action)], [true, ["close", "close"]]);
    assert.equal((await call("DELETE", `/extra_machine/${closed.body.data.machine.id}`)).status, 200);
  });
});

test("a change planned ahead is listed by its range", async () => {
  await withServer({ pool: fakePool() }, async (call) => {
    assert.equal((await call("POST", "/extra_machine", { ...body, date: "2026-12-25", startTime: "08:00" })).status, 200);
    const count = async (query) => (await call("GET", `/extra_machine?${query}`)).body.data?.machines.length;
    assert.deepEqual([await count("date=2026-12-23"), await count("date=2026-12-25"), await count("from=2026-12-23&to=2026-12-31")], [0, 1, 1]);
    for (const bad of ["from=2026-12-31&to=2026-12-23", "from=2026-01-01&to=2028-01-01", "from=x&to=2026-12-23"]) {
      assert.equal((await call("GET", `/extra_machine?${bad}`)).status, 400);
    }
  });
});

test("before the action column exists, opening still works and closing says what is missing", async () => {
  await withServer({ pool: fakePool({ noAction: true }) }, async (call) => {
    const opened = await call("POST", "/extra_machine", body);
    assert.equal(opened.status, 200);
    const listed = (await call("GET", "/extra_machine?date=2026-12-23")).body.data;
    assert.deepEqual([listed.schemaReady, listed.closeReady, listed.machines[0].action], [true, false, "open"]);
    const refused = await call("POST", "/extra_machine", { ...body, mcNo: "W-50-50", action: "close" });
    assert.deepEqual([refused.status, refused.body.code], [503, "SCHEMA_NOT_READY"]);
    assert.match(refused.body.message, /action column/);
    assert.equal((await call("DELETE", `/extra_machine/${opened.body.data.machine.id}`)).status, 200);
  });
});

test("writes need a planner; a missing table reads as empty and refuses writes", async () => {
  await withServer({ pool: fakePool() }, async (call) => {
    assert.equal((await call("POST", "/extra_machine", body, false)).status, 401);
    assert.equal((await call("DELETE", "/extra_machine/x", null, false)).status, 401);
    assert.equal((await call("DELETE", "/extra_machine/x")).status, 400);
    assert.equal((await call("GET", "/extra_machine")).status, 400);
  });
  await withServer({ pool: fakePool({ error: Object.assign(new Error("missing"), { code: "42P01" }) }) }, async (call) => {
    assert.deepEqual((await call("GET", "/extra_machine?date=2026-12-23")).body.data, { machines: [], undone: [], schemaReady: false, closeReady: false });
    const refused = await call("POST", "/extra_machine", body);
    assert.deepEqual([refused.status, refused.body.code], [503, "SCHEMA_NOT_READY"]);
  });
  await withServer({ pool: fakePool({ error: new Error("password for smart") }) }, async (call) => {
    const refused = await call("GET", "/extra_machine?date=2026-12-23");
    assert.deepEqual([refused.status, refused.body.code], [503, "UNAVAILABLE"]);
    assert.doesNotMatch(JSON.stringify(refused.body), /password/);
  });
});
