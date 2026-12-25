import type { LotItem, LotNoteEntry, MoveHistoryEntry, Shift, ShiftNoteEntry } from "../types";

export type SharedDraftMode = "normal" | "sync" | "reset";

export interface SharedDraftMove {
  plannedDate: string;
  fromDate?: string | null;
  lotLabel?: string | null;
  product?: string | null;
  changedAt: string;
  changedBy: string;
  changedByUsername?: string | null;
  note?: string | null;
  eventId?: string | null;
}

export interface SharedGateDraft {
  gate: string;
  baseRevision: number;
  draftSeq: number;
  draftMode: SharedDraftMode;
  moves: Record<string, SharedDraftMove>;
  boardOrder: Record<string, string[]>;
  nightOrder?: Record<string, string[]>;
  syncLots: string[];
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
}

/** Each gate's draft number, the saved version it belongs to and who changed it last; an emptied draft keeps its number. */
export type DraftVersions = Readonly<Record<string, { draftSeq: number; baseRevision: number; updatedByName?: string }>>;

export interface SharedDraftEvent {
  gate: string;
  draft: SharedGateDraft | null;
  draftSeq: number;
  opType: "move" | "reorder" | "sync" | "reset" | "discard";
  summary?: string | null;
  actor: { username: string; displayName: string };
  tabId?: string | null;
}

export interface PlanSavedEvent {
  saved: Array<{ gate: string; revision: number }>;
  savedBy: string;
  savedByName: string;
  kind: "save" | "restore";
  restoredFrom?: number;
}

export type NoteUpdatedEvent =
  | { kind: "lot"; lotNo: string; entry: LotNoteEntry | null }
  | { kind: "shift"; gate: string; date: string; shift: Shift; entry: ShiftNoteEntry | null };

/** Input WIP (Need WIP) excluded from or restored to a gate board, sent on the presence stream. */
export type NeedWipEvent =
  | { action: "exclude" | "restore"; gate: string; prdName: string; dueDate: string; by: string; byName: string }
  | { action: "restore"; gate: string; restoreAll: true; by: string; byName: string };

export const needWipEventMessage = (event: NeedWipEvent): string => {
  const who = event.byName || event.by;
  if ("restoreAll" in event) return `${who} restored all Input WIP to ${event.gate}`;
  const what = `${event.prdName} (Input WIP, due ${event.dueDate})`;
  return event.action === "exclude" ? `${who} removed ${what} from ${event.gate}` : `${who} restored ${what} to ${event.gate}`;
};

/** Gates whose number on the server is not the one this screen shows; gates with own changes on the way are left out. */
export const gatesBehind = (
  versions: DraftVersions,
  shown: ReadonlyMap<string, number>,
  isBusy: (gate: string) => boolean
): string[] =>
  Object.entries(versions)
    .filter(([gate, version]) => !isBusy(gate) && (shown.get(gate) ?? 0) !== version.draftSeq)
    .map(([gate]) => gate);

/**
 * What colleagues changed on a gate while this screen was not following, as one short line with who moved what.
 * Compares the board before and after, so it says nothing about a change that is already on screen.
 * lastPerson is who changed the gate last: a move that was taken back is not in the draft any more.
 */
export const describeMissedChanges = (
  gate: string,
  before: readonly LotItem[],
  after: readonly LotItem[],
  draft: SharedGateDraft | null,
  lastPerson: string,
  orderChanged = false
): string | null => {
  const shownDates = new Map(before.filter((lot) => lot.gate === gate).map((lot) => [lot.id, lot.plannedDate]));
  const movedBy = new Map<string, string[]>();
  for (const lot of after) {
    const shownDate = shownDates.get(lot.id);
    if (shownDate === undefined || shownDate === lot.plannedDate) continue;
    const who = draft?.moves[lot.id]?.changedBy?.replace(/ · Draft$/, "") || lastPerson;
    const label = lot.label.trim();
    // Input WIP has no lot number of its own: name its product.
    const name = lot.kind === "lot" ? label : [lot.product, label].filter(Boolean).join(" ");
    const to = `${lot.plannedDate.slice(8, 10)}/${lot.plannedDate.slice(5, 7)}`;
    movedBy.set(who, [...(movedBy.get(who) ?? []), `${name} to ${to}`]);
  }
  if (!movedBy.size) return orderChanged ? `${lastPerson} changed the queue order (${gate})` : null;
  return [...movedBy]
    .map(([who, list]) => `${who} moved ${list.slice(0, 3).join(", ")}${list.length > 3 ? ` +${list.length - 3} more` : ""} (${gate})`)
    .join(". ");
};

