import type { LotItem } from "../types";
import type { GateSaveEntry, GateSaveModeInput } from "../hooks/api";
import { applyBoardCardOrder, lotsOnDays, sameNightSet, serializeBoardCardOrder, type BoardCardOrder, type BoardNightCardMap } from "./boardCardOrder.ts";

/**
 * Unsaved changes of one gate: cards whose date changed, days whose card order changed, and how
 * the gate will be saved (normal, or after Update Lots / Reset to Required on that gate).
 */
export interface GateDraftSummary {
  gate: string;
  movedCards: number;
  reorderedDays: number;
  mode: GateSaveModeInput;
}

const groupKey = (gate: string, date: string) => JSON.stringify([gate, date]);

/** Gates loaded live from Summary Gate and not saved yet: Reset to Required wins over Update Lots. */
export const gateMode = (gate: string, resetGates: ReadonlySet<string>, syncGates: ReadonlySet<string>): GateSaveModeInput =>
  resetGates.has(gate) ? "reset" : syncGates.has(gate) ? "sync" : "normal";

/**
 * The date a card's draft is compared with: the Summary Gate date on a gate being reset, otherwise the
 * saved date. A card that already passed its gate keeps its saved date even on a reset gate.
 */
export const draftCompareDate = (
  lot: Pick<LotItem, "gate" | "baseDate" | "savedDate" | "passedGate">,
  resetGates: ReadonlySet<string>,
): string => (resetGates.has(lot.gate) && !lot.passedGate ? lot.baseDate : lot.savedDate);

/**
 * Unsaved changes per gate, in the order of `gateOrder`. A date change compares the planned date
 * with the gate's saved revision (or with the source date after Reset to Required on that gate).
 * A day counts as reordered when its board order differs from the saved order. Gates after
 * Update Lots or Reset to Required always count: their new lot list is not saved yet.
 */
export const summarizeGateDrafts = (
  lots: readonly LotItem[],
  boardLots: LotItem[],
  savedOrder: BoardCardOrder,
  effectiveOrder: BoardCardOrder,
  localOrderKeys: Iterable<string>,
  gateOrder: readonly string[],
  resetGates: ReadonlySet<string> = new Set(),
  syncGates: ReadonlySet<string> = new Set(),
  savedNightCards?: BoardNightCardMap,
  effectiveNightCards?: BoardNightCardMap,
  localNightKeys: Iterable<string> = [],
): GateDraftSummary[] => {
  const summary = new Map<string, GateDraftSummary>();
  const entry = (gate: string) => {
    const existing = summary.get(gate) ?? { gate, movedCards: 0, reorderedDays: 0, mode: gateMode(gate, resetGates, syncGates) };
    summary.set(gate, existing);
    return existing;
  };
  for (const gate of [...resetGates, ...syncGates]) entry(gate);
  for (const lot of lots) {
    if (lot.plannedDate !== draftCompareDate(lot, resetGates)) entry(lot.gate).movedCards++;
  }
  const manualOrderKeys = new Set(localOrderKeys);
  const localKeys = new Set([...manualOrderKeys, ...localNightKeys]);
  if (localKeys.size > 0) {
    const sequence = (ordered: LotItem[]) => {
      const groups = new Map<string, string[]>();
      for (const lot of ordered) {
        const key = groupKey(lot.gate, lot.plannedDate);
        if (!localKeys.has(key)) continue;
        const ids = groups.get(key) ?? [];
        ids.push(lot.id);
        groups.set(key, ids);
      }
      return groups;
    };
    const editedDays = lotsOnDays(boardLots, localKeys);
    const saved = sequence(applyBoardCardOrder(editedDays, savedOrder));
    const effective = sequence(applyBoardCardOrder(editedDays, effectiveOrder, manualOrderKeys));
    for (const [key, ids] of effective) {
      const idSet = new Set(ids);
      const savedNight = new Set([...(savedNightCards?.get(key) ?? [])].filter((id) => idSet.has(id)));
      const effectiveNight = new Set([...(effectiveNightCards?.get(key) ?? [])].filter((id) => idSet.has(id)));
      const orderSame = ids.join("\u0000") === (saved.get(key) ?? []).join("\u0000");
      const nightSame = sameNightSet(savedNight, effectiveNight);
      if (orderSame && nightSame) continue;
      const [gate] = JSON.parse(key) as [string, string];
      entry(gate).reorderedDays++;
    }
  }
  const rank = new Map(gateOrder.map((gate, index) => [gate, index]));
  return [...summary.values()]
    .filter((item) => item.movedCards > 0 || item.reorderedDays > 0 || item.mode !== "normal")
    .sort((a, b) => (rank.get(a.gate) ?? 99) - (rank.get(b.gate) ?? 99) || a.gate.localeCompare(b.gate));
};

/** What a board card needs for its unsaved draft to follow it to a new card id. */
export interface DraftCardIdentity {
  id: string;
  gate: string;
  kind?: string;
  /** Trimmed lot number; empty for Need WIP and unidentified work. */
  lotNo: string;
  product?: string | null;
  item?: string | null;
  dueDate?: string | null;
}

