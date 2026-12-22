import type { CapacityDay, GateCell, LoadStatus } from "../types";
import type { CellLotLoad } from "./levelingCalculations.ts";

/**
 * The AT-FIN day summary in the right panel: what the day's work needs, what the gate has (lines and people),
 * and what would make it fit. Built from the same grid cell and lots as the Gate Load table, so its numbers
 * always match the cell.
 */

/** Above this % a check is red (loadStatus), so the suggestions aim at or below it. */
export const FIT_PCT = 90;

export interface ProductDayLoad {
  prdName: string;
  lots: number;
  /** Line minutes one lot takes: pcs_lot / (UPH PCAP × MP) × 60. */
  lineMinPerLot: number;
  /** People working one lot at once, or null on a gate without people per product. */
  mp: number | null;
  /** People minutes one lot takes: line minutes × MP. */
  peopleMinPerLot: number | null;
  lineMin: number;
  peopleMin: number | null;
}

export interface DayCheck {
  needMin: number;
  haveMin: number;
  /** null when there is no capacity to compare with. */
  pct: number | null;
  status: LoadStatus;
}

export interface AddSuggestion {
  /** How many more lines (or people) every open shift needs. */
  add: number;
  /** The count per shift now and after, when every open shift has the same count. */
  from: number | null;
  to: number | null;
  pct: number;
}

export interface MoveSuggestion {
  /** Lots to move to another day, grouped by product, most first. */
  products: { prdName: string; lots: number }[];
  lots: number;
  /** The day's % (the higher check) once they are moved. */
  pct: number;
}

