/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, LotItem, ShiftCapacity } from "../../Capacity_Leveling/types";
import {
  allocateOnLines, capacityLeft, changeHours, changeText, clockText, closeLines, extraLine, factoryMinute, lineMinutes, movedBetween, movedLots, nextLineName,
  openExtraLines, shareLeft, startChoices, stopLine, workMinute, type ExtraDraft,
} from "./extraLines.ts";
import { boardColumns, boardShiftOf, lineOptions, placeLots, type BoardShift, type LotPlacement } from "./lineBoard.ts";

const lot = (id: string, loadMin: number, extra: Partial<LotItem> = {}) =>
  ({ id, label: id, dueDate: "2027-01-10", mustOut: "2027-01-10", kind: "lot", loadMin, fixedMcNos: null, ...extra }) as LotItem;
const shift = (value: Partial<ShiftCapacity>): ShiftCapacity => ({ open: true, otOn: false, capacityMin: 1200, mc: 2, ...value });
const day = (dayShift: Partial<ShiftCapacity> = {}, night: Partial<ShiftCapacity> = {}): CapacityDay => ({
  off: false, hasOt: false, capacityMin: 2400, shifts: { day: shift(dayShift), night: shift(night) },
});
const AT_14 = 14 * 60;
const FULL = { day: 600, night: 600 };
const machine: ExtraDraft = { mcNo: "M3", action: "open", startTime: "14:00", runUntil: "day" };

/** Two lines at 14:00 (300 min left each in D/S) with the given lots, and the added machines. */
const run = (rows: [LotItem, BoardShift][], drafts: ExtraDraft[], options: { capacity?: CapacityDay; types?: Record<string, string>; keepNight?: string[] } = {}) => {
  const shifts = new Map(rows.map(([item, value]) => [item.id, value]));
  const lines = lineOptions(capacityLeft(options.capacity ?? day({ mcNos: ["M1", "M2"] }, { mcNos: ["M1", "M2"] }), AT_14),
    Object.entries(options.types ?? {}).map(([mcNo, mcType]) => ({ mcNo, mcType }))).options.filter((line) => line.open);
  const before = placeLots(rows.map(([item]) => item), lines, (item) => shifts.get(item.id)!);
  const extras = drafts.map((draft) => extraLine(draft, FULL, AT_14, options.types?.[draft.mcNo] ?? null));
  const after = openExtraLines(before, lines, extras, (item) => (options.keepNight ?? []).includes(item.id));
  return { before, after, lines: [...lines, ...extras], moved: movedLots(before, after) };
};
const where = (placements: LotPlacement[]) => Object.fromEntries(placements.map((item) => [item.lot.id, `${item.line}${item.shift}`]));

test("factory clock: minutes run on past midnight, in Bangkok time and 5-minute steps", () => {
  assert.deepEqual([workMinute("08:00"), workMinute("14:30"), workMinute("00:30"), workMinute("07:59")], [480, 870, 1470, 1919]);
  assert.equal(factoryMinute(new Date("2026-12-23T14:07:00+07:00")), 14 * 60 + 5);
  assert.equal(factoryMinute(new Date("2026-12-24T01:00:00+07:00")), 25 * 60);
  assert.equal(clockText(25 * 60), "01:00");
});

test("time left: a shift counts the share of its 12 hours still to come", () => {
  assert.deepEqual([shareLeft("day", 480), shareLeft("day", AT_14), shareLeft("day", 1200), shareLeft("night", AT_14), shareLeft("night", 26 * 60)], [1, 0.5, 0, 1, 0.5]);
  const left = capacityLeft(day(), AT_14);
  assert.deepEqual([left.shifts.day.capacityMin, left.shifts.night.capacityMin, left.capacityMin, left.shifts.day.mc], [600, 1200, 1800, 2]);
  // A closed shift stays closed, and an unknown capacity stays unknown.
  assert.equal(capacityLeft(day({}, { open: false, capacityMin: 0 }), AT_14).capacityMin, 600);
  assert.equal(capacityLeft(day({ capacityMin: null }), AT_14).capacityMin, null);
});

