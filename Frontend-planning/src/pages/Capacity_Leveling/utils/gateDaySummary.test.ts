/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { ApiCard, CapacityDay, LevelingData, ShiftCapacity } from "../types";
import { buildGrid, cellLotLoads, toLotItem } from "./levelingCalculations.ts";
import { buildGateDaySummary, hoursText } from "./gateDaySummary.ts";

const DATE = "2026-11-16";

const card = (id: string, prdName: string, loadMin: number): ApiCard => ({
  id, workKey: id, gate: "AT-FIN", prdName, lotNo: id, item: null, qty: 1000, sheets: 84, status: "production plan",
  gateState: "in_gate", processGroup: "EFPC_AUTO", currentGate: "AT-FIN", currentProc: "A", isHold: false,
  dueDate: "2026-11-25", arriveBy: DATE, mustOut: "2026-11-18", baseDate: DATE, plannedDate: DATE, moved: false,
  overdue: false, sourceChanged: false, prevGate: "AT-FADL", prevDate: DATE, nextGate: "W/H", nextDate: "2026-11-19",
  loadMin, leadDays: 1, standardShiftMin: { day: 465, night: 465 },
});

// One open shift with its lines and people, as the backend's effectiveShift returns it.
const shift = (mc: number, manpower: number | null): ShiftCapacity => ({
  open: true, otOn: false, capacityMin: mc * 465, mc, manpower,
  ...(manpower !== null ? { peopleCapacityMin: manpower * 465 } : {}),
});

const capacityDay = (mc: number, manpower: number | null): CapacityDay => ({
  off: false, hasOt: false, capacityMin: mc * 930,
  ...(manpower !== null ? { peopleCapacityMin: manpower * 930 } : {}),
  shifts: { day: shift(mc, manpower), night: shift(mc, manpower) },
});

// The mentor's example: 20 ICI lots (UPH 1,570, MP 2) and 8 EPP lots (UPH 104, no MP -> 4), 1,000 pcs each.
const summaryFor = (mc: number, manpower: number | null) => {
  const cards = [
    ...Array.from({ length: 20 }, (_, i) => card(`ICI-${i}`, "ICI-076S-1B", 19.11)),
    ...Array.from({ length: 8 }, (_, i) => card(`EPP-${i}`, "EPP-524W-0A", 144.23)),
  ];
  const day = capacityDay(mc, manpower);
  const data: LevelingData = {
    today: DATE,
    days: [{ date: DATE, isWorking: true }],
    calendarDays: [{ date: DATE, isWorking: true }],
    gates: [{ gate: "AT-FIN", group: "FPC", standardShiftMin: { day: 465, night: 465 } }],
    capacity: { "AT-FIN": { [DATE]: day } },
    arrivalRows: cards.map((item, index) => ({
      pri: index, gate_order: 1, prd_name: item.prdName, item: null, lot_no: item.lotNo, due_date: item.dueDate,
      status: item.status, qty: 1000, pcs_per_sheet: 12, gate_name: "AT-FIN", gate_state: "in_gate",
      process_group: "EFPC_AUTO", arrive_by: DATE, must_out: item.mustOut, next_gate: "W/H", lead_days: 1,
      workKey: item.workKey, route_runtime_min: item.loadMin,
      ...(item.prdName.startsWith("ICI") ? { route_mp: 2 } : {}),
    })),
    undatedArrivalCount: 0, loadBasis: "summary_gate_arrivals_v1",
    cards, orphanMoves: [], undatedCount: 0, duplicateWorkCount: 0,
    calculationMethod: "gate_arrival_max_target_v1", legacyPlanAvailable: false, revisions: [],
  };
  const grid = buildGrid(data, cards.map(toLotItem));
  return buildGateDaySummary(grid[0].gates["AT-FIN"], day, cellLotLoads(grid, DATE, "AT-FIN"));
};

test("people short: 2 lines, 6 people a shift -> lines 83%, people 96%; add 1 person or move 1 EPP lot", () => {
  const summary = summaryFor(2, 6);
  assert.equal(summary.lotCount, 28);
  // The product that takes the most people per lot comes first.
  assert.deepEqual(summary.products.map((p) => [p.prdName, p.lots, p.mp, Math.round(p.peopleMinPerLot!)]), [
    ["EPP-524W-0A", 8, 4, 577],
    ["ICI-076S-1B", 20, 2, 38],
  ]);
  assert.deepEqual([summary.line.pct, summary.line.status], [83, "yellow"]);
  assert.deepEqual([summary.people!.pct, summary.people!.status], [96, "red"]);
  assert.equal(summary.short, "people");
  assert.equal(summary.status, "red");
  assert.equal(hoursText(summary.line.needMin), "25.6");
  assert.equal(hoursText(summary.people!.needMin), "89.7");
  assert.deepEqual(summary.addPeople, { add: 1, from: 6, to: 7, pct: 83 });
  assert.equal(summary.addLines, null);
  assert.deepEqual(summary.move, { products: [{ prdName: "EPP-524W-0A", lots: 1 }], lots: 1, pct: 86 });
});

test("line short: 1 line, 9 people a shift -> add 1 line or move EPP lots", () => {
  const summary = summaryFor(1, 9);
  assert.deepEqual([summary.line.pct, summary.people!.pct], [165, 64]);
  assert.equal(summary.short, "line");
  assert.deepEqual(summary.addLines, { add: 1, from: 1, to: 2, pct: 83 });
  assert.equal(summary.addPeople, null);
  // 1,536 line-min against 930: 4 EPP lots out leave 959 (103%), 5 leave 815 (88%).
  assert.deepEqual(summary.move, { products: [{ prdName: "EPP-524W-0A", lots: 5 }], lots: 5, pct: 88 });
});

test("enough: 2 lines, 8 people -> no suggestions; no manpower -> no people check", () => {
  const enough = summaryFor(2, 8);
  assert.deepEqual([enough.line.pct, enough.people!.pct, enough.status, enough.short], [83, 72, "yellow", null]);
  assert.deepEqual([enough.addLines, enough.addPeople, enough.move], [null, null, null]);

  const linesOnly = summaryFor(2, null);
  assert.equal(linesOnly.people, null);
  assert.equal(linesOnly.status, "yellow");
});
