import test from "node:test";
import assert from "node:assert/strict";
import type { ShiftConfig } from "../types";
import { capacityBasis, capacityFieldLabels, capacityFormula } from "./capacityFormula.ts";

const shift = (patch: Partial<ShiftConfig> = {}): ShiftConfig => ({
  enabled: true, mcLines: 1, mcTypes: null, manpower: null, minPerShift: 540, otEnabled: false, otMinutes: 150,
  break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1,
  specialDays: {}, specialMc: {}, ...patch,
});

test("each AT-FPC gate names its fields after the formula it uses", () => {
  assert.equal(capacityBasis("AT-FVAC"), "machines");
  assert.equal(capacityBasis("AT-FADL"), "lines");
  assert.equal(capacityBasis("AT-FIN"), "lineMp");
  assert.equal(capacityBasis("FIN"), "people");
  assert.deepEqual(
    [capacityFieldLabels("AT-FADL").mc, capacityFieldLabels("AT-FADL").manpower, capacityFieldLabels("AT-FADL").manpowerSuffix],
    ["Lines (MC)", "Man / Line", "PPL/line"]
  );
  assert.equal(capacityFieldLabels("AT-FVAC").manpower, "Manpower · info only");
  assert.equal(capacityFieldLabels("AT-FIN").mc, "Lines");
  // AT-FIN hides manpower: each product's MP is in its load.
  assert.deepEqual([capacityFieldLabels("AT-FIN").showManpower, capacityFieldLabels("AT-FADL").showManpower], [false, true]);
  assert.deepEqual([capacityFieldLabels("AT-FVAC").showManpower, capacityFieldLabels("FVAC").showManpower], [false, true]);
});

test("the formula text matches the capacity the board uses", () => {
  assert.equal(capacityFormula("AT-FADL", shift({ mcLines: 4, manpower: 3 }), "day"), "4 lines × 3 PPL × 465 min = 5,580 min");
  // AT-FIN: lines alone; each product's MP is in its load, so manpower does not count.
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 2, manpower: 2 }), "night"), "2 lines × 465 min = 930 min");
  // No manpower entered: lines alone, as shiftCapacityMin does.
  assert.equal(capacityFormula("AT-FADL", shift({ mcLines: 4 }), "day"), "4 lines × 465 min = 1,860 min");
  // Machine gates ignore manpower; OT adds its minutes.
  assert.equal(capacityFormula("AT-FVAC", shift({ mcLines: 13, manpower: 4, otEnabled: true }), "day"), "13 MC × 615 min = 7,995 min");
  assert.equal(capacityFormula("FIN", shift({ mcLines: 9, manpower: 3 }), "day"), "3 PPL × 465 min = 1,395 min");
  assert.equal(capacityFormula("AT-FADL", shift({ enabled: false }), "day"), "Off");
});
