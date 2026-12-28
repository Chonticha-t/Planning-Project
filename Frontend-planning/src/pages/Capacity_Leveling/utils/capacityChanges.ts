import type { CapacityDay, GateCell, LevelingData, LotItem } from "../types";
import { buildGrid, MANPOWER_ONLY_GATES } from "./levelingCalculations.ts";
import { machineTypeKey } from "./mcNos.ts";
import { isMpGate } from "./mpLines.ts";
import {
  CHANGE_DONE, changeText, clockText, endOn, extraLine, lineMinutes, machineChoices, otOf, SHIFT_START, shiftClockOf, shiftMinutesLeft, startChoices, stopTakes, workMinute,
  type ExtraDraft, type ExtraMachine, type MachineChoice, type ShiftClockOptions,
} from "../../Planning_In_Gate/utils/extraLines.ts";
import { activeLines, lineOptions, type GateMachine } from "../../Planning_In_Gate/utils/lineBoard.ts";

/*
 * Machines added or stopped on one date (planning.in_gate_extra_machine), made in Planning In Gate or in
 * Capacity Configuration, as part of that date's capacity in Planning Leveling. A machine counts its
 * minutes from its start time to the end of the shift chosen, on top of the capacity setting, which
 * stays as it is. Planning In Gate lays the same changes on its lines itself (useLineBoard.ts), so its
 * own capacity must stay without them. `clock` (shiftClockOf) says when the gate's shifts end; without it
 * they end at 20:00 and 08:00.
 */

type Shift = "day" | "night";
const SHIFTS: readonly Shift[] = ["day", "night"];
type Change = ExtraDraft & Partial<ExtraMachine>;
const round2 = (value: number) => Math.round(value * 100) / 100;

const takes = (change: Change, shift: Shift, clock?: ShiftClockOptions) => stopTakes(change, shift, { schedule: clock?.schedule, otOn: otOf(clock)[shift] });

/**
 * The changes as they count: a gate never runs more machines than it has in machines_classify (on AT-FVAC,
 * of one type). A Custom MC keeps only a count, so a machine added on such a date may be one that already
 * runs. An added machine therefore counts only in the hours when a machine is free: its hours are cut to
 * those, and it is left out when there are none, whichever of the two was set first. Added machines take
 * the free ones in the order given. A gate with no machine listed has no limit.
 */
