import test from "node:test";
import assert from "node:assert/strict";
import { calendarShiftOpen, monthRange, parseFactoryCalendar, shiftRuns } from "./capacityCalendar.ts";

test("the calendar keeps each shift's own result, and an older row without shifts uses its day result", () => {
  const calendar = parseFactoryCalendar([
    { date: "2026-12-18", is_working: true, shifts: { day: true, night: true } },
    { date: "2026-12-19", is_working: true, shifts: { day: true, night: false } },
    { date: "2026-12-12", is_working: false, shifts: { day: false, night: false } },
    { date: "2026-12-13", is_working: false },
    { date: "13/12/2026", is_working: true },
    null,
  ]);
  assert.deepEqual(calendar, {
    "2026-12-18": { day: true, night: true },
    "2026-12-19": { day: true, night: false },
    "2026-12-12": { day: false, night: false },
    "2026-12-13": { day: false, night: false },
  });
  assert.deepEqual(parseFactoryCalendar(undefined), {});
});

test("a Saturday holiday and a half holiday follow tbl_date, not the weekday", () => {
  const calendar = parseFactoryCalendar([
    { date: "2026-12-12", is_working: false, shifts: { day: false, night: false } },
    { date: "2026-12-19", is_working: true, shifts: { day: true, night: false } },
  ]);
  assert.equal(calendarShiftOpen(calendar, "2026-12-12", "day"), false);
  assert.deepEqual(["day", "night"].map((shift) => calendarShiftOpen(calendar, "2026-12-19", shift as "day" | "night")), [true, false]);
});

test("without the calendar only Sunday is off, as before", () => {
  assert.equal(calendarShiftOpen(null, "2026-12-13", "day"), false); // Sunday
  assert.equal(calendarShiftOpen(null, "2026-12-12", "night"), true); // Saturday
  assert.equal(calendarShiftOpen({}, "2026-12-14", "day"), true); // date not loaded
});

test("a shift runs by the backend rule: work or ot opens a holiday, off closes, MC alone does not open", () => {
  assert.equal(shiftRuns(true, false), false, "holiday");
  assert.equal(shiftRuns(true, false, "work"), true, "holiday opened by a Special Day");
  assert.equal(shiftRuns(false, false, "ot"), true, "OT opens even a shift turned off");
  assert.equal(shiftRuns(true, true, "off"), false);
  assert.equal(shiftRuns(false, true), false, "shift turned off");
  assert.equal(shiftRuns(true, true), true);
});

test("the month range covers the whole month, leap February included", () => {
  assert.deepEqual(monthRange("2026-12-01"), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(monthRange("2028-02-01"), { start: "2028-02-01", end: "2028-02-29" });
});