// What does not change when Summary Gate recomputes: the lot number, or for Need WIP the product,
// item and SO due date. Unidentified work has none, so its draft is not carried.
export const cardIdentity = (card: DraftCardIdentity) => {
  if (card.kind === "lot") return card.lotNo ? `lot|${card.lotNo}` : "";
  if (card.kind === "need") return `need|${(card.product ?? "").trim()}|${(card.item ?? "").trim()}|${(card.dueDate ?? "").trim()}`;
  return "";
};

/**
 * A card's id holds values Summary Gate recomputes every few minutes (a lot's arrive date, a Need
 * WIP card's pri), so a reload can give the card a new id. An unsaved draft on a card that is gone
 * follows it to its new card when they share an identity (see cardIdentity) that had exactly one card
 * on that gate before and has exactly one now, and the new card has no draft of its own. The server
 * applies the same rule to saved moves. Returns new card id -> old card id.
 */
export const carryDraftToNewCards = (
  draftIds: Iterable<string>,
  previous: readonly DraftCardIdentity[],
  next: readonly DraftCardIdentity[],
): Map<string, string> => {
  const keyOf = (card: DraftCardIdentity) => {
    const identity = cardIdentity(card);
    return identity ? `${card.gate}|${identity}` : null;
  };
  const previousById = new Map(previous.map((card) => [card.id, card]));
  const previousCount = new Map<string, number>();
  for (const card of previous) {
    const key = keyOf(card);
    if (key) previousCount.set(key, (previousCount.get(key) ?? 0) + 1);
  }
  const nextIds = new Set(next.map((card) => card.id));
  const nextByKey = new Map<string, string[]>();
  for (const card of next) {
    const key = keyOf(card);
    if (key) nextByKey.set(key, [...(nextByKey.get(key) ?? []), card.id]);
  }
  const drafts = new Set(draftIds);
  const carried = new Map<string, string>();
  for (const oldId of drafts) {
    if (nextIds.has(oldId)) continue;
    const card = previousById.get(oldId);
    const key = card ? keyOf(card) : null;
    if (!key || previousCount.get(key) !== 1) continue;
    const targets = nextByKey.get(key);
    if (!targets || targets.length !== 1) continue;
    const [newId] = targets;
    if (drafts.has(newId) || carried.has(newId)) continue;
    carried.set(newId, oldId);
  }
  return carried;
};

/**
 * One save entry per chosen gate: its moved cards (planned date differs from the source date, from
 * today on) and its board order from today on. Gates that are not chosen are not sent at all, so
 * the server leaves them on their current revision and their draft stays on this board.
 */
export const buildGateSaveEntries = (
  lots: readonly LotItem[],
  boardLots: LotItem[],
  effectiveOrder: BoardCardOrder,
  today: string,
  gates: readonly string[],
  baseRevision: (gate: string) => number,
  mode: (gate: string) => GateSaveModeInput,
  syncLots?: (gate: string) => readonly string[] | undefined,
  effectiveNightCards?: BoardNightCardMap,
  manualOrderKeys?: ReadonlySet<string>,
): GateSaveEntry[] => {
  const order = serializeBoardCardOrder(boardLots, effectiveOrder, today, effectiveNightCards, manualOrderKeys);
  return gates.map((gate) => {
    const gateSaveMode = mode(gate);
    const chosenSyncLots = gateSaveMode === "sync" ? syncLots?.(gate) : undefined;
    return {
      gate,
      baseRevision: baseRevision(gate),
      mode: gateSaveMode,
      ...(chosenSyncLots && chosenSyncLots.length > 0 ? { syncLots: [...chosenSyncLots] } : {}),
      moves: lots.flatMap((lot) => lot.gate === gate && !lot.passedGate && lot.plannedDate !== lot.baseDate && lot.plannedDate >= today
        ? [{ workKey: lot.workKey, gate: lot.gate, plannedDate: lot.plannedDate }] : []),
      boardCardOrder: order.filter((group) => group.gate === gate),
    };
  });
};

/** A move the server ignored because the lot passed its gate before the save; plannedDate is the date it kept. */
export interface PassedKeptMove {
  gate: string;
  lotNo: string | null;
  plannedDate: string;
}

/** Warning after a save whose moves of lots that passed the gate meanwhile were not applied; null when none. */
export const passedKeptMessage = (items: readonly PassedKeptMove[]): string | null => {
  if (!items.length) return null;
  const label = (item: PassedKeptMove) => (item.lotNo ? `${item.lotNo} (${item.gate})` : `${item.gate} card`);
  if (items.length === 1) return `${label(items[0])} passed the gate before saving; its date stayed ${items[0].plannedDate}.`;
  const shown = items.slice(0, 3).map(label).join(", ");
  const more = items.length > 3 ? ` and ${items.length - 3} more` : "";
  return `${items.length} lots passed the gate before saving and kept their planned date: ${shown}${more}.`;
};
