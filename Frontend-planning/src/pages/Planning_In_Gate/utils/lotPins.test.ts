/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { LotItem } from "../../Capacity_Leveling/types";
import { boardColumns, type LineOption, type LotPlacement } from "./lineBoard.ts";
import { shiftClockOf, type StoppableLine } from "./extraLines.ts";
import {
  applyPins, describeMove, dropPin, mergePins, pinBlocked, pinChanges, pinChangeText, pinsOnDay, removePin, samePins,
  type LotPin, type PinClock,
} from "./lotPins.ts";

const lot = (id: string, extra: Partial<LotItem> = {}) =>
  ({ id, label: id, product: `P-${id}`, kind: "lot", loadMin: 400, fixedMcNos: null, ...extra }) as LotItem;
const line = (label: string, extra: Partial<StoppableLine> = {}): StoppableLine => ({
  key: `mc:${label}`, label, mcNo: label, mcType: null, shifts: { day: true, night: true }, shiftMin: { day: 445, night: 445 }, open: true, ...extra,
});
const at = (item: LotItem, order: number, lineNo: number, shift: LotPlacement["shift"]): LotPlacement =>
  ({ lot: item, order, line: lineNo, shift, fixedNotOpen: false });
const LATER: PinClock = { now: null };

const [a, b, c, d, e] = ["A", "B", "C", "D", "E"].map((id) => lot(id));
const lines = [line("M1"), line("M2"), line("M3")];
// M1 runs A and B in D/S, M2 runs C; D waits in N/S and E is over capacity.
const base = [at(a, 0, 0, "day"), at(b, 1, 0, "day"), at(c, 2, 1, "day"), at(d, 3, 1, "night"), at(e, 4, 0, "over")];
const dayIds = ["A", "B", "C", "D", "E"];
const show = (pins: readonly LotPin[], placements = base, on: readonly StoppableLine[] = lines, ids = dayIds, day = LATER) => {
  const board = applyPins(placements, on, pins, ids, day);
  const text = boardColumns(on as LineOption[], board.placed).map((column) => ({
    day: column.plan.day.slices.map((part) => part.item.lot.id).join(""),
    night: column.plan.night.slices.map((part) => part.item.lot.id).join(""),
    over: column.plan.over.map((part) => part.item.lot.id).join(""),
    used: column.plan.day.usedMin,
  }));
  return { board, text };
};
const drop = (pins: readonly LotPin[], lotId: string, lineNo: number, shift: "day" | "night", target?: { lotId: string; position: "before" | "after" }) =>
  dropPin(pins, show(pins).board, lines, lotId, { line: lineNo, shift, target });

test("a lot dropped on a full line stays there: the line goes over its minutes and no other lot moves", () => {
  const pins = drop([], "D", 0, "day", { lotId: "A", position: "after" })!;
  assert.deepEqual(pins, [{ cardId: "D", line: "M1", shift: "day", after: "A" }]);
  const { board, text } = show(pins);
  assert.deepEqual(text.map((column) => [column.day, column.night, column.over]), [["ADB", "", "E"], ["C", "", ""], ["", "", ""]]);
  assert.equal(text[0].used, 1200); // 1,200 of 445 minutes: shown, not refused.
  assert.deepEqual([...board.pinned], ["D"]);
});

test("a lot goes to an empty line and shift, and an over-capacity lot can be put on a line", () => {
  let pins = drop([], "E", 2, "night")!;
  assert.deepEqual(pins, [{ cardId: "E", line: "M3", shift: "night", after: null }]);
  pins = drop(pins, "B", 2, "day")!;
  assert.deepEqual(show(pins).text.map((column) => [column.day, column.night, column.over]), [["A", "", ""], ["C", "D", ""], ["B", "E", ""]]);
});

test("lots dropped on one line run in the order they were dropped in, first, between and last", () => {
  let pins = drop([], "D", 0, "day", { lotId: "B", position: "before" })!; // A D B
  pins = drop(pins, "E", 0, "day", { lotId: "D", position: "after" })!; // A D E B
  assert.equal(show(pins).text[0].day, "ADEB");
  pins = drop(pins, "C", 0, "day", { lotId: "D", position: "before" })!; // A C D E B
  assert.equal(show(pins).text[0].day, "ACDEB");
  pins = drop(pins, "E", 0, "day", { lotId: "A", position: "before" })!; // E A C D B
  assert.equal(show(pins).text[0].day, "EACDB");
  pins = drop(pins, "C", 0, "day")!; // E A D B C
  assert.equal(show(pins).text[0].day, "EADBC");
  pins = drop(pins, "A", 0, "day", { lotId: "B", position: "after" })!; // E D B A C
  assert.equal(show(pins).text[0].day, "EDBAC");
});

