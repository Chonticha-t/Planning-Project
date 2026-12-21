import type { CountUnit, InGateCategory } from "../types";

export interface OutputGroup {
  gate: string; product: string; date: string; shift: "D/S" | "N/S";
  lots: number; pcs: number | null; sheets: number | null;
}
export interface MonthlyOutput {
  month: string; category: InGateCategory; search: string; checkedAt: string;
  /** "current" or YYYY-MM-DD: output only for lots in that Capacity Leveling plan. */
  plan?: string;
  coverage: "observed_only"; rows: OutputGroup[]; workToday: string | null;
  firstRecordedAt: string | null; lastRecordedAt: string | null;
  shiftRules: { timeZone: string; dayStart: string; nightStart: string }[];
}
export interface OutputLot {
  id: string; gate: string; product: string; lot: string; nextGate: string;
  date: string; shift: "D/S" | "N/S"; outAt: string; timeZone: string;
  pcs: number | null; sheets: number | null;
}
export interface OutputLotPage {
  month: string; category: InGateCategory; search: string; checkedAt: string;
  plan?: string;
  rows: OutputLot[]; nextCursor: string | null;
}
export interface OutputSelection {
  month: string; category: InGateCategory; search: string;
  gate: string; date: string; product?: string; asOf: string; plan?: string;
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const amount = (value: unknown): value is number | null => value === null
  || typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const day = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const zone = (value: unknown): value is string => {
  if (!text(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
};

export function validateMonthlyOutput(
  value: unknown,
  month: string,
  category: InGateCategory,
  search: string,
  plan?: string | null,
): MonthlyOutput {
  const expectedPlan = plan || null;
  if (!object(value) || value.month !== month || value.category !== category || value.search !== search.trim()
    || (expectedPlan ? value.plan !== expectedPlan : value.plan !== undefined && value.plan !== null)
    || value.coverage !== "observed_only" || !timestamp(value.checkedAt)
    || !(value.workToday === null || day(value.workToday))
    || !(value.firstRecordedAt === null || timestamp(value.firstRecordedAt))
    || !(value.lastRecordedAt === null || timestamp(value.lastRecordedAt))
    || !Array.isArray(value.shiftRules) || !value.shiftRules.every(rule => object(rule) && zone(rule.timeZone)
      && typeof rule.dayStart === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(rule.dayStart)
      && typeof rule.nightStart === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(rule.nightStart))
    || !Array.isArray(value.rows) || value.rows.length > 20000) throw new Error("Invalid monthly output response.");
  const keys = new Set<string>();
  if (!value.rows.every(row => {
    if (!object(row)) return false;
    const key = JSON.stringify([row.gate, row.product, row.date, row.shift]);
    if (keys.has(key)) return false;
    keys.add(key);
    return text(row.gate) && text(row.product) && day(row.date) && row.date.startsWith(`${month}-`)
      && ["D/S", "N/S"].includes(String(row.shift)) && Number.isSafeInteger(row.lots) && Number(row.lots) > 0
      && amount(row.pcs) && amount(row.sheets);
  })) throw new Error("Invalid monthly output rows.");
  return value as unknown as MonthlyOutput;
}

export function validateOutputLots(value: unknown, selection: OutputSelection, cursor?: string): OutputLotPage {
  if (!object(value) || value.month !== selection.month || value.category !== selection.category
    || value.search !== selection.search.trim() || value.checkedAt !== selection.asOf
    || (selection.plan ? value.plan !== selection.plan : value.plan !== undefined && value.plan !== null)
    || !Array.isArray(value.rows) || value.rows.length > 100
    || !(value.nextCursor === null || typeof value.nextCursor === "string" && /^[1-9]\d{0,18}$/.test(value.nextCursor))) {
    throw new Error("Invalid output details response.");
  }
  let previous = cursor ? BigInt(cursor) : null;
  if (!value.rows.every(row => {
    if (!object(row) || typeof row.id !== "string" || !/^[1-9]\d{0,18}$/.test(row.id)) return false;
    const id = BigInt(row.id);
    if (previous !== null && id >= previous) return false;
    previous = id;
    return row.gate === selection.gate && row.date === selection.date && text(row.product) && text(row.lot)
      && (selection.product === undefined || row.product === selection.product)
      && text(row.nextGate) && ["D/S", "N/S"].includes(String(row.shift)) && timestamp(row.outAt) && zone(row.timeZone)
      && amount(row.pcs) && amount(row.sheets);
  }) || value.nextCursor !== null && (!value.rows.length || value.nextCursor !== value.rows[value.rows.length - 1]?.id)) {
    throw new Error("Invalid output details rows.");
  }
  return value as unknown as OutputLotPage;
}

/** Absence of evidence stays unknown; a missing quantity never becomes zero. */
export function observedTotals(rows: OutputGroup[], unit: CountUnit) {
  const sum = (items: OutputGroup[]): number | null => {
    if (!items.length) return null;
    return items.reduce<number | null>((total, row) => {
      const value = row[unit];
      if (total === null || value === null) return null;
      const next = total + value;
      return Number.isFinite(next) && next <= Number.MAX_SAFE_INTEGER ? next : null;
    }, 0);
  };
  const ds = rows.filter(row => row.shift === "D/S"), ns = rows.filter(row => row.shift === "N/S");
  return { ds: sum(ds), ns: sum(ns), hasDs: ds.length > 0, hasNs: ns.length > 0, total: sum(rows) };
}

export function observedMonth(rows: OutputGroup[], unit: CountUnit) {
  const dates = new Map<string, OutputGroup[]>();
  const products = new Map<string, OutputGroup[]>();
  const cells = new Map<string, OutputGroup[]>();
  for (const row of rows) {
    for (const [map, key] of [[dates, row.date], [products, row.product], [cells, JSON.stringify([row.product, row.date])]] as const) {
      const group = map.get(key) ?? [];
      group.push(row);
      map.set(key, group);
    }
  }
  const summarize = (map: Map<string, OutputGroup[]>) => new Map([...map].map(([key, group]) => [key, observedTotals(group, unit)]));
  return { dates: summarize(dates), products: summarize(products), cells: summarize(cells), ...observedTotals(rows, unit) };
}

/** Which shift the monthly view compares: the whole day, the day shift or the night shift. */
export type ShiftView = "all" | "ds" | "ns";

export interface PlanDayInput {
  date: string;
  /** All planned lots of the day (includes Over / No load / Unassigned). */
  plan: number | null;
  shifts: { ds: number | null; ns: number | null; hasDs: boolean; hasNs: boolean };
}
type ObservedDay = ReturnType<typeof observedTotals>;

/** The plan of one day for the chosen shift; null = a quantity is unknown. */
export function planForShift(day: PlanDayInput, shift: ShiftView): number | null {
  if (shift === "all") return day.plan;
  const has = shift === "ds" ? day.shifts.hasDs : day.shifts.hasNs;
  return has ? day.shifts[shift] : 0;
}

/** Observed output for the chosen shift: undefined = nothing observed, null = quantity unknown. */
export function actualForShift(cell: ObservedDay | undefined, shift: ShiftView): number | null | undefined {
  if (!cell) return undefined;
  if (shift === "all") return cell.total;
  const has = shift === "ds" ? cell.hasDs : cell.hasNs;
  return has ? cell[shift] : undefined;
}

export interface PlanVsActual {
  /** Plan of the days before today; null = no saved plan or an unknown quantity. */
  plan: number | null;
  /** Observed output of the same days; null = an unknown quantity. */
  actual: number | null;
  /** actual − plan, and that as a share of plan (null when either side is unknown or plan is 0). */
  diff: number | null;
  diffRatio: number | null;
  /** Plan of the whole month for the chosen shift. */
  monthPlan: number | null;
  /** First and last day counted (YYYY-MM-DD); null = no day of this month has passed yet. */
  fromDate: string | null;
  toDate: string | null;
  belowPlanDays: number;
  comparedPlanDays: number;
  /** Past planned days with no observed output: kept apart, as absence of a record is not proof of zero. */
  noOutputPlanDays: number;
  belowPlanDates: string[];
}

/** Plan against observed output for the days of the month before today, for one shift view. */
export function planVsActual(
  days: readonly PlanDayInput[],
  actualDates: ReadonlyMap<string, ObservedDay>,
  workToday: string,
  hasPlan: boolean,
  shift: ShiftView = "all",
): PlanVsActual {
  let plan: number | null = 0;
  let actual: number | null = 0;
  let monthPlan: number | null = 0;
  let fromDate: string | null = null;
  let toDate: string | null = null;
  let belowPlanDays = 0;
  let comparedPlanDays = 0;
  let noOutputPlanDays = 0;
  const belowPlanDates: string[] = [];
  const add = (total: number | null, value: number | null) => total === null || value === null ? null : total + value;

  for (const day of days) {
    const planned = planForShift(day, shift);
    monthPlan = add(monthPlan, planned);
    if (day.date >= workToday) continue;
    fromDate ??= day.date;
    toDate = day.date;
    plan = add(plan, planned);
    const observed = actualForShift(actualDates.get(day.date), shift);
    if (observed !== undefined) actual = add(actual, observed);
    if (!hasPlan || planned === null || planned <= 0) continue;
    if (observed === undefined) {
      noOutputPlanDays += 1;
      continue;
    }
    if (observed === null) continue;
    comparedPlanDays += 1;
    if (observed < planned) {
      belowPlanDays += 1;
      belowPlanDates.push(day.date);
    }
  }

  const knownPlan = hasPlan && fromDate !== null ? plan : null;
  const knownActual = fromDate !== null ? actual : null;
  const diff = knownPlan !== null && knownActual !== null ? knownActual - knownPlan : null;
  return {
    plan: knownPlan,
    actual: knownActual,
    diff,
    diffRatio: diff !== null && knownPlan ? diff / knownPlan : null,
    monthPlan: hasPlan ? monthPlan : null,
    fromDate,
    toDate,
    belowPlanDays,
    comparedPlanDays,
    noOutputPlanDays,
    belowPlanDates,
  };
}
