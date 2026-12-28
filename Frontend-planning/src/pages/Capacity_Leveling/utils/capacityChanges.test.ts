/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { CapacityDay, GateArrivalRow, LevelingData, LotItem, ShiftCapacity } from "../types";
import { extraLine, shiftClockOf, type ExtraMachine } from "../../Planning_In_Gate/utils/extraLines.ts";
import { buildGrid } from "./levelingCalculations.ts";
import {
  adjustDay, cellWithChanges, changeMinutes, changesOnDate, dayAdjustment, lineCounts, lineCountText, peopleGateReason, withCapacityChanges,
} from "./capacityChanges.ts";

const DATE = "2026-12-29";
const shift = (value: Partial<ShiftCapacity> = {}): ShiftCapacity => ({ open: true, otOn: false, mc: 6, capacityMin: 2670, ...value });
/** FVAC: 6 lines, 445 min each in both shifts. */
const day = (dayShift: Partial<ShiftCapacity> = {}, night: Partial<ShiftCapacity> = {}, extra: Partial<CapacityDay> = {}): CapacityDay => {
  const shifts = { day: shift(dayShift), night: shift(night) };
  return { off: false, hasOt: false, capacityMin: (shifts.day.capacityMin ?? 0) + (shifts.night.open ? shifts.night.capacityMin ?? 0 : 0), shifts, ...extra };
};
const change = (value: Partial<ExtraMachine> = {}): ExtraMachine => ({
  id: "1", gate: "FVAC", date: DATE, mcNo: "Line 7", action: "open", startTime: "12:00", runUntil: "day", openedBy: "Tong", openedAt: "2026-12-28T04:32:00Z", ...value,
});
const minutesOf = (value: CapacityDay) => [value.shifts.day.capacityMin, value.shifts.night.capacityMin, value.capacityMin];

test("an opened line adds its share of the shift: 12:00-20:00 is 8 of 12 hours", () => {
  assert.deepEqual(minutesOf(adjustDay(day(), [change()], [])), [2966.67, 2670, 5636.67]);
  assert.deepEqual(minutesOf(adjustDay(day(), [change({ startTime: "08:00", runUntil: "night" })], [])), [3115, 3115, 6230]);
  // From 02:00 only the second half of N/S counts.
  assert.deepEqual(minutesOf(adjustDay(day(), [change({ startTime: "02:00", runUntil: "night" })], [])), [2670, 2892.5, 5562.5]);
});

test("a closed line loses the time from its start to the end of the shift chosen", () => {
  const stop = change({ action: "close", mcNo: "Line 2", startTime: "14:00" });
  assert.deepEqual(minutesOf(adjustDay(day(), [stop], [])), [2447.5, 2670, 5117.5]);
  assert.deepEqual(minutesOf(adjustDay(day(), [{ ...stop, startTime: "08:00", runUntil: "night" }], [])), [2225, 2225, 4450]);
  // Closing every line leaves 0, never less.
  const all = [1, 2, 3, 4, 5, 6].map((line) => change({ id: String(line), action: "close", mcNo: `Line ${line}`, startTime: "08:00", runUntil: "night" }));
  assert.deepEqual(minutesOf(adjustDay(day(), all, [])), [0, 0, 0]);
});

test("a change counts nothing when the setting already has it, the shift or date is closed, or capacity is unknown", () => {
  assert.deepEqual(minutesOf(adjustDay(day(), [change({ mcNo: "Line 3" })], [])), [2670, 2670, 5340]);
  assert.deepEqual(minutesOf(adjustDay(day(), [change({ action: "close", mcNo: "Line 9" })], [])), [2670, 2670, 5340]);
  const noNight = day({}, { open: false, capacityMin: 0, mc: undefined });
  assert.deepEqual(minutesOf(adjustDay(noNight, [change({ startTime: "08:00", runUntil: "night" })], [])), [3115, 0, 3115]);
  const off = day({ open: false }, { open: false }, { off: true, capacityMin: 0 });
  assert.equal(adjustDay(off, [change()], []), off);
  assert.equal(adjustDay(day({ capacityMin: null }), [change()], []).capacityMin, null);
  assert.equal(changeMinutes(day(), [change()], change(), []), 296.67);
  assert.equal(changeMinutes(day(), [change({ mcNo: "Line 3" })], change({ mcNo: "Line 3" }), []), 0);
  assert.equal(changeMinutes(undefined, [change()], change(), []), null);
});

