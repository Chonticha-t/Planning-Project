import type { LotItem } from "../../Capacity_Leveling/types";
import { shiftLoad, type BoardColumn, type BoardShift, type LineOption, type LotPlacement } from "./lineBoard.ts";
import { isShiftEnded, otOf, stopTakes, type ShiftClockOptions, type StoppableLine } from "./extraLines.ts";

/*
 * Lots a planner put on a line by hand. A pinned lot stays on its line and shift, also when that takes
 * the line past its minutes: the board only shows how far over it is, because the shop floor may finish
 * sooner. Every other lot stays where the board places it, as if nothing had been moved.
 */

export type PinShift = "day" | "night";

/** One lot placed by hand on a gate and date. */
export interface LotPin {
  cardId: string;
  /** The line's label: the machine (mc_no), or "Line 3" on a line without a name. */
  line: string;
  shift: PinShift;
  /**
   * Its place in the line: right after this card of the day's queue (null: before every card). The card
   * only marks a place in the queue, so it may be finished, or on another line, by now. Pins after the
   * same card run in the order of the list.
   */
  after: string | null;
}

export type PinPlace = Pick<LotPin, "line" | "shift">;

/** A lot placed by hand, moved on, or given back (`to` null) by one save. */
export interface PinChange {
  cardId: string;
  lotId: string;
  product: string;
  from: PinPlace | null;
  to: PinPlace | null;
}

const SHIFT_CODE: Record<PinShift, string> = { day: "D/S", night: "N/S" };
export const pinPlaceText = ({ line, shift }: PinPlace): string => `${line} ${SHIFT_CODE[shift]}`;

/** What the board knows about the day when it says whether a line runs. */
export interface PinClock {
  /** The factory minute now on today's board; null on another date. */
  now: number | null;
  clock?: ShiftClockOptions;
}

/** Why the line takes no lot in the shift; null when it runs. */
function lineClosed(line: StoppableLine, shift: PinShift, { now, clock }: PinClock): string | null {
  const otOn = otOf(clock)[shift];
  if (isShiftEnded(shift, now, otOn, clock?.schedule)) return `${SHIFT_CODE[shift]} has ended.`;
  if (stopTakes(line.stop, shift, { otOn, schedule: clock?.schedule })) return `${line.label} is stopped in ${SHIFT_CODE[shift]}.`;
  return line.shifts[shift] ? null : `${line.label} does not run in ${SHIFT_CODE[shift]}.`;
}

/**
 * Why a lot cannot be put on a line, or null when it can. Being full is never a reason. What is left is
 * what the machine cannot do: a shift it does not run, another machine type (Q, P on AT-FVAC), and a
 * product fixed to other machines while one of those runs in the shift.
 */
export function pinBlocked(lot: LotItem, line: number, shift: PinShift, lines: readonly StoppableLine[], day: PinClock): string | null {
  const target = lines[line];
  if (!target) return "This line is no longer on the board.";
  if (lot.kind && lot.kind !== "lot") return "Only a lot with a lot number can be placed on a line.";
  const closed = lineClosed(target, shift, day);
  if (closed) return closed;
  const type = lot.mcType?.trim().toUpperCase();
  const lineType = target.mcType?.trim();
  if (type && lineType && !lineType.toUpperCase().startsWith(type)) {
    return `${lot.label} runs only on ${type} machines; ${target.label} is ${lineType}.`;
  }
  const fixed = (lot.fixedMcNos ?? []).filter(Boolean);
  // A line without a machine name may be the fixed machine.
  if (fixed.length && target.mcNo && !fixed.includes(target.mcNo)
    && lines.some((other) => other.mcNo && fixed.includes(other.mcNo) && !lineClosed(other, shift, day))) {
    return `${lot.label} is fixed to ${fixed.join(", ")}.`;
  }
  return null;
}

/** Where every card stands in the day's queue, finished ones too. */
const ranksOf = (dayIds: readonly string[]) => new Map(dayIds.map((id, index) => [id, index]));

export interface PinnedBoard {
  placed: LotPlacement[];
  /** Lots now standing where a person put them. */
  pinned: ReadonlySet<string>;
  /** Pinned lots whose line cannot take them now, with why: the board places them itself. */
  lost: ReadonlyMap<string, string>;
}

/**
 * The board's own places with the pinned lots put where the planner put them. The board counts a pinned
 * lot at the place it would have given it, so no other lot moves because of a pin.
 */
