/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, ShiftCapacity } from "../types";
import { shiftOff } from "./shiftCalendar.ts";

const open: ShiftCapacity = { open: true, otOn: false, capacityMin: 475 };
const closed: ShiftCapacity = { open: false, otOn: false, capacityMin: 0 };
const capacity = (day: ShiftCapacity, night: ShiftCapacity): CapacityDay => ({
  off: !day.open && !night.open, hasOt: false, capacityMin: (day.capacityMin ?? 0) + (night.capacityMin ?? 0),
  shifts: { day, night },
});
const data = { days: [
  { date: "2026-12-19", isWorking: true, shifts: { day: true, night: false } },
  { date: "2026-12-20", isWorking: false, shifts: { day: false, night: false } },
  { date: "2026-12-21", isWorking: true },
] };

test("a shift the factory calendar marks Holiday is labelled Off · Holiday; the open shift has no label", () => {
  const saturday = capacity(open, closed);
  assert.equal(shiftOff(data, saturday, "2026-12-19", "day"), null);
  assert.equal(shiftOff(data, saturday, "2026-12-19", "night")?.label, "Off · Holiday");
  assert.match(shiftOff(data, saturday, "2026-12-19", "night")?.reason ?? "", /Night Shift is a holiday.*Special Day/);
  const sunday = capacity(closed, closed);
  assert.deepEqual(["day", "night"].map((shift) => shiftOff(data, sunday, "2026-12-20", shift as "day" | "night")?.label),
    ["Off · Holiday", "Off · Holiday"]);
});

test("a Special Day that reopens a Holiday shift removes the label", () => {
  assert.equal(shiftOff(data, capacity(open, open), "2026-12-19", "night"), null);
});

test("a shift closed by Capacity Configuration on a working shift is just Off", () => {
  assert.equal(shiftOff(data, capacity(closed, open), "2026-12-19", "day")?.label, "Off");
  // A revision saved before per-shift calendar data was sent has no `shifts` on its days.
  assert.equal(shiftOff(data, capacity(open, closed), "2026-12-21", "night")?.label, "Off");
});

test("unknown capacity gives no label rather than guessing", () => {
  assert.equal(shiftOff(data, undefined, "2026-12-19", "night"), null);
  assert.equal(shiftOff(data, { off: false, hasOt: false, capacityMin: null } as unknown as CapacityDay, "2026-12-19", "night"), null);
});
