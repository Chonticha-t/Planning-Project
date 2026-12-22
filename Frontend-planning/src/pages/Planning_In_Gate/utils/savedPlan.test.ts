/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { ApiCard, CurrentPlanDetail, GateRevisionInfo, LevelingData, LotItem } from "../../Capacity_Leveling/types";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation.ts";
import { gateInCategory } from "../../Planning_Summary_Gate/utils/gateUnits.ts";
import { gateRevisionLabel, gateRevisionOf, planQuantity, planShiftBadge, planShiftTotals, planStatus, readLatestSavedPlan, savedMonth, savedPlanGates, savedPlanRows, savedViewRows, summarizeActivePlan, validateSnapshot } from "./savedPlan.ts";

const day = "2026-11-16";
function snapshot(): LevelingData {
  const cards: ApiCard[] = ["A", "B", "C"].map((name, index) => ({
    id: name, workKey: name, gate: "GATE_A", prdName: `PRODUCT-${name}`, lotNo: `LOT-${name}`,
    item: null, qty: 100, sheets: 10, kind: "lot", status: "production plan", gateState: "coming",
    processGroup: index === 2 ? "EFPC_GEN" : "EFPC_AUTO", currentGate: null, currentProc: null,
    isHold: false, dueDate: "2026-11-20", arriveBy: day, mustOut: "2026-11-18", baseDate: day,
    plannedDate: index === 1 ? "2026-11-17" : day, moved: index === 1, overdue: false,
    sourceChanged: false, prevGate: null, prevDate: null, nextGate: null, nextDate: null,
    loadMin: 900, leadDays: 2, standardShiftMin: { day: 450, night: 450 },
  }));
  return {
    today: day, days: [], calendarDays: [], capacity: {},
    gates: [{ gate: "GATE_A", group: "FPC", standardShiftMin: { day: 450, night: 450 } },
      { gate: "GATE_B", group: "SMT", standardShiftMin: { day: 450, night: 450 } }],
    cards, arrivalRows: cards.map((card, index) => ({
      pri: index, gate_order: 1, prd_name: card.prdName, item: card.item, lot_no: card.lotNo,
      due_date: card.dueDate, status: card.status, qty: card.qty, pcs_per_sheet: 10,
      gate_name: card.gate, gate_state: card.gateState, process_group: card.processGroup,
      arrive_by: card.arriveBy, must_out: card.mustOut, next_gate: "", lead_days: 2, workKey: card.workKey,
    })),
    orphanMoves: [], undatedCount: 0, undatedArrivalCount: 0, duplicateWorkCount: 0,
    loadBasis: "summary_gate_arrivals_v1", calculationMethod: "gate_arrival_max_target_v1",
    legacyPlanAvailable: false, revisions: [],
    boardCardOrder: [{ gate: "GATE_A", date: day, cardIds: [
      JSON.stringify(["GATE_A", day, "lot", "LOT-C"]), JSON.stringify(["GATE_A", day, "lot", "LOT-A"]),
    ] }],
  };
}
const revision = (gate = "FVAC", number = 1): GateRevisionInfo => ({
  gate, revision: number, saveMode: "normal", restoredFrom: null, baselineRevision: 1, note: null, savedBy: "planner",
  savedByName: "PLANNER", savedAt: "2026-11-13 10:00", cardCount: 3, movedCount: 0, hasSnapshot: true,
});
const detail = (number = 1): CurrentPlanDetail => ({ revisions: [revision("FVAC", number)], snapshot: snapshot(), moves: [], boardCardOrder: [] });

test("saved rows include unmoved work, preserve arrival moves and apply saved physical-card order without mutation", () => {
  const data = snapshot();
  const before = JSON.stringify(data);
  validateSnapshot(data);
  const rows = savedPlanRows(data, "ALL");
  assert.deepEqual(rows.map(row => row.label), ["LOT-C", "LOT-A", "LOT-B"]);
  assert.equal(rows[2].plannedDate, "2026-11-17");
  assert.equal(rows[1].plannedDate, day);
  assert.equal(JSON.stringify(data), before);
});

