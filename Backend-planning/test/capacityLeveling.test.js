const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const {
  LEVELING_GATES, GATE_GROUP, CAPACITY_RESOURCE_GROUPS, DEFAULT_SHIFT, SHIFT_FIXED_MIN, MANPOWER_GATES, MANPOWER_ONLY_GATES, LINE_MP_GATES, ValidationError, shiftMinutesPerMachine, effectiveShift, dayCapacity,
  buildCapacityConfig, capacityGridsByGroup, parseSettingsPayload, occupancyCalendarRange, parsePlanPayload, isDate, arrivalWorkKey, buildArrivalCards, arrivalEndDate,
  attachRouteRuntimes, dropUnroutedFromSnapshot, normalizeMcTypeKey, attachProductMachineMeta, routeRuntimeBasis, carryMovesToNewCards, renameMoveHistory, firstDayOfPreviousMonth, keepPassedLockedRows, resolveBoardCardOrder,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLeveling");
const { createCapacityLevelingRouter, PLAN_METHOD } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingRouter");
const { buildSavedMoveHistory, findReorderedBoardIds, HISTORY_LIMIT } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingHistory");
const { createPlanStore, createMemoryPlanQueries } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingStore");
const {
  buildRevisionCards, cardsSignature, cardRowsById, baselineRowsFor, restoreChanges, gateView,
} = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingPlanMerge");

const shift = (overrides = {}) => ({ ...DEFAULT_SHIFT, mcLines: 1, specialDays: {}, ...overrides });
const gate = (day = {}, night = {}) => ({ gate: "FVAC", group: "FPC", shifts: { day: shift(day), night: shift(night) } });

test("the default 540-minute shift gives 465 minutes with OT closed and 615 with its 150 OT minutes open, after the fixed 10 minutes on both shifts", () => {
  // A fixed 10 minutes comes off every shift, Day and Night, whatever its breaks.
  assert.deepEqual(SHIFT_FIXED_MIN, { day: 10, night: 10 });
  for (const code of ["day", "night"]) {
    assert.equal(shiftMinutesPerMachine(shift(), code), 465, code);
    assert.equal(shiftMinutesPerMachine(shift({ otEnabled: true }), code), 615, code);
    assert.equal(shiftMinutesPerMachine(shift({ lunch: false }), code), 510, code);
    assert.equal(shiftMinutesPerMachine(shift({ break1: false, break2: false, lunch: false }), code), 530, code);
  }
});

test("a shift whose breaks and the fixed 10 minutes exceed its minutes is rejected", () => {
  const input = { enabled: true, mcLines: 1, manpower: 1, minPerShift: 60, otEnabled: false, otMinutes: 0,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 35, efficiency: 1 };
  // 50 minutes of breaks plus the fixed 10 fit a 60-minute shift; 55 minutes do not, on either shift.
  const fits = { ...input, lunchMin: 30 };
  assert.doesNotThrow(() => parseSettingsPayload({ gates: [{ gate: "FADL", shifts: { day: fits, night: fits } }] }));
  assert.throws(() => parseSettingsPayload({ gates: [{ gate: "FADL", shifts: { day: input, night: fits } }] }),
    /FADL day breaks and the fixed 10 minutes exceed the shift minutes/);
  assert.throws(() => parseSettingsPayload({ gates: [{ gate: "FADL", shifts: { day: fits, night: input } }] }),
    /FADL night breaks and the fixed 10 minutes exceed the shift minutes/);
});

test("daily capacity sums both shifts and multiplies by MC and efficiency", () => {
  assert.equal(dayCapacity(gate({ mcLines: 2 }, { mcLines: 2 }), "2026-11-16", true).capacityMin, 2 * 465 + 2 * 465);
  assert.equal(dayCapacity(gate({ mcLines: 2, otEnabled: true }, { mcLines: 1 }), "2026-11-16", true).capacityMin, 2 * 615 + 465);
  assert.equal(dayCapacity(gate({ efficiency: 0.85 }, { enabled: false }), "2026-11-16", true).capacityMin, 395.25);
});

test("FADL and AT-FADL multiply MC by manpower; other gates and a shift without manpower use MC alone", () => {
  assert.deepEqual([...MANPOWER_GATES], ["FADL", "AT-FADL"]);
  const at = (name, day, night = day) => ({ ...gate(day, night), gate: name });
  // FADL: 5 MC × 4 people × 465 (Day) + 5 × 4 × 465 (Night).
  const fadl = dayCapacity(at("FADL", { mcLines: 5, manpower: 4 }), "2026-12-14", true);
  assert.deepEqual([fadl.shifts.day.capacityMin, fadl.shifts.night.capacityMin, fadl.capacityMin], [9300, 9300, 18600]);
  // Efficiency, OT and a Daily MC still apply on top; the Daily MC replaces MC, not manpower.
  assert.equal(dayCapacity(at("FADL", { mcLines: 5, manpower: 4, efficiency: 0.5, otEnabled: true }, { enabled: false }), "2026-12-14", true).capacityMin, 5 * 4 * 0.5 * 615);
  assert.equal(dayCapacity(at("FADL", { mcLines: 5, manpower: 4, specialMc: { "2026-12-14": 2 } }, { enabled: false }), "2026-12-14", true).capacityMin, 2 * 4 * 465);
  // No manpower entered: MC alone. Manpower 0 leaves the open shift with no capacity.
  // The shift says when its count is the date's own Daily MC (Adjust capacity shows it).
  const daily = dayCapacity(at("FADL", { mcLines: 5, specialMc: { "2026-12-14": 2 } }, { mcLines: 5 }), "2026-12-14", true).shifts;
  assert.deepEqual([daily.day.mc, daily.day.dailyMc, daily.night.mc, daily.night.dailyMc], [2, true, 5, undefined]);
  assert.equal(dayCapacity(at("FADL", { mcLines: 5, manpower: null }, { enabled: false }), "2026-12-14", true).capacityMin, 5 * 465);
  assert.equal(dayCapacity(at("FADL", { mcLines: 5, manpower: 0 }, { enabled: false }), "2026-12-14", true).capacityMin, 0);
  // AT-FADL: 4 lines × 3 man (Man / Line) × 465; a Daily MC sets the lines open that day.
  const atFadl = dayCapacity(at("AT-FADL", { mcLines: 4, manpower: 3 }), "2026-12-14", true);
  assert.deepEqual([atFadl.shifts.day.capacityMin, atFadl.capacityMin], [5580, 11160]);
  assert.equal(dayCapacity(at("AT-FADL", { mcLines: 4, manpower: 3, specialMc: { "2026-12-14": 2 } }, { enabled: false }), "2026-12-14", true).capacityMin, 2 * 3 * 465);
  // AT-FIN: 2 lines × its fixed 445 (610 with OT); manpower is for information only (each product's MP is in its load).
  assert.equal(dayCapacity(at("AT-FIN", { mcLines: 2, manpower: 2 }, { enabled: false }), "2026-12-14", true).capacityMin, 2 * 445);
  assert.equal(dayCapacity(at("AT-FIN", { mcLines: 2, otEnabled: true }, { enabled: false }), "2026-12-14", true).capacityMin, 2 * 610);
  // NON-FADL and every other gate ignore manpower.
  for (const name of ["NON-FADL", "FVAC", "MMOT"]) {
    assert.equal(dayCapacity(at(name, { mcLines: 5, manpower: 4 }), "2026-12-14", true).capacityMin, 5 * 930, name);
  }
  // From the saved rows too.
  const rows = [row({ mc: 5, manpower: 4 }), row({ shift_code: "night", mc: 5, manpower: 4 })];
  const grids = capacityGridsByGroup(buildCapacityConfig(rows), [{ date: "2026-12-14", isWorking: true }]);
  assert.equal(grids.combined.FADL["2026-12-14"].capacityMin, 18600);
});

test("the FIN gates count manpower instead of MC; MC and Daily MC do not change their capacity", () => {
  assert.deepEqual([...MANPOWER_ONLY_GATES], ["FIN", "NON-FIN", "MFIN"]);
  const at = (name, day, night = day) => ({ ...gate(day, night), gate: name });
  for (const name of MANPOWER_ONLY_GATES) {
    const cap = dayCapacity(at(name, { mcLines: 9, manpower: 3, specialMc: { "2026-12-14": 2 } }), "2026-12-14", true);
    assert.equal(cap.capacityMin, 3 * 930, name);
    assert.equal(cap.isDefaultMc, false, name);
  }
  // No manpower entered counts 1, also with no MC; efficiency and OT still apply.
  const blank = dayCapacity(at("FIN", { mcLines: null, manpower: null }), "2026-12-14", true);
  assert.deepEqual([blank.capacityMin, blank.isDefaultMc], [930, false]);
  assert.equal(dayCapacity(at("MFIN", { manpower: 2, efficiency: 0.5, otEnabled: true }, { enabled: false }), "2026-12-14", true).capacityMin, 2 * 0.5 * 615);
});

test("missing MC defaults to 1 machine and marks isDefaultMc instead of null capacity", () => {
  const result = dayCapacity(gate({ mcLines: null }), "2026-11-16", true);
  assert.equal(result.capacityMin, 930);
  assert.equal(result.isDefaultMc, true);
  assert.equal(result.shifts.day.isDefaultMc, true);
  assert.equal(result.off, false);
});

test("holidays and closed shifts are OFF; special days override one shift only", () => {
  assert.deepEqual(effectiveShift(shift(), { isWorkingDay: false }), { open: false, otOn: false, capacityMin: 0, isDefaultMc: false });
  assert.equal(dayCapacity(gate(), "2026-11-15", false).off, true);
  const special = gate({ specialDays: { "2026-11-15": "ot", "2026-11-16": "off", "2026-11-17": "work" } }, { otEnabled: true });
  // OT day opens the day shift on a holiday; the night shift keeps following the calendar.
  assert.deepEqual([dayCapacity(special, "2026-11-15", false).capacityMin, dayCapacity(special, "2026-11-15", false).hasOt], [615, true]);
  // Day off closes the day shift only.
  assert.equal(dayCapacity(special, "2026-11-16", true).capacityMin, 615);
  // Normal day runs without OT even though it would otherwise follow the shift default.
  assert.equal(dayCapacity(gate({ otEnabled: true, specialDays: { "2026-11-17": "work" } }, { enabled: false }), "2026-11-17", true).capacityMin, 465);
});

test("effectiveShift and dayCapacity expose normalCapacityMin and otCapacityMin for open shifts", () => {
  // Normal working shift without OT: all capacity is normal, OT is 0.
  const normal = dayCapacity(gate({ mcLines: 2 }, { enabled: false }), "2026-11-16", true);
  assert.deepEqual([normal.shifts.day.capacityMin, normal.shifts.day.normalCapacityMin, normal.shifts.day.otCapacityMin], [930, 930, 0]);
  // Normal working shift with OT and efficiency: splits cleanly and sums to capacityMin.
  const withOt = dayCapacity(gate({ mcLines: 2, otEnabled: true, efficiency: 0.9 }, { enabled: false }), "2026-11-16", true);
  assert.deepEqual([withOt.shifts.day.capacityMin, withOt.shifts.day.normalCapacityMin, withOt.shifts.day.otCapacityMin], [1107, 837, 270]);
  // Holiday reopened with Special Day OT still exposes both normal and OT capacity.
  const holidayOt = dayCapacity(gate({ mcLines: 1, specialDays: { "2026-11-15": "ot" } }, { enabled: false }), "2026-11-15", false);
  assert.deepEqual([holidayOt.shifts.day.capacityMin, holidayOt.shifts.day.normalCapacityMin, holidayOt.shifts.day.otCapacityMin], [615, 465, 150]);
  // AT-FIN fixed minutes (445 normal, 610 with OT -> 165 OT per line).
  const atFin = dayCapacity({ gate: "AT-FIN", group: "FPC", shifts: { day: shift({ mcLines: 2, otEnabled: true }), night: shift({ mcLines: 2 }) } }, "2026-12-14", true);
  assert.deepEqual([atFin.shifts.day.capacityMin, atFin.shifts.day.normalCapacityMin, atFin.shifts.day.otCapacityMin], [1220, 890, 330]);
  assert.deepEqual([atFin.shifts.night.capacityMin, atFin.shifts.night.normalCapacityMin, atFin.shifts.night.otCapacityMin], [890, 890, 0]);
});

test("a per-shift calendar closes only the Holiday shift, and special days still override it", () => {
  const nightOff = { day: true, night: false };
  const result = dayCapacity(gate(), "2026-12-19", nightOff);
  assert.deepEqual([result.off, result.shifts.day.open, result.shifts.night.open, result.capacityMin], [false, true, false, 465]);
  assert.equal(dayCapacity(gate(), "2026-12-19", { day: false, night: false }).off, true);
  // Special Day "Normal" reopens the Holiday night; "Off" on the day closes the only open shift.
  assert.equal(dayCapacity(gate({}, { specialDays: { "2026-12-19": "work" } }), "2026-12-19", nightOff).capacityMin, 930);
  assert.equal(dayCapacity(gate({ specialDays: { "2026-12-19": "off" } }), "2026-12-19", nightOff).off, true);
});

// A planning.capacity_setting row (one per gate and shift) and a planning.capacity_special_day row.
const row = (overrides = {}) => ({
  gate_name: "FADL", shift_code: "day", is_open: true, mc: null, manpower: 1, shift_minutes: 540, ot_on: false,
  ot_minutes: 150, break1_on: true, break1_minutes: 10, break2_on: true, break2_minutes: 10,
  lunch_on: true, lunch_minutes: 45, efficiency: 1, ...overrides,
});
const special = (date, overrides = {}) => ({
  gate_name: "FADL", shift_code: "day", special_date: date, day_type: null, mc: null, ...overrides,
});

test("settings cover only leveled gates and special days support optional per-date MC overrides", () => {
  const config = buildCapacityConfig([row({ mc: 3 })], [
    special("2026-11-21", { day_type: "ot" }),
    special("2026-11-22", { day_type: "off" }),
    special("2026-11-23", { day_type: "ot", mc: 9 }),
    special("2026-11-24", { mc: 5 }),
    special("2026-11-25", { shift_code: "night", day_type: "off" }),
    special("2026-11-26", { gate_name: "FIN", day_type: "off" }),
  ]);
  assert.deepEqual(config.map((item) => item.gate), LEVELING_GATES);
  assert.ok(!config.some((item) => ["FFPC", "MFPC", "W/H", "MW/H"].includes(item.gate)));
  const fadl = config.find((item) => item.gate === "FADL");
  assert.deepEqual(fadl.shifts.day.specialDays, { "2026-11-21": "ot", "2026-11-22": "off", "2026-11-23": "ot" });
  assert.deepEqual(fadl.shifts.day.specialMc, { "2026-11-23": 9, "2026-11-24": 5 });
  assert.deepEqual(fadl.shifts.night.specialDays, { "2026-11-25": "off" });
  assert.deepEqual(config.find((item) => item.gate === "FIN").shifts.day.specialDays, { "2026-11-26": "off" });
  // A special day without a machine count keeps the gate's MC.
  assert.equal(dayCapacity(fadl, "2026-11-21", false).shifts.day.capacityMin, 3 * 615);
  // A special day's machine count applies to that date only.
  assert.equal(dayCapacity(fadl, "2026-11-23", false).shifts.day.capacityMin, 9 * 615);
  // Gates without a saved row fall back to the default with OT closed and 1 MC.
  assert.deepEqual([fadl.shifts.night.otEnabled, fadl.shifts.night.mcLines, fadl.shifts.night.manpower], [false, 1, 1]);
  assert.ok(!("settingId" in fadl.shifts.day));
});

test("the FPC-NON gates are leveled FPC gates in route order, and every Process Group reads the gate's own capacity", () => {
  for (const name of ["NON-FADL", "NON-FBLK", "NON-FIN"]) {
    assert.ok(LEVELING_GATES.includes(name), name);
    assert.equal(GATE_GROUP[name], "FPC", name);
  }
  const order = ["NON-FADL", "NON-FBLK", "NON-FIN"].map((name) => LEVELING_GATES.indexOf(name));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "FADL before FBLK before FIN");
  assert.ok(CAPACITY_RESOURCE_GROUPS.includes("EFPC_NON"));

  // NON-FBLK saved with 2 MC; FADL keeps the default 1 MC.
  const rows = [row({ gate_name: "NON-FBLK", mc: 2 }), row({ gate_name: "NON-FBLK", shift_code: "night", mc: 2 })];
  const days = [{ date: "2026-12-14", isWorking: true }];
  const grids = capacityGridsByGroup(buildCapacityConfig(rows), days);
  assert.equal(grids.byGroup.EFPC_NON["NON-FBLK"]["2026-12-14"].capacityMin, 2 * 930);
  assert.equal(grids.combined["NON-FBLK"]["2026-12-14"].capacityMin, 2 * 930);
  assert.equal(grids.combined.FADL["2026-12-14"].capacityMin, 930);
  for (const group of CAPACITY_RESOURCE_GROUPS) assert.equal(grids.byGroup[group], grids.combined, group);
});

test("settings payload accepts empty MC and rejects impossible shifts", () => {
  const input = { enabled: true, mcLines: "", manpower: null, minPerShift: 540, otEnabled: false, otMinutes: 180,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45 };
  const [parsed] = parseSettingsPayload({ gates: [{ gate: "FIN", shifts: { day: input, night: { ...input, mcLines: 2 } } }] });
  assert.deepEqual([parsed.shifts.day.mcLines, parsed.shifts.night.mcLines, parsed.shifts.day.efficiency], [null, 2, 1]);
  const bad = (patch, gateName = "FIN") => () => parseSettingsPayload({ gates: [{ gate: gateName, shifts: { day: { ...input, ...patch }, night: input } }] });
  assert.throws(bad({ lunchMin: 600 }), ValidationError);
  assert.throws(bad({ minPerShift: 1300 }), ValidationError);
  assert.throws(bad({ mcLines: -1 }), ValidationError);
  assert.throws(bad({}, "FFPC"), ValidationError);
});

const work = (overrides = {}) => ({
  prd_name: "PRD-A", item: "94-1", lot_no: "L001", due_date: "2026-11-25", status: "production plan", qty: 1000,
  sheets: 84, gate_name: "FADL", gate_state: "in_gate", process_group: "EFPC_GEN", prd_category: "FPC",
  current_gate: "FADL", proc_disp: "A", is_hold: false, arrive_by: "2026-11-16", must_out: "2026-11-17",
  prev_gate: "FVAC", prev_must_out: "2026-11-16", next_gate: "FIN", next_must_out: "2026-11-19",
  lead_days: 2, ...overrides,
});

test("AT-FIN load is pcs_lot / (uph × the product's MP) × 60 line-minutes; a blank or bad MP counts 4", () => {
  assert.deepEqual(LINE_MP_GATES, { "AT-FIN": 4 });
  // ICI-076S-1B in the IE sheet: UPH 1,570 per person, MP 2, 1,000 pcs a lot -> 19.11 line-minutes.
  const hr = 1000 / 1570;
  const routeRows = [
    { prd_name: "ICI", gate_name: "AT-FIN", runtime_per_hr: hr, pcs_lot: 1000, mp: 2 },
    { prd_name: "EPP", gate_name: "AT-FIN", runtime_per_hr: 4, pcs_lot: 1000, mp: null },
    { prd_name: "BAD", gate_name: "AT-FIN", runtime_per_hr: 4, pcs_lot: 1000, mp: "0" },
    // Other gates never divide, even with an mp.
    { prd_name: "ICI", gate_name: "AT-FADL", runtime_per_hr: 1, pcs_lot: 1000, mp: 3 },
  ];
  const rows = attachRouteRuntimes([
    work({ prd_name: "ICI", gate_name: "AT-FIN" }),
    work({ lot_no: "L2", prd_name: "EPP", gate_name: "AT-FIN" }),
    work({ lot_no: "L3", prd_name: "BAD", gate_name: "AT-FIN" }),
    work({ lot_no: "L4", prd_name: "ICI", gate_name: "AT-FADL" }),
  ], routeRows);
  assert.deepEqual(rows.map((row) => row.route_runtime_min), [19.11, 60, 60, 60]);
  // The lot's people (MP) go with the row for the people check; other gates carry none.
  assert.deepEqual(rows.map((row) => row.route_mp), [2, 4, 4, undefined]);
});

test("AT-FIN people capacity is the shift's manpower × minutes; without manpower there is no people check", () => {
  const atFin = (day, night) => ({ gate: "AT-FIN", group: "FPC", shifts: { day: shift(day), night: shift(night) } });
  // 2 lines, 6 people a shift, AT-FIN's fixed 445 minutes -> lines 1,780, people 5,340 a day.
  const both = dayCapacity(atFin({ mcLines: 2, manpower: 6 }, { mcLines: 2, manpower: 6 }), "2026-12-21", true);
  assert.equal(both.capacityMin, 1780);
  assert.equal(both.peopleCapacityMin, 5340);
  assert.equal(both.shifts.day.peopleCapacityMin, 2670);
  // One open shift without manpower: the day has no people check.
  const partial = dayCapacity(atFin({ mcLines: 2, manpower: 6 }, { mcLines: 2, manpower: null }), "2026-12-21", true);
  assert.equal(partial.peopleCapacityMin, undefined);
  // A closed night does not count against it.
  const dayOnly = dayCapacity(atFin({ mcLines: 2, manpower: 6 }, { enabled: false, manpower: null }), "2026-12-21", true);
  assert.equal(dayOnly.peopleCapacityMin, 2670);
  // Other gates never get one.
  assert.equal(dayCapacity({ ...atFin({ manpower: 6 }, { manpower: 6 }), gate: "AT-FADL" }, "2026-12-21", true).peopleCapacityMin, undefined);
});

