import { useMemo } from "react";
import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import type { CapacityMachine } from "../../Capacity_Leveling/utils/mcNos";
import { activeLines, boardShiftOf, buildLineBoard, lineOptions, lotPriority, type SoPriority } from "../utils/lineBoard";
import { useSoPriorities } from "./useSoPriorities";

interface Options {
  gate: string;
  /** Lots still waiting at the gate, in queue order. */
  lots: readonly LotItem[];
  capacity?: CapacityDay;
  machines: readonly CapacityMachine[];
  /** The List view's shift of each lot (allocateBoardShifts), so both views agree. */
  allocations: ReadonlyMap<string, BoardShiftAllocation>;
  enabled: boolean;
}

/**
 * The gate's lines for the day and the lots placed on them, in the List's shifts and order, each
 * tagged with its SO priority. Shared by the summary card above the Queue and the Lines table, so both
 * show the same numbers.
 */
export function useLineBoard({ gate, lots, capacity, machines, allocations, enabled }: Options) {
  const gateMachines = useMemo(() => machines.filter((machine) => machine.gate === gate), [machines, gate]);
  const setup = useMemo(() => lineOptions(capacity, gateMachines), [capacity, gateMachines]);
  const lines = useMemo(() => activeLines(setup.options, null), [setup.options]);
  const so = useSoPriorities(lots, enabled);
  const columns = useMemo(
    () => buildLineBoard(lots, lines, (lot) => boardShiftOf(allocations.get(lot.id)), (lot) => lotPriority(lot, so.priorities)),
    [lots, lines, allocations, so.priorities],
  );
  const closed = useMemo(() => setup.options.filter((option) => !option.open), [setup.options]);
  const placed = useMemo(() => columns.flatMap((column) => column.lots), [columns]);
  const countOf = (priority: SoPriority) => placed.filter((item) => item.priority === priority).length;
  return { setup, lines, columns, closed, placed, so, countOf, capacity };
}

export type LineBoardData = ReturnType<typeof useLineBoard>;
