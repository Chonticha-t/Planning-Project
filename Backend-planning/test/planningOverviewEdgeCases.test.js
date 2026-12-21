// Planning Overview: dirty source rows, parameter limits and calendar outages.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { buildDays, buildOverviewRows } = require("../routes/10.17.87.244/Planning System/Planning Overview/overviewCalc");
const { createPlanningOverviewRouter, MAX_DAYS } = require("../routes/10.17.87.244/Planning System/Planning Overview/overviewRouter");

const days = (...dates) => dates.map((date) => ({ date }));
const blOf = (rows, name) => rows.find((row) => row.prd_name === name)?.bl;

test("PO lines with no product, a bad date, a non-positive or non-numeric qty are ignored", () => {
  const rows = buildOverviewRows({
    days: days("2026-12-01", "2026-12-02"),
    poLines: [
      { prd_name: null, due_date: "2026-12-01", qty: 10 },
      { prd_name: "", due_date: "2026-12-01", qty: 10 },
      { prd_name: "A", due_date: "2026-02-30", qty: 10 },
      { prd_name: "A", due_date: "01/12/2026", qty: 10 },
      { prd_name: "A", due_date: null, qty: 10 },
      { prd_name: "A", due_date: "2026-12-01", qty: 0 },
      { prd_name: "A", due_date: "2026-12-01", qty: -50 },
      { prd_name: "A", due_date: "2026-12-01", qty: "abc" },
      { prd_name: "A", due_date: "2026-12-01", qty: null },
      { prd_name: "A", due_date: "2026-12-03", qty: 10 },
    ],
  });
  assert.deepEqual(rows, [], "no valid PO means no row at all");
});

test("PO due before the first shown day opens on day 0, lines on the same day add up", () => {
  const [row] = buildOverviewRows({
    days: days("2026-12-01", "2026-12-02"),
    poLines: [
      { prd_name: "A", due_date: "2025-01-15", qty: 5 },
      { prd_name: "A", due_date: "2026-12-02", qty: "7" },
      { prd_name: "A", due_date: "2026-12-02", qty: 3 },
    ],
    supply: [{ prd_name: "A", item: "94A", f_g: "20", unmovement: null }],
  });
  assert.deepEqual(row.po_new, [5, 10]);
  assert.deepEqual(row.bl, [15, 5]);
  assert.equal(row.first_short, -1);
});

test("a product with open PO but no supply row has zero stock and no type", () => {
  const [row] = buildOverviewRows({ days: days("2026-12-01"), poLines: [{ prd_name: "A", due_date: "2026-12-01", qty: 4 }] });
  assert.equal(row.fg_stock, 0);
  assert.equal(row.item, "");
  assert.equal(row.type, "");
  assert.deepEqual(row.bl, [-4]);
  assert.equal(row.first_short, 0);
});

test("non-numeric stock values count as zero instead of producing NaN", () => {
  const [row] = buildOverviewRows({
    days: days("2026-12-01"),
    poLines: [{ prd_name: "A", due_date: "2026-12-01", qty: 1 }],
    supply: [{ prd_name: "A", item: " 95A ", f_g: "n/a", unmovement: undefined }],
  });
  assert.equal(row.fg_stock, 0);
  assert.equal(row.item, "95A");
  assert.equal(row.type, "SMT");
  assert.ok(row.bl.every(Number.isFinite));
});

test("WIP is reported per product but never changes B/L", () => {
  const input = {
    days: days("2026-12-01"),
    poLines: [{ prd_name: "A", due_date: "2026-12-01", qty: 100 }],
    supply: [{ prd_name: "A", item: "94A", f_g: 40, unmovement: 0 }],
  };
  const without = buildOverviewRows(input);
  const withWip = buildOverviewRows({ ...input, wip: [{ prd_name: "A", wip_qty: 1000, wip_lots: 2 }] });
  assert.deepEqual(withWip[0].bl, without[0].bl);
  assert.equal(withWip[0].wip_qty, 1000);
});

