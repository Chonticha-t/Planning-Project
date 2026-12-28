// What Apply sends for the chosen plan updates, from the Plan Updates list or from the Updates tab of one lot.

import type { PlanUpdateAction, PlanUpdateItem } from "./levelingCalculations.ts";

export interface UpdateLotsSelection {
  gates: string[];
  /** Per-gate tokens to sync selectively (lotNo or "NEED:<prdName>"). Omitted for full gate refresh. */
  syncLotsByGate: Record<string, string[]>;
  /** Total PlanUpdateItem entries selected. */
  selectedCount: number;
  /** Newly pulled real lot keys ("gate|lotNo|arriveBy") for board highlight. */
  addedLotKeys: string[];
  /** Per gate, the earliest past date an applied item puts a card on; the board opens its Past days there. */
  pastDateByGate: Record<string, string>;
  /** Concise human-readable summary for toast and shared draft log. */
  summaryText: string;
}

export const buildActionSummary = (items: readonly PlanUpdateItem[]): string => {
  const counts: Record<PlanUpdateAction, number> = {
    Remove: 0,
    Replace: 0,
    Add: 0,
    Update: 0,
  };
  for (const item of items) {
    counts[item.actionLabel] = (counts[item.actionLabel] || 0) + 1;
  }
  return (Object.entries(counts) as [PlanUpdateAction, number][])
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
};

export const buildSelectionFromItems = (
  items: readonly PlanUpdateItem[],
  gateOrder: readonly string[]
): UpdateLotsSelection => {
  const tokensByGate = new Map<string, Set<string>>();
  const addedLotKeys = new Set<string>();
  const pastDateByGate: Record<string, string> = {};

  for (const item of items) {
    if (item.pastDate && !(pastDateByGate[item.gate] <= item.arriveBy)) pastDateByGate[item.gate] = item.arriveBy;
    let set = tokensByGate.get(item.gate);
    if (!set) {
      set = new Set<string>();
      tokensByGate.set(item.gate, set);
    }
    for (const token of item.syncTokens) {
      const trimmed = token.trim();
      if (trimmed) set.add(trimmed);
    }
    for (const key of item.addedLotKeys) {
      if (key) addedLotKeys.add(key);
    }
  }

  const orderedGates = [
    ...gateOrder.filter((gate) => tokensByGate.has(gate)),
    ...[...tokensByGate.keys()].filter((gate) => !gateOrder.includes(gate)).sort(),
  ];

  const syncLotsByGate: Record<string, string[]> = {};
  for (const gate of orderedGates) {
    const tokens = [...(tokensByGate.get(gate) ?? [])].sort();
    if (tokens.length > 0) syncLotsByGate[gate] = tokens;
  }

  return {
    gates: orderedGates,
    syncLotsByGate,
    selectedCount: items.length,
    addedLotKeys: [...addedLotKeys],
    pastDateByGate,
    summaryText: buildActionSummary(items),
  };
};
