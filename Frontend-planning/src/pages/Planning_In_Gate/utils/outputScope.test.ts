import test from "node:test";
import assert from "node:assert/strict";
import { classifyOutputProducts, monthLabel } from "./outputScope.ts";

const plan = [
  { product: "A", plannedDate: "2026-12-05" },
  { product: "A", plannedDate: "2027-01-10" },
  { product: "B", plannedDate: "2027-01-03" },
  { product: "C", plannedDate: "2026-10-20" },
  { product: "C", plannedDate: "2027-02-01" },
  { product: "D", plannedDate: "2026-11-30" },
  { product: "D", plannedDate: "2027-01-02" },
];

test("classifies products against the newest revision", () => {
  const result = classifyOutputProducts(plan, "2026-12", ["A", "B", "C", "D", "E"]);
  assert.deepEqual(result.get("A"), { status: "in_plan" });
  assert.deepEqual(result.get("B"), { status: "other_month", month: "2027-01" });
  assert.deepEqual(result.get("C"), { status: "other_month", month: "2027-02" });
  // Nov and Jan are equally close: the later month wins.
  assert.deepEqual(result.get("D"), { status: "other_month", month: "2027-01" });
  assert.deepEqual(result.get("E"), { status: "not_in_plan" });
});

test("an empty plan leaves every product outside it", () => {
  const result = classifyOutputProducts([], "2026-12", ["A"]);
  assert.deepEqual(result.get("A"), { status: "not_in_plan" });
});

test("closest month across a year boundary", () => {
  const result = classifyOutputProducts([{ product: "X", plannedDate: "2026-11-15" }, { product: "X", plannedDate: "2027-06-01" }], "2027-01", ["X"]);
  assert.deepEqual(result.get("X"), { status: "other_month", month: "2026-11" });
});

test("month labels", () => {
  assert.equal(monthLabel("2027-01"), "Jan 2027");
  assert.equal(monthLabel("2026-12"), "Dec 2026");
});
