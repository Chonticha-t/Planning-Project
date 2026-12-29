// The Updates tab of the lot details: which plan updates belong to one card, and where its lot is now.

import type { LotItem, LotStatus } from "../types";
import { lotKind, type PlanUpdateItem } from "./levelingCalculations.ts";
import { cardIdentity } from "./gateDraft.ts";

export interface LotUpdates {
  /** Updates of the open card itself, on every gate, in gate order. */
  own: PlanUpdateItem[];
  /** Updates of the same product's Input WIP at the card's gate: not about this lot. */
  inputWip: PlanUpdateItem[];
}

type OpenCard = Pick<LotItem, "gate" | "kind" | "gateState" | "label" | "product" | "dueDate">;

const isInputWip = (item: PlanUpdateItem) => item.category === "need_changed" || item.category === "need_to_lot";

const inGateOrder = (items: readonly PlanUpdateItem[], gateOrder: readonly string[]): PlanUpdateItem[] => {
  const rank = (gate: string) => (gateOrder.includes(gate) ? gateOrder.indexOf(gate) : gateOrder.length);
  return [...items].sort((a, b) => rank(a.gate) - rank(b.gate) || a.gate.localeCompare(b.gate));
};

export const lotUpdatesOf = (
  card: OpenCard,
  updates: readonly PlanUpdateItem[],
  gateOrder: readonly string[]
): LotUpdates => {
  const product = card.product.trim();
  const productInputWip = updates.filter((item) => isInputWip(item) && item.prdName.trim() === product);

  if (lotKind(card as LotItem) === "need") {
    // Apply takes every due of the product's Input WIP at a gate, so the list holds them all.
    const gates = new Set(productInputWip.filter((item) => item.dueDate === card.dueDate).map((item) => item.gate));
    return { own: inGateOrder(productInputWip.filter((item) => gates.has(item.gate)), gateOrder), inputWip: [] };
  }

  const lotNo = card.label.trim();
  const isOwn = (item: PlanUpdateItem) =>
    item.category === "need_to_lot" ? Boolean(item.lotNos?.includes(lotNo)) : item.category !== "need_changed" && item.lotNo === lotNo;
  return {
    own: inGateOrder(updates.filter(isOwn), gateOrder),
    inputWip: productInputWip.filter((item) => item.gate === card.gate && !isOwn(item)),
  };
};

const pcs = (value: number): string => `${Math.round(value).toLocaleString("en-US")} pcs`;

/** Where the lot is now: "AT-FIN · AT-FPIC2", or only the process while Summary Gate has no row for it. */
export const lotPlaceText = (status: LotStatus): string => {
  if (!status.procDisp) return status.inWip ? "In WIP, process unknown" : "Not in WIP";
  return status.gate && status.gate !== status.procDisp ? `${status.gate} · ${status.procDisp}` : status.procDisp;
};

/** Why no SO due uses the lot; null while one does. */
export const notNeededText = (status: LotStatus): string | null => {
  if (!status.notNeeded) return null;
  const { reason, soBal, stock } = status.notNeeded;
  if (reason === "no_so") return "The product has no open SO due.";
  if (reason === "stock") {
    return soBal !== null && stock !== null && stock >= soBal
      ? `Stock already covers the SO (${pcs(stock)} for ${pcs(soBal)}).`
      : "Stock already covers every SO due of the product.";
  }
  if (reason === "other_lots") return "Other lots in WIP already cover every SO due of the product.";
  return "Summary Gate gives this lot to no SO due.";
};

/**
 * What stays the same on a card when its id changes (the id holds the arrive date, which Apply changes): its gate
 * with the lot, or for Input WIP the product, item and due. Null when the card has none of these.
 */
export const sameCardKey = (lot: LotItem): string | null => {
  const identity = cardIdentity({
    id: lot.id, gate: lot.gate, kind: lotKind(lot), lotNo: lotKind(lot) === "lot" ? lot.label.trim() : "",
    product: lot.product, item: lot.item, dueDate: lot.dueDate,
  });
  return identity ? `${lot.gate}|${identity}` : null;
};

/** The open card after a reload that gave it a new id: the one card with the same key. */
export const findSameCard = (lots: readonly LotItem[], previous: LotItem): LotItem | null => {
  const key = sameCardKey(previous);
  const matches = key ? lots.filter((lot) => sameCardKey(lot) === key) : [];
  return matches.length === 1 ? matches[0] : null;
};
