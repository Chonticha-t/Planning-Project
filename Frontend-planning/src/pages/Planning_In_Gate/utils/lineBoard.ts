import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";
export interface PlaceLotsOptions {
  /** Minutes one line works after the board's date, up to the end of a Must out date; null when not known. */
  minutesAfter?: (mustOut: string) => number | null;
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

/** A shift's % MC run (null when its minutes are unknown or 0) and the minutes planned past what it works. */
export const shiftLoad = ({ usedMin, capacityMin }: Pick<ShiftPlan, "usedMin" | "capacityMin">) => ({
  pct: capacityMin ? Math.round((usedMin / capacityMin) * 100) : null,
  overMin: capacityMin === null ? 0 : Math.max(0, Math.round(usedMin - capacityMin)),
});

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
type Timed = "day" | "night";
const isTimed = (shift: BoardShift): shift is Timed => shift === "day" || shift === "night";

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
 * The lines a lot may use: those running its shift. A product with fixed machines may use only those
 * machines when one of them runs; a product with a machine type (Q, P on AT-FVAC) only lines of that type.
 * A lot in no shift is only listed: under such a line, one that still runs when there is any.
 */
function lineChoice(lot: LotItem, shift: BoardShift, lines: readonly LineOption[]): { candidates: number[]; fixedNotOpen: boolean } {
  const all = lines.map((_, index) => index);
  const running = isTimed(shift) ? all.filter((index) => lines[index].shifts[shift]) : [];
  const pool = running.length ? running : all;
  const fixed = (lot.fixedMcNos ?? []).filter(Boolean);
  const allowed = fixed.length ? pool.filter((index) => fixed.includes(lines[index].mcNo ?? "")) : [];
  const type = lot.mcType?.trim().toUpperCase();
  const typed = !allowed.length && type ? pool.filter((index) => lines[index].mcType?.trim().toUpperCase().startsWith(type)) : [];
  const own = allowed.length ? allowed : typed.length ? typed : pool;
  const open = isTimed(shift) ? own : own.filter((index) => lines[index].shifts.day || lines[index].shifts.night);
  return {
    candidates: open.length ? open : own,
    // A line without a machine name may be the fixed machine, so only named lines can rule it out.
    fixedNotOpen: fixed.length > 0 && !allowed.length && pool.every((index) => lines[index].mcNo),
  };
}

/**
 * The line for one lot at a time, with the lines before it settled: AT-FIN's MP groups (mpBoard.ts) and
 * the lots an added machine makes room for (openExtraLines). `placeLots` lays the whole queue.
 * When `productContext` is supplied, prefers a line already running the same product that still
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
  const { candidates, fixedNotOpen } = lineChoice(lot, shift, lines);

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

/** A lot to place; one with a `line` already runs there and stays. */
export type LotToPlace = Omit<LotPlacement, "line" | "fixedNotOpen"> & Partial<Pick<LotPlacement, "line" | "fixedNotOpen">>;

/** Each lot placed on a line, in the shift `shiftOf` gives it (D/S, N/S, over capacity). */
export const placeLots = (
  lots: readonly LotItem[],
  lines: readonly LineOption[],
  shiftOf: (lot: LotItem) => BoardShift,
  options?: PlaceLotsOptions,
): LotPlacement[] => settleLots(lots.map((lot, order) => ({ lot, order, shift: shiftOf(lot) })), lines, options);

/**
 * The lines of the whole queue, so that a machine is set up as few times as possible:
 * 1. each product gets a line of its own, in queue order; with more products than lines, the next
 *    product shares the line with the least work;
 * 2. a line still free goes to the product with the most work per line, among those whose lots run past
 *    the shift on the lines they have; when every product fits, the line stays free;
 * 3. a product's lots run on its own lines, shared evenly, even past the end of the shift;
 * 4. only when a lot would then miss its Must out does a lot go to another line (`spreadLateLots`).
 * Fixed machines and machine types always bind (`lineChoice`). A card of no single product counts as
 * a product of its own. Lots over capacity or without load are listed under a line of their product.
 */
export function settleLots(items: readonly LotToPlace[], lines: readonly LineOption[], options?: PlaceLotsOptions): LotPlacement[] {
  if (!lines.length) return [];
  const all = lines.map((_, index) => index);
  const queue = items
    .map((item) => {
      const choice = lineChoice(item.lot, item.shift, lines);
      return {
        lot: item.lot, order: item.order, shift: item.shift, stays: item.line !== undefined, line: item.line ?? -1,
        fixedNotOpen: item.fixedNotOpen ?? choice.fixedNotOpen, candidates: choice.candidates,
        product: lineProductKey(item.lot) || `card:${item.lot.id}`, load: lotLoad(item.lot) ?? 0,
      };
    })
    .sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || a.order - b.order);
  type Item = (typeof queue)[number];