test("multiple allocations of one physical lot do not double count quantities", () => {
  const data = snapshot();
  data.arrivalRows.push({ ...data.arrivalRows[0], pri: 10, due_date: "2026-11-21" });
  const rows = savedPlanRows(data, "ALL");
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row.label === "LOT-A")?.qty, 100);
  assert.equal(rows.find(row => row.label === "LOT-A")?.sheets, 10);
});

test("category filters retain correct order and gates without using mock gate names", () => {
  const data = snapshot();
  assert.deepEqual(savedPlanRows(data, "EFPC_AUTO").map(row => row.label), ["LOT-A", "LOT-B"]);
  assert.deepEqual(savedPlanRows(data, "EFPC_GEN").map(row => row.label), ["LOT-C"]);
  assert.deepEqual(savedPlanRows(data, "SMT"), []);
  const saved = { revisions: [revision("GATE_A"), revision("GATE_B")], snapshot: data };
  assert.deepEqual(savedPlanGates(saved, "SMT").map(gate => gate.gate), ["GATE_B"]);
  assert.deepEqual(savedPlanGates(saved, "ALL").map(gate => gate.gate), ["GATE_A", "GATE_B"]);
});

test("only gates saved in Capacity Leveling are listed; unsaved gates that follow Summary Gate live are hidden", () => {
  const saved = { revisions: [revision("GATE_A", 3)], snapshot: snapshot() };
  assert.deepEqual(savedPlanGates(saved, "ALL").map(gate => gate.gate), ["GATE_A"]);
  assert.deepEqual(savedPlanGates(saved, "EFPC_GEN").map(gate => gate.gate), ["GATE_A"]);
  assert.deepEqual(savedPlanGates(saved, "SMT"), []);
});

test("FPC-GEN lists FVAC/FADL/FIN and FPC-AUTO lists the AT- gates; FFPC and W/H serve both", () => {
  const data = snapshot();
  const standardShiftMin = { day: 450, night: 450 };
  data.gates = [
    { gate: "FVAC", group: "FPC", standardShiftMin }, { gate: "AT-FVAC", group: "FPC", standardShiftMin },
    { gate: "FIN", group: "FPC", standardShiftMin }, { gate: "AT-FIN", group: "FPC", standardShiftMin },
    { gate: "MMOT", group: "SMT", standardShiftMin },
  ];
  const saved = { revisions: ["FVAC", "AT-FVAC", "AT-FIN", "MMOT"].map(gate => revision(gate)), snapshot: data };
  assert.deepEqual(savedPlanGates(saved, "EFPC_GEN").map(gate => gate.gate), ["FVAC"]);
  assert.deepEqual(savedPlanGates(saved, "EFPC_AUTO").map(gate => gate.gate), ["AT-FVAC", "AT-FIN"]);
  assert.deepEqual(savedPlanGates(saved, "SMT").map(gate => gate.gate), ["MMOT"]);
  assert.deepEqual(savedPlanGates(saved, "ALL").map(gate => gate.gate), ["FVAC", "AT-FVAC", "AT-FIN", "MMOT"]);
  for (const gate of ["FFPC", "W/H"]) {
    assert.equal(gateInCategory(gate, "FPC", "EFPC_GEN"), true);
    assert.equal(gateInCategory(gate, "FPC", "EFPC_AUTO"), true);
  }
  assert.equal(gateInCategory("AT-FADL", "FPC", "EFPC_GEN"), false);
  assert.equal(gateInCategory("FADL", "FPC", "EFPC_AUTO"), false);
  assert.equal(gateInCategory("MFIN", "SMT", "EFPC_AUTO"), false);
});