test("an opened line works from its start (or now, when later) to the end of the shift chosen", () => {
  assert.deepEqual(extraLine(machine, FULL, AT_14).shiftMin, { day: 300, night: 0 });
  assert.deepEqual(extraLine({ ...machine, startTime: "17:00", runUntil: "night" }, FULL, AT_14).shiftMin, { day: 150, night: 600 });
  assert.deepEqual(extraLine(machine, FULL, 17 * 60).shiftMin, { day: 150, night: 0 });
  assert.deepEqual(extraLine({ ...machine, startTime: "02:00", runUntil: "night" }, FULL, AT_14).shiftMin, { day: 0, night: 300 });
  // N/S closed at this gate: the line does not run it.
  assert.deepEqual(extraLine({ ...machine, runUntil: "night" }, { day: 600, night: 0 }, AT_14).shifts, { day: true, night: false });
  assert.equal(extraLine({ ...machine, mcNo: "Line 7" }, FULL, AT_14).mcNo, null);
  assert.deepEqual(lineMinutes(lineOptions(day({ mc: 2 }, { mc: 1, capacityMin: 450 })).options), { day: 600, night: 450 });
});

test("D/S lots keep their line; the opened line takes the next N/S lots and over-capacity lots fill the gap", () => {
  const { after, moved, lines } = run([
    [lot("a", 250), "day"], [lot("b", 250), "day"], [lot("c", 200), "night"], [lot("d", 500), "night"], [lot("e", 450), "night"], [lot("f", 200), "over"], [lot("g", 900), "over"],
  ], [machine]);
  assert.deepEqual(where(after), { a: "0day", b: "1day", c: "2day", d: "1night", e: "0night", f: "0night", g: "0over" });
  assert.deepEqual([...moved.keys()].sort(), ["c", "f"]);
  assert.deepEqual([moved.get("c")!.line, moved.get("c")!.shift, moved.get("f")!.shift], [0, "night", "over"]);
  const columns = boardColumns(lines, after);
  assert.deepEqual(columns.map((column) => [column.plan.day.usedMin, column.plan.day.capacityMin]), [[250, 300], [250, 300], [200, 300]]);
});

test("a lot that does not fit is never passed by a later one", () => {
  // 100 min free in D/S + 300 opened: "c" needs 450, so the short "d" behind it waits too.
  const { after } = run([[lot("a", 250), "day"], [lot("b", 250), "day"], [lot("c", 450), "night"], [lot("d", 50), "night"]], [machine]);
  assert.deepEqual([where(after).c, where(after).d], ["0night", "1night"]);
});

test("time is counted for the whole gate, so a first lot longer than the line's own time still starts on it", () => {
  const { after } = run([[lot("a", 250), "day"], [lot("b", 250), "day"], [lot("c", 380), "night"], [lot("d", 20), "night"]], [machine]);
  assert.deepEqual([where(after).c, where(after).d], ["2day", "1night"]);
});

test("a line run into N/S shares it with the busiest lines", () => {
  const { after } = run([[lot("a", 300), "day"], [lot("b", 300), "day"], [lot("c", 310), "night"], [lot("d", 300), "night"], [lot("e", 200), "night"], [lot("f", 150), "night"]],
    [{ ...machine, startTime: "20:00", runUntil: "night" }]);
  assert.deepEqual(where(after), { a: "0day", b: "1day", c: "0night", d: "1night", e: "2night", f: "2night" });
});

test("fixed, typed and hand-placed N/S lots follow their rule", () => {
  const typed = run([[lot("q", 100, { mcType: "Q" }), "night"], [lot("p", 100, { mcType: "P" }), "night"]], [machine], { types: { M1: "Q-CURE", M2: "P-TYPE", M3: "P-TYPE" } });
  assert.deepEqual(where(typed.after), { q: "0night", p: "2day" });

  const fixed = run([[lot("x", 100), "night"], [lot("m3", 100, { fixedMcNos: ["M3"] }), "night"], [lot("m1", 100, { fixedMcNos: ["M1"] }), "night"]], [{ ...machine, startTime: "18:00" }]);
  assert.equal(fixed.before.find((item) => item.lot.id === "m3")!.fixedNotOpen, true);
  assert.equal(fixed.after.find((item) => item.lot.id === "m3")!.fixedNotOpen, false);
  assert.deepEqual(where(fixed.after), { x: "0night", m3: "2day", m1: "0night" });

  const kept = run([[lot("hand", 100), "night"], [lot("next", 100), "night"]], [machine], { keepNight: ["hand"] });
  assert.deepEqual(where(kept.after), { hand: "0night", next: "2day" });
});

test("no fixed-machine warning while the running lines have no names", () => {
  const { before } = run([[lot("m9", 100, { fixedMcNos: ["M9"] }), "day"]], [], { capacity: day() });
  assert.equal(before[0].fixedNotOpen, false);
});

