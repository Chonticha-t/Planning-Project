import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { FPC_AUTO_GATES } from "../../Planning_Summary_Gate/utils/gateUnits.ts";

/** FPC-AUTO gates keep lots of the same product on the same line in Planning In Gate. */
export const shouldGroupLinesByProduct = (gate: string): boolean => FPC_AUTO_GATES.has(gate);

export interface PlaceLotsOptions {
  /** Keep lots of the same product on the same line while shift capacity allows (FPC-AUTO). */
  groupByProduct?: boolean;
}

/** Normalized product identity for line grouping; blank or mixed-product cards do not group. */
export const lineProductKey = (lot: Pick<LotItem, "product">): string => {
  const name = lot.product?.trim() ?? "";
  if (!name || name === "Multiple products") return "";
  return name.toUpperCase();
};

/** Per-line product state passed into `pickLine` when grouping same-product lots on the same line. */
export interface ProductLineContext {
  /** Products already placed on each line in the target shift. */
  products: readonly ReadonlySet<string>[];
  /** Most recent product placed on each line in the target shift. */
  lastProduct: readonly (string | null)[];
  /** Whether each line already has at least one lot in the target shift. */
  hasLots: readonly boolean[];
  /** Most recent product placed on each line at the end of D/S (for D/S -> N/S continuity). */
  dayLastProduct?: readonly (string | null)[];
  /** Products that still have at least one more lot later in the target shift. */
  upcomingProducts?: ReadonlySet<string>;
  /** Products already placed on each line across any shift (for over / other alignment). */
  anyShiftProducts?: readonly ReadonlySet<string>[];
}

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

/** The priorities the line board tags and counts, most pressing first. They never change the order. */
export const LEADING_PRIORITIES: readonly SoPriority[] = ["Urgent", "High", "Top"];
const PRIORITIES: readonly string[] = ["Urgent", "High", "Top", "Next Week", "Next Plan"];

export const isSoPriority = (value: unknown): value is SoPriority => typeof value === "string" && PRIORITIES.includes(value);

export const soPairKey = (product: string, dueDate: string, lotNo?: string | null) =>
  JSON.stringify([product.trim(), dueDate.slice(0, 10), lotNo?.trim() || null]);

export interface SoPriorityTarget {
  product: string;
  dueDate: string;
  lotNo: string | null;
}

/** The Planning Summary rows a card represents: one (product, due date, lotNo) per allocation, else the card's own. */
export function soPairs(lot: Pick<LotItem, "product" | "dueDate" | "allocations" | "kind" | "label">): SoPriorityTarget[] {
  const lotNo = lot.kind === "lot" ? lot.label?.trim() || null : null;
  const pairs = (lot.allocations ?? [])
    .filter((row) => row.prd_name && row.due_date)
    .map((row) => ({ product: row.prd_name.trim(), dueDate: row.due_date.slice(0, 10), lotNo }));
  if (!pairs.length && lot.product && lot.dueDate) pairs.push({ product: lot.product.trim(), dueDate: lot.dueDate.slice(0, 10), lotNo });
  const seen = new Map(pairs.map((pair) => [soPairKey(pair.product, pair.dueDate, pair.lotNo), pair]));
  return [...seen.values()];
}

