/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { AUTO_SHIFT_SCHEDULE, DEFAULT_SHIFT_SCHEDULE, type ExtraDraft, type UndoneChange } from "./extraLines.ts";
import { boardChangeEffect, boardOutlook, boardUndoEffect, dayText, latestUndone, undoneText } from "./changeEffect.ts";

const add: ExtraDraft = { mcNo: "Line 7", action: "open", startTime: "13:00", runUntil: "day" };
const stop: ExtraDraft = { ...add, mcNo: "Line 2", action: "close" };
type Board = Parameters<typeof boardChangeEffect>[0];
const board = (lots: number, over: number, extra: Partial<Board> = {}): Board => ({
  over: 3, runs: { day: true, night: true }, schedule: DEFAULT_SHIFT_SCHEDULE, otOn: { day: false, night: false }, placed: [{}] as Board["placed"], preview: () => ({ minutes: 260, fullMinutes: 445, lots, over }), ...extra,
});

test("the summary says what the lots do and whether more go over capacity", () => {
  assert.deepEqual(boardChangeEffect(board(5, 1), "FVAC", add, 780), { lots: "Line 7 takes 5 lots. Over capacity: from 3 to 1 lot.", lotsAlert: false, otherPage: "Planning Leveling" });
  assert.deepEqual(boardChangeEffect(board(1, 4), "FVAC", stop, 780), { lots: "1 lot moves to another line or shift. Over capacity: from 3 to 4 lots.", lotsAlert: true, otherPage: "Planning Leveling" });
  assert.equal(boardChangeEffect(board(0, 3), "FVAC", stop, 780)!.lots, "No lot moves.");
  assert.equal(boardChangeEffect(board(0, 3), "FVAC", add, 780)!.lots, "Line 7 has no lot yet.");
  assert.equal(boardChangeEffect(board(0, 3, { preview: () => null }), "FVAC", stop, 780), null);
});

test("an added line no lot fits on says what would help, only as far as it can still be done", () => {
  const notice = (draft: ExtraDraft, now: number | null, extra?: Partial<Board>) => boardChangeEffect(board(0, 3, extra), "FVAC", draft, now)!.notice;
  assert.equal(notice(add, 780), "No waiting lot fits in this time. To take one, run it to the end of N/S.");
  assert.equal(notice({ ...add, startTime: "15:00" }, 780), "No waiting lot fits in this time. To take one, start earlier or run it to the end of N/S.");
  assert.equal(notice({ ...add, runUntil: "night" }, 780), "No waiting lot fits in this time.");
  // 17:00 is FPC-AUTO's break: 17:25 is then the first start, so nothing earlier is offered.
  assert.equal(notice({ ...add, startTime: "17:25" }, 17 * 60, { schedule: AUTO_SHIFT_SCHEDULE, otOn: { day: true, night: false } }), "No waiting lot fits in this time. To take one, run it to the end of N/S.");
  assert.equal(notice(add, 780, { placed: [] }), "No lot is waiting at FVAC on this date.");
});

test("undoing reads the other way round", () => {
  const undo = (change: ExtraDraft, lots: number, over: number) => boardUndoEffect({ over: 3 }, { change, minutes: 260, lots, over });
  assert.deepEqual(undo(add, 2, 5), { lots: "2 lots move to another line or shift. Over capacity: from 3 to 5 lots.", lotsAlert: true, otherPage: "Planning Leveling" });
  assert.deepEqual(undo(stop, 0, 3), { lots: "No lot moves.", lotsAlert: false, otherPage: "Planning Leveling" });
  assert.deepEqual([boardOutlook(add, false), boardOutlook(add, true), boardOutlook(stop, false), boardOutlook(stop, true)].map((effect) => effect.lots),
    ["Line 7 takes waiting lots.", "Its lots go back to the other lines.", "Its lots move to another line or shift.", "Line 2 takes lots again."]);
  assert.equal(boardOutlook(add, false).otherPage, "Planning In Gate");
});

test("each machine of a date is told once, the last time it was undone, and not while it is changed again", () => {
  const undone = (id: string, value: Partial<UndoneChange> = {}) => ({ ...add, id, gate: "FVAC", date: "2026-12-28", openedBy: "Anna", openedAt: "", undoneBy: "Boon", undoneAt: "", ...value }) as UndoneChange;
  const ids = (list: UndoneChange[], active: UndoneChange[] = []) => latestUndone(list, active).map((change) => change.id);
  const list = [undone("5"), undone("4", { action: "close" }), undone("3", { mcNo: "Line 8" }), undone("2", { date: "2026-12-29" }), undone("1", { gate: "FADL" }), undone("0")];
  assert.deepEqual(ids(list), ["5", "3", "2", "1"]);
  assert.deepEqual(ids(list, [undone("9")]), ["3", "2", "1"]);
  assert.deepEqual(ids([]), []);
});

test("days carry their date, and an undone change says who took it back and when", () => {
  assert.deepEqual([dayText("2026-12-28", "2026-12-28"), dayText("2026-12-29", "2026-12-28")], ["Today 28/12", "Tue 29/12"]);
  const undone = { ...add, id: "1", gate: "FVAC", date: "2026-12-28", openedBy: "Anna", openedAt: "", undoneBy: "Boon", undoneAt: "2026-12-28T13:05:00" } as UndoneChange;
  assert.equal(undoneText(undone, undefined, "2026-12-28T15:00:00"), "Line 7 added 13:00–20:00, undone by Boon at 13:05");
  assert.equal(undoneText(undone, undefined, "2026-12-29T09:00:00"), "Line 7 added 13:00–20:00, undone by Boon 28/12 13:05");
});
