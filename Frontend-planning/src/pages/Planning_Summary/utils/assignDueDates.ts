import type { PlanningSummaryRow } from "../types.ts";

export interface ProductDueDate {
  due_date: string;
  day_left?: number | null;
  priority?: string | null;
}

/**
 * The due dates a lot of this product can be assigned to, earliest first.
 *
 * The table search also finds longer product names ("ABC-1" finds "ABC-1A") and lot numbers, so
 * only rows of exactly this product count. A Ready due date needs no WIP and the server refuses it.
 */
export const dueDatesOfProduct = (
  rows: readonly PlanningSummaryRow[],
  prdName: string,
): ProductDueDate[] => {
  const byDate = new Map<string, ProductDueDate>();
  for (const row of rows) {
    if (row.prd_name !== prdName || !row.due_date) continue;
    if (row.status?.toLowerCase() === "ready" || byDate.has(row.due_date)) continue;
    byDate.set(row.due_date, {
      due_date: row.due_date,
      day_left: row.day_left,
      priority: row.priority,
    });
  }
  return [...byDate.values()].sort((a, b) => a.due_date.localeCompare(b.due_date));
};
