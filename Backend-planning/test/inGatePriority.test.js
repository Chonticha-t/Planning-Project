const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createInGateRoutingRouter } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateRouting");
const { parsePriorityItems, resolvePriorities, calendarRange } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGatePriority");
const { createCalendarIndex } = require("../routes/10.17.87.244/Planning System/WorkingDayCalendar/workingCalendar");

const TODAY = "2026-12-21";
// Working days Mon–Sat; Sundays are holidays (both shifts).
const calendarRows = (start, end) => {
  const rows = [];
  for (let time = Date.parse(`${start}T00:00:00Z`); time <= Date.parse(`${end}T00:00:00Z`); time += 86400000) {
    const day = new Date(time);
    const wDate = `${String(day.getUTCDate()).padStart(2, "0")}/${String(day.getUTCMonth() + 1).padStart(2, "0")}/${day.getUTCFullYear()}`;
    const result = day.getUTCDay() === 0 ? "Holiday" : "Working day";
    rows.push({ w_date: wDate, w_w: "D/S", w_result: result }, { w_date: wDate, w_w: "N/S", w_result: result });
  }
  return rows;
};
const fakeCalendar = async (start, end) => ({ calendar: createCalendarIndex(calendarRows(start, end), start, end), maxAgeMs: 0 });

const shipRows = [
  { prd_name: "P-LATE", due_date: "2026-12-25", ship_to_p1: "2026-12-18" },
  { prd_name: "P-HIGH", due_date: "2026-12-26", ship_to_p1: "2026-12-23" },
  { prd_name: "P-TOP", due_date: "2026-12-31", ship_to_p1: "2026-12-28" },
  { prd_name: "P-WEEK", due_date: "2027-01-08", ship_to_p1: "2027-01-05" },
  { prd_name: "P-PLAN", due_date: "2027-01-31", ship_to_p1: "2027-01-25" },
];

test("priority follows Planning Summary: working days to Ship to P1", async () => {
  const items = shipRows.map((row) => ({ product: row.prd_name, dueDate: row.due_date }));
  const [start, end] = calendarRange(TODAY, shipRows);
  const { calendar } = await fakeCalendar(start, end);
  const results = resolvePriorities([...items, { product: "P-NONE", dueDate: "2026-12-30" }], shipRows, calendar, TODAY);
  assert.deepEqual(results.map((row) => [row.product, row.priority]), [
    ["P-LATE", "Urgent"], ["P-HIGH", "High"], ["P-TOP", "Top"], ["P-WEEK", "Next Week"], ["P-PLAN", "Next Plan"], ["P-NONE", null],
  ]);
  // Sunday 27/12 is not counted: Mon 21 → Mon 28 is 6 working days.
  assert.equal(results[2].dayLeft, 6);
});

test("items are validated and repeated pairs sent once", () => {
  assert.deepEqual(parsePriorityItems({ items: [{ product: " A ", dueDate: "2026-12-25T00:00:00" }, { product: "A", dueDate: "2026-12-25" }] }),
    [{ product: "A", dueDate: "2026-12-25" }]);
  assert.throws(() => parsePriorityItems({ items: [] }));
  assert.throws(() => parsePriorityItems({ items: [{ product: "A", dueDate: "25/12/2026" }] }));
});

test("POST /priority reads ship dates with parameters and needs no planner login", async () => {
  const queries = [];
  const pool = { query: async (sql, params) => {
    queries.push([sql, params]);
    if (sql.includes("CURRENT_DATE")) return { rows: [{ today: TODAY }] };
    return { rows: shipRows.slice(0, 2) };
  } };
  const app = express();
  app.use(express.json());
  app.use(createInGateRoutingRouter({ pool, loadCalendar: fakeCalendar }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const post = async (body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/priority`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const ok = await post({ items: [{ product: "P-LATE", dueDate: "2026-12-25" }, { product: "P-HIGH", dueDate: "2026-12-26" }] });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data.results.map((row) => row.priority), ["Urgent", "High"]);
    assert.deepEqual(queries[1][1], [["P-LATE", "P-HIGH"], ["2026-12-25", "2026-12-26"]]);
    assert.equal((await post({ items: [{ product: "X", dueDate: "bad" }] })).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
