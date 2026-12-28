import { useMemo, useState } from "react";
import type { DialogDay } from "../../Planning_In_Gate/components/AdjustCapacityDialog";
import type { useExtraMachines } from "../../Planning_In_Gate/hooks/useExtraMachines";
import { useInGateRead } from "../../Planning_In_Gate/hooks/useInGateRead";
import type { ChangeEffect } from "../../Planning_In_Gate/utils/changeEffect";
import { factoryMinute, shiftClockOf, type ExtraMachine } from "../../Planning_In_Gate/utils/extraLines";
import { factoryWorkDate } from "../../Planning_In_Gate/utils/todayRollover";
import type { GateCell, LevelingData, LotItem } from "../types";
import { cellWithChanges } from "../utils/capacityChanges";
import type { CapacityMachine } from "../utils/mcNos";
import { fetchLevelingData } from "./api";

export interface AdjustmentsSource {
  store: ReturnType<typeof useExtraMachines>;
  machines: readonly CapacityMachine[];
  /** The board as loaded, its capacity without the changes; null when it could not be loaded. */
  data: LevelingData | null;
  lots: LotItem[];
}

const UNDONE_SHOWN = 5;
const pctText = (cell: GateCell) => (cell.configured && cell.capacityMin ? `${cell.pct}%` : "no capacity");
const loadText = (before: GateCell | null, after: GateCell | null): Pick<ChangeEffect, "load" | "loadAlert"> => {
  if (!before || !after) return {};
  const [was, will] = [pctText(before), pctText(after)];
  return { load: was === will ? `stays ${was}` : `${was} to ${will}`, loadAlert: was !== will && after.pct > 100 && after.pct > before.pct };
};
const dateError = () => "This date could not be loaded. Close and choose it again, or change it in Planning In Gate.";

/**
 * The machines added or stopped on one date, for Capacity Configuration: the list Planning In Gate uses
 * too, and the add and undo dialogs that are open. Each change is stored at once; the page's Save
 * changes button has nothing to do with it.
 */
export function useAdjustments(source: AdjustmentsSource, enabled: boolean) {
  const { store, machines, data, lots } = source;
  const today = factoryWorkDate();
  /** The gate and date to add or stop a machine on. It stays behind the undo dialog, which goes back to it. */
  const [target, setTarget] = useState<{ gate: string; date: string } | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);

  const changes = store.machines.filter((change) => change.date >= today);
  const undoing = changes.find((change) => change.id === undoId);

  // The board holds only its own days: a later date is read on its own, and so is the night running
  // from 00:00 to 08:00, which belongs to the date before the board's first one.
  const isOnBoard = (date: string) => Boolean(data && Object.values(data.capacity).some((days) => days[date]));
  const shownDate = undoing?.date ?? target?.date ?? today;
  const readDate = useMemo(() => (signal: AbortSignal) => fetchLevelingData(shownDate, shownDate, signal), [shownDate]);
  const read = useInGateRead(`date|${shownDate}`, enabled && Boolean(data) && !isOnBoard(shownDate), readDate, dateError);

  const dayOf = (gate: string, date: string) => data?.capacity[gate]?.[date] ?? read.data?.capacity[gate]?.[date];
  const clockOf = (gate: string, date: string) => shiftClockOf(gate, dayOf(gate, date), (data?.requiredCapacity ?? read.data?.requiredCapacity)?.[gate]?.[date]);
  const infoOf = (gate: string, date: string): DialogDay => ({
    gate, date, today, day: dayOf(gate, date), clock: clockOf(gate, date), now: date === today ? factoryMinute() : null,
    machines: machines.filter((machine) => machine.gate === gate),
    changes: store.machines.filter((change) => change.gate === gate && change.date === date),
  });
  /** The load % before and after, on a date the board shows. */
  const loadOf = (gate: string, date: string, before: readonly ExtraMachine[], after: readonly ExtraMachine[]) => {
    if (!data?.days.some((day) => day.date === date)) return {};
    const cell = (list: readonly ExtraMachine[]) => cellWithChanges(data, lots, gate, date, list, machines);
    return loadText(cell(before), cell(after));
  };

  return {
    store, today, changes, infoOf, clockOf, loadOf, target, undoing,
    undone: store.undone.filter((change) => change.date >= today).slice(0, UNDONE_SHOWN),
    dateLoading: read.loading,
    dateError: read.error,
    /** Why no machine can be added or stopped at all yet. */
    blocked: store.schemaMissing ? "Not set up yet: database table missing"
      : !store.ready ? (store.error ? "The list could not be loaded" : "Loading…")
      : !data ? "Load the board first" : null,
    open: (gate: string, date: string) => {
      if (read.error) read.reload();
      setTarget({ gate, date });
    },
    close: () => setTarget(null),
    startUndo: (change: ExtraMachine) => setUndoId(change.id),
    endUndo: () => setUndoId(null),
  };
}

export type Adjustments = ReturnType<typeof useAdjustments>;