test("Need WIP retains its identity and invalid conversion remains unknown", () => {
  const data = snapshot();
  data.cards[0] = { ...data.cards[0], kind: "need", lotNo: null, gateState: "need_wip" };
  data.arrivalRows[0] = { ...data.arrivalRows[0], lot_no: null, gate_state: "need_wip", pcs_per_sheet: null };
  const need = savedPlanRows(data, "ALL").find(row => row.kind === "need")!;
  assert.equal(need.label, "Need WIP");
  assert.equal(need.qty, 100);
  assert.equal(need.sheets, null);
});

test("no saved gate does not invent a default plan", async () => {
  assert.equal(await readLatestSavedPlan({ current: async () => null }), null);
});

test("the current plan lists each saved gate's revision and labels unsaved gates", async () => {
  const result = await readLatestSavedPlan({ current: async () => ({ ...detail(3), revisions: [revision("FVAC", 3), revision("FADL", 1)] }) });
  assert.deepEqual(result?.revisions.map(item => [item.gate, item.revision]), [["FVAC", 3], ["FADL", 1]]);
  assert.equal(result?.snapshot.cards.length, 3);
  assert.equal(gateRevisionOf(result, "FADL")?.revision, 1);
  assert.equal(gateRevisionLabel(result, "FVAC"), "FVAC r3");
  assert.equal(gateRevisionLabel(result, "FIN"), "FIN (not saved)");
  assert.equal(gateRevisionOf(null, "FVAC"), null);
});

test("malformed revisions and snapshots fail instead of displaying partial data", async () => {
  for (const bad of [{ ...detail(), revisions: [] }, { ...detail(), revisions: [{ ...revision(), revision: 0 }] },
    { ...detail(), revisions: [revision(), revision()] }, { ...detail(), revisions: null }]) {
    await assert.rejects(readLatestSavedPlan({ current: async () => bad as unknown as CurrentPlanDetail }), /unavailable/);
  }
  await assert.rejects(readLatestSavedPlan({ current: async () => ({ ...detail(), snapshot: null as unknown as LevelingData }) }), /no board/);
  for (const corrupt of [null, { ...snapshot(), cards: [] }, { ...snapshot(), boardCardOrder: null },
    { ...snapshot(), orphanMoves: null }, { ...snapshot(), today: "2026-02-30" },
    { ...snapshot(), gates: [] }, { ...snapshot(), cards: [...snapshot().cards, snapshot().cards[0]] }]) {
    assert.throws(() => validateSnapshot(corrupt));
  }
});

test("aborted reads and connection failures never return a saved plan", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readLatestSavedPlan({ current: async () => detail() }, controller.signal), { name: "AbortError" });
  await assert.rejects(readLatestSavedPlan({ current: async () => { throw new Error("Offline"); } }), /Offline/);
});

test("monthly view aggregates saved dates and units without creating actual output or weekend rules", () => {
  const data = snapshot();
  const rows = savedPlanRows(data, "ALL");
  const month = savedMonth(rows, data, "2026-11", "pcs");
  assert.equal(month.total, 300);
  assert.equal(month.days.find(day => day.date === "2026-11-16")?.plan, 200);
  assert.equal(month.days.find(day => day.date === "2026-11-17")?.plan, 100);
  assert.equal(month.days.find(day => day.date === "2026-11-15")?.off, false);
  assert.equal("actual" in month, false);
  data.calendarDays = [{ date: "2026-11-16", isWorking: false }];
  assert.equal(savedMonth(rows, data, "2026-11", "lots").days.find(day => day.date === "2026-11-16")?.plan, 2, "planned arrivals must not disappear on a saved off day");
  assert.equal(savedMonth(rows, data, "2028-02", "lots").days.length, 29);
  assert.throws(() => savedMonth(rows, data, "2026-13", "pcs"));
});