test("gate process runtime (pcs_lot / uph * 60) drives load; missing UPH and gates outside routing add 0 with reason", () => {
  const routeRows = [
    // One row per gate group (the gate's own process, ROUTE_RUNTIME_SQL); AT-FIN keeps its own name
    // while MMOT1 maps to MMOT. AT-FIN divides by the product's MP (prd_process_resource, readRouteRows).
    { prd_name: "PRD-A", gate_name: "FADL", runtime_per_hr: 4, pcs_lot: 2000 },
    { prd_name: "PRD-A", gate_name: "AT-FIN", runtime_per_hr: 6.15, pcs_lot: 2000, mp: 2 },
    { prd_name: "PRD-S", gate_name: "MMOT1", runtime_per_hr: null, pcs_lot: 2000 },
  ];
  const rows = attachRouteRuntimes([
    work(),
    work({ lot_no: "L002", gate_name: "AT-FIN" }),
    // FIN is not AT-FIN: PRD-A never visits the GEN line FIN.
    work({ lot_no: "L006", gate_name: "FIN" }),
    // PRD-A is routed but never visits FVAC: Summary Gate's category route row has no card, lot or Need WIP.
    work({ lot_no: "L003", gate_name: "FVAC" }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip", gate_name: "FVAC" }),
    work({ lot_no: "L004", prd_name: "PRD-S", gate_name: "MMOT" }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip", qty: 1000 }),
    // A product without any routing keeps its rows; nothing proves the gate is skipped.
    work({ lot_no: "L005", prd_name: "PRD-X", gate_name: "FVAC" }),
  ], routeRows);
  assert.deepEqual(rows.map((row) => [row.prd_name, row.gate_name, row.route_runtime_min, row.route_load_reason]), [
    ["PRD-A", "FADL", 240, "runtime"],
    ["PRD-A", "AT-FIN", 184.5, "runtime"],
    ["PRD-S", "MMOT", null, "missing_uph"],
    ["PRD-A", "FADL", null, null],
    ["PRD-X", "FVAC", null, "not_in_routing"],
  ]);
  const { cards } = buildArrivalCards(rows, [], "2026-11-12");
  // Summary Gate lead_days is still 2 (the arrow out of FADL) and only sets the occupancy window.
  // Input WIP (Need WIP) does not contribute to gate load (loadMin stays 0 so it can still be moved).
  assert.deepEqual(cards.map((card) => [card.gate, card.leadDays, card.loadMin, card.loadReason]), [
    ["FADL", 2, 240, "runtime"],
    ["AT-FIN", 2, 184.5, "runtime"],
    ["MMOT", 2, 0, "missing_uph"],
    ["FADL", 2, 0, null],
    ["FVAC", 2, 0, "not_in_routing"],
  ]);
  assert.equal(cards[0].routeRuntimeMin, 240);
  assert.equal(cards[3].routeRuntimeMin, null);
  assert.deepEqual(routeRuntimeBasis([work()]), { runtimeMin: 0, reason: "not_in_routing" });
});

test("arrival cards flag orphan moves, changed sources, undated rows and duplicate allocations", () => {
  const moves = [
    { work_key: arrivalWorkKey(work()), gate_name: "FADL", original_date: "2026-11-15", planned_date: "2026-11-18" },
    { work_key: "LOT:GONE@2026-11-16", gate_name: "FADL", prd_name: "PRD-A", lot_no: "GONE", due_date: "2026-11-25",
      original_date: "2026-11-16", planned_date: "2026-11-18" },
  ];
  const { cards, orphanMoves, undated, duplicates } = buildArrivalCards(
    [work(), work({ pri: 2 }), work({ lot_no: "L009", arrive_by: null })],
    moves,
    "2026-11-12"
  );
  assert.equal(cards[0].sourceChanged, true);
  assert.deepEqual(orphanMoves.map((move) => move.lotNo), ["GONE"]);
  assert.equal(undated, 1);
  assert.equal(duplicates, 1);
});

test("plan payload rejects past dates, unknown gates and repeated cards", () => {
  const move = { workKey: "LOT|L001|2026-11-25", gate: "FADL", plannedDate: "2026-11-18" };
  assert.equal(parsePlanPayload({ baseVersion: 2, moves: [move] }, "2026-11-12").moves.length, 1);
  assert.throws(() => parsePlanPayload({ moves: [{ ...move, plannedDate: "2026-11-11" }] }, "2026-11-12"), ValidationError);
  assert.throws(() => parsePlanPayload({ moves: [{ ...move, gate: "FFPC" }] }, "2026-11-12"), ValidationError);
  assert.throws(() => parsePlanPayload({ moves: [move, move] }, "2026-11-12"), ValidationError);
});

test("board order payload rejects invalid groups, duplicate cards and oversized input", () => {
  const group = { gate: "FADL", date: "2026-11-16", cardIds: ["card-1"] };
  for (const boardCardOrder of [null, {}, [null], [group, group],
    [{ ...group, gate: "UNKNOWN" }], [{ ...group, date: "2026-11-11" }],
    [{ ...group, date: "2026-02-30" }], [{ ...group, cardIds: [] }],
    [{ ...group, cardIds: ["card-1", "card-1"] }], [{ ...group, cardIds: [null] }],
    [{ ...group, cardIds: ["x".repeat(2049)] }], Array(5001).fill(group),
  ]) {
    assert.throws(() => parsePlanPayload({ moves: [], boardCardOrder }, "2026-11-12"), ValidationError);
  }
  assert.deepEqual(parsePlanPayload({ moves: [], boardCardOrder: [group] }, "2026-11-12").boardCardOrder, [group]);
});

// A scripted pool: each query is answered by the first matching rule and recorded. Saved plans
// live in an in-memory v2 plan store whose calls are logged as "/* plan-store:<name> */".
function fakePool(rules) {
  const log = [];
  const planQueries = createMemoryPlanQueries();
  const query = async (sql, params) => {
    log.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
    if (sql === "BEGIN") planQueries.begin();
    if (sql === "ROLLBACK") planQueries.rollback();
    const rule = rules.find(([pattern]) => pattern.test(sql));
    if (!rule) return { rows: [] };
    if (rule[1] instanceof Error) throw rule[1];
    return { rows: typeof rule[1] === "function" ? rule[1](params, sql) : rule[1] };
  };
  return { log, query, connect: async () => ({ query, release() {} }),
    planStore: createPlanStore(planQueries), planTables: planQueries.tables };
}

// Rebuilt router inputs of the current board: every gate on its newest revision.
const boardState = async (pool) => pool.planStore.readBoardState(null, await pool.planStore.readCurrentRevisions(null));
// Store one revision of a gate directly, as another backend process would have saved it.
const seedGate = (pool, gate, rows, { revisionNo = 1, view = null, note = null, today = "2026-11-12" } = {}) => {
  const gateRows = rows.filter((item) => item.gate_name === gate);
  const cards = buildArrivalCards(gateRows, [], today).cards;
  return pool.planStore.saveRevisions(null, [{ gate, revisionNo, saveMode: "normal", note, savedBy: "planner", savedByName: "Planner",
    baselineRows: baselineRowsFor(gate, gateRows),
    cards: buildRevisionCards(cards, [], cardRowsById(gateRows)), changes: [], view }]);
};
const movedCards = (pool) => pool.planTables.cards.filter((card) => card.planned_date !== card.source_arrive_date);
// Baselines are the revisions that captured their own Summary Gate rows: [gate, revision, reason, rows].
const capturedBaselines = (pool) => pool.planTables.revisions.filter((r) => r.baselineRevisionNo === r.revisionNo)
  .map((r) => [r.gate, r.revisionNo, r.saveMode === "normal" ? "first_save" : r.saveMode,
    pool.planTables.baselineRows.filter((row) => row.gate_name === r.gate && row.revisionNo === r.revisionNo).length]);
// Saved revisions are never rewritten; only the shared draft of a saved gate is emptied.
const rewrites = (pool) => pool.log.map((entry) => entry.sql).filter((sql) => /^(UPDATE|DELETE)/.test(sql) && !/shared_draft/.test(sql));
const revisionsOf = (pool, gate) => pool.planTables.revisions.filter((r) => r.gate === gate).map((r) => r.revisionNo);
// One /save body: moves and card order grouped by gate. `gates` adds gates saved without changes,
// `base` maps a gate to the revision it was edited from (default 0 = never saved).
const saveBody = ({ moves = [], boardCardOrder = [], base = {}, mode = "normal", gates = [], note } = {}) => {
  const names = [...new Set([...gates, ...moves.map((move) => move.gate), ...boardCardOrder.map((group) => group.gate)])];
  if (!names.length) names.push("FADL");
  return { ...(note === undefined ? {} : { note }), gates: names.map((gate) => ({ gate, baseRevision: base[gate] ?? 0,
    mode: typeof mode === "string" ? mode : mode[gate] ?? "normal",
    moves: moves.filter((move) => move.gate === gate), boardCardOrder: boardCardOrder.filter((group) => group.gate === gate) })) };
};

const notSunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0;
// A stand-in for the tbl_date calendar: both shifts follow the day unless `shifts` names a date's own shift results.
const fakeCalendar = (isWorking, shifts = {}) => ({
  isWorking,
  shiftsOpen: (date) => shifts[date] ?? { day: isWorking(date), night: isWorking(date) },
});

async function withApi(pool, callback, { admin = true, loadCalendar, cacheOptions, inGateCacheOptions, logLoadPerformance = () => {} } = {}) {
  const app = express();
  app.use(express.json());
  app.use(createCapacityLevelingRouter({
    pool, planStore: pool.planStore,
    cacheOptions, inGateCacheOptions, logLoadPerformance,
    verifyPlanner: (req, res, next) => (admin ? (req.user = { username: "planner" }, next()) : res.status(401).json({ status: "ERROR" })),
    loadCalendar: loadCalendar ?? (async () => ({ calendar: fakeCalendar(notSunday) })),
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    await callback((url, options = {}) => fetch(base + url, {
      ...options, headers: { "Content-Type": "application/json" }, body: options.body && JSON.stringify({ ...(url === "/save" ? { calculationMethod: PLAN_METHOD } : {}), ...options.body }),
    }));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const orderId = (row, date = row.arrive_by) => JSON.stringify([
  row.gate_name, date, "lot", row.lot_no.trim(),
]);

test("saved history distinguishes date moves from same-day reorder and keeps server identity and version", () => {
  const rows = [work({ lot_no: "L001" }), work({ lot_no: "L002" }), work({ lot_no: "L003" })];
  const cards = buildArrivalCards(rows, [], "2026-11-12").cards;
  const order = [{ gate: "FADL", date: rows[0].arrive_by, cardIds: [orderId(rows[2]), orderId(rows[0]), orderId(rows[1])] }];
  const meta = { eventId: "FADL:r1", revision: 1, changedBy: "planner", changedAt: "2026-11-12T03:00:00Z", note: "" };
  const history = buildSavedMoveHistory(cards, cards, [], order, {}, meta);
  assert.deepEqual([history[cards[2].id][0].kind, history[cards[2].id][0].fromPosition, history[cards[2].id][0].toPosition], ["reorder", 3, 1]);
  assert.equal(history[cards[2].id][0].changedBy, "planner");
  assert.equal(history[cards[2].id][0].revision, 1);
  assert.match(history[cards[2].id][0].id, /^FADL:r1:reorder:/);
  const unchanged = buildSavedMoveHistory(cards, cards, order, order, history, { ...meta, revision: 2 });
  assert.equal(unchanged[cards[2].id].length, 1);
  const moved = cards.map((card, index) => index === 2 ? { ...card, plannedDate: "2026-11-18" } : card);
  const movedHistory = buildSavedMoveHistory(cards, moved, order, [], history, { ...meta, eventId: "FADL:r2", revision: 2 });
  assert.deepEqual(movedHistory[cards[2].id].map(entry => entry.kind), ["date", "reorder"]);
  const returned = buildSavedMoveHistory(moved, cards, [], order, movedHistory, { ...meta, eventId: "FADL:r3", revision: 3 });
  assert.deepEqual([returned[cards[2].id][0].fromDate, returned[cards[2].id][0].toDate], ["2026-11-18", "2026-11-16"]);
});

test("history respects source priority and merged physical cards, bounds saved entries and removes departed sources", () => {
  const rows = [work({ lot_no: "L001", pri: 1 }), work({ lot_no: "L002", pri: 2, proc_disp: "FADL" })];
  const cards = buildArrivalCards(rows, [], "2026-11-12").cards;
  const original = [{ gate: "FADL", date: "2026-11-16", cardIds: [orderId(rows[1]), orderId(rows[0])] }];
  const meta = { eventId: "FADL:r1", revision: 1, changedBy: "planner", changedAt: "2026-11-12T03:00:00Z" };
  assert.equal(Object.keys(buildSavedMoveHistory(cards, cards, [], original, {}, meta)).length, 0);
  const saved = Array.from({ length: HISTORY_LIMIT + 1 }, (_, i) => ({ id: `entry-${i}` }));
  const history = buildSavedMoveHistory(cards, cards, [], [], { [cards[0].id]: saved, removed: saved }, meta);
  assert.equal(history[cards[0].id].length, HISTORY_LIMIT);
  assert.equal(history.removed, undefined);
  const duplicate = { ...cards[0], id: "allocation-2", workKey: "allocation-2" };
  const merged = [cards[0], duplicate, cards[1]];
  const reordered = [{ ...original[0], cardIds: [orderId(rows[0]), orderId(rows[1])] }];
  const mergedHistory = buildSavedMoveHistory(merged, merged, [], reordered, {}, meta);
  assert.equal(mergedHistory[cards[0].id][0].id, mergedHistory[duplicate.id][0].id);
  assert.deepEqual([mergedHistory[cards[0].id][0].fromPosition, mergedHistory[cards[0].id][0].toPosition], [2, 1]);
});

test("saved history excludes ripple shifts when other cards enter, leave, or jump past on the same day", () => {
  const rows = ["L001", "L002", "L003", "L004", "L005"].map((lot_no, index) => work({ lot_no, pri: index + 1 }));
  const cards = buildArrivalCards(rows, [], "2026-11-12").cards;
  const meta = { eventId: "FADL:r1", revision: 1, changedBy: "planner", changedAt: "2026-11-12T03:00:00Z", note: "" };

  // 1. Moving L001 to another day shifts L002..L005 up by 1, but none of them were reordered.
  const leftDay = cards.map((card, index) => (index === 0 ? { ...card, plannedDate: "2026-11-18" } : card));
  const afterLeave = buildSavedMoveHistory(cards, leftDay, [], [], {}, meta);
  assert.deepEqual(Object.keys(afterLeave), [cards[0].id]);
  assert.equal(afterLeave[cards[0].id][0].kind, "date");

  // 2. Moving L001 back onto the top of 2026-11-16 shifts L002..L005 down by 1 without recording reorders.
  const afterEnter = buildSavedMoveHistory(leftDay, cards, [], [], {}, { ...meta, eventId: "FADL:r2", revision: 2 });
  assert.deepEqual(Object.keys(afterEnter), [cards[0].id]);
  assert.equal(afterEnter[cards[0].id][0].kind, "date");

  // 3. Dragging L005 up from #5 to #2 records reorder only for L005 (not L002..L004).
  const dragUp = [{ gate: "FADL", date: "2026-11-16", cardIds: [rows[0], rows[4], rows[1], rows[2], rows[3]].map((r) => orderId(r)) }];
  const upHistory = buildSavedMoveHistory(cards, cards, [], dragUp, {}, meta);
  assert.deepEqual(Object.keys(upHistory), [cards[4].id]);
  assert.deepEqual([upHistory[cards[4].id][0].kind, upHistory[cards[4].id][0].fromPosition, upHistory[cards[4].id][0].toPosition], ["reorder", 5, 2]);

  // 4. Dragging L001 down from #1 to #4 records reorder only for L001 (not L002..L004).
  const dragDown = [{ gate: "FADL", date: "2026-11-16", cardIds: [rows[1], rows[2], rows[3], rows[0], rows[4]].map((r) => orderId(r)) }];
  const downHistory = buildSavedMoveHistory(cards, cards, [], dragDown, {}, meta);
  assert.deepEqual(Object.keys(downHistory), [cards[0].id]);
  assert.deepEqual([downHistory[cards[0].id][0].kind, downHistory[cards[0].id][0].fromPosition, downHistory[cards[0].id][0].toPosition], ["reorder", 1, 4]);

  // 5. Batch dragging L004 + L005 before L002 records reorder only for L004 and L005.
  const batchOrder = [{ gate: "FADL", date: "2026-11-16", cardIds: [rows[0], rows[3], rows[4], rows[1], rows[2]].map((r) => orderId(r)) }];
  const batchHistory = buildSavedMoveHistory(cards, cards, [], batchOrder, {}, meta);
  assert.deepEqual(Object.keys(batchHistory).sort(), [cards[3].id, cards[4].id].sort());
  assert.deepEqual([batchHistory[cards[3].id][0].fromPosition, batchHistory[cards[3].id][0].toPosition], [4, 2]);
  assert.deepEqual([batchHistory[cards[4].id][0].fromPosition, batchHistory[cards[4].id][0].toPosition], [5, 3]);

  // 6. Moving L001 away AND dragging L005 to #1 in the same save records date for L001 and reorder only for L005.
  const combinedOrder = [{ gate: "FADL", date: "2026-11-16", cardIds: [rows[4], rows[1], rows[2], rows[3]].map((r) => orderId(r)) }];
  const combinedHistory = buildSavedMoveHistory(cards, leftDay, [], combinedOrder, {}, meta);
  assert.deepEqual(Object.keys(combinedHistory).sort(), [cards[0].id, cards[4].id].sort());
  assert.equal(combinedHistory[cards[0].id][0].kind, "date");
  assert.deepEqual([combinedHistory[cards[4].id][0].kind, combinedHistory[cards[4].id][0].fromPosition, combinedHistory[cards[4].id][0].toPosition], ["reorder", 5, 1]);

  // 7. Never emit a no-op N -> N reorder if an entering card cancels out an adjacent swap's absolute position.
  const extraRow = work({ lot_no: "L000", pri: 0, arrive_by: "2026-11-18" });
  const beforeWithExtra = buildArrivalCards([extraRow, ...rows.slice(0, 3)], [], "2026-11-12").cards;
  const afterEnterAndSwap = beforeWithExtra.map((card, index) => (index === 0 ? { ...card, plannedDate: "2026-11-16" } : card));
  const enterSwapOrder = [{ gate: "FADL", date: "2026-11-16", cardIds: [
    orderId(extraRow, "2026-11-16"), orderId(rows[1]), orderId(rows[0]), orderId(rows[2]),
  ] }];
  const enterSwapHistory = buildSavedMoveHistory(beforeWithExtra, afterEnterAndSwap, [], enterSwapOrder, {}, meta);
  for (const entries of Object.values(enterSwapHistory)) {
    for (const entry of entries) {
      if (entry.kind === "reorder") assert.notEqual(entry.fromPosition, entry.toPosition);
    }
  }

  // Direct unit check on findReorderedBoardIds.
  const direct = findReorderedBoardIds(
    new Map([["g", ["a", "b", "c", "d"]]]),
    new Map([["g", ["a", "d", "b", "c"]]]),
  );
  assert.deepEqual([...direct], ["d"]);
});

test("same-day order saves as the gate's first revision and reloads in another session without date moves", async () => {
  const rows = [work(), work({ lot_no: "L002" })];
  const group = { gate: "FADL", date: "2026-11-16", cardIds: rows.map(row => orderId(row)).reverse() };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rows],
  ]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: saveBody({ boardCardOrder: [group] }) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { saved: [{ gate: "FADL", revision: 1 }], unchanged: [], passedKept: [] });
  });
  await withApi(pool, async api => {
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.boardCardOrder, [group]);
    assert.deepEqual(data.revisions.map((r) => [r.gate, r.revision, r.saveMode, r.savedBy]), [["FADL", 1, "normal", "planner"]]);
    assert.deepEqual([data.cards[1].moveHistory[0].kind, data.cards[1].moveHistory[0].fromPosition,
      data.cards[1].moveHistory[0].toPosition, data.cards[1].moveHistory[0].revision], ["reorder", 2, 1, 1]);
    assert.equal(data.cards[1].moveHistory[0].changedBy, "planner");
    assert.ok(data.cards.every(card => card.plannedDate === card.baseDate && !card.moved));
    // A stale planner who edited FADL r0 cannot overwrite another user's saved FADL.
    const staleOrder = { ...group, cardIds: [...group.cardIds].reverse() };
    const stale = await api("/save", { method: "POST", body: saveBody({ boardCardOrder: [staleOrder] }) });
    assert.equal(stale.status, 409);
    assert.deepEqual((await stale.json()).gates, ["FADL"]);
    // Saving FADL again without changes keeps it on r1.
    const same = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 }, boardCardOrder: [group] }) });
    assert.deepEqual((await same.json()).data, { saved: [], unchanged: ["FADL"], passedKept: [] });
  });
  // Only the saved gate has a revision; the other gates still follow Summary Gate live.
  assert.deepEqual(pool.planTables.revisions.map((r) => [r.gate, r.revisionNo]), [["FADL", 1]]);
  assert.deepEqual(movedCards(pool), []);
  assert.deepEqual(rewrites(pool), []);
  await withApi(pool, async api => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 } }) })).status, 401);
  }, { admin: false });
});

test("forged or stale board identities and mismatched gate/day groups roll back before inserts", async () => {
  const row = work();
  for (const group of [
    { gate: "FADL", date: row.arrive_by, cardIds: ["forged"] },
    { gate: "FIN", date: row.arrive_by, cardIds: [orderId(row)] },
    { gate: "FADL", date: "2026-11-17", cardIds: [orderId(row)] },
  ]) {
    const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [row]]]);
    await withApi(pool, async api => {
      assert.equal((await api("/save", { method: "POST", body: saveBody({ boardCardOrder: [group] }) })).status, 400);
    });
    assert.ok(!pool.log.some(entry => entry.sql.startsWith("INSERT")));
    assert.equal(pool.log.at(-1).sql, "ROLLBACK");
  }
});

test("source changes prune stale saved order and moving a card saves its order at the destination", async () => {
  const row = work({ next_arrive_by: "2026-11-25" });
  const group = { gate: "FADL", date: row.arrive_by, cardIds: [orderId(row)] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [row]],
  ]);
  await withApi(pool, async api => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ boardCardOrder: [group] }) })).status, 200);
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.boardCardOrder, [group]);
    // An identity the saved cards do not contain is rejected, not stored.
    const stale = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 },
      boardCardOrder: [{ ...group, cardIds: [orderId(row), "removed"] }] }) });
    assert.equal(stale.status, 400);
    const target = "2026-11-18";
    const response = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 },
      moves: [{ workKey: arrivalWorkKey(row), gate: row.gate_name, plannedDate: target }],
      boardCardOrder: [{ gate: row.gate_name, date: target, cardIds: [orderId(row, target)] }],
    }) });
    assert.equal(response.status, 200);
  });
  assert.deepEqual((await boardState(pool)).boardCardOrder,
    [{ gate: "FADL", date: "2026-11-18", cardIds: [orderId(row, "2026-11-18")] }]);
});

test("load endpoint returns capacity per gate and day with cards from the latest plan", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, [row({ gate_name: "FADL", mc: 2 }), row({ gate_name: "FADL", shift_code: "night", mc: 2 })]],
    [/planning_summary_gate/, [work({ rem_proc_in_gate: 8 })]],
  ]);
  await withApi(pool, async (api) => {
    const saved = await api("/save", { method: "POST", body: saveBody({
      moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" }] }) });
    assert.equal(saved.status, 200);
    const response = await api("/load?startdate=2026-11-14&stopdate=2026-11-16");
    const { data } = await response.json();
    assert.equal(response.status, 200);
    const both = (open) => ({ day: open, night: open });
    assert.deepEqual(data.days, [
      { date: "2026-11-14", isWorking: true, shifts: both(true) }, { date: "2026-11-15", isWorking: false, shifts: both(false) },
      { date: "2026-11-16", isWorking: true, shifts: both(true) },
    ]);
    assert.equal(data.capacity.FADL["2026-11-14"].capacityMin, 1860);
    assert.equal(data.capacity.FADL["2026-11-15"].off, true);
    assert.equal(data.capacity.FVAC["2026-11-14"].capacityMin, 930);
    assert.equal(data.capacity.FVAC["2026-11-14"].isDefaultMc, false);
    assert.equal(data.cards[0].plannedDate, "2026-11-18");
    assert.equal(data.cards[0].workKey, "LOT:L001@2026-11-16");
    assert.equal(data.loadBasis, "summary_gate_arrivals_v1");
    assert.equal(data.arrivalRows[0].arrive_by, work().arrive_by);
    assert.equal(data.arrivalRows[0].workKey, data.cards[0].workKey);
    assert.equal(data.arrivalRows[0].rem_proc_in_gate, 8);
    assert.equal(data.cards[0].allocations[0].rem_proc_in_gate, 8);
    assert.deepEqual(data.gates.find((gate) => gate.gate === "FADL").standardShiftMin, { day: 465, night: 465 });
    assert.deepEqual(data.revisions.map((r) => [r.gate, r.revision, r.movedCount]), [["FADL", 1, 1]]);
    assert.equal((await api("/load?startdate=2026-11-14&stopdate=2027-11-16")).status, 400);
    assert.equal((await api("/load?startdate=2026-11-14&stopdate=2026-11-16&sync=FADL,NOPE")).status, 400);
  });
  const works = pool.log.find((entry) => /planning_summary_gate/.test(entry.sql));
  assert.deepEqual(works.params, [LEVELING_GATES]);
  assert.match(works.sql, /gate_state <> 'passed'/);
  assert.match(works.sql, /w\.lead_days/);
  assert.match(works.sql, /w\.pcs_per_sheet::float8 AS pcs_per_sheet/);
  assert.match(works.sql, /w\.pri/);
  assert.match(works.sql, /w\.rem_proc_in_gate/);
  assert.match(works.sql, /w\.total_proc_in_gate/);
  assert.doesNotMatch(works.sql, /smart_pcap_std_time|SUM\(60|uph/i);
});

test("each shift opens by its own tbl_date result: a Holiday night closes while the day shift runs", async () => {
  // 2026-11-14: D/S Working day, N/S Holiday. 2026-11-16: D/S Holiday, N/S Working day. Sunday 2026-11-15: both off.
  const shifts = { "2026-11-14": { day: true, night: false }, "2026-11-16": { day: false, night: true } };
  const loadCalendar = async () => ({ calendar: fakeCalendar(notSunday, shifts) });
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, [row({ gate_name: "FADL", mc: 2 }), row({ gate_name: "FADL", shift_code: "night", mc: 2 })]],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const { data } = await (await api("/load?startdate=2026-11-14&stopdate=2026-11-16")).json();
    assert.deepEqual(data.days.map((day) => [day.date, day.isWorking, day.shifts]), [
      ["2026-11-14", true, { day: true, night: false }],
      ["2026-11-15", false, { day: false, night: false }],
      ["2026-11-16", true, { day: false, night: true }],
    ]);
    const saturday = data.capacity.FADL["2026-11-14"];
    assert.deepEqual([saturday.off, saturday.shifts.day.open, saturday.shifts.night.open, saturday.capacityMin], [false, true, false, 930]);
    const monday = data.capacity.FADL["2026-11-16"];
    assert.deepEqual([monday.off, monday.shifts.day.open, monday.shifts.night.open, monday.capacityMin], [false, false, true, 930]);
    assert.equal(data.requiredCapacity.FADL["2026-11-14"].shifts.night.open, false);
    // Lead-time counting stays per day: a day with one working shift is still a working day.
    assert.ok(data.calendarDays.every((day) => !("shifts" in day)));
    assert.equal(data.calendarDays.find((day) => day.date === "2026-11-14").isWorking, true);

    // A card may move to a date with one open shift, but not to a date with both shifts closed.
    const move = (plannedDate, base) => api("/save", { method: "POST", body: saveBody({ ...(base ? { base } : {}),
      moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate }] }) });
    assert.equal((await move("2026-11-15")).status, 400);
    assert.equal((await move("2026-11-14")).status, 200);
  }, { loadCalendar });
});

test("load reads routing for the shown products, drops never-visited gates and links real neighbours", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work(), work({ lot_no: "L002", prd_name: "PRD-B" }), work({ lot_no: "L003", gate_name: "FVAC" })]],
    [/prd_routing_master/, [{ prd_name: "PRD-A", gate_name: "FADL", runtime_per_hr: 10 }]],
  ]);
  await withApi(pool, async (api) => {
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.deepEqual(data.cards.map((card) => [card.prdName, card.gate, card.loadMin, card.loadReason]),
      [["PRD-A", "FADL", 600, "runtime"], ["PRD-B", "FADL", 0, "not_in_routing"]]);
    assert.deepEqual(data.arrivalRows.map((row) => row.route_runtime_min), [600, null]);
  });
  const route = pool.log.find((entry) => /prd_routing_master/.test(entry.sql) && !/planning_summary_gate/.test(entry.sql));
  assert.deepEqual(route.params, [["PRD-A", "PRD-B"]]);
  // Load is the gate's own process with its real uph, or the uph borrowed from the same wc in the gate
  // (uph_wc) when it has none; the other steps of the gate add none.
  assert.match(route.sql, /MAX\(pcs_lot \/ NULLIF\(COALESCE\(NULLIF\(uph, 0\), uph_wc\), 0\)\) FILTER \(WHERE rem_proc_in_gate = 1\)/);
  assert.doesNotMatch(route.sql, /SUM\(runtime_per_hr\)|uph_calc/);
  assert.match(route.sql, /GROUP BY prd_name, gate_name/);
  // Summary Gate neighbours skip gates outside the product routing, and the next gate follows them too.
  const works = pool.log.find((entry) => /planning_summary_gate/.test(entry.sql));
  assert.match(works.sql, /rt ON rt\.prd_name = g\.prd_name WHERE rt\.prd_name IS NULL OR g\.gate_name = ANY\(rt\.gates\)/);
  // AT-FVAC, AT-FADL and AT-FIN are leveled gates of their own; only the SMT aliases remain.
  assert.match(works.sql, /WHEN 'MMOT1' THEN 'MMOT'/);
  assert.doesNotMatch(works.sql, /WHEN 'AT-/);
  assert.match(works.sql, /COALESCE\(w\.routed_next_gate, w\.next_gate\) AS next_gate/);
});

test("the current plan for the floor drops saved cards at gates the product never visits", async () => {
  const savedRows = [work(), work({ lot_no: "L003", gate_name: "FVAC" })];
  const fvacView = { cards: buildArrivalCards([savedRows[1]], [], "2026-11-12").cards, arrivalRows: [savedRows[1]] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work()]],
    [/prd_routing_master/, [{ prd_name: "PRD-A", gate_name: "FADL", gate_lead_days: 5, total_proc_in_gate: 6 }]],
  ]);
  await seedGate(pool, "FADL", savedRows);
  await seedGate(pool, "FVAC", savedRows, { view: fvacView });
  await withApi(pool, async (api) => {
    const live = await (await api("/current")).json();
    assert.deepEqual(live.data.revisions.map((r) => [r.gate, r.revision]), [["FADL", 1], ["FVAC", 1]]);
    assert.deepEqual(live.data.snapshot.cards.map((card) => card.gate), ["FADL"]);
    assert.deepEqual(live.data.snapshot.arrivalRows.map((row) => row.gate_name), ["FADL"]);
    // The gate's history still shows that revision exactly as saved.
    const asSaved = await (await api("/gates/FVAC/revisions/1")).json();
    assert.deepEqual(asSaved.data.snapshot.cards.map((card) => card.gate), ["FVAC"]);
    assert.deepEqual(asSaved.data.snapshot.revisions.map((r) => [r.gate, r.revision, r.isCurrent]), [["FVAC", 1, true]]);
  });
});

test("arrival rows retain all allocations and valid arrivals without release dates", async () => {
  const rows = [work(), work({ pri: 2 }), work({ lot_no: "L002", must_out: null }), work({ lot_no: "L003", arrive_by: null })];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rows],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.arrivalRows.length, 4);
    assert.equal(data.cards.length, 2);
    assert.equal(data.undatedCount, 1);
    assert.equal(data.undatedArrivalCount, 1);
    assert.equal(data.duplicateWorkCount, 1);
    assert.equal(data.arrivalRows[2].must_out, null);
    assert.equal(data.arrivalRows[0].arrive_by, rows[0].arrive_by);
  });
});

