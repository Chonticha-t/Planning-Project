import assert from "node:assert/strict";
import test from "node:test";
import type { CapacityDay, LotItem } from "../types";
import { allocateBoardShifts } from "./boardShiftAllocation.ts";
import { GATE_SHIFT_MIN, shiftMinutesPerMachine } from "./levelingCalculations.ts";
import { adviseMpDay, mpAdviceText, mpCauseText, mpDays, mpOverGroups, mpShifts, mpWorseDays, planMpLines, type MpLot, type MpShifts } from "./mpLines.ts";

const GATE = "AT-FIN";
const DATE = "2026-12-28";
const OFF = { open: false, otOn: false, lines: 0, people: 0, lineMin: 0, fullMin: 445 };
const normal = (lines: number, people: number | null) => ({ open: true, otOn: false, lines, people, lineMin: 445, fullMin: 445 });
const withOt = (lines: number, people: number | null) => ({ open: true, otOn: true, lines, people, lineMin: 610, fullMin: 610 });
const dayOnly = (lines: number, people: number | null): MpShifts => ({ day: normal(lines, people), night: OFF });
const lot = (id: string, loadMin: number, mp: number, night = false): MpLot => ({ id, loadMin, mp, night });
const at = (plan: ReturnType<typeof planMpLines>, id: string) => {
  const place = plan.placed.get(id);
  return place ? `${place.shift}:${place.mp}-${place.no}` : plan.over.find((item) => item.id === id)?.cause;
};

test("AT-FIN works 445 minutes a shift, 610 with OT, whatever its breaks; other gates keep their formula", () => {
  assert.deepEqual(GATE_SHIFT_MIN, { "AT-FIN": { normal: 445, ot: 610 } });
  const cfg = { minPerShift: 540, otEnabled: false, otMinutes: 150, break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45 };
  const min = (otOn: boolean, gate?: string) => shiftMinutesPerMachine(cfg as never, "day", otOn, gate);
  assert.deepEqual([min(false, GATE), min(true, GATE), min(false, "AT-FADL"), min(true, "AT-FADL"), min(false)], [445, 610, 465, 615, 465]);
});

test("a lot goes to the first line of its own group with room; groups never share a line", () => {
  // The spec's example: MP 6 lots of 195.92 min, two to a line.
  const plan = planMpLines(GATE, [lot("a", 195.92, 6), lot("b", 195.92, 6), lot("c", 195.92, 6), lot("d", 20, 2)], dayOnly(5, 24));
  assert.deepEqual(["a", "b", "c", "d"].map((id) => at(plan, id)), ["day:6-1", "day:6-1", "day:6-2", "day:2-1"]);
  assert.deepEqual([plan.shifts.day.linesUsed, plan.shifts.day.peopleUsed, plan.overLots], [3, 14, 0]);
  assert.equal(plan.shifts.day.lineList[0].usedMin, 391.84);
});

test("a line filled exactly to 445 minutes still fits; one hundredth more does not", () => {
  assert.equal(planMpLines(GATE, [lot("a", 222.5, 2), lot("b", 222.5, 2)], dayOnly(1, 2)).overLots, 0);
  assert.equal(at(planMpLines(GATE, [lot("a", 222.5, 2), lot("b", 222.51, 2)], dayOnly(1, 9)), "b"), "lines");
});

test("no new line past the gate's lines or people; the lot goes to N/S, then over capacity", () => {
  const people = planMpLines(GATE, [lot("a", 400, 5), lot("b", 400, 4)], dayOnly(3, 8));
  assert.equal(at(people, "b"), "people");
  assert.equal(at(planMpLines(GATE, [lot("a", 400, 5), lot("b", 400, 4)], dayOnly(3, 9)), "b"), "day:4-1");
  assert.equal(at(planMpLines(GATE, [lot("a", 400, 5), lot("b", 400, 4)], dayOnly(1, 99)), "b"), "lines");
  assert.equal(at(planMpLines(GATE, [lot("a", 400, 5), lot("b", 400, 4)], dayOnly(1, 5)), "b"), "lines_people");
  const both = { day: normal(1, 5), night: normal(1, 5) };
  assert.deepEqual(["a", "b", "c"].map((id) => at(planMpLines(GATE, [lot("a", 400, 5), lot("b", 400, 4), lot("c", 400, 5)], both), id)),
    ["day:5-1", "night:4-1", "lines_people"]);
  // No people entered: only the lines limit.
  assert.equal(planMpLines(GATE, [lot("a", 400, 7), lot("b", 400, 7)], dayOnly(2, null)).overLots, 0);
});