test("unknown quantities stay unknown and Need WIP is not counted as a physical lot", () => {
  const data = snapshot();
  const rows = savedPlanRows(data, "ALL");
  rows[0].sheets = null;
  rows[0].kind = "need";
  assert.equal(planQuantity(rows, "lots"), 2);
  assert.equal(planQuantity(rows, "sheets"), null);
  // Need WIP stays out of the plan total, so its unknown quantity does not blank it.
  assert.equal(savedMonth(rows, data, "2026-11", "sheets").total, 20);
  assert.equal(savedMonth(rows.map((row, i) => i === 1 ? { ...row, sheets: null } : row), data, "2026-11", "sheets").total, null);
  assert.equal(planStatus(rows[0]), "Need WIP");
  rows[1].gateState = "in_gate";
  assert.equal(planStatus(rows[1]), "In gate", "being in a gate must not invent a Running status");
});

test("live-enriched saved plan preserves unchanged order and places newly in_gate lots after unchanged in_gate lots", () => {
  const names = ["B", "A", "E", "D", "C", "F"];
  const cards: ApiCard[] = names.map((name, index) => ({
    id: name, workKey: name, gate: "GATE_A", prdName: `PRODUCT-${name}`, lotNo: `LOT-${name}`,
    item: null, qty: 100, sheets: 10, kind: "lot", status: "production plan",
    gateState: index < 2 || name === "D" || name === "F" ? "in_gate" : "coming",
    savedGateState: index < 2 ? "in_gate" : "coming",
    processGroup: "EFPC_AUTO", currentGate: "GATE_A", currentProc: name === "F" ? "GATE_A" : "OTHER",
    isHold: name === "A", dueDate: "2026-11-20", arriveBy: day, mustOut: "2026-11-18", baseDate: day,
    plannedDate: day, moved: false, overdue: false, sourceChanged: false,
    prevGate: null, prevDate: null, nextGate: null, nextDate: null,
    loadMin: 900, leadDays: 2, standardShiftMin: { day: 450, night: 450 },
  }));
  const data: LevelingData = {
    ...snapshot(),
    cards,
    arrivalRows: cards.map((card, index) => ({
      pri: index + 1, saved_pri: index + 1, gate_order: 1, prd_name: card.prdName, item: card.item,
      lot_no: card.lotNo, due_date: card.dueDate, status: card.status, qty: card.qty, pcs_per_sheet: 10,
      gate_name: card.gate, gate_state: card.gateState, saved_gate_state: card.savedGateState,
      current_gate: card.currentGate, proc_disp: card.currentProc,
      rem_proc_in_gate: card.lotNo === "LOT-D" ? 3 : card.lotNo === "LOT-F" ? 8 : 5,
      saved_rem_proc_in_gate: 5, is_hold: card.isHold, process_group: card.processGroup,
      arrive_by: card.arriveBy, must_out: card.mustOut, next_gate: "", lead_days: 2, workKey: card.workKey,
    })),
    boardCardOrder: [{
      gate: "GATE_A",
      date: day,
      cardIds: names.map(name => JSON.stringify(["GATE_A", day, "lot", `LOT-${name}`])),
    }],
  };
  validateSnapshot(data);
  const rows = savedPlanRows(data, "ALL");
  assert.deepEqual(rows.map(row => row.label), ["LOT-B", "LOT-A", "LOT-F", "LOT-D", "LOT-E", "LOT-C"]);
  assert.equal(planStatus(rows.find(row => row.label === "LOT-F")!), "In gate");
  assert.equal(planStatus(rows.find(row => row.label === "LOT-A")!), "HOLD");
  assert.equal(planStatus(rows.find(row => row.label === "LOT-C")!), "Coming");
});

