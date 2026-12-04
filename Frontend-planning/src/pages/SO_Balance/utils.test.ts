/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { isOprProduct, stockSkipAction } from "./utils.ts";

test("isOprProduct matches product names starting with OPR, ignoring case and spaces", () => {
  assert.equal(isOprProduct("OPR-100"), true);
  assert.equal(isOprProduct(" opr100 "), true);
  assert.equal(isOprProduct("CAD-OPR"), false);
  assert.equal(isOprProduct(""), false);
  assert.equal(isOprProduct(null), false);
});

test("stockSkipAction offers Skip only for OPR rows that have a quantity to calculate", () => {
  const row = { prd_name: "OPR-100", po_bal: 500, status: "ready" };
  assert.equal(stockSkipAction(row), "skip");
  assert.equal(stockSkipAction({ ...row, status: "production plan" }), "skip");
  assert.equal(stockSkipAction({ ...row, prd_name: "CAD-100" }), null);
  assert.equal(stockSkipAction({ ...row, po_bal: 0, status: "so return" }), null);
  assert.equal(stockSkipAction({ ...row, po_bal: 0 }), null);
});

test("stockSkipAction offers Undo for a skipped row, also while it is still pending", () => {
  const row = { prd_name: "OPR-100", po_bal: 500, status: "skipped", stock_skip_set: true };
  assert.equal(stockSkipAction(row), "undo");
  assert.equal(stockSkipAction({ ...row, status: "ready" }), "undo");
  // An Undo that so_balance has not applied yet: the row is still 'skipped' but no longer set
  assert.equal(stockSkipAction({ ...row, stock_skip_set: false }), "skip");
});
