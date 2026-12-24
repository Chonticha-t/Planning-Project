import type { LotItem, MoveHistoryEntry } from "../types";

export type MoveHistoryFilter = "all" | "date" | "reorder";

const DEFAULT_HISTORY_NOTES = new Set([
  "Reordered within the same day",
  "Arrival date changed",
]);
const AUTO_SHIFT_NOTE_PATTERN = /^(Pulled \d+d earlier|Pushed \+\d+d later)$/;
const DRAFT_SUFFIX_PATTERN = /\s*[·-]\s*Draft$/i;

export const isReorderHistoryEntry = (entry: Pick<MoveHistoryEntry, "kind">): boolean =>
  entry.kind === "reorder";

export const filterMoveHistory = (
  entries: readonly MoveHistoryEntry[],
  filter: MoveHistoryFilter,
): MoveHistoryEntry[] => {
  if (filter === "date") return entries.filter((entry) => !isReorderHistoryEntry(entry));
  if (filter === "reorder") return entries.filter((entry) => isReorderHistoryEntry(entry));
  return [...entries];
};

export const RECENT_REVISION_PREVIOUS_COUNT = 2;

/** Keep saved entries from the gate's current revision and up to `previousCount` earlier revisions, plus active drafts. */
export const keepRecentRevisionsHistory = (
  entries: readonly MoveHistoryEntry[],
  currentRevision: number | null | undefined,
  previousCount = RECENT_REVISION_PREVIOUS_COUNT,
): MoveHistoryEntry[] => {
  const targetRevision = typeof currentRevision === "number" && currentRevision > 0 ? currentRevision : null;
  const minRevision = targetRevision !== null ? Math.max(1, targetRevision - Math.max(0, previousCount)) : null;
  return entries.filter((entry) => {
    if (entry.id === "mh-saved-plan") return targetRevision === null;
    if (typeof entry.revision === "number" && entry.revision > 0) {
      return (
        targetRevision !== null &&
        minRevision !== null &&
        entry.revision >= minRevision &&
        entry.revision <= targetRevision
      );
    }
    return true;
  });
};

export const countMoveHistoryKinds = (
  entries: readonly MoveHistoryEntry[],
): { all: number; date: number; reorder: number } => {
  let reorder = 0;
  for (const entry of entries) {
    if (isReorderHistoryEntry(entry)) reorder += 1;
  }
  return { all: entries.length, date: entries.length - reorder, reorder };
};

export const formatHistoryActor = (
  entry: Pick<MoveHistoryEntry, "id" | "changedBy" | "revision">,
): { name: string; badge: string | null; isDraft: boolean } => {
  const raw = (entry.changedBy ?? "").trim();
  if (typeof entry.revision === "number" && entry.revision > 0) {
    return { name: raw || "Planner", badge: `Version ${entry.revision}`, isDraft: false };
  }
  if (entry.id === "mh-saved-plan") {
    return { name: raw || "Saved plan", badge: null, isDraft: false };
  }
  const cleaned = raw.replace(DRAFT_SUFFIX_PATTERN, "").trim();
  return { name: cleaned || "Planner", badge: "Draft", isDraft: true };
};

export const meaningfulHistoryNote = (note?: string | null): string | null => {
  const trimmed = (note ?? "").trim();
  if (!trimmed || DEFAULT_HISTORY_NOTES.has(trimmed) || AUTO_SHIFT_NOTE_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
};

export const mergeMoveHistory = (...histories: (readonly MoveHistoryEntry[] | undefined)[]): MoveHistoryEntry[] => {
  const entries = new Map<string, MoveHistoryEntry>();
  for (const history of histories) {
    for (const entry of history ?? []) {
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
    }
  }
  return [...entries.values()].sort((a, b) => {
    const first = Date.parse(a.changedAt);
    const second = Date.parse(b.changedAt);
    return Number.isFinite(first) && Number.isFinite(second) ? second - first : 0;
  });
};

/** Attach one visible card's event to every source; merging cards later deduplicates the shared ID. */
export const appendMoveHistory = (lots: LotItem[], events: ReadonlyMap<string, MoveHistoryEntry>): LotItem[] =>
  lots.map((lot) => {
    const event = events.get(lot.id);
    return event ? { ...lot, moveHistory: mergeMoveHistory([event], lot.moveHistory) } : lot;
  });

export const reorderMoveHistory = (
  before: LotItem[],
  after: LotItem[],
  movingIds: readonly string[],
  metadata: Pick<MoveHistoryEntry, "id" | "changedAt" | "changedBy"> & { note?: string },
  changedShiftIds?: ReadonlySet<string>,
): Map<string, MoveHistoryEntry> => {
  const ranks = (board: LotItem[]) => {
    const counts = new Map<string, number>();
    return new Map(board.map((lot) => {
      const group = JSON.stringify([lot.gate, lot.plannedDate]);
      const position = (counts.get(group) ?? 0) + 1;
      counts.set(group, position);
      return [lot.id, position] as const;
    }));
  };
  const from = ranks(before);
  const to = ranks(after);
  const moving = new Set(movingIds);
  const events = new Map<string, MoveHistoryEntry>();
  for (const lot of before) {
    const fromPosition = from.get(lot.id);
    const toPosition = to.get(lot.id);
    const shiftChanged = Boolean(changedShiftIds?.has(lot.id));
    if (!moving.has(lot.id) || !fromPosition || !toPosition || (fromPosition === toPosition && !shiftChanged)) continue;
    const entry: MoveHistoryEntry = { ...metadata, id: `${metadata.id}-${lot.id}`, kind: "reorder",
      fromDate: lot.plannedDate, toDate: lot.plannedDate, fromPosition, toPosition,
      note: metadata.note || "Reordered within the same day" };
    for (const id of lot.sourceIds ?? [lot.id]) events.set(id, entry);
  }
  return events;
};
