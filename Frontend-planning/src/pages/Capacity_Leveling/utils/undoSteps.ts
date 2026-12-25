import type { SharedDraftMoveOpItem } from "../hooks/api";
import type { BoardCardOrder, BoardNightCardMap } from "./boardCardOrder.ts";

/** One change on the board that Undo and Redo can apply: cards moved to another day, or a day's new order. */
export type UndoEntry =
  | {
      kind: "move";
      id: string;
      gate: string;
      undoLabel: string;
      redoLabel: string;
      beforeMoves: SharedDraftMoveOpItem[];
      afterMoves: SharedDraftMoveOpItem[];
    }
  | {
      kind: "reorder";
      id: string;
      gate: string;
      date: string;
      undoLabel: string;
      redoLabel: string;
      beforeOrder: string[] | null;
      afterOrder: string[] | null;
      beforeNight: string[] | null;
      afterNight: string[] | null;
    };

export interface StoredUndoSteps {
  user: string;
  /** Revision of each step's gate: a gate saved since then has nothing left to undo. */
  revisions: Record<string, number>;
  undo: UndoEntry[];
  redo: UndoEntry[];
}

export interface UndoBoardState {
  revisions: ReadonlyMap<string, number>;
  /** The planned date of each card on the board now. */
  dates: ReadonlyMap<string, string>;
  /** The date a card has without the draft. */
  dateWithoutDraft: (cardId: string) => string | undefined;
  order: BoardCardOrder;
  nightCards: BoardNightCardMap;
}

const dayValue = (order: readonly string[] | null | undefined, night: Iterable<string> | null | undefined) =>
  JSON.stringify([order ?? [], [...(night ?? [])].sort()]);

/** What a step sets, on one side of it: a date per card, or the order of its day. */
const valuesOf = (step: UndoEntry, side: "before" | "after", board: UndoBoardState): Map<string, string | undefined> =>
  step.kind === "move"
    ? new Map((side === "before" ? step.beforeMoves : step.afterMoves).map((move) =>
        [`card|${move.cardId}`, move.plannedDate ?? board.dateWithoutDraft(move.cardId)]))
    : new Map([[`day|${JSON.stringify([step.gate, step.date])}`, side === "before"
        ? dayValue(step.beforeOrder, step.beforeNight)
        : dayValue(step.afterOrder, step.afterNight)]]);

const boardValue = (key: string, board: UndoBoardState): string | undefined => {
  const name = key.slice(key.indexOf("|") + 1);
  return key.startsWith("card|") ? board.dates.get(name) : dayValue(board.order.get(name), board.nightCards.get(name));
};

/**
 * The stored steps that still fit the board after a refresh. Going back from the newest step, a step stays
 * when its cards (or its day's order) are as it left them. If someone else changed them meanwhile, or the
 * gate was saved, the step is dropped together with the older steps on the same cards, so Undo never
 * overwrites a change it does not know.
 */
export const keepValidUndoSteps = (stored: StoredUndoSteps, board: UndoBoardState): Pick<StoredUndoSteps, "undo" | "redo"> => {
  const keep = (steps: readonly UndoEntry[], side: "before" | "after") => {
    const changed = new Map<string, string | undefined>();
    const unknown = new Set<string>();
    const kept: UndoEntry[] = [];
    for (const step of [...steps].reverse()) {
      const now = valuesOf(step, side, board);
      const next = valuesOf(step, side === "after" ? "before" : "after", board);
      const known = (stored.revisions[step.gate] ?? 0) === (board.revisions.get(step.gate) ?? 0)
        && [...now.keys()].every((key) => !unknown.has(key));
      const fits = (values: ReadonlyMap<string, string | undefined>) => known && [...values].every(([key, value]) =>
        value !== undefined && (changed.has(key) ? changed.get(key) : boardValue(key, board)) === value);
      if (fits(now)) {
        kept.unshift(step);
        for (const [key, value] of next) changed.set(key, value);
      } else if (!fits(next)) {
        for (const key of now.keys()) unknown.add(key);
      }
      // Fits only the other side: the refresh came before the step reached the server, so there is nothing to undo.
    }
    return kept;
  };
  return { undo: keep(stored.undo, "after"), redo: keep(stored.redo, "before") };
};

const STORAGE_KEY = "planning-leveling-undo";

/** Kept per browser tab: the steps end with the tab, the unsaved changes do not. */
export const storeUndoSteps = (steps: StoredUndoSteps | null) => {
  try {
    if (steps?.user && steps.undo.length + steps.redo.length > 0) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(steps));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is full or blocked: Undo then works until the next refresh, as before.
  }
};

/** The tab's steps, only for the planner who made them. */
export const readUndoSteps = (user: string | undefined): StoredUndoSteps | null => {
  try {
    const steps = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null") as StoredUndoSteps | null;
    return user && steps?.user === user && steps.revisions && Array.isArray(steps.undo) && Array.isArray(steps.redo) ? steps : null;
  } catch {
    return null;
  }
};
