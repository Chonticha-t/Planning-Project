import { useCallback } from "react";
import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { InGateCategory } from "../types";
import { validateMonthlyOutput } from "../utils/monthlyOutput";
import { useInGateRead } from "./useInGateRead";

const errorMessage = () => "Unable to load observed output. Please retry.";

export function useMonthlyOutput(
  month: string,
  category: InGateCategory,
  search: string,
  enabled: boolean,
  /** "current" or YYYY-MM-DD: observed output only for lots in that plan; null = all output. */
  plan?: string | null,
) {
  const query = search.trim();
  const scopedPlan = plan ?? null;
  const read = useCallback(async (signal: AbortSignal, refresh: boolean) => {
    const response = await axios.get(`${getApiBaseUrl()}/capacity_leveling/routing/output/month`, {
      params: { month, category, search: query, refresh, ...(scopedPlan ? { plan: scopedPlan } : {}) },
      signal,
      timeout: 20000,
    });
    return validateMonthlyOutput(response.data?.data, month, category, query, scopedPlan);
  }, [month, category, query, scopedPlan]);
  return useInGateRead(JSON.stringify([month, category, query, scopedPlan]), enabled, read, errorMessage, 250);
}
