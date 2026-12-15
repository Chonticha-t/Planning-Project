import axios from "axios";
import { fetchCurrentPlan } from "../../Capacity_Leveling/hooks/api";
import { readLatestSavedPlan } from "../utils/savedPlan";
import { useInGateRead } from "./useInGateRead";

const read = (signal: AbortSignal, refresh: boolean) => readLatestSavedPlan({
  current: signal => fetchCurrentPlan(signal, refresh, true),
}, signal);

const errorMessage = (failure: unknown) => axios.isAxiosError(failure)
  ? "Unable to load the saved plan. Check your connection and access, then reload."
  : failure instanceof Error ? failure.message : "Unable to load the saved plan. Please reload.";

export function useSavedPlan() {
  const { data, ...state } = useInGateRead("active-plan", true, read, errorMessage);
  return { saved: data ?? null, ...state };
}
