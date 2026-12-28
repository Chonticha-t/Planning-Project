import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation.ts";
import { isMpGate, mpDays, type MpDay } from "../../Capacity_Leveling/utils/mpLines.ts";
import {
  boardColumns, boardShiftOf, lineProductKey, lotLoad, pickLine, shouldGroupLinesByProduct,
  type BoardColumn, type LineOption, type LotPlacement, type ShiftSlice,
} from "./lineBoard.ts";

/*
 * AT-FIN's Lines board: a column per line of an MP group (the products' people per line), as laid by
 * Capacity_Leveling/utils/mpLines.ts. A line exists only in the shifts that need it, so nothing here is a fixed machine.
 */

export interface MpBoard {
  day: MpDay;
  /** Each lot's shift and line, and the reason when it fits on none. */
  allocations: ReadonlyMap<string, BoardShiftAllocation>;
  columns: BoardColumn<LineOption>[];
  /** Lots on no line, in queue order: over capacity, then without load. */
  over: ShiftSlice[];
  other: ShiftSlice[];
}

type Shift = "day" | "night";
const SHIFTS: Shift[] = ["day", "night"];
const units = (value: number) => Math.round(value * 100);

/**
 * Re-assign lots within an already-opened (shift, MP) group of 2+ lines so same-product lots stay
 * together (with D/S -> N/S continuity), without changing total lines, people, or shift assignment.
 * Falls back to the original MP line numbers if sticky packing cannot fit every lot within `lineMin`.
 */
function groupMpShiftLots(
  gate: string,
  day: MpDay,
  queue: readonly LotItem[],
  baseAllocations: ReadonlyMap<string, BoardShiftAllocation>,
  mpGroups: readonly number[],
): Map<string, BoardShiftAllocation> {
  const allocations = new Map(baseAllocations);
  if (!shouldGroupLinesByProduct(gate)) return allocations;

  for (const mp of mpGroups) {
    const dayTailByNo = new Map<number, string | null>();
    for (const code of SHIFTS) {
      const lineNos = day.plan.shifts[code].lineList
        .filter((line) => line.mp === mp)
        .map((line) => line.no)
        .sort((a, b) => a - b);
      if (!lineNos.length) continue;

      const shiftLots = queue.filter((lot) => {
        const alloc = allocations.get(lot.id);
        return alloc?.status === code && alloc.mpLine?.mp === mp && alloc.mpLine.no != null;
      });
      if (!shiftLots.length) continue;

      const recordDayTailFromCurrent = () => {
        if (code !== "day") return;
        for (const lot of shiftLots) {
          const no = allocations.get(lot.id)?.mpLine?.no;
          const prod = lineProductKey(lot);
          if (no != null && prod) dayTailByNo.set(no, prod);
        }
      };

      if (lineNos.length < 2) {
        recordDayTailFromCurrent();
        continue;
      }

      const lineMin = day.shifts[code].lineMin;
      const mpLines: LineOption[] = lineNos.map((no) => ({
        key: `mp:${mp}:${no}`,
        label: `Line ${no}`,
        mcNo: null,
        mcType: null,
        open: true,
        shifts: { day: code === "day", night: code === "night" },
        shiftMin: { day: code === "day" ? lineMin : 0, night: code === "night" ? lineMin : 0 },
      }));

      // Deduplicate repeated physical lots (matching mpLines.ts) so load is counted once per physical lot.
      const uniqueLots: LotItem[] = [];
      const seenLabels = new Set<string>();
      for (const lot of shiftLots) {
        const label = lot.label.trim();
        if (label && seenLabels.has(label)) continue;
        if (label) seenLabels.add(label);
        uniqueLots.push(lot);
      }

      const used = lineNos.map(() => 0);
      const products = lineNos.map(() => new Set<string>());
      const lastProduct: (string | null)[] = lineNos.map(() => null);
      const hasLots = lineNos.map(() => false);
      const dayLastProduct = code === "night" ? lineNos.map((no) => dayTailByNo.get(no) ?? null) : undefined;
      const remainingCount = new Map<string, number>();
      const upcoming = new Set<string>();
      for (const lot of uniqueLots) {
        const prod = lineProductKey(lot);
        if (!prod) continue;
        remainingCount.set(prod, (remainingCount.get(prod) ?? 0) + 1);
        upcoming.add(prod);
      }

      const assignedByLabel = new Map<string, number>();
      const assignedById = new Map<string, number>();
      let allFit = true;

      for (const lot of uniqueLots) {
        const prod = lineProductKey(lot);
        if (prod) {
          const left = (remainingCount.get(prod) ?? 0) - 1;
          if (left > 0) remainingCount.set(prod, left);
          else {
            remainingCount.delete(prod);
            upcoming.delete(prod);
          }
        }
        const target = pickLine(lot, code, mpLines, (idx) => used[idx], {
          products,
          lastProduct,
          hasLots,
          dayLastProduct,
          upcomingProducts: upcoming,
        });
        const load = lotLoad(lot) ?? 0;
        if (units(used[target.line] + load) > units(lineMin)) {
          allFit = false;
          break;
        }
        used[target.line] = Math.round((used[target.line] + load) * 100) / 100;
        hasLots[target.line] = true;
        if (prod) {
          products[target.line].add(prod);
          lastProduct[target.line] = prod;
        }
        const chosenNo = lineNos[target.line];
        assignedById.set(lot.id, chosenNo);
        const label = lot.label.trim();
        if (label) assignedByLabel.set(label, chosenNo);
      }

      if (!allFit) {
        recordDayTailFromCurrent();
        continue;
      }

      for (const lot of shiftLots) {
        const chosenNo = assignedById.get(lot.id) ?? assignedByLabel.get(lot.label.trim());
        const prev = allocations.get(lot.id);
        if (chosenNo == null || !prev) continue;
        const updated: BoardShiftAllocation = { ...prev, mpLine: { mp, no: chosenNo } };
        allocations.set(lot.id, updated);
        for (const id of lot.sourceIds ?? []) allocations.set(id, updated);
      }
      if (code === "day") {
        lineNos.forEach((no, idx) => {
          if (lastProduct[idx]) dayTailByNo.set(no, lastProduct[idx]);
        });
      }
    }
  }
  return allocations;
}