test("planning calendar covers future arrivals and rejects unsupported ranges safely", () => {
  const { cards } = buildArrivalCards([work({ arrive_by: "2027-01-15", lead_days: 10 })], [], "2026-11-12");
  const range = occupancyCalendarRange(cards, "2026-11-12", "2026-12-01");
  assert.ok(range.start < "2026-11-12");
  assert.equal(range.end, "2027-01-15");
  assert.throws(() => occupancyCalendarRange([{ ...cards[0], plannedDate: "2099-01-01" }], "2026-11-12", "2026-12-01"), ValidationError);
  assert.equal(isDate("2026-99-99"), false);
  assert.equal(isDate("2026-02-30"), false);
});

test("without a saved plan the board follows Summary Gate live and never reads the old plan tables", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.deepEqual(data.revisions, []);
    assert.equal(data.legacyPlanAvailable, false);
    assert.equal(data.calculationMethod, PLAN_METHOD);
    assert.equal(data.cards[0].plannedDate, "2026-11-16");
    assert.ok(data.calendarDays[0].date < data.days[0].date);
  });
  assert.ok(!pool.log.some((entry) => /work_plan/.test(entry.sql)));
});

test("moving an arrival with missing master lead time fails without writing a plan", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work({ lead_days: null })]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/save", { method: "POST", body: saveBody({ moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" }] }) });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
  });
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
});

test("the API rejects a direct save onto a closed day before writing", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/save", { method: "POST", body: saveBody({
      moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-15" }],
    }) });
    assert.equal(response.status, 400);
  });
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
});

test("the API allows moving an actual lot with missing UPH (0 min runtime)", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
    [/FROM planning\.prd_routing_master/, [{ prd_name: "PRD-A", gate_name: "FADL", runtime_per_hr: null }]],
  ]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" }] }) })).status, 200);
  });
});

test("missing tables are reported as setup required, not as zero capacity", async () => {
  const pool = fakePool([[/capacity_setting/, Object.assign(new Error("relation missing"), { code: "42P01" })]]);
  await withApi(pool, async (api) => {
    const response = await api("/capacity");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "SCHEMA_NOT_READY");
  });
});

const shiftInput = { enabled: true, mcLines: 2, manpower: 1, minPerShift: 540, otEnabled: false, otMinutes: 150,
  break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1 };

test("capacity saves reject a stale revision under the write lock without changing any settings", async () => {
  let settings = [row()];
  const pool = fakePool([[/FROM planning\.capacity_setting/, () => settings]]);
  await withApi(pool, async api => {
    const initial = (await (await api("/capacity")).json()).data;
    assert.match(initial.revision, /^[a-f0-9]{64}$/);
    settings = [row({ mc: 5 })];
    const response = await api("/capacity", { method: "PUT", body: { baseRevision: initial.revision,
      gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] } });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CAPACITY_VERSION_CONFLICT");
    assert.ok(pool.log.some(entry => entry.sql === "ROLLBACK"));
    assert.ok(!pool.log.some(entry => /^(UPDATE|INSERT|DELETE)/.test(entry.sql)));
    const current = (await (await api("/capacity")).json()).data;
    assert.equal((await api("/capacity", { method: "PUT", body: { baseRevision: current.revision,
      gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] } })).status, 200);
  });
});

test("capacity is set per gate: another resource group is refused", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [row()]]]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/capacity?resourceGroup=ALL")).status, 200);
    assert.equal((await api("/capacity?resourceGroup=EFPC_GEN")).status, 400);
    const body = { resourceGroup: "SMT", gates: [{ gate: "MMOT", shifts: { day: shiftInput, night: shiftInput } }] };
    assert.equal((await api("/capacity", { method: "PUT", body })).status, 400);
  });
  assert.ok(!pool.log.some((entry) => /^(INSERT|DELETE)/.test(entry.sql)));
});

test("saving capacity updates only the changed shift, in place", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    row({ gate_name: "FADL", mc: 2 }), row({ gate_name: "FADL", shift_code: "night", mc: 2 }),
  ]]]);
  await withApi(pool, async (api) => {
    const response = await api("/capacity", { method: "PUT", body: { gates: [{ gate: "FADL", shifts: {
      day: shiftInput, night: { ...shiftInput, mcLines: 3, otEnabled: true } } }] } });
    assert.equal(response.status, 200);
  });
  const sql = pool.log.map((entry) => entry.sql);
  const upserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  assert.equal(upserts.length, 1);
  assert.match(upserts[0].sql, /ON CONFLICT \(gate_name, shift_code\) DO UPDATE/);
  // gate, shift, open, MC, MC types, manpower, minutes, OT on, OT minutes ... saved by.
  assert.deepEqual(upserts[0].params.slice(0, 9), ["FADL", "night", true, 3, null, 1, 540, true, 150]);
  // ... saved by, and the chosen machines (none).
  assert.deepEqual(upserts[0].params.slice(16), ["planner", "planner", null]);
  assert.ok(!sql.some((text) => /^(UPDATE|DELETE)/.test(text)));
  assert.deepEqual([sql[0], sql.at(-1)], ["BEGIN", "COMMIT"]);
});

test("special days are one row per date of that gate and shift: changed dates written, cleared dates deleted; writes need a login", async () => {
  const pool = fakePool([
    [/FROM planning\.capacity_setting/, [row({ gate_name: "FADL", mc: 2 }), row({ gate_name: "FADL", shift_code: "night", mc: 2 })]],
    [/FROM planning\.capacity_special_day/, [
      special("2026-11-21", { shift_code: "night", day_type: "ot" }),
      special("2026-11-22", { shift_code: "night", day_type: "off" }),
      special("2026-11-24", { shift_code: "night", mc: 4 }),
    ]],
  ]);
  await withApi(pool, async (api) => {
    const body = { gates: [{ gate: "FADL", shifts: {
      day: shiftInput,
      // 21st stays OT, 22nd is cleared, 23rd becomes a day off, 24th keeps MC 4.
      night: { ...shiftInput, specialDays: { "2026-11-21": "ot", "2026-11-23": "off" }, specialMc: { "2026-11-24": 4 } } } }] };
    assert.equal((await api("/capacity", { method: "PUT", body })).status, 200);
    const invalid = { gates: [{ gate: "FADL", shifts: { day: { ...shiftInput, specialDays: { "2026-11-21": "holiday" } }, night: shiftInput } }] };
    assert.equal((await api("/capacity", { method: "PUT", body: invalid })).status, 400);
  });
  const deletes = pool.log.filter((entry) => entry.sql.startsWith("DELETE FROM planning.capacity_special_day"));
  assert.deepEqual(deletes.map((entry) => entry.params), [["FADL", "night", ["2026-11-22"]]]);
  const writes = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_special_day"));
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].params, ["FADL", "night", ["2026-11-23"], ["off"], [null], [null], "planner", "planner"]);
  assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting")), "the shift settings did not change");
  const blocked = fakePool([]);
  await withApi(blocked, async (api) => {
    assert.equal((await api("/capacity", { method: "PUT", body: {} })).status, 401);
    assert.equal((await api("/save", { method: "POST", body: {} })).status, 401);
    assert.equal((await api("/gates/FADL/revisions/1/restore", { method: "POST", body: {} })).status, 401);
  }, { admin: false });
  assert.equal(blocked.log.length, 0);
});

test("an MC-only date is saved without a day type and never reopens a holiday shift", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    row({ gate_name: "FADL", mc: 2 }), row({ gate_name: "FADL", shift_code: "night", mc: 2 }),
  ]]]);
  await withApi(pool, async (api) => {
    const body = { gates: [{ gate: "FADL", shifts: {
      day: { ...shiftInput, specialMc: { "2026-12-19": 5 }, specialDays: { "2026-12-20": "work" } },
      night: shiftInput } }] };
    assert.equal((await api("/capacity", { method: "PUT", body })).status, 200);
  });
  const writes = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_special_day"));
  // Both dates in one statement: the MC-only date has no day type, the Special Day no MC.
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].params.slice(0, 5), ["FADL", "day", ["2026-12-19", "2026-12-20"], [null, "work"], [5, null]]);

  const config = buildCapacityConfig([row({ mc: 2 })], [
    special("2026-12-19", { mc: 5 }),
    special("2026-12-20", { mc: 5 }),
    special("2026-12-21", { day_type: "work" }),
  ]);
  const fadl = config.find((item) => item.gate === "FADL");
  assert.deepEqual(fadl.shifts.day.specialDays, { "2026-12-21": "work" });
  assert.deepEqual(fadl.shifts.day.specialMc, { "2026-12-19": 5, "2026-12-20": 5 });
  // Holiday: the MC override does not open the shift. Working day: it sets the machine count.
  assert.equal(dayCapacity(fadl, "2026-12-19", { day: false, night: false }).shifts.day.open, false);
  assert.equal(dayCapacity(fadl, "2026-12-20", { day: true, night: true }).shifts.day.capacityMin, 5 * 465);
  // A saved "work" Special Day still opens a holiday.
  assert.equal(dayCapacity(fadl, "2026-12-21", { day: false, night: false }).shifts.day.capacityMin, 2 * 465);
});

test("AT-FVAC's Daily MC is a count per type: Q and P each keep their own capacity that day", () => {
  const typed = { gate_name: "AT-FVAC", mc: 13, mc_types: { Q: 4, P: 9 } };
  const config = buildCapacityConfig([row(typed), row({ ...typed, shift_code: "night" })], [
    special("2026-12-25", { gate_name: "AT-FVAC", day_type: "work", mc: 12, mc_types: { P: 9, Q: 3 } }),
  ]);
  const atFvac = config.find((item) => item.gate === "AT-FVAC");
  assert.deepEqual(atFvac.shifts.day.specialMc, { "2026-12-25": 12 });
  assert.deepEqual(atFvac.shifts.day.specialMcTypes, { "2026-12-25": { Q: 3, P: 9 } });
  const capacity = dayCapacity(atFvac, "2026-12-25", true);
  // Day has one Q machine less; Night keeps the gate's own machines.
  assert.deepEqual(capacity.mcTypeCapacityMin, { Q: 7 * 465, P: 18 * 465 });
  assert.equal(capacity.capacityMin, 25 * 465);
});

test("saving AT-FVAC's Daily MC writes Q, P and their sum, and refuses a count that is not split", async () => {
  const typed = { gate_name: "AT-FVAC", mc: 13, mc_types: { Q: 4, P: 9 } };
  const pool = fakePool([
    [/FROM planning\.capacity_setting/, [row(typed), row({ ...typed, shift_code: "night" })]],
    [/FROM planning\.capacity_special_day/, [
      special("2026-12-25", { gate_name: "AT-FVAC", day_type: "work", mc: 12, mc_types: { Q: 4, P: 8 } }),
      special("2026-12-26", { gate_name: "AT-FVAC", day_type: "work", mc: 12, mc_types: { Q: 4, P: 8 } }),
      // Saved before the types existed.
      special("2026-12-28", { gate_name: "AT-FVAC", mc: 6 }),
    ]],
  ]);
  const input = { ...shiftInput, mcTypes: { Q: 4, P: 9 } };
  const stored = { "2026-12-25": 12, "2026-12-26": 12, "2026-12-28": 6 };
  const days = { "2026-12-25": "work", "2026-12-26": "work" };
  const save = (api, day) => api("/capacity", { method: "PUT", body: { gates: [{ gate: "AT-FVAC", shifts: {
    day: { ...input, specialDays: days, ...day }, night: input } }] } });
  const written = () => pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_special_day"));
  await withApi(pool, async (api) => {
    // The 25th keeps the sum 12 but moves a machine from Q to P; the client's own sum (99) is not used.
    assert.equal((await save(api, { specialMc: { ...stored, "2026-12-25": 99 },
      specialMcTypes: { "2026-12-25": { Q: 3, P: 9 }, "2026-12-26": { Q: 4, P: 8 } } })).status, 200);
    assert.equal(written().length, 1);
    assert.match(written()[0].sql, /mc_types = EXCLUDED\.mc_types/);
    assert.deepEqual(written()[0].params, ["AT-FVAC", "day", ["2026-12-25"], ["work"], [12], ['{"Q":3,"P":9}'], "planner", "planner"]);

    // A page loaded before this change sends no types: unchanged dates stay, a new count is refused.
    assert.equal((await save(api, { specialMc: stored })).status, 200);
    const refused = await save(api, { specialMc: { ...stored, "2026-12-26": 10 } });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).message, /AT-FVAC day 2026-12-26.*Q and P/);
    assert.equal((await save(api, { specialMc: stored, specialMcTypes: { "2026-12-25": { Q: -1, P: 9 } } })).status, 400);
    assert.equal((await save(api, { specialMcTypes: { "25/12": { Q: 1, P: 9 } } })).status, 400);
    assert.equal(written().length, 1);
  });
});

test("AT-FVAC MC is entered per machine type (Q and P) and saved as their sum", async () => {
  const atRow = (overrides = {}) => row({ gate_name: "AT-FVAC", mc: 6, ...overrides });
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    atRow(),
    atRow({ shift_code: "night", mc: 13, mc_types: { P: 9, Q: 4 } }),
  ]]]);
  const types = { Q: 4, P: 9 };
  await withApi(pool, async (api) => {
    // MC follows the types whatever the client sent; the night row already holds the same types.
    const body = { gates: [{ gate: "AT-FVAC", shifts: {
      day: { ...shiftInput, mcLines: 1, mcTypes: types }, night: { ...shiftInput, mcLines: 13, mcTypes: { P: 9, Q: 4 } } } }] };
    const saved = await api("/capacity", { method: "PUT", body });
    assert.equal(saved.status, 200);
    const bad = (shift) => api("/capacity", { method: "PUT", body: { gates: [{ gate: shift.gate, shifts: { day: shift.day, night: shiftInput } }] } });
    assert.equal((await bad({ gate: "FADL", day: { ...shiftInput, mcTypes: types } })).status, 400);
    assert.equal((await bad({ gate: "AT-FVAC", day: { ...shiftInput, mcTypes: { Q: 4, X: 1 } } })).status, 400);
    assert.equal((await bad({ gate: "AT-FVAC", day: { ...shiftInput, mcTypes: { Q: 1.5 } } })).status, 400);
  });
  const upserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  // Only the day row changed (6 -> 13, with types); night keeps its row.
  assert.equal(upserts.length, 1);
  assert.deepEqual([upserts[0].params[1], upserts[0].params[3], JSON.parse(upserts[0].params[4])], ["day", 13, types]);

  const config = buildCapacityConfig([atRow({ mc: 13, mc_types: { P: 9, Q: 4 } }), row({ mc: 2, mc_types: types })]);
  assert.deepEqual(config.find((item) => item.gate === "AT-FVAC").shifts.day.mcTypes, types);
  // Other gates have no types even if a row holds some.
  assert.equal(config.find((item) => item.gate === "FADL").shifts.day.mcTypes, null);
  assert.equal(config.find((item) => item.gate === "AT-FVAC").shifts.night.mcTypes, null);
  assert.equal(dayCapacity(config.find((item) => item.gate === "AT-FVAC"), "2026-12-14", { day: true, night: false }).capacityMin, 13 * 465);
});

test("a new Daily MC is at most the machines the gate really has; one stored earlier blocks nothing", async () => {
  const machine = (gate, count, mc_type = null) => Array.from({ length: count }, (_, i) => ({ mc_no: `${gate}-${mc_type}-${i}`, mc_type, gate }));
  const typed = { gate_name: "AT-FVAC", mc: 6, mc_types: { Q: 2, P: 4 } };
  const rules = [
    [/FROM planning\.capacity_setting/, ["day", "night"].flatMap((shift_code) =>
      [row({ ...typed, shift_code }), ...["AT-FADL", "FVAC"].map((gate_name) => row({ gate_name, shift_code, mc: 2 }))])],
    [/FROM planning\.capacity_special_day/, [special("2026-12-29", { gate_name: "AT-FVAC", mc: 12, mc_types: { Q: 6, P: 6 } })]],
  ];
  const machines = [...machine("AT-FVAC", 4, "Q-CURE"), ...machine("AT-FVAC", 9, "P-TYPE"), ...machine("AT-FADL", 5)];
  const save = (api, gate, day) => api("/capacity", { method: "PUT", body: { gates: [{ gate, shifts: {
    day: { ...shiftInput, ...day }, night: { ...shiftInput, ...(gate === "AT-FVAC" ? { mcTypes: typed.mc_types } : {}) } } }] } });
  const typedDay = (types) => ({ mcTypes: typed.mc_types, specialDays: {},
    specialMc: Object.fromEntries(Object.keys(types).map((date) => [date, 1])), specialMcTypes: types });
  const written = (pool) => pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_special_day")).map((entry) => [entry.params[0], entry.params[2]]);

  const pool = fakePool([...rules, [/FROM planning\.machines_classify/, machines]]);
  await withApi(pool, async (api) => {
    // Q is checked on its own: 4 Q + 9 P is every machine, 5 Q + 1 P is not possible.
    const overQ = await save(api, "AT-FVAC", typedDay({ "2026-12-29": { Q: 6, P: 6 }, "2026-12-30": { Q: 5, P: 1 } }));
    assert.equal(overQ.status, 400);
    assert.equal((await overQ.json()).message, "AT-FVAC day 2026-12-30: only 4 Q machines, but the Daily MC is 5.");
    assert.equal((await save(api, "AT-FADL", { specialDays: {}, specialMc: { "2026-12-30": 6 } })).status, 400);
    assert.deepEqual(written(pool), []);
    // The 29th was stored with Q 6 before the rule: another date still saves, and changing it obeys the rule.
    assert.equal((await save(api, "AT-FVAC", typedDay({ "2026-12-29": { Q: 6, P: 6 }, "2026-12-30": { Q: 4, P: 9 } }))).status, 200);
    assert.equal((await save(api, "AT-FVAC", typedDay({ "2026-12-29": { Q: 5, P: 6 } }))).status, 400);
    assert.equal((await save(api, "AT-FADL", { specialDays: {}, specialMc: { "2026-12-30": 5 } })).status, 200);
    // FVAC has no machine listed, so its count cannot be checked.
    assert.equal((await save(api, "FVAC", { specialDays: {}, specialMc: { "2026-12-30": 20 } })).status, 200);
    assert.deepEqual(written(pool), [["AT-FVAC", ["2026-12-30"]], ["AT-FADL", ["2026-12-30"]], ["FVAC", ["2026-12-30"]]]);
  });

  // A database without machines_classify checks nothing.
  const bare = fakePool([...rules, [/FROM planning\.machines_classify/, Object.assign(new Error("missing"), { code: "42P01" })]]);
  await withApi(bare, async (api) => assert.equal((await save(api, "AT-FADL", { specialDays: {}, specialMc: { "2026-12-30": 6 } })).status, 200));
});

test("a shift saves the machines chosen for it: at most one per MC, each a machine of that gate", async () => {
  const pool = fakePool([
    [/FROM planning\.capacity_setting/, [
      row({ gate_name: "FVAC", mc: 2, mc_nos: ["V-01"] }), row({ gate_name: "FVAC", shift_code: "night", mc: 2 }),
    ]],
    [/FROM planning\.machines_classify/, [
      { mc_no: "V-01", gate: "FVAC" }, { mc_no: "V-02", gate: "FVAC" }, { mc_no: "A-01", gate: "FADL" },
    ]],
  ]);
  await withApi(pool, async (api) => {
    const send = (day, night = shiftInput) => api("/capacity", { method: "PUT", body: { gates: [{ gate: "FVAC", shifts: { day, night } }] } });
    // More machines than MC, a repeated machine, or a machine of another gate is refused.
    assert.equal((await send({ ...shiftInput, mcNos: ["V-01", "V-02", "V-03"] })).status, 400);
    assert.equal((await send({ ...shiftInput, mcNos: ["V-01", "V-01"] })).status, 400);
    const wrongGate = await send({ ...shiftInput, mcNos: ["A-01"] });
    assert.equal(wrongGate.status, 400);
    assert.match((await wrongGate.json()).message, /A-01 is not a machine of FVAC/);
    assert.ok(!pool.log.some((entry) => entry.sql.startsWith("INSERT")));
    // Two machines on day; night sends no list, so its stored (empty) list is kept.
    assert.equal((await send({ ...shiftInput, mcNos: [" V-01", "V-02"] })).status, 200);
  });
  const upserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  assert.equal(upserts.length, 1);
  assert.deepEqual([upserts[0].params[1], JSON.parse(upserts[0].params[18])], ["day", ["V-01", "V-02"]]);

  const config = buildCapacityConfig([row({ gate_name: "FVAC", mc: 2, mc_nos: ["V-01", " ", 7] })]);
  assert.deepEqual(config.find((item) => item.gate === "FVAC").shifts.day.mcNos, ["V-01"]);
  assert.equal(config.find((item) => item.gate === "FVAC").shifts.night.mcNos, null);
});

test("a save without machines keeps the stored ones, cut to the MC count", async () => {
  const pool = fakePool([[/FROM planning\.capacity_setting/, [
    row({ gate_name: "FVAC", mc: 3, mc_nos: ["V-01", "V-02", "V-03"] }), row({ gate_name: "FVAC", shift_code: "night", mc: 2 }),
  ]]]);
  await withApi(pool, async (api) => {
    const body = { gates: [{ gate: "FVAC", shifts: { day: { ...shiftInput, mcLines: 1 }, night: shiftInput } }] };
    assert.equal((await api("/capacity", { method: "PUT", body })).status, 200);
  });
  const upserts = pool.log.filter((entry) => entry.sql.startsWith("INSERT INTO planning.capacity_setting"));
  assert.equal(upserts.length, 1);
  assert.deepEqual([upserts[0].params[3], JSON.parse(upserts[0].params[18])], [1, ["V-01"]]);
  // Keeping machines never asks machines_classify.
  assert.ok(!pool.log.some((entry) => /machines_classify/.test(entry.sql)));
});

test("the machine list names each leveled gate's machines", async () => {
  const pool = fakePool([[/FROM planning\.machines_classify/, [
    { mc_no: "V-01", mc_type: "Q", gate: "AT-FVAC" }, { mc_no: "F-01", mc_type: null, gate: "FIN" },
  ]]]);
  await withApi(pool, async (api) => {
    const response = await api("/capacity/machines");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.machines, [
      { mcNo: "V-01", mcType: "Q", gate: "AT-FVAC" }, { mcNo: "F-01", mcType: null, gate: "FIN" },
    ]);
  });
  assert.deepEqual(pool.log.find((entry) => /machines_classify/.test(entry.sql)).params, [LEVELING_GATES]);
});

test("saving a gate creates its next revision with who saved it and only the moved cards", async () => {
  const rules = [
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
  ];
  const move = { workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool(rules);
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody() })).status, 200);
    const saved = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 }, moves: [move], note: "Pushed for FVAC" }) });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).data.saved, [{ gate: "FADL", revision: 2 }]);
  });
  const revision = pool.planTables.revisions.find((r) => r.gate === "FADL" && r.revisionNo === 2);
  assert.deepEqual([revision.savedBy, revision.savedByName, revision.saveMode, revision.note, revision.baselineRevisionNo, revision.movedCount],
    ["planner", "planner", "normal", "Pushed for FVAC", 1, 1]);
  // A normal save keeps using the rows the first save captured (under FADL r1).
  assert.deepEqual(capturedBaselines(pool), [["FADL", 1, "first_save", 1]]);
  assert.deepEqual(movedCards(pool).map((card) => [card.card_key, card.gate_name, card.prd_name, card.source_arrive_date, card.planned_date]),
    [[move.workKey, "FADL", "PRD-A", "2026-11-16", "2026-11-18"]]);
  assert.deepEqual(pool.planTables.changes.map((change) => [change.card_key, change.change_type, change.from_date, change.to_date]),
    [[move.workKey, "date", "2026-11-16", "2026-11-18"]]);
  assert.deepEqual(rewrites(pool), []);

  // A card that left Summary Gate, or a revision newer than the gate's latest, rolls back without writing.
  for (const body of [saveBody({ base: { FADL: 2 }, moves: [{ ...move, workKey: "LOT:GONE@2026-11-25" }] }), saveBody({ base: { FADL: 7 }, moves: [move] })]) {
    const writes = pool.planTables.revisions.length;
    await withApi(pool, async (api) => {
      assert.equal((await api("/save", { method: "POST", body })).status, 409);
    });
    assert.equal(pool.planTables.revisions.length, writes);
  }
});

test("a save is refused while the gate's shared draft holds a colleague's move this screen has not shown", async () => {
  const draftRow = { gate_name: "FADL", base_revision: 0, draft_seq: 6, draft_mode: "normal", board_order: {}, sync_lots: [],
    moves: { "w9|FADL": { plannedDate: "2026-11-19" } }, updated_by: "somchai", updated_by_name: "Somchai", updated_at: new Date() };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [work()]],
    [/shared_draft[\s\S]*FOR UPDATE/, [draftRow]],
  ]);
  const move = { workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: "2026-11-18" };
  const bodyWith = (draftSeq) => {
    const body = saveBody({ moves: [move] });
    if (draftSeq !== undefined) body.gates[0].draftSeq = draftSeq;
    return body;
  };
  await withApi(pool, async (api) => {
    const refused = await api("/save", { method: "POST", body: bodyWith(5) });
    assert.equal(refused.status, 409);
    const answer = await refused.json();
    assert.deepEqual([answer.code, answer.gates], ["DRAFT_CHANGED", ["FADL"]]);
    assert.match(answer.message, /Somchai changed FADL/);
    // Nothing was saved, and the colleague's draft is still there.
    assert.equal(pool.planTables.revisions.length, 0);
    assert.ok(!pool.log.some((entry) => /UPDATE planning\.capacity_leveling_shared_draft/.test(entry.sql)));
    assert.equal((await api("/save", { method: "POST", body: bodyWith(-1) })).status, 400);
    // Once the screen shows it, the same save goes through and empties the draft.
    assert.equal((await api("/save", { method: "POST", body: bodyWith(6) })).status, 200);
    assert.ok(pool.log.some((entry) => /UPDATE planning\.capacity_leveling_shared_draft/.test(entry.sql)));
  });
});

test("arrival cards group physical lots across due dates, retain allocations and do not clamp history", () => {
  const rows = [work(), work({ due_date: "2026-12-01", pri: 2 }), work({ lot_no: "OLD", arrive_by: "2026-11-01" }), work({ lot_no: "NEED WIP", gate_state: "need_wip", pri: 3 })];
  const result = buildArrivalCards(rows, [], "2026-11-12");
  assert.equal(result.cards.length, 3);
  assert.equal(result.cards[0].allocations.length, 2);
  assert.equal(result.cards[0].baseDate, "2026-11-16");
  assert.equal(result.cards[1].plannedDate, "2026-11-01");
  assert.equal(result.cards[2].loadMin, 0);
  assert.equal(arrivalWorkKey(rows[0]), arrivalWorkKey(rows[1]));
  assert.notEqual(arrivalWorkKey(rows[0]), arrivalWorkKey({ ...rows[0], arrive_by: "2026-11-17" }));
});

