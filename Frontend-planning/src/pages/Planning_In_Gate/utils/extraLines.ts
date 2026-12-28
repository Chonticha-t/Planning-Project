import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation.ts";
import { lotLoad, pickLine, type BoardShift, type LineOption, type LotPlacement } from "./lineBoard.ts";

/*
 * Today's Lines board counts only the time left in each shift, and a planner can open one more line,
 * or close a running one, from a start time, today or on a later date. Minutes below are counted from
 * 00:00 of the factory day (08:00-08:00), so 01:00 after midnight is 1500.
 */

type Shift = "day" | "night";
const DAY_START = 8 * 60;
const SHIFT_LENGTH = 12 * 60;
export const SHIFT_START: Record<Shift, number> = { day: DAY_START, night: DAY_START + SHIFT_LENGTH };
export const SHIFT_END: Record<Shift, number> = { day: SHIFT_START.night, night: SHIFT_START.night + SHIFT_LENGTH };
const CLOCK_STEP = 5;
const round2 = (value: number) => Math.round(value * 100) / 100;

/** A machine, or an unnamed "Line 7", added ("open") or stopped ("close") on one factory day (planning.in_gate_extra_machine). */
export interface ExtraMachine {
  id: string;
  gate: string;
  date: string;
  mcNo: string;
  action: "open" | "close";
  /** From when it is open (or closed). HH:MM; 00:00-07:59 is after midnight of the same factory day. */
  startTime: string;
  /** Open (or closed) to the end of this shift. */
  runUntil: Shift;
  openedBy: string;
  openedAt: string;
}

/** A change someone took back in the last days. */
export type UndoneChange = ExtraMachine & { undoneBy: string; undoneAt: string };

export type ExtraDraft = Pick<ExtraMachine, "mcNo" | "action" | "startTime" | "runUntil">;
type Change = ExtraDraft & Partial<ExtraMachine>;
export interface ExtraLine extends LineOption {
  extra: Change;
}
/** A line of the capacity setting; `stop` when it was closed during the shift. */
export interface StoppableLine extends LineOption {
  stop?: Change;
}

export const workMinute = (time: string): number => {
  const [hour, minute] = time.split(":").map(Number);
  const value = hour * 60 + minute;
  return value < DAY_START ? value + 24 * 60 : value;
};

export const clockText = (minute: number): string =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** The factory minute now in Bangkok, in 5-minute steps so the board does not shift every minute. */
export const factoryMinute = (now: Date = new Date()): number => {
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return Math.floor(workMinute(time) / CLOCK_STEP) * CLOCK_STEP;
};

/** The share of a shift still to come. Breaks have no clock time in the settings, so every hour counts the same. */
export const shareLeft = (shift: Shift, from: number): number =>
  Math.min(1, Math.max(0, (SHIFT_END[shift] - from) / SHIFT_LENGTH));

/** A day's capacity with each shift cut to the time left; the lines, people and OT stay as set. */
export function capacityLeft(day: CapacityDay, now: number): CapacityDay {
  const cut = (shift: Shift) => {
    const value = day.shifts[shift];
    const left = shareLeft(shift, now);
    return typeof value?.capacityMin === "number" ? {
      ...value, capacityMin: round2(value.capacityMin * left), timeLeft: left,
    } : value;
  };
  const shifts = { day: cut("day"), night: cut("night") };
  const open = [shifts.day, shifts.night].filter((shift) => shift?.open);
  return {
    ...day,
    shifts,
    capacityMin: open.some((shift) => shift.capacityMin === null) ? null
      : round2(open.reduce((sum, shift) => sum + (shift.capacityMin ?? 0), 0)),
  };
}

/** Full minutes of one line in each shift, from the open lines; 0 where the gate does not run. */
export const lineMinutes = (lines: readonly LineOption[]): Record<Shift, number> => ({
  day: lines.find((line) => line.shifts.day)?.shiftMin.day ?? 0,
  night: lines.find((line) => line.shifts.night)?.shiftMin.night ?? 0,
});

