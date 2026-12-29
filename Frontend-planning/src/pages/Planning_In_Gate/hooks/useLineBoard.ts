import { useCallback, useMemo } from "react";
import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { countedChanges } from "../../Capacity_Leveling/utils/capacityChanges";
import type { CapacityMachine } from "../../Capacity_Leveling/utils/mcNos";
import {
  allocateOnLines, closeLines, extraLine, lineMinutes, movedBetween, movedLots, openExtraLines,
  minutesAfter, otOf, shiftClockOf, shiftEndMinute, shiftScheduleOf, stopLine, workMinute,
  type ExtraDraft, type ExtraLine, type ExtraMachine, type StoppableLine,
} from "../utils/extraLines";
import { applyPins, describeMove, dropPin, pinBlocked, type DropPlace, type LotPin, type PinShift } from "../utils/lotPins";
import { buildMpBoard } from "../utils/mpBoard";
import {
  activeLines, boardColumns, boardShiftOf, lineOptions, placeLots,
  type LineOption,
} from "../utils/lineBoard";

interface Options {
  gate: string;
  date: string;
  /** Lots still waiting at the gate, in queue order. */
  lots: readonly LotItem[];
  /** The day's capacity: today only the time left in each shift, otherwise the full shifts. */
  capacity?: CapacityDay;
  /** The same day with full shifts, for the minutes one line works. */
  fullCapacity?: CapacityDay;
  /** Every loaded day of the gate, for the minutes a line has until a lot's Must out. */
  gateDays?: Readonly<Record<string, CapacityDay>>;
  /** The same day without OT (requiredCapacity), used as fallback to split Normal vs OT when needed. */
  requiredCapacity?: CapacityDay;
  machines: readonly CapacityMachine[];
  /** The plan's shift of each lot (allocateBoardShifts). */
  allocations: ReadonlyMap<string, BoardShiftAllocation>;
  /** Machines added or stopped during the shift on this day, every gate. */
  extras: readonly ExtraMachine[];
  /** The factory minute now when the board shows today, the day's start on a later date with changes, else null. */
  now: number | null;
  /** Cards the plan puts in N/S by hand; they never move to D/S. */
  nightCardIds: ReadonlySet<string>;
  /** Lots a planner put on a line by hand. */
  pins: readonly LotPin[];
  /** Every card planned on the day in queue order, finished ones too. */
  dayIds: readonly string[];
}

/** A line of the board; `extra` when it was added during the shift, `stop` when it was stopped. */
export type BoardLineOption = LineOption & Partial<Pick<ExtraLine, "extra">> & Pick<StoppableLine, "stop">;

/** The minutes a line works today, both shifts. */
const minutesOf = (line: LineOption) => (line.shiftMin.day ?? 0) + (line.shiftMin.night ?? 0);

/**
 * The gate's lines for the day and the lots placed on them, in the queue's shifts and order, plus the
 * machines added or stopped during the shift. Shared by the summary card and the Lines table below it,
 * so both show the same numbers.
 */
