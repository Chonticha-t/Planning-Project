/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC,
  createLatestRequestGate,
  estimateSkipWaterfallImpact,
  formatIntervalLabel,
  formatWaitDuration,
  getRecalcCountdown,
  getStockSkipState,
  isOprProduct,
  isSkipPastDue,
  parseLocalTimestampMs,
  STATUS_LABEL,
  statusText,
  stockSkipAction,
} from "./soBalanceUtils.ts";

test("2Z and OPR due dates are both shown as PO Return, told apart by their tag", () => {
  assert.equal(STATUS_LABEL["so return"].label, "PO Return");
  assert.equal(STATUS_LABEL.skipped.label, "PO Return");
  assert.equal(statusText("so return"), "PO Return (2Z)");
  assert.equal(statusText("skipped"), "PO Return (OPR)");
  assert.equal(statusText("ready"), "Ready");
  assert.equal(statusText("production plan"), "Production Plan");
  assert.equal(statusText("something new"), "something new");
  assert.equal(statusText("constructor"), "constructor");
});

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

test("getRecalcCountdown counts down from DB elapsed time, transitions to recalculating, then delayed", () => {
  const baseMs = 1_700_000_000_000;
  const meta = {
    lastUpdatedAt: "2026-12-08 13:10:00",
    elapsedSec: 40,
    intervalSec: 120,
    syncedAtMs: baseMs,
  };

  // Immediately after sync: 80s remaining
  assert.deepEqual(getRecalcCountdown(meta, baseMs), {
    phase: "counting",
    remainingSec: 80,
    intervalSec: 120,
    lastUpdatedAt: "2026-12-08 13:10:00",
  });

  // 79.2s later -> 0.8s remaining -> rounds up to 1s
  assert.equal(getRecalcCountdown(meta, baseMs + 79_200).remainingSec, 1);

  // At 80s later (elapsed = 120s) -> recalculating phase during grace window
  assert.equal(getRecalcCountdown(meta, baseMs + 80_000).phase, "recalculating");
  assert.equal(getRecalcCountdown(meta, baseMs + 135_000).phase, "recalculating");

  // Past interval + grace window (> 180s elapsed) -> delayed
  assert.equal(getRecalcCountdown(meta, baseMs + 145_000).phase, "delayed");

  // Missing metadata -> unknown with the default interval: so_balance.py runs every 5 minutes
  const unknown = getRecalcCountdown(null, baseMs);
  assert.equal(unknown.phase, "unknown");
  assert.equal(unknown.intervalSec, DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC);
  assert.equal(DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC, 300);
});

test("formatWaitDuration, formatIntervalLabel, and parseLocalTimestampMs format English waiting times", () => {
  assert.equal(formatWaitDuration(120), "2m 00s");
  assert.equal(formatWaitDuration(84), "1m 24s");
  assert.equal(formatWaitDuration(60), "1m 00s");
  assert.equal(formatWaitDuration(59), "59s");
  assert.equal(formatWaitDuration(5), "5s");
  assert.equal(formatWaitDuration(0), "0s");
  assert.equal(formatWaitDuration(3660), "1h 01m");

  assert.equal(formatIntervalLabel(120), "2 min");
  assert.equal(formatIntervalLabel(60), "1 min");
  assert.equal(formatIntervalLabel(90), "90s");

  assert.ok(parseLocalTimestampMs("2026-12-08 13:10:00") !== null);
  assert.equal(parseLocalTimestampMs("invalid"), null);
  assert.equal(parseLocalTimestampMs(null), null);
});

test("createLatestRequestGate lets only the newest request apply its response", () => {
  const gate = createLatestRequestGate();
  const first = gate.begin(); // user filter A, still loading
  const second = gate.begin(); // silent SSE refresh
  const third = gate.begin(); // user filter B
  // filter A answers last: it must not overwrite filter B's rows
  assert.equal(gate.isLatest(first), false);
  assert.equal(gate.isLatest(second), false);
  assert.equal(gate.isLatest(third), true);
  const fourth = gate.begin();
  assert.equal(gate.isLatest(third), false);
  assert.equal(gate.isLatest(fourth), true);
});
