import type { CapacityDay, LotItem, Shift } from "../types";
import { GATE_SHIFT_MIN, LINE_MP_GATES, lotKind } from "./levelingCalculations.ts";

/*
 * AT-FIN (LINE_MP_GATES): lots are laid on real lines. A line belongs to one STD MP group (the product's people per line)
 * for one shift, a lot is never split, and the lines opened may not pass the gate's lines or its people in the shift.
 * Backend mpLines.js has the same rules for the Save check: change both together (Backend-planning/test/mpLines.test.js
 * compares them).
 */

export interface MpLot {
  id: string;
  loadMin: number;
  mp: number;
  /** Placed in N/S by hand: only N/S is tried. */
  night?: boolean;
  /** Lot no. and product, for the text about lots in no shift. */
  label?: string;
  product?: string;
}

export interface MpShift {
  open: boolean;
  otOn: boolean;
  /** Lines the gate has in the shift. */
  lines: number;
  /** Everyone at the gate in the shift; null when not entered (no people limit). */
  people: number | null;
  /** Minutes one line can still work: the full shift, or today the time left. */
  lineMin: number;
  /** Minutes of the full shift. */
  fullMin: number;
  /** OT on this many lines only: they may run `longMin` minutes, and lineMin / fullMin are the normal minutes. */
  otLines?: number;
  longMin?: number;
  /** The MP groups the planner gave those lines to (lines per mp); absent: any group. */
  otMp?: Record<string, number>;
}
export type MpShifts = Record<Shift, MpShift>;

/**
 * Why a lot runs in no shift: longer than a shift with OT, longer than a normal shift, no shift open, too little time
 * left today, or every line of its group is full and no more can be opened (lines, people or both). `ot_lines`: longer
 * than a normal shift, and the lines with OT are all taken.
 */
export type MpCause = "too_long" | "needs_ot" | "ot_lines" | "closed" | "time_left" | "lines" | "people" | "lines_people";

export interface MpLine {
  mp: number;
  /** Number within the group and shift, from 1. */
  no: number;
  usedMin: number;
  lotIds: string[];
  /** One of the shift's OT lines, when only some lines work OT. */
  ot?: boolean;
}
export interface MpShiftPlan extends MpShift {
  lineList: MpLine[];
  linesUsed: number;
  peopleUsed: number;
}
export interface MpOverLot {
  id: string;
  mp: number;
  loadMin: number;
  cause: MpCause;
}
export interface MpPlan {
  placed: ReadonlyMap<string, { shift: Shift; mp: number; no: number }>;
  over: MpOverLot[];
  shifts: Record<Shift, MpShiftPlan>;
  /** Over-capacity work that capacity or another day can solve: lots longer than a shift with OT are left out. */
  overLots: number;
  overMin: number;
}

export const isMpGate = (gate: string): boolean => Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate);

const SHIFTS: Shift[] = ["day", "night"];
// Hundredths of a minute, so a lot that fills a line exactly still fits.
const units = (value: number) => Math.round(value * 100);
/** Minutes one line of a shift can run: an OT line has more when only some lines work OT. */
export const mpLineMin = (shift: MpShift, line?: Pick<MpLine, "ot">): number => (line?.ot ? shift.longMin : undefined) ?? shift.lineMin;
/** The longest any line of the shift can run. */
export const mpLongestMin = (shift: MpShift): number => shift.longMin ?? shift.lineMin;
/** OT minutes ÷ normal minutes (610 ÷ 445). */
const otRatio = (gate: string) => GATE_SHIFT_MIN[gate].ot / GATE_SHIFT_MIN[gate].normal;

/** The product's people per line: the largest route_mp of the card's rows, the gate's default when blank. */
export const lotMp = (lot: Pick<LotItem, "gate" | "allocations">): number => {
  const mps = (lot.allocations ?? []).map((row) => row.route_mp)
    .filter((mp): mp is number => typeof mp === "number" && Number.isFinite(mp) && mp > 0);
  return mps.length ? Math.max(...mps) : LINE_MP_GATES[lot.gate] ?? 1;
};