test("each gate is saved on its own: saving one gate never writes or blocks another", async () => {
  const rows = [work({ gate_name: "FADL" }), work({ lot_no: "L101", gate_name: "FVAC" })];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, rows]]);
  const fadl = { workKey: arrivalWorkKey(rows[0]), gate: "FADL", plannedDate: "2026-11-18" };
  const fvac = { workKey: arrivalWorkKey(rows[1]), gate: "FVAC", plannedDate: "2026-11-17" };
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [fvac] }) })).status, 200);
    // A planner who loaded the board before FVAC was saved can still save FADL: only FADL is checked.
    const saved = await api("/save", { method: "POST", body: saveBody({ moves: [fadl] }) });
    assert.equal(saved.status, 200);
    // Saving both gates at once is all-or-nothing: a stale FVAC blocks the FADL part too.
    const both = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 },
      moves: [{ ...fadl, plannedDate: "2026-11-19" }, { ...fvac, plannedDate: "2026-11-18" }] }) });
    assert.equal(both.status, 409);
    assert.deepEqual((await both.json()).gates, ["FVAC"]);
  });
  assert.deepEqual(pool.planTables.revisions.map((r) => [r.gate, r.revisionNo]), [["FVAC", 1], ["FADL", 1]]);
  const board = await boardState(pool);
  assert.deepEqual([...board.gates].map(([gate, info]) => [gate, info.revisionNo]), [["FADL", 1], ["FVAC", 1]]);
  assert.deepEqual(board.moves.map((move) => [move.gate_name, move.planned_date]).sort(), [["FADL", "2026-11-18"], ["FVAC", "2026-11-17"]]);
});

test("the same lot arriving at two gates on the same day stays two cards, one per gate", () => {
  const rows = [work({ gate_name: "FVAC" }), work({ gate_name: "FADL" }), work({ gate_name: "FADL", pri: 2 })];
  assert.equal(arrivalWorkKey(rows[0]), arrivalWorkKey(rows[1]), "the readable key itself does not name the gate");
  const { cards, duplicates } = buildArrivalCards(rows, [], "2026-11-12");
  assert.deepEqual(cards.map((card) => [card.gate, card.id, card.allocations.length]),
    [["FVAC", "LOT:L001@2026-11-16|FVAC", 1], ["FADL", "LOT:L001@2026-11-16|FADL", 2]]);
  assert.equal(duplicates, 1);
  const moved = buildArrivalCards(rows, [{ work_key: "LOT:L001@2026-11-16", gate_name: "FADL",
    original_date: "2026-11-16", planned_date: "2026-11-18" }], "2026-11-12").cards;
  assert.deepEqual(moved.map((card) => [card.gate, card.plannedDate]), [["FVAC", "2026-11-16"], ["FADL", "2026-11-18"]]);
});

test("changed source arrival does not silently inherit an old arrival move", () => {
  const original = work();
  const moves = [{ work_key: arrivalWorkKey(original), gate_name: "FADL", original_date: original.arrive_by, planned_date: "2026-11-18" }];
  const changed = buildArrivalCards([work({ arrive_by: "2026-11-17" })], moves, "2026-11-12");
  assert.equal(changed.cards[0].plannedDate, "2026-11-17");
  assert.equal(changed.orphanMoves.length, 1);
});

test("server projects completion forward and honors working days", () => {
  const calendar = { isWorking: date => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0 };
  assert.equal(arrivalEndDate("2026-11-21", 2, calendar), "2026-11-24");
  assert.equal(arrivalEndDate("2026-11-21", 1, calendar), "2026-11-23");
  assert.equal(arrivalEndDate("2026-11-21", null, calendar), null);
});

test("release-date clients cannot save dates as arrival plans", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]]]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: { ...saveBody(), calculationMethod: "gate_max_target_occupancy_v1" } });
    assert.equal(response.status, 400);
  });
  assert.ok(!pool.log.some(entry => entry.sql.startsWith("INSERT")));
});

// Gate overlap is a planner warning, not a save error: the server stores the move as requested.
const saveOverlappingMove = async (row, plannedDate) => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [row]],
  ]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: saveBody({ moves: [{ workKey: arrivalWorkKey(row), gate: "FADL", plannedDate }] }) });
    assert.equal(response.status, 200);
  });
  assert.deepEqual(movedCards(pool).map(card => [card.card_key, card.gate_name, card.planned_date]),
    [[arrivalWorkKey(row), "FADL", plannedDate]]);
  assert.equal(pool.log.at(-1).sql, "COMMIT");
};

test("saving an arrival that overlaps the next gate is allowed and stored as a warning-only move", async () => {
  await saveOverlappingMove(work({ next_arrive_by: "2026-11-19" }), "2026-11-18");
});

test("arrival save and reload preserve source and planned arrival dates with the new plan method", async () => {
  const rows = [work({ prev_must_out: "2026-11-14", next_arrive_by: "2026-11-21" })];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rows],
  ]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: saveBody({ moves: [{ workKey: arrivalWorkKey(rows[0]), gate: "FADL", plannedDate: "2026-11-18" }] }) });
    assert.equal(response.status, 200);
    const load = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    const { data } = await load.json();
    assert.equal(data.revisions[0].revision, 1);
    assert.equal(data.cards[0].baseDate, "2026-11-16");
    assert.equal(data.cards[0].plannedDate, "2026-11-18");
    assert.equal(data.arrivalRows[0].arrive_by, "2026-11-16");
  });
  const { moves } = await boardState(pool);
  assert.deepEqual(moves.map(move => [move.original_date, move.planned_date]), [["2026-11-16", "2026-11-18"]]);
});


test("same-day handoff is valid when completion equals the next gate arrival", async () => {
  const rows = [work({ prev_must_out: "2026-11-17", next_arrive_by: "2026-11-19" })];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, rows]]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: saveBody({ moves: [{ workKey: arrivalWorkKey(rows[0]), gate: "FADL", plannedDate: "2026-11-17" }] }) });
    assert.equal(response.status, 200);
  });
  assert.equal(pool.planTables.revisions.length, 1);
  assert.equal(movedCards(pool).length, 1);
});

test("arriving before the previous gate finishes is allowed and stored as a warning-only move", async () => {
  await saveOverlappingMove(work({ prev_must_out: "2026-11-18", next_arrive_by: "2026-11-25" }), "2026-11-17");
});

const seedRevisions = async (pool, gate, count) => {
  for (let revisionNo = 1; revisionNo <= count; revisionNo++) {
    await seedGate(pool, gate, [work({ gate_name: gate })], { revisionNo, note: `Note ${revisionNo}` });
  }
};

test("gate history is paginated newest first, marks the current revision and is readable without a planner login", async () => {
  const pool = fakePool([]);
  await seedRevisions(pool, "FADL", 55);
  await seedRevisions(pool, "FVAC", 2);
  await withApi(pool, async api => {
    const response = await api("/gates/FADL/revisions");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { data } = await response.json();
    assert.equal(data.gate, "FADL");
    assert.equal(data.revisions.length, 50);
    assert.deepEqual([data.revisions[0].revision, data.revisions[0].isCurrent, data.revisions[0].note, data.revisions[0].savedByName],
      [55, true, "Note 55", "Planner"]);
    assert.ok(data.revisions.slice(1).every(revision => !revision.isCurrent && revision.gate === "FADL"));
    assert.equal(data.nextBefore, 6);
    const next = (await (await api(`/gates/FADL/revisions?before=${data.nextBefore}`)).json()).data;
    assert.deepEqual(next.revisions.map(revision => revision.revision), [5, 4, 3, 2, 1]);
    assert.equal(next.nextBefore, null);
    // Each gate has its own numbering.
    const fvac = (await (await api("/gates/FVAC/revisions")).json()).data;
    assert.deepEqual(fvac.revisions.map(revision => [revision.revision, revision.isCurrent]), [[2, true], [1, false]]);
  }, { admin: false });
});

test("history rejects unknown gates, malformed cursors and revision numbers before reading the database", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    for (const cursor of ["0", "-1", "1.5", "abc", "21474836480", "1&before=2"]) {
      assert.equal((await api(`/gates/FADL/revisions?before=${cursor}`)).status, 400);
    }
    assert.equal((await api("/gates/NOPE/revisions")).status, 400);
    assert.equal((await api("/gates/FADL/revisions/0")).status, 400);
    assert.equal((await api("/gates/FADL/revisions/abc")).status, 400);
    assert.equal((await api("/gates/FADL/revisions/abc/restore", { method: "POST", body: { baseRevision: 1 } })).status, 400);
    assert.equal((await api("/gates/FADL/revisions/1/restore", { method: "POST", body: { baseRevision: 0 } })).status, 400);
  });
  assert.equal(pool.log.length, 0);
});

test("revision details use stored moves and order without reading current source or capacity", async () => {
  const target = "2026-11-18";
  const group = { gate: "FADL", date: target, cardIds: [orderId(work(), target)] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async api => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({
      moves: [{ workKey: arrivalWorkKey(work()), gate: "FADL", plannedDate: target }], boardCardOrder: [group] }) })).status, 200);
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 } }) })).status, 200);
  });
  assert.deepEqual(revisionsOf(pool, "FADL"), [1, 2]);
  const readStart = pool.log.length;
  await withApi(pool, async api => {
    const response = await api("/gates/FADL/revisions/1");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.deepEqual([data.revision.gate, data.revision.revision, data.revision.isCurrent], ["FADL", 1, false]);
    assert.deepEqual(data.boardCardOrder, [group]);
    assert.deepEqual(data.moves[0], { workKey: arrivalWorkKey(work()), gate: "FADL", prdName: "PRD-A", lotNo: "L001",
      dueDate: "2026-11-25", originalDate: "2026-11-16", plannedDate: target });
    const missing = await api("/gates/FADL/revisions/9");
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "REVISION_NOT_FOUND");
  }, { admin: false });
  assert.ok(!pool.log.slice(readStart).some(entry => /planning_summary_gate|capacity_setting|^(INSERT|UPDATE|DELETE)|plan-store:insert/.test(entry.sql)));
});

test("restoring an older revision saves a new revision with its cards, order and baseline, audited against the current one", async () => {
  const source = work();
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [source]],
  ]);
  const move = (plannedDate) => ({ workKey: arrivalWorkKey(source), gate: "FADL", plannedDate });
  await withApi(pool, async api => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [move("2026-11-18")] }) })).status, 200);
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 }, moves: [move("2026-11-19")] }) })).status, 200);
    // Restoring needs the revision the client saw, and an older revision.
    assert.equal((await api("/gates/FADL/revisions/1/restore", { method: "POST", body: { baseRevision: 1 } })).status, 409);
    const current = await api("/gates/FADL/revisions/2/restore", { method: "POST", body: { baseRevision: 2 } });
    assert.equal((await current.json()).code, "ALREADY_CURRENT");
    const restored = await api("/gates/FADL/revisions/1/restore", { method: "POST", body: { baseRevision: 2 } });
    assert.equal(restored.status, 200);
    assert.deepEqual((await restored.json()).data, { gate: "FADL", revision: 3, restoredFrom: 1 });
    const { data } = await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json();
    assert.equal(data.cards[0].plannedDate, "2026-11-18");
    assert.deepEqual(data.revisions.map(r => [r.revision, r.saveMode, r.restoredFrom, r.note]),
      [[3, "restore", 1, "Restored from FADL Version 1"]]);
    assert.deepEqual([data.cards[0].moveHistory[0].revision, data.cards[0].moveHistory[0].fromDate, data.cards[0].moveHistory[0].toDate],
      [3, "2026-11-19", "2026-11-18"]);
  });
  const r3 = pool.planTables.revisions.find(r => r.revisionNo === 3);
  assert.deepEqual([r3.saveMode, r3.restoredFrom, r3.baselineRevisionNo], ["restore", 1, 1]);
  assert.deepEqual(pool.planTables.changes.filter(change => change.revisionNo === 3)
    .map(change => [change.change_type, change.from_date, change.to_date]), [["date", "2026-11-19", "2026-11-18"]]);
});

test("restore changes record date moves and hand-placed reorders only", () => {
  const card = (key, planned, position = null) => ({ card_key: key, planned_date: planned, manual_position: position });
  assert.deepEqual(restoreChanges(
    [card("A", "2026-11-18"), card("B", "2026-11-16", 1), card("C", "2026-11-16", 2), card("NEW", "2026-11-16")],
    [card("A", "2026-11-19"), card("B", "2026-11-16", 2), card("C", "2026-11-16"), card("GONE", "2026-11-16")]),
  [{ card_key: "A", change_type: "date", from_date: "2026-11-19", to_date: "2026-11-18", from_position: null, to_position: null },
    { card_key: "B", change_type: "reorder", from_date: "2026-11-16", to_date: "2026-11-16", from_position: 2, to_position: 1 }]);
});

test("history schema errors explain setup", async () => {
  const error = Object.assign(new Error("column missing"), { code: "42703" });
  const pool = fakePool([]);
  const queries = createMemoryPlanQueries();
  pool.planStore = createPlanStore({ ...queries, fetchRevisions: async () => { throw error; } });
  await withApi(pool, async api => {
    const response = await api("/gates/FADL/revisions");
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "SCHEMA_NOT_READY");
    assert.match(body.message, /manage\.py capacity_leveling_v2/);
  });
});

test("a gate's saved view keeps only that gate and survives changed source, capacity and calendar", async () => {
  let sourceRows = [work(), work({ lot_no: "L101", gate_name: "FVAC" })];
  let settings = [row({ mc: 2 }), row({ shift_code: "night", is_open: false })];
  const group = { gate: "FADL", date: "2026-11-16", cardIds: [orderId(sourceRows[0])] };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, () => sourceRows],
    [/FROM planning\.capacity_setting/, () => settings],
  ]);
  await withApi(pool, async api => {
    const saved = await api("/save", { method: "POST", body: { ...saveBody({ boardCardOrder: [group] }),
      viewSnapshot: { version: 1, data: { forged: true } } } });
    assert.equal(saved.status, 200);
    const view = JSON.parse(pool.planTables.revisions[0].view);
    assert.equal(view.days.length, 28);
    assert.equal(view.today, "2026-11-12");
    assert.equal(view.days[27].date, "2026-12-09");
    assert.deepEqual(Object.keys(view.capacity), ["FADL"]);
    assert.equal(view.capacity.FADL["2026-11-16"].capacityMin, 930);
    assert.deepEqual(view.gates.map(item => item.gate), ["FADL"]);
    assert.deepEqual(view.cards.map(card => card.gate), ["FADL"]);
    assert.deepEqual(view.arrivalRows.map(item => item.lot_no), ["L001"]);
    assert.deepEqual(view.boardCardOrder, [group]);
    assert.equal(view.forged, undefined);
    const history = (await (await api("/gates/FADL/revisions")).json()).data;
    assert.equal(history.revisions[0].hasSnapshot, true);
  });
  sourceRows = [work({ lot_no: "NEW-LOT", qty: 9999 })];
  settings = [row({ mc: 9 })];
  const readStart = pool.log.length;
  await withApi(pool, async api => {
    const response = await api("/gates/FADL/revisions/1");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.snapshot.arrivalRows[0].lot_no, "L001");
    assert.equal(data.snapshot.arrivalRows[0].qty, 1000);
    assert.equal(data.snapshot.capacity.FADL["2026-11-16"].capacityMin, 930);
    assert.deepEqual(data.snapshot.revisions.map(r => [r.gate, r.revision]), [["FADL", 1]]);
    assert.deepEqual(data.snapshot.boardCardOrder, [group]);
  }, { loadCalendar: async () => { throw new Error("Live calendar must not be read"); } });
  assert.ok(!pool.log.slice(readStart).some(entry => /planning_summary_gate|capacity_setting/.test(entry.sql)));
});

test("a gate view keeps the chosen gate's capacity in every resource group", () => {
  const view = { gates: [{ gate: "FADL" }, { gate: "FVAC" }], capacity: { FADL: 1, FVAC: 2 }, requiredCapacity: { FADL: 3 },
    capacityByGroup: { EFPC_GEN: { FADL: 4, FVAC: 5 }, SMT: {} }, cards: [{ gate: "FVAC" }], arrivalRows: [{ gate_name: "FADL" }],
    boardCardOrder: [{ gate: "FVAC" }], orphanMoves: [{ gate_name: "FADL" }], days: [1] };
  assert.deepEqual(gateView(view, "FADL"), { ...view, gates: [{ gate: "FADL" }], capacity: { FADL: 1 }, requiredCapacity: { FADL: 3 },
    capacityByGroup: { EFPC_GEN: { FADL: 4 }, SMT: {} }, cards: [], boardCardOrder: [], revisions: [] });
});

test("a revision saved without a view returns details with no invented historical board", async () => {
  const pool = fakePool([]);
  await seedGate(pool, "FADL", [work()]);
  await withApi(pool, async api => {
    const response = await api("/gates/FADL/revisions/1");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.snapshot, null);
  });
});

test("saving a gate after Reset to Required clears its overrides on a new baseline, leaving other gates alone", async () => {
  const source = work();
  const other = work({ lot_no: "L101", gate_name: "FVAC" });
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [source, other]],
  ]);
  const fvacMove = { workKey: arrivalWorkKey(other), gate: "FVAC", plannedDate: "2026-11-18" };
  await withApi(pool, async api => {
    const first = await api("/save", { method: "POST", body: saveBody({
      moves: [{ workKey: arrivalWorkKey(source), gate: source.gate_name, plannedDate: "2026-11-18" }, fvacMove],
      boardCardOrder: [{ gate: source.gate_name, date: "2026-11-18", cardIds: [orderId(source, "2026-11-18")] }] }) });
    assert.equal(first.status, 200);
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    assert.deepEqual((await (await api(url)).json()).data.cards.map(card => card.plannedDate), ["2026-11-18", "2026-11-18"]);
    // Reset to Required on FADL only: the board loads FADL live; FVAC stays on its saved plan.
    const draft = (await (await api(`${url}&reset=FADL`)).json()).data;
    assert.deepEqual(draft.cards.map(card => [card.gate, card.baseDate]).sort(), [["FADL", "2026-11-16"], ["FVAC", "2026-11-16"]]);
    const saved = await api("/save", { method: "POST", body: saveBody({ base: { FADL: 1 }, mode: "reset", gates: ["FADL"], note: "Reset to Required" }) });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).data.saved, [{ gate: "FADL", revision: 2 }]);
    const reloaded = (await (await api(url)).json()).data;
    const fadl = reloaded.cards.find(card => card.gate === "FADL");
    assert.equal(fadl.plannedDate, source.arrive_by);
    assert.equal(fadl.moveHistory[0].toDate, source.arrive_by);
    assert.equal(reloaded.cards.find(card => card.gate === "FVAC").plannedDate, "2026-11-18");
    assert.deepEqual(reloaded.boardCardOrder, []);
    assert.deepEqual(reloaded.revisions.map(r => [r.gate, r.revision, r.saveMode, r.note]),
      [["FADL", 2, "reset", "Reset to Required"], ["FVAC", 1, "normal", null]]);
  });
  const board = await boardState(pool);
  assert.deepEqual(board.moves.map(move => move.gate_name), ["FVAC"]);
  assert.deepEqual(capturedBaselines(pool).map(([gate, revision, reason]) => [gate, revision, reason]).sort(),
    [["FADL", 1, "first_save"], ["FADL", 2, "reset"], ["FVAC", 1, "first_save"]]);
});

test("snapshot capture failure rolls back the save before any revision or card is inserted", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    const response = await api("/save", { method: "POST", body: saveBody() });
    assert.equal(response.status, 503);
  }, { loadCalendar: async () => { throw new Error("Calendar unavailable"); } });
  assert.equal(pool.log.at(-1).sql, "ROLLBACK");
  assert.ok(!pool.log.some(entry => /^INSERT|plan-store:insert/.test(entry.sql)));
  assert.equal(pool.planTables.revisions.length, 0);
});

test("load cache reuses a complete view, reports metadata, and expires against the configured clock", async () => {
  let clock = 0;
  const records = [];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    const first = await api(url);
    const initial = await first.json();
    assert.equal(first.headers.get("x-capacity-cache"), "MISS");
    clock = 15000;
    const hit = await api(url);
    assert.equal(hit.headers.get("x-capacity-cache"), "HIT");
    assert.equal(hit.headers.get("x-capacity-cache-age-ms"), "15000");
    assert.match(hit.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await hit.json(), initial);
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 1);
    await new Promise(resolve => setImmediate(resolve));
    const record = records.find(record => record.cacheStatus === "HIT");
    // Current DB date, capacity settings, special days, each gate's current revision and the excluded Input WIP list.
    assert.equal(record.queryCount, 5);
    assert.equal(record.rowCount, 1);
    assert.ok(record.responseBytes > 0);
    assert.ok(record.totalMs >= 0);
    assert.doesNotMatch(JSON.stringify(records), /PRD-A|L001|SELECT|gate_arrival_max_target_v1/);
    clock = 60000;
    const expired = await api(url);
    assert.equal(expired.headers.get("x-capacity-cache-reason"), "EXPIRED");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 2);
    await api("/load?startdate=2026-11-12&stopdate=2026-11-21");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 3);
  }, { cacheOptions: { now: () => clock }, logLoadPerformance: record => records.push(record) });
});

test("Refresh rereads external source rows and bypasses the working calendar cache", async () => {
  let rows = [work()];
  const calendarCalls = [];
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, () => rows]]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    await api(url);
    rows = [work({ qty: 77 })];
    assert.equal((await (await api(url)).json()).data.arrivalRows[0].qty, 1000);
    const refreshed = await api(`${url}&refresh=true`);
    assert.equal(refreshed.headers.get("x-capacity-cache"), "REFRESH");
    assert.equal((await refreshed.json()).data.arrivalRows[0].qty, 77);
    assert.equal(calendarCalls.at(-1).force, true);
    assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
  }, { loadCalendar: async (_from, _to, options = {}) => {
    calendarCalls.push(options);
    return { calendar: fakeCalendar(() => true) };
  } });
});

test("fresh capacity, gate revisions and DB day prevent sharing an obsolete view across processes or midnight", async () => {
  let today = "2026-11-12", settings = [row()];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today }]],
    [/capacity_setting/, () => settings],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async api => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    await api(url);
    settings = [row({ mc: 9 })];
    const capacityChanged = await api(url);
    assert.equal(capacityChanged.headers.get("x-capacity-cache"), "MISS");
    // Another backend process saves FADL r1 directly in the database.
    await seedGate(pool, "FADL", [work()]);
    const planChanged = await api(url);
    assert.equal(planChanged.headers.get("x-capacity-cache"), "MISS");
    assert.deepEqual((await planChanged.json()).data.revisions.map((r) => [r.gate, r.revision]), [["FADL", 1]]);
    today = "2026-11-13";
    const nextDay = await api(url);
    assert.equal(nextDay.headers.get("x-capacity-cache"), "MISS");
    assert.equal((await nextDay.json()).data.today, today);
    assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
  });
});

test("capacity and plan writes invalidate only after COMMIT and retain uncached save validation", async () => {
  for (const target of ["capacity", "plan"]) {
    const pool = fakePool([
      [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
      [/planning_summary_gate/, [work()]],
    ]);
    await withApi(pool, async api => {
      const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
      const finished = "/routing/finished?date=2026-11-12";
      await api(url);
      assert.equal((await api(finished)).headers.get("x-in-gate-cache"), "MISS");
      const before = pool.log.length;
      const saved = await api(target === "capacity" ? "/capacity" : "/save", {
        method: target === "capacity" ? "PUT" : "POST",
        body: target === "capacity"
          ? { gates: [{ gate: "FADL", shifts: { day: shiftInput, night: shiftInput } }] }
          : saveBody(),
      });
      assert.equal(saved.status, 200);
      assert.ok(pool.log.slice(before).some(entry => entry.sql === "COMMIT"));
      if (target === "plan") assert.ok(pool.log.slice(before).some(entry => /planning_summary_gate/.test(entry.sql)));
      assert.equal((await api(url)).headers.get("x-capacity-cache"), "MISS");
      assert.equal((await api(url)).headers.get("x-capacity-cache"), "HIT");
      assert.equal((await api(finished)).headers.get("x-in-gate-cache"), target === "plan" ? "MISS" : "HIT");
    });
  }
});

test("Planning In Gate shares Finished reads by date and refreshes cached results on expiry", async () => {
  let clock = 0;
  const pool = fakePool([[/FROM planning\.gate_output_log/, []]]);
  await withApi(pool, async api => {
    const url = "/routing/finished?date=2026-11-12";
    const calls = () => pool.log.filter(entry => /FROM planning\.gate_output_log/.test(entry.sql)).length;
    const replies = await Promise.all(Array.from({ length: 5 }, () => api(url)));
    const payloads = await Promise.all(replies.map(response => response.json()));
    assert.equal(calls(), 1);
    assert.ok(payloads.every(payload => payload.data.checkedAt === payloads[0].data.checkedAt));
    assert.equal((await api(url)).headers.get("x-in-gate-cache"), "HIT");
    assert.equal((await api("/routing/finished?date=2026-11-13")).headers.get("x-in-gate-cache"), "MISS");
    clock = 60000;
    assert.equal((await api(url)).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url + "&refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");
    assert.equal(calls(), 4);
  }, { inGateCacheOptions: { now: () => clock } });
});

test("Planning In Gate caches monthly summaries by scope and keeps detail pinned to the summary cutoff", async () => {
  const pool = fakePool([
    [/JSONB_AGG/i, [{ first_recorded_at: null, last_recorded_at: null, rules: [] }]],
    [/FROM planning\.gate_output_log/, []],
  ]);
  await withApi(pool, async api => {
    const url = "/routing/output/month?month=2026-11&category=ALL";
    const initial = await api(url);
    assert.equal(initial.headers.get("x-in-gate-cache"), "MISS");
    const original = await initial.json();
    const hit = await api(url);
    assert.equal(hit.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual(await hit.json(), original);
    assert.equal((await api(url + "&search=example")).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url.replace("category=ALL", "category=SMT"))).headers.get("x-in-gate-cache"), "MISS");
    assert.equal((await api(url + "&refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");
    const query = new URLSearchParams({ month: "2026-11", gate: "FVAC", date: "2026-11-12", asOf: original.data.checkedAt });
    const detail = await api("/routing/output/lots?" + query);
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get("x-in-gate-cache"), null);
    assert.equal((await detail.json()).data.checkedAt, original.data.checkedAt);
  });
});

test("failed transactions do not discard a valid cached view", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [work()]],
    [/^COMMIT$/, new Error("Synthetic commit failure")],
  ]);
  await withApi(pool, async api => {
    await api("/load");
    const failed = await api("/save", { method: "POST", body: saveBody() });
    assert.equal(failed.status, 503);
    assert.equal(pool.log.at(-1).sql, "ROLLBACK");
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "HIT");
  });
});

test("concurrent capacity viewers share the expensive query and retry failed calendar loads", async () => {
  let calendarReads = 0, failCalendar = true;
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    assert.equal((await api("/load")).status, 503);
    failCalendar = false;
    const before = pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length;
    const responses = await Promise.all(Array.from({ length: 10 }, () => api("/load")));
    assert.ok(responses.every(response => response.status === 200));
    assert.ok(responses.some(response => response.headers.get("x-capacity-cache") === "SHARED"));
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length - before, 1);
    assert.equal(calendarReads, 2);
  }, { loadCalendar: async () => {
    calendarReads++;
    await new Promise(resolve => setTimeout(resolve, 25));
    if (failCalendar) throw new Error("Synthetic calendar outage");
    return { calendar: fakeCalendar(() => true) };
  } });
});