export function countedChanges<T extends Change>(
  day: CapacityDay | undefined, changes: readonly T[], machines: readonly GateMachine[], clock?: ShiftClockOptions,
): T[] {
  if (!day || day.off || !machines.length || changes.every((change) => change.action === "close")) return [...changes];
  const lines = activeLines(lineOptions(day, machines).options, null);
  const typeOf = (mcNo: string) => machines.find((machine) => machine.mcNo === mcNo)?.mcType;
  const isRunning = (mcNo: string) => lines.some((line) => line.label === mcNo);
  const stops = changes.filter((change) => change.action === "close" && isRunning(change.mcNo));
  const counted: T[] = [];

  /** From when to the end of a shift a machine is free for the change; null when none is. */
  const freeFrom = (change: T, shift: Shift, begin: number): number | null => {
    const { capacityMin, mcTypeCapacityMin } = day.shifts[shift];
    const setting = lines.filter((line) => line.shifts[shift]);
    const limits: { most: number; set: number; applies: (mcNo: string) => boolean }[] = [{ most: machines.length, set: setting.length, applies: () => true }];
    const keys = Object.keys(mcTypeCapacityMin ?? {});
    const key = machineTypeKey(typeOf(change.mcNo), keys);
    if (key && capacityMin) {
      limits.push({
        most: machines.filter((machine) => [key, null].includes(machineTypeKey(machine.mcType, keys))).length,
        // Every line works the same minutes, so a type's share of them is its share of the lines.
        set: Math.round(setting.length * (mcTypeCapacityMin?.[key] ?? 0) / capacityMin),
        applies: (mcNo) => machineTypeKey(typeOf(mcNo), keys) === key,
      });
    }
    const runsAt = (list: readonly T[], minute: number, applies: (mcNo: string) => boolean) => list.filter((item) =>
      applies(item.mcNo) && workMinute(item.startTime) <= minute && minute < endOn(item.runUntil, clock)).length;
    const own = stops.filter((stop) => setting.some((line) => line.label === stop.mcNo));
    const isFree = (minute: number) => limits.every(({ most, set, applies }) =>
      set - runsAt(own, minute, applies) + runsAt(counted, minute, applies) < most);
    // The lines change only when another change starts, and an added machine runs to the end of the shift.
    const moments = [begin, ...[...own, ...counted].map((item) => workMinute(item.startTime))
      .filter((minute) => minute > begin && minute < endOn(shift, clock))].sort((a, b) => b - a);
    let from: number | null = null;
    for (const minute of moments) {
      if (!isFree(minute)) break;
      from = minute;
    }
    return from;
  };

  const cutToFree = (change: T): T | null => {
    const start = workMinute(change.startTime);
    const parts = SHIFTS
      .filter((shift) => lines.some((line) => line.shifts[shift]) && start < endOn(shift, clock) && (shift === "day" || change.runUntil === "night"))
      .map((shift) => {
        const begin = Math.max(start, SHIFT_START[shift]);
        return { shift, begin, from: freeFrom(change, shift, begin) };
      });
    if (parts.every((part) => part.from === part.begin)) return change;
    const first = parts.find((part) => part.from !== null);
    if (!first) return null;
    // One change is one stretch of hours: N/S follows only when a machine is free from its start.
    const night = parts.find((part) => part.shift === "night" && (part === first || part.from === part.begin));
    return { ...change, startTime: clockText(first.from!), runUntil: night ? "night" : "day" };
  };

  return changes.flatMap((change) => {
    if (change.action === "close" || isRunning(change.mcNo)) return [change];
    const cut = cutToFree(change);
    if (!cut) return [];
    counted.push(cut);
    return [cut];
  });
}

/** Whether a machine is free in all of an added machine's hours, on top of the date's other changes. */
export const isFreeFor = (
  draft: Change, day: CapacityDay | undefined, changes: readonly Change[], machines: readonly GateMachine[], clock?: ShiftClockOptions,
): boolean => countedChanges(day, [...changes, draft], machines, clock).includes(draft);

/** "All 4 Q-CURE machines" on a gate whose capacity is per type (AT-FVAC), else "All 5 machines". */
export function allMachinesText(day: CapacityDay | undefined, machines: readonly GateMachine[], mcType: string | null): string {
  const typed = mcType !== null && SHIFTS.some((shift) => day?.shifts[shift].mcTypeCapacityMin);
  const count = typed ? machines.filter((machine) => machine.mcType === mcType).length : machines.length;
  return `All ${count} ${typed ? `${mcType} ` : ""}machines`;
}

/** A date's capacity with its changes. A change of a line the setting no longer runs (or already runs) counts nothing. */
export const adjustDay = (day: CapacityDay, changes: readonly Change[], machines: readonly GateMachine[], clock?: ShiftClockOptions): CapacityDay =>
  withCounted(day, countedChanges(day, changes, machines, clock), machines, clock);

