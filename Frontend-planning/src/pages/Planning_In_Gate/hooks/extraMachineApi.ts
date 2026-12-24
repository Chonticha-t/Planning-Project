import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { ExtraDraft, ExtraMachine } from "../utils/extraLines";

const BASE = () => `${getApiBaseUrl()}/in_gate/extra_machine`;

export interface ExtraMachinesResponse {
  machines: ExtraMachine[];
  /** False until the table planning.in_gate_extra_machine exists. */
  schemaReady: boolean;
  /** False until that table has its action column: machines can be opened but not closed. */
  closeReady?: boolean;
}

export async function fetchExtraMachines(date: string, signal?: AbortSignal): Promise<ExtraMachinesResponse> {
  const { data } = await axios.get<{ data: ExtraMachinesResponse }>(BASE(), { params: { date }, signal, timeout: 15000 });
  const value = data?.data;
  if (!value || !Array.isArray(value.machines)) throw new Error("Invalid opened machines response.");
  return { ...value, machines: value.machines.map((machine) => ({ ...machine, action: machine.action ?? "open" })) };
}

/** Opens or closes a machine for the day. */
export const changeMachine = async (payload: ExtraDraft & { gate: string; date: string }) => {
  await axios.post(BASE(), payload, { timeout: 15000 });
};

/** Takes a change back: an opened machine leaves, a closed one runs again. */
export const undoMachineChange = async (id: string) => {
  await axios.delete(`${BASE()}/${encodeURIComponent(id)}`, { timeout: 15000 });
};
