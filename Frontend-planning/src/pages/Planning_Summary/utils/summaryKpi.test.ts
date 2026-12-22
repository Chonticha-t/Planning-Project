import assert from "node:assert/strict";
import test from "node:test";
import type { PlanningSummaryRow } from "../types.ts";
import { computeKPIFromRows } from "./summaryKpi.ts";

const row = (values: Partial<PlanningSummaryRow>) =>
  ({ prd_name: "PRD-A", due_date: "2026-12-23", status: "production plan", lot_status: "WIP", ...values }) as PlanningSummaryRow;

// Due 1 needs 100 and is covered by lots 1 and 2; due 2 needs 90, takes the rest of lot 2 and stays 60 short.
const rows = [
  row({ lot_no: "1", net_required_pcs: -100, cal_net_required: -100, net_wip_qty: 50 }),
  row({ lot_no: "2", net_required_pcs: -100, cal_net_required: -50, net_wip_qty: 80 }),
  row({ due_date: "2026-12-28", lot_no: "2", net_required_pcs: -90, cal_net_required: -90, net_wip_qty: 80 }),
  row({ due_date: "2026-12-28", lot_no: "", lot_status: "", status: "need wip", net_required_pcs: -90, cal_net_required: -60 }),
];

test("Net Required counts each product and due date once", () => {
  assert.equal(computeKPIFromRows(rows).total_net_required, -190);
  const other = row({ prd_name: "PRD-B", lot_no: "3", net_required_pcs: -10, net_wip_qty: 10 });
  assert.equal(computeKPIFromRows([...rows, other]).total_net_required, -200);
});

test("Net WIP and lot status count each lot once", () => {
  const kpi = computeKPIFromRows([...rows, row({ prd_name: "PRD-B", lot_no: "3", lot_status: "PENDING", net_wip_qty: 5 })]);
  assert.equal(kpi.total_net_wip, 135);
  assert.equal(kpi.total_lots, 3);
  assert.equal(kpi.wip_count, 2);
  assert.equal(kpi.pending_count, 1);
});

test("Still short is what is left after the allocated lots", () => {
  assert.equal(computeKPIFromRows(rows).still_short, -60);
  assert.equal(computeKPIFromRows(rows.slice(0, 2)).still_short, 0);
});

test("Still short is unknown when a filter hides the need wip rows", () => {
  const visible = rows.slice(0, 3);
  assert.equal(computeKPIFromRows(visible, { status: "production plan" }).still_short, null);
  assert.equal(computeKPIFromRows(visible, { gate_name: "FADL" }).still_short, null);
  assert.equal(computeKPIFromRows([rows[0]], { prd_name: "1" }).still_short, null);
  assert.equal(computeKPIFromRows(rows, { prd_name: "prd-a" }).still_short, -60);
  assert.equal(computeKPIFromRows([rows[3]], { status: "need wip" }).still_short, -60);
});