test("every drop lands where it was dropped", () => {
  let checked = 0;
  for (const first of dayIds) for (const second of dayIds) for (const lineNo of [0, 1, 2]) for (const slot of [0, 1, 2, 3, 4]) {
    let pins: readonly LotPin[] = drop([], first, 0, "day", { lotId: first === "A" ? "B" : "A", position: "before" }) ?? [];
    const own = show(pins).board.placed.filter((item) => item.line === lineNo && item.shift === "day" && item.lot.id !== second)
      .sort((x, y) => x.order - y.order).map((item) => item.lot.id);
    if (slot > own.length) continue;
    pins = drop(pins, second, lineNo, "day", slot === own.length ? undefined : { lotId: own[slot], position: "before" }) ?? pins;
    assert.equal(show(pins).text[lineNo].day, [...own.slice(0, slot), second, ...own.slice(slot)].join(""));
    checked += 1;
  }
  assert.ok(checked > 100);
});

test("dropping a lot where it stands changes nothing", () => {
  assert.equal(drop([], "B", 0, "day"), null);
  assert.equal(drop([], "A", 0, "day", { lotId: "B", position: "before" }), null);
  assert.equal(drop([], "missing", 0, "day"), null);
  // In the same line at another place it is a move.
  assert.equal(show(drop([], "B", 0, "day", { lotId: "A", position: "before" })!).text[0].day, "BA");
});

test("a pinned lot keeps its place when the lot before it is finished, moved away or gone from the plan", () => {
  const pins = drop([], "D", 0, "day", { lotId: "A", position: "after" })!; // A D B
  // Finished: A left the board but not the day's queue.
  assert.equal(show(pins, base.filter((item) => item.lot.id !== "A")).text[0].day, "DB");
  // The board itself moved A to another line.
  assert.equal(show(pins, base.map((item) => (item.lot.id === "A" ? { ...item, line: 2 } : item))).text[0].day, "DB");
  // A is planned on another date now: D goes to the end of the line.
  assert.equal(show(pins, base.filter((item) => item.lot.id !== "A"), lines, ["B", "C", "D", "E"]).text[0].day, "BD");
  assert.deepEqual(pinsOnDay(pins, ["A", "B"]), []);
});

test("without pins the board's own places and order stay", () => {
  const { board } = show([]);
  assert.deepEqual(board.placed, base);
  assert.equal(board.pinned.size + board.lost.size, 0);
});

test("a pin whose line does not run now waits: the board places the lot, and says why", () => {
  const pins: LotPin[] = [{ cardId: "D", line: "M1", shift: "day", after: "A" }];
  const place = (on: StoppableLine[], day = LATER) => {
    const { board } = show(pins, base, on, dayIds, day);
    const item = board.placed.find((entry) => entry.lot.id === "D")!;
    return [on[item.line].label, item.shift, board.pinned.has("D"), board.lost.get("D") ?? null];
  };
  assert.deepEqual(place(lines), ["M1", "day", true, null]);
  assert.deepEqual(place([line("M9"), line("M2")]), ["M2", "night", false, "M1 does not run on this date."]);
  assert.deepEqual(place([line("M1", { shifts: { day: false, night: true } }), line("M2")]), ["M2", "night", false, "M1 does not run in D/S."]);
  const stop = { mcNo: "M1", action: "close", startTime: "14:00", runUntil: "day" } as const;
  assert.deepEqual(place([line("M1", { stop }), line("M2")], { now: 600 }), ["M2", "night", false, "M1 is stopped in D/S."]);
});

test("a lot not finished when D/S ends goes on in N/S on the same line, unless that line does not run then", () => {
  const pins = drop([], "B", 2, "day")!; // B was put on M3 in D/S; the board itself has it on M1.
  const place = (now: number, on = lines) => {
    const { board, text } = show(pins, base, on, dayIds, { now });
    return [text.map((column) => `${column.day}|${column.night}`), board.lost.get("B") ?? null];
  };
  assert.deepEqual(place(1199), [["A|", "C|D", "B|"], null]);
  assert.deepEqual(place(1201), [["A|", "C|D", "|B"], null]);
  const dayOnly = [lines[0], lines[1], line("M3", { shifts: { day: true, night: false } })];
  assert.deepEqual(place(1201, dayOnly), [["AB|", "C|D", "|"], "M3 does not run in N/S."]);
  // On an FPC-AUTO gate D/S ends at 16:45, or at 19:55 with OT.
  const clock = shiftClockOf("AT-FVAC", undefined);
  assert.equal(show(pins, base, lines, dayIds, { now: 16 * 60 + 40, clock }).text[2].day, "B");
  assert.equal(show(pins, base, lines, dayIds, { now: 16 * 60 + 50, clock }).text[2].night, "B");
});

