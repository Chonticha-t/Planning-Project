import { useMemo } from "react";
import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import type { CapacityMachine } from "../../Capacity_Leveling/utils/mcNos";
import { activeLines, assignLotsToLines, lineOptions, lotPriority, type SoPriority } from "../utils/lineBoard";
import { useSoPriorities } from "./useSoPriorities";

interface Options {
  gate: string;
  /** Lots still waiting at the gate, in queue order. */
  lots: readonly LotItem[];
  capacity?: CapacityDay;
  machines: readonly CapacityMachine[];
  enabled: boolean;
}

/**
 * The gate's lines for the day and the lots placed on them (Urgent, High, Top first). Shared by the
 * summary card above the Queue and the Lines table, so both show the same numbers.
 */
export function useLineBoard({ gate, lots, capacity, machines, enabled }: Options) {
  const gateMachines = useMemo(() => machines.filter((machine) => machine.gate === gate), [machines, gate]);
  const setup = useMemo(() => lineOptions(capacity, gateMachines), [capacity, gateMachines]);
  const lines = useMemo(() => activeLines(setup.options, null), [setup.options]);
  const so = useSoPriorities(lots, enabled);
  const columns = useMemo(() => assignLotsToLines(lots, lines, (lot) => lotPriority(lot, so.priorities)), [lots, lines, so.priorities]);
  const closed = useMemo(() => setup.options.filter((option) => !option.open), [setup.options]);
  const placed = useMemo(() => columns.flatMap((column) => column.lots), [columns]);
  const countOf = (priority: SoPriority) => placed.filter((item) => item.priority === priority).length;
  return { setup, lines, columns, closed, placed, so, countOf, capacity };
}

export type LineBoardData = ReturnType<typeof useLineBoard>;
