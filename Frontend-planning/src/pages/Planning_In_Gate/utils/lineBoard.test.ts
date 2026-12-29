/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../../Capacity_Leveling/types";
import {
  activeLines, boardShiftOf, buildLineBoard, lineGroups, lineOptions, lineSetup, lotPriority,
  soPairKey, soPairs, type BoardShift, type SoPriority,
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
  // "b" and "urgent" can only use line 1, so "a" gets line 2 and "c" shares the D/S that is free on line 1.
  assert.deepEqual(columns.map((column) => ids(column.plan.day.slices)), [["c"], ["a"]]);
  // Line 2 does not run N/S, so both N/S lots go to line 1, in queue order even though one is Urgent.
  assert.deepEqual(columns.map((column) => ids(column.plan.night.slices)), [["b", "urgent"], []]);
  assert.deepEqual(columns.flatMap((column) => ids(column.plan.over)), ["over"]);
  assert.deepEqual(columns.flatMap((column) => ids(column.plan.other)), ["zero"]);
  assert.deepEqual([columns[1].plan.day.slices[0].sheets, columns[1].plan.day.slices[0].min, columns[1].plan.day.slices[0].secPerSheet], [200, 100, 30]);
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
  assert.deepEqual(columns.map((column) => column.lots.map((placed) => placed.lot.id)), [["b", "c"], ["a"]]);
  assert.equal(columns[0].lots[1].fixedNotOpen, true);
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

/** Four lines, 445 min in each shift, as AT-FVAC Q on 05/01. */
const four = () => linesOf(day({ mc: 4, capacityMin: 1780 }, { mc: 4, capacityMin: 1780 }));
const row = (columns: ReturnType<typeof buildLineBoard>) => columns.map((column) => ids(column.plan.day.slices));
const queueOf = (names: string[], minutes: Record<string, number>, mustOut = "2027-01-07") => {
  const seen: Record<string, number> = {};
  return names.map((product) => {
    seen[product] = (seen[product] ?? 0) + 1;
    return lot(`${product}${seen[product]}`, mustOut, minutes[product], { product });
  });
};
/** 890 min a day after the board's date, 05/01. */
const minutesAfter = (mustOut: string) => Math.max(0, Number(mustOut.slice(8)) - 5) * 890;

test("the planners' layout: a line per product, and the lines left over to the product with the most work", () => {
  const minutes = { K363: 1188, K116: 505, K117: 505 };
  const board = (names: string[]) => row(buildLineBoard(queueOf(names, minutes), four(), allDay, () => null, { minutesAfter }));
  assert.deepEqual(board(["K363", "K363", "K363", "K363", "K116", "K117"]), [["K3631", "K3633"], ["K3632", "K3634"], ["K1161"], ["K1171"]]);
  // The queue decides which product comes first, not how the lines are shared.
  assert.deepEqual(board(["K116", "K363", "K363", "K117", "K363", "K363"]), [["K1161"], ["K3631", "K3633"], ["K3632", "K3634"], ["K1171"]]);
});

test("a product that fits in the shift stays on one line, though others are free", () => {
  assert.deepEqual(row(buildLineBoard(queueOf(["A", "B", "A", "A"], { A: 100, B: 200 }), four(), allDay)), [["A1", "A2", "A3"], ["B1"], [], []]);
  // 5 x 150 min: two lines would run to 450 of 445, so a third one joins.
  assert.deepEqual(row(buildLineBoard(queueOf(["A", "A", "A", "A", "A"], { A: 150 }), four(), allDay)), [["A1", "A4"], ["A2", "A5"], ["A3"], []]);
});

test("more products than lines: the next one shares the line with the least work, and no product is split", () => {
  const names = ["A", "B", "C", "D", "E", "A", "E", "B"];
  assert.deepEqual(row(buildLineBoard(queueOf(names, { A: 100, B: 100, C: 60, D: 90, E: 40 }), four(), allDay)),
    [["A1", "A2"], ["B1", "B2"], ["C1", "E1", "E2"], ["D1"]]);
});

test("a lot leaves its product's line only when it would miss its Must out", () => {
  const lines = linesOf(day({ mc: 2, capacityMin: 890 }, { mc: 2, capacityMin: 890 }));
  const names = ["A", "A", "A", "A", "B"];
  const board = (mustOut: string) => row(buildLineBoard(queueOf(names, { A: 300, B: 100 }, mustOut), lines, allDay, () => null, { minutesAfter }));
  // 1,200 min on line 1: past the shift, but done by the end of 06/01 (1,780 min).
  assert.deepEqual(board("2027-01-06"), [["A1", "A2", "A3", "A4"], ["B1"]]);
  // Due today (890 min): two lots fit there, the others go to line 2 and still make it.
  assert.deepEqual(board("2027-01-05"), [["A1", "A2"], ["A3", "A4", "B1"]]);
  // No line can finish them all in time, and moving more would only add setups.
  const late = buildLineBoard(queueOf(["A", "A", "B"], { A: 900, B: 900 }, "2027-01-05"), lines, allDay, () => null, { minutesAfter });
  assert.deepEqual(row(late), [["A1", "A2"], ["B1"]]);
});

test("a product keeps its line from D/S to N/S, and its over-capacity lots are listed there", () => {
  const lines = linesOf(day({ mc: 2, capacityMin: 930 }, { mc: 2, capacityMin: 930 }));
  const shifts: Record<string, BoardShift> = { A1: "day", B1: "day", B2: "night", A2: "night", C1: "night", B3: "over" };
  const columns = buildLineBoard(queueOf(["A", "B", "B", "A", "C", "B"], { A: 200, B: 200, C: 100 }), lines, (item) => shifts[item.id]);
  assert.deepEqual(columns.map((column) => [column.plan.day.slices, column.plan.night.slices, column.plan.over].map(ids)), [
    [["A1"], ["A2", "C1"], []],
    [["B1"], ["B2"], ["B3"]],
  ]);
});

test("fixed machines and AT-FVAC machine types bind a product's lots, and blank or mixed cards never group", () => {
  const lines = linesOf(
    day({ mc: 3, capacityMin: 1395, mcNos: ["Q1", "P1", "P2"] }, { mc: 3, capacityMin: 1395, mcNos: ["Q1", "P1", "P2"] }),
    [{ mcNo: "Q1", mcType: "Q-CURE" }, { mcNo: "P1", mcType: "P-TYPE" }, { mcNo: "P2", mcType: "P-TYPE" }],
  );
  const queue = [
    lot("p1", "2027-01-10", 150, { product: "PRD-P", mcType: "P" }),
    lot("pFix", "2027-01-10", 150, { product: "PRD-P", mcType: "P", fixedMcNos: ["P2"] }),
    lot("p2", "2027-01-10", 150, { product: "PRD-P", mcType: "P" }),
    lot("q1", "2027-01-10", 150, { product: "PRD-P", mcType: "Q" }), // Q lot never goes to P lines even with same product
    lot("m1", "2027-01-10", 160, { product: "Multiple products", mcType: "P" }),
    lot("m2", "2027-01-10", 100, { product: "Multiple products", mcType: "P" }),
  ];
  const columns = buildLineBoard(queue, lines, allDay);
  assert.deepEqual(columns.map((col) => ids(col.plan.day.slices)), [
    ["q1"],
    ["m1", "m2"],
    ["p1", "pFix", "p2"], // The product follows its fixed lot, so it needs one setup.
  ]);
  // Mixed cards share a name, not a product: each takes a line of its own.
  const mixed = ["m1", "m2", "m3"].map((id, index) => lot(id, "2027-01-10", 50, { product: index === 2 ? " " : "Multiple products" }));
  assert.deepEqual(row(buildLineBoard(mixed, four(), allDay)), [["m1"], ["m2"], ["m3"], []]);
});