test("a lot in N/S keeps later lots of its group out of D/S, not those of another group", () => {
  const shifts = { day: normal(2, 99), night: normal(2, 99) };
  const plan = planMpLines(GATE, [lot("a", 400, 5), lot("x", 100, 2), lot("b", 400, 5), lot("small", 30, 5), lot("y", 100, 2)], shifts);
  assert.deepEqual(["a", "x", "b", "small", "y"].map((id) => at(plan, id)), ["day:5-1", "day:2-1", "night:5-1", "night:5-1", "day:2-1"]);
});

test("a lot placed in N/S by hand is tried in N/S only", () => {
  const open = { day: normal(2, 99), night: normal(1, 99) };
  assert.equal(at(planMpLines(GATE, [lot("a", 100, 2, true)], open), "a"), "night:2-1");
  assert.equal(at(planMpLines(GATE, [lot("a", 100, 2, true)], dayOnly(2, 99)), "a"), "closed");
});

test("a lot longer than 445 minutes needs OT, one longer than 610 is a warning only; neither holds back shorter lots", () => {
  const lots = [lot("long", 458.6, 1), lot("tooLong", 611, 1), lot("ok", 100, 1)];
  const plan = planMpLines(GATE, lots, { day: normal(5, 24), night: normal(5, 24) });
  assert.deepEqual(lots.map(({ id }) => at(plan, id)), ["needs_ot", "too_long", "day:1-1"]);
  assert.deepEqual([plan.overLots, plan.overMin], [1, 458.6]);
  const ot = planMpLines(GATE, lots, { day: withOt(5, 24), night: normal(5, 24) });
  assert.deepEqual(lots.map(({ id }) => at(ot, id)), ["day:1-1", "too_long", "day:1-1"]);
});

test("OT is advised only where it helps, with the lines and people that would also do", () => {
  const shifts = { day: normal(5, 24), night: normal(5, 24) };
  assert.deepEqual(adviseMpDay(GATE, [lot("a", 458.6, 1)], shifts), { ot: { shifts: ["day"], lines: { day: 1 }, overLots: 0, mps: [1] }, capacity: null, moveLots: 1, moveToOt: 1 });
  // One MP 7 line needs 7 people: OT cannot help a shift of 6.
  const people = adviseMpDay(GATE, [lot("a", 40, 7)], { day: normal(1, 6), night: normal(1, 6) });
  assert.deepEqual(people, { ot: null, capacity: { lines: 1, people: 7, linesNow: 1, peopleNow: 6, withOt: [] }, moveLots: 1, moveToOt: 0 });
  assert.deepEqual(mpAdviceText(people), ["Set people 6 → 7 per shift", "Move 1 lot to another day"]);
  const both = adviseMpDay(GATE, [lot("a", 400, 5), lot("b", 400, 4), lot("c", 400, 3)], { day: normal(1, 6), night: normal(1, 6) });
  assert.deepEqual(both, { ot: null, capacity: { lines: 2, people: 7, linesNow: 1, peopleNow: 6, withOt: [] }, moveLots: 1, moveToOt: 0 });
  assert.equal(adviseMpDay(GATE, [lot("a", 100, 5)], shifts), null);
});

const shift = (over = {}) => ({ open: true, otOn: false, mc: 2, manpower: 8, capacityMin: 890, ...over });
const capacityDay = (day = {}, night = {}): CapacityDay => ({ off: false, hasOt: false, capacityMin: 1780, shifts: { day: shift(day), night: shift(night) } });
const card = (id: string, loadMin: number, mp: number | null, extra: Partial<LotItem> = {}) => ({
  id, label: id, gate: GATE, kind: "lot", plannedDate: DATE, loadMin, processGroup: "EFPC_AUTO", passedGate: false,
  allocations: [{ route_mp: mp }], ...extra,
}) as unknown as LotItem;

