/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../../Capacity_Leveling/types";
import { addDays, assignLotsToLines, lineSetup, urgencyOf } from "./lineBoard.ts";

const date = "2026-12-21";
const lot = (id: string, dueDate: string, loadMin: number | null = 100, extra: Partial<LotItem> = {}) =>
  ({ id, label: id, dueDate, mustOut: dueDate, loadMin, fixedMcNos: null, ...extra }) as LotItem;
const shift = (value: Partial<ShiftCapacity>): ShiftCapacity => ({ open: true, otOn: false, capacityMin: 900, ...value });
const day = (dayShift: Partial<ShiftCapacity>, night: Partial<ShiftCapacity>, capacityMin = 1800): CapacityDay => ({
  off: false, hasOt: false, capacityMin, shifts: { day: shift(dayShift), night: shift(night) },
});

test("addDays crosses month ends", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
});

test("urgency: overdue, near within the window, else none", () => {
  assert.equal(urgencyOf(lot("a", "2026-12-20"), date, 2), "overdue");
  assert.equal(urgencyOf(lot("b", "2026-12-23"), date, 2), "near");
  assert.equal(urgencyOf(lot("c", "2026-12-24"), date, 2), null);
  assert.equal(urgencyOf(lot("d", ""), date, 2), null);
});

test("lines: most MC of the open shifts, named by chosen machines and padded", () => {
  const setup = lineSetup(day({ mc: 3, mcNos: ["M1", "M2"] }, { mc: 2 }));
  assert.deepEqual(setup.lines.map((line) => line.label), ["M1", "M2", "Line 3"]);
  assert.equal(setup.capacityPerLineMin, 600);
  assert.equal(setup.assumed, false);
});

test("lines: closed day has none; older API without mc assumes one", () => {
  assert.equal(lineSetup({ off: true, hasOt: false, capacityMin: 0, shifts: { day: shift({ open: false }), night: shift({ open: false }) } }).lines.length, 0);
  const setup = lineSetup(day({}, {}));
  assert.equal(setup.lines.length, 1);
  assert.equal(setup.assumed, true);
});

test("urgent lots go first by due date, then each lot to the line free soonest", () => {
  const lines = lineSetup(day({ mc: 2 }, { mc: 2 })).lines;
  const columns = assignLotsToLines([
    lot("late-1", "2027-01-10", 300),
    lot("urgent-near", "2026-12-22", 100),
    lot("late-2", "2027-01-10", 100),
    lot("urgent-overdue", "2026-12-15", 100),
  ], lines, { date, urgentWithinDays: 2 });
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [
    ["urgent-overdue", "late-1"],
    ["urgent-near", "late-2"],
  ]);
  assert.deepEqual(columns.map((column) => column.loadMin), [400, 200]);
  assert.equal(columns[1].lots[1].startMin, 100);
});

test("fixed machines win when open, and are flagged when none is open", () => {
  const lines = lineSetup(day({ mc: 2, mcNos: ["M1", "M2"] }, { mc: 2 })).lines;
  const columns = assignLotsToLines([
    lot("a", "2027-01-10", 100),
    lot("b", "2027-01-10", 100, { fixedMcNos: ["M1"] }),
    lot("c", "2027-01-10", 100, { fixedMcNos: ["M9"] }),
  ], lines, { date, urgentWithinDays: 2 });
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [["a", "b"], ["c"]]);
  assert.equal(columns[1].lots[0].fixedNotOpen, true);
});

test("a lot with no load keeps its line free", () => {
  const lines = lineSetup(day({ mc: 1 }, { mc: 1 })).lines;
  const [column] = assignLotsToLines([lot("a", "2027-01-10", null), lot("b", "2027-01-10", 50)], lines, { date, urgentWithinDays: 2 });
  assert.equal(column.loadMin, 50);
  assert.equal(column.lots[0].loadMin, null);
});