test("rows sort by first short day, then by the smaller end balance, then by name", () => {
  const rows = buildOverviewRows({
    days: days("2026-12-01", "2026-12-02"),
    poLines: [
      { prd_name: "Never short", due_date: "2026-12-01", qty: 1 },
      { prd_name: "Short day 2", due_date: "2026-12-02", qty: 10 },
      { prd_name: "B short day 1", due_date: "2026-12-01", qty: 10 },
      { prd_name: "A short day 1", due_date: "2026-12-01", qty: 10 },
      { prd_name: "Deeper day 1", due_date: "2026-12-01", qty: 50 },
    ],
    supply: [{ prd_name: "Never short", f_g: 100 }],
  });
  assert.deepEqual(rows.map((row) => row.prd_name), ["Deeper day 1", "A short day 1", "B short day 1", "Short day 2", "Never short"]);
});

test("no shown days means no rows", () => {
  assert.deepEqual(buildOverviewRows({ days: [], poLines: [{ prd_name: "A", due_date: "2026-12-01", qty: 1 }] }), []);
});

test("without a calendar only Sundays are hidden; a calendar decides every day", () => {
  const fallback = buildDays("2026-11-28", "2026-12-01", "2026-11-30");
  assert.deepEqual(fallback.map((d) => `${d.date} ${d.dow}${d.is_today ? " today" : ""}`),
    ["2026-11-28 Sat", "2026-11-30 Mon today", "2026-12-01 Tue"]);
  const custom = buildDays("2026-11-28", "2026-12-01", "2026-11-30", (iso) => iso === "2026-11-29");
  assert.deepEqual(custom.map((d) => d.date), ["2026-11-29"]);
});