// OT on `count` of the lines; the others keep 445 minutes.
const someOt = (lines: number, people: number | null, count: number) => ({ ...normal(lines, people), otOn: true, otLines: count, longMin: 610 });
const someDay = (lines: number, people: number | null, count: number): MpShifts => ({ day: someOt(lines, people, count), night: OFF });

test("OT on some lines: its minutes are counted for those lines only", () => {
  const read = (over: object) => mpShifts(GATE, capacityDay({ mc: 4, otOn: true, ...over }, { open: false }))!.day;
  const some = read({ otLines: 1, capacityMin: 1945 });
  assert.deepEqual([some.lineMin, some.fullMin, some.otLines, some.longMin].map((value) => Math.round(value! * 100) / 100), [445, 445, 1, 610]);
  // As many as the shift has lines is OT on every line.
  const all = read({ otLines: 4, capacityMin: 2440 });
  assert.deepEqual([all.lineMin, all.otLines], [610, undefined]);
  // Today: both kinds of line lose the same share.
  const half = read({ otLines: 1, capacityMin: 972.5, timeLeft: 0.5 });
  assert.deepEqual([half.lineMin, half.longMin, half.fullMin].map((value) => Math.round(value! * 100) / 100), [222.5, 305, 445]);
});

test("OT on some lines goes to the lots longer than 445 minutes first, whatever the queue", () => {
  // Two short lots ahead fill a line of the same group past 445 only when no long lot needs the OT line.
  const lots = [lot("a", 400, 1), lot("b", 100, 1), lot("long", 479, 1)];
  const plan = planMpLines(GATE, lots, someDay(3, 24, 1));
  assert.deepEqual(lots.map(({ id }) => at(plan, id)), ["day:1-1", "day:1-2", "day:1-2"]);
  assert.deepEqual(plan.shifts.day.lineList.map((line) => [line.usedMin, Boolean(line.ot)]), [[400, false], [579, true]]);
  // A second long lot finds the only OT line taken; it holds nothing back.
  const two = planMpLines(GATE, [lot("x", 479, 1), lot("y", 479, 2), lot("z", 100, 2)], someDay(4, 24, 1));
  assert.deepEqual(["x", "y", "z"].map((id) => at(two, id)), ["day:1-1", "ot_lines", "day:2-1"]);
  assert.match(mpCauseText(two.over[0], someDay(4, 24, 1), GATE), /no line with OT is free.*Open OT on more lines/);
  assert.equal(at(planMpLines(GATE, [lot("w", 611, 1)], someDay(4, 24, 1)), "w"), "too_long");
});

test("what is left of the OT lines takes the lots that found no room, in queue order", () => {
  const lots = [lot("a", 400, 1), lot("b", 150, 1), lot("c", 60, 1)];
  // One line: b and c do not fit in 445 minutes. b takes the OT; c fits after it.
  assert.deepEqual(lots.map(({ id }) => at(planMpLines(GATE, lots, someDay(2, 1, 1)), id)), ["day:1-1", "day:1-1", "day:1-1"]);
  // Once a lot of the group finds no room in the OT either, a later one does not go before it.
  const blocked = planMpLines(GATE, [lot("a", 400, 1), lot("b", 300, 1), lot("c", 60, 1)], someDay(2, 1, 1));
  assert.deepEqual(["a", "b", "c"].map((id) => at(blocked, id)), ["day:1-1", "people", "people"]);
  // The normal time of N/S is used before the OT of D/S.
  const night = planMpLines(GATE, [lot("a", 400, 1), lot("b", 150, 1)], { day: someOt(2, 1, 1), night: normal(1, 1) });
  assert.equal(at(night, "b"), "night:1-1");
});

