const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createInGateRoutingRouter } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateRouting");
const { parsePriorityItems, resolvePriorities, normalizePriority } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGatePriority");

const TODAY = "2026-12-22";

const summaryRows = [
  // Already inside FFPC: Planning Summary stores priority = "Normal" → no badge
  { prd_name: "SYG-176L-0A", due_date: "2027-01-05", lot_no: "261059901", priority: "Normal", day_left: null, ship_to_p1: "2026-12-18" },
  // Same product & due date, still PRE_FFPC: Planning Summary stores priority = "Urgent"
  { prd_name: "SYG-176L-0A", due_date: "2027-01-05", lot_no: "261059999", priority: "Urgent", day_left: -3, ship_to_p1: "2026-12-18" },
  // Need WIP row (lot_no = null)
  { prd_name: "SYG-176L-0A", due_date: "2027-01-05", lot_no: null, priority: "High", day_left: 2, ship_to_p1: "2026-12-24" },
  { prd_name: "P-TOP", due_date: "2026-12-31", lot_no: "LOT-TOP", priority: "Top", day_left: 6, ship_to_p1: "2026-12-28" },
  { prd_name: "P-WEEK", due_date: "2027-01-08", lot_no: "LOT-WEEK", priority: "Next Week", day_left: 10, ship_to_p1: "2027-01-05" },
  { prd_name: "P-MOVED", due_date: "2027-01-12", lot_no: "LOT-MOVED", priority: "High", day_left: 1, ship_to_p1: "2026-12-23" },
];

test("priority matches planning_summary per lot: FFPC Normal gets null, PRE_FFPC & Need WIP keep their priority", () => {
  const results = resolvePriorities([
    { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: "261059901" },
    { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: "261059999" },
    { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: null },
    { product: "P-TOP", dueDate: "2026-12-31", lotNo: "LOT-TOP" },
    { product: "P-WEEK", dueDate: "2027-01-08", lotNo: "LOT-WEEK" },
    // Lot whose due date changed in Planning Summary falls back to (prd_name, lot_no)
    { product: "P-MOVED", dueDate: "2027-01-09", lotNo: "LOT-MOVED" },
    { product: "P-NONE", dueDate: "2026-12-30", lotNo: "LOT-NONE" },
  ], summaryRows);
  assert.deepEqual(results.map((row) => [row.product, row.lotNo, row.priority]), [
    ["SYG-176L-0A", "261059901", null],
    ["SYG-176L-0A", "261059999", "Urgent"],
    ["SYG-176L-0A", null, "High"],
    ["P-TOP", "LOT-TOP", "Top"],
    ["P-WEEK", "LOT-WEEK", "Next Week"],
    ["P-MOVED", "LOT-MOVED", "High"],
    ["P-NONE", "LOT-NONE", null],
  ]);
  assert.equal(normalizePriority("P1"), "Urgent");
  assert.equal(normalizePriority("P2"), "High");
  assert.equal(normalizePriority("Normal"), null);
});

test("items are validated and repeated (product, dueDate, lotNo) entries sent once", () => {
  assert.deepEqual(
    parsePriorityItems({
      items: [
        { product: " A ", dueDate: "2026-12-25T00:00:00", lotNo: " L1 " },
        { product: "A", dueDate: "2026-12-25", lotNo: "L1" },
        { product: "A", dueDate: "2026-12-25", lotNo: null },
      ],
    }),
    [
      { product: "A", dueDate: "2026-12-25", lotNo: "L1" },
      { product: "A", dueDate: "2026-12-25", lotNo: null },
    ],
  );
  assert.throws(() => parsePriorityItems({ items: [] }));
  assert.throws(() => parsePriorityItems({ items: [{ product: "A", dueDate: "25/12/2026" }] }));
  assert.throws(() => parsePriorityItems({ items: [{ product: "A", dueDate: "2026-12-25", lotNo: 123 }] }));
});

test("POST /priority reads planning_summary directly with parameters and needs no planner login", async () => {
  const queries = [];
  const pool = { query: async (sql, params) => {
    queries.push([sql, params]);
    if (sql.includes("CURRENT_DATE")) return { rows: [{ today: TODAY }] };
    return { rows: summaryRows.slice(0, 3) };
  } };
  const app = express();
  app.use(express.json());
  app.use(createInGateRoutingRouter({ pool }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const post = async (body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/priority`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const ok = await post({
      items: [
        { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: "261059901" },
        { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: "261059999" },
        { product: "SYG-176L-0A", dueDate: "2027-01-05", lotNo: null },
      ],
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.data.results.map((row) => row.priority), [null, "Urgent", "High"]);
    assert.deepEqual(queries[1][1], [["SYG-176L-0A"], ["2027-01-05"], ["261059901", "261059999"]]);
    assert.equal((await post({ items: [{ product: "X", dueDate: "bad" }] })).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
