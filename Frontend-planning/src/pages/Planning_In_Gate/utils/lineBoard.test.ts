/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../../Capacity_Leveling/types";
import {
  activeLines, boardShiftOf, buildLineBoard, lineGroups, lineOptions, lineSetup, lotPriority,
  shouldGroupLinesByProduct, soPairKey, soPairs, type BoardShift, type SoPriority,
} from "./lineBoard.ts";

const lot = (id: string, dueDate: string, loadMin: number | null = 100, extra: Partial<LotItem> = {}) =>
  ({ id, label: id, dueDate, mustOut: dueDate, loadMin, fixedMcNos: null, ...extra }) as LotItem;
const shift = (value: Partial<ShiftCapacity>): ShiftCapacity => ({ open: true, otOn: false, capacityMin: 900, ...value });
const day = (dayShift: Partial<ShiftCapacity>, night: Partial<ShiftCapacity>, capacityMin = 1800): CapacityDay => ({
  off: false, hasOt: false, capacityMin, shifts: { day: shift(dayShift), night: shift(night) },
});

test("a card's priority is looked up per lot and picks the most pressing of its SOs", () => {
  const card = lot("L1", "2026-12-30", 100, {
    kind: "lot",
    product: "P",
    allocations: [{ prd_name: "P", due_date: "2026-12-30" }, { prd_name: "P", due_date: "2026-12-25" }] as LotItem["allocations"],
  });
  assert.deepEqual(soPairs(card), [
    { product: "P", dueDate: "2026-12-30", lotNo: "L1" },
    { product: "P", dueDate: "2026-12-25", lotNo: "L1" },
  ]);
  const priorities = new Map<string, SoPriority | null>([
    [soPairKey("P", "2026-12-30", "L1"), "Top"],
    [soPairKey("P", "2026-12-25", "L1"), "High"],
    [soPairKey("P", "2026-12-25", "L-NORMAL"), null],
    [soPairKey("P", "2026-12-25", null), "Urgent"],
  ]);
  assert.equal(lotPriority(card, priorities), "High");
  // Same product & due date, but FFPC lot is Normal (null) while Need WIP is Urgent.
  assert.equal(lotPriority(lot("L-NORMAL", "2026-12-25", 100, { kind: "lot", product: "P" }), priorities), null);
  assert.equal(lotPriority(lot("need-1", "2026-12-25", 0, { kind: "need", product: "P" }), priorities), "Urgent");
  assert.equal(lotPriority(lot("b", "2026-12-31", 100, { kind: "lot", product: "Q" }), priorities), null);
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

const linesOf = (capacity: CapacityDay, machines?: { mcNo: string; mcType: string | null }[]) => activeLines(lineOptions(capacity, machines).options, null);
const allDay = () => "day" as const;
const ids = (slices: { item: { lot: LotItem } }[]) => slices.map((part) => part.item.lot.id);

test("lots keep the queue order whatever their priority, which only tags them; each lot to the line with least work", () => {
  const lines = linesOf(day({ mc: 2 }, { mc: 2 }));
  const priority: Record<string, SoPriority | null> = { plan: "Next Plan", top: "Top", week: "Next Week", urgent: "Urgent", high: "High", none: null };
  const columns = buildLineBoard(
    ["plan", "top", "week", "urgent", "high", "none"].map((id) => lot(id, "2027-01-10", id === "urgent" ? 300 : 100)),
    lines, allDay, (item) => priority[item.id],
  );
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [
    ["plan", "week", "high", "none"],
    ["top", "urgent"],
  ]);
  assert.deepEqual(columns.map((column) => column.plan.day.usedMin), [400, 400]);
  assert.equal(columns[1].lots[1].priority, "Urgent");
});

test("shifts follow the allocation: a lot stays in its D/S, N/S or over-capacity shift, in queue order", () => {
  const lines = linesOf(day({ mc: 2 }, { mc: 1 }));
  const shift: Record<string, BoardShift> = { a: "day", b: "night", urgent: "night", c: "day", over: "over", zero: "other" };
  const columns = buildLineBoard(
    ["a", "b", "urgent", "c", "over", "zero"].map((id) => lot(id, "2027-01-10", id === "zero" ? null : 100, { sheets: 200 })),
    lines, (item) => shift[item.id], (item) => (item.id === "urgent" ? "Urgent" : null),
  );
  assert.deepEqual(columns.map((column) => ids(column.plan.day.slices)), [["a"], ["c"]]);
  // Line 2 does not run N/S, so both N/S lots go to line 1, in queue order even though one is Urgent.
  assert.deepEqual(columns.map((column) => ids(column.plan.night.slices)), [["b", "urgent"], []]);
  assert.deepEqual(columns.flatMap((column) => ids(column.plan.over)), ["over"]);
  assert.deepEqual(columns.flatMap((column) => ids(column.plan.other)), ["zero"]);
  assert.deepEqual([columns[0].plan.day.slices[0].sheets, columns[0].plan.day.slices[0].min, columns[0].plan.day.slices[0].secPerSheet], [200, 100, 30]);
  assert.equal(boardShiftOf({ status: "night" }), "night");
  assert.equal(boardShiftOf({ status: "no_load" }), "other");
  assert.equal(boardShiftOf(undefined), "other");
});

test("fixed machines win when open, and are flagged when none is open", () => {
  const lines = linesOf(day({ mc: 2, mcNos: ["M1", "M2"] }, { mc: 2 }));
  const columns = buildLineBoard([
    lot("a", "2027-01-10", 100),
    lot("b", "2027-01-10", 100, { fixedMcNos: ["M1"] }),
    lot("c", "2027-01-10", 100, { fixedMcNos: ["M9"] }),
  ], lines, allDay);
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [["a", "b"], ["c"]]);
  assert.equal(columns[1].lots[0].fixedNotOpen, true);
});