test("a lot dropped beside one that went on into N/S lands where it was dropped", () => {
  const day = { now: 1201 };
  const pins = drop([], "B", 1, "day")!; // Now in N/S of M2, before D of the board.
  assert.equal(show(pins, base, lines, dayIds, day).text[1].night, "BD");
  for (const [slot, expected] of [["B", "BED"], ["D", "BDE"]]) {
    const next = dropPin(pins, show(pins, base, lines, dayIds, day).board, lines, "E", { line: 1, shift: "night", target: { lotId: slot, position: "after" } })!;
    assert.equal(show(next, base, lines, dayIds, day).text[1].night, expected);
  }
});

test("two planners on one day: each keeps the lots they moved, and a lot both moved is told", () => {
  const pin = (cardId: string, lineName: string, shift: "day" | "night" = "day", after: string | null = null): LotPin => ({ cardId, line: lineName, shift, after });
  const start = [pin("A", "M1"), pin("B", "M1", "day", "C")];
  // This planner put D on M3 and gave A back. The other one moved B to M2 and put E there, and saved first.
  const draft = { base: start, pins: [pin("D", "M3"), start[1]] };
  const theirs = [start[0], pin("E", "M2"), pin("B", "M2", "night")];
  const merged = mergePins(draft, theirs);
  assert.deepEqual(new Map(merged.pins.map((item) => [item.cardId, item.line])), new Map([["D", "M3"], ["E", "M2"], ["B", "M2"]]));
  assert.deepEqual(merged.clashes, []);
  // Once saved, the draft says the same as the saved list, so nothing is left to save.
  assert.equal(samePins(mergePins(draft, merged.pins).pins, merged.pins), true);

  // Nobody else saved: the draft as it is. Nothing changed here: their list as it is.
  assert.equal(mergePins(draft, start.map((item) => ({ ...item }))).pins, draft.pins);
  assert.deepEqual(mergePins({ base: start, pins: start }, theirs).pins, theirs);

  // Both moved B: this planner's place stays and theirs is named; also when they gave it back.
  const both = { base: start, pins: [start[0], pin("B", "M3")] };
  assert.deepEqual(mergePins(both, theirs).pins.find((item) => item.cardId === "B")?.line, "M3");
  assert.deepEqual(mergePins(both, theirs).clashes, [{ cardId: "B", place: { line: "M2", shift: "night" } }]);
  assert.deepEqual(mergePins(both, [start[0]]).clashes, [{ cardId: "B", place: null }]);
  // Both moved it to the same place: nothing to tell.
  assert.deepEqual(mergePins(both, both.pins).clashes, []);

  // Two pins of one place swapped here stay swapped beside what the other planner added.
  const pair = [pin("A", "M1"), pin("B", "M1")];
  assert.deepEqual(mergePins({ base: pair, pins: [pair[1], pair[0]] }, [...pair, pin("E", "M2")]).pins
    .filter((item) => item.line === "M1").map((item) => item.cardId), ["B", "A"]);
});

test("drops of two planners on different lots all stand where they were dropped", () => {
  let checked = 0;
  for (const mine of dayIds) for (const theirs of dayIds) for (const mineLine of [0, 1, 2]) for (const theirLine of [0, 1, 2]) {
    if (mine === theirs) continue;
    const draft = drop([], mine, mineLine, "day");
    const saved = drop([], theirs, theirLine, "night");
    if (!draft || !saved) continue;
    const { board } = show(mergePins({ base: [], pins: draft }, saved).pins);
    const placeOf = (id: string) => { const item = board.placed.find((entry) => entry.lot.id === id)!; return [item.line, item.shift]; };
    assert.deepEqual([placeOf(mine), placeOf(theirs)], [[mineLine, "day"], [theirLine, "night"]]);
    checked += 1;
  }
  assert.ok(checked > 100);
});

