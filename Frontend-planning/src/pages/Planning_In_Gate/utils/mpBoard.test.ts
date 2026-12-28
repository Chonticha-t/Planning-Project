import test from "node:test";
import assert from "node:assert/strict";
import { buildMpBoard } from "./mpBoard.ts";
import { capacityLeft, shiftScheduleOf, workMinute } from "./extraLines.ts";
import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";

const DATE = "2026-12-24";
const lot = (id: string, loadMin: number | null, mp: number, extra: Partial<LotItem> = {}) => ({
  id, gate: "AT-FIN", plannedDate: DATE, kind: "lot", label: id, loadMin, product: `PRD-${mp}`, sheets: 10,
  allocations: [{ route_mp: mp }], ...extra,
}) as unknown as LotItem;
const shift = (mc: number, manpower: number | null) => ({ open: true, otOn: false, mc, manpower, capacityMin: mc * 445, mcNos: null });
const day = (mc: number, manpower: number | null) => ({
  off: false, hasOt: false, capacityMin: mc * 890, shifts: { day: shift(mc, manpower), night: shift(mc, manpower) },
}) as unknown as CapacityDay;
const none = new Set<string>();
const ids = (parts: readonly { item: { lot: LotItem } }[]) => parts.map((part) => part.item.lot.id);

test("one column per line of an MP group; lots on no line are listed apart with a reason", () => {
  const lots = [lot("A", 400, 4), lot("B", 300, 2), lot("C", 100, 4), lot("D", 400, 4), lot("E", 400, 4), lot("N", null, 4)];
  const board = buildMpBoard("AT-FIN", DATE, lots, day(2, 6), none)!;
  assert.deepEqual(board.columns.map((column) => [column.mcType, column.label]), [["MP 2", "Line 1"], ["MP 4", "Line 1"]]);
  const [two, four] = board.columns;
  assert.deepEqual([ids(two.plan.day.slices), two.shifts.night], [["B"], false]);
  assert.deepEqual([ids(four.plan.day.slices), ids(four.plan.night.slices)], [["A"], ["C"]]);
  assert.deepEqual([ids(board.over), ids(board.other)], [["D", "E"], ["N"]]);
  // A line shows its own 445 minutes, and each lot keeps its shift, line and reason.
  assert.deepEqual([four.plan.day.capacityMin, four.plan.day.usedMin], [445, 400]);
  assert.deepEqual(board.allocations.get("C")?.mpLine, { mp: 4, no: 1 });
  assert.equal(board.allocations.get("C")?.status, "night");
  assert.match(board.allocations.get("D")?.reason ?? "", /MP 4 lines/);
});

test("today counts the time left: at 14:00 half of D/S is gone, and at 21:00 D/S has ended", () => {
  const lots = [lot("A", 300, 4), lot("B", 200, 4)];
  const at14 = buildMpBoard("AT-FIN", DATE, lots, capacityLeft(day(1, 4), 14 * 60), none)!;
  assert.deepEqual([ids(at14.columns[0].plan.day.slices), ids(at14.columns[0].plan.night.slices)], [["B"], ["A"]]);
  assert.equal(at14.columns[0].plan.day.capacityMin, 222.5);
  const at21 = buildMpBoard("AT-FIN", DATE, lots, capacityLeft(day(1, 4), 21 * 60), none)!;
  assert.deepEqual([ids(at21.columns[0].plan.night.slices), ids(at21.over)], [["A"], ["B"]]);
  assert.equal(at21.columns[0].shifts.day, true, "the ended shift is still shown, as ended");
});

test("other gates, a closed day's empty queue and a capacity without a line count keep the ordinary board", () => {
  assert.equal(buildMpBoard("AT-FADL", DATE, [lot("A", 10, 4)], day(1, 4), none), null);
  assert.equal(buildMpBoard("AT-FIN", DATE, [], day(1, 4), none), null);
  const old = day(1, 4);
  delete (old.shifts.day as { mc?: number }).mc;
  assert.equal(buildMpBoard("AT-FIN", DATE, [lot("A", 10, 4)], old, none), null);
});