const UNNAMED = /^Line (\d+)$/;

/** The number the next unnamed line gets: after every line of the board. */
export const nextLineName = (lines: readonly LineOption[]): string =>
  `Line ${Math.max(lines.length, ...lines.map((line) => Number(UNNAMED.exec(line.label)?.[1] ?? 0))) + 1}`;

export interface MachineChoice { mcNo: string; mcType: string | null }

/** What can still be added (the gate's machines that are off, or one more unnamed line on a gate without a machine list) and stopped (the running lines without a change). */
export function machineChoices(
  options: readonly LineOption[], lines: readonly (LineOption & { extra?: Change; stop?: Change })[], hasMachineList: boolean,
): { open: MachineChoice[]; close: MachineChoice[] } {
  const choice = ({ label, mcType }: LineOption): MachineChoice => ({ mcNo: label, mcType });
  return {
    open: hasMachineList
      ? options.filter((option) => !option.open && !lines.some((line) => line.mcNo === option.mcNo)).map(choice)
      : [{ mcNo: nextLineName(lines), mcType: null }],
    close: lines.filter((line) => !line.extra && !line.stop).map(choice),
  };
}

/** "29/12": the calendar day after a factory date, where its hours after midnight fall. */
export const nextDay = (date: string): string => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return `${day.toISOString().slice(8, 10)}/${day.toISOString().slice(5, 7)}`;
};

/** "12:00–20:00", or "20:00–08:00 (29/12)" for hours that end on the next calendar day. */
export const changeHours = (change: Pick<ExtraMachine, "startTime" | "runUntil"> & { date?: string }): string =>
  `${change.startTime}–${change.runUntil === "day" ? "20:00" : `08:00${change.date ? ` (${nextDay(change.date)})` : ""}`}`;

export const CHANGE_DONE: Record<ExtraMachine["action"], string> = { open: "added", close: "stopped" };

/** "Line 7 added 12:00–20:00". */
export const changeText = (change: Pick<ExtraMachine, "mcNo" | "action" | "startTime" | "runUntil"> & { date?: string }): string =>
  `${change.mcNo} ${CHANGE_DONE[change.action]} ${changeHours(change)}`;

/** An added machine as a line. `now` is null on another day: it then counts from its start time only. */
export function extraLine(
  extra: Change, full: Record<Shift, number>, now: number | null, mcType: string | null = null,
): ExtraLine {
  const start = workMinute(extra.startTime);
  const from = Math.max(start, now ?? 0);
  const runs = {
    day: start < SHIFT_END.day && full.day > 0,
    night: extra.runUntil === "night" && full.night > 0,
  };
  return {
    key: `extra:${extra.mcNo}`,
    label: extra.mcNo,
    mcNo: UNNAMED.test(extra.mcNo) ? null : extra.mcNo,
    mcType,
    shifts: runs,
    shiftMin: {
      day: runs.day ? round2(full.day * shareLeft("day", from)) : 0,
      night: runs.night ? round2(full.night * shareLeft("night", from)) : 0,
    },
    open: true,
    extra,
  };
}

const typeMatches = (lot: LotItem, line: LineOption) =>
  Boolean(line.mcType?.trim().toUpperCase().startsWith(lot.mcType?.trim().toUpperCase() ?? ""));
const fixedOf = (lot: LotItem) => (lot.fixedMcNos ?? []).filter(Boolean);

/** The lines whose time a lot can use: those of its machine type when the gate has any, else every line. */
const linesFor = (lot: LotItem, lines: readonly LineOption[]): number[] => {
  const all = lines.map((_, index) => index);
  const typed = lot.mcType ? all.filter((index) => typeMatches(lot, lines[index])) : [];
  return typed.length ? typed : all;
};

/**
 * The shift of each lot with the time the lines have left. On a gate with machine types
 * (AT-FVAC Q, P) each type shares only its own machines' time: a Q lot cannot use a free P machine.
 * A lot longer than all the D/S time left goes to N/S without holding back the shorter lots behind it.
 */
