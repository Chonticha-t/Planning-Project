import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation.ts";
import { isMpGate, mpDays, mpLineMin, type MpDay } from "../../Capacity_Leveling/utils/mpLines.ts";
import { boardColumns, boardShiftOf, type BoardColumn, type LineOption, type LotPlacement, type ShiftSlice } from "./lineBoard.ts";

/*
 * AT-FIN's Lines board: a column per line of an MP group (the products' people per line), as laid by
 * Capacity_Leveling/utils/mpLines.ts. A line exists only in the shifts that need it, so nothing here is a fixed machine.
 */

export interface MpBoard {
  day: MpDay;
  /** The List's allocations with this board's shifts, lines and reasons, so both views agree. */
  allocations: ReadonlyMap<string, BoardShiftAllocation>;
  columns: BoardColumn<LineOption>[];
  /** Lots on no line, in queue order: over capacity, then without load. */
  over: ShiftSlice[];
  other: ShiftSlice[];
}

type Shift = "day" | "night";
const SHIFTS: Shift[] = ["day", "night"];

/** null when the gate has no MP lines, is closed, or its capacity has no line count: the ordinary board is used. */
export function buildMpBoard(
  gate: string, date: string, lots: readonly LotItem[], capacity: CapacityDay | undefined, nightCardIds: ReadonlySet<string>,
): MpBoard | null {
  if (!isMpGate(gate) || !capacity || !lots.length) return null;
  const queue = [...lots];
  const days = { [gate]: { [date]: capacity } };
  const day = mpDays(days, queue, { excludePassed: true, nightCardIds }).get(`${gate}|${date}`);
  if (!day) return null;
  const allocations = allocateBoardShifts({ capacity: days }, queue, { excludePassed: true, nightCardIds });

  const groups = new Map<number, number>();
  for (const code of SHIFTS) {
    for (const line of day.plan.shifts[code].lineList) groups.set(line.mp, Math.max(groups.get(line.mp) ?? 0, line.no));
  }
  const lines = [...groups].sort(([a], [b]) => a - b).flatMap(([mp, count]) => Array.from({ length: count }, (_, index): LineOption => {
    const no = index + 1;
    const runs = (code: Shift) => day.plan.shifts[code].lineList.some((line) => line.mp === mp && line.no === no)
      // A shift that is over keeps its state, so the board says it ended.
      || Boolean(capacity.shifts[code]?.open && capacity.shifts[code].timeLeft === 0);
    const shifts = { day: runs("day"), night: runs("night") };
    const minutes = (code: Shift) => (shifts[code]
      ? mpLineMin(day.shifts[code], day.plan.shifts[code].lineList.find((line) => line.mp === mp && line.no === no)) : 0);
    return {
      key: `mp:${mp}:${no}`, label: `Line ${no}`, mcNo: null, mcType: `MP ${mp}`, open: true, shifts,
      shiftMin: { day: minutes("day"), night: minutes("night") },
    };
  }));
  const index = new Map(lines.map((line, at) => [line.key, at]));
  // Lots on no line are kept in one extra column, taken off again below.
  const waiting: LineOption = { key: "waiting", label: "", mcNo: null, mcType: null, open: false, shifts: { day: false, night: false }, shiftMin: { day: 0, night: 0 } };
  const placements = queue.map((lot, order): LotPlacement => {
    const allocation = allocations.get(lot.id);
    const line = allocation?.mpLine?.no ? index.get(`mp:${allocation.mpLine.mp}:${allocation.mpLine.no}`) : undefined;
    const shift = boardShiftOf(allocation);
    return { lot, order, shift, line: line ?? lines.length, fixedNotOpen: false };
  });
  const columns = boardColumns([...lines, waiting], placements);
  const { over, other } = columns.pop()!.plan;
  return { day, allocations, columns, over, other };
}