test("machine types: a typed lot goes only to lines of its type; lines split into one group per type", () => {
  const lines = linesOf(
    day({ mc: 3, mcNos: ["Q1", "P1", "P2"] }, { mc: 3, mcNos: ["Q1", "P1", "P2"] }),
    [{ mcNo: "Q1", mcType: "Q-CURE" }, { mcNo: "P1", mcType: "P-TYPE" }, { mcNo: "P2", mcType: "P-TYPE" }],
  );
  const columns = buildLineBoard([
    lot("q1", "2027-01-10", 100, { mcType: "Q" }),
    lot("q2", "2027-01-10", 100, { mcType: "Q" }),
    lot("p1", "2027-01-10", 100, { mcType: "P" }),
    lot("x", "2027-01-10", 100, { mcType: "Z" }),
  ], lines, allDay);
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [["q1", "q2"], ["p1"], ["x"]]);
  assert.deepEqual(lineGroups(lines), [{ title: "Q-CURE", indexes: [0] }, { title: "P-TYPE", indexes: [1, 2] }]);
  assert.deepEqual(lineGroups([{ mcType: null }, {}]), [{ title: null, indexes: [0, 1] }]);
});

test("a lot with no load keeps its line free", () => {
  const [column] = buildLineBoard([lot("a", "2027-01-10", null), lot("b", "2027-01-10", 50)], linesOf(day({ mc: 1 }, { mc: 1 })), allDay);
  assert.equal(column.plan.day.usedMin, 50);
  assert.equal(column.lots[0].loadMin, null);
});

test("per-line shift minutes: shift capacity / its MC, 0 where the line does not run", () => {
  const { options } = lineOptions(day({ mc: 2, capacityMin: 1000 }, { mc: 1, capacityMin: 450 }));
  assert.deepEqual(options.map((option) => option.shiftMin), [{ day: 500, night: 450 }, { day: 500, night: 0 }]);
});

test("product grouping is enabled only for FPC-AUTO gates", () => {
  for (const gate of ["AT-FVAC", "AT-FADL", "AT-FIN"]) assert.equal(shouldGroupLinesByProduct(gate), true, gate);
  for (const gate of ["FVAC", "FADL", "FIN", "NON-FADL", "NON-FBLK", "NON-FIN", "MMOT", "MBLK", "MFIN"]) {
    assert.equal(shouldGroupLinesByProduct(gate), false, gate);
  }
});

test("groupByProduct keeps same-product lots on one line until shift cap, then spills to an empty line", () => {
  const lines = linesOf(day({ mc: 3, capacityMin: 1395 }, { mc: 3, capacityMin: 1395 })); // 465 min/line
  const queue = [
    lot("A1", "2027-01-10", 150, { product: "PRD-A" }),
    lot("B1", "2027-01-10", 200, { product: "PRD-B" }),
    lot("A2", "2027-01-10", 150, { product: "PRD-A" }),
    lot("A3", "2027-01-10", 150, { product: "PRD-A" }),
    lot("A4", "2027-01-10", 150, { product: "PRD-A" }), // 450 + 150 > 465 -> spills to Line 3
    lot("B2", "2027-01-10", 200, { product: "PRD-B" }),
  ];
  const grouped = buildLineBoard(queue, lines, allDay, () => null, { groupByProduct: true });
  assert.deepEqual(grouped.map((col) => ids(col.plan.day.slices)), [
    ["A1", "A2", "A3"],
    ["B1", "B2"],
    ["A4"],
  ]);
  // Non-FPC-AUTO (default) keeps least-loaded balancing across lines.
  const balanced = buildLineBoard(queue, lines, allDay);
  assert.deepEqual(balanced.map((col) => ids(col.plan.day.slices)), [
    ["A1", "A3"],
    ["B1", "B2"],
    ["A2", "A4"],
  ]);
});

