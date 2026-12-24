import test from "node:test";
import assert from "node:assert/strict";
import type { ShiftConfig } from "../types";
import { capacityBasis, capacityFieldLabels, capacityFormula, formatHours, formulaLineMinutes, mcText } from "./capacityFormula.ts";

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
  assert.equal(capacityFieldLabels("AT-FIN").mc, "Max lines");
  // AT-FIN shows its people: everyone at the gate in the shift, the limit on the lines it opens.
  assert.deepEqual([capacityFieldLabels("AT-FIN").showManpower, capacityFieldLabels("AT-FADL").showManpower], [true, true]);
  assert.equal(capacityFieldLabels("AT-FIN").manpower, "Manpower / shift");
  assert.deepEqual([capacityFieldLabels("AT-FVAC").showManpower, capacityFieldLabels("FVAC").showManpower], [false, true]);
});

test("a blank max lines reads as no max on AT-FIN once its people are entered, elsewhere as 1", () => {
  const text = (gate: string, mcLines: number | null, manpower: number | null) => mcText(gate, { mcLines, manpower });
  assert.deepEqual([text("AT-FIN", null, 20), text("AT-FIN", null, null), text("AT-FIN", 5, 20), text("AT-FADL", null, 3)], ["No max", "1", "5", "1"]);
});

test("the formula text matches the capacity the board uses", () => {
  assert.equal(capacityFormula("AT-FADL", shift({ mcLines: 4, manpower: 3 }), "day"), "4 lines × 3 PPL × 465 min = 5,580 min");
  // AT-FIN: its people; the lines only while no manpower is entered, or when set to 0.
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 2, manpower: 6 }), "night"), "6 PPL × 445 min = 2,670 min");
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 0, manpower: 6 }), "night"), "0 lines × 445 min = 0 min");
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 2 }), "night"), "2 lines × 445 min = 890 min");
  // No manpower entered: lines alone, as shiftCapacityMin does.
  assert.equal(capacityFormula("AT-FADL", shift({ mcLines: 4 }), "day"), "4 lines × 465 min = 1,860 min");
  // Machine gates ignore manpower; OT adds its minutes.
  assert.equal(capacityFormula("AT-FVAC", shift({ mcLines: 13, manpower: 4, otEnabled: true }), "day"), "13 MC × 615 min = 7,995 min");
  assert.equal(capacityFormula("FIN", shift({ mcLines: 9, manpower: 3 }), "day"), "3 PPL × 465 min = 1,395 min");
  assert.equal(capacityFormula("AT-FADL", shift({ enabled: false }), "day"), "Off");
});

test("capacity minutes are also shown as hours", () => {
  assert.deepEqual([465, 930, 4185, 0].map(formatHours), ["7.75 hr", "15.5 hr", "69.75 hr", "0 hr"]);
  assert.equal(formulaLineMinutes("9 PPL × 465 min = 4,185 min"), 4185);
  assert.equal(formulaLineMinutes("2 lines × 3 PPL × 465 min = 5,580 min"), 5580);
  assert.equal(formulaLineMinutes("Off"), null);
});
