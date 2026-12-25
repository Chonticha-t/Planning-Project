import assert from "node:assert/strict";
import test from "node:test";
import type { PlanningSummaryRow } from "../types.ts";
import { dueDatesOfProduct } from "./assignDueDates.ts";

const row = (over: Partial<PlanningSummaryRow>): PlanningSummaryRow =>
  ({
    prd_name: "ABC-1",
    due_date: "2027-01-15",
    status: "wip",
    lot_no: "261000001",
    day_left: 20,
    priority: "TOP",
    ...over,
  }) as PlanningSummaryRow;

test("lists every due date of the product once, earliest first", () => {
  const list = dueDatesOfProduct(
    [
      row({ due_date: "2027-02-15", lot_no: "", status: "need wip", day_left: 51, priority: "LOW" }),
      row({}),
      row({ lot_no: "261000002" }),
      row({ due_date: "2026-12-30", day_left: 4 }),
    ],
    "ABC-1",
  );
  assert.deepEqual(list, [
    { due_date: "2026-12-30", day_left: 4, priority: "TOP" },
    { due_date: "2027-01-15", day_left: 20, priority: "TOP" },
    { due_date: "2027-02-15", day_left: 51, priority: "LOW" },
  ]);
});

test("leaves out the other products that the table search also finds", () => {
  const list = dueDatesOfProduct(
    [row({}), row({ prd_name: "ABC-1A", due_date: "2027-03-01" }), row({ prd_name: "XABC-1", due_date: "2027-04-01" })],
    "ABC-1",
  );
  assert.deepEqual(list.map((d) => d.due_date), ["2027-01-15"]);
});

test("leaves out Ready due dates and rows without a date", () => {
  const list = dueDatesOfProduct(
    [row({}), row({ due_date: "2027-01-20", status: "Ready" }), row({ due_date: "" })],
    "ABC-1",
  );
  assert.deepEqual(list.map((d) => d.due_date), ["2027-01-15"]);
});

test("a product with no rows has no due dates", () => {
  assert.deepEqual(dueDatesOfProduct([], "ABC-1"), []);
});
