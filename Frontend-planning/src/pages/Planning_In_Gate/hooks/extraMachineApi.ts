import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { ExtraDraft, ExtraMachine, UndoneChange } from "../utils/extraLines";

const BASE = () => `${getApiBaseUrl()}/in_gate/extra_machine`;

export interface ExtraMachinesResponse {
  machines: ExtraMachine[];
  /** Changes taken back in the last days, the latest first. */
  undone: UndoneChange[];
  /** False until the table planning.in_gate_extra_machine exists. */
  schemaReady: boolean;
  /** False until that table has its action column: machines can be added but not stopped. */
  closeReady?: boolean;
}

/** The machines added or stopped from one factory day to another, both included. */
export async function fetchExtraMachines(from: string, to: string, signal?: AbortSignal): Promise<ExtraMachinesResponse> {
  const params = from === to ? { date: from } : { from, to };
  const { data } = await axios.get<{ data: ExtraMachinesResponse }>(BASE(), { params, signal, timeout: 15000 });
  const value = data?.data;
  if (!value || !Array.isArray(value.machines)) throw new Error("Invalid added machines response.");
  return { ...value, machines: value.machines.map((machine) => ({ ...machine, action: machine.action ?? "open" })), undone: value.undone ?? [] };
}

/** Adds or stops a machine on one factory day, today or later. */
export const changeMachine = async (payload: ExtraDraft & { gate: string; date: string }) => {
  await axios.post(BASE(), payload, { timeout: 15000 });
};

/** Undoes a change: an added machine leaves, a stopped one runs again. */
export const undoMachineChange = async (id: string) => {
  await axios.delete(`${BASE()}/${encodeURIComponent(id)}`, { timeout: 15000 });
};