/** Lines, people and minutes of a day's shifts; null when the capacity has no line count (plans saved long ago). */
export const mpShifts = (gate: string, day: CapacityDay | undefined): MpShifts | null => {
  if (!day?.shifts) return null;
  const read = (code: Shift): MpShift | null => {
    const shift = day.shifts[code];
    const fixed = GATE_SHIFT_MIN[gate];
    if (!shift?.open || day.off) return { open: false, otOn: false, lines: 0, people: 0, lineMin: 0, fullMin: fixed.normal };
    if (typeof shift.mc !== "number" || typeof shift.capacityMin !== "number") return null;
    const left = shift.timeLeft ?? 1;
    const full = shift.otOn ? fixed.ot : fixed.normal;
    const ratio = otRatio(gate);
    const otLines = shift.otOn && shift.otLines && shift.otLines > 0 && shift.otLines < shift.mc ? shift.otLines : 0;
    const lineMin = shift.mc > 0 ? shift.capacityMin / (shift.mc - otLines + otLines * ratio) : full * left;
    return {
      open: left > 0, otOn: shift.otOn, lines: Math.max(0, Math.floor(shift.mc)), people: shift.manpower ?? null,
      lineMin, fullMin: left > 0 ? lineMin / left : full,
      ...(otLines ? { otLines, longMin: lineMin * ratio, ...(shift.otMp ? { otMp: shift.otMp } : {}) } : {}),
    };
  };
  const dayShift = read("day");
  const night = read("night");
  return dayShift && night ? { day: dayShift, night } : null;
};

/**
 * Lays the lots on lines in queue order: D/S first, then N/S. In a shift a lot goes to the first line of its MP group with
 * room, else to a new line when the shift still has a line and the people for it. Once a lot of a group finds no
 * room in a shift, later lots of that group do not go there either, so none jumps the queue; other groups are not held back. A lot longer
 * than the shift holds nothing back.
 * With OT on some lines, lots longer than a normal shift take the OT lines first; the normal time of every line is used
 * next, and what is left of the OT then takes the lots that found no room, in queue order. When the planner gave the OT
 * lines to MP groups (`otMp`), a group has only its own.
 */
export function planMpLines(gate: string, lots: readonly MpLot[], shifts: MpShifts): MpPlan {
  const ratio = otRatio(gate);
  const plan = (code: Shift): MpShiftPlan => ({ ...shifts[code], lineList: [], linesUsed: 0, peopleUsed: 0 });
  const result: Record<Shift, MpShiftPlan> = { day: plan("day"), night: plan("night") };
  const placed = new Map<string, { shift: Shift; mp: number; no: number }>();
  const waiting: { lot: MpLot; tried: Shift[]; over: MpOverLot }[] = [];
  /** Shift + group (lots that need an OT line apart) → what stopped it: lines, people, OT lines. */
  const full = new Map<string, { lines?: boolean; people?: boolean; ot?: boolean }>();
  const otLeft = (code: Shift, mp: number) => {
    const { otMp, otLines = 0, lineList } = result[code];
    return lineList.filter((line) => line.ot && (!otMp || line.mp === mp)).length < (otMp ? otMp[mp] ?? 0 : otLines);
  };
  const put = (lot: MpLot, code: Shift, line: MpLine, asOt: boolean) => {
    if (asOt) line.ot = true;
    line.usedMin = Math.round((line.usedMin + lot.loadMin) * 100) / 100;
    line.lotIds.push(lot.id);
    placed.set(lot.id, { shift: code, mp: lot.mp, no: line.no });
  };

  for (const lot of lots) {
    const need = units(lot.loadMin);
    const tried = (lot.night ? ["night"] as Shift[] : SHIFTS).filter((code) => result[code].open);
    const fits = tried.filter((code) => need <= units(mpLongestMin(result[code])));
    /** Longer than the normal time of the shift's lines: only an OT line can take it. */
    const isLong = (code: Shift) => need > units(result[code].lineMin);
    const keyOf = (code: Shift) => `${code}|${lot.mp}${isLong(code) ? "|ot" : ""}`;
    let done = false;
    for (const code of fits) {
      const shift = result[code];
      const key = keyOf(code);
      const long = isLong(code);
      if (full.has(key)) continue;
      const own = shift.lineList.filter((line) => line.mp === lot.mp);
      let line = own.find((item) => (!long || item.ot || otLeft(code, lot.mp))
        && units(item.usedMin) + need <= units(mpLineMin(shift, { ot: item.ot || long })));
      if (!line) {
        if (long && !otLeft(code, lot.mp)) {
          full.set(key, { ot: true });
          continue;
        }
        const noLine = shift.linesUsed >= shift.lines;
        const noPeople = shift.people !== null && shift.peopleUsed + lot.mp > shift.people;
        if (noLine || noPeople) {
          full.set(key, { lines: noLine, people: noPeople });
          continue;
        }
        line = { mp: lot.mp, no: own.length + 1, usedMin: 0, lotIds: [] };
        shift.lineList.push(line);
        shift.linesUsed += 1;
        shift.peopleUsed += lot.mp;
      }
      put(lot, code, line, long);
      done = true;
      break;
    }
    if (done) continue;
    const cause = ((): MpCause => {
      if (!tried.length) return "closed";
      if (tried.every((code) => need > units(result[code].fullMin * (result[code].otOn && !result[code].otLines ? 1 : ratio)))) return "too_long";
      if (!fits.length) {
        return tried.every((code) => need > units(result[code].fullMin * (result[code].otLines ? ratio : 1))) ? "needs_ot" : "time_left";
      }
      const stops = fits.map((code) => full.get(keyOf(code)));
      if (stops.some((stop) => stop?.ot)) return "ot_lines";
      const lines = stops.some((stop) => stop?.lines);
      const people = stops.some((stop) => stop?.people);
      return lines && people ? "lines_people" : people ? "people" : "lines";
    })();
    waiting.push({ lot, tried, over: { id: lot.id, mp: lot.mp, loadMin: lot.loadMin, cause } });
  }

  // What is left of the OT lines, for the lots that found no room in the normal time.
  const over: MpOverLot[] = [];
  const noOt = new Set<string>();
  for (const { lot, tried, over: item } of waiting) {
    const need = units(lot.loadMin);
    const done = tried.some((code) => {
      const shift = result[code];
      const key = `${code}|${lot.mp}`;
      if (!shift.otLines || need > units(shift.lineMin) || noOt.has(key)) return false;
      const line = shift.lineList.find((own) => own.mp === lot.mp && (own.ot || otLeft(code, lot.mp))
        && units(own.usedMin) + need <= units(mpLongestMin(shift)));
      if (line) put(lot, code, line, true);
      else noOt.add(key);
      return Boolean(line);
    });
    if (!done) over.push(item);
  }
  const solvable = over.filter((lot) => lot.cause !== "too_long");
  return {
    placed, over, shifts: result, overLots: solvable.length,
    overMin: Math.round(solvable.reduce((sum, lot) => sum + lot.loadMin, 0) * 100) / 100,
  };
}

