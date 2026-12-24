/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { dayStepper } from "./dayStep.ts";

const HOLIDAYS = ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"];
const calendarDays = ["2026-12-28", "2026-12-29", ...HOLIDAYS, "2027-01-05"]
  .map((date) => ({ date, isWorking: !HOLIDAYS.includes(date) }));

test("the arrows skip holidays both ways, over the new year", () => {
  const step = dayStepper({ calendarDays, scheduledDates: [] });
  assert.equal(step("2026-12-28", 1), "2026-12-29");
  assert.equal(step("2026-12-29", 1), "2027-01-05");
  assert.equal(step("2027-01-05", -1), "2026-12-29");
  assert.equal(step("2027-01-02", 1), "2027-01-05", "from a holiday picked by hand");
});

test("a holiday the gate works, or with lots planned, is shown", () => {
  const opened = dayStepper({ calendarDays, scheduledDates: [], capacity: { "2027-01-03": { off: false } } });
  assert.equal(opened("2026-12-29", 1), "2027-01-03");
  const planned = dayStepper({ calendarDays, scheduledDates: ["2026-12-31"], capacity: { "2026-12-31": { off: true } } });
  assert.equal(planned("2026-12-29", 1), "2026-12-31");
});

test("a working day the gate is closed by a Special Day is skipped", () => {
  const step = dayStepper({ calendarDays, scheduledDates: [], capacity: { "2026-12-29": { off: true } } });
  assert.equal(step("2026-12-28", 1), "2027-01-05");
});

test("without a calendar the arrows move one day", () => {
  const step = dayStepper({ calendarDays: [], scheduledDates: [] });
  assert.equal(step("2027-01-02", 1), "2027-01-03");
  const closed = Array.from({ length: 90 }, (_, index) => ({ date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10), isWorking: false }));
  assert.equal(dayStepper({ calendarDays: closed, scheduledDates: [] })("2027-01-01", 1), "2027-01-02", "nothing open ahead");
});