test("AT-FVAC: only the machine's own type gains or loses minutes", () => {
  const typed = { mc: 3, capacityMin: 1335, mcNos: ["Q1", "P1", "P2"], mcTypeCapacityMin: { Q: 445, P: 890 } };
  const base = day(typed, typed, { mcTypeCapacityMin: { Q: 890, P: 1780 } });
  const machines = [["Q1", "Q-CURE"], ["Q2", "Q-CURE"], ["P1", "P-TYPE"], ["P2", "P-TYPE"], ["X", null]].map(([mcNo, mcType]) => ({ mcNo: mcNo!, mcType, gate: "AT-FVAC" }));
  const opened = adjustDay(base, [change({ mcNo: "Q2", startTime: "14:00" })], machines);
  assert.deepEqual([opened.shifts.day.mcTypeCapacityMin, opened.mcTypeCapacityMin, opened.capacityMin], [{ Q: 667.5, P: 890 }, { Q: 1112.5, P: 1780 }, 2892.5]);
  const closed = adjustDay(base, [change({ mcNo: "P2", action: "close", startTime: "08:00" })], machines);
  assert.deepEqual(closed.mcTypeCapacityMin, { Q: 890, P: 1335 });
  // A machine of no type adds to the gate only.
  assert.deepEqual(adjustDay(base, [change({ mcNo: "X", startTime: "08:00" })], machines).mcTypeCapacityMin, { Q: 890, P: 1780 });
});

const board = (): LevelingData => ({
  today: DATE, days: [DATE, "2026-12-30"].map((date) => ({ date, isWorking: true })), calendarDays: [DATE, "2026-12-30"].map((date) => ({ date, isWorking: true })),
  gates: [{ gate: "FVAC", group: "FPC", standardShiftMin: { day: 445, night: 445 } }],
  capacity: { FVAC: { [DATE]: day(), "2026-12-30": day() } }, requiredCapacity: { FVAC: { [DATE]: day(), "2026-12-30": day() } },
  cards: [], undatedArrivalCount: 0, loadBasis: "summary_gate_arrivals_v1", orphanMoves: [], undatedCount: 0, duplicateWorkCount: 0,
  calculationMethod: "", legacyPlanAvailable: false, revisions: [],
  arrivalRows: [{ workKey: "w", gate_name: "FVAC", lot_no: "L1", prd_name: "P", process_group: "EFPC_GEN", arrive_by: DATE, gate_state: "coming", route_runtime_min: 5126, pcs_lot: 1 } as unknown as GateArrivalRow],
}) as LevelingData;

test("the load grid counts a date's changes there only; Required and the loaded data stay as they were", () => {
  const data = board();
  assert.equal(withCapacityChanges(data, [], []), data);
  const next = withCapacityChanges(data, [change()], []);
  assert.deepEqual([next.capacity.FVAC[DATE].capacityMin, next.capacity.FVAC["2026-12-30"].capacityMin, data.capacity.FVAC[DATE].capacityMin], [5636.67, 5340, 5340]);
  assert.equal(next.requiredCapacity, data.requiredCapacity);
  const cells = (value: LevelingData, required = false) => buildGrid(value, [], required).map((item) => item.gates.FVAC);
  assert.deepEqual([cells(data)[0].pct, cells(next)[0].pct, cells(next, true)[0].pct], [96, 91, 96]);
  assert.deepEqual([cells(next)[0].machineChanges?.length, cells(next)[1].machineChanges, cells(next, true)[0].machineChanges], [1, undefined, undefined]);
  const cell = cellWithChanges(data, [] as LotItem[], "FVAC", DATE, [change()], []);
  assert.deepEqual([cell?.pct, cell?.capacityMin], [91, 5636.67]);
  // Every process group shows the same capacity.
  const grouped = withCapacityChanges({ ...data, capacityByGroup: { EFPC_GEN: data.capacity } as LevelingData["capacityByGroup"] }, [change()], []);
  assert.equal(grouped.capacityByGroup!.EFPC_GEN, grouped.capacity);
});

