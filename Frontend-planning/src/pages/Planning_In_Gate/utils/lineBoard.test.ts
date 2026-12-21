/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../../Capacity_Leveling/types";
import { activeLines, assignLotsToLines, formatClock, lineClock, lineDayMin, lineOptions, lineSetup, lotPriority, soPairKey, soPairs, type SoPriority } from "./lineBoard.ts";

const lot = (id: string, dueDate: string, loadMin: number | null = 100, extra: Partial<LotItem> = {}) =>
  ({ id, label: id, dueDate, mustOut: dueDate, loadMin, fixedMcNos: null, ...extra }) as LotItem;
const shift = (value: Partial<ShiftCapacity>): ShiftCapacity => ({ open: true, otOn: false, capacityMin: 900, ...value });
const day = (dayShift: Partial<ShiftCapacity>, night: Partial<ShiftCapacity>, capacityMin = 1800): CapacityDay => ({
  off: false, hasOt: false, capacityMin, shifts: { day: shift(dayShift), night: shift(night) },
});

test("a card's priority is the most pressing of its SOs", () => {
  const card = lot("a", "2026-12-30", 100, {
    product: "P", allocations: [{ prd_name: "P", due_date: "2026-12-30" }, { prd_name: "P", due_date: "2026-12-25" }] as LotItem["allocations"],
  });
  assert.deepEqual(soPairs(card).map((pair) => pair.dueDate), ["2026-12-30", "2026-12-25"]);
  const priorities = new Map<string, SoPriority | null>([[soPairKey("P", "2026-12-30"), "Top"], [soPairKey("P", "2026-12-25"), "High"]]);
  assert.equal(lotPriority(card, priorities), "High");
  assert.equal(lotPriority(lot("b", "2026-12-31", 100, { product: "Q" }), priorities), null);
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

test("options: open lines first with their shifts, then the gate's machines that are not running", () => {
  const { options } = lineOptions(
    day({ mc: 2, mcNos: ["M1", "M2"] }, { mc: 1, mcNos: ["M1"] }),
    [{ mcNo: "M1", mcType: "Q" }, { mcNo: "M2", mcType: "P" }, { mcNo: "M3", mcType: null }],
  );
  assert.deepEqual(options.map((option) => [option.label, option.open, option.shifts.day, option.shifts.night, option.mcType]), [
    ["M1", true, true, true, "Q"],
    ["M2", true, true, false, "P"],
    ["M3", false, false, false, null],
  ]);
});

test("options: lines without machines open by each shift's MC; a preview pick replaces the setting", () => {
  const { options } = lineOptions(day({ mc: 3 }, { mc: 1 }));
  assert.deepEqual(options.map((option) => [option.label, option.shifts.day, option.shifts.night]), [
    ["Line 1", true, true], ["Line 2", true, false], ["Line 3", true, false],
  ]);
  assert.deepEqual(activeLines(options, new Set(["line:2"])).map((line) => line.label), ["Line 2"]);
  assert.equal(lineOptions(undefined, [{ mcNo: "M1", mcType: null }]).options[0].open, false);
});

test("Urgent, then High, then Top go first; other lots keep queue order; each lot to the line free soonest", () => {
  const lines = lineSetup(day({ mc: 2 }, { mc: 2 })).lines;
  const priority: Record<string, SoPriority | null> = { plan: "Next Plan", top: "Top", week: "Next Week", urgent: "Urgent", high: "High", none: null };
  const columns = assignLotsToLines(
    ["plan", "top", "week", "urgent", "high", "none"].map((id) => lot(id, "2027-01-10", id === "urgent" ? 300 : 100)),
    lines,
    (item) => priority[item.id],
  );
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [
    ["urgent", "week"],
    ["high", "top", "plan", "none"],
  ]);
  assert.deepEqual(columns.map((column) => column.loadMin), [400, 400]);
  assert.equal(columns[0].lots[0].priority, "Urgent");
  assert.equal(columns[1].lots[1].startMin, 100);
});

test("fixed machines win when open, and are flagged when none is open", () => {
  const lines = lineSetup(day({ mc: 2, mcNos: ["M1", "M2"] }, { mc: 2 })).lines;
  const columns = assignLotsToLines([
    lot("a", "2027-01-10", 100),
    lot("b", "2027-01-10", 100, { fixedMcNos: ["M1"] }),
    lot("c", "2027-01-10", 100, { fixedMcNos: ["M9"] }),
  ], lines);
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [["a", "b"], ["c"]]);
  assert.equal(columns[1].lots[0].fixedNotOpen, true);
});

test("a lot with no load keeps its line free", () => {
  const lines = lineSetup(day({ mc: 1 }, { mc: 1 })).lines;
  const [column] = assignLotsToLines([lot("a", "2027-01-10", null), lot("b", "2027-01-10", 50)], lines);
  assert.equal(column.loadMin, 50);
  assert.equal(column.lots[0].loadMin, null);
});

test("per-line shift minutes: shift capacity / its MC, 0 where the line does not run", () => {
  const { options } = lineOptions(day({ mc: 2, capacityMin: 1000 }, { mc: 1, capacityMin: 450 }));
  assert.deepEqual(options.map((option) => option.shiftMin), [{ day: 500, night: 450 }, { day: 500, night: 0 }]);
});

test("clock: work minutes spread over each 12-hour shift from 08:00; null past the day", () => {
  const both = { day: 600, night: 600 };
  assert.equal(formatClock(lineClock(0, both)!), "08:00");
  assert.equal(formatClock(lineClock(300, both)!), "14:00");
  assert.equal(formatClock(lineClock(900, both)!), "02:00");
  assert.equal(lineClock(1300, both), null);
  assert.equal(formatClock(lineClock(0, { day: 0, night: 600 })!), "20:00");
  assert.equal(lineDayMin({ day: 600, night: null }), null);
});