export interface GateDaySummary {
  lotCount: number;
  products: ProductDayLoad[];
  line: DayCheck;
  /** null when no manpower is entered: no people check. */
  people: DayCheck | null;
  /** What does not fit (above FIT_PCT): lines, people, both, or nothing. */
  short: "line" | "people" | "both" | null;
  status: LoadStatus;
  addLines: AddSuggestion | null;
  addPeople: AddSuggestion | null;
  move: MoveSuggestion | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const pctOf = (need: number, have: number) => (have > 0 ? Math.round((need / have) * 100) : null);
const statusOf = (need: number, have: number, pct: number | null): LoadStatus =>
  have <= 0 ? (need > 0 ? "red" : "green") : pct! > FIT_PCT ? "red" : pct! > 80 ? "yellow" : "green";
const check = (needMin: number, haveMin: number): DayCheck => {
  const pct = pctOf(needMin, haveMin);
  return { needMin: round2(needMin), haveMin: round2(haveMin), pct, status: statusOf(needMin, haveMin, pct) };
};
const fits = (need: number, have: number) => have > 0 ? need * 100 <= have * FIT_PCT + 1e-9 : need <= 0;

/**
 * The fewest more units (lines or people) on every open shift that bring the check to FIT_PCT or below.
 * perUnitMin is what one more unit on every open shift adds to the day; `counts` are the open shifts' counts.
 */
const addUnits = (need: number, have: number, perUnitMin: number, counts: number[]): AddSuggestion | null => {
  if (fits(need, have) || perUnitMin <= 0) return null;
  const add = Math.max(1, Math.ceil((need * 100 / FIT_PCT - have) / perUnitMin - 1e-9));
  const same = counts.length > 0 && counts.every((count) => count === counts[0]) ? counts[0] : null;
  return { add, from: same, to: same === null ? null : same + add, pct: pctOf(need, have + add * perUnitMin)! };
};

export const buildGateDaySummary = (
  cell: GateCell,
  capacity: CapacityDay | undefined,
  lots: CellLotLoad[]
): GateDaySummary => {
  const byProduct = new Map<string, ProductDayLoad>();
  for (const lot of lots) {
    const peopleMin = lot.mp === null ? null : lot.lineMin * lot.mp;
    const entry = byProduct.get(lot.prdName);
    if (!entry) {
      byProduct.set(lot.prdName, {
        prdName: lot.prdName, lots: 1, lineMinPerLot: lot.lineMin, mp: lot.mp, peopleMinPerLot: peopleMin,
        lineMin: lot.lineMin, peopleMin,
      });
    } else {
      entry.lots += 1;
      entry.lineMin += lot.lineMin;
      if (peopleMin !== null) entry.peopleMin = (entry.peopleMin ?? 0) + peopleMin;
    }
  }
  const hasPeople = Boolean(cell.people);
  const products = [...byProduct.values()]
    .map((product) => ({
      ...product,
      lineMin: round2(product.lineMin),
      peopleMin: product.peopleMin === null ? null : round2(product.peopleMin),
      // A product's per-lot minutes are its total over its lots: lots of one product can differ slightly.
      lineMinPerLot: round2(product.lineMin / product.lots),
      peopleMinPerLot: product.peopleMin === null ? null : round2(product.peopleMin / product.lots),
    }))
    .sort((a, b) => hasPeople
      ? (b.peopleMinPerLot ?? 0) - (a.peopleMinPerLot ?? 0) || b.lots - a.lots
      : b.lineMinPerLot - a.lineMinPerLot || b.lots - a.lots);

  const line = check(cell.loadMin, cell.capacityMin ?? 0);
  const people = cell.people ? check(cell.people.loadMin, cell.people.capacityMin) : null;
  const lineShort = line.status === "red";
  const peopleShort = people?.status === "red";
  const short = lineShort && peopleShort ? "both" : lineShort ? "line" : peopleShort ? "people" : null;
  const status: LoadStatus = short ? "red"
    : line.status === "yellow" || people?.status === "yellow" ? "yellow" : "green";

  const open = capacity ? Object.values(capacity.shifts).filter((shift) => shift.open) : [];
  // One more line on every open shift adds that shift's minutes per line; the same for one more person.
  const perLineMin = open.reduce((sum, shift) => sum + (shift.mc && shift.capacityMin ? shift.capacityMin / shift.mc : 0), 0);
  const perPersonMin = open.reduce((sum, shift) =>
    sum + (shift.manpower && shift.peopleCapacityMin ? shift.peopleCapacityMin / shift.manpower : 0), 0);
  const addLines = lineShort
    ? addUnits(line.needMin, line.haveMin, perLineMin, open.map((shift) => shift.mc ?? 0))
    : null;
  const addPeople = peopleShort && people
    ? addUnits(people.needMin, people.haveMin, perPersonMin, open.map((shift) => shift.manpower ?? 0))
    : null;

  // Move the heaviest lots of what is short until both checks fit, or say nothing when even an empty day would not.
  let move: MoveSuggestion | null = null;
  if (short && lots.length) {
    const weight = (lot: CellLotLoad) => short === "line" ? lot.lineMin : lot.lineMin * (lot.mp ?? 1);
    const ordered = [...lots].sort((a, b) => weight(b) - weight(a));
    let lineNeed = line.needMin;
    let peopleNeed = people?.needMin ?? 0;
    const moved = new Map<string, number>();
    let count = 0;
    for (const lot of ordered) {
      if (fits(lineNeed, line.haveMin) && (!people || fits(peopleNeed, people.haveMin))) break;
      lineNeed -= lot.lineMin;
      peopleNeed -= lot.lineMin * (lot.mp ?? 0);
      moved.set(lot.prdName, (moved.get(lot.prdName) ?? 0) + 1);
      count += 1;
    }
    const linePct = pctOf(Math.max(0, lineNeed), line.haveMin);
    const peoplePct = people ? pctOf(Math.max(0, peopleNeed), people.haveMin) : null;
    if (count < lots.length && linePct !== null) {
      move = {
        products: [...moved].map(([prdName, n]) => ({ prdName, lots: n })).sort((a, b) => b.lots - a.lots),
        lots: count,
        pct: Math.max(linePct, peoplePct ?? 0),
      };
    }
  }

  return { lotCount: lots.length, products, line, people, short, status, addLines, addPeople, move };
};

/** Minutes as hours, at most one decimal: 1536 → "25.6". */
export const hoursText = (minutes: number) =>
  (Math.round((minutes / 60) * 10) / 10).toLocaleString("en-US");
