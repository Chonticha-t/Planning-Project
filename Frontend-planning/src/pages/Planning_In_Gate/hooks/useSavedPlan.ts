import { useCallback } from "react";
import axios from "axios";
import { fetchCurrentPlan, fetchCurrentPlanVersion } from "../../Capacity_Leveling/hooks/api";
import { readLatestSavedPlan } from "../utils/savedPlan";
import { useAutoRefresh } from "./useAutoRefresh";
import { useInGateRead } from "./useInGateRead";

const read = (signal: AbortSignal, refresh: boolean) => readLatestSavedPlan({
  current: signal => fetchCurrentPlan(signal, refresh, true),
}, signal);

const errorMessage = (failure: unknown) => axios.isAxiosError(failure)
  ? "Unable to load the saved plan. Check your connection and access, then reload."
  : failure instanceof Error ? failure.message : "Unable to load the saved plan. Please reload.";

export function useSavedPlan() {
  const { data, ...state } = useInGateRead("active-plan", true, read, errorMessage);
  const { revalidate } = state;
  const shown = data?.version;
  // The plan takes seconds to load, so only its version is asked until that changes: a new save in Planning
  // Leveling, or new capacity. A failed question waits for the next one; the page keeps the plan it has.
  const check = useCallback(() => {
    fetchCurrentPlanVersion().then((version) => { if (version && version !== shown) revalidate(); }, () => {});
  }, [shown, revalidate]);
  useAutoRefresh(Boolean(shown), check);
  return { saved: data ?? null, ...state };
}
