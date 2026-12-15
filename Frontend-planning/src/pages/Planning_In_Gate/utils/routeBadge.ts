import type { LotRouting } from "../hooks/useLotRouting.ts";

/** at: inside the displayed routing; before: known position before it (e.g. K1); check: data disagree; none: no position. */
export type RouteBadgeTone = "at" | "before" | "check" | "none";
/** prefix: the factory of a lot before the displayed routing (e.g. K1), shown muted before the label. */
export interface RouteBadge { tone: RouteBadgeTone; label: string; prefix?: string }

const NONE_LABELS: Record<string, string> = {
  no_wip: "Not in WIP",
  no_lot: "No lot",
  no_routing: "No routing",
  no_displayed_routing: "No routing",
};
const CHECK_STATUSES = new Set(["ambiguous", "product_mismatch", "process_not_found", "inconsistent_position"]);

/** The short label and tone of the Route · Where now pill. */
export function routeBadge(route: LotRouting | undefined, loading: boolean, unavailable: boolean): RouteBadge {
  if (loading) return { tone: "none", label: "Loading…" };
  if (unavailable) return { tone: "none", label: "Routing unavailable" };
  if (route?.status === "matched") return { tone: "at", label: route.current?.process || route.current?.gate || "Details" };
  if (route?.status === "outside_displayed_routing") {
    const factory = route.observed?.factory?.trim();
    const process = route.observed?.process?.trim();
    if (!process) return { tone: "before", label: factory ? `${factory} · Before route` : "Before route" };
    return factory ? { tone: "before", label: process, prefix: factory } : { tone: "before", label: process };
  }
  if (route && CHECK_STATUSES.has(route.status)) return { tone: "check", label: "Check position" };
  return { tone: "none", label: (route && NONE_LABELS[route.status]) || "Position unknown" };
}