/** A card's priority: the most pressing of its Planning Summary rows. Null when Normal or unknown. */
export function lotPriority(
  lot: Pick<LotItem, "product" | "dueDate" | "allocations" | "kind" | "label">,
  priorities: ReadonlyMap<string, SoPriority | null>,
): SoPriority | null {
  let best: SoPriority | null = null;
  for (const pair of soPairs(lot)) {
    const priority = priorities.get(soPairKey(pair.product, pair.dueDate, pair.lotNo)) ?? null;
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
  /** Fixed machines exist for this product but none of them is open today (known only when every line has a name). */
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

export const lotLoad = (lot: LotItem): number | null => {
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
  /** Lots over capacity. */
  over: ShiftSlice[];
  /** Lots in no shift: no load, or shift capacity unknown. */
  other: ShiftSlice[];
}

/** Which part of the day a lot is in, as `allocateBoardShifts` decides it. */
export type BoardShift = "day" | "night" | "over" | "other";
const SHIFT_ORDER: Record<BoardShift, number> = { day: 0, night: 1, over: 2, other: 3 };

/** The shift of a lot: its allocation status, with no-load and pending folded into "other". */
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

/** Where one lot runs: its line (index in the board's lines) and shift. `order` is its place in the queue. */
export interface LotPlacement {
  lot: LotItem;
  order: number;
  shift: BoardShift;
  line: number;
  fixedNotOpen: boolean;
}

const leastLoaded = (candidates: readonly number[], used: (line: number) => number): number =>
  candidates.reduce((best, index) => (used(index) < used(best) ? index : best));

/**
 * The line a lot goes to: of the lines running that shift, the one with the least work in it. A product
 * with fixed machines goes only to those machines when one of them runs the shift; a product with a
 * machine type (Q, P on AT-FVAC) only to lines of that type.
 * When `productContext` is supplied (FPC-AUTO), prefers a line already running the same product that still
 * has shift room, continues D/S -> N/S on the same machine, claims an empty line before mixing products,
 * and avoids interrupting another product that still has lots queued in the same shift.
 */
export function pickLine(
  lot: LotItem,
  shift: BoardShift,
  lines: readonly LineOption[],
  used: (line: number) => number,
  productContext?: ProductLineContext,
): { line: number; fixedNotOpen: boolean } {
  const all = lines.map((_, index) => index);
  const running = shift === "day" || shift === "night" ? all.filter((index) => lines[index].shifts[shift]) : [];
  const pool = running.length ? running : all;
  const fixed = (lot.fixedMcNos ?? []).filter(Boolean);
  const allowed = fixed.length ? pool.filter((index) => fixed.includes(lines[index].mcNo ?? "")) : [];
  const type = lot.mcType?.trim().toUpperCase();
  const typed = !allowed.length && type ? pool.filter((index) => lines[index].mcType?.trim().toUpperCase().startsWith(type)) : [];
  const candidates = allowed.length ? allowed : typed.length ? typed : pool;
  // A line without a machine name may be the fixed machine, so only named lines can rule it out.
  const fixedNotOpen = fixed.length > 0 && !allowed.length && pool.every((index) => lines[index].mcNo);

  const prod = productContext ? lineProductKey(lot) : "";
  if (!productContext || !prod) {
    return { line: leastLoaded(candidates, used), fixedNotOpen };
  }

  if (shift === "day" || shift === "night") {
    const load = lotLoad(lot) ?? 0;
    const fits = (line: number): boolean => {
      const cap = lines[line].shiftMin[shift];
      return typeof cap === "number" && cap > 0 && used(line) + load <= cap + 0.01;
    };

    // 1. Continue on a line whose latest lot in this shift is the same product and still has room.
    const sameTail = candidates.filter((line) => productContext.lastProduct[line] === prod && fits(line));
    if (sameTail.length) return { line: leastLoaded(sameTail, used), fixedNotOpen };

    // 2. Otherwise reuse a line that already ran this product earlier in this shift and still has room.
    const sameShift = candidates.filter((line) => productContext.products[line].has(prod) && fits(line));
    if (sameShift.length) return { line: leastLoaded(sameShift, used), fixedNotOpen };

    // 3. In N/S, continue on an empty line that finished D/S with this same product.
    if (shift === "night" && productContext.dayLastProduct) {
      const carried = candidates.filter(
        (line) => !productContext.hasLots[line] && productContext.dayLastProduct![line] === prod && fits(line),
      );
      if (carried.length) return { line: leastLoaded(carried, used), fixedNotOpen };
    }

    // 4. Claim an empty line before mixing onto a line running another product; in N/S avoid
    //    overwriting a line whose D/S product still has lots queued in N/S.
    const empty = candidates.filter((line) => !productContext.hasLots[line]);
    if (empty.length) {
      if (shift === "night" && productContext.dayLastProduct && productContext.upcomingProducts) {
        const unreserved = empty.filter((line) => {
          const prev = productContext.dayLastProduct![line];
          return !prev || prev === prod || !productContext.upcomingProducts!.has(prev);
        });
        if (unreserved.length) return { line: leastLoaded(unreserved, used), fixedNotOpen };
      }
      return { line: leastLoaded(empty, used), fixedNotOpen };
    }

    // 5. All lines busy and no same-product line has room: prefer lines that still fit, and among
    //    them avoid interrupting a product that still has more lots coming in this shift.
    const fitting = candidates.filter(fits);
    const available = fitting.length ? fitting : candidates;
    if (productContext.upcomingProducts?.size) {
      const finished = available.filter((line) => {
        const tail = productContext.lastProduct[line];
        return !tail || !productContext.upcomingProducts!.has(tail);
      });
      if (finished.length) return { line: leastLoaded(finished, used), fixedNotOpen };
    }
    return { line: leastLoaded(available, used), fixedNotOpen };
  }

  // Over-capacity / No-load lots line up under a machine already running the same product when one exists.
  const sameInSection = candidates.filter((line) => productContext.products[line].has(prod));
  if (sameInSection.length) return { line: leastLoaded(sameInSection, used), fixedNotOpen };
  if (productContext.anyShiftProducts) {
    const sameEarlier = candidates.filter((line) => productContext.anyShiftProducts![line].has(prod));
    if (sameEarlier.length) return { line: leastLoaded(sameEarlier, used), fixedNotOpen };
  }
  return { line: leastLoaded(candidates, used), fixedNotOpen };
}

/** Each lot placed on a line, in the shift `shiftOf` gives it (D/S, N/S, over capacity). */
export function placeLots(
  lots: readonly LotItem[],
  lines: readonly LineOption[],
  shiftOf: (lot: LotItem) => BoardShift,
  options?: PlaceLotsOptions,
): LotPlacement[] {
  if (!lines.length) return [];
  const inShift = { day: lines.map(() => 0), night: lines.map(() => 0) };
  const total = lines.map(() => 0);
  const sorted = lots
    .map((lot, order) => ({ lot, order, shift: shiftOf(lot) }))
    .sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || a.order - b.order);

  const groupByProduct = Boolean(options?.groupByProduct);
  const products: Record<BoardShift, Set<string>[]> = {
    day: lines.map(() => new Set<string>()),
    night: lines.map(() => new Set<string>()),
    over: lines.map(() => new Set<string>()),
    other: lines.map(() => new Set<string>()),
  };
  const anyShiftProducts = lines.map(() => new Set<string>());
  const lastProduct: Record<BoardShift, (string | null)[]> = {
    day: lines.map(() => null),
    night: lines.map(() => null),
    over: lines.map(() => null),
    other: lines.map(() => null),
  };
  const hasLots: Record<BoardShift, boolean[]> = {
    day: lines.map(() => false),
    night: lines.map(() => false),
    over: lines.map(() => false),
    other: lines.map(() => false),
  };
  const remainingCount: Record<BoardShift, Map<string, number>> = {
    day: new Map(),
    night: new Map(),
    over: new Map(),
    other: new Map(),
  };
  const upcomingSets: Record<BoardShift, Set<string>> = {
    day: new Set(),
    night: new Set(),
    over: new Set(),
    other: new Set(),
  };
  if (groupByProduct) {
    for (const { lot, shift } of sorted) {
      const prod = lineProductKey(lot);
      if (!prod) continue;
      remainingCount[shift].set(prod, (remainingCount[shift].get(prod) ?? 0) + 1);
      upcomingSets[shift].add(prod);
    }
  }

  return sorted.map(({ lot, order, shift }) => {
    const prod = groupByProduct ? lineProductKey(lot) : "";
    if (groupByProduct && prod) {
      const left = (remainingCount[shift].get(prod) ?? 0) - 1;
      if (left > 0) remainingCount[shift].set(prod, left);
      else {
        remainingCount[shift].delete(prod);
        upcomingSets[shift].delete(prod);
      }
    }
    const timed = shift === "day" || shift === "night" ? inShift[shift] : null;
    const context: ProductLineContext | undefined = groupByProduct
      ? {
          products: products[shift],
          lastProduct: lastProduct[shift],
          hasLots: hasLots[shift],
          dayLastProduct: shift === "night" ? lastProduct.day : undefined,
          upcomingProducts: upcomingSets[shift],
          anyShiftProducts,
        }
      : undefined;
    const target = pickLine(lot, shift, lines, (index) => (timed ?? total)[index], context);
    const load = lotLoad(lot) ?? 0;
    total[target.line] += load;
    if (timed) timed[target.line] += load;
    if (groupByProduct) {
      hasLots[shift][target.line] = true;
      if (prod) {
        products[shift][target.line].add(prod);
        anyShiftProducts[target.line].add(prod);
        lastProduct[shift][target.line] = prod;
      }
    }
    return { lot, order, shift, ...target };
  });
}

/** The columns of the placed lots, each shift in queue order. */
export function boardColumns<L extends LineOption>(
  lines: readonly L[], placements: readonly LotPlacement[], priorityOf: (lot: LotItem) => SoPriority | null = () => null,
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
  const ranked = [...placements].sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || a.order - b.order);
  for (const { lot, shift, line, fixedNotOpen } of ranked) {
    const target = columns[line];
    const loadMin = lotLoad(lot);
    const placed: PlacedLot = {
      lot,
      priority: priorityOf(lot),
      loadMin,
      startMin: target.loadMin,
      endMin: target.loadMin + (loadMin ?? 0),
      fixedNotOpen,
    };
    target.loadMin += loadMin ?? 0;
    target.lots.push(placed);
    if (shift === "day" || shift === "night") {
      target.plan[shift].slices.push(slice(placed));
      target.plan[shift].usedMin += loadMin ?? 0;
    } else {
      target.plan[shift].push(slice(placed));
    }
  }
  return columns;
}

/**
 * The queue spread over the lines. Each lot stays in the shift `shiftOf` gives it (D/S, N/S, over
 * capacity) and keeps the queue order; SO priority only tags the lot.
 */
export function buildLineBoard<L extends LineOption>(
  lots: readonly LotItem[],
  lines: readonly L[],
  shiftOf: (lot: LotItem) => BoardShift,
  priorityOf: (lot: LotItem) => SoPriority | null = () => null,
  options?: PlaceLotsOptions,
): Array<BoardColumn<L>> {
  return boardColumns(lines, placeLots(lots, lines, shiftOf, options), priorityOf);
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