test("day work list and active summary exclude passedGate lots while monthly baseline keeps them", () => {
  const data = snapshot();
  data.cards[0] = { ...data.cards[0], passedGate: true, gateState: "in_gate", loadMin: 400, qty: 200, sheets: 20 };
  data.cards[1] = { ...data.cards[1], plannedDate: day, passedGate: false, loadMin: 500, qty: 150, sheets: 15 };
  data.cards[2] = { ...data.cards[2], kind: "need", lotNo: null, gateState: "need_wip", passedGate: false, loadMin: 0, qty: 80, sheets: 8 };
  data.arrivalRows[0] = { ...data.arrivalRows[0], passed_gate: true, qty: 200, pcs_per_sheet: 10 };
  data.arrivalRows[1] = { ...data.arrivalRows[1], qty: 150, pcs_per_sheet: 10 };
  data.arrivalRows[2] = { ...data.arrivalRows[2], lot_no: null, gate_state: "need_wip", passed_gate: false, qty: 80, pcs_per_sheet: 10 };
  data.capacity = {
    GATE_A: {
      [day]: {
        off: false, hasOt: false, capacityMin: 1000,
        shifts: {
          day: { open: true, otOn: false, capacityMin: 500 },
          night: { open: true, otOn: false, capacityMin: 500 },
        },
      },
    },
  };

  const rows = savedPlanRows(data, "ALL");
  assert.equal(rows.length, 3);

  const dayRows = savedViewRows(rows, "day", day);
  assert.deepEqual(dayRows.map(row => row.label), ["LOT-B", "Need WIP"]);

  const monthRows = savedViewRows(rows, "month", day.slice(0, 7));
  assert.equal(monthRows.length, 3);
  assert.equal(monthRows.some(row => row.passedGate), true);

  const summary = summarizeActivePlan(rows.filter(row => row.plannedDate === day), 1000);
  assert.equal(summary.lotCount, 1);
  assert.equal(summary.needs, 1);
  assert.equal(summary.pcs, 230);
  assert.equal(summary.sheets, 23);
  assert.equal(summary.totalLoad, 500);
  assert.equal(summary.pct, 50);

  const allocations = allocateBoardShifts(data, rows, { excludePassed: true });
  const lotA = rows.find(row => row.label === "LOT-A")!;
  const lotB = rows.find(row => row.label === "LOT-B")!;
  assert.deepEqual(allocations.get(lotA.id), { status: "none", dayMin: 0, nightMin: 0, overflowMin: 0 });
  assert.deepEqual(allocations.get(lotB.id), { status: "day", dayMin: 500, nightMin: 0, overflowMin: 0 });
});

test("AT-FIN plan summary carries the board's people check beside the line %", () => {
  const lot = (label: string, loadMin: number, route_mp?: number, extra = {}) => ({
    label, gate: "AT-FIN", kind: "lot", passedGate: false, loadMin, qty: 1, sheets: 1,
    allocations: [{ prd_name: label, ...(route_mp ? { route_mp } : {}) }], ...extra,
  }) as unknown as LotItem;
  // MP 6, no MP (the gate's 4), and a passed lot that counts in neither check.
  const lots = [lot("A", 100, 6), lot("B", 50), lot("C", 500, 6, { passedGate: true })];
  const summary = summarizeActivePlan(lots, 300, 1000);
  assert.equal(summary.pct, 50);
  assert.deepEqual(summary.people, { loadMin: 800, capacityMin: 1000, pct: 80 });
  // Every other gate, and AT-FIN with no manpower entered, has no people capacity.
  assert.equal(summarizeActivePlan(lots, 300).people, null);
});

test("compact live snapshot without card.allocations still validates and renders Planning In Gate rows identically", () => {
  const full = snapshot();
  const compact: LevelingData = {
    ...full,
    cards: full.cards.map((card) => {
      const copy = { ...card };
      delete (copy as { allocations?: unknown }).allocations;
      return copy;
    }),
  };
  validateSnapshot(compact);
  assert.deepEqual(
    savedPlanRows(compact, "ALL").map(row => [row.label, row.qty, row.sheets, row.plannedDate]),
    savedPlanRows(full, "ALL").map(row => [row.label, row.qty, row.sheets, row.plannedDate]),
  );
});