test("invalid date ranges never run works SQL and disabled load caching remains observable", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async api => {
    assert.equal((await api("/load?startdate=invalid")).status, 400);
    assert.ok(!pool.log.some(entry => /planning_summary_gate/.test(entry.sql)));
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "BYPASS");
    assert.equal((await api("/load")).headers.get("x-capacity-cache"), "BYPASS");
    assert.equal(pool.log.filter(entry => /planning_summary_gate/.test(entry.sql)).length, 2);
  }, { cacheOptions: { ttlMs: 0 } });
});

test("/load stays on the gate's saved revision until sync=<gate>, /source-check reports unaccepted new lots, and a sync save takes them while keeping moves", async () => {
  let today = "2026-11-12";
  const initialRows = [
    work({ lot_no: "L001", gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 8, pri: 1 }),
    work({ lot_no: "L002", gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 3, pri: 2 }),
    work({ lot_no: "L003", gate_name: "FVAC", arrive_by: "2026-11-11", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null, rem_proc_in_gate: 1, pri: 3 }),
  ];
  let liveRows = initialRows;
  let settings = [
    row({ gate_name: "FVAC", mc: 1 }),
    row({ gate_name: "FVAC", shift_code: "night", is_open: false }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today }]],
    [/FROM planning\.capacity_setting/, () => settings],
    [/GROUP BY g\.gate_name, TRIM\(g\.lot_no\)/, () => liveRows.filter(r => r.gate_state !== "passed" && r.lot_no).map(r => ({
      gate_name: r.gate_name,
      lot_no: r.lot_no,
      prd_name: r.prd_name,
      due_date: r.due_date,
      process_group: r.process_group,
      prd_category: r.prd_category,
      arrive_by: r.arrive_by,
      gate_state: r.gate_state,
    }))],
    [/planning_summary_gate/, () => liveRows],
  ]);

  await withApi(pool, async api => {
    const moveL2 = { workKey: arrivalWorkKey(initialRows[1]), gate: "FVAC", plannedDate: "2026-11-16" };
    const pastMove = { workKey: arrivalWorkKey(initialRows[2]), gate: "FVAC", plannedDate: "2026-11-13" };
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [moveL2, pastMove] }) })).status, 200);

    // Advance day and add NEW-LOT in live Summary Gate; L001 leaves WIP while L002 and L003 stay.
    today = "2026-11-14";
    liveRows = [
      work({ lot_no: "L002", gate_name: "FVAC", arrive_by: "2026-11-14", rem_proc_in_gate: 99, pri: 1 }),
      work({ lot_no: "L003", gate_name: "FVAC", arrive_by: "2026-11-11", rem_proc_in_gate: 1, pri: 2 }),
      work({ lot_no: "NEW-LOT", gate_name: "FVAC", arrive_by: "2026-11-14", rem_proc_in_gate: 5, pri: 3 }),
    ];
    settings = [
      row({ gate_name: "FVAC", mc: 4 }),
      row({ gate_name: "FVAC", shift_code: "night", is_open: false }),
    ];

    // Default /load keeps the saved plan locked (NEW-LOT is NOT silently absorbed when switching pages!).
    const lockedLoad = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.deepEqual(lockedLoad.arrivalRows.map(r => r.lot_no), ["L001", "L002", "L003"]);
    assert.equal(lockedLoad.capacity.FVAC["2026-11-14"].capacityMin, 4 * 465);

    // /source-check detects NEW-LOT with its full details so Update Lots (+1) stays visible.
    const check = (await (await api("/source-check")).json()).data;
    assert.deepEqual(check.lotKeys, ["FVAC|L002|2026-11-14", "FVAC|L003|2026-11-11", "FVAC|NEW-LOT|2026-11-14"]);
    assert.equal(check.lots.length, 3);
    assert.equal(check.lots[2].lotNo, "NEW-LOT");
    assert.equal(check.lots[2].prdName, "PRD-A");
    assert.equal(check.lots[2].dueDate, "2026-11-25");
    assert.equal(check.lots[2].processGroup, "EFPC_GEN");
    assert.equal(check.lots[2].arriveBy, "2026-11-14");
    assert.equal(check.latestPlanVersion, undefined);

    // Explicit sync=FVAC pulls NEW-LOT while preserving saved moves on L002 and past move on L003.
    const syncedLoad = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20&refresh=true&sync=FVAC")).json()).data;
    assert.deepEqual(syncedLoad.arrivalRows.map(r => r.lot_no), ["L002", "L003", "NEW-LOT"]);
    assert.equal(syncedLoad.cards.find(c => c.lotNo === "L002").plannedDate, "2026-11-16", "saved move is preserved across sync");
    assert.equal(syncedLoad.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-13", "past saved move is preserved");

    // Saving FVAC in sync mode locks the updated lot list (including NEW-LOT) and retains past move on L003.
    const nextMove = { workKey: arrivalWorkKey(liveRows[2]), gate: "FVAC", plannedDate: "2026-11-17" };
    const savedV2 = await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, moves: [moveL2, nextMove], mode: "sync" }) });
    assert.equal(savedV2.status, 200);
    assert.deepEqual((await savedV2.json()).data.saved, [{ gate: "FVAC", revision: 2 }]);
    assert.deepEqual(capturedBaselines(pool), [["FVAC", 1, "first_save", 3], ["FVAC", 2, "sync", 3]]);

    const afterSave = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.deepEqual(afterSave.revisions.map(r => [r.gate, r.revision, r.saveMode]), [["FVAC", 2, "sync"]]);
    assert.deepEqual(afterSave.arrivalRows.map(r => r.lot_no), ["L002", "L003", "NEW-LOT"]);
    assert.equal(afterSave.cards.find(c => c.lotNo === "NEW-LOT").plannedDate, "2026-11-17");
    assert.equal(afterSave.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-13");

    // Explicit Reset to Required clears all saved overrides including past moves.
    const savedV3 = await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 2 }, mode: "reset", gates: ["FVAC"], note: "Reset" }) });
    assert.equal(savedV3.status, 200);
    const afterReset = (await (await api("/load?startdate=2026-11-14&stopdate=2026-11-20")).json()).data;
    assert.equal(afterReset.revisions[0].revision, 3);
    assert.equal(afterReset.cards.find(c => c.lotNo === "L003").plannedDate, "2026-11-11");
  });
});

test("/current (Planning In Gate) keeps a saved gate's lots frozen and merges live WIP status without mutating its saved revision view", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-IG-1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 5, pri: 2 }),
    work({ ...rowBase, lot_no: "LOT-IG-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 10, pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-C-1", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-C-2", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 2 }),
    work({ ...rowBase, lot_no: "LOT-C-3", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 3 }),
  ];
  let liveRows = initialRows;
  const savedOrderIds = [
    orderId(initialRows[0]), orderId(initialRows[1]),
    orderId(initialRows[4]), orderId(initialRows[2]), orderId(initialRows[3]),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", mc: 2 }), row({ gate_name: "FVAC", shift_code: "night", is_open: false })]],
    [/planning_summary_gate/, () => liveRows],
  ]);

  await withApi(pool, async api => {
    const saveV1 = await api("/save", {
      method: "POST",
      body: saveBody({ boardCardOrder: [{ gate: "FVAC", date: "2026-11-14", cardIds: savedOrderIds }] }),
    });
    assert.equal(saveV1.status, 200);

    liveRows = [
      work({ ...rowBase, lot_no: "LOT-IG-1", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FTPK", rem_proc_in_gate: 4, pri: 2, gate_name: "FIN" }),
      work({ ...rowBase, lot_no: "LOT-IG-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 99, pri: 1, is_hold: true }),
      work({ ...rowBase, lot_no: "LOT-C-1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "OTHER", rem_proc_in_gate: 3, pri: 1 }),
      work({ ...rowBase, lot_no: "LOT-C-2", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 8, pri: 2 }),
      work({ ...rowBase, lot_no: "LOT-C-3", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 1, pri: 3 }),
      work({ ...rowBase, lot_no: "LOT-NEW", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 1, pri: 1 }),
    ];

    // Default /load keeps FVAC on its 5 saved lots (LOT-NEW waits for explicit Update Lots);
    // FIN has never been saved, so it follows Summary Gate live.
    const loaded = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).json()).data;
    assert.deepEqual(loaded.arrivalRows.filter(r => r.gate_name === "FVAC").map(r => r.lot_no).sort(),
      ["LOT-C-1", "LOT-C-2", "LOT-C-3", "LOT-IG-1", "LOT-IG-2"]);
    assert.deepEqual(loaded.arrivalRows.filter(r => r.gate_name === "FIN").map(r => r.lot_no), ["LOT-IG-1"]);

    const logBeforeHistorical = pool.log.length;
    const historical = (await (await api("/gates/FVAC/revisions/1")).json()).data;
    assert.ok(!pool.log.slice(logBeforeHistorical).some(entry => /planning_summary_gate/.test(entry.sql)),
      "a revision's history view must not read live Summary Gate");
    assert.equal(historical.snapshot.arrivalRows.find(r => r.lot_no === "LOT-C-1").gate_state, "coming");
    assert.equal(historical.snapshot.arrivalRows.find(r => r.lot_no === "LOT-IG-2").is_hold, false);

    // /current (used by Planning In Gate) keeps FVAC frozen to its 5 saved lots + live WIP status.
    const liveUrl = "/current";
    const firstLive = await api(liveUrl);
    assert.equal(firstLive.headers.get("x-in-gate-cache"), "MISS");
    const livePlan = (await firstLive.json()).data;
    assert.deepEqual(livePlan.snapshot.arrivalRows.filter(r => r.gate_name === "FVAC").map(r => r.lot_no).sort(),
      ["LOT-C-1", "LOT-C-2", "LOT-C-3", "LOT-IG-1", "LOT-IG-2"]);
    // FIN has never been saved, so it follows Summary Gate live.
    assert.deepEqual(livePlan.snapshot.arrivalRows.filter(r => r.gate_name === "FIN").map(r => r.lot_no), ["LOT-IG-1"]);
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").passedGate, true);
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").currentGate, "FIN");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-1").currentProc, "FTPK");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-C-1").gateState, "in_gate");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-C-1").savedGateState, "coming");
    assert.equal(livePlan.snapshot.cards.find(c => c.lotNo === "LOT-IG-2").isHold, true);
    const beforeHit = pool.log.length;
    const hit = await api(liveUrl);
    assert.equal(hit.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual((await hit.json()).data, livePlan);
    assert.ok(pool.log.slice(beforeHit).some(entry => /plan-store:fetchCurrent/.test(entry.sql)));
    assert.ok(!pool.log.slice(beforeHit).some(entry => /planning_summary_gate/.test(entry.sql)));
    assert.equal((await api(liveUrl + "?refresh=true")).headers.get("x-in-gate-cache"), "REFRESH");

    // Saving v2 on the locked plan preserves LOT-IG-1 in the snapshot and promotes LOT-C-1 / LOT-C-2.
    const promotedOrder = [
      orderId(initialRows[0]), orderId(initialRows[1]),
      orderId(initialRows[3]), orderId(initialRows[2]), orderId(initialRows[4]),
    ];
    const saveV2 = await api("/save", {
      method: "POST",
      body: saveBody({ base: { FVAC: 1 }, boardCardOrder: [{ gate: "FVAC", date: "2026-11-14", cardIds: promotedOrder }] }),
    });
    assert.equal(saveV2.status, 200);
    const v2 = await boardState(pool);
    assert.equal(v2.lockedRows.find(r => r.lot_no === "LOT-C-1").saved_gate_state, "in_gate");
    assert.equal(v2.lockedRows.find(r => r.lot_no === "LOT-C-2").saved_gate_state, "in_gate");
    assert.equal(v2.lockedRows.find(r => r.lot_no === "LOT-C-3").saved_gate_state, "coming");
    assert.deepEqual(v2.lockedRows.map(r => r.lot_no).sort(), ["LOT-C-1", "LOT-C-2", "LOT-C-3", "LOT-IG-1", "LOT-IG-2"]);
  });
});

test("board workload is the gate process runtime per lot against the day's capacity", () => {
  const sampleRow = work({ gate_name: "FADL", route_runtime_min: 1200, route_load_reason: "runtime" });
  const arrival = buildArrivalCards([sampleRow], [], "2026-11-12");
  assert.equal(arrival.cards[0].loadMin, 1200);
  assert.equal(arrival.cards[0].loadReason, "runtime");

  const sixLots = Array.from({ length: 6 }, (_, i) => work({ lot_no: `LOT-${i}`, route_runtime_min: 1200, route_load_reason: "runtime" }));
  const totalLoad = buildArrivalCards(sixLots, [], "2026-11-12").cards.reduce((sum, c) => sum + c.loadMin, 0);
  const eightMcCap = dayCapacity(gate({ mcLines: 8 }, { mcLines: 8 }), "2026-11-16", true).capacityMin;
  assert.equal(totalLoad, 7200);
  assert.equal(eightMcCap, 7440);
  assert.equal(Math.round((totalLoad / eightMcCap) * 100), 97);
});

test("includeOt=false excludes default OT and Special-Day OT overrides while keeping normal, work and off days", () => {
  const cfg = gate(
    { mcLines: 2, otEnabled: true, specialDays: { "2026-11-15": "ot", "2026-11-17": "off", "2026-11-18": "work" } },
    { enabled: false, mcLines: 2, specialDays: { "2026-11-16": "ot", "2026-11-18": "work" } }
  );
  // Working day: Day OT is stripped to 930; Night special "ot" on disabled shift reverts to closed.
  const mon = dayCapacity(cfg, "2026-11-16", true, { includeOt: false });
  assert.deepEqual([mon.capacityMin, mon.hasOt, mon.shifts.day.otOn, mon.shifts.night.open], [930, false, false, false]);
  // Holiday opened via Special-Day "ot": stays OFF before OT.
  const sun = dayCapacity(cfg, "2026-11-15", false, { includeOt: false });
  assert.deepEqual([sun.off, sun.capacityMin, sun.hasOt], [true, 0, false]);
  // Explicit Day Off stays OFF.
  const tue = dayCapacity(cfg, "2026-11-17", true, { includeOt: false });
  assert.deepEqual([tue.off, tue.capacityMin], [true, 0]);
  // Explicit Normal ("work") special day opens closed night shift without OT.
  const wed = dayCapacity(cfg, "2026-11-18", true, { includeOt: false });
  assert.deepEqual([wed.capacityMin, wed.hasOt, wed.shifts.day.open, wed.shifts.night.open], [1860, false, true, true]);
});

test("load endpoint returns pre-OT requiredCapacity alongside OT-enabled capacity", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, [
      row({ gate_name: "FADL", mc: 2, ot_on: true }),
      row({ gate_name: "FADL", shift_code: "night", mc: 2, ot_on: true }),
    ]],
    [/FROM planning\.capacity_special_day/, [special("2026-11-15", { day_type: "ot" })]],
    [/planning_summary_gate/, [work()]],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/load?startdate=2026-11-14&stopdate=2026-11-16");
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.capacity.FADL["2026-11-14"].capacityMin, 2 * 2 * 615);
    assert.equal(data.capacity.FADL["2026-11-14"].hasOt, true);
    assert.equal(data.requiredCapacity.FADL["2026-11-14"].capacityMin, 1860);
    assert.equal(data.requiredCapacity.FADL["2026-11-14"].hasOt, false);
    assert.equal(data.capacity.FADL["2026-11-15"].off, false);
    assert.equal(data.capacity.FADL["2026-11-15"].capacityMin, 2 * 615);
    assert.equal(data.requiredCapacity.FADL["2026-11-15"].off, true);
    assert.equal(data.requiredCapacity.FADL["2026-11-15"].capacityMin, 0);
  });
});

test("saving gates stores every card of each saved gate in plain columns, including Need WIP without a lot", async () => {
  const rows = [
    work({ lot_no: "L001", pcs_per_sheet: 12, qty: 1000, sheets: 84 }),
    work({ lot_no: "L002", gate_name: "FIN", next_gate: "W/H", pcs_per_sheet: 20, qty: 500, sheets: 25 }),
    work({ lot_no: null, status: "need wip", gate_state: "need_wip" }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rows],
  ]);
  await withApi(pool, async (api) => {
    const response = await api("/save", { method: "POST", body: saveBody({ gates: ["FADL", "FIN"] }) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.saved, [{ gate: "FADL", revision: 1 }, { gate: "FIN", revision: 1 }]);
  });
  const cards = pool.planTables.cards;
  assert.deepEqual(cards.filter((card) => card.card_kind === "lot")
    .map((card) => [card.lot_no, card.gate_name, card.prd_name, card.next_gate, card.process_group, card.planned_date,
      card.qty_pcs, card.qty_sheets, card.pcs_per_sheet]),
  [["L001", "FADL", "PRD-A", "FIN", "EFPC_GEN", "2026-11-16", 1000, 84, 12],
    ["L002", "FIN", "PRD-A", "W/H", "EFPC_GEN", "2026-11-16", 500, 25, 20]]);
  const need = cards.find((card) => card.card_kind === "need");
  assert.deepEqual([need.lot_no, need.gate_name, need.card_key.startsWith("NEED:PRD-A|94-1|")], [null, "FADL", true]);
  assert.deepEqual(capturedBaselines(pool).sort(), [["FADL", 1, "first_save", 2], ["FIN", 1, "first_save", 1]]);
});

test("GET /current?compact=true returns every gate's current plan in one call, strips duplicated card allocations, and skips revision reads on cache HIT", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-A", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 5, pri: 1 }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", mc: 2 })]],
    [/planning_summary_gate/, () => initialRows],
  ]);

  await withApi(pool, async (api) => {
    // Before any gate is saved there is no plan: null, not 404.
    const empty = await api("/current?compact=true");
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).data, null);

    // Save FVAC r1 then load the current plan in a single request.
    const saved = await api("/save", { method: "POST", body: saveBody({ gates: ["FVAC"] }) });
    assert.equal(saved.status, 200);
    const missRes = await api("/current?compact=true");
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get("x-in-gate-cache"), "MISS");
    const missBody = (await missRes.json()).data;
    assert.deepEqual(missBody.revisions.map((r) => [r.gate, r.revision, r.savedBy]), [["FVAC", 1, "planner"]]);
    assert.deepEqual(missBody.snapshot.revisions, missBody.revisions);
    assert.equal(missBody.snapshot.cards.length, 1);
    assert.equal("allocations" in missBody.snapshot.cards[0], false, "compact mode must omit duplicated card.allocations");
    assert.equal(missBody.snapshot.arrivalRows.length, 1);

    // Second request hits cache and must NOT re-read the saved view, moves or live Summary Gate.
    const beforeHit = pool.log.length;
    const hitRes = await api("/current?compact=true");
    assert.equal(hitRes.status, 200);
    assert.equal(hitRes.headers.get("x-in-gate-cache"), "HIT");
    assert.deepEqual((await hitRes.json()).data, missBody);
    const hitQueries = pool.log.slice(beforeHit);
    assert.ok(!hitQueries.some((entry) => /plan-store:fetch(View|Cards|BaselineRows|Changes)/.test(entry.sql)), "cache HIT must not re-read the saved plan");
    assert.ok(!hitQueries.some((entry) => /planning_summary_gate/.test(entry.sql)), "cache HIT must not query live Summary Gate");
  });
});

test("GET /current/version names the plan /current gives: it changes with a new revision or new capacity, and reads no board", async () => {
  const settings = [row({ gate_name: "FVAC", mc: 2 })];
  const first = work({ gate_name: "FVAC", lot_no: "LOT-A", arrive_by: "2026-11-14" });
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => settings],
    [/planning_summary_gate/, () => [first]],
  ]);
  await withApi(pool, async (api) => {
    const version = async () => (await (await api("/current/version")).json()).data.version;
    const current = async () => (await (await api("/current?compact=true")).json()).data;
    assert.equal(await version(), null); // No gate saved yet: /current has no plan either.

    const save = (body) => api("/save", { method: "POST", body: saveBody(body) });
    assert.equal((await save({ gates: ["FVAC"] })).status, 200);
    const one = await version();
    assert.match(one, /^[0-9a-f]{64}$/);
    assert.equal((await current()).version, one);
    assert.equal(await version(), one);

    const before = pool.log.length;
    await version();
    assert.ok(!pool.log.slice(before).some((entry) => /planning_summary_gate|plan-store:fetch(View|Cards|BaselineRows|Changes)/.test(entry.sql)));

    const move = { workKey: arrivalWorkKey(first), gate: "FVAC", plannedDate: "2026-11-17" };
    assert.equal((await save({ gates: ["FVAC"], moves: [move], base: { FVAC: 1 } })).status, 200);
    const two = await version();
    assert.notEqual(two, one);
    settings[0] = row({ gate_name: "FVAC", mc: 3 });
    const three = await version();
    assert.notEqual(three, two);
    assert.equal((await current()).version, three);
  });
});

test("saving multiple moved cards writes one new revision for the changed gate with every change audited", async () => {
  const rowA = work({ lot_no: "L001", arrive_by: "2026-11-16" });
  const rowB = work({ lot_no: "L002", arrive_by: "2026-11-16" });
  const moveA = { workKey: arrivalWorkKey(rowA), gate: "FADL", plannedDate: "2026-11-17" };
  const moveB = { workKey: arrivalWorkKey(rowB), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [rowA, rowB]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/save", { method: "POST", body: saveBody({ moves: [moveA, moveB] }) });
    assert.equal(res.status, 200);
  });
  const cardInserts = pool.log.filter((entry) => /plan-store:insertCards/.test(entry.sql));
  assert.equal(cardInserts.length, 1, "only the saved gate gets a revision");
  assert.deepEqual(movedCards(pool).map((card) => [card.card_key, card.gate_name, card.lot_no, card.source_arrive_date, card.planned_date]),
    [[moveA.workKey, "FADL", "L001", "2026-11-16", "2026-11-17"], [moveB.workKey, "FADL", "L002", "2026-11-16", "2026-11-18"]]);
  assert.deepEqual(pool.planTables.changes.map((change) => [change.card_key, change.change_type]),
    [[moveA.workKey, "date"], [moveB.workKey, "date"]]);
  const fadl = pool.planTables.revisions.find((revision) => revision.gate === "FADL");
  assert.deepEqual([fadl.revisionNo, fadl.cardCount, fadl.movedCount], [1, 2, 2]);
});

test("edge cases: concurrent /current calls coalesce into one load, a failed live read does not poison the cache, and a new revision is current at once", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-14", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-E1", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 4, pri: 1 }),
  ];
  let failWorks = false;
  let worksCalls = 0;

  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", mc: 2 })]],
    // Passed rows of the saved lots (PASSED_ROWS_SQL) are a separate, smaller read; count the live load only.
    [/gate_state = 'passed'/, () => []],
    [/planning_summary_gate/, () => {
      worksCalls++;
      if (failWorks) throw new Error("Simulated Summary Gate outage");
      return initialRows;
    }],
  ]);
  // Add small async delay on works query so concurrent requests overlap in flight.
  const origQuery = pool.query;
  pool.query = async (sql, params) => {
    if (/planning_summary_gate/.test(sql) && !failWorks) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return origQuery(sql, params);
  };
  pool.connect = async () => ({ query: pool.query, release() {} });

  await withApi(pool, async (api) => {
    const first = await api("/save", { method: "POST", body: saveBody({ gates: ["FVAC"] }) });
    assert.equal(first.status, 200);

    // 1) Failed live query returns 503 and does NOT poison cache on retry.
    failWorks = true;
    assert.equal((await api("/current?compact=true")).status, 503);
    failWorks = false;

    // 2) 5 concurrent requests coalesce into 1 Summary Gate query (SHARED).
    const beforeBurst = worksCalls;
    const burst = await Promise.all(Array.from({ length: 5 }, () => api("/current?compact=true")));
    assert.ok(burst.every(res => res.status === 200));
    assert.equal(worksCalls - beforeBurst, 1, "concurrent /current requests must share one live load");
    assert.ok(burst.some(res => res.headers.get("x-in-gate-cache") === "SHARED"));

    // 3) Saving FVAC r2 invalidates the cache; /current shows r2 and r1 is no longer current.
    const second = await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, mode: "sync", gates: ["FVAC"] }) });
    assert.equal(second.status, 200);
    const current = await api("/current?compact=true");
    assert.equal(current.status, 200);
    assert.equal(current.headers.get("x-in-gate-cache"), "MISS");
    assert.deepEqual((await current.json()).data.revisions.map((r) => [r.gate, r.revision, r.saveMode]), [["FVAC", 2, "sync"]]);
    const older = (await (await api("/gates/FVAC/revisions/1")).json()).data;
    assert.equal(older.revision.isCurrent, false);
  });
});

test("a saved lot past its last leveled gate is marked passed from its Summary Gate 'passed' row, which adds no source row", async () => {
  const rowBase = { gate_name: "FIN", arrive_by: "2026-11-14", prev_gate: "FADL", next_gate: null, next_must_out: null };
  const saved = [
    work({ ...rowBase, lot_no: "LOT-DONE", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FTPK", pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-WAIT", gate_state: "coming", current_gate: "FADL", proc_disp: "FADL", pri: 2 }),
  ];
  const passedRow = (overrides) => ({ gate_name: "FIN", lot_no: "LOT-DONE", prd_name: "PRD-A", item: "94-1", po_no: null,
    due_date: "2026-11-25", gate_state: "passed", current_gate: "AFTER_WH", proc_disp: "WH", is_hold: false, ...overrides });
  let live = saved;
  let passed = [];
  const passedParams = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/gate_state = 'passed'/, (params) => (passedParams.push(params), passed)],
    [/planning_summary_gate/, () => live],
  ]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ gates: ["FIN"] }) })).status, 200);
    // LOT-DONE went past FIN, its last leveled gate: the live rows no longer show it at any leveled gate.
    live = [saved[1]];
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20";
    const cardOf = (data, lot) => data.cards.find((card) => card.lotNo === lot);
    // Without its 'passed' row nothing shows that LOT-DONE passed FIN.
    const before = (await (await api(url)).json()).data;
    assert.equal(cardOf(before, "LOT-DONE").passedGate, false);

    passed = [passedRow(), passedRow({ lot_no: "LOT-WAIT", gate_state: "coming" })];
    const loaded = (await (await api(`${url}&refresh=true`)).json()).data;
    assert.deepEqual(passedParams.at(-1).map((list) => [...list].sort()), [["FIN"], ["LOT-DONE", "LOT-WAIT"]]);
    assert.equal(cardOf(loaded, "LOT-DONE").passedGate, true);
    assert.equal(cardOf(loaded, "LOT-DONE").currentGate, "AFTER_WH");
    // A row that is not 'passed' never marks a card, and passed rows never become source rows.
    assert.equal(cardOf(loaded, "LOT-WAIT").passedGate, false);
    assert.deepEqual(loaded.arrivalRows.map((item) => item.lot_no).sort(), ["LOT-DONE", "LOT-WAIT"]);

    // Planning In Gate reads the same state through /current.
    const current = (await (await api("/current")).json()).data;
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "LOT-DONE").passedGate, true);
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "LOT-WAIT").passedGate, false);
  });
});