export function useLineBoard({ gate, date, lots, capacity, fullCapacity, gateDays, requiredCapacity, machines, allocations, extras, now, nightCardIds, pins, dayIds }: Options) {
  const schedule = shiftScheduleOf(gate);
  const clock = useMemo(() => shiftClockOf(gate, fullCapacity, requiredCapacity), [gate, fullCapacity, requiredCapacity]);
  const otOn = useMemo(() => otOf(clock), [clock]);
  const gateMachines = useMemo(() => machines.filter((machine) => machine.gate === gate), [machines, gate]);
  const setup = useMemo(() => lineOptions(capacity, gateMachines), [capacity, gateMachines]);
  const baseLines = useMemo(() => activeLines(setup.options, null), [setup.options]);
  const full = useMemo(() => lineMinutes(lineOptions(fullCapacity).options), [fullCapacity]);
  const untilMustOut = useMemo(() => minutesAfter(gateDays, date), [gateDays, date]);
  // Today the lots share the time the given lines have left; another day keeps the plan's allocation.
  const share = useCallback((lines: readonly LineOption[]): ReadonlyMap<string, BoardShiftAllocation> => (now === null || !capacity || !lines.length ? allocations
    : new Map([...allocations, ...allocateOnLines(lots, lines, capacity, gate, date, nightCardIds)])),
  [now, capacity, allocations, lots, gate, date, nightCardIds]);
  const baseShifts = useMemo(() => share(baseLines), [share, baseLines]);
  const placements = useMemo(
    () => placeLots(lots, baseLines, (lot) => boardShiftOf(baseShifts.get(lot.id)), { minutesAfter: untilMustOut }),
    [lots, baseLines, baseShifts, untilMustOut],
  );

  const withChanges = useCallback((made: readonly (ExtraDraft & Partial<ExtraMachine>)[]) => {
    const changes = countedChanges(fullCapacity, made, gateMachines, clock);
    // Closed first: the queue shares the time that is left again, then the opened lines take what waits.
    const stops = now === null ? [] : changes.filter((change) =>
      change.action === "close" && now < shiftEndMinute(change.runUntil, otOn[change.runUntil], schedule));
    const running: StoppableLine[] = baseLines.map((line) => {
      const stop = stops.find((item) => item.mcNo === line.label);
      return stop && now !== null ? stopLine(line, stop, full, now, clock) : line;
    });
    const closing = running.some((line) => line.stop);
    const shifts = closing ? share(running) : baseShifts;
    const settled = closing ? closeLines(placements, running, (lot) => boardShiftOf(shifts.get(lot.id)), { minutesAfter: untilMustOut, ...clock }) : placements;
    const opened = changes
      .filter((change) => change.action !== "close")
      // The capacity setting may have opened the same machine since.
      .filter((draft) => !baseLines.some((line) => line.label === draft.mcNo))
      .map((draft) => extraLine(draft, full, now, gateMachines.find((machine) => machine.mcNo === draft.mcNo)?.mcType ?? null, clock))
      .filter((line) => line.shifts.day || line.shifts.night);
    const keepNight = (lot: LotItem) => nightCardIds.has(lot.id) || (lot.sourceIds ?? []).some((id) => nightCardIds.has(id));
    const system = opened.length ? openExtraLines(settled, running, opened, keepNight, clock) : settled;
    const lines: BoardLineOption[] = [...running, ...opened];
    // Last: the lots placed by hand, over what the board worked out for every lot.
    const board = applyPins(system, lines, pins, dayIds, { now, clock });
    return { opened, lines, system, ...board, over: board.placed.filter((item) => item.shift === "over").length };
  }, [baseLines, full, fullCapacity, now, share, baseShifts, gateMachines, nightCardIds, placements, untilMustOut, otOn, schedule, clock, pins, dayIds]);

  const gateExtras = useMemo(() => extras.filter((extra) => extra.gate === gate), [extras, gate]);
  const board = useMemo(() => withChanges(gateExtras), [withChanges, gateExtras]);
  const columns = useMemo(() => boardColumns(board.lines, board.placed), [board]);
  // The lots an added or stopped machine moved; one placed by hand says so itself.
  const moved = useMemo(
    () => new Map([...movedLots(placements, board.system)].filter(([id]) => !board.pinned.has(id))),
    [placements, board.system, board.pinned],
  );
  const overBefore = useMemo(
    () => applyPins(placements, baseLines, pins, dayIds, { now, clock }).placed.filter((item) => item.shift === "over").length,
    [placements, baseLines, pins, dayIds, now, clock],
  );
  const placed = useMemo(() => columns.flatMap((column) => column.lots), [columns]);
  // AT-FIN: lines belong to MP groups and are never added or stopped here (utils/mpBoard.ts).
  const mp = useMemo(() => buildMpBoard(gate, date, lots, capacity, nightCardIds), [gate, date, lots, capacity, nightCardIds]);
  const mpPlaced = useMemo(() => (mp ? [...mp.columns.flatMap((column) => column.lots), ...mp.over.map((part) => part.item), ...mp.other.map((part) => part.item)] : null), [mp]);

  // An unnamed line may be any of the gate's machines, so which ones are off is known only when all have names.
  const named = baseLines.every((line) => line.mcNo);
  const { lines } = board;
  const closed = useMemo(
    () => setup.options.filter((option) => !option.open && !lines.some((line) => line.mcNo === option.mcNo)),
    [setup.options, lines],
  );
  /** The board as it would be with one more change, for the dialog. */
  const preview = useCallback((draft: ExtraDraft) => {
    const next = withChanges([...gateExtras, draft]);
    if (draft.action === "close") {
      const index = board.lines.findIndex((line) => !line.extra && line.label === draft.mcNo);
      if (index < 0) return null;
      return {
        minutes: minutesOf(board.lines[index]) - minutesOf(next.lines[index]),
        fullMinutes: minutesOf(board.lines[index]),
        lots: movedLots(board.placed, next.placed).size,
        over: next.over,
      };
    }
    const own = next.lines.findIndex((line) => line.extra && line.label === draft.mcNo);
    if (own < 0) return null;
    const line = next.lines[own];
    return {
      minutes: minutesOf(line),
      fullMinutes: (line.shifts.day ? full.day : 0) + (line.shifts.night ? full.night : 0),
      lots: next.placed.filter((item) => item.line === own).length,
      over: next.over,
    };
  }, [withChanges, gateExtras, board, full]);
  /** The board without one stored change, for the card that asks before taking it back. */
  const previewUndo = useCallback((id: string) => {
    const line = board.lines.find((item) => (item.extra ?? item.stop)?.id === id);
    if (!line) return null;
    const next = withChanges(gateExtras.filter((extra) => extra.id !== id));
    const after = next.lines.find((item) => item.key === line.key);
    return {
      change: (line.extra ?? line.stop)!,
      minutes: Math.abs((after ? minutesOf(after) : 0) - minutesOf(line)),
      lots: movedBetween(board.placed, board.lines, next.placed, next.lines).size,
      over: next.over,
    };
  }, [withChanges, gateExtras, board]);
  const lineIndex = useCallback((key: string) => board.lines.findIndex((line) => line.key === key), [board.lines]);
  /** Why a lot cannot be put on a line and shift by hand; null when it can, however full the line is. */
  const placeBlocked = useCallback((lot: LotItem, lineKey: string, shift: PinShift) =>
    pinBlocked(lot, lineIndex(lineKey), shift, board.lines, { now, clock }), [lineIndex, board.lines, now, clock]);
  /** What a drop does and the pins after it, or null when the lot cannot go there or already stands there. */
  const previewDrop = useCallback((lotId: string, lineKey: string, shift: PinShift, target?: DropPlace["target"]) => {
    const line = lineIndex(lineKey);
    const lot = board.placed.find((item) => item.lot.id === lotId)?.lot;
    if (!lot || pinBlocked(lot, line, shift, board.lines, { now, clock })) return null;
    const next = dropPin(pins, board, board.lines, lotId, { line, shift, target });
    if (!next) return null;
    const { placed: after } = applyPins(board.system, board.lines, next, dayIds, { now, clock });
    const move = describeMove(columns, boardColumns(board.lines, after), lotId);
    return move && { ...move, pins: next };
  }, [lineIndex, board, columns, pins, dayIds, now, clock]);
  // Stopped lines of the capacity setting, and those of them that are stopped at this moment.
  const stopped = useMemo(() => lines.filter((line) => line.stop), [lines]);
  const stoppedNow = stopped.filter((line) => now !== null && workMinute(line.stop!.startTime) <= now).length;

  if (mp && mpPlaced) {
    return {
      mp, setup, lines: mp.columns as BoardLineOption[], columns: mp.columns as typeof columns, placed: mpPlaced, capacity,
      moved: new Map() as typeof moved, named, preview, previewUndo, now, closed: [] as typeof closed,
      lineTotal: baseLines.length, opened: [] as typeof board.opened, stopped: [] as typeof stopped, running: mp.columns.length,
      baseLines, over: mp.over.length, overBefore: mp.over.length, runs: { day: full.day > 0, night: full.night > 0 },
      schedule, otOn, clock, pinned: new Set() as typeof board.pinned, lost: new Map() as typeof board.lost, placeBlocked, previewDrop,
    };
  }
  return {
    mp: null, setup, lines, columns, placed, capacity, moved, named, preview, previewUndo, now,
    closed: named ? closed : [],
    lineTotal: Math.max(lines.length, named ? setup.options.length : gateMachines.length),
    opened: board.opened,
    stopped,
    running: lines.length - stoppedNow,
    baseLines,
    over: board.over,
    overBefore,
    runs: { day: full.day > 0, night: full.night > 0 },
    schedule,
    otOn,
    clock,
    pinned: board.pinned,
    lost: board.lost,
    placeBlocked,
    previewDrop,
  };
}

export type LineBoardData = ReturnType<typeof useLineBoard>;
