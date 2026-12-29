import test from "node:test";
import assert from "node:assert/strict";
import type { ShiftConfig } from "../types";
import { capacityBasis, capacityFieldLabels, capacityFormula, formatHours, formulaLineMinutes, gatePeople, lineLimitText, mcText, shiftOfType, typeMinutesText } from "./capacityFormula.ts";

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
  // AT-FIN: its lines, shown only while its people are not the capacity (gatePeople is null).
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 2, manpower: 6 }), "night"), "2 lines × 445 min = 890 min");
  assert.equal(capacityFormula("AT-FIN", shift({ mcLines: 2 }), "night"), "2 lines × 445 min = 890 min");
  // No manpower entered: lines alone, as shiftCapacityMin does.
  assert.equal(capacityFormula("AT-FADL", shift({ mcLines: 4 }), "day"), "4 lines × 465 min = 1,860 min");
  // Machine gates ignore manpower; OT adds its minutes.
  assert.equal(capacityFormula("AT-FVAC", shift({ mcLines: 13, manpower: 4, otEnabled: true }), "day"), "13 MC × 615 min = 7,995 min");
  assert.equal(capacityFormula("FIN", shift({ mcLines: 9, manpower: 3 }), "day"), "3 PPL × 465 min = 1,395 min");
  assert.equal(capacityFormula("AT-FADL", shift({ enabled: false }), "day"), "Off");
});

test("on AT-FVAC each machine type has its own formula, with its own machines only", () => {
  const typed = shift({ mcLines: 13, mcTypes: { Q: 4, P: 9 }, minPerShift: 520 });
  assert.equal(capacityFormula("AT-FVAC", shiftOfType(typed, "Q"), "day"), "4 MC × 445 min = 1,780 min");
  assert.equal(capacityFormula("AT-FVAC", shiftOfType(typed, "P"), "night"), "9 MC × 445 min = 4,005 min");
  // A type left blank runs no machine; it does not count 1 as a blank MC does.
  assert.equal(capacityFormula("AT-FVAC", shiftOfType(shift({ mcLines: 4, mcTypes: { Q: 4, P: null } }), "P"), "day"), "0 MC × 465 min = 0 min");
});

test("the minutes of each machine type add up over the open shifts, and need a count per type in each", () => {
  const typed = shift({ mcLines: 13, mcTypes: { Q: 4, P: 9 }, minPerShift: 520, otMinutes: 165 });
  const text = (day: ShiftConfig, night: ShiftConfig, gate = "AT-FVAC") => typeMinutesText(gate, [["day", day], ["night", night]]);
  assert.equal(text(typed, typed), "Q 3,560 · P 8,010");
  assert.equal(text({ ...typed, otEnabled: true }, { ...typed, enabled: false }), "Q 2,440 · P 5,490");
  // A Daily MC's own types.
  assert.equal(typeMinutesText("AT-FVAC", [["day", { ...typed, mcTypes: { Q: 0, P: 9 } }]]), "Q 0 · P 4,005");
  // An older MC with no types has only a total; so has a gate without types, and a gate that is off.
  assert.equal(text(typed, { ...typed, mcTypes: null }), null);
  assert.equal(text(typed, typed, "FVAC"), null);
  assert.equal(text({ ...typed, enabled: false }, { ...typed, enabled: false }), null);
});

test("AT-FIN shows its people once every open shift has them entered, as the cell's % counts them", () => {
  const people = (day: Partial<ShiftConfig>, night: Partial<ShiftConfig>, gate = "AT-FIN") => gatePeople(gate, [shift(day), shift(night)]);
  assert.equal(people({ mcLines: 4, manpower: 24 }, { mcLines: 4, manpower: 23 }), 47);
  assert.equal(people({ manpower: 24 }, { enabled: false }), 24);
  // One open shift without people: the lines are the limit of the whole day.
  assert.equal(people({ manpower: 24 }, { manpower: null }), null);
  assert.equal(people({ enabled: false, manpower: 24 }, { enabled: false, manpower: 23 }), null);
  // 0 lines runs nothing, so its people do not count; a blank max lines is no limit.
  assert.equal(people({ mcLines: 0, manpower: 24 }, { mcLines: null, manpower: 23 }), 23);
  // FIN's minutes are its people × minutes, so they stay; other gates do not count people.
  for (const gate of ["FIN", "AT-FADL", "AT-FVAC"]) assert.equal(people({ manpower: 4 }, { manpower: 4 }, gate), null, gate);
});

test("Special Days names the limits a date can change on AT-FIN: max lines and minutes per line", () => {
  const four = shift({ mcLines: 4, manpower: 24 });
  assert.equal(lineLimitText("AT-FIN", [four, four], false), "max 4 lines · 445 min/line");
  assert.equal(lineLimitText("AT-FIN", [four, four], true), "max 4 lines · 610 min/line");
  // A Daily MC replaces the max lines of every chosen shift, 0 included.
  assert.equal(lineLimitText("AT-FIN", [four], false, 1), "max 1 line · 445 min/line");
  assert.equal(lineLimitText("AT-FIN", [four], false, 0), "max 0 lines · 445 min/line");
  assert.equal(lineLimitText("AT-FIN", [four, shift({ mcLines: 5, manpower: 23 })], false), "max 4 / 5 lines · 445 min/line");
  assert.equal(lineLimitText("AT-FIN", [shift({ mcLines: null, manpower: 24 })], false), "No max lines · 445 min/line");
});

test("capacity minutes are also shown as hours", () => {
  assert.deepEqual([465, 930, 4185, 0].map(formatHours), ["7.75 hr", "15.5 hr", "69.75 hr", "0 hr"]);
  assert.equal(formulaLineMinutes("9 PPL × 465 min = 4,185 min"), 4185);
  assert.equal(formulaLineMinutes("2 lines × 3 PPL × 465 min = 5,580 min"), 5580);
  assert.equal(formulaLineMinutes("Off"), null);
});