export function allocateOnLines(
  lots: readonly LotItem[], lines: readonly LineOption[], day: CapacityDay, gate: string, date: string, nightCardIds: ReadonlySet<string>,
): Map<string, BoardShiftAllocation> {
  const share = (items: readonly LotItem[], own: readonly number[]) => {
    const shift = (code: Shift) => {
      const running = own.filter((index) => lines[index].shifts[code]).map((index) => lines[index].shiftMin[code]);
      return { ...day.shifts[code], capacityMin: running.includes(null) ? null : running.reduce<number>((sum, value) => sum + (value ?? 0), 0) };
    };
    const shifts = { day: shift("day"), night: shift("night") };
    const dayLeft = shifts.day.capacityMin ?? 0;
    const tooLong = dayLeft > 0 ? items.filter((lot) => (lotLoad(lot) ?? 0) > dayLeft).map((lot) => lot.id) : [];
    return allocateBoardShifts({ capacity: { [gate]: { [date]: { ...day, shifts } } } },
      [...items], { excludePassed: true, nightCardIds: tooLong.length ? new Set([...nightCardIds, ...tooLong]) : nightCardIds });
  };
  const groups = new Map<string, { own: number[]; items: LotItem[] }>();
  for (const lot of lots) {
    const own = linesFor(lot, lines);
    const group = groups.get(own.join()) ?? { own, items: [] };
    group.items.push(lot);
    groups.set(own.join(), group);
  }
  const result = new Map<string, BoardShiftAllocation>();
  for (const { own, items } of groups.values()) {
    // Lots of no type may use any line, so they queue behind the typed lots ahead of them.
    const wide = own.length === lines.length && groups.size > 1;
    const shared = share(wide ? lots : items, own);
    for (const lot of items) for (const id of [lot.id, ...(lot.sourceIds ?? [])]) {
      const allocation = shared.get(id);
      if (allocation) result.set(id, allocation);
    }
  }
  return result;
}

/** Whether a closing takes time from this shift. */
export const stopTakes = (stop: Pick<ExtraMachine, "startTime" | "runUntil"> | undefined, shift: Shift): boolean =>
  Boolean(stop) && (shift === "day" ? workMinute(stop!.startTime) < SHIFT_END.day : stop!.runUntil === "night");

/** A running line closed from a time to the end of a shift: it keeps the minutes before that time. */
export function stopLine(line: LineOption, stop: Change, full: Record<Shift, number>, now: number): StoppableLine {
  const from = Math.max(now, workMinute(stop.startTime));
  const left = (shift: Shift) => !line.shifts[shift] ? 0 : !stopTakes(stop, shift) ? line.shiftMin[shift] ?? 0
    : round2(full[shift] * (shareLeft(shift, now) - shareLeft(shift, from)));
  const shiftMin = { day: left("day"), night: left("night") };
  // A shift already over keeps its state, so the board still says it ended.
  const runs = (shift: Shift) => line.shifts[shift] && (shiftMin[shift] > 0 || shareLeft(shift, now) === 0);
  return { ...line, shifts: { day: runs("day"), night: runs("night") }, shiftMin, stop };
}

/** The lines as seen by a lot looking for a place: a closed line takes no new lot in the shift it is closed. */
const accepting = (lines: readonly StoppableLine[]): LineOption[] => lines.map((line) => (line.stop
  ? { ...line, shifts: { day: line.shifts.day && !stopTakes(line.stop, "day"), night: line.shifts.night && !stopTakes(line.stop, "night") } }
  : line));

/**
 * The lots after lines were closed. `shiftOf` is the lot's shift with the time that is left
 * (`allocateOnLines`), so the queue decides which lots no longer fit. A lot keeps its line when its
 * shift did not change and the line still has the time; the others go to the line of their type with
 * the least work.
 */