/** adjustDay for changes that countedChanges has already cut. */
function withCounted(day: CapacityDay, changes: readonly Change[], machines: readonly GateMachine[], clock?: ShiftClockOptions): CapacityDay {
  if (day.off || !changes.length) return day;
  const lines = activeLines(lineOptions(day, machines).options, null);
  const full = lineMinutes(lines);
  const added: Record<Shift, number> = { day: 0, night: 0 };
  // Only a machine with a known type changes the minutes of its type (AT-FVAC Q, P).
  const typeAdded: Record<Shift, Record<string, number>> = { day: {}, night: {} };
  const count = (shift: Shift, minutes: number, mcType: string | null | undefined) => {
    added[shift] += minutes;
    const key = Object.keys(day.shifts[shift].mcTypeCapacityMin ?? {}).find((type) => mcType?.trim().toUpperCase().startsWith(type.toUpperCase()));
    if (key) typeAdded[shift][key] = (typeAdded[shift][key] ?? 0) + minutes;
  };
  for (const change of changes) {
    const line = lines.find((item) => item.label === change.mcNo);
    if (change.action === "close") {
      if (!line) continue;
      const from = workMinute(change.startTime);
      for (const shift of SHIFTS) if (line.shifts[shift] && takes(change, shift, clock)) {
        count(shift, -shiftMinutesLeft(shift, from, full[shift], { ...clock?.shiftMeta?.[shift], schedule: clock?.schedule }), line.mcType);
      }
    } else if (!line) {
      const mcType = machines.find((machine) => machine.mcNo === change.mcNo)?.mcType ?? null;
      const opened = extraLine(change, full, null, mcType, clock);
      for (const shift of SHIFTS) count(shift, opened.shiftMin[shift] ?? 0, mcType);
    }
  }
  const adjust = (code: Shift) => {
    const shift = day.shifts[code];
    if (!shift.open || shift.capacityMin === null) return shift;
    return {
      ...shift,
      capacityMin: round2(Math.max(0, shift.capacityMin + added[code])),
      ...(shift.mcTypeCapacityMin ? { mcTypeCapacityMin: Object.fromEntries(Object.entries(shift.mcTypeCapacityMin)
        .map(([type, value]) => [type, round2(Math.max(0, value + (typeAdded[code][type] ?? 0)))])) } : {}),
    };
  };
  const shifts = { day: adjust("day"), night: adjust("night") };
  const open = SHIFTS.map((code) => shifts[code]).filter((shift) => shift.open);
  return {
    ...day,
    shifts,
    capacityMin: open.some((shift) => shift.capacityMin === null) ? null : round2(open.reduce((sum, shift) => sum + (shift.capacityMin ?? 0), 0)),
    ...(day.mcTypeCapacityMin ? { mcTypeCapacityMin: Object.fromEntries(Object.keys(day.mcTypeCapacityMin)
      .map((type) => [type, round2(open.reduce((sum, shift) => sum + (shift.mcTypeCapacityMin?.[type] ?? 0), 0))])) } : {}),
  };
}

/** The minutes one of a date's changes adds (or takes, below 0). Null when the date's capacity is unknown; 0 when the setting has the machine that way already. */
export function changeMinutes(
  day: CapacityDay | undefined, changes: readonly ExtraMachine[], change: ExtraMachine, machines: readonly GateMachine[], clock?: ShiftClockOptions,
): number | null {
  if (!day || day.off) return day ? 0 : null;
  const counted = countedChanges(day, changes, machines, clock);
  const all = withCounted(day, counted, machines, clock).capacityMin;
  // The others stay as they count now, so a stop and the machine added in its place each show their own minutes.
  const without = withCounted(day, counted.filter((item) => item.id !== change.id), machines, clock).capacityMin;
  return all === null || without === null ? null : round2(all - without);
}

/** Why no machine is added or stopped at a gate, whatever the date: its capacity counts people. Null at every other gate. */
export const peopleGateReason = (gate: string): string | null => MANPOWER_ONLY_GATES.has(gate) ? `${gate} counts people, not machines`
  : isMpGate(gate) ? `${gate} lines follow its MP groups. Set max lines or people in Capacity Configuration > Every day.` : null;

export const changeKey = (gate: string, date: string) => `${gate}|${date}`;

export function changesByDay(changes: readonly ExtraMachine[]): Map<string, ExtraMachine[]> {
  const days = new Map<string, ExtraMachine[]>();
  for (const change of changes) {
    const key = changeKey(change.gate, change.date);
    days.set(key, [...(days.get(key) ?? []), change]);
  }
  return days;
}