export interface MpGroupLoad {
  mp: number;
  lines: number;
  people: number;
  usedMin: number;
  /** Load of the group's own lines; null when the shift has no minutes. */
  pct: number | null;
}

/** The MP groups running in a shift, fewest people first. */
export const mpShiftGroups = (shift: MpShiftPlan): MpGroupLoad[] => {
  const groups = new Map<number, MpLine[]>();
  for (const line of shift.lineList) groups.set(line.mp, [...(groups.get(line.mp) ?? []), line]);
  return [...groups].sort(([a], [b]) => a - b).map(([mp, lines]) => {
    const usedMin = Math.round(lines.reduce((sum, line) => sum + line.usedMin, 0) * 100) / 100;
    const have = lines.reduce((sum, line) => sum + mpLineMin(shift, line), 0);
    return { mp, lines: lines.length, people: lines.length * mp, usedMin, pct: have > 0 ? Math.round((usedMin / have) * 100) : null };
  });
};

export interface MpAdvice {
  /** Open OT on these shifts, on `lines` lines each (the fewest that do); `overLots` is what would still be over. `mps`: the
   *  MP groups those lines go to, empty when OT is on every line. */
  ot: { shifts: Shift[]; lines: Partial<Record<Shift, number>>; overLots: number; mps: number[] } | null;
  /** Lines and people per shift that would take every lot; `withOt` when lots longer than a normal shift also need OT on these shifts. */
  capacity: { lines: number; people: number | null; linesNow: number; peopleNow: number | null; withOt: Shift[] } | null;
  /** Lots to move to another day when capacity stays as it is. */
  moveLots: number;
  /** How many of them are longer than a normal shift, so only a day with OT can take them. */
  moveToOt: number;
}

/** Longer than a normal shift: only a line with OT can take it. */
const needsOt = (lot: MpOverLot) => lot.cause === "needs_ot" || lot.cause === "ot_lines";

