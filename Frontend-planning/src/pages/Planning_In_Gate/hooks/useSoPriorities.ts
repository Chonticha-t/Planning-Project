import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { LotItem } from "../../Capacity_Leveling/types";
import { isSoPriority, soPairKey, soPairs, type SoPriority, type SoPriorityTarget } from "../utils/lineBoard";

interface PriorityResult {
  product: string;
  dueDate: string;
  lotNo?: string | null;
  priority: string | null;
}

/**
 * Per-lot priority read directly from planning.planning_summary so the line board matches
 * Planning Summary exactly (FFPC lots are Normal / untagged; PRE_FFPC and Need WIP keep their priority).
 */
export function useSoPriorities(lots: readonly LotItem[], enabled: boolean) {
  const items = useMemo(() => {
    const pairs = new Map<string, SoPriorityTarget>();
    for (const lot of lots) {
      for (const pair of soPairs(lot)) {
        pairs.set(soPairKey(pair.product, pair.dueDate, pair.lotNo), pair);
      }
    }
    return [...pairs.values()].sort((a, b) =>
      soPairKey(a.product, a.dueDate, a.lotNo).localeCompare(soPairKey(b.product, b.dueDate, b.lotNo)),
    );
  }, [lots]);
  const requestKey = JSON.stringify(items);
  const [state, setState] = useState<{ key: string; priorities: Map<string, SoPriority | null>; error?: string }>(
    { key: "", priorities: new Map() },
  );

  useEffect(() => {
    if (!enabled) return;
    const body = JSON.parse(requestKey) as SoPriorityTarget[];
    if (!body.length) return;
    const controller = new AbortController();
    axios.post<{ data: { results: PriorityResult[] } }>(
      `${getApiBaseUrl()}/capacity_leveling/routing/priority`, { items: body },
      { signal: controller.signal, timeout: 20000 },
    ).then((response) => {
      const results = response.data?.data?.results;
      if (!Array.isArray(results)) throw new Error("Invalid priority response");
      const priorities = new Map<string, SoPriority | null>(results.map((row) =>
        [soPairKey(row.product, row.dueDate, row.lotNo), isSoPriority(row.priority) ? row.priority : null]));
      setState({ key: requestKey, priorities });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ key: requestKey, priorities: new Map(), error: "SO priority is unavailable. Showing queue order." });
    });
    return () => controller.abort();
  }, [enabled, requestKey]);

  const current = state.key === requestKey ? state : null;
  return {
    priorities: current?.priorities ?? new Map<string, SoPriority | null>(),
    loading: enabled && items.length > 0 && !current,
    error: current?.error,
  };
}