export interface PassedDraftLotNotice {
  gate: string;
  cardId: string;
  lotLabel: string;
  product: string | null;
  plannedDate: string;
}

const toDraftHistoryEntry = (cardId: string, lot: LotItem, move: SharedDraftMove): MoveHistoryEntry => ({
  id: move.eventId || `shared-${cardId}-${move.changedAt}`,
  kind: "date",
  fromDate: move.fromDate || lot.savedDate,
  toDate: move.plannedDate,
  changedAt: move.changedAt,
  changedBy: move.changedBy,
  note: move.note || undefined,
});

const prependUniqueHistory = (
  entry: MoveHistoryEntry,
  existing: MoveHistoryEntry[] | undefined
): MoveHistoryEntry[] => {
  const list = existing ?? [];
  if (list.some((item) => item.id === entry.id)) return list;
  return [entry, ...list];
};

/**
 * Applies a single gate's shared draft onto that gate's baseline lots and updates that gate's
 * entries in `boardCardOrder`, leaving every other gate untouched.
 * Lots that already passed the gate (`passedGate === true`) or disappeared from source are skipped
 * and returned in `passedDraftLots` so the planner can be notified.
 */
export function applyGateSharedDraft(
  currentLots: readonly LotItem[],
  baselineById: ReadonlyMap<string, LotItem>,
  currentOrder: ReadonlyMap<string, readonly string[]>,
  gate: string,
  draft: SharedGateDraft | null,
  today: string,
  currentNightCards: ReadonlyMap<string, ReadonlySet<string>> = new Map()
): {
  lots: LotItem[];
  boardCardOrder: Map<string, string[]>;
  boardNightCards: Map<string, Set<string>>;
  passedDraftLots: PassedDraftLotNotice[];
} {
  const passedDraftLots: PassedDraftLotNotice[] = [];
  const moves = draft?.moves ?? {};
  const seenCardIds = new Set<string>();
  const isReset = draft?.draftMode === "reset";

  const nextLots = currentLots.map((lot) => {
    if (lot.gate !== gate) return lot;
    seenCardIds.add(lot.id);
    const base = baselineById.get(lot.id) ?? lot;
    const resetBase = isReset && !base.passedGate ? { ...base, plannedDate: base.baseDate } : base;
    const move = moves[lot.id];
    if (!move) return resetBase;

    if (resetBase.passedGate) {
      passedDraftLots.push({
        gate,
        cardId: lot.id,
        lotLabel: (move.lotLabel || resetBase.label || "").trim() || lot.id,
        product: move.product ?? resetBase.product ?? null,
        plannedDate: move.plannedDate,
      });
      return resetBase;
    }

    if (move.plannedDate < today) {
      return resetBase;
    }

    const historyEntry = toDraftHistoryEntry(lot.id, resetBase, move);
    return {
      ...resetBase,
      plannedDate: move.plannedDate,
      moveHistory: prependUniqueHistory(historyEntry, resetBase.moveHistory),
    };
  });

  // Any move in the shared draft whose card is no longer in the gate's active rows likely passed the gate.
  for (const [cardId, move] of Object.entries(moves)) {
    if (seenCardIds.has(cardId)) continue;
    const base = baselineById.get(cardId);
    if (!base || base.passedGate) {
      passedDraftLots.push({
        gate,
        cardId,
        lotLabel: (move.lotLabel || base?.label || "").trim() || cardId,
        product: move.product ?? base?.product ?? null,
        plannedDate: move.plannedDate,
      });
    }
  }

  const nextOrder = new Map<string, string[]>();
  for (const [key, ids] of currentOrder) {
    const [orderGate] = JSON.parse(key) as [string, string];
    if (orderGate !== gate) {
      nextOrder.set(key, [...ids]);
    }
  }
  if (draft?.boardOrder) {
    for (const [date, cardIds] of Object.entries(draft.boardOrder)) {
      if (Array.isArray(cardIds) && cardIds.length > 0) {
        nextOrder.set(JSON.stringify([gate, date]), cardIds);
      }
    }
  }

  const nextNightCards = new Map<string, Set<string>>();
  for (const [key, ids] of currentNightCards) {
    const [orderGate] = JSON.parse(key) as [string, string];
    if (orderGate !== gate) {
      nextNightCards.set(key, new Set(ids));
    }
  }
  const draftOrderDates = new Set<string>([
    ...Object.keys(draft?.boardOrder ?? {}),
    ...Object.keys(draft?.nightOrder ?? {}),
  ]);
  for (const date of draftOrderDates) {
    const nightIds = draft?.nightOrder?.[date];
    const hasBoardOrder = Array.isArray(draft?.boardOrder?.[date]) && draft!.boardOrder[date].length > 0;
    if (Array.isArray(nightIds) && nightIds.length > 0) {
      nextNightCards.set(JSON.stringify([gate, date]), new Set(nightIds));
    } else if (hasBoardOrder) {
      // Explicit empty set so clearing Night Shift in a shared draft overrides any saved nightCardIds.
      nextNightCards.set(JSON.stringify([gate, date]), new Set());
    }
  }

  return { lots: nextLots, boardCardOrder: nextOrder, boardNightCards: nextNightCards, passedDraftLots };
}

