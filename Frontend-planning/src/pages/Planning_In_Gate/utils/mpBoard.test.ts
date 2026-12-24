import test from "node:test";
import assert from "node:assert/strict";
import { buildMpBoard } from "./mpBoard.ts";
import { capacityLeft } from "./extraLines.ts";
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
  // A line shows its own 445 minutes, and the List gets the same shift, line and reason.
  assert.deepEqual([four.plan.day.capacityMin, four.plan.day.usedMin], [445, 400]);
  assert.deepEqual(board.allocations.get("C")?.mpLine, { mp: 4, no: 1 });
  assert.equal(board.allocations.get("C")?.status, "night");
  assert.match(board.allocations.get("D")?.reason ?? "", /MP 4 lines/);
});

test("an OT line shows its 610 minutes, the other lines 445", () => {
  const some = day(3, 24) as CapacityDay;
  some.shifts.day = { ...some.shifts.day, otOn: true, otLines: 1, capacityMin: 2 * 445 + 610 };
  const board = buildMpBoard("AT-FIN", DATE, [lot("A", 479, 1), lot("B", 100, 5)], some, none)!;
  assert.deepEqual(board.columns.map((column) => [column.mcType, Math.round(column.plan.day.capacityMin!)]), [["MP 1", 610], ["MP 5", 445]]);
  assert.equal(board.over.length, 0);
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