test("a saved lot that left WIP is marked passed from its gate_output_log row; a lot still at the gate is not", async () => {
  const rowBase = { gate_name: "FIN", arrive_by: "2026-11-14", prev_gate: "FADL", next_gate: "W/H", next_must_out: null };
  const saved = [
    work({ ...rowBase, lot_no: "LOT-GONE", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FIN", pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-REWORK", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FOST2", pri: 2 }),
    work({ ...rowBase, lot_no: "LOT-WH", gate_state: "in_gate", current_gate: "FIN", proc_disp: "FIN", pri: 3 }),
  ];
  const logRow = (lot) => ({ gate_name: "FIN", lot_no: lot, prd_name: "PRD-A", next_gate: "W/H" });
  let live = saved;
  let passed = [];
  let outputLog = [];
  const logParams = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.gate_output_log/, (params) => (logParams.push(params), outputLog)],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ gates: ["FIN"] }) })).status, 200);
    // LOT-GONE finished into stock: no Summary Gate row at any gate. LOT-REWORK is still at FIN.
    // LOT-WH is at W/H, so Summary Gate still has its FIN row marked passed.
    live = [saved[1]];
    passed = [{ gate_name: "FIN", lot_no: "LOT-WH", prd_name: "PRD-A", item: "94-1", po_no: null, due_date: "2026-11-25",
      gate_state: "passed", current_gate: "W/H", proc_disp: "PAK", is_hold: false }];
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20&refresh=true";
    const cardOf = (data, lot) => data.cards.find((card) => card.lotNo === lot);
    const before = (await (await api(url)).json()).data;
    assert.equal(cardOf(before, "LOT-GONE").passedGate, false, "without its output log row nothing shows LOT-GONE passed");

    outputLog = [logRow("LOT-GONE"), logRow("LOT-REWORK"), logRow("LOT-WH")];
    const loaded = (await (await api(url)).json()).data;
    assert.deepEqual(logParams.at(-1).map((list) => [...list].sort()), [["FIN"], ["LOT-GONE", "LOT-REWORK", "LOT-WH"]]);
    assert.equal(cardOf(loaded, "LOT-GONE").passedGate, true);
    assert.equal(cardOf(loaded, "LOT-GONE").currentGate, "W/H");
    assert.equal(cardOf(loaded, "LOT-GONE").currentProc, null, "the log names where the lot went, not where it is now");
    // A live row at the gate outranks the log: the lot is there again (rework), so it has not passed.
    assert.equal(cardOf(loaded, "LOT-REWORK").passedGate, false);
    // Where both say passed, Summary Gate's row wins, as it knows where the lot is now.
    assert.equal(cardOf(loaded, "LOT-WH").passedGate, true);
    assert.equal(cardOf(loaded, "LOT-WH").currentProc, "PAK");
    // Output log rows never become source rows.
    assert.deepEqual(loaded.arrivalRows.map((item) => item.lot_no).sort(), ["LOT-GONE", "LOT-REWORK", "LOT-WH"]);

    // Planning In Gate reads the same state through /current, and a save reads it too.
    const current = (await (await api("/current")).json()).data;
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "LOT-GONE").passedGate, true);
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "LOT-REWORK").passedGate, false);
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FIN: 1 }, gates: ["FIN"] }) })).status, 200);
  });
});

test("passed rows are read only for saved gates: a board with no saved gate skips the query", async () => {
  const pool = fakePool([[/CURRENT_DATE::text/, [{ today: "2026-11-12" }]], [/planning_summary_gate/, [work()]]]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/load?startdate=2026-11-12&stopdate=2026-11-20")).status, 200);
  });
  assert.ok(!pool.log.some((entry) => /gate_state = 'passed'/.test(entry.sql)));
  assert.ok(!pool.log.some((entry) => /gate_output_log/.test(entry.sql)));
});

test("edge case: a moved Need WIP card is stored without a lot or item and with zero quantity", async () => {
  const rowNeed = work({ lot_no: null, item: null, status: "need wip", gate_state: "need_wip", qty: 0, due_date: "2026-11-25" });
  const move = { workKey: arrivalWorkKey(rowNeed), gate: "FADL", plannedDate: "2026-11-18" };
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.planning_summary_gate/, [rowNeed]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/save", { method: "POST", body: saveBody({ moves: [move] }) });
    assert.equal(res.status, 200);
  });
  assert.deepEqual(movedCards(pool).map((card) => [card.card_kind, card.lot_no, card.item, card.qty_pcs, card.due_date, card.planned_date]),
    [["need", null, null, 0, "2026-11-25", "2026-11-18"]]);
});

test("revision cards record planner positions, carried status and comparable fingerprints", () => {
  const rows = [work({ lot_no: "L001", gate_state: "coming", pri: 4 }), work({ lot_no: "L002", gate_state: "in_gate", pri: 2 })];
  const { cards } = buildArrivalCards(rows, [], "2026-11-12");
  const rowsById = new Map(cards.map((card) => [card.id, card.allocations]));
  const order = [{ gate: "FADL", date: "2026-11-16", cardIds: [orderId(rows[1]), orderId(rows[0])] }];
  const ordered = buildRevisionCards(cards, order, rowsById);
  assert.deepEqual(ordered.map((card) => [card.lot_no, card.manual_position, card.gate_state_at_save, card.pri_at_save]),
    [["L001", 2, "coming", 4], ["L002", 1, "in_gate", 2]]);
  // Days without a saved order keep the status recorded earlier (saved_* fields on merged rows).
  const carried = new Map([[cards[0].id, [{ ...rows[0], saved_gate_state: "need_wip", saved_pri: 9 }]]]);
  const unordered = buildRevisionCards([cards[0]], [], carried);
  assert.deepEqual([unordered[0].manual_position, unordered[0].gate_state_at_save, unordered[0].pri_at_save], [null, "need_wip", 9]);
  assert.notEqual(cardsSignature(ordered), cardsSignature(buildRevisionCards(cards, [], rowsById)));
  assert.equal(cardsSignature(ordered), cardsSignature([...ordered].reverse()));
});

test("saved capacity covers cards outside the 28-day window and the live current plan reflects PUT /capacity changes", async () => {
  const pastRow = work({ lot_no: "L-PAST", gate_name: "FADL", arrive_by: "2026-11-02", must_out: "2026-11-04" });
  const futureRow = work({ lot_no: "L-FUTURE", gate_name: "FADL", arrive_by: "2026-12-15", must_out: "2026-12-17" });
  let settings = [
    row({ gate_name: "FADL", shift_code: "day", mc: 2 }),
    row({ gate_name: "FADL", shift_code: "night", mc: 2 }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => settings],
    // The save updates the gate and shift's row in place.
    [/INSERT INTO planning\.capacity_setting/, (params) => {
      settings = settings.filter((item) => !(item.gate_name === params[0] && item.shift_code === params[1]));
      settings.push(row({
        gate_name: params[0], shift_code: params[1], is_open: params[2], mc: params[3],
        mc_types: params[4] === null ? null : JSON.parse(params[4]), manpower: params[5], shift_minutes: params[6],
        ot_on: params[7], ot_minutes: params[8], break1_on: params[9], break1_minutes: params[10],
        break2_on: params[11], break2_minutes: params[12], lunch_on: params[13], lunch_minutes: params[14],
        efficiency: params[15],
      }));
      return [];
    }],
    [/planning_summary_gate/, () => [pastRow, futureRow]],
  ]);

  await withApi(pool, async (api) => {
    const saveRes = await api("/save", { method: "POST", body: saveBody() });
    assert.equal(saveRes.status, 200);
    const savedView = JSON.parse(pool.planTables.revisions[0].view);
    assert.equal(savedView.days.length, 28);
    assert.equal(savedView.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 930);
    assert.equal(savedView.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 930);
    assert.equal(savedView.capacity.FADL["2026-12-15"].shifts.day.capacityMin, 930);
    assert.equal(savedView.capacity.FADL["2026-12-15"].shifts.night.capacityMin, 930);

    // Prime live cache before capacity update
    const beforeCap = await api("/current?compact=true");
    assert.equal(beforeCap.status, 200);
    assert.equal((await beforeCap.json()).data.snapshot.capacity.FADL["2026-11-02"].capacityMin, 1860);

    // Update capacity: 4 MCs on Day Shift, Night Shift closed
    const capRes = await api("/capacity", {
      method: "PUT",
      body: {
        gates: [{
          gate: "FADL",
          shifts: {
            day: { ...shiftInput, mcLines: 4 },
            night: { ...shiftInput, enabled: false, mcLines: 2 },
          },
        }],
      },
    });
    assert.equal(capRes.status, 200);

    // The live current plan immediately reflects updated capacity without waiting for a new save
    const afterCap = await api("/current?compact=true");
    assert.equal(afterCap.status, 200);
    assert.equal(afterCap.headers.get("x-in-gate-cache"), "MISS");
    const liveData = (await afterCap.json()).data;
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.day.open, true);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 4 * 465);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.night.open, false);
    assert.equal(liveData.snapshot.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 0);
    assert.equal(liveData.snapshot.capacity.FADL["2026-12-15"].capacityMin, 4 * 465);

    // The gate's history keeps the capacity it was saved with
    const historical = (await (await api("/gates/FADL/revisions/1")).json()).data;
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.day.capacityMin, 930);
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.night.open, true);
    assert.equal(historical.snapshot.capacity.FADL["2026-11-02"].shifts.night.capacityMin, 930);
  });
});

const { parseLotNotePayload, NOTE_MAX_LENGTH } = require("../routes/10.17.87.244/Planning System/Capacity Leveling/capacityLevelingLotNotes");
const noteRow = (overrides = {}) => ({
  note: "hold for QA", revision: 1, updated_by_name: "planner", updated_at: new Date("2026-11-30T03:00:00Z"), ...overrides,
});
const lotNoteSql = (pool, verb) => pool.log.filter(entry => new RegExp(`^${verb} .*planning\.capacity_leveling_lot_note`).test(entry.sql));

test("lot note payloads trim text and reject invalid lots, oversized notes and revisions", () => {
  assert.deepEqual(parseLotNotePayload({ lotNo: " L001 ", note: "  hold for QA\n", baseRevision: 2 }),
    { lotNo: "L001", note: "hold for QA", baseRevision: 2 });
  assert.equal(parseLotNotePayload({ lotNo: "L001", note: "   ", baseRevision: 0 }).note, "");
  for (const body of [
    { lotNo: "", note: "x", baseRevision: 0 },
    { lotNo: "   ", note: "x", baseRevision: 0 },
    { lotNo: "L".repeat(101), note: "x", baseRevision: 0 },
    { lotNo: "L001", note: 5, baseRevision: 0 },
    { lotNo: "L001", note: "x".repeat(NOTE_MAX_LENGTH + 1), baseRevision: 0 },
    { lotNo: "L001", note: "x", baseRevision: -1 },
    { lotNo: "L001", note: "x", baseRevision: 1.5 },
    { lotNo: "L001", note: "x" },
  ]) assert.throws(() => parseLotNotePayload(body), ValidationError);
});

test("lot notes save immediately with the token's author and reject stale revisions", async () => {
  const pool = fakePool([
    [/INSERT INTO planning\.capacity_leveling_lot_note/, (params) => [noteRow({ note: params[1] })]],
    [/UPDATE planning\.capacity_leveling_lot_note/, (params) => (params[4] === 1 ? [noteRow({ note: params[1], revision: 2 })] : [])],
    [/DELETE FROM planning\.capacity_leveling_lot_note/, (params) => (params[1] === 3 ? [{ lot_no: params[0] }] : [])],
    [/SELECT .* FROM planning\.capacity_leveling_lot_note/, [noteRow({ note: "newer", revision: 3 })]],
  ]);
  await withApi(pool, async api => {
    const created = await api("/lot-note", { method: "PUT", body: { lotNo: " L001 ", note: " hold for QA ", baseRevision: 0, updatedBy: "forged" } });
    assert.equal(created.status, 200);
    assert.deepEqual((await created.json()).data,
      { note: "hold for QA", revision: 1, updatedBy: "planner", updatedAt: "2026-11-30T03:00:00.000Z" });
    assert.deepEqual(lotNoteSql(pool, "INSERT")[0].params, ["L001", "hold for QA", "planner", "planner"]);

    const updated = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "moved to FIN", baseRevision: 1 } });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).data.revision, 2);
    assert.deepEqual(lotNoteSql(pool, "UPDATE")[0].params, ["L001", "moved to FIN", "planner", "planner", 1]);

    const stale = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "stale edit", baseRevision: 2 } });
    assert.equal(stale.status, 409);
    const conflict = await stale.json();
    assert.equal(conflict.code, "NOTE_CONFLICT");
    assert.deepEqual({ note: conflict.data.note, revision: conflict.data.revision }, { note: "newer", revision: 3 });

    const cleared = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "  ", baseRevision: 3 } });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).data, null);
    assert.deepEqual(lotNoteSql(pool, "DELETE")[0].params, ["L001", 3]);

    const staleClear = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "", baseRevision: 1 } });
    assert.equal(staleClear.status, 409);

    const read = await api("/lot-note?lotNo=L001");
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("cache-control"), "no-store");
    assert.equal((await read.json()).data.note, "newer");
    assert.equal((await api("/lot-note")).status, 400);
    assert.equal((await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x" } })).status, 400);
  });
});

test("clearing a lot note that is already gone succeeds and missing notes read as null", async () => {
  const pool = fakePool([[/capacity_leveling_lot_note/, []]]);
  await withApi(pool, async api => {
    assert.equal((await (await api("/lot-note?lotNo=L404")).json()).data, null);
    const cleared = await api("/lot-note", { method: "PUT", body: { lotNo: "L404", note: "", baseRevision: 2 } });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).data, null);
    const blank = await api("/lot-note", { method: "PUT", body: { lotNo: "L404", note: "", baseRevision: 0 } });
    assert.equal(blank.status, 200);
    assert.equal(lotNoteSql(pool, "DELETE").length, 1);
  });
});

test("lot note writes need a planner and report a missing table as schema not ready", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    assert.equal((await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x", baseRevision: 0 } })).status, 401);
  }, { admin: false });
  assert.equal(lotNoteSql(pool, "INSERT").length, 0);

  const missing = fakePool([[/capacity_leveling_lot_note/, Object.assign(new Error("relation does not exist"), { code: "42P01" })]]);
  await withApi(missing, async api => {
    const read = await api("/lot-note?lotNo=L001");
    assert.equal(read.status, 503);
    assert.equal((await read.json()).code, "SCHEMA_NOT_READY");
    const write = await api("/lot-note", { method: "PUT", body: { lotNo: "L001", note: "x", baseRevision: 0 } });
    assert.equal(write.status, 503);
    const listMissing = await api("/lot-notes");
    assert.equal(listMissing.status, 200);
    assert.deepEqual((await listMissing.json()).data, {});
  });
});

test("lot notes index returns a map of all lot notes keyed by lot_no", async () => {
  const pool = fakePool([
    [/SELECT lot_no, .* FROM planning\.capacity_leveling_lot_note/, [
      noteRow({ lot_no: "L001", note: "hold for QA", revision: 2 }),
      noteRow({ lot_no: "L002", note: "rush customer", revision: 1, updated_by_name: "alice" }),
    ]],
  ]);
  await withApi(pool, async api => {
    const res = await api("/lot-notes");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual((await res.json()).data, {
      L001: { note: "hold for QA", revision: 2, updatedBy: "planner", updatedAt: "2026-11-30T03:00:00.000Z" },
      L002: { note: "rush customer", revision: 1, updatedBy: "alice", updatedAt: "2026-11-30T03:00:00.000Z" },
    });
  });
});

const shiftNoteSql = (pool, verb) =>
  pool.log.filter(entry => entry.sql.includes("capacity_leveling_shift_note") && entry.sql.startsWith(verb));

const shiftNoteRow = (overrides = {}) => ({
  gate_name: "FVAC",
  note_date: "2026-12-02",
  shift_code: "day",
  note: "PM machine 08:00-10:00",
  revision: 1,
  updated_by_name: "planner",
  updated_at: new Date("2026-12-02T03:00:00.000Z"),
  ...overrides,
});

test("shift notes create, update, detect stale revisions, clear, and list by key", async () => {
  const pool = fakePool([
    [/INSERT INTO planning\.capacity_leveling_shift_note/, (params) => [shiftNoteRow({ note: params[3] })]],
    [/UPDATE planning\.capacity_leveling_shift_note/, (params) => (params[6] === 1 ? [shiftNoteRow({ note: params[3], revision: 2 })] : [])],
    [/DELETE FROM planning\.capacity_leveling_shift_note/, (params) => (params[3] === 3 ? [{ gate_name: params[0] }] : [])],
    [/SELECT gate_name, to_char\(note_date/, [
      shiftNoteRow({ gate_name: "FVAC", note_date: "2026-12-02", shift_code: "day", note: "PM line 2", revision: 2 }),
      shiftNoteRow({ gate_name: "FVAC", note_date: "2026-12-02", shift_code: "night", note: "Handover check", revision: 1, updated_by_name: "alice" }),
    ]],
    [/SELECT .* FROM planning\.capacity_leveling_shift_note/, [shiftNoteRow({ note: "newer", revision: 3 })]],
  ]);
  await withApi(pool, async api => {
    const created = await api("/shift-note", {
      method: "PUT",
      body: { gate: " FVAC ", date: "2026-12-02", shift: "day", note: " PM line 2 ", baseRevision: 0 },
    });
    assert.equal(created.status, 200);
    assert.deepEqual((await created.json()).data, {
      note: "PM line 2", revision: 1, updatedBy: "planner", updatedAt: "2026-12-02T03:00:00.000Z",
    });
    assert.deepEqual(shiftNoteSql(pool, "INSERT")[0].params, ["FVAC", "2026-12-02", "day", "PM line 2", "planner", "planner"]);

    const updated = await api("/shift-note", {
      method: "PUT",
      body: { gate: "FVAC", date: "2026-12-02", shift: "day", note: "PM finished", baseRevision: 1 },
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).data.revision, 2);

    const stale = await api("/shift-note", {
      method: "PUT",
      body: { gate: "FVAC", date: "2026-12-02", shift: "day", note: "stale edit", baseRevision: 2 },
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "NOTE_CONFLICT");

    const cleared = await api("/shift-note", {
      method: "PUT",
      body: { gate: "FVAC", date: "2026-12-02", shift: "day", note: "   ", baseRevision: 3 },
    });
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).data, null);
    assert.deepEqual(shiftNoteSql(pool, "DELETE")[0].params, ["FVAC", "2026-12-02", "day", 3]);

    const list = await api("/shift-notes?startdate=2026-12-02&stopdate=2026-12-30");
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "no-store");
    assert.deepEqual((await list.json()).data, {
      "FVAC|2026-12-02|day": { note: "PM line 2", revision: 2, updatedBy: "planner", updatedAt: "2026-12-02T03:00:00.000Z" },
      "FVAC|2026-12-02|night": { note: "Handover check", revision: 1, updatedBy: "alice", updatedAt: "2026-12-02T03:00:00.000Z" },
    });

    assert.equal((await api("/shift-note", { method: "PUT", body: { gate: "FVAC", date: "2026-12-02", shift: "over", note: "x", baseRevision: 0 } })).status, 400);
    assert.equal((await api("/shift-note", { method: "PUT", body: { gate: "FVAC", date: "bad-date", shift: "day", note: "x", baseRevision: 0 } })).status, 400);
  });
});

test("shift note writes require planner auth and missing table returns empty map on GET", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    assert.equal((await api("/shift-note", {
      method: "PUT",
      body: { gate: "FVAC", date: "2026-12-02", shift: "day", note: "x", baseRevision: 0 },
    })).status, 401);
  }, { admin: false });

  const missing = fakePool([[/capacity_leveling_shift_note/, Object.assign(new Error("relation does not exist"), { code: "42P01" })]]);
  await withApi(missing, async api => {
    const res = await api("/shift-notes");
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).data, {});
  });
});

test("selective syncLots pulls and saves only the chosen lots while leaving other pending lots untouched", async () => {
  let liveRows = [
    work({ gate_name: "FVAC", lot_no: "L001", arrive_by: "2026-11-16", must_out: "2026-11-17", due_date: "2026-11-20", pri: 1 }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, () => liveRows],
  ]);

  await withApi(pool, async api => {
    const firstSave = await api("/save", {
      method: "POST",
      body: { calculationMethod: "gate_arrival_max_target_v1", note: "init", gates: [{ gate: "FVAC", baseRevision: 0, mode: "normal", moves: [], boardCardOrder: [] }] },
    });
    assert.equal(firstSave.status, 200);

    // Summary Gate changes L001's date AND adds two new lots (L002, L003).
    liveRows = [
      work({ gate_name: "FVAC", lot_no: "L001", arrive_by: "2026-11-18", must_out: "2026-11-19", due_date: "2026-11-22", pri: 1 }),
      work({ gate_name: "FVAC", lot_no: "L002", arrive_by: "2026-11-17", must_out: "2026-11-18", due_date: "2026-11-21", pri: 2 }),
      work({ gate_name: "FVAC", lot_no: "L003", arrive_by: "2026-11-19", must_out: "2026-11-20", due_date: "2026-11-23", pri: 3 }),
    ];

    // 1. Selective /load pulls ONLY L002: L001 keeps its locked 11-16 date, L003 stays out.
    const selectiveLoad = await api(`/load?startdate=2026-11-12&stopdate=2026-11-25&syncLots=${encodeURIComponent(JSON.stringify({ FVAC: ["L002"] }))}`);
    assert.equal(selectiveLoad.status, 200);
    const loadData = (await selectiveLoad.json()).data;
    const fvacCards = loadData.cards.filter(c => c.gate === "FVAC");
    assert.deepEqual(fvacCards.map(c => [c.lotNo, c.baseDate]).sort((a, b) => a[0].localeCompare(b[0])), [
      ["L001", "2026-11-16"],
      ["L002", "2026-11-17"],
    ]);

    // 2. Selective /save persists only L001 (locked 11-16) + L002 (newly pulled); L003 remains excluded.
    const selectiveSave = await api("/save", {
      method: "POST",
      body: {
        calculationMethod: "gate_arrival_max_target_v1",
        note: "pull L002 only",
        gates: [{ gate: "FVAC", baseRevision: 1, mode: "sync", syncLots: ["L002"], moves: [], boardCardOrder: [] }],
      },
    });
    assert.equal(selectiveSave.status, 200);
    assert.equal((await selectiveSave.json()).data.saved[0].revision, 2);

    const afterSave = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-25")).json()).data;
    assert.deepEqual(afterSave.cards.filter(c => c.gate === "FVAC").map(c => [c.lotNo, c.baseDate]).sort((a, b) => a[0].localeCompare(b[0])), [
      ["L001", "2026-11-16"],
      ["L002", "2026-11-17"],
    ]);

    // 3. Selective date-changed update for L001 updates L001 to 11-18 while still keeping L002 and excluding L003.
    const dateUpdateSave = await api("/save", {
      method: "POST",
      body: {
        calculationMethod: "gate_arrival_max_target_v1",
        note: "update L001 date",
        gates: [{ gate: "FVAC", baseRevision: 2, mode: "sync", syncLots: ["L001"], moves: [], boardCardOrder: [] }],
      },
    });
    assert.equal(dateUpdateSave.status, 200);

    const afterDateUpdate = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-25")).json()).data;
    assert.deepEqual(afterDateUpdate.cards.filter(c => c.gate === "FVAC").map(c => [c.lotNo, c.baseDate]).sort((a, b) => a[0].localeCompare(b[0])), [
      ["L001", "2026-11-18"],
      ["L002", "2026-11-17"],
    ]);

    // 4. Reject malformed syncLots query.
    assert.equal((await api("/load?startdate=2026-11-12&stopdate=2026-11-25&syncLots=not-json")).status, 400);
  });
});

test("a saved move follows its card to the new key when Update Lots changes the arrive date or a Need WIP pri", () => {
  const fvac = (lot, arriveBy, extra = {}) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: arriveBy, ...extra });
  const card = (lot, arriveBy) => ({ card_kind: "lot", lot_no: lot, gate_name: "FVAC", card_key: `LOT:${lot}@${arriveBy}` });
  const move = (lot, from, to) => ({ work_key: `LOT:${lot}@${from}`, gate_name: "FVAC", lot_no: lot, original_date: from, planned_date: to });
  const sync = new Set(["FVAC"]);
  const moved = move("L003", "2026-11-18", "2026-11-20");
  const kept = move("L001", "2026-11-16", "2026-11-17");

  // L003 moved 18 -> 20 and Summary Gate now says 19: the planner's 20 stays, with the old source date.
  const carried = carryMovesToNewCards([kept, moved], [card("L001", "2026-11-16"), card("L003", "2026-11-18")],
    [fvac("L001", "2026-11-16"), fvac("L003", "2026-11-19")], sync);
  assert.deepEqual(carried.moves.map((item) => [item.work_key, item.original_date, item.planned_date]), [
    ["LOT:L001@2026-11-16", "2026-11-16", "2026-11-17"],
    ["LOT:L003@2026-11-19", "2026-11-18", "2026-11-20"],
  ]);
  assert.deepEqual(carried.renamed, [["LOT:L003@2026-11-18|FVAC", "LOT:L003@2026-11-19|FVAC"]]);

  // The new arrive date is the planned date: the card already sits there, so no move is needed.
  const landed = carryMovesToNewCards([move("L003", "2026-11-18", "2026-11-19")], [card("L003", "2026-11-18")],
    [fvac("L003", "2026-11-19")], sync);
  assert.deepEqual(landed.moves, []);

  // Ambiguous or out of scope: the move stays on its old key (an orphan, as before).
  const keys = (...args) => carryMovesToNewCards(...args).moves.map((item) => item.work_key);
  assert.deepEqual(keys([moved], [card("L003", "2026-11-18")], [fvac("L003", "2026-11-19")], new Set(["FADL"])),
    ["LOT:L003@2026-11-18"], "gate not being synced");
  assert.deepEqual(keys([moved], [card("L003", "2026-11-18")],
    [fvac("L003", "2026-11-19"), fvac("L003", "2026-11-21", { due_date: "2026-11-28" })], sync),
    ["LOT:L003@2026-11-18"], "the lot now has two arrival cards");
  assert.deepEqual(keys([moved], [card("L003", "2026-11-18"), card("L003", "2026-11-22")], [fvac("L003", "2026-11-19")], sync),
    ["LOT:L003@2026-11-18"], "the lot had two arrival cards");
  assert.deepEqual(keys([moved], [card("L003", "2026-11-18")], [fvac("L005", "2026-11-19")], sync),
    ["LOT:L003@2026-11-18"], "the lot left Summary Gate");

  // Need WIP: the key holds pri, which Summary Gate re-ranks; product, item and due date find the new card.
  const need = (pri, extra = {}) => work({ gate_name: "FVAC", lot_no: "NEED WIP", gate_state: "need_wip", pri, item: "N-1",
    po_no: "PO-1", arrive_by: "2026-11-17", ...extra });
  const oldKey = arrivalWorkKey(need(5));
  const needCard = { card_kind: "need", lot_no: "NEED WIP", gate_name: "FVAC", card_key: oldKey, prd_name: "PRD-A",
    item: "N-1", due_date: "2026-11-25" };
  const needMove = { work_key: oldKey, gate_name: "FVAC", lot_no: "NEED WIP", original_date: "2026-11-17", planned_date: "2026-11-20" };
  const needCarried = carryMovesToNewCards([needMove], [needCard], [need(7)], sync);
  assert.notEqual(arrivalWorkKey(need(7)), oldKey);
  assert.deepEqual(needCarried.moves.map((item) => [item.work_key, item.planned_date]), [[arrivalWorkKey(need(7)), "2026-11-20"]]);
  // Two Need WIP rows of the same product, item and due date: ambiguous, so the move is not carried.
  assert.deepEqual(keys([needMove], [needCard], [need(7), need(8, { po_no: "PO-2" })], sync), [oldKey]);

  const history = Object.assign(Object.create(null), { "LOT:L003@2026-11-18|FVAC": [{ kind: "date" }], other: [] });
  assert.deepEqual(Object.keys(renameMoveHistory(history, carried.renamed)).sort(), ["LOT:L003@2026-11-19|FVAC", "other"]);
  assert.equal(renameMoveHistory(history, []), history);
});

