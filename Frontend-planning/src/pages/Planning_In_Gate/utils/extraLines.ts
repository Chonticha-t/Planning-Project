import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation.ts";
import { FPC_AUTO_GATES } from "../../Planning_Summary_Gate/utils/gateUnits.ts";
import {
  lineProductKey, lotLoad, pickLine,
  type BoardShift, type LineOption, type LotPlacement, type PlaceLotsOptions, type ProductLineContext,
} from "./lineBoard.ts";

/*
 * Today's Lines board counts only the time left in each shift, and a planner can open one more line,
 * or close a running one, from a start time, today or on a later date. Minutes below are counted from
 * 00:00 of the factory day (08:00-08:00), so 01:00 after midnight is 1500.
 */

type Shift = "day" | "night";
const SHIFTS: readonly Shift[] = ["day", "night"];
const DAY_START = 8 * 60;
const SHIFT_LENGTH = 12 * 60;
export const SHIFT_START: Record<Shift, number> = { day: DAY_START, night: DAY_START + SHIFT_LENGTH };
export const SHIFT_END: Record<Shift, number> = { day: SHIFT_START.night, night: SHIFT_START.night + SHIFT_LENGTH };
const CLOCK_STEP = 5;
const round2 = (value: number) => Math.round(value * 100) / 100;

/** Wall-clock windows of one shift in factory minutes (08:00 = 480, 08:00 next day = 1920). */
export interface ShiftWindow {
  normalStart: number;
  normalEnd: number;
  otStart: number;
  otEnd: number;
}

export type ShiftSchedule = Record<Shift, ShiftWindow>;

/** Legacy 12-hour linear schedule used by non-FPC-AUTO gates (08:00–20:00 and 20:00–08:00). */
export const DEFAULT_SHIFT_SCHEDULE: ShiftSchedule = {
  day: { normalStart: DAY_START, normalEnd: SHIFT_END.day, otStart: SHIFT_END.day, otEnd: SHIFT_END.day },
  night: { normalStart: SHIFT_START.night, normalEnd: SHIFT_END.night, otStart: SHIFT_END.night, otEnd: SHIFT_END.night },
};

/**
 * FPC-AUTO shop-floor shift schedule, for Planning In Gate and for the machines added or stopped on one date (both pages):
 * - D/S normal 08:00–16:45 (525 min), break gap 16:45–17:25 (40 min), D/S OT 17:25–19:55 (150 min)
 * - N/S normal 20:00–04:45 (525 min), break gap 04:45–05:35 (50 min), N/S OT 05:35–07:55 (140 min)
 * Factory work day still rolls over at 08:00.
 */
export const AUTO_SHIFT_SCHEDULE: ShiftSchedule = {
  day: { normalStart: 8 * 60, normalEnd: 16 * 60 + 45, otStart: 17 * 60 + 25, otEnd: 19 * 60 + 55 },
  night: { normalStart: 20 * 60, normalEnd: 28 * 60 + 45, otStart: 29 * 60 + 35, otEnd: 31 * 60 + 55 },
};

/** Whether a gate uses the segmented Normal + OT clock schedule (FPC-AUTO only). */
export const usesAutoShiftSchedule = (gate: string): boolean => FPC_AUTO_GATES.has(gate);

export const shiftScheduleOf = (gate?: string): ShiftSchedule =>
  gate && usesAutoShiftSchedule(gate) ? AUTO_SHIFT_SCHEDULE : DEFAULT_SHIFT_SCHEDULE;

export interface ShiftTimeMeta {
  otOn: boolean;
  normalMin?: number | null;
  otMin?: number | null;
}

export interface ShiftClockOptions {
  schedule?: ShiftSchedule;
  shiftMeta?: Partial<Record<Shift, ShiftTimeMeta>>;
}

const isSegmented = (win: ShiftWindow) => win.otEnd > win.otStart;

const windowShare = (start: number, end: number, from: number): number =>
  end <= start ? 0 : Math.min(1, Math.max(0, (end - from) / (end - start)));

/** End minute of the shift on the given schedule: 16:45/04:45 without OT, 19:55/07:55 with OT (FPC-AUTO), else 20:00/08:00. */
export const shiftEndMinute = (shift: Shift, otOn = false, schedule: ShiftSchedule = DEFAULT_SHIFT_SCHEDULE): number => {
  const win = schedule[shift];
  return otOn && isSegmented(win) ? win.otEnd : win.normalEnd;
};