/**
 * Applies all valid shared drafts (matching each gate's current revision) onto a freshly loaded
 * baseline board. Returns merged lots, boardCardOrder, live gate sets (reset/sync), and any
 * passed-gate draft notices.
 */
export function applyAllSharedDrafts(
  baselineLots: readonly LotItem[],
  sharedDrafts: Readonly<Record<string, SharedGateDraft>>,
  revisionsByGate: ReadonlyMap<string, number>,
  today: string
): {
  lots: LotItem[];
  boardCardOrder: Map<string, string[]>;
  boardNightCards: Map<string, Set<string>>;
  passedDraftLots: PassedDraftLotNotice[];
  resetGates: Set<string>;
  syncGates: Set<string>;
  syncLotsByGate: Record<string, readonly string[]>;
} {
  const baselineById = new Map(baselineLots.map((lot) => [lot.id, lot]));
  let lots = [...baselineLots];
  let boardCardOrder = new Map<string, string[]>();
  let boardNightCards = new Map<string, Set<string>>();
  const passedDraftLots: PassedDraftLotNotice[] = [];
  const resetGates = new Set<string>();
  const syncGates = new Set<string>();
  const syncLotsByGate: Record<string, readonly string[]> = {};

  for (const draft of Object.values(sharedDrafts)) {
    const currentRev = revisionsByGate.get(draft.gate) ?? 0;
    if (draft.baseRevision !== currentRev) continue;

    if (draft.draftMode === "reset") {
      resetGates.add(draft.gate);
    } else if (draft.draftMode === "sync") {
      syncGates.add(draft.gate);
      if (draft.syncLots.length > 0) {
        syncLotsByGate[draft.gate] = draft.syncLots;
      }
    }

    const applied = applyGateSharedDraft(lots, baselineById, boardCardOrder, draft.gate, draft, today, boardNightCards);
    lots = applied.lots;
    boardCardOrder = applied.boardCardOrder;
    boardNightCards = applied.boardNightCards;
    passedDraftLots.push(...applied.passedDraftLots);
  }

  return { lots, boardCardOrder, boardNightCards, passedDraftLots, resetGates, syncGates, syncLotsByGate };
}

/**
 * Reconstructs `NEW` badge keys (`gate|lotNo|arriveBy`) for lots pulled via Update Lots (`draftMode === "sync"`)
 * so every colleague (and refreshed tabs) see the same NEW badges and "New Only" filter.
 */
export function buildSharedNewLotKeys(
  lots: readonly LotItem[],
  sharedDrafts: Readonly<Record<string, SharedGateDraft>>,
  revisionsByGate: ReadonlyMap<string, number>
): Set<string> {
  const syncLotSets = new Map<string, Set<string>>();
  for (const draft of Object.values(sharedDrafts)) {
    if (draft.draftMode !== "sync" || !draft.syncLots.length) continue;
    const currentRev = revisionsByGate.get(draft.gate) ?? 0;
    if (draft.baseRevision !== currentRev) continue;
    syncLotSets.set(
      draft.gate,
      new Set(draft.syncLots.map((lotNo) => lotNo.trim()).filter(Boolean))
    );
  }
  const keys = new Set<string>();
  if (syncLotSets.size === 0) return keys;

  for (const lot of lots) {
    if (lot.passedGate) continue;
    const synced = syncLotSets.get(lot.gate);
    if (!synced) continue;
    const label = lot.label.trim();
    if (label && synced.has(label)) {
      keys.add(`${lot.gate}|${label}|${lot.baseDate}`);
    }
    if (lot.allocations) {
      for (const row of lot.allocations) {
        const rowLot = row.lot_no?.trim();
        if (rowLot && synced.has(rowLot)) {
          keys.add(`${row.gate_name}|${rowLot}|${row.arrive_by}`);
        }
      }
    }
  }
  return keys;
}