test("savedMonth splits planned arrivals into D/S, N/S and Over while preserving passedGate lots", () => {
  const data = snapshot();
  data.cards = [
    { ...data.cards[0], id: "A", workKey: "A", lotNo: "LOT-A", prdName: "PRODUCT-A", plannedDate: day, passedGate: true, loadMin: 400, qty: 100, sheets: 10 },
    { ...data.cards[1], id: "B", workKey: "B", lotNo: "LOT-B", prdName: "PRODUCT-A", plannedDate: day, passedGate: false, loadMin: 450, qty: 200, sheets: 20 },
    { ...data.cards[2], id: "C", workKey: "C", lotNo: "LOT-C", prdName: "PRODUCT-A", plannedDate: day, passedGate: false, loadMin: 400, qty: 300, sheets: 30 },
  ];
  data.arrivalRows = data.cards.map((card, index) => ({
    ...data.arrivalRows[index],
    pri: index + 1, workKey: card.workKey, lot_no: card.lotNo, prd_name: card.prdName,
    arrive_by: card.arriveBy, passed_gate: card.passedGate, qty: card.qty ?? 0, pcs_per_sheet: 10,
  }));
  data.boardCardOrder = [{
    gate: "GATE_A",
    date: day,
    cardIds: ["LOT-A", "LOT-B", "LOT-C"].map(lot => JSON.stringify(["GATE_A", day, "lot", lot])),
  }];
  data.capacity = {
    GATE_A: {
      [day]: {
        off: false, hasOt: false, capacityMin: 950,
        shifts: {
          day: { open: true, otOn: false, capacityMin: 475 },
          night: { open: true, otOn: false, capacityMin: 475 },
        },
      },
    },
  };

  const rows = savedPlanRows(data, "ALL");
  const allocations = allocateBoardShifts(data, rows, { excludePassed: false });
  const monthPcs = savedMonth(rows, data, "2026-11", "pcs", allocations);
  const dayCell = monthPcs.days.find(d => d.date === day)!;
  assert.deepEqual([dayCell.shifts.ds, dayCell.shifts.ns, dayCell.shifts.over, dayCell.shifts.total], [100, 200, 300, 600]);
  assert.deepEqual([dayCell.shifts.hasDs, dayCell.shifts.hasNs, dayCell.shifts.hasOver], [true, true, true]);
  const prod = monthPcs.products.find(p => p.product === "PRODUCT-A")!;
  assert.deepEqual([prod.shiftCells[day]?.ds, prod.shiftCells[day]?.ns, prod.shiftCells[day]?.over], [100, 200, 300]);
  assert.equal(planShiftBadge(rows[0], allocations.get(rows[0].id)).label, "D/S");
  assert.equal(planShiftBadge(rows[1], allocations.get(rows[1].id)).label, "N/S");
  assert.equal(planShiftBadge(rows[2], allocations.get(rows[2].id)).label, "Over");
});

test("no_load lots stay out of D/S and N/S and count only in noLoad and total", () => {
  const data = snapshot();
  data.cards[0] = { ...data.cards[0], plannedDate: day, loadMin: 0, loadReason: "first_gate", qty: 120, sheets: 12 };
  data.cards[1] = { ...data.cards[1], plannedDate: day, loadMin: 400, qty: 200, sheets: 20 };
  data.cards[2] = { ...data.cards[2], plannedDate: day, loadMin: 400, qty: 300, sheets: 30 };
  data.arrivalRows = data.cards.map((card, index) => ({
    ...data.arrivalRows[index],
    pri: index + 1, workKey: card.workKey, lot_no: card.lotNo, prd_name: card.prdName,
    arrive_by: card.arriveBy, qty: card.qty ?? 0, pcs_per_sheet: 10,
  }));
  data.boardCardOrder = [{
    gate: "GATE_A",
    date: day,
    cardIds: ["LOT-A", "LOT-B", "LOT-C"].map(lot => JSON.stringify(["GATE_A", day, "lot", lot])),
  }];
  data.capacity = {
    GATE_A: {
      [day]: {
        off: false, hasOt: false, capacityMin: 950,
        shifts: {
          day: { open: true, otOn: false, capacityMin: 475 },
          night: { open: true, otOn: false, capacityMin: 475 },
        },
      },
    },
  };

  const rows = savedPlanRows(data, "ALL");
  const allocations = allocateBoardShifts(data, rows, { excludePassed: false });
  const summary = planShiftTotals(rows.filter(r => r.plannedDate === day), "pcs", allocations);
  assert.deepEqual([summary.ds, summary.ns, summary.noLoad, summary.total], [200, 300, 120, 620]);
  assert.deepEqual([summary.hasDs, summary.hasNs, summary.hasNoLoad], [true, true, true]);
  assert.equal(planShiftBadge(rows[0], allocations.get(rows[0].id)).label, "No load");
});