/** What a tile of the By date calendar says about a date's changes, and the full lines behind it. */
export interface DateChanges { marks: { text: string; action: ExtraMachine["action"] | null }[]; details: string[] }

/** The changes on a date that run in the chosen shifts. A tile names up to two of one gate; more, or several gates, are counted. */
export function changesOnDate(
  changes: readonly ExtraMachine[], gates: readonly string[], shifts: readonly Shift[], date: string, clockOf: (gate: string) => ShiftClockOptions | undefined = () => undefined,
): DateChanges | null {
  const list = changes.filter((change) => change.date === date && gates.includes(change.gate) && shifts.some((shift) => takes(change, shift, clockOf(change.gate))));
  if (!list.length) return null;
  const several = gates.length > 1;
  return {
    marks: several || list.length > 2 ? [{ text: `${list.length} change${list.length === 1 ? "" : "s"}`, action: null }]
      : list.map(({ mcNo, action }) => ({ text: `${mcNo} ${CHANGE_DONE[action]}`, action })),
    details: list.map((change) => `${several ? `${change.gate}: ` : ""}${changeText(change, clockOf(change.gate))} by ${change.openedBy}`),
  };
}

const machinesOf = <T extends GateMachine & { gate: string }>(machines: readonly T[], gate: string) => machines.filter((machine) => machine.gate === gate);

/**
 * The board's data with every date's changes in its capacity. The Required view keeps the capacity
 * without them, as it does without OT: they are how the plan is made to fit, not what was required.
 */
export function withCapacityChanges<T extends Pick<LevelingData, "capacity" | "capacityByGroup" | "requiredCapacity">>(
  data: T, changes: readonly ExtraMachine[], machines: readonly (GateMachine & { gate: string })[],
): T {
  if (!changes.length) return data;
  const byDay = changesByDay(changes);
  const adjustGrid = (grid: LevelingData["capacity"]): LevelingData["capacity"] => {
    const next = { ...grid };
    for (const dayChanges of byDay.values()) {
      const { gate, date } = dayChanges[0];
      const day = grid[gate]?.[date];
      if (!day || day.off) continue;
      const clock = shiftClockOf(gate, day, data.requiredCapacity?.[gate]?.[date]);
      next[gate] = { ...next[gate], [date]: {
        ...adjustDay(day, dayChanges, machinesOf(machines, gate), clock),
        machineChanges: dayChanges.map((change) => ({ ...change, text: changeText(change, clock) })),
      } };
    }
    return next;
  };
  const capacity = adjustGrid(data.capacity);
  return {
    ...data,
    capacity,
    ...(data.capacityByGroup ? { capacityByGroup: Object.fromEntries(Object.entries(data.capacityByGroup)
      .map(([group, grid]) => [group, grid === data.capacity ? capacity : adjustGrid(grid)])) as LevelingData["capacityByGroup"] } : {}),
  };
}

/** One gate and date of the load grid with the given changes, as Gate Load by Day shows it. `data` is the board without changes. */
export function cellWithChanges(
  data: LevelingData, lots: LotItem[], gate: string, date: string,
  changes: readonly ExtraMachine[], machines: readonly (GateMachine & { gate: string })[],
): GateCell | null {
  const board = { ...data, days: data.days.filter((day) => day.date === date), gates: data.gates.filter((item) => item.gate === gate) };
  return buildGrid(withCapacityChanges(board, changes, machines), lots)[0]?.gates[gate] ?? null;
}

export interface DayAdjustment {
  open: MachineChoice[];
  close: MachineChoice[];
  runs: Record<Shift, boolean>;
  /** False when a running line has no machine name, so an added machine might already be running. */
  named: boolean;
  /** Why machines are missing from `open`: all of them (or of a type) already run. */
  full: string | null;
}