test("what can be opened and closed on a date follows the setting and the changes already made", () => {
  const plain = dayAdjustment(day(), [change()], []);
  assert.deepEqual(plain.open.map((choice) => choice.mcNo), ["Line 8"]);
  assert.deepEqual([plain.close.length, plain.runs, plain.named], [6, { day: true, night: true }, false]);
  const names = { mc: 2, capacityMin: 890, mcNos: ["M1", "M2"] };
  const machines = ["M1", "M2", "M3"].map((mcNo) => ({ mcNo, mcType: null }));
  const named = dayAdjustment(day(names, names), [change({ action: "close", mcNo: "M2" })], machines);
  assert.deepEqual([named.open.map((choice) => choice.mcNo), named.close.map((choice) => choice.mcNo), named.named], [["M3"], ["M1"], true]);
  assert.deepEqual(dayAdjustment(undefined, [], []).runs, { day: false, night: false });
});

test("the summary counts the lines running when a change starts, per shift when they differ", () => {
  const text = (value: CapacityDay, own: ExtraMachine, others: ExtraMachine[] = []) => lineCountText(lineCounts(value, own, others, [...others, own], []));
  assert.equal(text(day(), change()), "From 6 to 7 lines");
  assert.equal(text(day(), change({ mcNo: "Line 2", action: "close", runUntil: "night" })), "From 6 to 5 lines");
  assert.equal(text(day({}, { mc: 5, capacityMin: 2225 }), change({ runUntil: "night" })), "D/S 6 to 7, N/S 5 to 6 lines");
  // Another change counts only while it runs, and one the setting already has changes nothing.
  assert.equal(text(day(), change({ mcNo: "Line 8" }), [change({ id: "2", startTime: "08:00" })]), "From 7 to 8 lines");
  assert.equal(text(day(), change({ mcNo: "Line 8" }), [change({ id: "2", startTime: "20:00", runUntil: "night" })]), "From 6 to 7 lines");
  assert.equal(text(day(), change({ mcNo: "Line 3" })), "6 lines");
  // A shift the gate does not run is left out; a closed date has no count.
  assert.equal(text(day({}, { open: false, capacityMin: 0, mc: undefined }), change({ runUntil: "night" })), "From 6 to 7 lines");
  assert.equal(text(day({ mc: 1, capacityMin: 445 }), change({ mcNo: "Line 1", action: "close" })), "From 1 to 0 lines");
  assert.equal(text(day({ mc: 2, capacityMin: 890 }), change({ mcNo: "Line 1", action: "close" })), "From 2 to 1 line");
  assert.deepEqual(lineCounts(day({ open: false }, { open: false }, { off: true, capacityMin: 0 }), change(), [], [change()], []), []);
});