test("Need WIP and null quantities preserve bucket-level unknown values without polluting other shifts", () => {
  const data = snapshot();
  data.cards[0] = { ...data.cards[0], plannedDate: day, loadMin: 400, qty: 100, sheets: 10 };
  data.cards[1] = { ...data.cards[1], plannedDate: day, loadMin: 400, qty: 200, sheets: null };
  data.cards[2] = { ...data.cards[2], plannedDate: day, kind: "need", lotNo: null, gateState: "need_wip", loadMin: 0, qty: 50, sheets: 5 };
  data.arrivalRows[0] = { ...data.arrivalRows[0], qty: 100, pcs_per_sheet: 10 };
  data.arrivalRows[1] = { ...data.arrivalRows[1], qty: 200, pcs_per_sheet: null };
  data.arrivalRows[2] = { ...data.arrivalRows[2], lot_no: null, gate_state: "need_wip", qty: 50, pcs_per_sheet: 10 };
  data.boardCardOrder = [{
    gate: "GATE_A",
    date: day,
    cardIds: [
      JSON.stringify(["GATE_A", day, "lot", "LOT-A"]),
      JSON.stringify(["GATE_A", day, "lot", "LOT-B"]),
      JSON.stringify(["GATE_A", day, "need", "C"]),
    ],
  }];
  data.capacity = {
    GATE_A: {
      [day]: {
        off: false, hasOt: false, capacityMin: 950,
        shifts: {
          day: { open: true, otOn: false, capacityMin: 475 },
          night: { open: true, otOn: false, capacityMin: 475 },
        },
      },
    },
  };

  const rows = savedPlanRows(data, "ALL");
  const allocations = allocateBoardShifts(data, rows, { excludePassed: false });
  const lotsSummary = planShiftTotals(rows, "lots", allocations);
  assert.deepEqual([lotsSummary.ds, lotsSummary.ns, lotsSummary.need, lotsSummary.hasNeed, lotsSummary.total], [1, 1, null, false, 2]);

  const sheetsSummary = planShiftTotals(rows, "sheets", allocations);
  assert.deepEqual([sheetsSummary.ds, sheetsSummary.ns, sheetsSummary.hasNs, sheetsSummary.need, sheetsSummary.total], [10, null, true, 5, null]);
});