export function closeLines(
  placements: readonly LotPlacement[], lines: readonly StoppableLine[], shiftOf: (lot: LotItem) => BoardShift,
): LotPlacement[] {
  const open = accepting(lines);
  const runs = (line: number) => open[line].shifts.day || open[line].shifts.night;
  const used = { day: lines.map(() => 0), night: lines.map(() => 0) };
  const queue = placements.map((item) => ({ ...item, shift: shiftOf(item.lot), was: item.shift })).sort((a, b) => a.order - b.order);
  const moving: typeof queue = [];
  for (const item of queue) {
    const { shift, line } = item;
    if (shift !== "day" && shift !== "night") {
      if (!runs(line)) moving.push(item);
      continue;
    }
    const load = lotLoad(item.lot) ?? 0;
    const stays = item.was === shift && lines[line].shifts[shift]
      && (open[line].shifts[shift] || used[shift][line] + load <= (lines[line].shiftMin[shift] ?? 0));
    if (stays) used[shift][line] += load;
    else moving.push(item);
  }
  for (const item of moving) {
    const { lot, shift } = item;
    if (shift === "day" || shift === "night") {
      const target = pickLine(lot, shift, open, (line) => used[shift][line]);
      item.line = target.line;
      item.fixedNotOpen = target.fixedNotOpen;
      used[shift][target.line] += lotLoad(lot) ?? 0;
      continue;
    }
    // A lot waiting outside a shift is listed under a line that still runs, when its type has one.
    const work = (line: number) => used.day[line] + used.night[line];
    const others = linesFor(lot, lines).filter(runs);
    if (others.length) item.line = others.reduce((best, line) => (work(line) < work(best) ? line : best));
  }
  return queue.map(({ lot, order, shift, line, fixedNotOpen }) => ({ lot, order, shift, line, fixedNotOpen }));
}

/**
 * The lots after the opened lines join. D/S lots of the other lines stay where they are; each opened
 * line then takes, in queue order, the N/S and over-capacity lots the gate now has D/S time for, and
 * over-capacity lots fill the time left in N/S. Time is counted for the gate (or the
 * lot's machine type) as a whole and a lot that does not fit is never passed by a later one. Lots fixed to the added machine
 * go to it first. `keepNight` marks lots a planner put in N/S by hand.
 */
