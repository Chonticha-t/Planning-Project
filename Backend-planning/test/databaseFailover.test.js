const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const { createFailoverPool, markerReader } = require("../routes/10.17.87.244/databaseFailover");
const { createDatabaseHealthRouter } = require("../routes/10.17.87.244/databaseHealth");
const { createGateTableCache, invalidateAllGateTableCaches } = require("../routes/10.17.87.244/Planning System/Planning Summary Gate/gateTableCache");

const quiet = { warn() {}, error() {} };

function fakePool(name, { fail = false } = {}) {
  const calls = [];
  const handlers = [];
  return {
    name, calls, handlers,
    query: async (sql) => {
      calls.push(["query", sql]);
      if (fail) throw Object.assign(new Error("connect ECONNREFUSED 10.0.0.1"), { code: "ECONNREFUSED" });
      return { rows: [{ from: name }] };
    },
    connect: async () => {
      calls.push(["connect"]);
      return { from: name, release() {} };
    },
    on: (event, handler) => handlers.push([event, handler]),
    end: async () => calls.push(["end"]),
  };
}

// A marker source the test can change between refreshes.
function markerSource(initial) {
  let value = initial;
  return {
    set: (next) => { value = next; },
    read: async () => {
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

test("routes every query and connect to the primary until the marker says mirror", async () => {
  const pools = { primary: fakePool("primary"), mirror: fakePool("mirror") };
  const marker = markerSource("primary");
  const failover = createFailoverPool({ pools, readMarker: marker.read, pollMs: 0, log: quiet });

  assert.deepEqual((await failover.pool.query("SELECT 1")).rows, [{ from: "primary" }]);
  assert.equal((await failover.pool.connect()).from, "primary");

  const switches = [];
  failover.onSwitch((event) => switches.push(event));
  marker.set("mirror");
  await failover.refresh();
  assert.equal(failover.active(), "mirror");
  assert.deepEqual((await failover.pool.query("SELECT 1")).rows, [{ from: "mirror" }]);
  assert.equal((await failover.pool.connect()).from, "mirror");
  assert.deepEqual(switches, [{ from: "primary", to: "mirror" }]);

  marker.set("primary");
  await failover.refresh();
  assert.equal(failover.active(), "primary");
  assert.equal(switches.length, 2);
});

test("an unreadable marker keeps the last choice and records only the error code", async () => {
  const pools = { primary: fakePool("primary"), mirror: fakePool("mirror") };
  const marker = markerSource("mirror");
  const failover = createFailoverPool({ pools, readMarker: marker.read, pollMs: 0, log: quiet });
  await failover.ready;
  assert.equal(failover.active(), "mirror");

  marker.set(Object.assign(new Error("connect ECONNREFUSED 10.17.88.61:9999"), { code: "ECONNREFUSED" }));
  await failover.refresh();
  assert.equal(failover.active(), "mirror", "a down marker database never switches by itself");
  const status = failover.status();
  assert.equal(status.marker.ok, false);
  assert.equal(status.marker.error, "ECONNREFUSED");
  assert.doesNotMatch(JSON.stringify(status), /10\.17\./);
});

test("unknown marker values and a missing mirror pool never switch", async () => {
  const marker = markerSource("somewhere");
  const failover = createFailoverPool({ pools: { primary: fakePool("primary"), mirror: fakePool("mirror") },
    readMarker: marker.read, pollMs: 0, log: quiet });
  await failover.ready;
  assert.equal(failover.active(), "primary");
  assert.equal(failover.status().marker.error, "UNKNOWN_MARKER");

  const single = createFailoverPool({ pools: { primary: fakePool("primary") }, readMarker: async () => "mirror",
    pollMs: 0, log: quiet });
  await single.ready;
  assert.equal(single.active(), "primary");
});

test("requests wait for the first marker read", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pools = { primary: fakePool("primary"), mirror: fakePool("mirror") };
  const failover = createFailoverPool({ pools, readMarker: async () => { await gate; return "mirror"; }, pollMs: 0, log: quiet });
  const pending = failover.pool.query("SELECT 1");
  release();
  assert.deepEqual((await pending).rows, [{ from: "mirror" }]);
  assert.equal(pools.primary.calls.length, 0, "no request reached the primary before the marker was known");
});

test("on() registers on every pool and end() closes them all", async () => {
  const pools = { primary: fakePool("primary"), mirror: fakePool("mirror") };
  const failover = createFailoverPool({ pools, readMarker: async () => "primary", pollMs: 0, log: quiet });
  const handler = () => {};
  failover.pool.on("error", handler);
  assert.deepEqual(pools.primary.handlers, [["error", handler]]);
  assert.deepEqual(pools.mirror.handlers, [["error", handler]]);
  await failover.pool.end();
  assert.deepEqual(pools.mirror.calls.at(-1), ["end"]);
});

test("markerReader: a missing marker table means primary; other errors are thrown", async () => {
  const missing = { query: async () => { throw Object.assign(new Error("no table"), { code: "42P01" }); } };
  assert.equal(await markerReader(missing)(), "primary");
  const empty = { query: async () => ({ rows: [] }) };
  assert.equal(await markerReader(empty)(), "primary");
  const down = { query: async () => { throw Object.assign(new Error("down"), { code: "ECONNREFUSED" }); } };
  await assert.rejects(markerReader(down)(), { code: "ECONNREFUSED" });
});

test("invalidateAllGateTableCaches clears every gate cache", async () => {
  const a = createGateTableCache({ ttlMs: 60000 });
  const b = createGateTableCache({ ttlMs: 60000 });
  await a.read("k", async () => [1]);
  await b.read("k", async () => [2]);
  assert.ok(invalidateAllGateTableCaches() >= 2);
  assert.equal(a.stats().entries, 0);
  assert.equal(b.stats().entries, 0);
});

async function getJson(router, path) {
  const app = express();
  app.use("/health", router);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("GET /health/db reports the active role and each database, without hosts", async () => {
  const pools = { primary: fakePool("primary"), mirror: fakePool("mirror", { fail: true }) };
  const failover = createFailoverPool({ pools, readMarker: async () => "primary", pollMs: 0, log: quiet });
  await failover.ready;
  const { status, body } = await getJson(createDatabaseHealthRouter({ failover, pools }), "/health/db");
  assert.equal(status, 200);
  assert.equal(body.data.active, "primary");
  assert.equal(body.data.databases.primary.ok, true);
  assert.equal(body.data.databases.mirror.ok, false);
  assert.equal(body.data.databases.mirror.error, "ECONNREFUSED");
  assert.doesNotMatch(JSON.stringify(body), /10\.0\.0\.1|10\.17\./);
});

test("GET /health/db answers 503 when the active database is down", async () => {
  const pools = { primary: fakePool("primary", { fail: true }), mirror: fakePool("mirror") };
  const failover = createFailoverPool({ pools, readMarker: async () => "primary", pollMs: 0, log: quiet });
  await failover.ready;
  const { status, body } = await getJson(createDatabaseHealthRouter({ failover, pools }), "/health/db");
  assert.equal(status, 503);
  assert.equal(body.status, "ERROR");
  assert.equal(body.code, "ACTIVE_DATABASE_UNAVAILABLE");
});
