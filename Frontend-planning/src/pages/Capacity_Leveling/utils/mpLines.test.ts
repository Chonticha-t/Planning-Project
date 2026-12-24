import assert from "node:assert/strict";
import test from "node:test";
import type { CapacityDay, LotItem } from "../types";
import { allocateBoardShifts } from "./boardShiftAllocation.ts";
import { GATE_SHIFT_MIN, shiftMinutesPerMachine } from "./levelingCalculations.ts";
import { adviseMpDay, countsPeople, mpAdviceText, mpCauseText, mpDays, mpOverGroups, mpShiftPeople, mpShifts, mpShortText, mpWorseDays, planMpDay, planMpLines, type MpLot, type MpShifts } from "./mpLines.ts";

const GATE = "AT-FIN";
const DATE = "2026-12-28";
const OFF = { open: false, otOn: false, lines: 0, people: 0, lineMin: 0, fullMin: 445 };
const normal = (lines: number | null, people: number | null) => ({ open: true, otOn: false, lines, people, lineMin: 445, fullMin: 445 });
const withOt = (lines: number | null, people: number | null) => ({ open: true, otOn: true, lines, people, lineMin: 610, fullMin: 610 });
const dayOnly = (lines: number | null, people: number | null): MpShifts => ({ day: normal(lines, people), night: OFF });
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

test("no new line past the shift's people, or its lines where they are the limit; the lot goes to N/S, then over capacity", () => {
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
  assert.deepEqual(adviseMpDay(GATE, [lot("a", 458.6, 1)], shifts), { ot: { shifts: ["day"], overLots: 0 }, capacity: null, moveLots: 1, moveToOt: 1 });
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
  assert.equal(mpAdviceText(advice)[0], "Open OT on D/S and set max lines 1 → 3 and people 6 → 9 per shift");
  assert.equal(planMpLines(GATE, lots, { day: withOt(3, 9), night: OFF }).overLots, 0);
});

