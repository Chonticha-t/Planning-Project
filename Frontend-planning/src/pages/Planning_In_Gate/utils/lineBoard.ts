import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";

/** One open line (or machine) of the gate on the chosen date. */
export interface BoardLine {
  key: string;
  label: string;
  /** machines_classify.mc_no when the shift chose its machines, else null ("Line 3"). */
  mcNo: string | null;
  /** machines_classify.mc_type of the machine (e.g. Q-CURE, P-TYPE); null when none. */
  mcType?: string | null;
}

export interface LineSetup {
  lines: BoardLine[];
  /** Capacity of one line for the day, in the same minutes as a lot's load. Null when unknown. */
  capacityPerLineMin: number | null;
  /** True when the API gave no line count and one line is assumed. */
  assumed: boolean;
}

/** SO priority as Planning Summary counts it: working days from today to Ship to P1. */
export type SoPriority = "Urgent" | "High" | "Top" | "Next Week" | "Next Plan";

/** The priorities that move a lot ahead in the line board, most pressing first. */
export const LEADING_PRIORITIES: readonly SoPriority[] = ["Urgent", "High", "Top"];
const PRIORITIES: readonly string[] = ["Urgent", "High", "Top", "Next Week", "Next Plan"];

export const isSoPriority = (value: unknown): value is SoPriority => typeof value === "string" && PRIORITIES.includes(value);

/** Position of a priority in the board order: Urgent 0, High 1, Top 2; every other lot keeps queue order. */
export const priorityRank = (priority: SoPriority | null): number => {
  const index = priority ? LEADING_PRIORITIES.indexOf(priority) : -1;
  return index < 0 ? LEADING_PRIORITIES.length : index;
};

export const soPairKey = (product: string, dueDate: string) => JSON.stringify([product.trim(), dueDate.slice(0, 10)]);

/** The SOs a card is planned for: one (product, due date) pair per allocation, else the card's own. */
export function soPairs(lot: Pick<LotItem, "product" | "dueDate" | "allocations">): { product: string; dueDate: string }[] {
  const pairs = (lot.allocations ?? [])
    .filter((row) => row.prd_name && row.due_date)
    .map((row) => ({ product: row.prd_name.trim(), dueDate: row.due_date.slice(0, 10) }));
  if (!pairs.length && lot.product && lot.dueDate) pairs.push({ product: lot.product.trim(), dueDate: lot.dueDate.slice(0, 10) });
  const seen = new Map(pairs.map((pair) => [soPairKey(pair.product, pair.dueDate), pair]));
  return [...seen.values()];
}

/** A card's priority: the most pressing of its SOs. Null when none is known. */
export function lotPriority(lot: Pick<LotItem, "product" | "dueDate" | "allocations">, priorities: ReadonlyMap<string, SoPriority | null>): SoPriority | null {
  let best: SoPriority | null = null;
  for (const pair of soPairs(lot)) {
    const priority = priorities.get(soPairKey(pair.product, pair.dueDate)) ?? null;
    if (!priority) continue;
    if (!best || PRIORITIES.indexOf(priority) < PRIORITIES.indexOf(best)) best = priority;
  }
  return best;
}

