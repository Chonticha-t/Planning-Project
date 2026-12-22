import { useEffect, useState } from "react";
import axios from "axios";
import { getApiBaseUrl } from "@/utils/apiConfig";
import type { LotItem } from "../../Capacity_Leveling/types";

export interface RoutingStep {
  seq: number;
  processId: string | null;
  process: string | null;
  gate: string | null;
  stepInGate: number | null;
  totalInGate: number | null;
  updatedAt: string | null;
}
export interface LotRouting {
  key: string;
  status: string;
  observed?: { process: string | null; factory?: string | null; enteredAt: string | null } | null;
  current: { seq: number; process: string | null; gate: string | null; stepInGate: number | null; totalInGate: number | null; enteredAt: string | null } | null;
  steps: RoutingStep[];
}
export const ROUTING_MESSAGES: Record<string, string> = {
  no_displayed_routing: "No processes are available in the displayed routing scope.",
  outside_displayed_routing: "The lot has not reached the displayed routing yet (it is still in a process before FFPC). No displayed process is highlighted.",
  no_routing: "No routing master found for this product.",
  no_lot: "This requirement has no production lot. Current position is unavailable.",
  no_wip: "No current WIP record found. Completion cannot be inferred.",
  ambiguous: "This process has multiple possible routing positions. Current position cannot be confirmed.",
  product_mismatch: "The current WIP product differs from the saved plan. Review the lot identity.",
  process_not_found: "The WIP process does not match this product's routing.",
  inconsistent_position: "WIP sequence and routing process disagree. Current position cannot be confirmed.",
};
const textOrNull = (value: unknown) => value === null || typeof value === "string";
const integerOrNull = (value: unknown) => value === null || Number.isInteger(value);
const LOOKUP_BATCH_SIZE = 100;

/** Fetch routing and current WIP in read-only batches (<=100 per API call). Never replace a failed read with saved WIP. */
export function useLotRouting(lots: LotItem[]) {
  const items = lots.map(lot => {
    const products = [...new Set((lot.allocations ?? []).map(row => row.prd_name))];
    const product = products.length === 1 ? products[0] : products.length > 1 ? null : lot.product;
    return product && lot.id.length <= 2048 ? { key: lot.id, product, lot: lot.kind === "lot" ? lot.label : null } : null;
  }).filter((item): item is NonNullable<typeof item> => item !== null);
  const requestKey = JSON.stringify(items);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; data: LotRouting[]; checkedAt?: string; error?: string }>({ key: "", data: [] });
  const identity = `${requestKey}|${retry}`;
  useEffect(() => {
    const parsed: { key: string; product: string; lot: string | null }[] = JSON.parse(requestKey);
    if (parsed.length === 0) return;
    const controller = new AbortController();
    (async () => {
      try {
        const batches: typeof parsed[] = [];
        for (let i = 0; i < parsed.length; i += LOOKUP_BATCH_SIZE) {
          batches.push(parsed.slice(i, i + LOOKUP_BATCH_SIZE));
        }
        const batchResponses = await Promise.all(
          batches.map(async batch => {
            const response = await axios.post<{ data: { results: LotRouting[]; checkedAt: string } }>(
              `${getApiBaseUrl()}/capacity_leveling/routing/lookup`, { items: batch },
              { signal: controller.signal, timeout: 20000 },
            );
            const value = response.data?.data;
            const expected = new Set<string>(batch.map(item => item.key));
            const received = new Set<string>();
            if (typeof value?.checkedAt !== "string" || !Array.isArray(value?.results) || value.results.length !== expected.size
              || !value.results.every(result => {
                if (!result || !expected.has(result.key) || received.has(result.key)) return false;
                received.add(result.key);
                return (result.status === "matched" || Object.prototype.hasOwnProperty.call(ROUTING_MESSAGES, result.status))
                  && (result.observed == null || textOrNull(result.observed.process) && textOrNull(result.observed.enteredAt)
                    && (result.observed.factory === undefined || textOrNull(result.observed.factory)))
                  && (result.current === null || Number.isInteger(result.current.seq) && textOrNull(result.current.process)
                    && textOrNull(result.current.gate) && textOrNull(result.current.enteredAt)
                    && integerOrNull(result.current.stepInGate) && integerOrNull(result.current.totalInGate))
                  && (result.status !== "matched" || result.current !== null)
                  && Array.isArray(result.steps) && result.steps.every(step => step && Number.isInteger(step.seq)
                    && textOrNull(step.process) && textOrNull(step.processId) && textOrNull(step.gate)
                    && textOrNull(step.updatedAt) && integerOrNull(step.stepInGate) && integerOrNull(step.totalInGate));
              })) throw new Error("Invalid routing response");
            return value;
          }),
        );
        const allResults = batchResponses.flatMap(value => value.results);
        const checkedAt = batchResponses[batchResponses.length - 1]?.checkedAt;
        if (!controller.signal.aborted) setState({ key: identity, data: allResults, checkedAt });
      } catch {
        if (!controller.signal.aborted) setState({ key: identity, data: [], error: "Unable to load routing and current WIP. Please retry." });
      }
    })();
    return () => controller.abort();
    // The serialized identities prevent refetching on unrelated table renders.
  }, [identity, requestKey]);
  const current = state.key === identity ? state : null;
  return {
    routes: new Map((current?.data ?? []).map(result => [result.key, result])),
    loading: Boolean(items.length && !current),
    error: current?.error, checkedAt: current?.checkedAt,
    retry: () => setRetry(value => value + 1),
  };
}
