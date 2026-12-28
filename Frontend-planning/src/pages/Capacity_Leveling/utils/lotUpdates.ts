// The Updates tab of the lot details: the plan updates of one card, in the words the tab shows.

import dayjs from "dayjs";
import type { LotItem, LotStatus } from "../types";
import { lotKind, type PlanUpdateItem } from "./levelingCalculations.ts";
import { cardIdentity } from "./gateDraft.ts";

/** Updates of one gate; Apply takes them together, because the server syncs a lot or a product's Input WIP per gate. */
export interface LotUpdateGroup {
  gate: string;
  items: PlanUpdateItem[];
}

export interface LotUpdates {
  /** Updates of the open card itself, on every gate. */
  own: LotUpdateGroup[];
  /** Updates of the same product's Input WIP at the card's gate: not about this lot. */
  inputWip: LotUpdateGroup[];
}

type OpenCard = Pick<LotItem, "gate" | "kind" | "gateState" | "label" | "product" | "dueDate">;

const isInputWip = (item: PlanUpdateItem) => item.category === "need_changed" || item.category === "need_to_lot";

const groupByGate = (items: readonly PlanUpdateItem[], gateOrder: readonly string[]): LotUpdateGroup[] => {
  const byGate = new Map<string, PlanUpdateItem[]>();
  for (const item of items) byGate.set(item.gate, [...(byGate.get(item.gate) ?? []), item]);
  const rank = (gate: string) => (gateOrder.includes(gate) ? gateOrder.indexOf(gate) : gateOrder.length);
  return [...byGate].map(([gate, list]) => ({ gate, items: list }))
    .sort((a, b) => rank(a.gate) - rank(b.gate) || a.gate.localeCompare(b.gate));
};

export const lotUpdatesOf = (
  card: OpenCard,
  updates: readonly PlanUpdateItem[],
  gateOrder: readonly string[]
): LotUpdates => {
  const product = card.product.trim();
  const productInputWip = updates.filter((item) => isInputWip(item) && item.prdName.trim() === product);

  if (lotKind(card as LotItem) === "need") {
    // Apply takes every due of the product's Input WIP at a gate, so the group lists them all.
    const gates = new Set(productInputWip.filter((item) => item.dueDate === card.dueDate).map((item) => item.gate));
    return { own: groupByGate(productInputWip.filter((item) => gates.has(item.gate)), gateOrder), inputWip: [] };
  }

  const lotNo = card.label.trim();
  const isOwn = (item: PlanUpdateItem) =>
    item.category === "need_to_lot" ? Boolean(item.lotNos?.includes(lotNo)) : item.category !== "need_changed" && item.lotNo === lotNo;
  return {
    own: groupByGate(updates.filter(isOwn), gateOrder),
    inputWip: groupByGate(productInputWip.filter((item) => item.gate === card.gate && !isOwn(item)), gateOrder),
  };
};

export const countUpdates = (groups: readonly LotUpdateGroup[]): number =>
  groups.reduce((sum, group) => sum + group.items.length, 0);

export interface UpdateText {
  title: string;
  /** Old and new value, when the update changes one. */
  from?: string;
  to?: string;
  detail?: string;
}

const day = (iso: string | null | undefined): string => (iso && dayjs(iso).isValid() ? dayjs(iso).format("DD/MM/YY") : "—");
const pcs = (value: number | null | undefined): string => `${Math.round(Number(value) || 0).toLocaleString("en-US")} pcs`;
const joined = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(" · ");

/** One update in plain words: what changes in the plan, never where the lot is. */
export const describeUpdate = (item: PlanUpdateItem): UpdateText => {
  const past = item.pastDate && "before today, so it goes to Past";
  switch (item.category) {
    case "date_changed":
      return {
        title: "Arrival date", from: day(item.currentPlanDate), to: day(item.newPlanDate),
        detail: joined(item.badge, item.newText.includes(" · Due ") && `SO due is now ${day(item.dueDate)}`, past),
      };
    case "due_changed":
      return { title: "SO due", from: day(item.oldDueDate), to: day(item.dueDate) };
    case "new_lot":
      return { title: "Not in this gate's plan yet", detail: joined(`Arrives ${day(item.arriveBy)}`, past) };
    case "removed_wip":
      return { title: "No longer in WIP", detail: "Apply takes the card off this gate's plan" };
    case "not_in_routing":
      return { title: "This gate is not in the routing", detail: joined("Apply takes the card off this gate's plan", item.newText) };
    case "need_to_lot":
      return {
        title: "Input WIP replaced by real lots",
        detail: joined(item.lotNo, `Arrives ${day(item.arriveBy)}`, `Due ${day(item.dueDate)}`, past),
      };
    default: {
      const due = `Due ${day(item.dueDate)}`;
      if (item.needChangeKind === "removed") {
        return { title: "Input WIP no longer needed", detail: joined(pcs(item.oldQty), `Arrives ${day(item.arriveBy)}`, due) };
      }
      if (item.needChangeKind === "new") {
        return { title: "New Input WIP", detail: joined(pcs(item.newQty), `Arrives ${day(item.arriveBy)}`, due, past) };
      }
      if (item.needChangeKind === "date") {
        const qtyChanged = item.oldQty !== item.newQty && `${pcs(item.oldQty)} → ${pcs(item.newQty)}`;
        return { title: "Input WIP date", from: day(item.currentPlanDate), to: day(item.newPlanDate), detail: joined(due, qtyChanged, past) };
      }
      return { title: "Input WIP quantity", from: pcs(item.oldQty), to: pcs(item.newQty), detail: due };
    }
  }
};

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
 * The open card after a reload that gave it a new id (its id holds the arrive date, which Apply changes):
 * the one card on the same gate with the same lot, or for Input WIP the same product, item and due.
 */
export const findSameCard = (lots: readonly LotItem[], previous: LotItem): LotItem | null => {
  const keyOf = (lot: LotItem) => {
    const identity = cardIdentity({
      id: lot.id, gate: lot.gate, kind: lotKind(lot), lotNo: lotKind(lot) === "lot" ? lot.label.trim() : "",
      product: lot.product, item: lot.item, dueDate: lot.dueDate,
    });
    return identity ? `${lot.gate}|${identity}` : null;
  };
  const key = keyOf(previous);
  const matches = key ? lots.filter((lot) => keyOf(lot) === key) : [];
  return matches.length === 1 ? matches[0] : null;
};
