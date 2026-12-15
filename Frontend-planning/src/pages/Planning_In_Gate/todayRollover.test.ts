/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { followToday } from "./todayRollover.ts";

test("a page left on today moves to the new day and month at midnight", () => {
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
