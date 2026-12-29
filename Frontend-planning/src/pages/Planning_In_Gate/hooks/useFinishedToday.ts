import { useMemo } from "react";
import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import { keepSame, useAutoRefresh } from "./useAutoRefresh";
import { useInGateRead } from "./useInGateRead";

export interface FinishedEvidence {
  id: string; product: string; lotNo: string; gate: string; nextGate: string;
  currentProcess: string | null; scannedAt: string; scanType: "SCAN IN";
  workDate?: string; shift?: string;
  processGroup: string | null; sourceUpdatedAt: string | null;
}
interface FinishedState {
  rows: FinishedEvidence[];
  /** False until the lots have loaded once, so that "none finished" is not shown for "not known yet". */
  ready: boolean;
  loading: boolean; error?: string; reload: () => void;
}

const errorMessage = () => "Unable to load finished lots, so some may still show in the queue.";
const NONE: FinishedEvidence[] = [];

const dayReader = (date: string) => {
  const same = keepSame<FinishedEvidence[]>();
  return async (signal: AbortSignal, refresh: boolean) => {
    const response = await axios.get<{ data: { date: string; coverage: string; checkedAt: string; rows: FinishedEvidence[]; unresolved: number } }>(
      `${getApiBaseUrl()}/capacity_leveling/routing/finished`, { params: { date, refresh }, signal, timeout: 20000 });
    const value = response.data?.data;
    const ids = new Set<string>();
    if (value?.date !== date || value.coverage !== "latest_wip_only" || typeof value.checkedAt !== "string"
      || !Number.isSafeInteger(value.unresolved) || value.unresolved < 0 || !Array.isArray(value.rows)
      || !value.rows.every(row => {
        if (!row || typeof row.id !== "string" || ids.has(row.id)) return false;
        ids.add(row.id);
        return [row.product, row.lotNo, row.gate, row.nextGate].every(item => typeof item === "string" && item.length > 0)
          && row.gate !== "PRE_FFPC" && row.scanType === "SCAN IN"
          && typeof row.scannedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(row.scannedAt)
          && (row.currentProcess === null || typeof row.currentProcess === "string")
          && (row.processGroup === null || ["EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"].includes(row.processGroup))
          && (row.sourceUpdatedAt === null || typeof row.sourceUpdatedAt === "string");
      })) throw new Error("Invalid finished response");
    return same(value.rows);
  };
};

/** Factory-day (08:00–07:59 work_date) evidence from gate_output_log, matching Monthly Summary. */
export function useFinishedToday(date: string, enabled: boolean): FinishedState {
  const read = useMemo(() => dayReader(date), [date]);
  const { data, loading, error, reload, revalidate } = useInGateRead(date, enabled, read, errorMessage);
  // A lot the next gate scans in leaves the queue of a screen left open, and shows under OUTPUT.
  useAutoRefresh(enabled, revalidate);
  return { rows: data ?? NONE, ready: Boolean(data), loading, error, reload };
}