test("Update Lots keeps a planner's saved date when the lot's arrive date changes, on load and on save", async () => {
  const fvac = (lot, arriveBy) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: arriveBy, gate_state: "waiting",
    current_gate: "PRE_FFPC", lead_days: 1 });
  for (const [label, query, syncLots] of [
    ["selective", `syncLots=${encodeURIComponent(JSON.stringify({ FVAC: ["L003"] }))}`, ["L003"]],
    ["full", "sync=FVAC", undefined],
  ]) {
    let liveRows = [fvac("L001", "2026-11-16"), fvac("L003", "2026-11-18")];
    const pool = fakePool([
      [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
      [/planning_summary_gate/, () => liveRows],
    ]);
    await withApi(pool, async (api) => {
      const range = "startdate=2026-11-12&stopdate=2026-11-25";
      const l003 = (data) => data.cards.find((item) => item.lotNo === "L003");
      const first = (await (await api(`/load?${range}`)).json()).data;
      const r1 = await api("/save", { method: "POST", body: { note: "move L003", gates: [{ gate: "FVAC", baseRevision: 0, mode: "normal",
        boardCardOrder: [], moves: [{ workKey: l003(first).workKey, gate: "FVAC", plannedDate: "2026-11-20" }] }] } });
      assert.equal(r1.status, 200, label);

      liveRows = [fvac("L001", "2026-11-16"), fvac("L003", "2026-11-19")];
      const synced = (await (await api(`/load?${range}&${query}`)).json()).data;
      const card = l003(synced);
      assert.deepEqual([card.workKey, card.baseDate, card.plannedDate, card.moved, card.sourceChanged],
        ["LOT:L003@2026-11-19", "2026-11-19", "2026-11-20", true, true], label);
      assert.deepEqual(card.moveHistory.map((entry) => [entry.fromDate, entry.toDate]), [["2026-11-18", "2026-11-20"]], label);
      assert.deepEqual(synced.orphanMoves, [], label);

      // The client sends what it shows; the save keeps the date and records no new change for L003.
      const moves = synced.cards.filter((item) => item.plannedDate !== item.baseDate)
        .map((item) => ({ workKey: item.workKey, gate: item.gate, plannedDate: item.plannedDate }));
      const r2 = await api("/save", { method: "POST", body: { note: "update lots", gates: [{ gate: "FVAC", baseRevision: 1, mode: "sync",
        ...(syncLots ? { syncLots } : {}), boardCardOrder: [], moves }] } });
      assert.equal(r2.status, 200, label);
      assert.deepEqual(pool.planTables.cards.filter((item) => item.revisionNo === 2 && item.lot_no === "L003")
        .map((item) => [item.source_arrive_date, item.planned_date]), [["2026-11-19", "2026-11-20"]], label);
      assert.deepEqual(pool.planTables.changes.filter((item) => item.revisionNo === 2), [], label);
      const after = l003((await (await api(`/load?${range}`)).json()).data);
      assert.deepEqual([after.baseDate, after.plannedDate, after.sourceChanged], ["2026-11-19", "2026-11-20", false], label);
    });
  }
});

test("Refresh of a gate keeps a Need WIP card's saved date when Summary Gate re-ranks its pri", async () => {
  const need = (pri) => work({ gate_name: "FVAC", lot_no: "NEED WIP", gate_state: "need_wip", current_gate: "PRE_FFPC",
    pri, item: "N-1", po_no: "PO-1", arrive_by: "2026-11-17", lead_days: 1 });
  const lot = work({ gate_name: "FVAC", lot_no: "L001", arrive_by: "2026-11-16", gate_state: "waiting", current_gate: "PRE_FFPC", lead_days: 1 });
  let liveRows = [lot, need(5)];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, () => liveRows],
  ]);
  await withApi(pool, async (api) => {
    const range = "startdate=2026-11-12&stopdate=2026-11-25";
    const needCard = (data) => data.cards.find((item) => item.kind === "need");
    const first = (await (await api(`/load?${range}`)).json()).data;
    assert.equal((await api("/save", { method: "POST", body: { gates: [{ gate: "FVAC", baseRevision: 0, mode: "normal",
      boardCardOrder: [], moves: [{ workKey: needCard(first).workKey, gate: "FVAC", plannedDate: "2026-11-20" }] }] } })).status, 200);

    liveRows = [lot, need(7)];
    const synced = (await (await api(`/load?${range}&sync=FVAC`)).json()).data;
    assert.deepEqual([needCard(synced).plannedDate, needCard(synced).moved], ["2026-11-20", true]);
    const moves = synced.cards.filter((item) => item.plannedDate !== item.baseDate)
      .map((item) => ({ workKey: item.workKey, gate: item.gate, plannedDate: item.plannedDate }));
    assert.equal((await api("/save", { method: "POST", body: { gates: [{ gate: "FVAC", baseRevision: 1, mode: "sync",
      moves, boardCardOrder: [] }] } })).status, 200);
    assert.deepEqual(pool.planTables.cards.filter((item) => item.revisionNo === 2 && item.card_kind === "need")
      .map((item) => item.planned_date), ["2026-11-20"]);
  });
});

test("GET /load?compact=true omits duplicated card allocations, caches JSON strings, and logs rowCount", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FADL" })]],
    [/planning_summary_gate/, () => [work({ rem_proc_in_gate: 8 })]],
  ]);
  const records = [];
  await withApi(pool, async (api) => {
    const compactMiss = await api("/load?startdate=2026-11-14&stopdate=2026-11-16&compact=true");
    assert.equal(compactMiss.status, 200);
    assert.equal(compactMiss.headers.get("x-capacity-cache"), "MISS");
    const compactBody = await compactMiss.json();
    assert.equal(compactBody.data.cards.length, 1);
    assert.equal("allocations" in compactBody.data.cards[0], false);
    assert.equal("capacityByGroup" in compactBody.data, false, "compact mode omits duplicated capacityByGroup");
    assert.equal("requiredCapacityByGroup" in compactBody.data, false, "compact mode omits duplicated requiredCapacityByGroup");
    assert.equal(compactBody.data.arrivalRows.length, 1);

    const compactHit = await api("/load?startdate=2026-11-14&stopdate=2026-11-16&compact=true");
    assert.equal(compactHit.status, 200);
    assert.equal(compactHit.headers.get("x-capacity-cache"), "HIT");
    assert.deepEqual(await compactHit.json(), compactBody);

    const fullRes = await api("/load?startdate=2026-11-14&stopdate=2026-11-16");
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers.get("x-capacity-cache"), "MISS");
    const fullBody = await fullRes.json();
    assert.equal(fullBody.data.cards[0].allocations.length, 1);

    assert.equal(records.length, 3);
    assert.ok(records.every((record) => record.rowCount === 1 && record.responseBytes > 0));
  }, { logLoadPerformance: (record) => records.push(record) });
});

test("POST /load accepts large syncLots payloads in JSON body without hitting URL header limits", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FADL" })]],
    [/planning_summary_gate/, () => [work({ lot_no: "L001", rem_proc_in_gate: 8 })]],
  ]);
  const manyLots = Array.from({ length: 1200 }, (_, i) => `2611${String(i).padStart(5, "0")}`);
  await withApi(pool, async (api) => {
    const res = await api("/load", {
      method: "POST",
      body: {
        startdate: "2026-11-14",
        stopdate: "2026-11-16",
        refresh: true,
        compact: true,
        syncLots: { FADL: ["L001", ...manyLots] },
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "OK");
    assert.equal(body.data.cards.length, 1);
    assert.equal("allocations" in body.data.cards[0], false);
  });
});

test("POST /save in sync mode prunes shifted/passed boardCardOrder IDs while still rejecting forged IDs", async () => {
  const rowA = work({ lot_no: "L001", arrive_by: "2026-11-16" });
  const rowB = work({ lot_no: "L002", arrive_by: "2026-11-16" });
  let liveRows = [rowA, rowB];
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, () => liveRows],
  ]);
  await withApi(pool, async (api) => {
    // Save r1 with order [L002, L001]
    assert.equal(
      (await api("/save", {
        method: "POST",
        body: saveBody({
          boardCardOrder: [{ gate: "FADL", date: "2026-11-16", cardIds: [orderId(rowB), orderId(rowA)] }],
        }),
      })).status,
      200
    );

    // Summary Gate shifts L002 out of 2026-11-16 before the planner clicks Save on Update Lots (mode: sync)
    liveRows = [rowA, work({ lot_no: "L002", arrive_by: "2026-11-19" })];
    const synced = await api("/save", {
      method: "POST",
      body: {
        calculationMethod: PLAN_METHOD,
        note: "Update lots",
        gates: [{
          gate: "FADL",
          baseRevision: 1,
          mode: "sync",
          syncLots: ["L002"],
          moves: [],
          boardCardOrder: [{ gate: "FADL", date: "2026-11-16", cardIds: [orderId(rowB), orderId(rowA)] }],
        }],
      },
    });
    assert.equal(synced.status, 200);

    // Forged non-tuple ID in sync mode must still fail with 400
    const forged = await api("/save", {
      method: "POST",
      body: {
        calculationMethod: PLAN_METHOD,
        note: "Forged",
        gates: [{
          gate: "FADL",
          baseRevision: 2,
          mode: "sync",
          moves: [],
          boardCardOrder: [{ gate: "FADL", date: "2026-11-16", cardIds: ["forged-id"] }],
        }],
      },
    });
    assert.equal(forged.status, 400);
  });
});

test("GET /load serves pre-gzipped responses and uses stale-while-revalidate after TTL", async () => {
  let clock = 0;
  let liveRows = [work({ lot_no: "L001", is_hold: false })];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, () => liveRows],
  ]);
  await withApi(pool, async (api) => {
    const url = "/load?startdate=2026-11-12&stopdate=2026-11-20&compact=true";
    const first = await api(url);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-capacity-cache"), "MISS");
    assert.equal(first.headers.get("content-encoding"), "gzip");
    assert.equal((await first.json()).data.cards[0].isHold, false);

    // Past TTL (60s) but inside SWR window: returns stale immediately and refreshes in background.
    clock = 65000;
    liveRows = [work({ lot_no: "L001", is_hold: true })];
    const stale = await api(url);
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get("x-capacity-cache"), "STALE");
    assert.equal((await stale.json()).data.cards[0].isHold, false);

    // Wait briefly for async gzip background refresh to settle, then next call hits fresh data.
    await new Promise((r) => setTimeout(r, 30));
    const fresh = await api(url);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get("x-capacity-cache"), "HIT");
    assert.equal((await fresh.json()).data.cards[0].isHold, true);
  }, { cacheOptions: { now: () => clock, ttlMs: 60000, staleWhileRevalidateMs: 600000 } });
});

test("GET /load uses lightweight live status query when all leveled gates are saved, and full WORKS_SQL on sync", async () => {
  const allRows = LEVELING_GATES.map((g, i) => work({ gate_name: g, lot_no: `L${i + 1}`, gate_order: i + 1 }));
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, allRows],
  ]);
  for (const g of LEVELING_GATES) {
    await seedGate(pool, g, allRows);
  }
  await withApi(pool, async (api) => {
    const startIdx = pool.log.length;
    const normalRes = await api("/load?startdate=2026-11-12&stopdate=2026-11-20&compact=true");
    assert.equal(normalRes.status, 200);
    const normalSql = pool.log.slice(startIdx).find((e) => /planning_summary_gate/.test(e.sql) && !/gate_state = 'passed'/.test(e.sql));
    assert.ok(normalSql, "expected live status query");
    assert.doesNotMatch(normalSql.sql, /\bLAG\(/i, "lightweight status query must skip WINDOW LAG/LEAD");

    const syncIdx = pool.log.length;
    const syncRes = await api("/load?startdate=2026-11-12&stopdate=2026-11-20&compact=true&sync=FADL");
    assert.equal(syncRes.status, 200);
    const syncSql = pool.log.slice(syncIdx).find((e) => /planning_summary_gate/.test(e.sql) && !/gate_state = 'passed'/.test(e.sql));
    assert.ok(syncSql, "expected full works query on sync");
    assert.match(syncSql.sql, /\bLAG\(/i, "sync mode must run full WORKS_SQL");
  }, { cacheOptions: { ttlMs: 0 } });
});

test("readBoardState batches multiple missing gate revisions into 3 batch queries and populates pieceCache", async () => {
  const calls = [];
  const revisions = [
    { gate_name: "FVAC", revision_no: 2, baseline_revision_no: 1 },
    { gate_name: "FADL", revision_no: 3, baseline_revision_no: 2 },
  ];
  const store = createPlanStore({
    fetchCards: async () => { calls.push("fetchCards"); return []; },
    fetchBaselineRows: async () => { calls.push("fetchBaselineRows"); return []; },
    fetchChanges: async () => { calls.push("fetchChanges"); return []; },
    fetchCardsBatch: async (_db, gates, revNos) => {
      calls.push(["fetchCardsBatch", gates, revNos]);
      return [
        { gate_name: "FVAC", card_key: "LOT:L1@2026-11-16", card_kind: "lot", lot_no: "L1", prd_name: "P1", item: "1", due_date: "2026-11-25", source_arrive_date: "2026-11-16", planned_date: "2026-11-16", manual_position: null, process_group: "EFPC_GEN", next_gate: "FADL", qty_pcs: 100, qty_sheets: 10, pcs_per_sheet: 10, gate_state_at_save: "in_gate", current_gate_at_save: "FVAC", proc_disp_at_save: "A", rem_proc_in_gate_at_save: 1, pri_at_save: 1 },
        { gate_name: "FADL", card_key: "LOT:L2@2026-11-16", card_kind: "lot", lot_no: "L2", prd_name: "P2", item: "1", due_date: "2026-11-25", source_arrive_date: "2026-11-16", planned_date: "2026-11-18", manual_position: null, process_group: "EFPC_GEN", next_gate: "FIN", qty_pcs: 100, qty_sheets: 10, pcs_per_sheet: 10, gate_state_at_save: "in_gate", current_gate_at_save: "FADL", proc_disp_at_save: "B", rem_proc_in_gate_at_save: 1, pri_at_save: 2 },
      ];
    },
    fetchBaselineRowsBatch: async (_db, gates, baseRevNos) => {
      calls.push(["fetchBaselineRowsBatch", gates, baseRevNos]);
      return [
        { ...work({ gate_name: "FVAC", lot_no: "L1" }), card_key: "LOT:L1@2026-11-16", row_no: 1 },
        { ...work({ gate_name: "FADL", lot_no: "L2" }), card_key: "LOT:L2@2026-11-16", row_no: 1 },
      ];
    },
    fetchChangesBatch: async (_db, gates, revNos) => {
      calls.push(["fetchChangesBatch", gates, revNos]);
      return [];
    },
  });
  const state1 = await store.readBoardState({}, revisions);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c[0]), ["fetchCardsBatch", "fetchBaselineRowsBatch", "fetchChangesBatch"]);
  assert.equal(state1.lockedRows.length, 2);
  assert.equal(state1.moves.length, 1);
  assert.equal(state1.moves[0].gate_name, "FADL");

  // Second read hits pieceCache with 0 queries.
  const state2 = await store.readBoardState({}, revisions);
  assert.equal(calls.length, 3);
  assert.equal(state2.lockedRows.length, 2);
});

test("a physical lot split across multiple SO arrival dates consolidates into one card at MIN(arrive_by) while preserving all dues", async () => {
  const due1 = work({
    gate_name: "FIN", lot_no: "L_SPLIT", due_date: "2026-12-18",
    arrive_by: "2026-12-15", must_out: "2026-12-16", pri: 10,
  });
  const due2 = work({
    gate_name: "FIN", lot_no: "L_SPLIT", due_date: "2027-01-08",
    arrive_by: "2027-01-05", must_out: "2027-01-06", pri: 20,
  });
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-10" }]],
    [/planning_summary_gate/, [due1, due2]],
  ]);
  await withApi(pool, async (api) => {
    const load1 = await (await api("/load?startdate=2026-12-10&stopdate=2027-01-06")).json();
    assert.equal(load1.data.cards.length, 1, "split lot must collapse into one card per gate");
    const card = load1.data.cards[0];
    assert.equal(card.baseDate, "2026-12-15");
    assert.equal(card.plannedDate, "2026-12-15");
    assert.equal(card.dueDate, "2026-12-18");
    assert.equal(card.mustOut, "2026-12-16");
    assert.equal(card.allocations.length, 2, "both SO allocations must stay attached for Lot Detail");
    assert.deepEqual(
      card.allocations.map((a) => [a.due_date, a.original_arrive_by, a.arrive_by]),
      [
        ["2026-12-18", "2026-12-15", "2026-12-15"],
        ["2027-01-08", "2027-01-05", "2026-12-15"],
      ]
    );

    // Move the consolidated card earlier, save, and verify reload + /current preserve both dues and the move.
    const saveRes = await api("/save", {
      method: "POST",
      body: saveBody({
        moves: [{ workKey: card.workKey, gate: "FIN", plannedDate: "2026-12-14" }],
      }),
    });
    assert.equal(saveRes.status, 200);

    const load2 = await (await api("/load?startdate=2026-12-10&stopdate=2027-01-06")).json();
    assert.equal(load2.data.cards.length, 1);
    assert.equal(load2.data.cards[0].plannedDate, "2026-12-14");
    assert.equal(load2.data.cards[0].moved, true);
    assert.deepEqual(
      load2.data.cards[0].allocations.map((a) => [a.due_date, a.original_arrive_by]),
      [["2026-12-18", "2026-12-15"], ["2027-01-08", "2027-01-05"]]
    );

    const cur = await (await api("/current")).json();
    assert.equal(cur.data.snapshot.cards.length, 1);
    assert.equal(cur.data.snapshot.cards[0].plannedDate, "2026-12-14");
    assert.equal(cur.data.snapshot.cards[0].allocations.length, 2);
  }, { cacheOptions: { ttlMs: 0 }, inGateCacheOptions: { ttlMs: 0 } });
});

test("live qty/sheets auto-sync on saved cards and selective syncLots handles ghost removal + NEED:<prd> replacement", async () => {
  let liveWorks = [
    work({
      gate_name: "FVAC", lot_no: "L_LIVE", prd_name: "P1", due_date: "2026-12-20",
      arrive_by: "2026-12-14", must_out: "2026-12-16", qty: 1000, sheets: 10, pri: 1,
    }),
    work({
      gate_name: "FVAC", lot_no: "L_GHOST", prd_name: "P2", due_date: "2026-12-20",
      arrive_by: "2026-12-14", must_out: "2026-12-16", qty: 500, sheets: 5, pri: 2,
    }),
    work({
      gate_name: "FVAC", lot_no: "NEED WIP", gate_state: "need_wip", prd_name: "P_NEED",
      due_date: "2026-12-22", arrive_by: "2026-12-15", must_out: "2026-12-18", qty: 3000, sheets: 30, pri: 3,
    }),
  ];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-10" }]],
    [/planning_summary_gate/, () => liveWorks],
  ]);
  await withApi(pool, async (api) => {
    // Save initial plan containing L_LIVE, L_GHOST, and Need WIP for P_NEED.
    const save1 = await api("/save", {
      method: "POST",
      body: saveBody({ gates: ["FVAC"] }),
    });
    assert.equal(save1.status, 200);

    // Live data changes:
    // 1. L_LIVE qty drops 1000 -> 800 (sheets 10 -> 8) -> must auto-sync on plain /load!
    // 2. L_GHOST disappears from Summary Gate -> remains locked until selected for removal.
    // 3. P_NEED Need WIP is replaced by real lot L_FROM_NEED -> replaced via ["NEED:P_NEED", "L_FROM_NEED"].
    liveWorks = [
      work({
        gate_name: "FVAC", lot_no: "L_LIVE", prd_name: "P1", due_date: "2026-12-20",
        arrive_by: "2026-12-14", must_out: "2026-12-16", qty: 800, sheets: 8, pri: 1,
      }),
      work({
        gate_name: "FVAC", lot_no: "L_FROM_NEED", prd_name: "P_NEED", due_date: "2026-12-22",
        arrive_by: "2026-12-15", must_out: "2026-12-18", qty: 3000, sheets: 30, pri: 4,
      }),
    ];

    const plainLoad = await (await api("/load?startdate=2026-12-10&stopdate=2027-01-06")).json();
    const liveCard = plainLoad.data.cards.find((c) => c.lotNo === "L_LIVE");
    assert.equal(liveCard.qty, 800, "live qty must auto-sync into saved card");
    assert.equal(liveCard.sheets, 8, "live sheets must auto-sync into saved card");
    assert.ok(plainLoad.data.cards.some((c) => c.lotNo === "L_GHOST"), "ghost stays until explicitly synced");
    assert.ok(plainLoad.data.cards.some((c) => c.kind === "need" && c.prdName === "P_NEED"), "Need WIP stays until synced");

    // Apply selective sync: remove L_GHOST + replace NEED:P_NEED with L_FROM_NEED in one call.
    const syncLoad = await (await api("/load", {
      method: "POST",
      body: {
        startdate: "2026-12-10",
        stopdate: "2027-01-06",
        syncLots: { FVAC: ["L_GHOST", "NEED:P_NEED", "L_FROM_NEED"] },
      },
    })).json();
    assert.deepEqual(
      syncLoad.data.cards.map((c) => c.lotNo).sort(),
      ["L_FROM_NEED", "L_LIVE"],
      "ghost lot and old Need WIP are removed while replacing real lot is pulled in"
    );
  }, { cacheOptions: { ttlMs: 0 }, inGateCacheOptions: { ttlMs: 0 } });
});

test("firstDayOfPreviousMonth crosses years and month lengths", () => {
  assert.equal(firstDayOfPreviousMonth("2026-12-14"), "2026-11-01");
  assert.equal(firstDayOfPreviousMonth("2026-01-05"), "2025-12-01");
  assert.equal(firstDayOfPreviousMonth("2026-03-31"), "2026-02-01");
});

test("keepPassedLockedRows keeps every allocation of a passed lot planned on or after the window start", () => {
  const at = (lot, extra = {}) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: "2026-12-15",
    card_key: `LOT:${lot}@${extra.arrive_by ?? "2026-12-15"}`, ...extra });
  const dropped = [
    at("L-DONE"), at("L-DONE", { due_date: "2026-12-30" }), // two SO allocations of one lot
    at("L-BACK"),                                            // back at FVAC for rework
    at("L-GONE"),                                            // left without evidence
    at("L-EDGE", { arrive_by: "2026-10-31" }),               // its card is planned on the window start
    at("L-OLD", { arrive_by: "2026-10-30" }),                // no card date: arrive_by is before the window
    work({ gate_name: "FVAC", lot_no: null, gate_state: "need_wip", status: "need wip", arrive_by: "2026-12-15" }),
  ];
  const passedRow = (lot) => ({ gate_name: "FVAC", lot_no: lot, prd_name: "PRD-A", gate_state: "passed",
    current_gate: "FADL", proc_disp: "X", is_hold: false });
  const evidence = [passedRow("L-DONE"), passedRow("L-EDGE"), passedRow("L-OLD"), passedRow("L-BACK"),
    work({ gate_name: "FVAC", lot_no: "L-BACK", gate_state: "in_gate" })];
  const planned = new Map([["LOT:L-DONE@2026-12-15|FVAC", "2026-12-16"], ["LOT:L-EDGE@2026-10-31|FVAC", "2026-11-01"]]);
  const kept = keepPassedLockedRows(dropped, evidence, planned, "2026-11-01");
  assert.deepEqual(kept.map((row) => [row.lot_no, row.due_date, row.passed_gate, row.card_key]), [
    ["L-DONE", "2026-11-25", true, "LOT:L-DONE@2026-12-15"],
    ["L-DONE", "2026-12-30", true, "LOT:L-DONE@2026-12-15"],
    ["L-EDGE", "2026-11-25", true, "LOT:L-EDGE@2026-10-31"],
  ]);
  assert.deepEqual(keepPassedLockedRows(dropped, evidence, planned, "2026-11-02").map((row) => row.lot_no), ["L-DONE", "L-DONE"]);
});

test("a passed card keeps its saved planned date on every save; a client move for it is ignored, even onto a closed day", async () => {
  const rowBase = { gate_name: "FVAC", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const done = work({ ...rowBase, lot_no: "L-DONE", arrive_by: "2026-11-16", pri: 1 });
  const wait = work({ ...rowBase, lot_no: "L-WAIT", arrive_by: "2026-11-16", pri: 2 });
  let live = [done, wait];
  let passed = [];
  let specials = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_special_day/, () => specials],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  const plannedOf = (revisionNo, lot) => pool.planTables.cards
    .find((card) => card.gate_name === "FVAC" && card.revisionNo === revisionNo && card.lot_no === lot)?.planned_date;
  await withApi(pool, async (api) => {
    const moveDone = { workKey: arrivalWorkKey(done), gate: "FVAC", plannedDate: "2026-11-18" };
    const moveWait = { workKey: arrivalWorkKey(wait), gate: "FVAC", plannedDate: "2026-11-17" };
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [moveDone] }) })).status, 200);
    live = [wait];
    passed = [{ gate_name: "FVAC", lot_no: "L-DONE", prd_name: "PRD-A", item: "94-1", po_no: null, due_date: "2026-11-25",
      gate_state: "passed", current_gate: "FADL", proc_disp: "A", is_hold: false }];
    // The client no longer sends the passed card's move: its date stays.
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, moves: [moveWait] }) })).status, 200);
    assert.equal(plannedOf(2, "L-DONE"), "2026-11-18");
    // A stale client still sending the passed card's move, whose day is now closed, is ignored, not refused.
    specials = ["day", "night"].map((shift_code) => ({ gate_name: "FVAC", shift_code, special_date: "2026-11-18", day_type: "off", mc: null }));
    const stale = await api("/save", { method: "POST",
      body: saveBody({ base: { FVAC: 2 }, moves: [moveWait, moveDone] }) });
    assert.equal(stale.status, 200);
    assert.deepEqual((await stale.json()).data.unchanged, ["FVAC"]);
    assert.deepEqual(revisionsOf(pool, "FVAC"), [1, 2]);
  });
});

