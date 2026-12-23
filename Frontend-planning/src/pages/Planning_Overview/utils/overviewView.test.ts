/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { OverviewProduct } from "../types.ts";
import {
  addDays,
  computeKpi,
  dayLabel,
  filterByUnit,
  filterProducts,
  rangeLabel,
} from "./overviewView.ts";

const product = (overrides: Partial<OverviewProduct> = {}): OverviewProduct => ({
  prd_name: "Model A", item: "94A", type: "FPC", fg_stock: 100, f_g: 100, unmovement: 0,
  wip_qty: 50, wip_lots: 2, wip_lots_no_yield: 0,
  po_new: [0, 200], po_cum: [0, 200], bl: [150, -50], first_short: 1, end_bl: -50,
  ...overrides,
});

test("labels match the design: 23-Nov headers and a 23 Nov – 6 Dec 2026 range", () => {
  assert.equal(dayLabel("2026-11-23"), "23-Nov");
  assert.equal(rangeLabel("2026-11-23", "2026-12-06"), "23 Nov – 6 Dec 2026");
  assert.equal(rangeLabel("2026-12-28", "2027-01-03"), "28 Dec 2026 – 3 Jan 2027");
  assert.equal(addDays("2026-11-23", 13), "2026-12-06");
});

test("unit and search filters combine", () => {
  const rows = [
    product(),
    product({ prd_name: "Model B", type: "SMT" }),
    product({ prd_name: "Model C", first_short: -1, end_bl: 10, bl: [150, 10] }),
  ];
  assert.deepEqual(filterByUnit(rows, "SMT").map((r) => r.prd_name), ["Model B"]);
  assert.deepEqual(filterProducts(rows, "model c").map((r) => r.prd_name), ["Model C"]);
});

test("KPIs count short products and total shortage at the end of the range", () => {
  const kpi = computeKpi([
    product(),
    product({ prd_name: "Model C", first_short: -1, end_bl: 10, po_cum: [0, 40] }),
  ]);
  assert.equal(kpi.products, 2);
  assert.equal(kpi.short, 1);
  assert.equal(kpi.enough, 1);
  assert.equal(kpi.shortPcs, 50);
  assert.equal(kpi.po, 240);
  assert.equal(kpi.fgStock, 200);
});
