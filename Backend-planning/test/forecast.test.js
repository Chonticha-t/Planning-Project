// Forecast API (legacy router): grouping weeks and products from deduplicated forecast rows.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");

const forecastPath = path.join(__dirname, "../routes/10.17.87.244/Planning System/Forecast/Forecast.js");

async function withForecast(rowsOrError, run) {
  const calls = [];
  const pool = {
    async query(sql) {
      calls.push(sql);
      if (rowsOrError instanceof Error) throw rowsOrError;
      return { rows: rowsOrError };
    },
  };
  const context = {
    module: { exports: {} },
    require: (name) => (name === "../../config" ? { pool_smart: pool } : require(name)),
    console: { error() {} },
  };
  vm.runInNewContext(fs.readFileSync(forecastPath, "utf8"), context, { filename: forecastPath });
  const app = express();
  app.use("/forecast", context.module.exports);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/forecast`);
    await run({ status: response.status, body: await response.json(), headers: response.headers, calls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const row = (overrides = {}) => ({
  product: "PRD-A", prd_type: "E-FPC", customer: "CUST", week_no: "WK2649", input_date: "2026-11-30",
  fc_qty_pcs: 1000, pcs_lot: 500, updated_ts: "2026-11-30T01:00:00.000Z", updated_date_str: "30/11/2026",
  updated_time_str: "08:00", today_str: "2026-12-02", ...overrides,
});

test("no forecast rows gives empty weeks and products and no last update", async () => withForecast([], async ({ status, body, headers }) => {
  assert.equal(status, 200);
  assert.deepEqual(body, { status: "OK", lastUpdated: { date: "-", time: "", iso: null }, weeks: [], products: [] });
  assert.match(headers.get("cache-control"), /no-store/);
}));

test("weeks are sorted by code and their short number drops the WKyy prefix", async () => withForecast([
  row({ week_no: "WK2702", input_date: "2027-01-11" }),
  row({ week_no: "WK2649", input_date: "2026-11-30" }),
  row({ week_no: "WK2652", input_date: "2026-12-21" }),
  row({ week_no: "X7", input_date: null }),
], async ({ body }) => {
  assert.deepEqual(body.weeks.map((w) => [w.code, w.shortNum]),
    [["WK2649", "49"], ["WK2652", "52"], ["WK2702", "02"], ["X7", "X7"]]);
}));

test("the current week is the latest week that started on or before today", async () => withForecast([
  row({ week_no: "WK2648", input_date: "2026-11-23" }),
  row({ week_no: "WK2649", input_date: "2026-11-30" }),
  row({ week_no: "WK2650", input_date: "2026-12-02" }),
  row({ week_no: "WK2651", input_date: "2026-12-07" }),
], async ({ body }) => {
  assert.deepEqual(body.weeks.filter((w) => w.isCurrentWeek).map((w) => w.code), ["WK2650"], "a week starting today is current");
}));

test("with every week in the future, the first week is marked current", async () => withForecast([
  row({ week_no: "WK2651", input_date: "2026-12-14" }),
  row({ week_no: "WK2652", input_date: "2026-12-21" }),
], async ({ body }) => {
  assert.deepEqual(body.weeks.map((w) => w.isCurrentWeek), [true, false]);
}));

test("a week's input date is taken from a later row when the first row had none", async () => withForecast([
  row({ product: "A", input_date: null }),
  row({ product: "B", input_date: "2026-11-30" }),
], async ({ body }) => {
  assert.equal(body.weeks[0].inputDate, "2026-11-30");
}));

test("the same product name under two product types stays two products", async () => withForecast([
  row({ prd_type: "E-FPC", fc_qty_pcs: 100 }),
  row({ prd_type: "M-SMT", fc_qty_pcs: 200 }),
], async ({ body }) => {
  assert.deepEqual(body.products.map((p) => [p.prdType, p.weeklyPcs.WK2649]), [["E-FPC", 100], ["M-SMT", 200]]);
}));

test("zero, missing and non-numeric quantities leave the week empty instead of NaN", async () => withForecast([
  row({ week_no: "WK2649", fc_qty_pcs: 0 }),
  row({ week_no: "WK2650", fc_qty_pcs: null }),
  row({ week_no: "WK2651", fc_qty_pcs: "abc" }),
  row({ week_no: "WK2652", fc_qty_pcs: "1500" }),
], async ({ body }) => {
  assert.deepEqual(body.products[0].weeklyPcs, { WK2652: 1500 });
}));

test("pcs per lot comes from the first row that has one", async () => withForecast([
  row({ week_no: "WK2649", pcs_lot: null }),
  row({ week_no: "WK2650", pcs_lot: "250" }),
  row({ week_no: "WK2651", pcs_lot: 999 }),
], async ({ body }) => {
  assert.equal(body.products[0].pcsLot, 250);
}));

test("last update is the newest timestamp, whatever the row order", async () => withForecast([
  row({ updated_ts: "2026-11-30T01:00:00.000Z", updated_date_str: "30/11/2026", updated_time_str: "08:00" }),
  row({ product: "B", updated_ts: "2026-12-01T05:30:00.000Z", updated_date_str: "01/12/2026", updated_time_str: "12:30" }),
  row({ product: "C", updated_ts: null }),
  row({ product: "D", updated_ts: "2026-11-01T00:00:00.000Z", updated_date_str: "01/11/2026", updated_time_str: "07:00" }),
], async ({ body }) => {
  assert.deepEqual(body.lastUpdated, { date: "01/12/2026", time: "12:30", iso: "2026-12-01T05:30:00.000Z" });
}));

test("a database error answers 500 in the standard error envelope", async () => withForecast(new Error("boom"), async ({ status, body }) => {
  assert.equal(status, 500);
  assert.equal(body.status, "ERROR");
}));

test("a database error does not send database details to the browser", {
  todo: "Forecast.js returns err.message in the 500 response; other modules hide it",
}, async () => withForecast(new Error("password authentication failed for user \"smart\""), async ({ body }) => {
  assert.doesNotMatch(JSON.stringify(body), /password|smart/);
}));