/** What can be added and stopped on a date. `day` is the capacity setting's day, without changes; `now` is the factory minute today. */
export function dayAdjustment(
  day: CapacityDay | undefined, changes: readonly ExtraMachine[], machines: readonly GateMachine[], clock?: ShiftClockOptions, now: number | null = null,
): DayAdjustment {
  const options = lineOptions(day, machines).options;
  const base = activeLines(options, null);
  const full = lineMinutes(base);
  const opened = changes.filter((change) => change.action === "open" && !base.some((line) => line.label === change.mcNo))
    .map((change) => extraLine(change, full, SHIFT_START.day, machines.find((machine) => machine.mcNo === change.mcNo)?.mcType ?? null, clock));
  const running = base.map((line) => ({ ...line, stop: changes.find((change) => change.action === "close" && change.mcNo === line.label) }));
  const runs = { day: full.day > 0, night: full.night > 0 };
  const choices = machineChoices(options, [...running, ...opened], machines.length > 0);
  // Only a machine that is free at some time still to come can be added.
  const startTime = startChoices(now, runs, { schedule: clock?.schedule, otOn: otOf(clock) })[0]?.value ?? clockText(SHIFT_START.day);
  const open = choices.open.filter(({ mcNo }) =>
    countedChanges(day, [...changes, { mcNo, action: "open", startTime, runUntil: "night" } as Change], machines, clock).some((change) => change.action === "open" && change.mcNo === mcNo));
  const gone = [...new Set(choices.open.filter((choice) => !open.includes(choice)).map((choice) => choice.mcType))];
  const reasons = !base.length || !machines.length ? []
    : !open.length && (gone.length || !running.some((line) => line.stop)) ? [allMachinesText(day, machines, null)]
    : gone.map((mcType) => allMachinesText(day, machines, mcType));
  return {
    open, close: choices.close, runs,
    named: base.every((line) => line.mcNo),
    full: reasons.length ? `${reasons.join(" and ")} already run on this date.` : null,
  };
}

export interface LineCount { shift: Shift; before: number; after: number }

/** How many lines run when a change starts, in each shift its hours cover: with the changes before it and after it. */
export function lineCounts(
  day: CapacityDay | undefined, hours: Pick<ExtraDraft, "startTime" | "runUntil">,
  before: readonly Change[], after: readonly Change[], machines: readonly GateMachine[], clock?: ShiftClockOptions,
): LineCount[] {
  if (!day || day.off) return [];
  const [was, will] = [before, after].map((changes) => countedChanges(day, changes, machines, clock));
  const lines = activeLines(lineOptions(day, machines).options, null);
  const start = workMinute(hours.startTime);
  const runsAt = (change: Change, minute: number) => workMinute(change.startTime) <= minute && minute < endOn(change.runUntil, clock);
  const count = (shift: Shift, minute: number, changes: readonly Change[]) => {
    const active = changes.filter((change) => runsAt(change, minute));
    return lines.filter((line) => line.shifts[shift] && !active.some((change) => change.action === "close" && change.mcNo === line.label)).length
      + active.filter((change) => change.action === "open" && !lines.some((line) => line.label === change.mcNo)).length;
  };
  return SHIFTS
    .filter((shift) => lines.some((line) => line.shifts[shift]) && start < endOn(shift, clock) && (shift === "day" || hours.runUntil === "night"))
    .map((shift) => {
      const minute = Math.max(start, SHIFT_START[shift]);
      return { shift, before: count(shift, minute, was), after: count(shift, minute, will) };
    });
}

/** "From 6 to 7 lines", or "D/S 6 to 7, N/S 5 to 6 lines" when the shifts differ. */
export function lineCountText(counts: readonly LineCount[]): string {
  if (!counts.length) return "";
  const text = ({ before, after }: LineCount) => (before === after ? String(after) : `${before} to ${after}`);
  const [first] = counts;
  const lines = counts[counts.length - 1].after === 1 ? "line" : "lines";
  if (counts.every((item) => text(item) === text(first))) return `${first.before === first.after ? "" : "From "}${text(first)} ${lines}`;
  return `${counts.map((item) => `${item.shift === "day" ? "D/S" : "N/S"} ${text(item)}`).join(", ")} ${lines}`;
}
