import test from "node:test";
import assert from "node:assert/strict";
import type { GateShiftConfig, ShiftConfig } from "../types";
import { hasStandard, resetGateToStandard, standardChanges, standardLabel, standardShift, standardShiftSummary } from "./capacityStandard.ts";
import { shiftCapacityMin, shiftMinutesPerMachine } from "./levelingCalculations.ts";

const shift = (patch: Partial<ShiftConfig> = {}): ShiftConfig => ({
  enabled: true,
  mcLines: 1,
  mcTypes: null,
  manpower: null,
  minPerShift: 540,
  otEnabled: false,
  otMinutes: 150,
  break1: true,
  break1Min: 10,
  break2: true,
  break2Min: 10,
  lunch: true,
  lunchMin: 45,
  efficiency: 1,
  specialDays: {},
  specialMc: {},
  ...patch,
});

const gate = (name: string, day: Partial<ShiftConfig> = {}, night: Partial<ShiftConfig> = day): GateShiftConfig => ({
  gate: name,
  group: name.startsWith("M") ? "SMT" : "FPC",
  shifts: { day: shift(day), night: shift(night) },
});

test("standard machines per gate, the same on Day and Night", () => {
  // Manpower is 4 on every gate except AT-FADL (3, Man / Line) and FIN, NON-FIN, which keep the default 1.
  // AT-FIN's 4 is everyone at the gate: 2 lines × MP 2.
  const expected: Record<string, [number, number]> = {
    FVAC: [6, 4], FADL: [5, 4], FIN: [9, 1],
    "AT-FVAC": [13, 4], "AT-FADL": [4, 3], "AT-FIN": [2, 4],
    "NON-FADL": [1, 4], "NON-FBLK": [1, 4], "NON-FIN": [1, 1],
  };
  for (const [name, [mc, manpower]] of Object.entries(expected)) {
    const reset = resetGateToStandard(gate(name, { mcLines: 99, manpower: 7 }));
    for (const code of ["day", "night"] as const) {
      assert.equal(reset.shifts[code].mcLines, mc, `${name} ${code} MC`);
      assert.equal(reset.shifts[code].manpower, manpower, `${name} ${code} manpower`);
    }
  }
  assert.deepEqual(resetGateToStandard(gate("AT-FVAC")).shifts.day.mcTypes, { Q: 4, P: 9 });
  assert.equal(resetGateToStandard(gate("FVAC", { mcTypes: { Q: 1, P: 1 } })).shifts.day.mcTypes, null);
});

test("a reset also returns the shift to the default time, breaks, OT and efficiency, and keeps special days", () => {
  const edited = gate("FIN", {
    enabled: false, minPerShift: 600, otEnabled: true, otMinutes: 120, break1: false, break2Min: 15,
    lunch: false, lunchMin: 60, efficiency: 0.85,
    specialDays: { "2026-12-10": "ot" }, specialMc: { "2026-12-10": 3 },
  });
  const day = resetGateToStandard(edited).shifts.day;
  assert.deepEqual(day, shift({
    mcLines: 9,
    mcNos: null,
    manpower: 1,
    specialDays: { "2026-12-10": "ot" },
    specialMc: { "2026-12-10": 3 },
  }));
});

test("a reset keeps the chosen machines, but no more than the standard MC", () => {
  const edited = gate("AT-FIN", { mcLines: 3, mcNos: ["F-01", "F-02", "F-03"] });
  assert.deepEqual(resetGateToStandard(edited).shifts.day.mcNos, ["F-01", "F-02"]);
});

test("FADL standard capacity counts manpower: 5 MC × 4 man", () => {
  const day = resetGateToStandard(gate("FADL")).shifts.day;
  // (540 - 65 breaks - 10 fixed) × 5 MC × 4 man.
  assert.equal(shiftCapacityMin(day, "day", "FADL"), 465 * 5 * 4);
});

test("AT-FADL standard capacity counts manpower with MC: 4 lines × 3 man (Man / Line) at 445 min (610 with OT)", () => {
  const day = resetGateToStandard(gate("AT-FADL")).shifts.day;
  // (520 - 65 breaks - 10 fixed) × 4 lines × 3 man; +165 OT = 610 min.
  assert.equal(shiftCapacityMin(day, "day", "AT-FADL"), 445 * 4 * 3);
  assert.equal(shiftCapacityMin(day, "day", "AT-FADL", true), 610 * 4 * 3);
});

