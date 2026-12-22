import type { PlanningSummaryFilter, PlanningSummaryKPI, PlanningSummaryRow } from "../types.ts";

/**
 * Filters that can hide the "need wip" rows, which carry no lot, process or gate and keep the SO's own
 * priority. With one of them on, the shortage left after WIP cannot be read from the visible rows.
 */
const hidesNeedWip = (rows: PlanningSummaryRow[], filter?: Partial<PlanningSummaryFilter>): boolean => {
  if (!filter) return false;
  if (filter.status && filter.status.toLowerCase() !== "need wip") return true;
  if (filter.priority || filter.proc_disp || filter.gate_name || filter.lot_status || filter.factory_desc) return true;
  // The search box matches a product or a lot: a lot search returns only that lot's rows.
  const term = (filter.prd_name ?? "").trim().toLowerCase();
  return Boolean(term) && !rows.some((r) => (r.prd_name ?? "").toLowerCase().includes(term));
};

/**
 * Card totals from the rows on screen. The table has one row per lot per due date, so:
 * - net_required_pcs repeats on every row of a due date and is counted once per product + due date;
 * - a lot that covers several due dates repeats its quantity and status and is counted once per lot.
 */
export const computeKPIFromRows = (
  rows: PlanningSummaryRow[],
  filter?: Partial<PlanningSummaryFilter>,
): PlanningSummaryKPI => {
  const products = new Set<string>();
  const dueDates = new Set<string>();
  const lots = new Set<string>();
  let total_net_required = 0;
  let total_net_wip = 0;
  let still_short = 0;
  let top_count = 0;
  let urgent_count = 0;
  let high_count = 0;
  let wip_count = 0;
  let pending_count = 0;

  for (const r of rows) {
    if (r.prd_name) products.add(r.prd_name);

    const dueKey = JSON.stringify([r.prd_name, r.due_date]);
    if (!dueDates.has(dueKey)) {
      dueDates.add(dueKey);
      total_net_required += Number(r.net_required_pcs) || 0;
    }

    // The "need wip" row of a due date holds what is left after every allocated lot.
    if ((r.status || "").toLowerCase().trim() === "need wip") {
      still_short += Number(r.cal_net_required) || 0;
    }

    const lotNo = (r.lot_no || "").trim();
    if (lotNo && !lots.has(lotNo)) {
      lots.add(lotNo);
      total_net_wip += Number(r.net_wip_qty) || 0;
      const lStatus = (r.lot_status || "").toUpperCase().trim();
      if (lStatus === "WIP") wip_count += 1;
      else if (lStatus === "PENDING") pending_count += 1;
    }

    const prio = (r.priority || "").toUpperCase().trim();
    if (prio.includes("TOP")) top_count += 1;
    else if (prio === "URGENT" || prio === "P1") urgent_count += 1;
    else if (prio === "HIGH" || prio === "P2") high_count += 1;
  }

  return {
    total_rows: rows.length,
    total_products: products.size,
    total_lots: lots.size,
    total_net_required,
    total_net_wip,
    still_short: hidesNeedWip(rows, filter) ? null : still_short,
    top_count,
    urgent_count,
    high_count,
    wip_count,
    pending_count,
  };
};