test("AT-FIN groups same-product lots on the same line within an MP group of 2+ lines and continues D/S -> N/S", () => {
  const lots = [
    // D/S (2 MP 4 lines × 445 min): interleaved PRD-A and PRD-B -> Line 1 runs PRD-A, Line 2 runs PRD-B.
    lot("A1", 150, 4, { product: "PRD-A" }),
    lot("B1", 150, 4, { product: "PRD-B" }),
    lot("A2", 150, 4, { product: "PRD-A" }),
    lot("B2", 150, 4, { product: "PRD-B" }),
    lot("A3", 100, 4, { product: "PRD-A" }), // fits on Line 1 (400/445)
    lot("B3", 100, 4, { product: "PRD-B" }), // fits on Line 2 (400/445)
    // N/S (2 MP 4 lines × 445 min): B arrives first, A arrives second -> B continues on Line 2, A on Line 1.
    lot("B4", 200, 4, { product: "PRD-B" }),
    lot("A4", 200, 4, { product: "PRD-A" }),
    lot("B5", 200, 4, { product: "PRD-B" }),
    lot("A5", 200, 4, { product: "PRD-A" }),
  ];
  const board = buildMpBoard("AT-FIN", DATE, lots, day(2, 8), none)!;
  assert.equal(board.columns.length, 2);
  assert.deepEqual(board.columns.map((col) => ids(col.plan.day.slices)), [
    ["A1", "A2", "A3"],
    ["B1", "B2", "B3"],
  ]);
  assert.deepEqual(board.columns.map((col) => ids(col.plan.night.slices)), [
    ["A4", "A5"],
    ["B4", "B5"],
  ]);
  assert.deepEqual(board.allocations.get("B4")?.mpLine, { mp: 4, no: 2 });
  assert.deepEqual(board.allocations.get("A4")?.mpLine, { mp: 4, no: 1 });
  assert.equal(board.over.length, 0);
});

test("AT-FIN falls back cleanly to original MP line numbers if sticky grouping cannot fit within opened lines", () => {
  // First-fit fits all 4 lots into 2 lines of 445 min: Line 1 = [P1(260), P3(180)] (440), Line 2 = [P2(260), P4(180)] (440).
  // Sticky grouping would try to put P3(180, PRD-A) on Line 1 (260+180=440) and P4(180, PRD-B) on Line 2 (260+180=440) - fits too.
  // Force a true bin-pack conflict: 2 lines of 445 min.
  // First-fit packs: Line 1 = [A1(200), B1(240)] = 440; Line 2 = [A2(150), C1(150), D1(140)] = 440.
  // Sticky puts A1(200) on L1, B1(240) on L2, A2(150) on L1 (350), C1(150) on L2 (390) -> D1(140) fits neither L1 (490) nor L2 (530)!
  const lots = [
    lot("A1", 200, 4, { product: "PRD-A" }),
    lot("B1", 240, 4, { product: "PRD-B" }),
    lot("A2", 150, 4, { product: "PRD-A" }),
    lot("C1", 150, 4, { product: "PRD-C" }),
    lot("D1", 140, 4, { product: "PRD-D" }),
  ];
  const board = buildMpBoard("AT-FIN", DATE, lots, day(2, 8), none)!;
  assert.equal(board.columns.length, 2);
  assert.equal(board.over.length, 0);
  assert.ok(board.columns.every((col) => col.plan.day.usedMin <= 445));
  assert.deepEqual(board.columns.map((col) => ids(col.plan.day.slices)), [
    ["A1", "B1"],
    ["A2", "C1", "D1"],
  ]);
});

test("AT-FIN with FPC-AUTO schedule ends non-OT D/S at 16:45 and preserves full 165 OT min during the 16:45-17:25 gap", () => {
  const schedule = shiftScheduleOf("AT-FIN");
  const lots = [lot("A", 150, 4), lot("B", 300, 4)];

  // Non-OT day (445 min): at 16:45 D/S has ended, so both lots run in N/S (or over) while D/S stays visible as ended.
  const at1645NoOt = buildMpBoard("AT-FIN", DATE, lots, capacityLeft(day(1, 4), workMinute("16:45"), { schedule }), none)!;
  assert.equal(at1645NoOt.columns[0].shifts.day, true, "ended D/S shift remains visible");
  assert.deepEqual(ids(at1645NoOt.columns[0].plan.day.slices), []);
  assert.equal(at1645NoOt.columns[0].plan.day.capacityMin, 0);
  assert.deepEqual(ids(at1645NoOt.columns[0].plan.night.slices), ["A"]);
  assert.deepEqual(ids(at1645NoOt.over), ["B"]);

  // OT day (610 = 445 normal + 165 OT): at 17:00 (break gap), D/S has exact 165 OT min left and fullMin stays 610.
  const otDay = {
    off: false,
    hasOt: true,
    capacityMin: 1220,
    shifts: {
      day: { open: true, otOn: true, mc: 1, manpower: 4, capacityMin: 610, normalCapacityMin: 445, otCapacityMin: 165, mcNos: null },
      night: { open: true, otOn: true, mc: 1, manpower: 4, capacityMin: 610, normalCapacityMin: 445, otCapacityMin: 165, mcNos: null },
    },
  } as unknown as CapacityDay;
  const at1700Ot = buildMpBoard("AT-FIN", DATE, lots, capacityLeft(otDay, workMinute("17:00"), { schedule }), none)!;
  assert.equal(at1700Ot.day.shifts.day.lineMin, 165);
  assert.equal(at1700Ot.day.shifts.day.fullMin, 610);
  assert.deepEqual(ids(at1700Ot.columns[0].plan.day.slices), ["A"]);
  assert.deepEqual(ids(at1700Ot.columns[0].plan.night.slices), ["B"]);
  assert.equal(at1700Ot.over.length, 0);
});