  const work = { day: lines.map(() => 0), night: lines.map(() => 0) };
  const taken = new Set<number>();
  const products = new Map<string, { lots: Item[]; first: number; lines: number[] }>();
  for (const item of queue) {
    if (!isTimed(item.shift)) continue;
    const product = products.get(item.product) ?? { lots: [], first: item.order, lines: [] };
    product.lots.push(item);
    product.first = Math.min(product.first, item.order);
    products.set(item.product, product);
    if (!item.stays) continue;
    work[item.shift][item.line] += item.load;
    taken.add(item.line);
  }
  /** How many of the product's lots may use a line. */
  const cover = (product: { lots: Item[] }, line: number) => product.lots.filter((item) => item.candidates.includes(line)).length;
  const bestCover = (product: { lots: Item[] }, among: readonly number[]) => {
    const most = Math.max(0, ...among.map((line) => cover(product, line)));
    return most ? among.filter((line) => cover(product, line) === most) : [];
  };
  const placing = [...products.values()].filter((product) => product.lots.some((item) => !item.stays));
  for (const product of placing) {
    const own = new Set(product.lots.filter((item) => item.stays).map((item) => item.line));
    product.lines = [...own].filter((line) => product.lots.some((item) => !item.stays && item.candidates.includes(line)));
  }

  // 1. A line each. The products with the fewest lines to choose from go first, the rest in queue order.
  const homeless = placing.filter((product) => !product.lines.length)
    .map((product) => ({ product, own: bestCover(product, all) }))
    .sort((a, b) => a.own.length - b.own.length || a.product.first - b.product.first);
  for (const { product, own } of homeless) {
    const shifts = [...new Set(product.lots.map((item) => item.shift as Timed))];
    const inShifts = (line: number) => shifts.reduce((sum, shift) => sum + work[shift][line], 0);
    const total = (line: number) => work.day[line] + work.night[line];
    const line = own.reduce((best, index) =>
      ((inShifts(index) - inShifts(best) || total(index) - total(best)) < 0 ? index : best));
    product.lines.push(line);
    taken.add(line);
    for (const item of product.lots) if (!item.stays) work[item.shift as Timed][line] += item.load;
  }

  // 2. The lines still free. A product takes one more only while its lots, shared evenly, run past a shift
  //    (a lot longer than the shift does so on any line, so alone it asks for none).
  const free = new Set(all.filter((line) => !taken.has(line)));
  const overflows = (product: { lots: Item[]; lines: number[] }) => (["day", "night"] as const).some((shift) => {
    const used = new Map(product.lines.map((line) => [line, { minutes: 0, lots: 0 }]));
    for (const item of product.lots) {
      if (item.shift !== shift) continue;
      const usable = product.lines.filter((line) => item.candidates.includes(line));
      if (!item.stays && !usable.length) return true;
      const line = item.stays ? item.line : leastLoaded(usable, (index) => used.get(index)!.minutes);
      const before = used.get(line) ?? { minutes: 0, lots: 0 };
      used.set(line, { minutes: before.minutes + item.load, lots: before.lots + 1 });
    }
    return [...used].some(([line, { minutes, lots }]) => lots > 1 && minutes > (lines[line].shiftMin[shift] ?? Infinity) + 0.01);
  });
  const perLine = (product: { lots: Item[]; lines: number[] }) => product.lots.reduce((sum, item) => sum + item.load, 0) / product.lines.length;
  while (free.size) {
    const next = placing
      .map((product) => ({ product, own: product.lots.length > product.lines.length && overflows(product) ? bestCover(product, [...free]) : [] }))
      .filter(({ own }) => own.length)
      .sort((a, b) => perLine(b.product) - perLine(a.product) || a.product.first - b.product.first)[0];
    if (!next) break;
    next.product.lines.push(next.own[0]);
    free.delete(next.own[0]);
  }