/** Whether the shift has already ended at factory minute `now`. */
export const isShiftEnded = (
  shift: Shift,
  now: number | null,
  otOn = false,
  schedule: ShiftSchedule = DEFAULT_SHIFT_SCHEDULE,
): boolean => now !== null && now >= shiftEndMinute(shift, otOn, schedule);

/** End clock text for labels ("16:45" / "19:55" / "04:45" / "07:55" on FPC-AUTO, else "20:00" / "08:00"). */
export const shiftEndText = (shift: Shift, otOn = false, schedule: ShiftSchedule = DEFAULT_SHIFT_SCHEDULE): string =>
  clockText(shiftEndMinute(shift, otOn, schedule));

/** Human-readable shift hours tooltip (e.g. "08:00–16:45" or "08:00–16:45, OT 17:25–19:55"). */
export const shiftHoursText = (shift: Shift, otOn = false, schedule: ShiftSchedule = DEFAULT_SHIFT_SCHEDULE): string => {
  const win = schedule[shift];
  if (!isSegmented(win)) return `${clockText(win.normalStart)}–${clockText(win.normalEnd)}`;
  const normal = `${clockText(win.normalStart)}–${clockText(win.normalEnd)}`;
  return otOn ? `${normal}, OT ${clockText(win.otStart)}–${clockText(win.otEnd)}` : normal;
};

/** Status note shown in the D/S or N/S section banner on today's Lines board. */
export const shiftTimeNote = (
  shift: Shift,
  now: number | null,
  otOn = false,
  schedule: ShiftSchedule = DEFAULT_SHIFT_SCHEDULE,
): string | null => {
  if (now === null) return null;
  const win = schedule[shift];
  if (now >= shiftEndMinute(shift, otOn, schedule)) return "ended";
  if (otOn && isSegmented(win) && now >= win.normalEnd && now < win.otStart) {
    return `OT starts ${clockText(win.otStart)}`;
  }
  return now > win.normalStart ? `time left from ${clockText(now)}` : null;
};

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

/** The share of a shift still to come (legacy 12-hour linear schedule). Breaks have no clock time, so every hour counts the same. */
export const shareLeft = (shift: Shift, from: number): number =>
  windowShare(SHIFT_START[shift], SHIFT_END[shift], from);

/**
 * Remaining capacity minutes from factory minute `from` to the end of `shift`.
 * On a segmented schedule (FPC-AUTO), normal capacity counts down across `normalStart–normalEnd`,
 * pauses across the break gap `normalEnd–otStart`, and OT capacity counts down across `otStart–otEnd`.
 * On DEFAULT_SHIFT_SCHEDULE, falls back to the 12-hour linear share.
 */
export function shiftMinutesLeft(
  shift: Shift,
  from: number,
  fullMin: number,
  options: { otOn?: boolean; normalMin?: number | null; otMin?: number | null; schedule?: ShiftSchedule } = {},
): number {
  const schedule = options.schedule ?? DEFAULT_SHIFT_SCHEDULE;
  const win = schedule[shift];
  if (!isSegmented(win)) return round2(fullMin * windowShare(win.normalStart, win.normalEnd, from));
  const otOn = Boolean(options.otOn);
  const rawNormal = typeof options.normalMin === "number" && Number.isFinite(options.normalMin) && options.normalMin >= 0
    ? Math.min(options.normalMin, fullMin)
    : null;
  const rawOt = typeof options.otMin === "number" && Number.isFinite(options.otMin) && options.otMin >= 0
    ? options.otMin
    : null;
  const normalSpan = win.normalEnd - win.normalStart;
  const otSpan = win.otEnd - win.otStart;
  const fallbackNormal = otOn && normalSpan + otSpan > 0
    ? fullMin * (normalSpan / (normalSpan + otSpan))
    : fullMin;
  const normal = otOn
    ? (rawNormal ?? (rawOt !== null ? Math.max(0, fullMin - rawOt) : fallbackNormal))
    : fullMin;
  let ot = otOn ? (rawOt ?? Math.max(0, fullMin - normal)) : 0;
  if (otOn && Math.abs(normal + ot - fullMin) > 0.02) {
    ot = Math.max(0, fullMin - normal);
  }
  const normalLeft = normal * windowShare(win.normalStart, win.normalEnd, from);
  const otLeft = otOn ? ot * windowShare(win.otStart, win.otEnd, from) : 0;
  return round2(normalLeft + otLeft);
}