test("groupByProduct lookahead avoids interrupting a product that still has lots queued in the same shift", () => {
  const lines = linesOf(day({ mc: 2, capacityMin: 930 }, { mc: 2, capacityMin: 930 })); // 465 min/line
  const queue = [
    lot("A1", "2027-01-10", 100, { product: "PRD-A" }),
    lot("B1", "2027-01-10", 100, { product: "PRD-B" }),
    lot("C1", "2027-01-10", 100, { product: "PRD-C" }), // B is done, A still has A2 -> C1 goes behind B1
    lot("A2", "2027-01-10", 100, { product: "PRD-A" }),
  ];
  const columns = buildLineBoard(queue, lines, allDay, () => null, { groupByProduct: true });
  assert.deepEqual(columns.map((col) => ids(col.plan.day.slices)), [
    ["A1", "A2"],
    ["B1", "C1"],
  ]);
});

test("groupByProduct continues D/S -> N/S on the same line and preserves setups for queued N/S products", () => {
  const lines = linesOf(day({ mc: 2, capacityMin: 930 }, { mc: 2, capacityMin: 930 }));
  const shifts: Record<string, BoardShift> = { dA: "day", dB: "day", nC: "night", nA: "night", nB: "night" };
  const queue = [
    lot("dA", "2027-01-10", 200, { product: "PRD-A" }),
    lot("dB", "2027-01-10", 200, { product: "PRD-B" }),
    // N/S starts with PRD-A's machine (Line 1) and PRD-B's machine (Line 2) both carrying setups:
    // nB goes straight to Line 2 (D/S tail = PRD-B), nA to Line 1 (D/S tail = PRD-A).
    lot("nB", "2027-01-10", 200, { product: "PRD-B" }),
    lot("nA", "2027-01-10", 200, { product: "PRD-A" }),
    lot("nC", "2027-01-10", 100, { product: "PRD-C" }),
  ];
  const columns = buildLineBoard(queue, lines, (item) => shifts[item.id], () => null, { groupByProduct: true });
  assert.deepEqual(columns.map((col) => ids(col.plan.day.slices)), [["dA"], ["dB"]]);
  assert.deepEqual(columns.map((col) => ids(col.plan.night.slices)), [["nA", "nC"], ["nB"]]);

  // Even when a brand-new product arrives FIRST in N/S, it avoids stealing an empty line whose D/S product is queued in N/S.
  const queue2 = [
    lot("dA", "2027-01-10", 200, { product: "PRD-A" }),
    lot("dZ", "2027-01-10", 200, { product: "PRD-Z" }), // PRD-Z does not run in N/S
    lot("nC", "2027-01-10", 200, { product: "PRD-C" }), // takes Line 2 (PRD-Z) instead of Line 1 (PRD-A)
    lot("nA", "2027-01-10", 200, { product: "PRD-A" }), // keeps Line 1 seamlessly
  ];
  const shifts2: Record<string, BoardShift> = { dA: "day", dZ: "day", nC: "night", nA: "night" };
  const cols2 = buildLineBoard(queue2, lines, (item) => shifts2[item.id], () => null, { groupByProduct: true });
  assert.deepEqual(cols2.map((col) => ids(col.plan.night.slices)), [["nA"], ["nC"]]);
});

test("groupByProduct still enforces fixed machines, AT-FVAC machine types, and ignores blank/mixed products", () => {
  const lines = linesOf(
    day({ mc: 3, capacityMin: 1395, mcNos: ["Q1", "P1", "P2"] }, { mc: 3, capacityMin: 1395, mcNos: ["Q1", "P1", "P2"] }),
    [{ mcNo: "Q1", mcType: "Q-CURE" }, { mcNo: "P1", mcType: "P-TYPE" }, { mcNo: "P2", mcType: "P-TYPE" }],
  );
  const queue = [
    lot("p1", "2027-01-10", 150, { product: "PRD-P", mcType: "P" }),
    lot("pFix", "2027-01-10", 150, { product: "PRD-P", mcType: "P", fixedMcNos: ["P2"] }),
    lot("p2", "2027-01-10", 150, { product: "PRD-P", mcType: "P" }),
    lot("q1", "2027-01-10", 150, { product: "PRD-P", mcType: "Q" }), // Q lot never goes to P lines even with same product
    lot("m1", "2027-01-10", 160, { product: "Multiple products", mcType: "P" }), // P2: 150 + 160 = 310 > P1(300)
    lot("m2", "2027-01-10", 100, { product: "Multiple products", mcType: "P" }), // does not stick to P2; goes to least-loaded P1
  ];
  const columns = buildLineBoard(queue, lines, allDay, () => null, { groupByProduct: true });
  assert.deepEqual(columns.map((col) => ids(col.plan.day.slices)), [
    ["q1"],
    ["p1", "p2", "m2"],
    ["pFix", "m1"],
  ]);
});