export interface PlacedLot {
  lot: LotItem;
  priority: SoPriority | null;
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

/** A line or machine of the gate, open or not in the capacity setting of the date. */
export interface LineOption extends BoardLine {
  mcType: string | null;
  /** Open in that shift by the capacity setting. */
  shifts: { day: boolean; night: boolean };
  /** Minutes this one line works in each shift (shift capacity / its MC); 0 when not running, null when unknown. */
  shiftMin: { day: number | null; night: number | null };
  open: boolean;
}

export interface LineOptions {
  options: LineOption[];
  capacityPerLineMin: number | null;
  /** True when the API gave no line count and one line is assumed. */
  assumed: boolean;
}

export interface GateMachine {
  mcNo: string;
  mcType: string | null;
}

type ShiftCode = "day" | "night";
const SHIFT_CODES: ShiftCode[] = ["day", "night"];

/**
 * Every line of the gate on the date. The lines open are the most MC of any open shift: first the
 * machines the shifts chose (mc_nos), then "Line n" for MC without a chosen machine. The gate's other
 * machines (machines_classify) follow as closed lines, so the planner sees what is not running.
 */
export function lineOptions(capacity: CapacityDay | undefined, machines: readonly GateMachine[] = []): LineOptions {
  const typeOf = (mcNo: string) => machines.find((machine) => machine.mcNo === mcNo)?.mcType ?? null;
  const closedMachines = (taken: ReadonlySet<string>): LineOption[] => machines
    .filter((machine) => !taken.has(machine.mcNo))
    .map((machine) => ({
      key: `mc:${machine.mcNo}`, label: machine.mcNo, mcNo: machine.mcNo, mcType: machine.mcType,
      shifts: { day: false, night: false }, shiftMin: { day: 0, night: 0 }, open: false,
    }));
  const openShifts = SHIFT_CODES.filter((code) => capacity && !capacity.off && capacity.shifts?.[code]?.open);
  if (!capacity || !openShifts.length) {
    return { options: closedMachines(new Set()), capacityPerLineMin: null, assumed: false };
  }
  const mcOf = (code: ShiftCode) => {
    const mc = capacity.shifts[code]?.mc;
    return typeof mc === "number" && mc > 0 ? Math.round(mc) : 0;
  };
  const counts = openShifts.map(mcOf).filter((mc) => mc > 0);
  const assumed = counts.length === 0;
  const slots = assumed ? 1 : Math.max(...counts);
  const chosen: string[] = [];
  for (const code of openShifts) {
    for (const mcNo of capacity.shifts[code]?.mcNos ?? []) if (!chosen.includes(mcNo)) chosen.push(mcNo);
  }
  const options: LineOption[] = [];
  for (let index = 0; index < slots; index += 1) {
    const mcNo = chosen[index] ?? null;
    const shifts = { day: false, night: false };
    for (const code of openShifts) {
      const list = capacity.shifts[code]?.mcNos ?? [];
      shifts[code] = mcNo && list.length ? list.includes(mcNo) : assumed || mcOf(code) > index;
    }
    options.push({
      key: mcNo ? `mc:${mcNo}` : `line:${index + 1}`,
      label: mcNo ?? `Line ${index + 1}`,
      mcNo,
      mcType: mcNo ? typeOf(mcNo) : null,
      shifts,
      shiftMin: { day: 0, night: 0 },
      open: true,
    });
  }
  // Chosen machines past the MC count (should not happen) still count as open lines.
  for (const mcNo of chosen.slice(slots)) {
    options.push({ key: `mc:${mcNo}`, label: mcNo, mcNo, mcType: typeOf(mcNo), shifts: {
      day: (capacity.shifts.day?.mcNos ?? []).includes(mcNo), night: (capacity.shifts.night?.mcNos ?? []).includes(mcNo),
    }, shiftMin: { day: 0, night: 0 }, open: true });
  }
  for (const option of options) {
    for (const code of SHIFT_CODES) {
      if (!option.shifts[code]) continue;
      const shiftCapacity = capacity.shifts[code]?.capacityMin;
      option.shiftMin[code] = typeof shiftCapacity === "number" ? shiftCapacity / (mcOf(code) || 1) : null;
    }
  }
  options.push(...closedMachines(new Set(chosen)));
  const capacityPerLineMin = capacity.capacityMin !== null && capacity.capacityMin > 0
    ? capacity.capacityMin / slots
    : null;
  return { options, capacityPerLineMin, assumed };
}

/** The lines the board runs: the open ones, or the planner's own pick while previewing. */
export function activeLines(options: readonly LineOption[], picked: ReadonlySet<string> | null): LineOption[] {
  return options.filter((option) => (picked ? picked.has(option.key) : option.open));
}

/** The old shape: the open lines only. */
export function lineSetup(capacity: CapacityDay | undefined): LineSetup {
  const { options, capacityPerLineMin, assumed } = lineOptions(capacity);
  return { lines: activeLines(options, null), capacityPerLineMin, assumed };
}

const lotLoad = (lot: LotItem): number | null => {
  const value = lot.loadMin ?? lot.routeRuntimeMin ?? null;
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
};

/** A lot in the shift it runs; a lot is never split across shifts. */
export interface ShiftSlice {
  item: PlacedLot;
  /** The lot's sheets; null when unknown. */
  sheets: number | null;
  /** Working minutes; null when the routing has no UPH. */
  min: number | null;
  /** Seconds per sheet at this gate; null when unknown. */
  secPerSheet: number | null;
}

export interface ShiftPlan {
  slices: ShiftSlice[];
  /** Minutes this line works in the shift; null when unknown, 0 when it does not run. */
  capacityMin: number | null;
  usedMin: number;
}

export interface LineShiftPlan {
  day: ShiftPlan;
  night: ShiftPlan;
  /** Lots the List puts over capacity. */
  over: ShiftSlice[];
  /** Lots the List counts in no shift: no load, or shift capacity unknown. */
  other: ShiftSlice[];
}

/** Which part of the day a lot is in, as the List view decides it (`allocateBoardShifts`). */
export type BoardShift = "day" | "night" | "over" | "other";
const SHIFT_ORDER: Record<BoardShift, number> = { day: 0, night: 1, over: 2, other: 3 };

/** The List view's shift of a lot: its allocation status, with no-load and pending folded into "other". */
export function boardShiftOf(allocation: { status: string } | undefined): BoardShift {
  const status = allocation?.status;
  return status === "day" || status === "night" || status === "over" ? status : "other";
}

export type BoardColumn<L extends LineOption> = L & LineColumn & { plan: LineShiftPlan };

const slice = (item: PlacedLot): ShiftSlice => {
  const sheets = item.lot.sheets !== null && item.lot.sheets > 0 ? item.lot.sheets : null;
  return {
    item,
    sheets,
    min: item.loadMin,
    secPerSheet: sheets !== null && item.loadMin !== null ? (item.loadMin * 60) / sheets : null,
  };
};

/**
 * The List view spread over the lines. Each lot stays in the shift the List gives it (D/S, N/S, over
 * capacity), so both views agree; within a shift, lots whose SO is Urgent, High or Top go first, in
 * that order, and the rest keep the queue order. Each lot then goes to the line running that shift
 * with the least work in it. A product with fixed machines goes only to those machines when one of
 * them runs the shift; a product with a machine type (Q, P on AT-FVAC) only to lines of that type.
 */
export function buildLineBoard<L extends LineOption>(
  lots: readonly LotItem[],
  lines: readonly L[],
  shiftOf: (lot: LotItem) => BoardShift,
  priorityOf: (lot: LotItem) => SoPriority | null = () => null,
): Array<BoardColumn<L>> {
  const columns: Array<BoardColumn<L>> = lines.map((line) => ({
    ...line,
    lots: [],
    loadMin: 0,
    plan: {
      day: { slices: [], capacityMin: line.shiftMin.day, usedMin: 0 },
      night: { slices: [], capacityMin: line.shiftMin.night, usedMin: 0 },
      over: [],
      other: [],
    },
  }));
  if (!columns.length) return columns;
  const ranked = lots
    .map((lot, index) => ({ lot, index, priority: priorityOf(lot), shift: shiftOf(lot) }))
    .sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || priorityRank(a.priority) - priorityRank(b.priority) || a.index - b.index);
  for (const { lot, priority, shift } of ranked) {
    const timed = shift === "day" || shift === "night" ? shift : null;
    const running = timed ? columns.filter((column) => column.shifts[timed]) : [];
    const pool = running.length ? running : columns;
    const fixed = (lot.fixedMcNos ?? []).filter(Boolean);
    const allowed = fixed.length ? pool.filter((column) => column.mcNo && fixed.includes(column.mcNo)) : [];
    const type = lot.mcType?.trim().toUpperCase();
    const typed = !allowed.length && type ? pool.filter((column) => column.mcType?.trim().toUpperCase().startsWith(type)) : [];
    const candidates = allowed.length ? allowed : typed.length ? typed : pool;
    const used = (column: BoardColumn<L>) => (timed ? column.plan[timed].usedMin : column.loadMin);
    const target = candidates.reduce((best, column) => (used(column) < used(best) ? column : best));
    const loadMin = lotLoad(lot);
    const placed: PlacedLot = {
      lot,
      priority,
      loadMin,
      startMin: target.loadMin,
      endMin: target.loadMin + (loadMin ?? 0),
      fixedNotOpen: fixed.length > 0 && allowed.length === 0,
    };
    target.loadMin += loadMin ?? 0;
    target.lots.push(placed);
    if (timed) {
      target.plan[timed].slices.push(slice(placed));
      target.plan[timed].usedMin += loadMin ?? 0;
    } else {
      target.plan[shift as "over" | "other"].push(slice(placed));
    }
  }
  return columns;
}

/**
 * Lines split by machine type (AT-FVAC: Q-CURE, P-TYPE), each with the indexes of its lines, in the
 * order the types first appear. Lines with no type form one group with a null title.
 */
export function lineGroups(lines: readonly Pick<BoardLine, "mcType">[]): { title: string | null; indexes: number[] }[] {
  const groups = new Map<string | null, number[]>();
  lines.forEach((line, index) => {
    const title = line.mcType?.trim() || null;
    groups.set(title, [...(groups.get(title) ?? []), index]);
  });
  return [...groups].map(([title, indexes]) => ({ title, indexes }));
}