test("a range across the month and year end lists each date once", () => {
  const list = buildDays("2026-12-30", "2027-01-02", "2026-12-30", () => true);
  assert.deepEqual(list.map((d) => d.date), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

async function withOverview(options, run) {
  const queries = [];
  const state = { po: [{ prd_name: "A", due_date: "2026-12-02", qty: 10 }], fail: null, today: "2026-12-01" };
  const query = async (sql, params) => {
    queries.push({ sql, params });
    if (state.fail) throw state.fail;
    if (sql.includes("CURRENT_DATE")) return { rows: [{ today: state.today }] };
    if (sql.includes("SUM(b.so_bal)")) return { rows: state.po };
    if (sql.includes("MAX(f_g)")) return { rows: [{ prd_name: "A", item: "94A", f_g: 3, unmovement: 0, updated_at: null }] };
    throw new Error("unexpected query");
  };
  const app = express();
  app.use(createPlanningOverviewRouter({ query, ...options }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const get = async (search = "") => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/table${search}`);
    return { status: response.status, body: await response.json() };
  };
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = () => {};
  console.error = () => {};
  try { await run({ get, queries, state }); } finally {
    console.warn = originalWarn;
    console.error = originalError;
    await new Promise((resolve) => server.close(resolve));
  }
}

test("days, startdate and item_prefix outside their limits are 400 before any query", async () => withOverview({}, async ({ get, queries }) => {
  for (const search of ["?days=0", `?days=${MAX_DAYS + 1}`, "?days=1.5", "?days=abc", "?days=-3",
    "?startdate=2026-02-30", "?startdate=01/12/2026", "?item_prefix=96", "?item_prefix=9"]) {
    const { status, body } = await get(search);
    assert.equal(status, 400, search);
    assert.equal(body.status, "ERROR", search);
  }
  assert.equal(queries.length, 0);
  assert.equal((await get(`?days=${MAX_DAYS}`)).status, 200);
}));

test("item_prefix is bound as a LIKE parameter, never spliced into the SQL", async () => withOverview({}, async ({ get, queries }) => {
  await get("?item_prefix=95&days=3");
  const po = queries.find((q) => q.sql.includes("SUM(b.so_bal)"));
  assert.deepEqual(po.params, ["2026-12-03", "95%"]);
  assert.match(po.sql, /LIKE \$2/);
}));

test("a repeated query parameter uses its first value", async () => withOverview({}, async ({ get }) => {
  const { body } = await get("?days=2&days=30&startdate=2026-12-05&startdate=2027-01-01");
  assert.equal(body.data.start, "2026-12-05");
  assert.equal(body.data.end, "2026-12-06");
}));

test("no open PO answers without reading supply", async () => withOverview({}, async ({ get, queries, state }) => {
  state.po = [];
  const { body } = await get();
  assert.deepEqual(body.data.products, []);
  assert.equal(body.message, "No open PO in this range.");
  assert.ok(!queries.some((q) => q.sql.includes("MAX(f_g)")));
}));

test("a range with no working day answers without reading PO", async () => {
  await withOverview({ loadWorkingCalendar: async () => ({ isWorking: () => false }) }, async ({ get, queries }) => {
    const { status, body } = await get("?days=3");
    assert.equal(status, 200);
    assert.deepEqual(body.data.days, []);
    assert.equal(body.message, "No working days in this range.");
    assert.equal(queries.length, 1, "only CURRENT_DATE");
  });
});

test("a calendar outage falls back to hiding Sundays and waits 60 s before trying again", async () => {
  let clock = 0, loads = 0, down = true;
  const loadWorkingCalendar = async () => {
    loads++;
    if (down) throw new Error("MariaDB unreachable");
    return { isWorking: () => true };
  };
  await withOverview({ loadWorkingCalendar, now: () => clock }, async ({ get, state }) => {
    state.today = "2026-11-28";
    const first = await get("?days=3");
    assert.equal(first.body.data.calendar, "fallback");
    assert.deepEqual(first.body.data.days.map((d) => d.date), ["2026-11-28", "2026-11-30"], "Sunday hidden");
    down = false;
    clock = 59999;
    assert.equal((await get("?days=3")).body.data.calendar, "fallback");
    assert.equal(loads, 1, "no retry inside the 60 s window");
    clock = 60000;
    const recovered = await get("?days=3");
    assert.equal(recovered.body.data.calendar, "working-calendar");
    assert.equal(recovered.body.data.days.length, 3);
    assert.equal(loads, 2);
  });
});

test("a database error is a 500 without database details", async () => withOverview({}, async ({ get, state }) => {
  state.fail = new Error("password authentication failed for user \"smart\"");
  const { status, body } = await get();
  assert.equal(status, 500);
  assert.equal(body.status, "ERROR");
  assert.doesNotMatch(JSON.stringify(body), /password|smart/);
}));

test("when connect is provided, PO and supply read on one REPEATABLE READ snapshot with COLLATE C", async () => {
  const clientSqls = [];
  let released = 0;
  const connect = async () => ({
    query: async (sql) => {
      clientSqls.push(sql.trim());
      if (sql.includes("SUM(b.so_bal)")) return { rows: [{ prd_name: "A", due_date: "2026-12-02", qty: 10 }] };
      if (sql.includes("MAX(f_g)")) return { rows: [{ prd_name: "A", item: "94A", f_g: 3, unmovement: 0, updated_at: null }] };
      return { rows: [] };
    },
    release: () => { released += 1; },
  });
  await withOverview({ connect }, async ({ get }) => {
    const { status, body } = await get("?days=3");
    assert.equal(status, 200);
    assert.equal(body.data.products.length, 1);
    assert.equal(released, 1);
    assert.equal(clientSqls[0], "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.equal(clientSqls[clientSqls.length - 1], "COMMIT");
    const supplySql = clientSqls.find((s) => s.includes("MAX(f_g)"));
    assert.match(supplySql, /COLLATE "C"/);
  });
});

test("when a snapshot query fails, the transaction rolls back and releases the client", async () => {
  const clientSqls = [];
  let released = 0;
  const connect = async () => ({
    query: async (sql) => {
      clientSqls.push(sql.trim());
      if (sql.includes("MAX(f_g)")) throw new Error("connection lost");
      if (sql.includes("SUM(b.so_bal)")) return { rows: [{ prd_name: "A", due_date: "2026-12-02", qty: 10 }] };
      return { rows: [] };
    },
    release: () => { released += 1; },
  });
  await withOverview({ connect }, async ({ get }) => {
    const { status } = await get("?days=3");
    assert.equal(status, 500);
    assert.equal(released, 1);
    assert.ok(clientSqls.includes("ROLLBACK"));
  });
});