test("unnamed lines are numbered after every line, and start times stay inside the open shifts", () => {
  const { options } = lineOptions(day({ mc: 6 }, { mc: 6 }));
  assert.equal(nextLineName(options), "Line 7");
  assert.equal(nextLineName([...options, extraLine({ ...machine, mcNo: "Line 8" }, FULL, AT_14)]), "Line 9");
  const labels = (now: number | null, runs: { day: boolean; night: boolean }) => startChoices(now, runs).map((choice) => choice.label);
  assert.deepEqual(labels(18 * 60 + 40, { day: true, night: false }), ["18:40 (now)", "19:00", "19:30"]);
  assert.deepEqual(labels(18 * 60 + 40, { day: false, night: true }).slice(0, 2), ["20:00", "20:30"]);
  assert.equal(labels(18 * 60, { day: true, night: true }).pop(), "07:30");
  // A later date has no "now": its whole day is offered.
  assert.deepEqual(labels(null, { day: true, night: true }).slice(0, 2), ["08:00", "08:30"]);
  assert.equal(labels(null, { day: false, night: true })[0], "20:00");
  assert.deepEqual([changeText(machine), changeText({ ...machine, mcNo: "Line 2", action: "close", runUntil: "night" })], ["M3 added 14:00–20:00", "Line 2 stopped 14:00–08:00"]);
});

test("a time after midnight says the calendar day it falls on", () => {
  const night = { ...machine, date: "2026-12-31", runUntil: "night" as const };
  assert.deepEqual([changeHours(night), changeHours({ ...night, startTime: "01:00" }), changeHours({ ...night, runUntil: "day" })],
    ["14:00–08:00 (01/01)", "01:00–08:00 (01/01)", "14:00–20:00"]);
  const labels = startChoices(null, { day: false, night: true }, "2026-12-31").map((choice) => choice.label);
  assert.deepEqual([labels[0], labels[8], labels[labels.length - 1]], ["20:00", "00:00 (01/01)", "07:30 (01/01)"]);
  // The time now needs no date.
  assert.equal(startChoices(25 * 60, { day: true, night: true }, "2026-12-31")[0].label, "01:00 (now)");
});

const stop: ExtraDraft = { mcNo: "M1", action: "close", startTime: "14:00", runUntil: "day" };
/** Lines at 14:00 (300 min left each in D/S, 600 in N/S), some closed; the queue shares the time left before and after. */
const close = (types: Record<string, string>, lots: LotItem[], stops: ExtraDraft[]) => {
  const names = Object.keys(types);
  const whole = { mc: names.length, mcNos: names, capacityMin: 600 * names.length };
  const capacity = capacityLeft(day(whole, whole), AT_14);
  const lines = lineOptions(capacity, names.map((mcNo) => ({ mcNo, mcType: types[mcNo] || null }))).options;
  const items = lots.map((item) => ({ ...item, gate: "G", plannedDate: "D" }) as LotItem);
  const shifts = (of: typeof lines) => { const map = allocateOnLines(items, of, capacity, "G", "D", new Set()); return (item: LotItem) => boardShiftOf(map.get(item.id)); };
  const before = placeLots(items, lines, shifts(lines));
  const after = lines.map((line) => { const found = stops.find((item) => item.mcNo === line.label); return found ? stopLine(line, found, FULL, AT_14) : line; });
  return { before, lines: after, after: closeLines(before, after, shifts(after)) };
};

test("a closed line keeps only the minutes before it closes", () => {
  const { lines } = close({ M1: "", M2: "" }, [], [stop]);
  assert.deepEqual([lines[0].shiftMin, lines[0].shifts], [{ day: 0, night: 600 }, { day: false, night: true }]);
  // Closed from 16:00 to the end of N/S: 100 min of D/S left, no N/S.
  assert.deepEqual(close({ M1: "", M2: "" }, [], [{ ...stop, startTime: "16:00", runUntil: "night" }]).lines[0].shiftMin, { day: 100, night: 0 });
  // Closed after midnight: D/S is untouched and N/S runs until then.
  assert.deepEqual(close({ M1: "", M2: "" }, [], [{ ...stop, startTime: "02:00", runUntil: "night" }]).lines[0].shiftMin, { day: 300, night: 300 });
});

