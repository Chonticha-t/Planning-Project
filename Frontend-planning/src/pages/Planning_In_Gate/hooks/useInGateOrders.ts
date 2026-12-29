import { useMemo } from "react";
import type { InGateQueueOrder } from "../types";
import { fetchInGateOrders, type InGateOrdersResponse } from "./inGateOrderApi";
import { keepSame, useAutoRefresh } from "./useAutoRefresh";
import { useInGateRead } from "./useInGateRead";

const errorMessage = () => "Unable to load Planning In Gate queue orders.";
const NONE: InGateQueueOrder[] = [];

export function useInGateOrders(enabled = true) {
  const read = useMemo(() => {
    const same = keepSame<InGateOrdersResponse>();
    return async (signal: AbortSignal) => same(await fetchInGateOrders(signal));
  }, []);
  const { data, ...state } = useInGateRead("in-gate-orders", enabled, read, errorMessage);
  // What another planner saved shows on every screen left open.
  useAutoRefresh(enabled, state.revalidate);
  return {
    ...state,
    orders: data?.orders ?? NONE,
    schemaReady: data?.schemaReady ?? true,
    pinReady: data?.pinReady ?? false,
  };
}