test("cross-category allocation computed on ALL lots keeps EFPC_AUTO in Night after EFPC_GEN fills Day", () => {
  const data = snapshot();
  data.cards = [
    { ...data.cards[0], id: "GEN", workKey: "GEN", lotNo: "LOT-GEN", prdName: "PRD-GEN", processGroup: "EFPC_GEN", plannedDate: day, loadMin: 450, qty: 100, sheets: 10 },
    { ...data.cards[1], id: "AUTO", workKey: "AUTO", lotNo: "LOT-AUTO", prdName: "PRD-AUTO", processGroup: "EFPC_AUTO", plannedDate: day, loadMin: 300, qty: 200, sheets: 20 },
  ];
  data.arrivalRows = [
    { ...data.arrivalRows[0], pri: 1, workKey: "GEN", lot_no: "LOT-GEN", prd_name: "PRD-GEN", process_group: "EFPC_GEN", qty: 100, pcs_per_sheet: 10 },
    { ...data.arrivalRows[1], pri: 2, workKey: "AUTO", lot_no: "LOT-AUTO", prd_name: "PRD-AUTO", process_group: "EFPC_AUTO", arrive_by: day, qty: 200, pcs_per_sheet: 10 },
  ];
  data.boardCardOrder = [{
    gate: "GATE_A",
    date: day,
    cardIds: [
      JSON.stringify(["GATE_A", day, "lot", "LOT-GEN"]),
      JSON.stringify(["GATE_A", day, "lot", "LOT-AUTO"]),
    ],
  }];
  data.capacity = {
    GATE_A: {
      [day]: {
        off: false, hasOt: false, capacityMin: 950,
        shifts: {
          day: { open: true, otOn: false, capacityMin: 475 },
          night: { open: true, otOn: false, capacityMin: 475 },
        },
      },
    },
  };

  const allRows = savedPlanRows(data, "ALL");
  const allAllocations = allocateBoardShifts(data, allRows, { excludePassed: false });
  const autoRows = allRows.filter(r => r.processGroup === "EFPC_AUTO");
  const monthAuto = savedMonth(autoRows, data, "2026-11", "pcs", allAllocations);
  const dayCell = monthAuto.days.find(d => d.date === day)!;
  assert.deepEqual([dayCell.shifts.hasDs, dayCell.shifts.ds, dayCell.shifts.ns, dayCell.shifts.total], [false, null, 200, 200]);
});

test("SMT filter includes FULL products on SMT gates and excludes them from FPC-GEN / FPC-AUTO", () => {
  const data = snapshot();
  data.cards.push(
    {
      ...data.cards[0], id: "FULL-SMT-GEN", workKey: "FULL-SMT-GEN", gate: "GATE_B",
      lotNo: "LOT-FULL-GEN", prdName: "PRD-FULL", processGroup: "EFPC_GEN", plannedDate: day,
    },
    {
      ...data.cards[0], id: "FULL-SMT-AUTO", workKey: "FULL-SMT-AUTO", gate: "GATE_B",
      lotNo: "LOT-FULL-AUTO", prdName: "PRD-FULL-A", processGroup: "EFPC_AUTO", plannedDate: day,
    },
    {
      ...data.cards[0], id: "PURE-SMT", workKey: "PURE-SMT", gate: "GATE_B",
      lotNo: "LOT-SMT", prdName: "PRD-SMT", processGroup: "SMT", plannedDate: day,
    },
  );
  data.arrivalRows.push(
    { ...data.arrivalRows[0], pri: 10, workKey: "FULL-SMT-GEN", gate_name: "GATE_B", lot_no: "LOT-FULL-GEN", prd_name: "PRD-FULL", process_group: "EFPC_GEN", arrive_by: day },
    { ...data.arrivalRows[0], pri: 11, workKey: "FULL-SMT-AUTO", gate_name: "GATE_B", lot_no: "LOT-FULL-AUTO", prd_name: "PRD-FULL-A", process_group: "EFPC_AUTO", arrive_by: day },
    { ...data.arrivalRows[0], pri: 12, workKey: "PURE-SMT", gate_name: "GATE_B", lot_no: "LOT-SMT", prd_name: "PRD-SMT", process_group: "SMT", arrive_by: day },
  );

  assert.deepEqual(savedPlanRows(data, "SMT").map(row => row.label), ["LOT-FULL-GEN", "LOT-FULL-AUTO", "LOT-SMT"]);
  assert.deepEqual(savedPlanRows(data, "EFPC_GEN").map(row => row.label), ["LOT-C"]);
  assert.deepEqual(savedPlanRows(data, "EFPC_AUTO").map(row => row.label), ["LOT-A", "LOT-B"]);
  assert.equal(savedPlanRows(data, "ALL").length, 6);
});
