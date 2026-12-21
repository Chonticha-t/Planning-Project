/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { observedMonth, planVsActual, observedTotals, validateMonthlyOutput, validateOutputLots } from "./monthlyOutput.ts";
import type { OutputGroup, OutputSelection } from "./monthlyOutput.ts";

const row: OutputGroup = { gate: "GATE_A", product: "PRODUCT_A", date: "2026-11-12", shift: "N/S", lots: 2, pcs: 100, sheets: 10.2 };
const checkedAt = "2026-11-13T01:00:00.000Z";
const payload = () => ({ month: "2026-11", category: "ALL", search: "", checkedAt,
  coverage: "observed_only", rows: [row], workToday: "2026-11-13", firstRecordedAt: checkedAt, lastRecordedAt: checkedAt,
  shiftRules: [{ timeZone: "Asia/Bangkok", dayStart: "08:00:00", nightStart: "20:00:00" }] });

test("absence, unknown quantity and confirmed zero are distinct", () => {
  assert.equal(observedTotals([], "pcs").total, null);
  assert.equal(observedTotals([{ ...row, pcs: null }], "pcs").total, null);
  assert.equal(observedTotals([{ ...row, pcs: 0 }], "pcs").total, 0);
  assert.equal(observedTotals([{ ...row, pcs: null }], "lots").total, 2);
  assert.equal(observedTotals([row, { ...row, pcs: null }], "pcs").total, null);
});

test("night-only output, actual-only products and dates remain visible without a saved plan or calendar", () => {
  const result = observedMonth([row, { ...row, product: "UNPLANNED", date: "2026-11-15", sheets: 2.2 }], "sheets");
  assert.equal(result.ds, null);
  assert.equal(result.hasDs, false);
  assert.equal(result.hasNs, true);
  assert.equal(result.products.has("UNPLANNED"), true);
  assert.equal(result.dates.has("2026-11-15"), true);
  assert.equal(result.cells.get(JSON.stringify(["PRODUCT_A", "2026-11-12"]))?.total, 10.2);
  assert.ok(Math.abs(result.total! - 12.4) < 1e-9, "sheets are not rounded per record");
});

test("summary response validation rejects stale scopes, duplicates and malformed data", () => {
  assert.equal(validateMonthlyOutput(payload(), "2026-11", "ALL", "").rows.length, 1);
  for (const value of [{ ...payload(), month: "2026-10" }, { ...payload(), category: "SMT" },
    { ...payload(), rows: [row, row] }, { ...payload(), rows: [{ ...row, pcs: -1 }] },
    { ...payload(), rows: [{ ...row, date: "2026-11-31" }] }, { ...payload(), rows: [{ ...row, shift: "X" }] },
    { ...payload(), shiftRules: [{ timeZone: "Invalid", dayStart: "08:00:00", nightStart: "20:00:00" }] }]) {
    assert.throws(() => validateMonthlyOutput(value, "2026-11", "ALL", ""));
  }
});

test("detail pages must match the selected gate, date, product, snapshot and descending cursor", () => {
  const selection: OutputSelection = { month: "2026-11", category: "ALL", search: "", gate: "GATE_A", date: row.date, product: row.product, asOf: checkedAt };
  const detail = { id: "10", gate: row.gate, product: row.product, lot: "LOT_A", nextGate: "GATE_B", date: row.date,
    shift: row.shift, pcs: null, sheets: null, outAt: checkedAt, timeZone: "Asia/Bangkok" };
  const page = { month: selection.month, category: "ALL", search: "", checkedAt, rows: [detail], nextCursor: null };
  assert.equal(validateOutputLots(page, selection, "11").rows[0].pcs, null);
  for (const value of [{ ...page, checkedAt: "2026-11-13T02:00:00.000Z" },
    { ...page, rows: [{ ...detail, gate: "OTHER" }] }, { ...page, rows: [detail, detail] },
    { ...page, nextCursor: "9" }, { ...page, rows: [{ ...detail, product: "OTHER" }] }]) {
    assert.throws(() => validateOutputLots(value, selection, "11"));
  }
  assert.throws(() => validateOutputLots(page, selection, "10"));
});

const planDay = (date: string, plan: number | null, ds: number | null = 0, ns: number | null = 0) =>
  ({ date, plan, shifts: { ds, ns, hasDs: (ds ?? 1) > 0, hasNs: (ns ?? 1) > 0 } });