test("full sync, reset and selective sync keep the gate's passed lots planned since the 1st of last month on their saved date", async () => {
  const at = (lot, extra = {}) => work({ gate_name: "FVAC", lot_no: lot, arrive_by: "2026-12-15", prev_gate: null,
    prev_must_out: null, next_gate: null, next_must_out: null, ...extra });
  const first = [at("L-DONE"), at("L-WAIT"), at("L-BACK"), at("L-GONE"), at("L-OLD", { arrive_by: "2026-10-30" })];
  const passedRow = (lot) => ({ gate_name: "FVAC", lot_no: lot, prd_name: "PRD-A", item: "94-1", po_no: null,
    due_date: "2026-11-25", gate_state: "passed", current_gate: "FADL", proc_disp: "A", is_hold: false });
  let live = first;
  let passed = [];
  let outputLog = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-14" }]],
    [/FROM planning\.gate_output_log/, () => outputLog],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  const lotsOf = (cards) => cards.map((card) => card.lotNo ?? card.lot_no).sort();
  const revisionCards = (revisionNo) => pool.planTables.cards.filter((card) => card.gate_name === "FVAC" && card.revisionNo === revisionNo);
  const url = "/load?startdate=2026-12-14&stopdate=2026-12-27&refresh=true";
  await withApi(pool, async (api) => {
    const moveDone = { workKey: arrivalWorkKey(first[0]), gate: "FVAC", plannedDate: "2026-12-16" };
    assert.equal((await api("/save", { method: "POST", body: saveBody({ moves: [moveDone] }) })).status, 200);
    // L-DONE and L-OLD passed FVAC; L-BACK is back for rework; L-GONE left without passing; L-NEW is new.
    live = [at("L-WAIT"), at("L-BACK"), at("L-NEW", { arrive_by: "2026-12-17" })];
    passed = [passedRow("L-DONE"), passedRow("L-OLD")];
    outputLog = [{ gate_name: "FVAC", lot_no: "L-BACK", prd_name: "PRD-A", next_gate: "FADL" }];

    const preview = (await (await api(`${url}&sync=FVAC`)).json()).data;
    assert.deepEqual(lotsOf(preview.cards), ["L-BACK", "L-DONE", "L-NEW", "L-WAIT"]);
    const doneCard = preview.cards.find((card) => card.lotNo === "L-DONE");
    assert.deepEqual([doneCard.passedGate, doneCard.plannedDate], [true, "2026-12-16"]);
    assert.equal(preview.cards.find((card) => card.lotNo === "L-BACK").passedGate, false);

    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, mode: "sync", gates: ["FVAC"] }) })).status, 200);
    assert.deepEqual(lotsOf(revisionCards(2)), lotsOf(preview.cards));
    assert.equal(revisionCards(2).find((card) => card.lot_no === "L-DONE").planned_date, "2026-12-16");
    const current = (await (await api("/current")).json()).data;
    assert.equal(current.snapshot.cards.find((card) => card.lotNo === "L-DONE").passedGate, true);

    // Reset: the passed lot keeps its date.
    const reset = (await (await api(`${url}&reset=FVAC`)).json()).data;
    assert.equal(reset.cards.find((card) => card.lotNo === "L-DONE").plannedDate, "2026-12-16");
    assert.equal((await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 2 }, mode: "reset", gates: ["FVAC"] }) })).status, 200);
    assert.equal(revisionCards(3).find((card) => card.lot_no === "L-DONE").planned_date, "2026-12-16");

    // Selective Update Lots naming a lot that just passed keeps it; one with no evidence still goes.
    live = [at("L-BACK")];
    passed = [passedRow("L-DONE"), passedRow("L-WAIT")];
    const selective = (await (await api("/load", { method: "POST", body: { startdate: "2026-12-14", stopdate: "2026-12-27",
      refresh: true, syncLots: { FVAC: ["L-WAIT", "L-NEW"] } } })).json()).data;
    assert.deepEqual(lotsOf(selective.cards), ["L-BACK", "L-DONE", "L-WAIT"]);
    assert.equal(selective.cards.find((card) => card.lotNo === "L-WAIT").passedGate, true);
  }, { cacheOptions: { ttlMs: 0 }, inGateCacheOptions: { ttlMs: 0 } });
});

test("/current (Planning In Gate) leaves out Need WIP the planner excluded, even on a saved gate and without a cache refresh", async () => {
  const rows = [
    work({ gate_name: "FVAC", lot_no: "L_LIVE", prd_name: "P1", due_date: "2026-12-20", arrive_by: "2026-12-14", pri: 1 }),
    work({ gate_name: "FVAC", lot_no: "NEED WIP", gate_state: "need_wip", prd_name: "P_NEED", due_date: "2026-12-22",
      arrive_by: "2026-12-15", qty: 3000, sheets: 30, pri: 2 }),
  ];
  let excluded = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-10" }]],
    [/FROM planning\.capacity_leveling_excluded_need_wip/, () => excluded],
    [/planning_summary_gate/, () => rows],
  ]);
  await withApi(pool, async (api) => {
    assert.equal((await api("/save", { method: "POST", body: saveBody({ gates: ["FVAC"] }) })).status, 200);
    const needCards = async () => (await (await api("/current")).json()).data.snapshot.cards
      .filter((card) => card.kind === "need").map((card) => card.prdName);
    assert.deepEqual(await needCards(), ["P_NEED"]);
    // Excluded by another backend process: this process's cache was not invalidated.
    excluded = [{ gate_name: "FVAC", prd_name: "P_NEED", due_date: "2026-12-22", arrive_by: "2026-12-15", qty: 3000,
      excluded_by: "planner", excluded_by_name: "Planner", excluded_at: "2026-12-10 08:00" }];
    assert.deepEqual(await needCards(), []);
    assert.deepEqual((await (await api("/current")).json()).data.snapshot.cards.map((card) => card.lotNo).filter(Boolean), ["L_LIVE"]);
  });
});

test("excluding or restoring Input WIP tells every open board through the presence stream", { timeout: 5000 }, async () => {
  const pool = fakePool([
    [/INSERT INTO planning\.capacity_leveling_excluded_need_wip/, [{ gate_name: "FVAC", prd_name: "P_NEED", due_date: "2026-12-22",
      arrive_by: null, qty: null, excluded_by: "planner", excluded_by_name: "planner", excluded_at: "2026-12-14 08:00" }]],
  ]);
  await withApi(pool, async (api) => {
    const reader = (await api("/presence/events")).body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const nextEvent = async () => {
      while (!buffer.includes("\n\n")) buffer += (await reader.read()).value;
      const end = buffer.indexOf("\n\n");
      const [eventLine, dataLine] = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      return { event: eventLine.slice("event: ".length), data: JSON.parse(dataLine.slice("data: ".length)) };
    };
    const nextOf = async (name) => { for (;;) { const item = await nextEvent(); if (item.event === name) return item.data; } };
    assert.equal((await nextEvent()).event, "presence");

    assert.equal((await api("/excluded-need-wip", { method: "POST",
      body: { gate: "FVAC", prdName: "P_NEED", dueDate: "2026-12-22" } })).status, 200);
    assert.deepEqual(await nextOf("need_wip"), { action: "exclude", gate: "FVAC", prdName: "P_NEED", dueDate: "2026-12-22",
      by: "planner", byName: "planner" });

    assert.equal((await api("/excluded-need-wip", { method: "DELETE", body: { gate: "FVAC", restoreAll: true } })).status, 200);
    assert.deepEqual(await nextOf("need_wip"), { action: "restore", gate: "FVAC", restoreAll: true, by: "planner", byName: "planner" });

    assert.equal((await api("/excluded-need-wip", { method: "DELETE",
      body: { gate: "FVAC", prdName: "P_NEED", dueDate: "2026-12-22" } })).status, 200);
    assert.deepEqual(await nextOf("need_wip"), { action: "restore", gate: "FVAC", prdName: "P_NEED", dueDate: "2026-12-22",
      by: "planner", byName: "planner" });
    await reader.cancel();
  });
});

test("/save reports a move it ignored because the lot passed the gate meanwhile, with the date it kept", async () => {
  const rowBase = { gate_name: "FVAC", prev_gate: null, prev_must_out: null, next_gate: null, next_must_out: null };
  const done = work({ ...rowBase, lot_no: "L-DONE", arrive_by: "2026-11-16", pri: 1 });
  const wait = work({ ...rowBase, lot_no: "L-WAIT", arrive_by: "2026-11-16", pri: 2 });
  let live = [done, wait];
  let passed = [];
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/gate_state = 'passed'/, () => passed],
    [/planning_summary_gate/, () => live],
  ]);
  await withApi(pool, async (api) => {
    const moveDone = { workKey: arrivalWorkKey(done), gate: "FVAC", plannedDate: "2026-11-18" };
    assert.deepEqual((await (await api("/save", { method: "POST", body: saveBody({ moves: [moveDone] }) })).json()).data.passedKept, []);
    live = [wait];
    passed = [{ gate_name: "FVAC", lot_no: "L-DONE", prd_name: "PRD-A", item: "94-1", po_no: null, due_date: "2026-11-25",
      gate_state: "passed", current_gate: "FADL", proc_disp: "A", is_hold: false }];
    // The board still showed L-DONE as waiting: the planner moved it to the 19th.
    const moved = await (await api("/save", { method: "POST",
      body: saveBody({ base: { FVAC: 1 }, moves: [{ ...moveDone, plannedDate: "2026-11-19" }] }) })).json();
    assert.deepEqual(moved.data.passedKept, [{ gate: "FVAC", lotNo: "L-DONE", plannedDate: "2026-11-18" }]);
    assert.deepEqual(moved.data.unchanged, ["FVAC"]);
    // Resending the date it already has is not reported.
    const same = await (await api("/save", { method: "POST", body: saveBody({ base: { FVAC: 1 }, moves: [moveDone] }) })).json();
    assert.deepEqual(same.data.passedKept, []);
  });
});

test("the excluded Input WIP table comes from smartfactory: Node never creates it and a missing table is SCHEMA_NOT_READY", async () => {
  const missing = Object.assign(new Error("relation does not exist"), { code: "42P01" });
  const pool = fakePool([[/planning\.capacity_leveling_excluded_need_wip/, missing]]);
  await withApi(pool, async (api) => {
    const res = await api("/excluded-need-wip", { method: "POST", body: { gate: "FVAC", prdName: "P_NEED", dueDate: "2026-12-22" } });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "SCHEMA_NOT_READY");
  });
  assert.equal(pool.log.some((entry) => /CREATE TABLE/i.test(entry.sql)), false);
});

test("/source-check reads every source in one read-only snapshot", async () => {
  const pool = fakePool([]);
  await withApi(pool, async api => {
    assert.equal((await api("/source-check")).status, 200);
  });
  const sqls = pool.log.map((entry) => entry.sql);
  const begin = sqls.indexOf("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const commit = sqls.lastIndexOf("COMMIT");
  assert.ok(begin >= 0 && commit > begin, "the reads are wrapped in one snapshot");
  for (const pattern of [/wip_in_process/, /prd_routing_master r/, /gate_state = .passed./, /capacity_leveling_excluded_need_wip/]) {
    const index = sqls.findIndex((sql) => pattern.test(sql));
    assert.ok(index > begin && index < commit, `${pattern} runs inside the snapshot`);
  }
});

test("/source-check fails instead of reporting empty sources when one read fails", async () => {
  for (const pattern of [/wip_in_process/, /gate_state = .passed./, /capacity_leveling_excluded_need_wip/]) {
    const pool = fakePool([[pattern, new Error("statement timeout")]]);
    await withApi(pool, async api => {
      const res = await api("/source-check");
      assert.ok(res.status >= 500, `${pattern} failing fails the check (got ${res.status})`);
      assert.equal((await res.json()).status, "ERROR");
    });
    assert.ok(pool.log.some((entry) => entry.sql === "ROLLBACK"), "the snapshot is rolled back");
  }
});

test("resolveBoardCardOrder keeps past/running-night-shift order when includePast is true, while default still drops date < today", () => {
  const cards = [
    { gate: "FVAC", plannedDate: "2026-12-16", kind: "lot", lotNo: "L-A", workKey: "k1" },
    { gate: "FVAC", plannedDate: "2026-12-16", kind: "lot", lotNo: "L-B", workKey: "k2" },
    { gate: "FVAC", plannedDate: "2026-12-17", kind: "lot", lotNo: "L-C", workKey: "k3" },
  ];
  const groups = [
    {
      gate: "FVAC",
      date: "2026-12-16",
      cardIds: [
        JSON.stringify(["FVAC", "2026-12-16", "lot", "L-B"]),
        JSON.stringify(["FVAC", "2026-12-16", "lot", "L-A"]),
      ],
    },
    {
      gate: "FVAC",
      date: "2026-12-17",
      cardIds: [JSON.stringify(["FVAC", "2026-12-17", "lot", "L-C"])],
    },
  ];
  // Default (used by /load and /save): strips 2026-12-16 once DB today flips to 2026-12-17
  assert.deepEqual(
    resolveBoardCardOrder(groups, cards, "2026-12-17").map((g) => g.date),
    ["2026-12-17"]
  );
  // includePast: true (used by /current for Planning In Gate): preserves 2026-12-16 order for Night Shift & Monthly
  assert.deepEqual(
    resolveBoardCardOrder(groups, cards, "2026-12-17", false, { includePast: true }),
    groups
  );
});

test("GET /load?days=28 starts on DB CURRENT_DATE and returns 28 days without needing browser startdate", async () => {
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-12-16" }]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/load?days=28");
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.today, "2026-12-16");
    assert.equal(data.days.length, 28);
    assert.equal(data.days[0].date, "2026-12-16");
    assert.equal(data.days[27].date, "2027-01-12");
    const bad = await api("/load?days=999");
    assert.equal(bad.status, 400);
  });
});

test("AT-FVAC dayCapacity includes per-type Q/P capacity and shift mcNos, omitting them on a Daily MC saved without types", () => {
  const atFvac = {
    gate: "AT-FVAC",
    group: "FPC",
    shifts: {
      day: shift({ mcLines: 9, mcTypes: { Q: 4, P: 5 }, mcNos: ["D-13-64", "F-49-35"], specialMc: { "2026-12-18": 6 } }),
      night: shift({ mcLines: 13, mcTypes: { Q: 4, P: 9 }, mcNos: null }),
    },
  };
  const normal = dayCapacity(atFvac, "2026-12-17", true);
  assert.deepEqual(normal.mcTypeCapacityMin, { Q: 8 * 465, P: 14 * 465 });
  assert.deepEqual(normal.shifts.day.mcTypeCapacityMin, { Q: 4 * 465, P: 5 * 465 });
  assert.deepEqual(normal.shifts.day.mcNos, ["D-13-64", "F-49-35"]);
  assert.equal(normal.shifts.night.mcNos, undefined);

  const overrideDay = dayCapacity(atFvac, "2026-12-18", true);
  assert.equal(overrideDay.mcTypeCapacityMin, undefined);
  assert.equal(overrideDay.shifts.day.mcNos, undefined);
});

test("attachProductMachineMeta normalizes Q-CURE/P-TYPE and attaches fixed machines on /load", async () => {
  assert.equal(normalizeMcTypeKey("AT-FVAC", "Q-CURE"), "Q");
  assert.equal(normalizeMcTypeKey("AT-FVAC", "p-type"), "P");
  assert.equal(normalizeMcTypeKey("AT-FVAC", "Hot roller"), null);
  assert.equal(normalizeMcTypeKey("FADL", "Q-CURE"), null);

  const enriched = attachProductMachineMeta(
    [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC" }, { prd_name: "OTHER", gate_name: "AT-FVAC" }],
    [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC", mc_type: "Q-CURE" }],
    [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC", mc_nos: ["D-13-65", "D-13-64"] }]
  );
  assert.equal(enriched[0].route_mc_type, "Q");
  assert.deepEqual(enriched[0].fixed_mc_nos, ["D-13-64", "D-13-65"]);
  assert.equal(enriched[1].route_mc_type, undefined);

  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-16" }]],
    [/planning_summary_gate/, [work({ gate_name: "AT-FVAC", prd_name: "OPR-046W-0B", lot_no: "L-1" })]],
    [/prd_routing_master/, [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC", runtime_per_hr: 5 }]],
    [/prd_process_resource/, [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC", mc_type: "Q-CURE" }]],
    [/prd_process_machine/, [{ prd_name: "OPR-046W-0B", gate_name: "AT-FVAC", mc_nos: ["D-13-64", "D-13-65"] }]],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/load?startdate=2026-11-16&stopdate=2026-11-18");
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.cards[0].mcType, "Q");
    assert.deepEqual(data.cards[0].fixedMcNos, ["D-13-64", "D-13-65"]);
  });
});

test("boardCardOrder nightCardIds persist across /save, /load, /current, shift-only saves, and /restore", async () => {
  const rowA = work({ lot_no: "L-A", pri: 1, gate_name: "FVAC", arrive_by: "2026-11-16" });
  const rowB = work({ lot_no: "L-B", pri: 2, gate_name: "FVAC", arrive_by: "2026-11-16" });
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, [rowA, rowB]],
  ]);
  const idA = JSON.stringify(["FVAC", "2026-11-16", "lot", "L-A"]);
  const idB = JSON.stringify(["FVAC", "2026-11-16", "lot", "L-B"]);

  await withApi(pool, async (api) => {
    // Reject nightCardIds not in cardIds
    const bad = await api("/save", {
      method: "POST",
      body: saveBody({
        boardCardOrder: [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [JSON.stringify(["FVAC", "2026-11-16", "lot", "GHOST"])] }],
      }),
    });
    assert.equal(bad.status, 400);

    // Save r1: L-B explicitly placed in Night Shift (order stays [L-A, L-B])
    const s1 = await (await api("/save", {
      method: "POST",
      body: saveBody({
        boardCardOrder: [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [idB] }],
      }),
    })).json();
    assert.deepEqual(s1.data.saved, [{ gate: "FVAC", revision: 1 }]);

    // Reload from /load and /current -> nightCardIds preserved
    const loaded = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20&refresh=true")).json()).data;
    assert.deepEqual(loaded.boardCardOrder, [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [idB] }]);
    const current = (await (await api("/current?refresh=true")).json()).data;
    assert.deepEqual(current.boardCardOrder, [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [idB] }]);
    assert.deepEqual(current.snapshot.boardCardOrder, [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [idB] }]);

    // Save r2: move L-B back to Day Shift with the SAME cardIds order -> MUST save (not unchanged!)
    const s2 = await (await api("/save", {
      method: "POST",
      body: saveBody({
        base: { FVAC: 1 },
        boardCardOrder: [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB] }],
      }),
    })).json();
    assert.deepEqual(s2.data.saved, [{ gate: "FVAC", revision: 2 }]);
    const loaded2 = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20&refresh=true")).json()).data;
    assert.deepEqual(loaded2.boardCardOrder, [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB] }]);
    const cardB = loaded2.cards.find((c) => c.lotNo === "L-B");
    assert.equal(cardB.moveHistory[0].kind, "reorder");
    assert.equal(cardB.moveHistory[0].revision, 2);

    // Restore r1 -> nightCardIds [idB] comes back
    const restored = await (await api("/gates/FVAC/revisions/1/restore", {
      method: "POST",
      body: { baseRevision: 2, note: "bring back night shift" },
    })).json();
    assert.equal(restored.data.revision, 3);
    const loaded3 = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20&refresh=true")).json()).data;
    assert.deepEqual(loaded3.boardCardOrder, [{ gate: "FVAC", date: "2026-11-16", cardIds: [idA, idB], nightCardIds: [idB] }]);
  });
});

test("TF-2 and AT-TF-2 routing flags propagate independently through route runtimes, snapshots and /load", async () => {
  const routeRows = [
    { prd_name: "GEN-PRD", gate_name: "FVAC", runtime_per_hr: 2, has_tf2: true, has_at_tf2: false },
    { prd_name: "GEN-PRD", gate_name: "FADL", runtime_per_hr: 3, has_tf2: false, has_at_tf2: false },
    { prd_name: "AUTO-PRD", gate_name: "AT-FVAC", runtime_per_hr: 4, has_tf2: false, has_at_tf2: false },
    { prd_name: "AUTO-PRD", gate_name: "AT-FADL", runtime_per_hr: 5, has_tf2: false, has_at_tf2: true },
    { prd_name: "PLAIN-PRD", gate_name: "AT-FVAC", runtime_per_hr: 2, has_tf2: false, has_at_tf2: false },
  ];
  const rawRows = [
    work({ lot_no: "L-GEN", prd_name: "GEN-PRD", gate_name: "FADL", process_group: "EFPC_GEN" }),
    work({ lot_no: "L-AUTO", prd_name: "AUTO-PRD", gate_name: "AT-FVAC", process_group: "EFPC_AUTO" }),
    work({ lot_no: "L-PLAIN", prd_name: "PLAIN-PRD", gate_name: "AT-FVAC", process_group: "EFPC_AUTO" }),
  ];

  // Product-level flags propagate across all routed gates of that product.
  const attached = attachRouteRuntimes(rawRows, routeRows);
  assert.deepEqual(
    attached.map((row) => [row.prd_name, row.route_has_tf2, row.route_has_at_tf2]),
    [
      ["GEN-PRD", true, false],
      ["AUTO-PRD", false, true],
      ["PLAIN-PRD", false, false],
    ]
  );

  const { cards } = buildArrivalCards(attached, [], "2026-11-12");
  assert.deepEqual(
    cards.map((card) => [card.prdName, card.hasTf2, card.hasAtTf2]),
    [
      ["GEN-PRD", true, false],
      ["AUTO-PRD", false, true],
      ["PLAIN-PRD", false, false],
    ]
  );

  const snapshot = dropUnroutedFromSnapshot({
    arrivalRows: rawRows,
    cards: cards.map((card) => ({ ...card, hasTf2: false, hasAtTf2: false })),
  }, routeRows);
  assert.deepEqual(
    snapshot.arrivalRows.map((row) => [row.prd_name, row.route_has_tf2, row.route_has_at_tf2]),
    [
      ["GEN-PRD", true, false],
      ["AUTO-PRD", false, true],
      ["PLAIN-PRD", false, false],
    ]
  );
  assert.deepEqual(
    snapshot.cards.map((card) => [card.prdName, card.hasTf2, card.hasAtTf2]),
    [
      ["GEN-PRD", true, false],
      ["AUTO-PRD", false, true],
      ["PLAIN-PRD", false, false],
    ]
  );

  // /load queries BOOL_OR(UPPER(TRIM(proc_disp)) = 'AT-TF-2') AS has_at_tf2 and exposes hasAtTf2.
  const pool = fakePool([
    [/CURRENT_DATE::text/, [{ today: "2026-11-12" }]],
    [/planning_summary_gate/, rawRows],
    [/prd_routing_master/, routeRows],
  ]);
  await withApi(pool, async (api) => {
    const res = await api("/load?startdate=2026-11-12&stopdate=2026-11-20");
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.deepEqual(
      data.cards.map((card) => [card.prdName, card.hasTf2, card.hasAtTf2]),
      [
        ["GEN-PRD", true, false],
        ["AUTO-PRD", false, true],
        ["PLAIN-PRD", false, false],
      ]
    );
  });
  const routeQuery = pool.log.find(
    (entry) => /FROM planning\.prd_routing_master/.test(entry.sql) && !/planning_summary_gate/.test(entry.sql)
  );
  assert.match(routeQuery.sql, /BOOL_OR\(UPPER\(TRIM\(proc_disp\)\) = 'TF-2'\) AS has_tf2/);
  assert.match(routeQuery.sql, /BOOL_OR\(UPPER\(TRIM\(proc_disp\)\) = 'AT-TF-2'\) AS has_at_tf2/);
});

test("Update Lots (full sync and selective syncLots) preserves saved_gate_state on existing lots while Reset clears it", async () => {
  const rowBase = { gate_name: "FVAC", arrive_by: "2026-11-16", must_out: "2026-11-18", due_date: "2026-11-22", lead_days: 1 };
  const initialRows = [
    work({ ...rowBase, lot_no: "LOT-IG", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 5, pri: 1 }),
    work({ ...rowBase, lot_no: "LOT-C", gate_state: "coming", current_gate: "FFPC", proc_disp: "FFPC", rem_proc_in_gate: 2, pri: 2 }),
  ];
  let liveRows = initialRows;
  const pool = fakePool([
    [/CURRENT_DATE::text/, () => [{ today: "2026-11-12" }]],
    [/FROM planning\.capacity_setting/, () => [row({ gate_name: "FVAC", mc: 2 })]],
    [/planning_summary_gate/, () => liveRows],
  ]);

  await withApi(pool, async (api) => {
    const saveV1 = await api("/save", {
      method: "POST",
      body: saveBody({ boardCardOrder: [{ gate: "FVAC", date: "2026-11-16", cardIds: initialRows.map((item) => orderId(item)) }] }),
    });
    assert.equal(saveV1.status, 200);

    // Live WIP updates: LOT-C advances from coming -> in_gate and LOT-NEW arrives as in_gate.
    liveRows = [
      work({ ...rowBase, lot_no: "LOT-IG", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 3, pri: 1 }),
      work({ ...rowBase, lot_no: "LOT-C", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 4, pri: 2 }),
      work({ ...rowBase, lot_no: "LOT-NEW", gate_state: "in_gate", current_gate: "FVAC", proc_disp: "FVAC", rem_proc_in_gate: 6, pri: 3 }),
    ];

    // Full sync (?sync=FVAC) preserves saved_gate_state for existing lots so LOT-C still promotes,
    // while brand-new LOT-NEW has no saved_gate_state.
    const fullSync = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20&sync=FVAC")).json()).data;
    const fullC = fullSync.arrivalRows.find((r) => r.lot_no === "LOT-C");
    const fullIg = fullSync.arrivalRows.find((r) => r.lot_no === "LOT-IG");
    const fullNew = fullSync.arrivalRows.find((r) => r.lot_no === "LOT-NEW");
    assert.equal(fullC.gate_state, "in_gate");
    assert.equal(fullC.saved_gate_state, "coming");
    assert.equal(fullIg.saved_gate_state, "in_gate");
    assert.equal(fullNew.saved_gate_state, undefined);

    // Selective syncLots also preserves saved_gate_state on synced existing lots.
    const syncParam = encodeURIComponent(JSON.stringify({ FVAC: ["LOT-C", "LOT-NEW"] }));
    const selective = (await (await api(`/load?startdate=2026-11-12&stopdate=2026-11-20&syncLots=${syncParam}`)).json()).data;
    const selC = selective.arrivalRows.find((r) => r.lot_no === "LOT-C");
    const selNew = selective.arrivalRows.find((r) => r.lot_no === "LOT-NEW");
    assert.equal(selC.gate_state, "in_gate");
    assert.equal(selC.saved_gate_state, "coming");
    assert.equal(selNew.saved_gate_state, undefined);

    // Reset to Required (?reset=FVAC) does NOT preserve saved_gate_state.
    const reset = (await (await api("/load?startdate=2026-11-12&stopdate=2026-11-20&reset=FVAC")).json()).data;
    const resetC = reset.arrivalRows.find((r) => r.lot_no === "LOT-C");
    assert.equal(resetC.gate_state, "in_gate");
    assert.equal(resetC.saved_gate_state, undefined);
  });
});