test("only the closed line's lots, and lots the queue pushes to another shift, change place", () => {
  const { before, after } = close({ M1: "", M2: "", M3: "" }, [lot("a", 280), lot("b", 280), lot("c", 280), lot("d", 100), lot("e", 100)], [stop]);
  assert.deepEqual(where(before), { a: "0day", b: "1day", c: "2day", d: "0night", e: "1night" });
  // "a" is first in the queue, so it takes the place "c" had in D/S; "c" waits for N/S, where every line runs again.
  assert.deepEqual(where(after), { a: "2day", b: "1day", c: "2night", d: "0night", e: "1night" });
});

test("a lot that still fits before the machine closes stays on it", () => {
  const { after } = close({ M1: "", M2: "" }, [lot("a", 90), lot("b", 90), lot("c", 90)], [{ ...stop, startTime: "16:00" }]);
  assert.deepEqual(where(after), { a: "0day", b: "1day", c: "1day" });
});

test("an over-capacity lot listed under another line is not a moved lot", () => {
  const { before, after } = close({ M1: "", M2: "" }, [lot("a", 300), lot("b", 300), lot("c", 600), lot("d", 600), lot("e", 600)], [{ ...stop, runUntil: "night" }]);
  assert.deepEqual([where(before).e, where(after).e], ["0over", "1over"]);
  assert.equal(movedLots(before, after).has("e"), false);
  assert.equal(movedLots(before, after).has("d"), true);
});

test("a lot longer than the D/S time left goes to N/S and does not empty D/S", () => {
  const { before, after } = close({ M1: "", M2: "" }, [lot("long", 550), lot("a", 200), lot("b", 90)], [stop]);
  assert.deepEqual(where(before), { long: "0day", a: "0night", b: "1night" });
  assert.deepEqual(where(after), { long: "0night", a: "1day", b: "1day" });
});

test("each machine type has only its own time: Q lots never count on a free P machine", () => {
  const types = { Q1: "Q-CURE", Q2: "Q-CURE", P1: "P-TYPE" };
  const queue = [...["q1", "q2", "q3", "q4", "q5"].map((id) => lot(id, 280, { mcType: "Q" })), lot("p", 280, { mcType: "P" })];
  const one = close(types, queue, [{ ...stop, mcNo: "Q1" }]);
  assert.deepEqual(where(one.before), { q1: "0day", q2: "1day", q3: "0night", q4: "1night", q5: "0night", p: "2day" });
  assert.deepEqual(where(one.after), { q1: "1day", q2: "1night", q3: "0night", q4: "1night", q5: "0night", p: "2day" });

  // One Q machine left, in N/S only: two lots fit there, the rest is over capacity although P1 is free.
  const night = close(types, queue, [{ ...stop, mcNo: "Q1" }, { ...stop, mcNo: "Q2", runUntil: "night" }]);
  assert.deepEqual(where(night.after), { q1: "0night", q2: "0night", q3: "0over", q4: "0over", q5: "0over", p: "2day" });
  // No Q machine at all: the lots stay listed with their type.
  const none = close(types, queue, ["Q1", "Q2"].map((mcNo) => ({ ...stop, mcNo, runUntil: "night" as const })));
  assert.deepEqual([...new Set(none.after.filter((item) => item.lot.mcType === "Q").map((item) => item.shift))], ["over"]);
  assert.ok(none.after.every((item) => item.lot.mcType !== "Q" || item.line < 2));
  assert.equal(where(none.after).p, "2day");
});

test("a machine opened while another is closed takes its waiting lots, and closed lines take none back", () => {
  const { lines, after } = close({ M1: "", M2: "" }, [lot("a", 250), lot("b", 250), lot("c", 550)], [{ ...stop, runUntil: "night" }]);
  assert.deepEqual(where(after), { a: "1day", b: "1night", c: "1over" });
  const opened = openExtraLines(after, lines, [extraLine({ ...machine, runUntil: "night" }, FULL, AT_14)]);
  assert.deepEqual(where(opened), { a: "1day", b: "2day", c: "1night" });
});

test("taking one of two opened lines away moves only its own lots", () => {
  const lines = [{ key: "line:1" }, { key: "extra:Line 2" }, { key: "extra:Line 3" }];
  const at = (id: string, line: number): LotPlacement => ({ lot: lot(id, 100), order: 0, shift: "day", line, fixedNotOpen: false });
  const before = [at("a", 0), at("b", 1), at("c", 2)];
  // Line 3 is now the second column, but its lot did not move.
  const after = [at("a", 0), at("b", 0), at("c", 1)];
  assert.deepEqual([...movedBetween(before, lines, after, [lines[0], lines[2]]).keys()], ["b"]);
});