/** What would make the day fit. Each option is tried with the same rules, so OT is offered only when it helps. */
export function adviseMpDay(gate: string, lots: readonly MpLot[], shifts: MpShifts): MpAdvice | null {
  const now = planMpLines(gate, lots, shifts);
  if (!now.overLots) return null;
  const ratio = otRatio(gate);
  const canOt = SHIFTS.filter((code) => shifts[code].open && (!shifts[code].otOn || shifts[code].otLines));
  const options: Shift[][] = canOt.length === 2 ? [["day"], ["night"], ["day", "night"]] : canOt.length ? [canOt] : [];
  /** OT on every line of these shifts, or on `count` of them. */
  const openOt = (codes: readonly Shift[], count: Partial<Record<Shift, number>> = {}): MpShifts => {
    const next = { ...shifts };
    for (const code of codes) {
      const shift = { ...shifts[code], otLines: undefined, longMin: undefined, otMp: undefined };
      const lines = count[code];
      next[code] = lines !== undefined && lines < shift.lines
        ? { ...shift, otOn: true, otLines: lines, longMin: shift.lineMin * ratio }
        : { ...shift, otOn: true, lineMin: shift.lineMin * ratio, fullMin: shift.fullMin * ratio };
    }
    return next;
  };
  let ot: MpAdvice["ot"] = null;
  for (const codes of options) {
    const { overLots } = planMpLines(gate, lots, openOt(codes));
    if (overLots < (ot?.overLots ?? now.overLots)) ot = { shifts: codes, lines: {}, overLots, mps: [] };
  }
  if (ot) {
    // OT is opened line by line: the fewest lines that help as much, one shift after the other.
    const { shifts: codes, lines, overLots } = ot;
    for (const code of codes) lines[code] = shifts[code].lines;
    for (const code of codes) {
      // The same number of lines may do once the plan chooses their groups.
      for (let count = (shifts[code].otLines ?? 0) + (shifts[code].otMp ? 0 : 1); count < shifts[code].lines; count += 1) {
        if (planMpLines(gate, lots, openOt(codes, { ...lines, [code]: count })).overLots > overLots) continue;
        lines[code] = count;
        break;
      }
    }
    const { shifts: planned } = planMpLines(gate, lots, openOt(codes, lines));
    ot.mps = [...new Set(codes.flatMap((code) => planned[code].lineList.filter((line) => line.ot).map((line) => line.mp)))].sort((a, b) => a - b);
  }

  const open = SHIFTS.map((code) => shifts[code]).filter((shift) => shift.open);
  const short = (plan: MpPlan) => plan.over.filter((lot) => ["lines", "people", "lines_people"].includes(lot.cause)).length;
  const linesNow = Math.max(0, ...open.map((shift) => shift.lines));
  const peopleNow = open.some((shift) => shift.people === null) ? null : Math.max(0, ...open.map((shift) => shift.people ?? 0));
  // Lots longer than a normal shift need OT whatever the lines, so lines and people are counted with OT open.
  const withOt = now.over.some(needsOt) ? canOt : [];
  const base = openOt(withOt);
  const start = planMpLines(gate, lots, base);
  const withCapacity = (lines: number, people: number | null) => {
    const set = (shift: MpShift): MpShift => (!shift.open ? shift
      : { ...shift, lines: Math.max(shift.lines, lines), people: people === null || shift.people === null ? null : Math.max(shift.people, people) });
    return planMpLines(gate, lots, { day: set(base.day), night: set(base.night) });
  };
  let capacity: MpAdvice["capacity"] = null;
  if (short(start)) {
    // Each lot over capacity needs at most one more line.
    for (let lines = linesNow; lines <= linesNow + start.overLots && !capacity; lines += 1) {
      const free = withCapacity(lines, null);
      if (short(free)) continue;
      let people = peopleNow;
      if (people !== null) {
        const most = Math.max(people, free.shifts.day.peopleUsed, free.shifts.night.peopleUsed);
        while (people < most && short(withCapacity(lines, people))) people += 1;
      }
      capacity = { lines, people, linesNow, peopleNow, withOt };
    }
  }
  return { ot, capacity, moveLots: now.overLots, moveToOt: now.over.filter(needsOt).length };
}

/** The lots of a gate and day that take line time, in queue order: one per physical lot, none that passed the gate. */
export const mpLotsOf = (lots: readonly LotItem[], nightCardIds?: ReadonlySet<string>, excludePassed = true): MpLot[] => {
  const seen = new Set<string>();
  const result: MpLot[] = [];
  for (const lot of lots) {
    if (lotKind(lot) !== "lot" || (excludePassed && lot.passedGate) || !lot.loadMin || !(lot.loadMin > 0)) continue;
    const label = lot.label.trim();
    if (seen.has(label)) continue;
    seen.add(label);
    result.push({
      id: lot.id, loadMin: lot.loadMin, mp: lotMp(lot), label, product: lot.product,
      night: Boolean(nightCardIds?.size && [lot.id, ...(lot.sourceIds ?? [])].some((id) => nightCardIds.has(id))),
    });
  }
  return result;
};