test("the detail shown before a move is confirmed: both places, their load before and after, and minutes over", () => {
  const cols = (pins: readonly LotPin[]) => boardColumns(lines as LineOption[], show(pins).board.placed);
  const detail = (pins: readonly LotPin[], next: readonly LotPin[] | null, id: string) => describeMove(cols(pins), cols(next!), id)!;

  // D (400 min) from M2 N/S to between A and B on M1 D/S, which already runs 800 of its 445 minutes.
  const move = detail([], drop([], "D", 0, "day", { lotId: "A", position: "after" }), "D");
  assert.equal(move.lot.id, "D");
  assert.deepEqual(move.from, { label: "M2", shift: "night", place: 1, was: { pct: 90, overMin: 0 }, is: { pct: 0, overMin: 0 } });
  assert.deepEqual(move.to, { label: "M1", shift: "day", place: 2, was: { pct: 180, overMin: 355 }, is: { pct: 270, overMin: 755 } });

  // A lot over capacity stands in no shift, so its old place has no load to tell.
  const over = detail([], drop([], "E", 2, "night"), "E");
  assert.deepEqual(over.from, { label: "M1", shift: "over", place: 1, was: null, is: null });
  assert.deepEqual(over.to, { label: "M3", shift: "night", place: 1, was: { pct: 0, overMin: 0 }, is: { pct: 90, overMin: 0 } });

  // Along its own line only the place changes, also for a lot placed by hand before.
  const placed = drop([], "D", 0, "day")!; // A B D
  const along = detail(placed, drop(placed, "D", 0, "day", { lotId: "A", position: "before" }), "D");
  assert.deepEqual([along.from.place, along.to.place], [3, 1]);
  assert.deepEqual(along.to.was, along.to.is);

  assert.equal(describeMove(cols([]), cols([]), "missing"), null);
});

test("only what the machine cannot do is refused: type, fixed machine, closed shift; never a full line", () => {
  const typed = [line("Q1", { mcType: "Q-CURE" }), line("P1", { mcType: "P-TYPE" }), line("Line 3", { mcNo: null })];
  const q = lot("Q", { mcType: "Q" });
  assert.equal(pinBlocked(q, 0, "day", typed, LATER), null);
  assert.equal(pinBlocked(q, 1, "day", typed, LATER), "Q runs only on Q machines; P1 is P-TYPE.");
  assert.equal(pinBlocked(q, 2, "day", typed, LATER), null); // An unnamed line may be of any type.
  assert.equal(pinBlocked(lot("X"), 1, "day", typed, LATER), null); // A lot of no type goes anywhere.
  assert.equal(pinBlocked(lot("LONG", { loadMin: 9999 }), 0, "day", lines, LATER), null);
  assert.equal(pinBlocked(lot("NOUPH", { loadMin: null }), 0, "day", lines, LATER), null);

  const fixed = lot("F", { fixedMcNos: ["M2"] });
  assert.equal(pinBlocked(fixed, 0, "day", lines, LATER), "F is fixed to M2.");
  assert.equal(pinBlocked(fixed, 1, "day", lines, LATER), null);
  // Its machine does not run in this shift, so another one must do; the card keeps its warning.
  const off = [line("M1"), line("M2", { shifts: { day: false, night: true } })];
  assert.equal(pinBlocked(fixed, 0, "day", off, LATER), null);
  const forced = applyPins([at(fixed, 0, 1, "night")], off, [{ cardId: "F", line: "M1", shift: "day", after: null }], ["F"], LATER);
  assert.equal(forced.placed[0].fixedNotOpen, true);

  assert.match(pinBlocked(lot("N", { kind: "need" }), 0, "day", lines, LATER)!, /lot number/);
  assert.equal(pinBlocked(a, 7, "day", lines, LATER), "This line is no longer on the board.");
});

test("giving a lot back, comparing pins and telling what changed", () => {
  const before: LotPin[] = [{ cardId: "D", line: "M1", shift: "day", after: "A" }, { cardId: "E", line: "M3", shift: "night", after: null }];
  const after: LotPin[] = [{ cardId: "C", line: "M3", shift: "day", after: null }, { cardId: "D", line: "M2", shift: "day", after: null }];
  assert.deepEqual(removePin(before, "D"), [before[1]]);
  assert.equal(show(removePin(before, "D")).text[1].night, "D"); // Back where the board had it.
  assert.equal(samePins(before, before.map((pin) => ({ ...pin }))), true);
  assert.equal(samePins(before, after), false);
  assert.deepEqual(pinChanges(before, after, [a, b, c, d, e]).map((change) => [change.lotId, pinChangeText(change)]), [
    ["C", "to M3 D/S"], ["D", "M1 D/S to M2 D/S"], ["E", "given back, was on M3 N/S"],
  ]);
  assert.deepEqual(pinChanges(before, before, [d]), []);
  assert.equal(pinChangeText(pinChanges(before, [{ ...before[0], after: "B" }, before[1]], [d])[0]), "new place on M1 D/S");
});
