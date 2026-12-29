/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../types";
import { allocateBoardShifts } from "./boardShiftAllocation.ts";
import { moveBoardCardsToShift } from "./boardCardOrder.ts";

const GATE = "AT-FVAC";
const DAY = "2027-01-05";
const lot = (id: string, loadMin: number, mcType: string | null) =>
  ({ id, label: id, gate: GATE, plannedDate: DAY, kind: "lot", loadMin, mcType }) as LotItem;

/** AT-FVAC as set up: Q 4 and P 9 machines × 445 min in each shift. */
const shift = (extra: Partial<ShiftCapacity> = {}): ShiftCapacity =>
  ({ open: true, otOn: false, capacityMin: 5785, mcTypeCapacityMin: { Q: 1780, P: 4005 }, ...extra });
const capacity = (day = shift(), night = shift()): { capacity: Record<string, Record<string, CapacityDay>> } =>
  ({ capacity: { [GATE]: { [DAY]: { off: false, hasOt: false, capacityMin: 11570, shifts: { day, night } } } } });
const closed = shift({ open: false, capacityMin: 0, mcTypeCapacityMin: undefined });
const statuses = (lots: LotItem[], data = capacity()) => {
  const shifts = allocateBoardShifts(data, lots);
  return Object.fromEntries(lots.map((item) => [item.id, shifts.get(item.id)?.status]));
};

test("a type's lots fill only that type's machines, whatever the other type has free", () => {
  assert.deepEqual(statuses([lot("q1", 1187.63, "Q"), lot("q2", 1187.63, "Q"), lot("q3", 505.26, "Q"), lot("q4", 505.26, "Q")]),
    { q1: "day", q2: "night", q3: "night", q4: "over" });
});

test("one type moving on to N/S does not close D/S for the other type", () => {
  assert.deepEqual(statuses([lot("q1", 1700, "Q"), lot("q2", 1700, "Q"), lot("p1", 4000, "P"), lot("q3", 50, "Q")]),
    { q1: "day", q2: "night", p1: "day", q3: "night" });
});

test("a lot of no type uses what any machine has left, and what it takes is gone for the lots behind it", () => {
  // 5,785 in D/S: 5,000 without a type leaves 785 for everyone, though no Q lot has run yet.
  assert.deepEqual(statuses([lot("any", 5000, null), lot("q1", 800, "Q"), lot("p1", 700, "P")]),
    { any: "day", q1: "night", p1: "day" });
  // Q lots that found no Q machine take nothing from it.
  const short = capacity(shift(), closed);
  assert.deepEqual(statuses([lot("q1", 1700, "Q"), lot("q2", 1700, "Q"), lot("q3", 1700, "Q"), lot("any", 4000, null)], short),
    { q1: "day", q2: "over", q3: "over", any: "day" });
});

test("the Overflow reason counts the lot's own machine type and names it", () => {
  const lots = [lot("q1", 1700, "Q"), lot("q2", 1700, "Q")];
  const reason = allocateBoardShifts(capacity(shift(), closed), lots).get("q2")?.reason ?? "";
  assert.match(reason, /Day has 80 min left/);
  assert.match(reason, /Q-Cure/);
});

test("a shift with no minutes per type, and a gate without types, share one pool as before", () => {
  const whole = capacity(shift({ mcTypeCapacityMin: undefined }), shift({ mcTypeCapacityMin: undefined }));
  assert.deepEqual(statuses([lot("q1", 3000, "Q"), lot("q2", 2000, "Q"), lot("p1", 1000, "P")], whole),
    { q1: "day", q2: "day", p1: "night" });
});

test("a card dropped on D/S goes behind its own type's D/S lots, not behind one of its type in N/S", () => {
  const lots = [lot("q1", 1000, "Q"), lot("q2", 1700, "Q"), lot("p1", 500, "P"), lot("q3", 600, "Q")];
  const data = capacity();
  const before = allocateBoardShifts(data, lots);
  assert.deepEqual(statuses(lots), { q1: "day", q2: "night", p1: "day", q3: "over" });
  const { order } = moveBoardCardsToShift(lots, new Map(), new Map(), ["q3"], "day", before);
  const ids = order.get(JSON.stringify([GATE, DAY]))!;
  assert.deepEqual(ids, ["q1", "q3", "q2", "p1"]);
  assert.deepEqual(statuses(ids.map((id) => lots.find((item) => item.id === id)!)), { q1: "day", q3: "day", q2: "night", p1: "day" });
});