const round = (value: number) => Math.round(value).toLocaleString("en-US");
const SHIFT_CODE: Record<Shift, string> = { day: "D/S", night: "N/S" };

/** Why a lot runs in no shift, and what to do about it. `upTo` when it speaks for several lots and this is the longest. */
const causeParts = (lot: MpOverLot, shifts: Record<Shift, MpShift>, gate: string, upTo: boolean): { why: string; fix: string } => {
  const open = SHIFTS.filter((code) => shifts[code].open);
  const most = Math.max(0, ...open.map((code) => shifts[code].people ?? Infinity));
  if (["people", "lines_people"].includes(lot.cause) && most < lot.mp) {
    return { why: `One MP ${lot.mp} line needs ${lot.mp} people, but the shift has ${most}.`, fix: "Add people or move the lot." };
  }
  const need = `${upTo ? "up to " : ""}${round(lot.loadMin)} min`;
  switch (lot.cause) {
    case "closed": return { why: "No shift is open on this date.", fix: "Open a shift or move the lot to another day." };
    case "too_long": return { why: `Needs ${need}, longer than a shift with OT (${GATE_SHIFT_MIN[gate].ot} min).`, fix: "It does not block Save." };
    case "needs_ot": return { why: `Needs ${need}, but a line has only ${GATE_SHIFT_MIN[gate].normal} min in a normal shift. A lot cannot be split.`, fix: "Open OT on this date." };
    case "ot_lines": return { why: `Needs ${need}, more than the ${GATE_SHIFT_MIN[gate].normal} min of a line without OT, and no line with OT is free for MP ${lot.mp}.`, fix: "Open OT on more lines or move the lot." };
    case "time_left": return { why: `Needs ${need}, but a line has only ${open.map((code) => `${round(mpLongestMin(shifts[code]))} min left in ${SHIFT_CODE[code]}`).join(" and ")}.`, fix: "Move it to another day." };
    case "people": return { why: `No room on the MP ${lot.mp} lines, and not enough free people to open one more (needs ${lot.mp}).`, fix: "Open OT, add people or move the lot." };
    case "lines": return { why: `No room on the MP ${lot.mp} lines, and every line of the gate is in use.`, fix: "Open OT, add lines or move the lot." };
    default: return { why: `No room on the MP ${lot.mp} lines, and no free line or people to open one more.`, fix: "Open OT, add capacity or move the lot." };
  }
};

/** One lot in no shift, for its card on the board: why, and what to do. */
export const mpCauseText = (lot: MpOverLot, shifts: Record<Shift, MpShift>, gate: string): string => {
  const { why, fix } = causeParts(lot, shifts, gate, false);
  return `${why} ${fix}`;
};

export interface MpOverGroup {
  mp: number;
  cause: MpCause;
  lots: number;
  /** The lots by product, in queue order, with the minutes of the longest one. */
  products: { product: string; lotNos: string[]; longestMin: number }[];
  /** Too long for the time one line has, however empty the lines are: worth drawing against a line. */
  tooLong: boolean;
  /** Why they run in no shift. What to do is the day's advice, except for lots no shift can ever take. */
  why: string;
}

/** The day's lots in no shift, grouped by MP and cause, most lots first. */
export const mpOverGroups = (day: Pick<MpDay, "gate" | "plan" | "shifts" | "lots">): MpOverGroup[] => {
  const byId = new Map(day.lots.map((lot) => [lot.id, lot]));
  const groups = new Map<string, MpOverLot[]>();
  for (const lot of day.plan.over) {
    const key = `${lot.mp}|${lot.cause}`;
    groups.set(key, [...(groups.get(key) ?? []), lot]);
  }
  return [...groups.values()].map((lots) => {
    const longest = lots.reduce((best, lot) => (lot.loadMin > best.loadMin ? lot : best));
    const products = new Map<string, { product: string; lotNos: string[]; longestMin: number }>();
    for (const { id, loadMin } of lots) {
      const { product = "", label = id } = byId.get(id) ?? {};
      const item = products.get(product) ?? { product, lotNos: [], longestMin: 0 };
      item.lotNos.push(label);
      item.longestMin = Math.max(item.longestMin, loadMin);
      products.set(product, item);
    }
    const { why, fix } = causeParts(longest, day.shifts, day.gate, lots.length > 1);
    return {
      mp: longest.mp, cause: longest.cause, lots: lots.length,
      products: [...products.values()],
      tooLong: ["needs_ot", "ot_lines", "too_long", "time_left"].includes(longest.cause),
      why: longest.cause === "too_long" ? `${why} ${fix}` : why,
    };
  }).sort((a, b) => b.lots - a.lots || a.mp - b.mp);
};