  // Lines any product could swap are handed out from the left in queue order, so a product's lines stand together.
  if (!queue.some((item) => item.stays)) {
    const alike = new Map<string, number[]>();
    for (const line of all) {
      const key = JSON.stringify([lines[line].shiftMin, placing.map((product) => cover(product, line))]);
      alike.set(key, [...(alike.get(key) ?? []), line]);
    }
    const first = (line: number) => Math.min(...placing.filter((product) => product.lines.includes(line)).map((product) => product.first));
    const seat = new Map<number, number>();
    for (const group of alike.values()) {
      const ranked = group.map((line) => ({ line, first: first(line) })).sort((a, b) => (a.first === b.first ? a.line - b.line : a.first - b.first));
      ranked.forEach(({ line }, index) => seat.set(line, group[index]));
    }
    for (const product of placing) product.lines = product.lines.map((line) => seat.get(line)!);
  }

  // 3. The lots on their product's lines.
  const busy = lines.map(() => 0);
  const least = (among: readonly number[]) => leastLoaded([...among].sort((a, b) => a - b), (line) => busy[line]);
  const homes = new Map<string, Set<number>>();
  const settle = (item: Item) => {
    busy[item.line] += item.load;
    homes.set(item.product, (homes.get(item.product) ?? new Set()).add(item.line));
  };
  queue.filter((item) => item.stays).forEach(settle);
  for (const item of queue) {
    if (item.stays) continue;
    const own = isTimed(item.shift) ? products.get(item.product)!.lines : [...(homes.get(item.product) ?? [])];
    const usable = own.filter((line) => item.candidates.includes(line));
    item.line = least(usable.length ? usable : item.candidates);
    settle(item);
  }

  // 4. Must out.
  spreadLateLots(queue.filter((item) => isTimed(item.shift)), lines, options);
  return queue.map(({ lot, order, shift, line, fixedNotOpen }) => ({ lot, order, shift, line, fixedNotOpen }));
}

interface LineLot { lot: LotItem; order: number; shift: BoardShift; line: number; stays: boolean; candidates: number[]; product: string; load: number }

/**
 * For each lot that would finish after its Must out, in running order: moves it, or a lot ahead of it on its
 * line, to another line when that leaves fewer lots late. It takes the move that saves the most lots, then a
 * line already running the product, then the lot furthest back. A lot no move can help stays with its
 * product, since moving it would only add a setup. `queue` is in running order.
 */
function spreadLateLots(queue: LineLot[], lines: readonly LineOption[], options?: PlaceLotsOptions): void {
  /** Minutes from the board's date to the end of the lot's Must out (at least this date); a time not known never makes a lot late. */
  const limit = (lot: LotItem, line: number): number => {
    const { day, night } = lines[line].shiftMin;
    const after = lot.mustOut ? options?.minutesAfter?.(lot.mustOut) : null;
    return day === null || night === null || after === null || after === undefined ? Infinity : day + night + after;
  };
  const lateOn = (line: number, own: readonly LineLot[]): LineLot[] => {
    let clock = 0;
    return own.filter((item) => {
      // An N/S lot waits for N/S to start.
      clock = Math.max(clock, item.shift === "night" ? lines[line].shiftMin.day ?? 0 : 0) + item.load;
      return clock > limit(item.lot, line) + 0.01;
    });
  };
  const on = (line: number) => queue.filter((item) => item.line === line);
  for (const item of queue) {
    for (;;) {
      const own = on(item.line);
      const late = lateOn(item.line, own);
      if (!late.includes(item)) break;
      const others = lines.map((_, line) => {
        const there = on(line);
        return { late: lateOn(line, there).length, work: there.reduce((sum, other) => sum + other.load, 0), products: new Set(there.map((other) => other.product)) };
      });
      const moves = own.slice(0, own.indexOf(item) + 1).flatMap((mover, place) => {
        if (mover.stays || !mover.load) return [];
        const saved = late.length - lateOn(item.line, own.filter((other) => other !== mover)).length;
        return mover.candidates.filter((line) => line !== item.line).map((line) => {
          const joined = queue.filter((other) => other === mover || other.line === line);
          return {
            mover, place, line,
            saved: saved - (lateOn(line, joined).length - others[line].late),
            same: others[line].products.has(mover.product),
            work: others[line].work,
          };
        });
      }).filter((move) => move.saved > 0);
      if (!moves.length) break;
      moves.sort((x, y) => y.saved - x.saved || Number(y.same) - Number(x.same) || y.place - x.place || x.work - y.work || x.line - y.line);
      moves[0].mover.line = moves[0].line;
    }
  }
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
