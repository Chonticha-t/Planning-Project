// The search box of the Gate Arrival Board. It covers the days on the board and the Past rail, so a lot
// planned before today is found even while the rail is closed.

import type { LotItem } from "../types";
import { isNeedWipLabel, lotKind } from "./levelingCalculations.ts";

/** Whether a card matches the search text by lot no., product or item; an empty search matches every card. */
export const matchesBoardSearch = (lot: Pick<LotItem, "label" | "product" | "item">, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [lot.label, lot.product, lot.item].some((value) => (value || "").toLowerCase().includes(q));
};

export interface BoardSearchOptions {
  products: { product: string; count: number }[];
  /** Real lots only; `past` marks a lot that sits in the Past rail. */
  matchingLots: { lot: LotItem; past: boolean }[];
}

/** What the search dropdown offers: products with their card count, and the lots whose number matches. */
export const boardSearchOptions = (
  lots: readonly LotItem[],
  pastLots: readonly LotItem[],
  query: string
): BoardSearchOptions => {
  const q = query.trim().toLowerCase();
  const productCounts = new Map<string, number>();
  for (const lot of [...lots, ...pastLots]) {
    if (!lot.product) continue;
    productCounts.set(lot.product, (productCounts.get(lot.product) ?? 0) + 1);
  }
  const products = [...productCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([product]) => !q || product.toLowerCase().includes(q))
    .map(([product, count]) => ({ product, count }));

  const isMatch = (lot: LotItem) =>
    lotKind(lot) !== "need" && !isNeedWipLabel(lot.label) && (lot.label || "").toLowerCase().includes(q);
  const matchingLots = q
    ? [
        ...lots.filter(isMatch).map((lot) => ({ lot, past: false })),
        ...pastLots.filter(isMatch).map((lot) => ({ lot, past: true })),
      ]
    : [];

  return { products, matchingLots };
};

/** Cards left by the search and filters, the Past rail included: "1 card (1 past)". */
export const filteredCountLabel = (onBoard: number, past: number): string => {
  const total = onBoard + past;
  return `${total} ${total === 1 ? "card" : "cards"}${past > 0 ? ` (${past} past)` : ""}`;
};