/** null when the gate has no MP lines, is closed, or its capacity has no line count: the ordinary board is used. */
export function buildMpBoard(
  gate: string, date: string, lots: readonly LotItem[], capacity: CapacityDay | undefined, nightCardIds: ReadonlySet<string>,
): MpBoard | null {
  if (!isMpGate(gate) || !capacity || !lots.length) return null;
  const queue = [...lots];
  const days = { [gate]: { [date]: capacity } };
  const day = mpDays(days, queue, { excludePassed: true, nightCardIds }).get(`${gate}|${date}`);
  if (!day) return null;
  const baseAllocations = allocateBoardShifts({ capacity: days }, queue, { excludePassed: true, nightCardIds });

  const groups = new Map<number, number>();
  for (const code of SHIFTS) {
    for (const line of day.plan.shifts[code].lineList) groups.set(line.mp, Math.max(groups.get(line.mp) ?? 0, line.no));
  }
  const sortedMps = [...groups.keys()].sort((a, b) => a - b);
  const allocations = groupMpShiftLots(gate, day, queue, baseAllocations, sortedMps);
  const lines = sortedMps.flatMap((mp) => Array.from({ length: groups.get(mp)! }, (_, index): LineOption => {
    const no = index + 1;
    const runs = (code: Shift) => day.plan.shifts[code].lineList.some((line) => line.mp === mp && line.no === no)
      // A shift that is over keeps its state, so the board says it ended.
      || Boolean(capacity.shifts[code]?.open && capacity.shifts[code].timeLeft === 0);
    const shifts = { day: runs("day"), night: runs("night") };
    return {
      key: `mp:${mp}:${no}`, label: `Line ${no}`, mcNo: null, mcType: `MP ${mp}`, open: true, shifts,
      shiftMin: { day: shifts.day ? day.shifts.day.lineMin : 0, night: shifts.night ? day.shifts.night.lineMin : 0 },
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