test("plan vs actual sums the days before today and counts past days below plan", () => {
  const actual = observedMonth([
    { ...row, date: "2026-11-20", shift: "D/S", lots: 6, pcs: 600, sheets: 60 },
    { ...row, date: "2026-11-20", shift: "N/S", lots: 6, pcs: 600, sheets: 60 },
    { ...row, date: "2026-11-21", shift: "D/S", lots: 7, pcs: 700, sheets: 70 },
    { ...row, date: "2026-11-23", shift: "N/S", lots: 6, pcs: 600, sheets: 60 },
    { ...row, date: "2026-11-24", shift: "D/S", lots: 3, pcs: 300, sheets: 30 },
  ], "lots");
  const days = [
    planDay("2026-11-19", 5, 5, 0),   // past, planned, no output
    planDay("2026-11-20", 10, 5, 5),  // past, 12 >= 10 -> met
    planDay("2026-11-21", 10, 6, 4),  // past, 7 < 10 -> below
    planDay("2026-11-22", 0),         // past, no plan
    planDay("2026-11-23", 8, 4, 4),   // past, 6 < 8 -> below
    planDay("2026-11-24", 10, 5, 5),  // today -> not counted
    planDay("2026-11-25", 10, 5, 5),  // future -> not counted
  ];
  const all = planVsActual(days, actual.dates, "2026-11-24", true);
  assert.equal(all.plan, 33);
  assert.equal(all.actual, 25);
  assert.equal(all.diff, -8);
  assert.equal(all.monthPlan, 53);
  assert.equal(all.fromDate, "2026-11-19");
  assert.equal(all.toDate, "2026-11-23");
  assert.equal(all.belowPlanDays, 2);
  assert.equal(all.comparedPlanDays, 3);
  assert.equal(all.noOutputPlanDays, 1);
  assert.deepEqual(all.belowPlanDates, ["2026-11-21", "2026-11-23"]);

  // Day shift only: 19 no output, 20 6>=5, 21 7>=6, 23 plan 4 with no D/S output.
  const ds = planVsActual(days, actual.dates, "2026-11-24", true, "ds");
  assert.equal(ds.plan, 20);
  assert.equal(ds.actual, 13);
  assert.equal(ds.belowPlanDays, 0);
  assert.equal(ds.comparedPlanDays, 2);
  assert.equal(ds.noOutputPlanDays, 2);

  const ns = planVsActual(days, actual.dates, "2026-11-24", true, "ns");
  assert.equal(ns.plan, 13);
  assert.equal(ns.actual, 12);
  assert.equal(ns.belowPlanDays, 0);
  assert.equal(ns.noOutputPlanDays, 1); // 21: N/S planned, nothing observed

  const noPlan = planVsActual(days, actual.dates, "2026-11-24", false);
  assert.equal(noPlan.plan, null);
  assert.equal(noPlan.diff, null);
  assert.equal(noPlan.actual, 25);
  assert.equal(noPlan.comparedPlanDays, 0);
});

test("plan vs actual keeps unknown quantities unknown and handles a month not started", () => {
  const unknownQty = observedMonth([{ ...row, date: "2026-11-21", pcs: null }], "pcs");
  const unknown = planVsActual([planDay("2026-11-21", 100, 100, 0)], unknownQty.dates, "2026-11-24", true);
  assert.equal(unknown.actual, null);
  assert.equal(unknown.diff, null);
  assert.equal(unknown.comparedPlanDays, 0);

  const ahead = planVsActual([planDay("2026-12-01", 4, 4, 0)], new Map(), "2026-11-24", true);
  assert.equal(ahead.plan, null);
  assert.equal(ahead.actual, null);
  assert.equal(ahead.monthPlan, 4);
  assert.equal(ahead.fromDate, null);
});

test("validators enforce the matching plan scope when In Plan only is active", () => {
  const planId = "current";
  const otherId = "2026-11-30";
  assert.equal(validateMonthlyOutput({ ...payload(), plan: planId }, "2026-11", "ALL", "", planId).plan, planId);
  assert.throws(() => validateMonthlyOutput(payload(), "2026-11", "ALL", "", planId));
  assert.throws(() => validateMonthlyOutput({ ...payload(), plan: otherId }, "2026-11", "ALL", "", planId));
  assert.throws(() => validateMonthlyOutput({ ...payload(), plan: planId }, "2026-11", "ALL", "", null));

  const selection: OutputSelection = { month: "2026-11", category: "ALL", search: "", gate: "GATE_A", date: row.date, product: row.product, asOf: checkedAt, plan: planId };
  const detail = { id: "10", gate: row.gate, product: row.product, lot: "LOT_A", nextGate: "GATE_B", date: row.date,
    shift: row.shift, pcs: null, sheets: null, outAt: checkedAt, timeZone: "Asia/Bangkok" };
  const page = { month: selection.month, category: "ALL", search: "", checkedAt, plan: planId, rows: [detail], nextCursor: null };
  assert.equal(validateOutputLots(page, selection).plan, planId);
  assert.throws(() => validateOutputLots({ ...page, plan: otherId }, selection));
  assert.throws(() => validateOutputLots({ ...page, plan: undefined }, selection));
});
