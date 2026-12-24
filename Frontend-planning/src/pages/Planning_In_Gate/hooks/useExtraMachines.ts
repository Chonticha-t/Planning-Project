import { useCallback, useState } from "react";
import toast from "react-hot-toast";
import { toApiFailure } from "../../Capacity_Leveling/hooks/api";
import type { ExtraDraft, ExtraMachine } from "../utils/extraLines";
import { changeMachine, fetchExtraMachines, undoMachineChange } from "./extraMachineApi";
import { useInGateRead } from "./useInGateRead";

const errorMessage = () => "Unable to load the machines opened or closed today.";
const NONE: ExtraMachine[] = [];

/** The machines opened or closed during the shift on one factory day, for every gate. */
export function useExtraMachines(date: string, enabled: boolean) {
  const [busy, setBusy] = useState(false);
  const read = useCallback((signal: AbortSignal) => fetchExtraMachines(date, signal), [date]);
  const { data, loading, error, reload } = useInGateRead(date, enabled, read, errorMessage);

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

  return {
    machines: data?.machines ?? NONE,
    /** False while the list is unknown: loading for the first time, failed, or no table yet. */
    ready: Boolean(data?.schemaReady),
    closeReady: Boolean(data?.closeReady),
    schemaMissing: data?.schemaReady === false,
    loading, error, busy, reload,
    change: (gate: string, draft: ExtraDraft) => write(() => changeMachine({ gate, date, ...draft }),
      `${draft.mcNo} ${draft.action === "close" ? "closed" : "opened"} from ${draft.startTime}.`),
    undo: (machine: Pick<ExtraMachine, "id" | "mcNo" | "action">) => write(() => undoMachineChange(machine.id),
      `${machine.mcNo} ${machine.action === "close" ? "runs again" : "closed"}.`),
  };
}