/** Resolve one shift's normal and OT capacity (total shift minutes) from the shift payload or requiredCapacity fallback. */
export function resolveShiftSplit(
  day: CapacityDay | undefined,
  shift: Shift,
  requiredDay?: CapacityDay,
): { otOn: boolean; normalMin: number | null; otMin: number | null } {
  const value = day?.shifts?.[shift];
  const otOn = Boolean(value?.otOn);
  if (!value || typeof value.capacityMin !== "number") return { otOn, normalMin: null, otMin: null };
  if (!otOn) return { otOn: false, normalMin: value.capacityMin, otMin: 0 };
  if (typeof value.normalCapacityMin === "number") {
    const normalMin = Math.min(value.normalCapacityMin, value.capacityMin);
    const otMin = typeof value.otCapacityMin === "number"
      ? value.otCapacityMin
      : round2(Math.max(0, value.capacityMin - normalMin));
    return { otOn: true, normalMin, otMin };
  }
  const req = requiredDay?.shifts?.[shift];
  if (req?.open && typeof req.capacityMin === "number" && req.capacityMin > 0 && req.capacityMin <= value.capacityMin) {
    return { otOn: true, normalMin: req.capacityMin, otMin: round2(value.capacityMin - req.capacityMin) };
  }
  return { otOn: true, normalMin: null, otMin: null };
}

/** Per-line normal/OT metadata for `extraLine` and `stopLine` on segmented schedules. */
export function shiftLineMeta(
  fullDay: CapacityDay | undefined,
  requiredDay?: CapacityDay,
): Record<Shift, ShiftTimeMeta> {
  const read = (shift: Shift): ShiftTimeMeta => {
    const value = fullDay?.shifts?.[shift];
    const mc = typeof value?.mc === "number" && value.mc > 0 ? Math.round(value.mc) : 1;
    const split = resolveShiftSplit(fullDay, shift, requiredDay);
    return {
      otOn: split.otOn,
      normalMin: split.normalMin !== null ? split.normalMin / mc : null,
      otMin: split.otMin !== null ? split.otMin / mc : null,
    };
  };
  return { day: read("day"), night: read("night") };
}

/** A gate's shift hours on one date, both pages' clock for the changes made on it. `day` is the capacity setting's, with full shifts. */
export const shiftClockOf = (gate: string, day: CapacityDay | undefined, requiredDay?: CapacityDay): ShiftClockOptions =>
  ({ schedule: shiftScheduleOf(gate), shiftMeta: shiftLineMeta(day, requiredDay) });

/** Which shifts run OT on that clock. */
export const otOf = (clock?: ShiftClockOptions): Record<Shift, boolean> =>
  ({ day: Boolean(clock?.shiftMeta?.day?.otOn), night: Boolean(clock?.shiftMeta?.night?.otOn) });