export function applyPins(
  placements: readonly LotPlacement[],
  lines: readonly StoppableLine[],
  pins: readonly LotPin[],
  dayIds: readonly string[],
  day: PinClock,
): PinnedBoard {
  const pinned = new Set<string>();
  const lost = new Map<string, string>();
  if (!pins.length) return { placed: [...placements], pinned, lost };
  const ranks = ranksOf(dayIds);
  const byCard = new Map(pins.map((pin, index) => [pin.cardId, { pin, index }]));
  const placed = placements.map((item): LotPlacement => {
    const order = ranks.get(item.lot.id) ?? dayIds.length + item.order;
    const found = byCard.get(item.lot.id);
    if (!found) return { ...item, order };
    const { pin, index } = found;
    const line = lines.findIndex((option) => option.label === pin.line);
    // The line is an order to the shop floor: a lot not finished when D/S ends goes on there in N/S.
    const shift = isShiftEnded(pin.shift, day.now, otOf(day.clock)[pin.shift], day.clock?.schedule) ? "night" : pin.shift;
    const blocked = line < 0 ? `${pin.line} does not run on this date.` : pinBlocked(item.lot, line, shift, lines, day);
    if (blocked) {
      lost.set(item.lot.id, blocked);
      return { ...item, order };
    }
    pinned.add(item.lot.id);
    const fixed = (item.lot.fixedMcNos ?? []).filter(Boolean);
    const mcNo = lines[line].mcNo;
    // A card that left the day's queue marks no place: the lot goes to the end of the line.
    const after = pin.after === null ? -1 : ranks.get(pin.after) ?? dayIds.length + placements.length;
    return { ...item, line, shift, order: after + (index + 1) / (pins.length + 1),
      fixedNotOpen: Boolean(fixed.length && mcNo && !fixed.includes(mcNo)) };
  });
  return { placed, pinned, lost };
}

/** The lots of one line and shift, in the order they run. */
const inLine = (placements: readonly LotPlacement[], line: number, shift: PinShift) =>
  placements.filter((item) => item.line === line && item.shift === shift).sort((a, b) => a.order - b.order);

/** Where a lot was dropped: before or after a lot of the line, else at the end of it. */
export interface DropPlace {
  line: number;
  shift: PinShift;
  target?: { lotId: string; position: "before" | "after" };
}

/**
 * The pins after a lot is dropped, or null when it already stands there. Only the dropped lot gets a pin;
 * `board` is what the planner sees, so the lot lands between the two lots it was dropped between.
 */
export function dropPin(pins: readonly LotPin[], board: PinnedBoard, lines: readonly StoppableLine[], lotId: string, place: DropPlace): LotPin[] | null {
  const line = lines[place.line];
  if (!line || !board.placed.some((item) => item.lot.id === lotId)) return null;
  const now = inLine(board.placed, place.line, place.shift).map((item) => item.lot.id);
  const others = now.filter((id) => id !== lotId);
  const at = place.target ? others.indexOf(place.target.lotId) : -1;
  const index = at < 0 ? others.length : at + (place.target!.position === "after" ? 1 : 0);
  if (now.indexOf(lotId) === index) return null;
  const rest = pins.filter((pin) => pin.cardId !== lotId);
  const before = others[index - 1] ?? null;
  const leader = before !== null && board.pinned.has(before) ? rest.findIndex((pin) => pin.cardId === before) : -1;
  const pin: LotPin = { cardId: lotId, line: line.label, shift: place.shift, after: leader >= 0 ? rest[leader].after : before };
  // After a pinned lot it follows that lot; after any other it comes before the pins already there.
  rest.splice(leader + 1, 0, pin);
  return rest;
}

/** One end of a move: where the lot runs, and that line's shift before and after (null: over capacity or no load). */
export interface MoveEnd {
  label: string;
  shift: BoardShift;
  /** 1 for the first lot of the line's shift. */
  place: number;
  was: ReturnType<typeof shiftLoad> | null;
  is: ReturnType<typeof shiftLoad> | null;
}

export interface LotMove {
  lot: LotItem;
  from: MoveEnd;
  to: MoveEnd;
}

type Columns = readonly BoardColumn<LineOption>[];

/** What a move does, for the dialog that asks before it: the board's columns without and with it. */
export function describeMove(before: Columns, after: Columns, lotId: string): LotMove | null {
  const find = (columns: Columns) => {
    for (const [line, { plan }] of columns.entries()) {
      for (const shift of ["day", "night", "over", "other"] as const) {
        const slices = shift === "day" || shift === "night" ? plan[shift].slices : plan[shift];
        const index = slices.findIndex((part) => part.item.lot.id === lotId);
        if (index >= 0) return { line, shift, index, lot: slices[index].item.lot };
      }
    }
    return null;
  };
  const [from, to] = [find(before), find(after)];
  if (!from || !to) return null;
  const end = ({ line, shift, index }: typeof from): MoveEnd => {
    const load = (columns: Columns) => (shift === "day" || shift === "night" ? shiftLoad(columns[line].plan[shift]) : null);
    return { label: before[line].label, shift, place: index + 1, was: load(before), is: load(after) };
  };
  return { lot: from.lot, from: end(from), to: end(to) };
}

