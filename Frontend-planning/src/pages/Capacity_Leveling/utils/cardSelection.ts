export interface CardSelectionInput {
  /** Cards selected now. */
  current: ReadonlySet<string>;
  clickedId: string;
  /** The highlighted card: a Ctrl or Shift click starts from it, because it already looks picked. */
  focusedId?: string | null;
  /** The card picked last; a Shift click selects from it to the clicked card. */
  anchorId?: string | null;
  /** Selectable cards in the order the board shows them. */
  visibleIds: readonly string[];
  mode: "toggle" | "range";
}

/** The selection after a Ctrl click (toggle one card) or a Shift click (add every card in between). */
export const nextCardSelection = ({
  current, clickedId, focusedId = null, anchorId = null, visibleIds, mode,
}: CardSelectionInput): { ids: string[]; anchorId: string } => {
  const start = focusedId && focusedId !== clickedId && visibleIds.includes(focusedId) ? focusedId : null;
  const next = new Set(current.size > 0 ? current : start ? [start] : []);
  if (mode === "range") {
    const from = visibleIds.indexOf((current.size > 0 ? anchorId : start) ?? "");
    const to = visibleIds.indexOf(clickedId);
    if (from >= 0 && to >= 0) {
      for (const id of visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
    } else next.add(clickedId);
  } else if (next.has(clickedId)) next.delete(clickedId);
  else next.add(clickedId);
  return { ids: [...next], anchorId: clickedId };
};