test("a calendar date names up to two changes of one gate, and counts more or several gates", () => {
  const added = change();
  const stopped = change({ id: "2", mcNo: "Line 2", action: "close", startTime: "20:00", runUntil: "night" });
  const other = change({ id: "3", gate: "FADL", mcNo: "Line 6", startTime: "08:00", runUntil: "night" });
  const all = [added, stopped, other, change({ id: "4", date: "2026-12-30" })];
  const on = (gates: string[], shifts: ("day" | "night")[], list = all) => changesOnDate(list, gates, shifts, DATE);
  assert.deepEqual(on(["FVAC"], ["day", "night"]), {
    marks: [{ text: "Line 7 added", action: "open" }, { text: "Line 2 stopped", action: "close" }],
    details: ["Line 7 added 12:00–20:00 by Tong", "Line 2 stopped 20:00–08:00 (30/12) by Tong"],
  });
  // Only what runs in the shift shown.
  assert.deepEqual([on(["FVAC"], ["day"])?.marks.map((mark) => mark.text), on(["FVAC"], ["night"])?.marks.map((mark) => mark.text)], [["Line 7 added"], ["Line 2 stopped"]]);
  assert.deepEqual(on(["FVAC"], ["day", "night"], [...all, change({ id: "5", mcNo: "Line 8" })])?.marks, [{ text: "3 changes", action: null }]);
  assert.deepEqual(on(["FVAC", "FADL"], ["day"]), {
    marks: [{ text: "2 changes", action: null }], details: ["FVAC: Line 7 added 12:00–20:00 by Tong", "FADL: Line 6 added 08:00–08:00 (30/12) by Tong"],
  });
  assert.equal(on(["FADL", "FIN"], ["day"], [other])?.marks[0].text, "1 change");
  assert.equal(on(["FIN"], ["day", "night"]), null);
});

test("gates that count people have no machine to add or stop", () => {
  assert.deepEqual(["FIN", "NON-FIN", "MFIN", "AT-FIN"].map((gate) => Boolean(peopleGateReason(gate))), [true, true, true, true]);
  assert.deepEqual(["FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FBLK", "MMOT"].map(peopleGateReason), [null, null, null, null, null, null]);
});

test("FPC-AUTO counts a change by its own shift hours, the same minutes as Planning In Gate's line", () => {
  // 6 lines: D/S 445 min and 165 min OT each, N/S 445 min without OT.
  const auto = day({ otOn: true, capacityMin: 3660, normalCapacityMin: 2670, otCapacityMin: 990 }, { normalCapacityMin: 2670, otCapacityMin: 0 });
  const clock = shiftClockOf("AT-FADL", auto);
  const full = { day: 610, night: 445 };
  for (const startTime of ["08:00", "14:00", "17:25", "18:40"]) for (const runUntil of ["day", "night"] as const) {
    const added = change({ gate: "AT-FADL", startTime, runUntil });
    const line = extraLine(added, full, null, null, clock);
    assert.deepEqual(minutesOf(adjustDay(auto, [added], [], clock)).slice(0, 2), [3660 + line.shiftMin.day!, 2670 + line.shiftMin.night!].map((value) => Math.round(value * 100) / 100), `${startTime} ${runUntil}`);
  }
  // From 17:25 only the OT is left: a line added gains 165 min and a line stopped loses them.
  assert.equal(changeMinutes(auto, [change({ startTime: "17:25" })], change({ startTime: "17:25" }), [], clock), 165);
  const stop = change({ action: "close", mcNo: "Line 2", startTime: "17:25" });
  assert.equal(changeMinutes(auto, [stop], stop, [], clock), -165);
  const data = { capacity: { "AT-FADL": { [DATE]: auto } } } as unknown as LevelingData;
  const shown = withCapacityChanges(data, [change({ gate: "AT-FADL", startTime: "17:25" })], []).capacity["AT-FADL"][DATE];
  assert.deepEqual([shown.shifts.day.capacityMin, shown.machineChanges?.[0].text], [3825, "Line 7 added 17:25–19:55"]);
  // N/S without OT ends at 04:45, so a stop until then takes nothing after it.
  assert.deepEqual(lineCounts(auto, { startTime: "14:00", runUntil: "night" }, [], [change({ startTime: "14:00", runUntil: "night" })], [], clock).map(({ shift: code, after }) => [code, after]), [["day", 7], ["night", 7]]);
});
