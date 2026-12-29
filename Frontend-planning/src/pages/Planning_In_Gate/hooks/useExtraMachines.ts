import { useMemo, useState } from "react";
import toast from "react-hot-toast";
import { toApiFailure } from "../../Capacity_Leveling/hooks/api";
import { latestUndone } from "../utils/changeEffect";
import { CHANGE_DONE, type ExtraDraft, type ExtraMachine, type UndoneChange } from "../utils/extraLines";
import { changeMachine, fetchExtraMachines, undoMachineChange, type ExtraMachinesResponse } from "./extraMachineApi";
import { keepSame, useAutoRefresh } from "./useAutoRefresh";
import { useInGateRead } from "./useInGateRead";

const errorMessage = () => "Unable to load the machines added or stopped.";
const NONE: ExtraMachine[] = [];
const NONE_UNDONE: UndoneChange[] = [];

const rangeReader = (from: string, to: string) => {
  const same = keepSame<ExtraMachinesResponse>();
  return async (signal: AbortSignal) => same(await fetchExtraMachines(from, to, signal));
};

/**
 * The machines added or stopped from one factory day to another, for every gate. Planning In Gate reads
 * the day it shows, Planning Leveling the days of its board; both make and undo changes through here.
 */
export function useExtraMachines(from: string, to: string, enabled: boolean) {
  const [busy, setBusy] = useState(false);
  const read = useMemo(() => rangeReader(from, to), [from, to]);
  const { data, loading, error, reload, revalidate } = useInGateRead(`${from}|${to}`, enabled, read, errorMessage);
  // A change made on one page shows on the other.
  useAutoRefresh(enabled, revalidate);

  /** Runs one write and reloads the list, also after a refusal: someone else may have changed it. */
  const write = async (action: () => Promise<void>, done: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      toast.success(done);
      return true;
    } catch (failure) {
      toast.error(toApiFailure(failure).message);
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  };

  const undone = useMemo(() => (data ? latestUndone(data.undone, data.machines) : NONE_UNDONE), [data]);
  return {
    machines: data?.machines ?? NONE,
    /** Each machine of a date once, the latest first; none that is added or stopped again. */
    undone,
    /** False while the list is unknown: loading for the first time, failed, or no table yet. */
    ready: Boolean(data?.schemaReady),
    closeReady: Boolean(data?.closeReady),
    schemaMissing: data?.schemaReady === false,
    loading, error, busy, reload,
    change: (gate: string, date: string, draft: ExtraDraft) => write(() => changeMachine({ gate, date, ...draft }),
      `${draft.mcNo} ${CHANGE_DONE[draft.action]} from ${draft.startTime}.`),
    undo: (machine: Pick<ExtraMachine, "id" | "mcNo" | "action">) => write(() => undoMachineChange(machine.id),
      `Undone. ${machine.mcNo} ${machine.action === "close" ? "runs again" : "no longer runs"} on this date.`),
  };
}
