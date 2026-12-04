/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateSkipWaterfallImpact,
  getStockSkipState,
  isOprProduct,
  isSkipPastDue,
  stockSkipAction,
} from "./utils.ts";

test("isOprProduct matches product names starting with OPR, ignoring case and spaces", () => {
  assert.equal(isOprProduct("OPR-100"), true);
  assert.equal(isOprProduct(" opr100 "), true);
  assert.equal(isOprProduct("CAD-OPR"), false);
  assert.equal(isOprProduct(""), false);
  assert.equal(isOprProduct(null), false);
});

test("stockSkipAction offers Skip only for upcoming OPR rows that have a quantity to calculate", () => {
  const row = { prd_name: "OPR-100", due_date: "2026-12-10", po_bal: 500, status: "ready" };
  assert.equal(stockSkipAction(row, "2026-12-04"), "skip");
  assert.equal(stockSkipAction({ ...row, status: "production plan" }, "2026-12-04"), "skip");
  assert.equal(stockSkipAction({ ...row, due_date: "2026-12-01" }, "2026-12-04"), null);
  assert.equal(isSkipPastDue({ ...row, due_date: "2026-12-01" }, "2026-12-04"), true);
  assert.equal(isSkipPastDue(row, "2026-12-04"), false);
  assert.equal(stockSkipAction({ ...row, prd_name: "CAD-100" }, "2026-12-04"), null);
  assert.equal(stockSkipAction({ ...row, po_bal: 0, status: "so return" }, "2026-12-04"), null);
  assert.equal(stockSkipAction({ ...row, po_bal: 0 }, "2026-12-04"), null);
});

test("stockSkipAction offers Undo for a skipped row, also while it is still pending", () => {
  const row = { prd_name: "OPR-100", due_date: "2026-12-10", po_bal: 500, status: "skipped", stock_skip_set: true };
  assert.equal(stockSkipAction(row, "2026-12-04"), "undo");
  assert.equal(stockSkipAction({ ...row, status: "ready" }, "2026-12-04"), "undo");
  // An Undo that so_balance has not applied yet: the row is still 'skipped' but no longer set
  assert.equal(stockSkipAction({ ...row, stock_skip_set: false }, "2026-12-04"), "skip");
});

test("getStockSkipState distinguishes skipped, pending_skip, pending_undo, and none", () => {
  assert.equal(getStockSkipState({ status: "production plan", stock_skip_set: false, stock_skip_pending: false }), "none");
  assert.equal(getStockSkipState({ status: "production plan", stock_skip_set: true, stock_skip_pending: true }), "pending_skip");
  assert.equal(getStockSkipState({ status: "skipped", stock_skip_set: false, stock_skip_pending: true }), "pending_undo");
  assert.equal(getStockSkipState({ status: "skipped", stock_skip_set: true, stock_skip_pending: false }), "skipped");
});

test("estimateSkipWaterfallImpact cascades freed stock across later active due dates", () => {
  const rows = [
    { prd_name: "OPR-100", due_date: "2026-12-05", po_bal: 500, net_required_pcs: 0, status: "ready", stock_skip_set: false },
    { prd_name: "OPR-100", due_date: "2026-12-10", po_bal: 400, net_required_pcs: -300, status: "production plan", stock_skip_set: false },
    { prd_name: "OPR-100", due_date: "2026-12-12", po_bal: 400, net_required_pcs: -400, status: "production plan", stock_skip_set: true },
    { prd_name: "OPR-100", due_date: "2026-12-15", po_bal: 600, net_required_pcs: -600, status: "production plan", stock_skip_set: false },
  ];
  const impact = estimateSkipWaterfallImpact(rows, rows[0]);
  assert.equal(impact.freedStock, 500);
  assert.deepEqual(impact.affectedDueDates, [
    { due_date: "2026-12-10", beforeNetReq: 300, absorbedStock: 300, afterNetReq: 0 },
    { due_date: "2026-12-15", beforeNetReq: 600, absorbedStock: 200, afterNetReq: 400 },
  ]);
  assert.equal(impact.remainingUnabsorbed, 0);
});