export function openExtraLines(
  placements: readonly LotPlacement[],
  lines: readonly StoppableLine[],
  extras: readonly ExtraLine[],
  keepNight: (lot: LotItem) => boolean = () => false,
): LotPlacement[] {
  const next = placements.map((placement) => ({ ...placement }));
  const queue = [...next].sort((a, b) => a.order - b.order);
  const board: StoppableLine[] = [...lines];
  const load = (item: LotPlacement) => lotLoad(item.lot) ?? 0;
  const used = (shift: Shift, line: number) => next.reduce((sum, item) =>
    sum + (item.shift === shift && item.line === line ? load(item) : 0), 0);
  const capacity = (shift: Shift, item: LotPlacement) => linesFor(item.lot, board).reduce((sum, line) => sum + (board[line].shiftMin[shift] ?? 0), 0);
  const fits = (shift: Shift, item: LotPlacement) =>
    linesFor(item.lot, board).reduce((sum, line) => sum + used(shift, line), 0) + load(item) <= capacity(shift, item) + 0.01;
  const move = (item: LotPlacement, line: number, shift: BoardShift) => { item.line = line; item.shift = shift; item.fixedNotOpen = false; };

  for (const extra of extras) {
    board.push(extra);
    const own = board.length - 1;
    const allowed = ({ lot }: LotPlacement) => {
      const fixed = fixedOf(lot);
      if (fixed.length) return fixed.includes(extra.mcNo ?? "");
      return !lot.mcType || typeMatches(lot, extra) || !board.some((line) => typeMatches(lot, line));
    };
    // The line's first lot may run past its own time, as on the other lines; the gate's total still limits it.
    const room = (shift: Shift, item: LotPlacement) => {
      const minutes = extra.shiftMin[shift] ?? 0;
      const taken = used(shift, own);
      return minutes > 0 && fits(shift, item) && (taken === 0 || taken + load(item) <= minutes);
    };

    for (const item of queue) {
      if (!item.fixedNotOpen || !extra.mcNo || !fixedOf(item.lot).includes(extra.mcNo) || item.shift === "other") continue;
      if ((item.shift === "day" || item.shift === "night") && extra.shifts[item.shift]) move(item, own, item.shift);
      if (item.shift !== "day" && !keepNight(item.lot) && room("day", item)) move(item, own, "day");
    }
    for (const item of queue) {
      if ((item.shift !== "night" && item.shift !== "over") || keepNight(item.lot) || !allowed(item)) continue;
      if (load(item) > capacity("day", item)) continue; // Longer than the whole shift: it never fits, so it holds nothing back.
      if (!room("day", item)) break;
      move(item, own, "day");
    }
    const waiting = new Set<string>(); // Machine types whose next lot does not fit: later lots of the type wait too.
    for (const item of queue) {
      const type = item.lot.mcType ?? "";
      if (item.shift !== "over" || waiting.has(type) || load(item) > capacity("night", item)) continue;
      if (!fits("night", item)) { waiting.add(type); continue; }
      const target = pickLine(item.lot, "night", accepting(board), (line) => used("night", line));
      item.line = target.line;
      item.shift = "night";
      item.fixedNotOpen = target.fixedNotOpen;
    }
    // N/S has not started for a line opened now: share it with the busiest lines, last lots first.
    while (extra.shifts.night) {
      const busiest = board.map((_, line) => line).filter((line) => line !== own && board[line].shifts.night)
        .reduce<number | null>((best, line) => (best === null || used("night", line) > used("night", best) ? line : best), null);
      if (busiest === null) break;
      const last = [...queue].reverse().find((item) => item.shift === "night" && item.line === busiest && allowed(item));
      if (!last || used("night", own) + load(last) >= used("night", busiest)) break;
      move(last, own, "night");
    }
  }
  return next;
}

/** Lots whose shift, or line within D/S or N/S, changed, with where they were. Over-capacity lots run on no line yet. */
export function movedLots(before: readonly LotPlacement[], after: readonly LotPlacement[]): Map<string, LotPlacement> {
  const now = new Map(after.map((item) => [item.lot.id, item]));
  return new Map(before
    .filter((item) => {
      const moved = now.get(item.lot.id);
      return moved && (moved.shift !== item.shift || (moved.line !== item.line && (item.shift === "day" || item.shift === "night")));
    })
    .map((item) => [item.lot.id, item]));
}

/** movedLots between two boards whose lines differ (one was taken away): lines are matched by key, not by position. */
export function movedBetween(
  before: readonly LotPlacement[], beforeLines: readonly Pick<LineOption, "key">[],
  after: readonly LotPlacement[], afterLines: readonly Pick<LineOption, "key">[],
): Map<string, LotPlacement> {
  const position = new Map(beforeLines.map((line, index) => [line.key, index]));
  return movedLots(before, after.map((item) => ({ ...item, line: position.get(afterLines[item.line]?.key) ?? -1 })));
}

export interface StartChoice { value: string; label: string }

/**
 * Start times to offer: now (`null` on a later date: from 08:00), then every half hour, inside the shifts
 * the gate runs. With the factory `date`, a time after midnight says which day it is: "01:00 (29/12)".
 */
export function startChoices(at: number | null, runs: Record<Shift, boolean>, date?: string): StartChoice[] {
  const now = at ?? DAY_START;
  const times = [now];
  for (let minute = (Math.floor(now / 30) + 1) * 30; minute < SHIFT_END.night; minute += 30) times.push(minute);
  return times
    .filter((minute) => (minute < SHIFT_END.day ? runs.day : runs.night))
    .map((minute) => {
      const clock = clockText(minute);
      return { value: clock, label: minute === at ? `${clock} (now)` : minute >= 24 * 60 && date ? `${clock} (${nextDay(date)})` : clock };
    });
}