export const removePin = (pins: readonly LotPin[], lotId: string): LotPin[] => pins.filter((pin) => pin.cardId !== lotId);

/** The pins of cards still planned on the day; the others left with their card. */
export const pinsOnDay = (pins: readonly LotPin[], dayIds: readonly string[]): LotPin[] => {
  const ids = new Set(dayIds);
  return pins.filter((pin) => ids.has(pin.cardId));
};

export const samePins = (a: readonly LotPin[], b: readonly LotPin[]): boolean => {
  if (a.length !== b.length) return false;
  const key = (pin: LotPin) => JSON.stringify([pin.cardId, pin.line, pin.shift, pin.after]);
  return a.every((pin, index) => key(pin) === key(b[index]));
};

/** Moves not saved yet, with the saved list of the day they were made on. */
export interface PinDraft {
  base: readonly LotPin[];
  pins: readonly LotPin[];
}

const samePlace = (a: LotPin | undefined, b: LotPin | undefined): boolean =>
  a === b || Boolean(a && b && a.line === b.line && a.shift === b.shift && a.after === b.after);

const pinOf = (pins: readonly LotPin[], cardId: string) => pins.find((pin) => pin.cardId === cardId);

/** The cards a draft placed, moved or gave back, or put before another pin of the same place. */
function changedCards({ base, pins }: PinDraft): Set<string> {
  const changed = new Set([...base, ...pins].map((pin) => pin.cardId).filter((id) => !samePlace(pinOf(base, id), pinOf(pins, id))));
  const [was, is] = [base, pins].map((list) => list.map((pin) => pin.cardId).filter((id) => !changed.has(id)));
  is.forEach((id, index) => { if (is[index - 1] !== was[was.indexOf(id) - 1]) changed.add(id); });
  return changed;
}

/**
 * A draft laid over what another planner saved meanwhile: the lots this planner changed stand where the draft
 * has them, every other lot where the saved list has it. `clashes` are the lots both changed, with the saved
 * place that saving the draft would replace (null: given back to the board).
 */
export function mergePins(draft: PinDraft, saved: readonly LotPin[]): { pins: readonly LotPin[]; clashes: { cardId: string; place: PinPlace | null }[] } {
  if (samePins(draft.base, saved)) return { pins: draft.pins, clashes: [] };
  const changed = changedCards(draft);
  const pins = saved.filter((pin) => !changed.has(pin.cardId));
  draft.pins.forEach((pin, index) => {
    if (!changed.has(pin.cardId)) return;
    // Behind the pin it follows in the draft, so lots put one after the other keep that order.
    const leader = draft.pins.slice(0, index).reverse().find((other) => pinOf(pins, other.cardId));
    pins.splice(leader ? pins.findIndex((other) => other.cardId === leader.cardId) + 1 : 0, 0, pin);
  });
  const clashes = [...changed].flatMap((cardId) => {
    const theirs = pinOf(saved, cardId);
    if (samePlace(theirs, pinOf(draft.base, cardId)) || samePlace(theirs, pinOf(draft.pins, cardId))) return [];
    return [{ cardId, place: theirs ? { line: theirs.line, shift: theirs.shift } : null }];
  });
  return { pins, clashes };
}

/** What changed between two lists of pins, for the Not saved yet part of the history. */
export function pinChanges(before: readonly LotPin[], after: readonly LotPin[], lots: readonly LotItem[]): PinChange[] {
  const was = new Map(before.map((pin) => [pin.cardId, pin]));
  const is = new Map(after.map((pin) => [pin.cardId, pin]));
  const cards = new Map(lots.map((lot) => [lot.id, lot]));
  const place = (pin: LotPin | undefined): PinPlace | null => (pin ? { line: pin.line, shift: pin.shift } : null);
  return [...new Set([...is.keys(), ...was.keys()])].flatMap((cardId) => {
    const from = was.get(cardId);
    const to = is.get(cardId);
    if (from && to && from.line === to.line && from.shift === to.shift && from.after === to.after) return [];
    const lot = cards.get(cardId);
    return [{ cardId, lotId: lot?.label ?? "No lot ID", product: lot?.product ?? "", from: place(from), to: place(to) }];
  });
}

/** "to W-42-22 D/S", "W-42-24 N/S to W-42-22 D/S" or "given back to the board". */
export const pinChangeText = ({ from, to }: PinChange): string => {
  if (!to) return `given back, was on ${from ? pinPlaceText(from) : "a line"}`;
  if (!from) return `to ${pinPlaceText(to)}`;
  return pinPlaceText(from) === pinPlaceText(to) ? `new place on ${pinPlaceText(to)}` : `${pinPlaceText(from)} to ${pinPlaceText(to)}`;
};
