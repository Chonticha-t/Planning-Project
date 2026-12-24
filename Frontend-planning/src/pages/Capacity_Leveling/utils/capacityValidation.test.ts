import test from "node:test";
import assert from "node:assert/strict";
import { countError, customMcError, otLinesError, otMpError, minutesError, shiftErrors } from "./capacityValidation.ts";
import type { ShiftConfig } from "../types.ts";

const shift = (patch: Partial<ShiftConfig> = {}): ShiftConfig => ({
  enabled: true,
  mcLines: 2,
  mcTypes: null,
  mcNos: null,
  manpower: 4,
  minPerShift: 720,
  otEnabled: false,
  otMinutes: 120,
  break1: true,
  break1Min: 10,
  break2: true,
  break2Min: 10,
  lunch: true,
  lunchMin: 60,
  efficiency: 1,
  specialDays: {},
  ...patch,
});

test("a standard shift has no errors", () => {
  assert.deepEqual(shiftErrors(shift(), "day"), {});
});

test("minutes must be 0–1440", () => {
  assert.equal(minutesError(-1), "Enter 0–1440 min.");
  assert.equal(minutesError(1441), "Enter 0–1440 min.");
  assert.equal(minutesError(0), null);
  assert.equal(minutesError(1440), null);
  assert.equal(shiftErrors(shift({ break1Min: -5 }), "day").break1Min, "Enter 0–1440 min.");
});

test("counts must be blank or whole numbers of zero or more", () => {
  assert.equal(countError(null), null);
  assert.equal(countError(0), null);
  assert.equal(countError(1.5), "Enter a whole number, 0 or more.");
  assert.equal(countError(-1), "Enter a whole number, 0 or more.");
  const errors = shiftErrors(shift({ mcLines: 2.5, manpower: -1, mcTypes: { Q: 1, P: 0.5 } }), "day");
  assert.ok(errors.mcLines);
  assert.ok(errors.manpower);
  assert.ok(errors["mcType:P"]);
  assert.equal(errors["mcType:Q"], undefined);
});

test("breaks that are on plus the fixed minutes may not exceed the shift length", () => {
  assert.match(shiftErrors(shift({ minPerShift: 80 }), "day").minPerShift ?? "", /exceed the shift length/);
  // Exactly equal is allowed, as in the backend
  assert.equal(shiftErrors(shift({ minPerShift: 90 }), "day").minPerShift, undefined);
  // A break that is off does not count
  assert.equal(shiftErrors(shift({ minPerShift: 80, lunch: false }), "day").minPerShift, undefined);
});

test("shift length plus OT may not exceed one day, even with OT off", () => {
  const errors = shiftErrors(shift({ minPerShift: 1400, otMinutes: 60, otEnabled: false }), "night");
  assert.match(errors.otMinutes ?? "", /exceed 1440/);
});

test("custom MC must be a whole number of zero or more", () => {
  assert.equal(customMcError(3), null);
  assert.ok(customMcError(-1));
  assert.ok(customMcError(1.2));
});

test("lines with OT are 1 up to the lines of the dates", () => {
  assert.deepEqual([1, 4].map((value) => otLinesError(value, 4)), [null, null]);
  for (const value of [0, 5, 1.5]) assert.equal(otLinesError(value, 4), "Enter 1–4.");
  assert.equal(otLinesError(1, 0), "No lines on these dates.");
  assert.deepEqual([otMpError({ 1: 1, 5: 2 }, 4), otMpError({ 1: 4 }, 4)], [null, null]);
  for (const groups of [{}, { 1: 3, 5: 2 }, { 1: 1.5 }, { 1: 3, 5: -1 }] as Record<string, number>[]) assert.equal(otMpError(groups, 4), "Enter 1–4 lines in total.");
});
