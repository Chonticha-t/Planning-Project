import type { SOBalanceHistoryRow } from "../types";
import { isSoReturn } from "./soBalanceUtils.ts";

export interface SOBalanceHistoryLineEntry extends SOBalanceHistoryRow {
  isInitial: boolean;
  isCurrent: boolean;
  changeFromPrev: number | null;
}

export interface SOBalanceHistoryLineGroup {
  key: string;
  so_no: string;
  po_no: string;
  isActive: boolean;
  /** SO Return line (so_no starts with 2Z): not part of the main table SO Bal */
  isSoReturn: boolean;
  movedToDates: string[];
  movedFromDates: string[];
  highestRev: number;
  latestPoBal: number | null;
  revisions: SOBalanceHistoryLineEntry[];
}

const uniqueSortedDates = (dates: (string[] | undefined)[]): string[] => {
  const set = new Set<string>();
  for (const list of dates) {
    if (!Array.isArray(list)) continue;
    for (const d of list) {
      if (d) set.add(d);
    }
  }
  return Array.from(set).sort();
};

export const groupHistoryByLine = (
  rows: SOBalanceHistoryRow[],
): SOBalanceHistoryLineGroup[] => {
  const grouped = new Map<string, { so_no: string; po_no: string; items: SOBalanceHistoryRow[] }>();

  for (const row of rows) {
    const soNo = row.so_no ?? "";
    const poNo = row.po_no ?? "";
    const key = JSON.stringify([soNo, poNo]);
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.items.push(row);
    } else {
      grouped.set(key, { so_no: soNo, po_no: poNo, items: [row] });
    }
  }

  return Array.from(grouped.entries())
    .map(([key, { so_no, po_no, items }]) => {
      const sorted = [...items].sort((a, b) => (a.source_rev ?? -1) - (b.source_rev ?? -1));
      const highestRev = sorted.reduce(
        (maxRev, item) => Math.max(maxRev, item.source_rev ?? -Infinity),
        -Infinity,
      );
      const isActive = sorted.some((item) => item.is_active !== false);
      const movedToDates = isActive
        ? []
        : uniqueSortedDates(sorted.map((item) => item.moved_to_dates));
      const movedFromDates = isActive
        ? uniqueSortedDates(sorted.map((item) => item.moved_from_dates))
        : [];

      const revisions: SOBalanceHistoryLineEntry[] = sorted.map((item, idx) => {
        const prevItem = idx > 0 ? sorted[idx - 1] : null;
        const changeFromPrev =
          prevItem && item.po_bal != null && prevItem.po_bal != null
            ? item.po_bal - prevItem.po_bal
            : null;
        return {
          ...item,
          isInitial: idx === 0,
          isCurrent: item.source_rev === highestRev,
          changeFromPrev,
        };
      });

      const currentEntry = revisions[revisions.length - 1];
      return {
        key,
        so_no,
        po_no,
        isActive,
        isSoReturn: isSoReturn(so_no),
        movedToDates,
        movedFromDates,
        highestRev,
        latestPoBal: currentEntry ? currentEntry.po_bal : null,
        revisions,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isActive) - Number(a.isActive) ||
        Number(a.isSoReturn) - Number(b.isSoReturn) ||
        a.so_no.localeCompare(b.so_no) ||
        a.po_no.localeCompare(b.po_no),
    );
};

const sumLatest = (groups: SOBalanceHistoryLineGroup[]): number | null => {
  if (groups.length === 0) return null;
  if (groups.every((g) => g.latestPoBal == null)) return null;
  return groups.reduce((sum, g) => sum + (g.latestPoBal ?? 0), 0);
};

/**
 * Sum of the active lines that the main table SO Bal is calculated from.
 * SO Return (2Z) lines are left out, as Django so_balance.py does, so the result matches the main table.
 * A date with only SO Return lines gives 0 (its main table SO Bal is 0).
 */
export const computeLatestLinesTotal = (
  groups: SOBalanceHistoryLineGroup[],
): number | null => {
  const activeGroups = groups.filter((g) => g.isActive);
  if (activeGroups.length === 0) return null;
  const counted = activeGroups.filter((g) => !g.isSoReturn);
  if (counted.length === 0) return 0;
  return sumLatest(counted);
};

/** Sum of the active SO Return (2Z) lines, or null when there are none. */
export const computeSoReturnTotal = (
  groups: SOBalanceHistoryLineGroup[],
): number | null => sumLatest(groups.filter((g) => g.isActive && g.isSoReturn));