test("the day dialog names each lot in no shift with its product, why, and what would help", () => {
  const capacity = { [GATE]: { [DATE]: capacityDay({ mc: 1, manpower: 6, capacityMin: 445 }, { open: false }) } };
  const of = (lots: LotItem[]) => mpDays(capacity, lots, { excludePassed: true }).get(`${GATE}|${DATE}`)!;
  const advice = (lots: LotItem[]) => mpAdviceText(adviseMpDay(GATE, of(lots).lots, of(lots).shifts));
  const long = [card("L1", 479.2, 1, { product: "VLO" }), card("ok", 100, 1, { product: "MCI" })];
  assert.deepEqual(mpOverGroups(of(long)), [{ mp: 1, cause: "needs_ot", lots: 1, products: [{ product: "VLO", lotNos: ["L1"], longestMin: 479.2 }], tooLong: true,
    why: "Needs 479 min, but a line has only 445 min in a normal shift. A lot cannot be split." }]);
  assert.deepEqual(advice(long), ["Open OT on D/S", "Move 1 lot to a day with OT"]);
  const short = [card("a", 430, 4, { product: "A" }), card("b", 430, 4, { product: "B" }), card("c", 430, 4, { product: "B" }), card("d", 430, 4, { product: "A" })];
  assert.deepEqual(mpOverGroups(of(short)).map(({ products, tooLong }) => ({ products, tooLong })), [
    { products: [{ product: "B", lotNos: ["b", "c"], longestMin: 430 }, { product: "A", lotNos: ["d"], longestMin: 430 }], tooLong: false }]);
  assert.deepEqual(advice(short), ["Set max lines 1 → 4 and people 6 → 16 per shift", "Move 3 lots to another day"]);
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
  const oneLine = capacityDay({ mc: 1, manpower: 2, capacityMin: 445 }, { open: false });
  const capacity = { [GATE]: { "2026-12-24": oneLine, [DATE]: oneLine } };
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

test("a shift opens lines up to its people and its max lines, whichever comes first; a blank max is no limit", () => {
  const limits = (day: CapacityDay) => { const shifts = mpShifts(GATE, day)!; return [shifts.day.lines, shifts.night.lines]; };
  const blank = { mc: 1, isDefaultMc: true, capacityMin: 445 };
  assert.deepEqual(limits(capacityDay()), [2, 2]);
  assert.deepEqual(limits(capacityDay(blank, { open: false })), [null, 0]);
  // People missing on one open shift: a blank counts 1 line, or nothing would limit that shift.
  assert.deepEqual(limits(capacityDay(blank, { manpower: null })), [1, 2]);
  assert.deepEqual([countsPeople(GATE, capacityDay()), countsPeople(GATE, capacityDay({ manpower: null })), countsPeople("AT-FADL", capacityDay())], [true, false, false]);
  // 0 lines still means the shift runs nothing.
  assert.equal(mpShifts(GATE, capacityDay({ mc: 0, capacityMin: 0 }))!.day.open, false);
  // 8 people could run two MP 4 lines, but at most one may open: the second lot fits nowhere, yet no people are missing.
  const on = (day: object) => { const { plan, people } = mpDays({ [GATE]: { [DATE]: capacityDay(day, { open: false }) } }, [card("a", 400, 4), card("b", 400, 4)]).get(`${GATE}|${DATE}`)!;
    return [plan.over.map((item) => item.cause), plan.shifts.day.linesUsed, people]; };
  assert.deepEqual(on({ mc: 1, capacityMin: 445 }), [["lines"], 1, { needed: 4, available: 8, pct: 50 }]);
  assert.deepEqual(on({}), [[], 2, { needed: 8, available: 8, pct: 100 }]);
  assert.deepEqual(on(blank), [[], 2, { needed: 8, available: 8, pct: 100 }]);
});

test("AT-FIN's % is the people its lines need ÷ the people there, over 100% only when a lot found none", () => {
  const people = (lots: MpLot[], shifts: MpShifts) => planMpDay(GATE, DATE, lots, shifts).people;
  const both = (count: number): MpShifts => ({ day: normal(null, count), night: normal(null, count) });
  const lines = (mp: number, count: number) => Array.from({ length: count }, (_, index) => lot(`${mp}-${index}`, 430, mp));
  // 24 of 24 people is 100%, 0 of 24 is 0%.
  assert.deepEqual(people(lines(4, 6), dayOnly(null, 24)), { needed: 24, available: 24, pct: 100 });
  assert.deepEqual(people([], dayOnly(null, 24)), { needed: 0, available: 24, pct: 0 });
  assert.deepEqual(people([...lines(4, 5), ...lines(3, 1)], dayOnly(null, 24)), { needed: 23, available: 24, pct: 96 });
  // Two open shifts: both shifts' people are there.
  assert.deepEqual(people(lines(4, 5), both(24)), { needed: 20, available: 48, pct: 42 });
  // A second lot on a line needs nobody more.
  assert.equal(people([lot("a", 200, 4), lot("b", 200, 4)], dayOnly(null, 24))?.needed, 4);
  assert.deepEqual(people([...lines(4, 4), lot("long", 479, 1)], both(24)), { needed: 16, available: 48, pct: 33 }, "a lot that needs OT asks for nobody");
  // Short of people: the lots that found none count as the lines they would need.
  assert.deepEqual(people(lines(4, 7), dayOnly(null, 24)), { needed: 28, available: 24, pct: 117 });
  // Those left idle are not counted as needed: MP 7 finds 3 of its 7 people.
  assert.deepEqual(people([...lines(5, 1), ...lines(4, 1), ...lines(7, 2)], dayOnly(null, 12)), { needed: 23, available: 12, pct: 192 });
  // 12 of 14 people would do, but the 3 left in each shift cannot run an MP 4 line: still short, so still over 100%.
  assert.deepEqual(people(lines(4, 3), both(7)), { needed: 15, available: 14, pct: 107 });
  // How many people are missing: nothing to say while everyone fits, a lot that needs OT included.
  const shortText = (lots: MpLot[], shifts: MpShifts) => mpShortText(planMpDay(GATE, DATE, lots, shifts));
  const crowded = [...lines(3, 1), ...lines(6, 1), ...lines(7, 2)];
  assert.equal(shortText(crowded, dayOnly(null, 20)), "3 people short (needs 23, has 20)");
  assert.equal(shortText(lines(4, 3), both(7)), "1 person short over both shifts (needs 15, has 14)");
  assert.equal(shortText([...lines(4, 5), lot("long", 479, 1)], dayOnly(null, 20)), null);
  assert.equal(shortText(lines(4, 3), dayOnly(2, null)), null);
  // Why a new line cannot open says how many are free; people free in a shift the lot may not use are not counted.
  const why = (lots: MpLot[], shifts: MpShifts) => mpOverGroups(planMpDay(GATE, DATE, lots, shifts)).map((group) => group.why);
  assert.deepEqual(why(crowded, dayOnly(null, 20)), ["No room on the MP 7 lines, and not enough free people to open one more (needs 7, only 4 free)."]);
  assert.deepEqual(why(lines(4, 3), dayOnly(null, 8)), ["No room on the MP 4 lines, and not enough free people to open one more (needs 4, none free)."]);
  assert.deepEqual(why(lines(4, 3).map((item) => ({ ...item, night: true })), both(9)), ["No room on the MP 4 lines, and not enough free people to open one more (needs 4, only 1 free)."]);
  // At its max lines and out of people too: more lines alone would not help, so the people count as missing.
  assert.deepEqual(people(lines(4, 3), dayOnly(2, 8)), { needed: 12, available: 8, pct: 150 });
  // D/S has the people but not the line, N/S not the people: a line would do, so nobody is missing.
  const mixed: MpShifts = { day: normal(1, 24), night: normal(null, 3) };
  assert.deepEqual(people(lines(4, 2), mixed), { needed: 4, available: 27, pct: 15 });
  assert.equal(mpAdviceText(adviseMpDay(GATE, lines(4, 2), mixed))[0], "Set people 3 → 4 per shift", "D/S keeps its max lines");
  assert.deepEqual(why(lines(4, 3), dayOnly(2, 24)), ["No room on the MP 4 lines, and the max lines are already open."]);
  // Nobody at the gate, or no people entered: no people %.
  assert.deepEqual(people(lines(4, 1), dayOnly(null, 0)), { needed: 4, available: 0, pct: 0 });
  assert.equal(people(lines(4, 1), dayOnly(2, null)), null);
});

test("advice names people only, and raises the shift that has fewer", () => {
  const lots = [lot("a", 430, 4), lot("b", 430, 4), lot("c", 430, 4), lot("d", 430, 4)];
  const advice = adviseMpDay(GATE, lots, { day: normal(null, 8), night: normal(null, 4) });
  assert.deepEqual(advice?.capacity, { lines: null, people: 8, linesNow: null, peopleNow: 4, withOt: [] });
  assert.deepEqual(mpAdviceText(advice), ["Set people 4 → 8 per shift", "Move 1 lot to another day"]);
});

test("a shift's people are counted once per line of the cards in it", () => {
  const capacity = { [GATE]: { [DATE]: capacityDay({ manpower: 8 }, { open: false }) } };
  const allocations = allocateBoardShifts({ capacity }, [card("a", 200, 4), card("b", 200, 4), card("c", 400, 4), card("d", 400, 4)], { excludePassed: true });
  assert.equal(mpShiftPeople(allocations.values(), "day"), 8);
  assert.equal(mpShiftPeople(allocations.values(), "night"), 0);
});
