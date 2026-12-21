import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";

/** One open line (or machine) of the gate on the chosen date. */
export interface BoardLine {
  key: string;
  label: string;
  /** machines_classify.mc_no when the shift chose its machines, else null ("Line 3"). */
  mcNo: string | null;
}

export interface LineSetup {
  lines: BoardLine[];
  /** Capacity of one line for the day, in the same minutes as a lot's load. Null when unknown. */
  capacityPerLineMin: number | null;
  /** True when the API gave no line count and one line is assumed. */
  assumed: boolean;
}

export type Urgency = "overdue" | "near" | null;

export interface PlacedLot {
  lot: LotItem;
  urgency: Urgency;
  /** Minutes of work this lot adds to its line; null when the routing has no UPH. */
  loadMin: number | null;
  startMin: number;
  endMin: number;
  /** Fixed machines exist for this product but none of them is open today. */
  fixedNotOpen: boolean;
}

export interface LineColumn extends BoardLine {
  lots: PlacedLot[];
  loadMin: number;
}

const DAY_MS = 86400000;

/** YYYY-MM-DD plus n days (calendar days). */
export function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(time)) return date;
  return new Date(time + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A lot is urgent when its SO due date (must out when the due date is missing) has passed or falls
 * within `withinDays` days of the chosen date.
 */
export function urgencyOf(lot: Pick<LotItem, "dueDate" | "mustOut">, date: string, withinDays: number): Urgency {
  const due = (lot.dueDate || lot.mustOut || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  if (due < date) return "overdue";
  if (due <= addDays(date, Math.max(0, withinDays))) return "near";
  return null;
}

/**
 * The lines open on the date: the most MC of any open shift, named by the machines the shift chose
 * (padded with "Line n" when fewer machines were chosen than MC).
 */
export function lineSetup(capacity: CapacityDay | undefined): LineSetup {
  if (!capacity || capacity.off) return { lines: [], capacityPerLineMin: null, assumed: false };
  const open = Object.values(capacity.shifts ?? {}).filter((shift) => shift?.open);
  if (!open.length) return { lines: [], capacityPerLineMin: null, assumed: false };
  const counts = open.map((shift) => shift.mc).filter((mc): mc is number => typeof mc === "number" && mc > 0);
  const assumed = counts.length === 0;
  const count = assumed ? 1 : Math.max(...counts);
  const names = open
    .map((shift) => shift.mcNos ?? [])
    .reduce<string[]>((best, list) => (list.length > best.length ? list : best), []);
  const lines: BoardLine[] = Array.from({ length: Math.max(1, Math.round(count)) }, (_, index) => {
    const mcNo = names[index] ?? null;
    return { key: mcNo ? `mc:${mcNo}` : `line:${index + 1}`, label: mcNo ?? `Line ${index + 1}`, mcNo };
  });
  const capacityPerLineMin = capacity.capacityMin !== null && capacity.capacityMin > 0
    ? capacity.capacityMin / lines.length
    : null;
  return { lines, capacityPerLineMin, assumed };
}

const lotLoad = (lot: LotItem): number | null => {
  const value = lot.loadMin ?? lot.routeRuntimeMin ?? null;
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
};

/**
 * Urgent lots go first (earliest due date first, then queue order); the rest keep the queue order.
 * Each lot then goes to the line that is free soonest, so urgent lots start as early as possible.
 * A product with fixed machines goes only to those machines when one of them is open.
 */
export function assignLotsToLines(
  lots: readonly LotItem[],
  lines: readonly BoardLine[],
  options: { date: string; urgentWithinDays: number },
): LineColumn[] {
  const columns: LineColumn[] = lines.map((line) => ({ ...line, lots: [], loadMin: 0 }));
  if (!columns.length) return columns;
  const ranked = lots
    .map((lot, index) => ({ lot, index, urgency: urgencyOf(lot, options.date, options.urgentWithinDays) }))
    .sort((a, b) => {
      const au = a.urgency ? 0 : 1;
      const bu = b.urgency ? 0 : 1;
      if (au !== bu) return au - bu;
      if (a.urgency && b.urgency) {
        const ad = a.lot.dueDate || a.lot.mustOut || "";
        const bd = b.lot.dueDate || b.lot.mustOut || "";
        if (ad !== bd) return ad < bd ? -1 : 1;
      }
      return a.index - b.index;
    });
  for (const { lot, urgency } of ranked) {
    const fixed = (lot.fixedMcNos ?? []).filter(Boolean);
    const allowed = fixed.length ? columns.filter((column) => column.mcNo && fixed.includes(column.mcNo)) : [];
    const candidates = allowed.length ? allowed : columns;
    const target = candidates.reduce((best, column) => (column.loadMin < best.loadMin ? column : best));
    const loadMin = lotLoad(lot);
    const startMin = target.loadMin;
    target.loadMin += loadMin ?? 0;
    target.lots.push({
      lot,
      urgency,
      loadMin,
      startMin,
      endMin: target.loadMin,
      fixedNotOpen: fixed.length > 0 && allowed.length === 0,
    });
  }
  return columns;
}