test("OT lines given to MP groups are only for those groups", () => {
  const lots = [lot("a", 479, 1), lot("b", 479, 5), lot("c", 479, 5)];
  const day = (otMp: Record<string, number>, count: number): MpShifts => ({ day: { ...someOt(4, 24, count), otMp }, night: OFF });
  const places = (shifts: MpShifts) => { const plan = planMpLines(GATE, lots, shifts); return lots.map(({ id }) => at(plan, id)); };
  assert.deepEqual(places(day({ 5: 2 }, 2)), ["ot_lines", "day:5-1", "day:5-2"]);
  assert.deepEqual(places(day({ 1: 1, 5: 1 }, 2)), ["day:1-1", "day:5-1", "ot_lines"]);
  // What is left of the OT also stays in its group.
  const more = [lot("a", 400, 1), lot("b", 150, 1)];
  assert.equal(at(planMpLines(GATE, more, { day: { ...someOt(2, 1, 1), otMp: { 5: 1 } }, night: OFF }), "b"), "people");
  assert.equal(at(planMpLines(GATE, more, { day: { ...someOt(2, 1, 1), otMp: { 1: 1 } }, night: OFF }), "b"), "day:1-1");
});

test("the advice opens OT on the fewest lines that help, and more of them when some already have it", () => {
  const text = (lots: MpLot[], shifts: MpShifts) => mpAdviceText(adviseMpDay(GATE, lots, shifts))[0];
  const long = [lot("a", 479, 1), lot("b", 479, 2), lot("c", 100, 5)];
  assert.equal(text(long.slice(0, 1), dayOnly(4, 24)), "Open OT on 1 line of D/S for MP 1");
  assert.equal(text(long, dayOnly(4, 24)), "Open OT on 2 lines of D/S for MP 1 and MP 2");
  assert.equal(text(long, someDay(4, 24, 1)), "Open OT on 2 lines of D/S for MP 1 and MP 2");
  // The OT line was given to a group that does not need it: the same number of lines, for the right group.
  const wrong = { ...someDay(4, 24, 1), day: { ...someOt(4, 24, 1), otMp: { 5: 1 } } };
  assert.equal(text(long.slice(0, 1), wrong), "Open OT on 1 line of D/S for MP 1");
  // OT on every line names no group.
  assert.equal(text(long.slice(0, 1), dayOnly(1, 24)), "Open OT on 1 line of D/S");
  assert.equal(adviseMpDay(GATE, long, someDay(4, 24, 2)), null);
});

test("a lot whose line needs more people than the shift has says so, instead of offering OT", () => {
  const shifts = dayOnly(2, 6);
  const [over] = planMpLines(GATE, [lot("a", 100, 7)], shifts).over;
  assert.equal(mpCauseText(over, shifts, GATE), "One MP 7 line needs 7 people, but the shift has 6. Add people or move the lot.");
});

test("a day short of lines that also has a lot longer than 445 minutes is told to open OT and add lines together", () => {
  const lots = [lot("a", 430, 4), lot("b", 430, 4), lot("long", 479, 1)];
  const advice = adviseMpDay(GATE, lots, dayOnly(1, 6));
  // OT alone still leaves one line for three lots; more lines alone never take the 479-minute lot.
  assert.deepEqual(advice, { ot: null, capacity: { lines: 3, people: 9, linesNow: 1, peopleNow: 6, withOt: ["day"] }, moveLots: 2, moveToOt: 1 });
  assert.equal(mpAdviceText(advice)[0], "Open OT on D/S and set lines 1 → 3 and people 6 → 9 per shift");
  assert.equal(planMpLines(GATE, lots, { day: withOt(3, 9), night: OFF }).overLots, 0);
});

test("the day dialog names each lot in no shift with its product, why, and what would help", () => {
  const capacity = { [GATE]: { [DATE]: capacityDay({ mc: 1, manpower: 6, capacityMin: 445 }, { open: false }) } };
  const of = (lots: LotItem[]) => mpDays(capacity, lots, { excludePassed: true }).get(`${GATE}|${DATE}`)!;
  const advice = (lots: LotItem[]) => mpAdviceText(adviseMpDay(GATE, of(lots).lots, of(lots).shifts));
  const long = [card("L1", 479.2, 1, { product: "VLO" }), card("ok", 100, 1, { product: "MCI" })];
  assert.deepEqual(mpOverGroups(of(long)), [{ mp: 1, cause: "needs_ot", lots: 1, products: [{ product: "VLO", lotNos: ["L1"], longestMin: 479.2 }], tooLong: true,
    why: "Needs 479 min, but a line has only 445 min in a normal shift. A lot cannot be split." }]);
  assert.deepEqual(advice(long), ["Open OT on 1 line of D/S", "Move 1 lot to a day with OT"]);
  const short = [card("a", 430, 4, { product: "A" }), card("b", 430, 4, { product: "B" }), card("c", 430, 4, { product: "B" }), card("d", 430, 4, { product: "A" })];
  assert.deepEqual(mpOverGroups(of(short)).map(({ products, tooLong }) => ({ products, tooLong })), [
    { products: [{ product: "B", lotNos: ["b", "c"], longestMin: 430 }, { product: "A", lotNos: ["d"], longestMin: 430 }], tooLong: false }]);
  assert.deepEqual(advice(short), ["Set lines 1 → 4 and people 6 → 16 per shift", "Move 3 lots to another day"]);
  assert.deepEqual(advice([card("ok", 100, 4)]), []);
});