test("FVAC, AT-FVAC and AT-FADL standard shifts give 445 net min (610 with OT); other standard gates keep 465 (615 with OT)", () => {
  for (const name of ["FVAC", "AT-FVAC", "AT-FADL"]) {
    const reset = resetGateToStandard(gate(name));
    for (const code of ["day", "night"] as const) {
      assert.equal(reset.shifts[code].minPerShift, 520, `${name} ${code} minPerShift`);
      assert.equal(reset.shifts[code].otMinutes, 165, `${name} ${code} otMinutes`);
      assert.equal(shiftMinutesPerMachine(reset.shifts[code], code, false), 445, `${name} ${code} regular`);
      assert.equal(shiftMinutesPerMachine(reset.shifts[code], code, true), 610, `${name} ${code} OT`);
    }
    assert.equal(standardShiftSummary(name), "520 min shift, breaks 10 + 10 + lunch 45 min, OT closed (165 min)", name);
  }
  for (const name of ["FADL", "FIN", "AT-FIN", "NON-FADL", "NON-FBLK", "NON-FIN"]) {
    const reset = resetGateToStandard(gate(name));
    for (const code of ["day", "night"] as const) {
      assert.equal(reset.shifts[code].minPerShift, 540, `${name} ${code} minPerShift`);
      assert.equal(reset.shifts[code].otMinutes, 150, `${name} ${code} otMinutes`);
      assert.equal(shiftMinutesPerMachine(reset.shifts[code], code, false), 465, `${name} ${code} regular`);
      assert.equal(shiftMinutesPerMachine(reset.shifts[code], code, true), 615, `${name} ${code} OT`);
    }
    assert.equal(standardShiftSummary(name), "540 min shift, breaks 10 + 10 + lunch 45 min, OT closed (150 min)", name);
  }
});

test("AT-FIN standard capacity counts its 2 lines only; each product's MP is in its load", () => {
  const day = resetGateToStandard(gate("AT-FIN")).shifts.day;
  assert.equal(shiftCapacityMin(day, "day", "AT-FIN"), 465 * 2);
});

test("SMT gates have no standard and are left as they are", () => {
  for (const name of ["MMOT", "MBLK", "MFIN"]) {
    const cfg = gate(name, { mcLines: 5 });
    assert.equal(hasStandard(name), false);
    assert.equal(standardShift(name, cfg.shifts.day), null);
    assert.equal(resetGateToStandard(cfg), cfg);
    assert.deepEqual(standardChanges(cfg), []);
    assert.equal(standardLabel(name), null);
    assert.equal(standardShiftSummary(name), null);
  }
});

test("standardChanges lists only the fields that differ, Day before Night", () => {
  assert.deepEqual(standardChanges(gate("FVAC", { mcLines: 6, manpower: 4, minPerShift: 520, otMinutes: 165 })), []);
  assert.deepEqual(standardChanges(gate("FIN", { mcLines: 9, manpower: null }, { mcLines: 9, manpower: 1 })), [
    { shift: "day", label: "Manpower", from: "-", to: "1" },
  ]);
  const changes = standardChanges(gate("FADL", { mcLines: null, otEnabled: true }, { mcLines: 5, manpower: 4, efficiency: 0.9 }));
  assert.deepEqual(changes, [
    { shift: "day", label: "MC", from: "Not set (1)", to: "5" },
    { shift: "day", label: "Manpower", from: "-", to: "4" },
    { shift: "day", label: "OT", from: "Open (150 min)", to: "Closed (150 min)" },
    { shift: "night", label: "Efficiency", from: "90%", to: "100%" },
  ]);
  // A shift on FVAC still at 540 / 180 goes back to 520 / 165; on FADL 180 goes back to 150.
  assert.deepEqual(standardChanges(gate("FVAC", { mcLines: 6, manpower: 4, minPerShift: 520, otMinutes: 180 }))[0], {
    shift: "day", label: "OT", from: "Closed (180 min)", to: "Closed (165 min)",
  });
  assert.deepEqual(standardChanges(gate("FADL", { mcLines: 5, manpower: 4, otMinutes: 180 }))[0], {
    shift: "day", label: "OT", from: "Closed (180 min)", to: "Closed (150 min)",
  });
  // Type counts compare in type order, whatever the stored key order.
  assert.deepEqual(standardChanges(gate("AT-FVAC", { mcLines: 13, mcTypes: { P: 9, Q: 4 }, manpower: 4, minPerShift: 520, otMinutes: 165 })), []);
  assert.deepEqual(standardChanges(gate("AT-FVAC", { mcLines: 16, mcTypes: { Q: 8, P: 8 }, manpower: 4, minPerShift: 520, otMinutes: 165 }))[0], {
    shift: "day", label: "MC", from: "16 (Q 8 · P 8)", to: "13 (Q 4 · P 9)",
  });
});

test("standardLabel summarises a gate's standard", () => {
  assert.equal(standardLabel("FVAC"), "6 MC × 4 man");
  assert.equal(standardLabel("FADL"), "5 MC × 4 man");
  assert.equal(standardLabel("FIN"), "9 MC");
  assert.equal(standardLabel("AT-FVAC"), "13 MC (Q 4 · P 9) × 4 man");
  assert.equal(standardLabel("AT-FADL"), "4 MC × 3 man");
});
