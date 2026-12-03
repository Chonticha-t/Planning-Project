import type { LotItem } from "../types";
import type { GateSaveEntry, GateSaveModeInput } from "../hooks/api";
import { applyBoardCardOrder, serializeBoardCardOrder, type BoardCardOrder } from "./boardCardOrder.ts";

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
): GateDraftSummary[] => {
  const summary = new Map<string, GateDraftSummary>();
  const entry = (gate: string) => {
    const existing = summary.get(gate) ?? { gate, movedCards: 0, reorderedDays: 0, mode: gateMode(gate, resetGates, syncGates) };
    summary.set(gate, existing);
    return existing;
  };
  for (const gate of [...resetGates, ...syncGates]) entry(gate);
  for (const lot of lots) {
    if (lot.plannedDate !== (resetGates.has(lot.gate) ? lot.baseDate : lot.savedDate)) entry(lot.gate).movedCards++;
  }
  const localKeys = new Set(localOrderKeys);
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
    const saved = sequence(applyBoardCardOrder(boardLots, savedOrder));
    const effective = sequence(applyBoardCardOrder(boardLots, effectiveOrder));
    for (const [key, ids] of effective) {
      if (ids.join("\u0000") === (saved.get(key) ?? []).join("\u0000")) continue;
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
}

/**
 * Update Lots can change a lot's arrive date, which gives its card a new id. On the given gates, an
 * unsaved draft on a card that is gone follows the lot to its new card when the lot had exactly one
 * card on that gate before and has exactly one now, and the new card has no draft of its own. The
 * server applies the same rule to saved moves. Returns new card id -> old card id.
 */
export const carryDraftToNewCards = (
  draftIds: Iterable<string>,
  previous: readonly DraftCardIdentity[],
  next: readonly DraftCardIdentity[],
  gates: ReadonlySet<string>,
): Map<string, string> => {
  const lotKey = (card: DraftCardIdentity) =>
    card.kind === "lot" && card.lotNo && gates.has(card.gate) ? `${card.gate}|${card.lotNo}` : null;
  const previousById = new Map(previous.map((card) => [card.id, card]));
  const previousCount = new Map<string, number>();
  for (const card of previous) {
    const key = lotKey(card);
    if (key) previousCount.set(key, (previousCount.get(key) ?? 0) + 1);
  }
  const nextIds = new Set(next.map((card) => card.id));
  const nextByLot = new Map<string, string[]>();
  for (const card of next) {
    const key = lotKey(card);
    if (key) nextByLot.set(key, [...(nextByLot.get(key) ?? []), card.id]);
  }
  const drafts = new Set(draftIds);
  const carried = new Map<string, string>();
  for (const oldId of drafts) {
    if (nextIds.has(oldId)) continue;
    const card = previousById.get(oldId);
    const key = card ? lotKey(card) : null;
    if (!key || previousCount.get(key) !== 1) continue;
    const targets = nextByLot.get(key);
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
): GateSaveEntry[] => {
  const order = serializeBoardCardOrder(boardLots, effectiveOrder, today);
  return gates.map((gate) => {
    const gateSaveMode = mode(gate);
    const chosenSyncLots = gateSaveMode === "sync" ? syncLots?.(gate) : undefined;
    return {
      gate,
      baseRevision: baseRevision(gate),
      mode: gateSaveMode,
      ...(chosenSyncLots && chosenSyncLots.length > 0 ? { syncLots: [...chosenSyncLots] } : {}),
      moves: lots.flatMap((lot) => lot.gate === gate && lot.plannedDate !== lot.baseDate && lot.plannedDate >= today
        ? [{ workKey: lot.workKey, gate: lot.gate, plannedDate: lot.plannedDate }] : []),
      boardCardOrder: order.filter((group) => group.gate === gate),
    };
  });
};
