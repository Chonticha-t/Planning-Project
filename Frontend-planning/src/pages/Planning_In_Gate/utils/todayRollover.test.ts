/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { factoryWorkDate, followToday } from "./todayRollover.ts";

test("factoryWorkDate rolls over at 08:00 Asia/Bangkok so Night Shift 00:00–07:59 stays on evening's work date", () => {
  // 2026-12-16 23:59:59+07:00 -> 2026-12-16
  assert.equal(factoryWorkDate(new Date("2026-12-16T23:59:59+07:00")), "2026-12-16");
  // 2026-12-17 00:00:00+07:00 (midnight during Night Shift) -> still 2026-12-16
  assert.equal(factoryWorkDate(new Date("2026-12-17T00:00:00+07:00")), "2026-12-16");
  // 2026-12-17 07:59:59+07:00 (last second of Night Shift) -> still 2026-12-16
  assert.equal(factoryWorkDate(new Date("2026-12-17T07:59:59+07:00")), "2026-12-16");
  // 2026-12-17 08:00:00+07:00 (start of Day Shift) -> rolls over to 2026-12-17
  assert.equal(factoryWorkDate(new Date("2026-12-17T08:00:00+07:00")), "2026-12-17");
  // New Year Night Shift: 2027-01-01 02:30+07:00 stays on 2026-12-31, rolls to 2027-01-01 at 08:00
  assert.equal(factoryWorkDate(new Date("2027-01-01T02:30:00+07:00")), "2026-12-31");
  assert.equal(factoryWorkDate(new Date("2027-01-01T08:00:00+07:00")), "2027-01-01");
});

test("a page left on today moves to the new day and month at factory rollover", () => {
  assert.deepEqual(followToday("2026-12-31", "2027-01-01", { date: "2026-12-31", month: "2026-12" }),
    { date: "2027-01-01", month: "2027-01" });
  assert.deepEqual(followToday("2026-12-14", "2026-12-15", { date: "2026-12-14", month: "2026-12" }),
    { date: "2026-12-15", month: "2026-12" });
});

test("a date or month the user picked stays when the day changes", () => {
  assert.deepEqual(followToday("2026-12-31", "2027-01-01", { date: "2026-12-20", month: "2026-11" }),
    { date: "2026-12-20", month: "2026-11" });
  assert.deepEqual(followToday("2026-12-14", "2026-12-14", { date: "2026-12-14", month: "2026-12" }),
    { date: "2026-12-14", month: "2026-12" });
});