/** A day's capacity with each shift cut to the time left; the lines, people and OT stay as set. */
export function capacityLeft(
  day: CapacityDay,
  now: number,
  options: { schedule?: ShiftSchedule; requiredDay?: CapacityDay } = {},
): CapacityDay {
  const schedule = options.schedule ?? DEFAULT_SHIFT_SCHEDULE;
  const cut = (shift: Shift) => {
    const value = day.shifts[shift];
    if (typeof value?.capacityMin !== "number") return value;
    const split = resolveShiftSplit(day, shift, options.requiredDay);
    const remaining = shiftMinutesLeft(shift, now, value.capacityMin, { ...split, schedule });
    const left = value.capacityMin > 0 ? remaining / value.capacityMin : 0;
    return { ...value, capacityMin: remaining, timeLeft: left };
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

/** When a shift ends on a gate's clock: 20:00 and 08:00, or FPC-AUTO's own times. */
export const endOn = (shift: Shift, clock?: ShiftClockOptions): number =>
  shiftEndMinute(shift, Boolean(clock?.shiftMeta?.[shift]?.otOn), clock?.schedule);

/** "12:00–20:00", or "20:00–08:00 (29/12)" for hours that end on the next calendar day. FPC-AUTO needs its clock: "12:00–16:45". */
export const changeHours = (change: Pick<ExtraMachine, "startTime" | "runUntil"> & { date?: string }, clock?: ShiftClockOptions): string => {
  const set = endOn(change.runUntil, clock);
  // Made for OT that was taken off since: its own hours, not an end before its start.
  const end = workMinute(change.startTime) < set ? set : shiftEndMinute(change.runUntil, true, clock?.schedule);
  return `${change.startTime}–${clockText(end)}${end >= 24 * 60 && change.date ? ` (${nextDay(change.date)})` : ""}`;
};

export const CHANGE_DONE: Record<ExtraMachine["action"], string> = { open: "added", close: "stopped" };

/** "Line 7 added 12:00–20:00". */
export const changeText = (change: Pick<ExtraMachine, "mcNo" | "action" | "startTime" | "runUntil"> & { date?: string }, clock?: ShiftClockOptions): string =>
  `${change.mcNo} ${CHANGE_DONE[change.action]} ${changeHours(change, clock)}`;

/** An added machine as a line. `now` is null on another day: it then counts from its start time only. */
export function extraLine(
  extra: Change,
  full: Record<Shift, number>,
  now: number | null,
  mcType: string | null = null,
  clock?: ShiftClockOptions,
): ExtraLine {
  const schedule = clock?.schedule ?? DEFAULT_SHIFT_SCHEDULE;
  const dayMeta = clock?.shiftMeta?.day;
  const nightMeta = clock?.shiftMeta?.night;
  const dayEnd = shiftEndMinute("day", Boolean(dayMeta?.otOn), schedule);
  const nightEnd = shiftEndMinute("night", Boolean(nightMeta?.otOn), schedule);
  const start = workMinute(extra.startTime);
  const from = Math.max(start, now ?? 0);
  const runs = {
    day: start < dayEnd && full.day > 0,
    night: extra.runUntil === "night" && start < nightEnd && full.night > 0,
  };
  return {
    key: `extra:${extra.mcNo}`,
    label: extra.mcNo,
    mcNo: UNNAMED.test(extra.mcNo) ? null : extra.mcNo,
    mcType,
    shifts: runs,
    shiftMin: {
      day: runs.day ? shiftMinutesLeft("day", from, full.day, { ...dayMeta, schedule }) : 0,
      night: runs.night ? shiftMinutesLeft("night", from, full.night, { ...nightMeta, schedule }) : 0,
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
export const stopTakes = (
  stop: Pick<ExtraMachine, "startTime" | "runUntil"> | undefined,
  shift: Shift,
  options?: { otOn?: boolean; schedule?: ShiftSchedule },
): boolean => {
  if (!stop) return false;
  if (shift === "night") return stop.runUntil === "night";
  return workMinute(stop.startTime) < shiftEndMinute("day", Boolean(options?.otOn), options?.schedule ?? DEFAULT_SHIFT_SCHEDULE);
};

/** A running line closed from a time to the end of a shift: it keeps the minutes before that time. */
export function stopLine(
  line: LineOption,
  stop: Change,
  full: Record<Shift, number>,
  now: number,
  clock?: ShiftClockOptions,
): StoppableLine {
  const schedule = clock?.schedule ?? DEFAULT_SHIFT_SCHEDULE;
  const from = Math.max(now, workMinute(stop.startTime));
  const metaOf = (shift: Shift) => clock?.shiftMeta?.[shift];
  const left = (shift: Shift) => {
    if (!line.shifts[shift]) return 0;
    const meta = metaOf(shift);
    if (!stopTakes(stop, shift, { otOn: meta?.otOn, schedule })) return line.shiftMin[shift] ?? 0;
    const remNow = shiftMinutesLeft(shift, now, full[shift], { ...meta, schedule });
    const remFrom = shiftMinutesLeft(shift, from, full[shift], { ...meta, schedule });
    return round2(Math.max(0, remNow - remFrom));
  };
  const shiftMin = { day: left("day"), night: left("night") };
  // A shift already over keeps its state, so the board still says it ended.
  const runs = (shift: Shift) => line.shifts[shift] && (shiftMin[shift] > 0 || isShiftEnded(shift, now, Boolean(metaOf(shift)?.otOn), schedule));
  return { ...line, shifts: { day: runs("day"), night: runs("night") }, shiftMin, stop };
}

/** The lines as seen by a lot looking for a place: a closed line takes no new lot in the shift it is closed. */
const accepting = (lines: readonly StoppableLine[], clock?: ShiftClockOptions): LineOption[] => {
  const schedule = clock?.schedule ?? DEFAULT_SHIFT_SCHEDULE;
  return lines.map((line) => (line.stop
    ? {
        ...line,
        shifts: {
          day: line.shifts.day && !stopTakes(line.stop, "day", { otOn: clock?.shiftMeta?.day?.otOn, schedule }),
          night: line.shifts.night && !stopTakes(line.stop, "night", { otOn: clock?.shiftMeta?.night?.otOn, schedule }),
        },
      }
    : line));
};

const SHIFT_ORDER: Record<BoardShift, number> = { day: 0, night: 1, over: 2, other: 3 };

/**
 * The lots after lines were closed. `shiftOf` is the lot's shift with the time that is left
 * (`allocateOnLines`), so the queue decides which lots no longer fit. A lot keeps its line when its
 * shift did not change and the line still has the time; the others go to the line of their type with
 * the least work (or one running the same product when `options.groupByProduct` is enabled).
 */
export function closeLines(
  placements: readonly LotPlacement[],
  lines: readonly StoppableLine[],
  shiftOf: (lot: LotItem) => BoardShift,
  options?: PlaceLotsOptions & ShiftClockOptions,
): LotPlacement[] {
  const open = accepting(lines, options);
  const runs = (line: number) => open[line].shifts.day || open[line].shifts.night;
  const used = { day: lines.map(() => 0), night: lines.map(() => 0) };
  const groupByProduct = Boolean(options?.groupByProduct);
  const products = { day: lines.map(() => new Set<string>()), night: lines.map(() => new Set<string>()) };
  const lastProduct: Record<Shift, (string | null)[]> = { day: lines.map(() => null), night: lines.map(() => null) };
  const hasLots = { day: lines.map(() => false), night: lines.map(() => false) };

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
    if (stays) {
      used[shift][line] += load;
      if (groupByProduct) {
        hasLots[shift][line] = true;
        const prod = lineProductKey(item.lot);
        if (prod) {
          products[shift][line].add(prod);
          lastProduct[shift][line] = prod;
        }
      }
    } else {
      moving.push(item);
    }
  }

  // Place D/S moving lots before N/S so D/S -> N/S product continuity sees the settled D/S lines.
  moving.sort((a, b) => SHIFT_ORDER[a.shift] - SHIFT_ORDER[b.shift] || a.order - b.order);
  const remainingCount: Record<Shift, Map<string, number>> = { day: new Map(), night: new Map() };
  const upcomingSets: Record<Shift, Set<string>> = { day: new Set(), night: new Set() };
  if (groupByProduct) {
    for (const { lot, shift } of moving) {
      if (shift !== "day" && shift !== "night") continue;
      const prod = lineProductKey(lot);
      if (!prod) continue;
      remainingCount[shift].set(prod, (remainingCount[shift].get(prod) ?? 0) + 1);
      upcomingSets[shift].add(prod);
    }
  }

  for (const item of moving) {
    const { lot, shift } = item;
    if (shift === "day" || shift === "night") {
      const prod = groupByProduct ? lineProductKey(lot) : "";
      if (groupByProduct && prod) {
        const left = (remainingCount[shift].get(prod) ?? 0) - 1;
        if (left > 0) remainingCount[shift].set(prod, left);
        else {
          remainingCount[shift].delete(prod);
          upcomingSets[shift].delete(prod);
        }
      }
      const context: ProductLineContext | undefined = groupByProduct
        ? {
            products: products[shift],
            lastProduct: lastProduct[shift],
            hasLots: hasLots[shift],
            dayLastProduct: shift === "night" ? lastProduct.day : undefined,
            upcomingProducts: upcomingSets[shift],
          }
        : undefined;
      const target = pickLine(lot, shift, open, (line) => used[shift][line], context);
      item.line = target.line;
      item.fixedNotOpen = target.fixedNotOpen;
      used[shift][target.line] += lotLoad(lot) ?? 0;
      if (groupByProduct) {
        hasLots[shift][target.line] = true;
        if (prod) {
          products[shift][target.line].add(prod);
          lastProduct[shift][target.line] = prod;
        }
      }
      continue;
    }
    // A lot waiting outside a shift is listed under a line that still runs, when its type has one.
    const work = (line: number) => used.day[line] + used.night[line];
    const others = linesFor(lot, lines).filter(runs);
    if (others.length) {
      const prod = groupByProduct ? lineProductKey(lot) : "";
      const sameProduct = prod
        ? others.filter((line) => products.night[line].has(prod) || products.day[line].has(prod))
        : [];
      const pool = sameProduct.length ? sameProduct : others;
      item.line = pool.reduce((best, line) => (work(line) < work(best) ? line : best));
    }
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
  options?: PlaceLotsOptions & ShiftClockOptions,
): LotPlacement[] {
  const groupByProduct = Boolean(options?.groupByProduct);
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
    const nightProducts = groupByProduct ? board.map(() => new Set<string>()) : [];
    const nightLast: (string | null)[] = groupByProduct ? board.map(() => null) : [];
    const nightHas = groupByProduct ? board.map(() => false) : [];
    const dayLast: (string | null)[] = groupByProduct ? board.map(() => null) : [];
    if (groupByProduct) {
      for (const item of queue) {
        const prod = lineProductKey(item.lot);
        if (item.shift === "day") {
          if (prod) dayLast[item.line] = prod;
        } else if (item.shift === "night") {
          nightHas[item.line] = true;
          if (prod) {
            nightProducts[item.line].add(prod);
            nightLast[item.line] = prod;
          }
        }
      }
    }
    for (const item of queue) {
      const type = item.lot.mcType ?? "";
      if (item.shift !== "over" || waiting.has(type) || load(item) > capacity("night", item)) continue;
      if (!fits("night", item)) { waiting.add(type); continue; }
      const context: ProductLineContext | undefined = groupByProduct
        ? { products: nightProducts, lastProduct: nightLast, hasLots: nightHas, dayLastProduct: dayLast }
        : undefined;
      const target = pickLine(item.lot, "night", accepting(board, options), (line) => used("night", line), context);
      item.line = target.line;
      item.shift = "night";
      item.fixedNotOpen = target.fixedNotOpen;
      if (groupByProduct) {
        nightHas[target.line] = true;
        const prod = lineProductKey(item.lot);
        if (prod) {
          nightProducts[target.line].add(prod);
          nightLast[target.line] = prod;
        }
      }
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
 * Start times to offer: now (`null` on a later date: from 08:00), then every half hour and the start of OT,
 * inside the hours the gate runs. With the factory `date`, a time after midnight says which day it is: "01:00 (29/12)".
 */
export function startChoices(
  at: number | null,
  runs: Record<Shift, boolean>,
  options: { schedule?: ShiftSchedule; otOn?: Record<Shift, boolean>; date?: string } = {},
): StartChoice[] {
  const { schedule = DEFAULT_SHIFT_SCHEDULE, otOn = { day: false, night: false }, date } = options;
  const now = at ?? DAY_START;
  const shifts = SHIFTS.filter((shift) => runs[shift]);
  const otStarts = shifts.filter((shift) => otOn[shift] && isSegmented(schedule[shift])).map((shift) => schedule[shift].otStart);
  const running = (minute: number) => shifts.some((shift) => {
    const win = schedule[shift];
    return (minute >= win.normalStart && minute < win.normalEnd) || (otOn[shift] && minute >= win.otStart && minute < win.otEnd);
  });
  const times = new Set([now, ...shifts.map((shift) => schedule[shift].normalStart), ...otStarts]);
  for (let minute = (Math.floor(now / 30) + 1) * 30; minute < SHIFT_END.night; minute += 30) times.add(minute);
  return [...times]
    .filter((minute) => minute >= now && running(minute))
    .sort((a, b) => a - b)
    .map((minute) => {
      const clock = clockText(minute);
      const notes = minute === at ? ["now"] : [otStarts.includes(minute) && "OT", minute >= 24 * 60 && date && nextDay(date)].filter(Boolean);
      return { value: clock, label: notes.length ? `${clock} (${notes.join(", ")})` : clock };
    });
}