/** The advice as short lines, best option first. */
export const mpAdviceText = (advice: MpAdvice | null): string[] => {
  if (!advice) return [];
  const lots = (count: number) => `${count} lot${count === 1 ? "" : "s"}`;
  const lines: string[] = [];
  if (advice.ot) {
    const { lines: count } = advice.ot;
    lines.push(`Open OT on ${advice.ot.shifts.map((code) => `${count[code]} line${count[code] === 1 ? "" : "s"} of ${SHIFT_CODE[code]}`).join(" and ")}${advice.ot.mps.length ? ` for ${advice.ot.mps.map((mp) => `MP ${mp}`).join(" and ")}` : ""}${
      advice.ot.overLots ? ` (${lots(advice.ot.overLots)} still over)` : ""}`);
  }
  if (advice.capacity) {
    const { lines: count, linesNow, people, peopleNow } = advice.capacity;
    const parts = [
      count > linesNow ? `lines ${linesNow} → ${count}` : null,
      people !== null && peopleNow !== null && people > peopleNow ? `people ${peopleNow} → ${people}` : null,
    ].filter(Boolean);
    const { withOt } = advice.capacity;
    if (parts.length) lines.push(`${withOt.length ? `Open OT on ${withOt.map((code) => SHIFT_CODE[code]).join(" and ")} and set` : "Set"} ${parts.join(" and ")} per shift`);
  }
  const { moveLots, moveToOt } = advice;
  lines.push(moveToOt === moveLots ? `Move ${lots(moveLots)} to a day with OT`
    : `Move ${lots(moveLots)} to another day${moveToOt ? ` (${moveToOt} to a day with OT)` : ""}`);
  return lines;
};

export interface MpDay {
  gate: string;
  date: string;
  plan: MpPlan;
  lots: MpLot[];
  shifts: MpShifts;
}

/** The line plan of every gate/day of LINE_MP_GATES in `lots` (queue order), keyed `gate|date`. */
export function mpDays(
  capacity: Record<string, Record<string, CapacityDay>>, lots: readonly LotItem[],
  options: { nightCardIds?: ReadonlySet<string>; excludePassed?: boolean } = {},
): Map<string, MpDay> {
  const groups = new Map<string, LotItem[]>();
  for (const lot of lots) {
    if (!isMpGate(lot.gate)) continue;
    const key = `${lot.gate}|${lot.plannedDate}`;
    const group = groups.get(key);
    if (group) group.push(lot);
    else groups.set(key, [lot]);
  }
  const days = new Map<string, MpDay>();
  for (const [key, group] of groups) {
    const { gate, plannedDate: date } = group[0];
    const shifts = mpShifts(gate, capacity[gate]?.[date]);
    if (!shifts) continue;
    const own = mpLotsOf(group, options.nightCardIds, options.excludePassed ?? false);
    days.set(key, { gate, date, lots: own, shifts, plan: planMpLines(gate, own, shifts) });
  }
  return days;
}

export interface MpOverDay {
  gate: string;
  date: string;
  /** Minutes over capacity before and after the planner's changes. */
  before: number;
  after: number;
  overLots: number;
  overLotsBefore: number;
  advice: string[];
}

/** Days from `today` on where `after` has more work over capacity than `before`: what stops a Save. */
export function mpWorseDays(before: ReadonlyMap<string, MpDay>, after: ReadonlyMap<string, MpDay>, today: string): MpOverDay[] {
  return [...after.entries()]
    .filter(([key, day]) => day.date >= today && day.plan.overMin > (before.get(key)?.plan.overMin ?? 0) + 0.01)
    .map(([key, day]) => ({
      gate: day.gate, date: day.date, before: before.get(key)?.plan.overMin ?? 0, after: day.plan.overMin,
      overLots: day.plan.overLots, overLotsBefore: before.get(key)?.plan.overLots ?? 0, advice: mpAdviceText(adviseMpDay(day.gate, day.lots, day.shifts)),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
