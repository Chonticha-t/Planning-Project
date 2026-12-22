export interface RemovedNeedMoveInput {
  soNo: string;
  poNo?: string;
  dueDate: string;
  poBal?: number;
}

export interface GroupedDueMoveTarget {
  dueDate: string;
  poBal?: number;
}

export interface GroupedDueMoveRow {
  soNo: string;
  poNo: string;
  targets: GroupedDueMoveTarget[];
}

/**
 * Group due-moved rows into one row per (SO, PO) with its destination due dates
 * (and optional pcs qty) sorted earliest first. Groups are ordered by earliest
 * destination due date, then SO, then PO.
 */
export function groupRemovedNeedMoves(
  moves: readonly RemovedNeedMoveInput[] | undefined,
  movedToDates: readonly string[]
): GroupedDueMoveRow[] {
  if (!moves || moves.length === 0) {
    const uniqueDates = [...new Set(movedToDates.filter(Boolean))].sort();
    return uniqueDates.length > 0
      ? [{ soNo: "", poNo: "", targets: uniqueDates.map((dueDate) => ({ dueDate })) }]
      : [];
  }

  const bySoPo = new Map<string, { soNo: string; poNo: string; targetsByDate: Map<string, number | undefined> }>();
  for (const row of moves) {
    const dueDate = row.dueDate?.trim();
    if (!dueDate) continue;
    const soNo = row.soNo?.trim() ?? "";
    const poNo = row.poNo?.trim() ?? "";
    const key = `${soNo}\u0000${poNo}`;
    let entry = bySoPo.get(key);
    if (!entry) {
      entry = { soNo, poNo, targetsByDate: new Map() };
      bySoPo.set(key, entry);
    }
    const qty = row.poBal !== undefined && Number.isFinite(Number(row.poBal)) ? Number(row.poBal) : undefined;
    const prev = entry.targetsByDate.get(dueDate);
    if (qty !== undefined) {
      entry.targetsByDate.set(dueDate, (prev ?? 0) + qty);
    } else if (!entry.targetsByDate.has(dueDate)) {
      entry.targetsByDate.set(dueDate, undefined);
    }
  }

  return [...bySoPo.values()]
    .map((entry) => ({
      soNo: entry.soNo,
      poNo: entry.poNo,
      targets: [...entry.targetsByDate.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([dueDate, poBal]) => (poBal !== undefined ? { dueDate, poBal } : { dueDate })),
    }))
    .sort((a, b) => {
      const aDate = a.targets[0]?.dueDate ?? "";
      const bDate = b.targets[0]?.dueDate ?? "";
      if (aDate !== bDate) return aDate < bDate ? -1 : 1;
      if (a.soNo !== b.soNo) return a.soNo < b.soNo ? -1 : 1;
      if (a.poNo !== b.poNo) return a.poNo < b.poNo ? -1 : 1;
      return 0;
    });
}
