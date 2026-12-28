import dayjs from "dayjs";
import type { LineBoardData } from "../hooks/useLineBoard";
import { changeText, startChoices, type ExtraDraft, type ExtraMachine, type ShiftClockOptions, type UndoneChange } from "./extraLines.ts";

/* The words of the Adjust capacity dialogs: which day, and what a change does in Planning In Gate. */

/** What a page adds to the dialogs' summary; the lines and the capacity are worked out there. */
export interface ChangeEffect {
  /** "36% to 34%": the date's load, where the page knows it. */
  load?: string;
  loadAlert?: boolean;
  /** What happens to the lots. */
  lots: string;
  lotsAlert?: boolean;
  /** The other page that shows the change. */
  otherPage: "Planning In Gate" | "Planning Leveling";
  notice?: string;
}

/** "Today 28/12" or "Tue 29/12". */
export const dayText = (date: string, today: string) => `${date === today ? "Today" : dayjs(date).format("ddd")} ${dayjs(date).format("DD/MM")}`;

/** "Line 7 added 12:50–20:00, undone by Anna at 13:05". */
export const undoneText = (change: UndoneChange, clock?: ShiftClockOptions, now: string | Date = new Date()): string => {
  const at = dayjs(change.undoneAt);
  return `${changeText(change, clock)}, undone by ${change.undoneBy} ${at.isSame(now, "day") ? `at ${at.format("HH:mm")}` : at.format("DD/MM HH:mm")}`;
};

/**
 * What is worth saying about undone changes: where a machine went and who took it back. So each machine
 * of a date only once, the last time, and not at all when it is added or stopped again. `undone` has the
 * latest first.
 */
export function latestUndone(undone: readonly UndoneChange[], machines: readonly ExtraMachine[]): UndoneChange[] {
  const keyOf = ({ gate, date, mcNo }: ExtraMachine) => `${gate}|${date}|${mcNo}`;
  const told = new Set(machines.map(keyOf));
  return undone.filter((change) => {
    const key = keyOf(change);
    if (told.has(key)) return false;
    told.add(key);
    return true;
  });
}

const count = (lots: number) => `${lots} lot${lots === 1 ? "" : "s"}`;
const overText = (before: number, after: number) => (before === after ? "" : ` Over capacity: from ${before} to ${count(after)}.`);
const movedText = (lots: number) => (lots ? `${count(lots)} move${lots === 1 ? "s" : ""} to another line or shift.` : "No lot moves.");

/** On Planning In Gate, which has the queue. `now` is null on a later date. */
export function boardChangeEffect(board: Pick<LineBoardData, "preview" | "over" | "runs" | "placed" | "schedule" | "otOn">, gate: string, draft: ExtraDraft, now: number | null): ChangeEffect | null {
  const effect = board.preview(draft);
  if (!effect) return null;
  const over = overText(board.over, effect.over);
  const shared = { lotsAlert: effect.over > board.over, otherPage: "Planning Leveling" as const };
  if (draft.action === "close") return { ...shared, lots: `${movedText(effect.lots)}${over}` };
  if (effect.lots > 0) return { ...shared, lots: `${draft.mcNo} takes ${count(effect.lots)}.${over}` };
  // Only what can still be done: a start at the first time offered cannot be earlier.
  const advice = [draft.startTime !== startChoices(now, board.runs, board)[0]?.value && "start earlier", draft.runUntil === "day" && board.runs.night && "run it to the end of N/S"]
    .filter(Boolean).join(" or ");
  return {
    ...shared, lots: `${draft.mcNo} has no lot yet.${over}`,
    notice: board.placed.length === 0 ? `No lot is waiting at ${gate} on this date.`
      : `No waiting lot fits in this time.${advice && ` To take one, ${advice}.`}`,
  };
}

export const boardUndoEffect = (board: Pick<LineBoardData, "over">, effect: NonNullable<ReturnType<LineBoardData["previewUndo"]>>): ChangeEffect => ({
  lots: `${movedText(effect.lots)}${overText(board.over, effect.over)}`,
  lotsAlert: effect.over > board.over, otherPage: "Planning Leveling",
});

/** Where the queue is not loaded (Capacity Configuration). */
export const boardOutlook = ({ mcNo, action }: Pick<ExtraDraft, "mcNo" | "action">, undo: boolean): Pick<ChangeEffect, "lots" | "otherPage"> => ({
  lots: action === "open" ? (undo ? "Its lots go back to the other lines." : `${mcNo} takes waiting lots.`)
    : undo ? `${mcNo} takes lots again.` : "Its lots move to another line or shift.",
  otherPage: "Planning In Gate",
});