test("today's time left has its own reason: it is not a reason for OT", () => {
  const today = mpShifts(GATE, capacityDay({ capacityMin: 445, timeLeft: 0.5 }, { open: false }))!;
  assert.deepEqual([today.day.lineMin, today.day.fullMin], [222.5, 445]);
  assert.equal(at(planMpLines(GATE, [lot("a", 300, 2)], today), "a"), "time_left");
  // A shift that ended takes nothing; a plan saved without its line count is not laid on lines.
  assert.equal(mpShifts(GATE, capacityDay({ capacityMin: 0, timeLeft: 0 }))!.day.open, false);
  assert.equal(mpShifts(GATE, capacityDay({ mc: undefined })), null);
});

test("the board's shifts of AT-FIN come from the lines; a blank MP counts 4 and other gates share minutes as before", () => {
  const capacity = { [GATE]: { [DATE]: capacityDay({}, { open: false }) }, "AT-FADL": { [DATE]: capacityDay({}, { open: false }) } };
  // b fits in the 890 minutes, but its line would need 4 people beside the 5 of MP 5; c needs only 3.
  const lots = [card("a", 300, 5), card("b", 300, null), card("c", 100, 3), card("zero", 0, 3, { loadReason: "missing_uph" }), card("done", 300, 5, { passedGate: true }),
    ...["x", "y"].map((id) => card(id, 300, null, { gate: "AT-FADL" }))];
  const result = allocateBoardShifts({ capacity }, lots, { excludePassed: true });
  assert.deepEqual(["a", "b", "c", "zero", "done", "x", "y"].map((id) => result.get(id)!.status), ["day", "over", "day", "no_load", "none", "day", "day"]);
  assert.deepEqual([result.get("a")!.mpLine, result.get("b")!.mpLine, result.get("x")!.mpLine], [{ mp: 5, no: 1 }, { mp: 4, no: null }, undefined]);
  assert.match(result.get("b")!.reason!, /needs 4/);
});

test("Save is stopped only on days from today where the change adds work over capacity", () => {
  const capacity = { [GATE]: { "2026-12-24": capacityDay({ mc: 1, capacityMin: 445 }, { open: false }), [DATE]: capacityDay({ mc: 1, capacityMin: 445 }, { open: false }) } };
  const plan = (lots: LotItem[]) => mpDays(capacity, lots, { excludePassed: true });
  const saved = [card("a", 400, 2), card("b", 400, 2), card("long", 700, 2), card("c", 400, 2, { plannedDate: "2026-12-24" })];
  assert.deepEqual(mpWorseDays(plan(saved), plan(saved), "2026-12-24"), [], "a day already over does not stop Save");
  const moved = saved.map((item) => (item.id === "c" ? { ...item, plannedDate: DATE } : item));
  const [worse, ...rest] = mpWorseDays(plan(saved), plan(moved), "2026-12-24");
  assert.deepEqual([rest.length, worse.date, worse.before, worse.after, worse.overLots], [0, DATE, 400, 800, 2]);
  assert.deepEqual(mpWorseDays(plan(moved), plan(saved), "2026-12-24"), [], "taking work off a full day is always allowed");
  assert.deepEqual(mpWorseDays(plan(saved), plan(moved), "2026-12-29"), [], "past days are not checked");
  const long = [...saved, card("long2", 700, 2)];
  assert.deepEqual(mpWorseDays(plan(saved), plan(long), "2026-12-24"), [], "a lot longer than 610 min only warns");
});
