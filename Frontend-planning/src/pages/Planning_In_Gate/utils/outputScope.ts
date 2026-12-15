/**
 * Why a product shows on the monthly table, compared with the gate's newest revision.
 * gate_output_log logs lots of the last 20 revisions, so output can come from lots the newest
 * revision no longer holds (for example lots a reset dropped before the keep-passed fix of 2026-12-14).
 */
export type OutputProductScope =
  | { status: "in_plan" }
  | { status: "other_month"; month: string }
  | { status: "not_in_plan" };

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** "2027-01" → "Jan 2027". */
export const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/**
 * Classify each product: planned this month in the newest revision, planned only in another month
 * (the closest one is named), or not in the newest revision at all.
 */
export function classifyOutputProducts(
  planRows: readonly { product: string; plannedDate: string }[],
  month: string,
  products: Iterable<string>,
): Map<string, OutputProductScope> {
  const monthsByProduct = new Map<string, Set<string>>();
  for (const row of planRows) {
    const months = monthsByProduct.get(row.product) ?? new Set<string>();
    months.add(row.plannedDate.slice(0, 7));
    monthsByProduct.set(row.product, months);
  }
  const target = monthIndex(month);
  const result = new Map<string, OutputProductScope>();
  for (const product of products) {
    const months = monthsByProduct.get(product);
    if (!months?.size) {
      result.set(product, { status: "not_in_plan" });
    } else if (months.has(month)) {
      result.set(product, { status: "in_plan" });
    } else {
      // Closest month; on a tie the later one, since early output is the common case.
      const closest = [...months].sort((a, b) =>
        Math.abs(monthIndex(a) - target) - Math.abs(monthIndex(b) - target) || b.localeCompare(a))[0];
      result.set(product, { status: "other_month", month: closest });
    }
  }
  return result;
}
