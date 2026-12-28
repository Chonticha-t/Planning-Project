import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { toApiFailure } from "../../Capacity_Leveling/hooks/api";
import { latestUndone } from "../utils/changeEffect";
import { CHANGE_DONE, type ExtraDraft, type ExtraMachine, type UndoneChange } from "../utils/extraLines";
import { changeMachine, fetchExtraMachines, undoMachineChange, type ExtraMachinesResponse } from "./extraMachineApi";
import { useInGateRead } from "./useInGateRead";

const errorMessage = () => "Unable to load the machines added or stopped.";
const NONE: ExtraMachine[] = [];
const NONE_UNDONE: UndoneChange[] = [];
/** Both pages read the list again this often, so a change made on one shows on the other. */
const POLL_MS = 30_000;

/** Reads a range of days; an answer that says the same as the last one returns that same object, so nothing is drawn again. */
const rangeReader = (from: string, to: string) => {
  let last: { text: string; value: ExtraMachinesResponse } | null = null;
  return async (signal: AbortSignal) => {
    const value = await fetchExtraMachines(from, to, signal);
    const text = JSON.stringify(value);
    if (last?.text !== text) last = { text, value };
    return last.value;
  };
};

/**
 * The machines added or stopped from one factory day to another, for every gate. Planning In Gate reads
 * the day it shows, Planning Leveling the days of its board; both make and undo changes through here.
 */
export function useExtraMachines(from: string, to: string, enabled: boolean) {
  const [busy, setBusy] = useState(false);
  const read = useMemo(() => rangeReader(from, to), [from, to]);
  const { data, loading, error, reload, revalidate } = useInGateRead(`${from}|${to}`, enabled, read, errorMessage);
  useEffect(() => {
    if (!enabled) return;
    const check = () => { if (document.visibilityState !== "hidden") revalidate(); };
    const timer = window.setInterval(check, POLL_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [enabled, revalidate]);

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
