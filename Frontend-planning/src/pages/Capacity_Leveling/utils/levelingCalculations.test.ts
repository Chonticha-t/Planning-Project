/// <reference types="node" />
// Run with: npm test  (Node's built-in runner; no browser needed)
import test from "node:test";
import assert from "node:assert/strict";
import { summarizeGateQuantities } from "../../Planning_Summary_Gate/utils/gateUnits.ts";
import { allocateBoardShifts, allocatePreviewMoveShifts, mpDaysOn } from "./boardShiftAllocation.ts";
import {
  applyBoardCardOrder,
  flattenBoardNightCardIds,
  lotsOnDays,
  moveBoardCardsToShift,
  readBoardCardOrder,
  readBoardNightCards,
  reorderBoardCards,
  reorderBoardCardsWithShift,
  serializeBoardCardOrder,
  type BoardCardOrder,
  type BoardNightCardMap,
} from "./boardCardOrder.ts";
import { summarizeGateDrafts } from "./gateDraft.ts";
import {
  appendMoveHistory,
  countMoveHistoryKinds,
  filterMoveHistory,
  formatHistoryActor,
  keepRecentRevisionsHistory,
  meaningfulHistoryNote,
  mergeMoveHistory,
  reorderMoveHistory,
} from "./moveHistory.ts";
import type { ApiCard, CapacityDay, DayGateLoad, GateArrivalRow, LevelingData, LotItem, ShiftConfig } from "../types";
import {
  adjacentGateDates,
  buildGrid,
  boardLotsInCategory,
  buildBoardLots,
  boardCounts,
  boardCountLabel,
  expandBoardLots,
  calculateKpis,
  planCheckByGate,
  cellPct,
  computeMovePreview,
  INPUT_WIP_LABEL,
  isAtGateProcess,
  isNeedWipLabel,
  loadStatus,
  lotKind,
  lateLotsOn,
  moveWarning,
  occupancyWindow,
  withMpPlan,
  plannedDateIndex,
  plannedArrivalDate,
  SHIFT_FIXED_MIN,
  MANPOWER_GATES,
  MANPOWER_ONLY_GATES,
  shiftCapacityMin,
  shiftMinutesPerMachine,
  toCapacityLotItem,
  toLotItem,
  zeroLoadReason,
  classifyPlanUpdates,
  type BoardCardCache,
} from "./levelingCalculations.ts";

test("gate load uses the gate process runtime (pcs_lot / uph * 60); missing UPH, gates outside routing and Input WIP add 0", () => {
  const source = data([
    card({ id: "routed", workKey: "routed", lotNo: "L1", loadMin: 1200, loadReason: "runtime" }),
    card({ id: "missing", workKey: "missing", lotNo: "L2", loadMin: 0, loadReason: "missing_uph" }),
    card({ id: "absent", workKey: "absent", lotNo: "L3", loadMin: 0, loadReason: "not_in_routing" }),
    card({ id: "need", workKey: "need", lotNo: "NEED WIP", kind: "need", gateState: "need_wip", loadMin: 600, loadReason: "missing_uph" }),
  ]);
  const routes: Record<string, Partial<GateArrivalRow>> = {
    routed: { route_runtime_min: 1200, route_load_reason: "runtime" },
    missing: { route_runtime_min: null, route_load_reason: "missing_uph" },
    absent: { route_runtime_min: null, route_load_reason: "not_in_routing" },
    need: { route_runtime_min: 600, route_load_reason: "runtime" },
  };
  source.arrivalRows = source.arrivalRows.map((row) => ({ ...row, ...routes[row.workKey] }));
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.equal(cell.lotCount, 3);
  assert.equal(cell.needCount, 1);
  assert.equal(cell.loadMin, 1200);

  const lots = source.cards.map(toLotItem);
  assert.deepEqual(lots.map(zeroLoadReason), [null, "missing_uph", "not_in_routing", null]);
});

test("isAtGateProcess keeps only in-gate lots whose current process is the gate's own", () => {
  const at = (gate: string, currentProc: string | null, overrides: Partial<ApiCard> = {}) =>
    isAtGateProcess(toLotItem(card({ gate, currentProc, ...overrides })));

  for (const [gate, proc] of [["FIN", "FIN"], ["AT-FIN", "AT-FIN"], ["NON-FADL", "FADL"], ["MMOT", "MMOT1"], ["MBLK", "MBLK1"], ["FIN", " FIN "]]) {
    assert.equal(at(gate, proc), true, `${proc} at ${gate}`);
  }
  for (const [gate, proc] of [["FIN", "FINA"], ["FIN", "FPIC2"], ["FADL", "FADL2"], ["MBLK", "MMOT2"], ["AT-FADL", "QTKP2"], ["FIN", null]] as const) {
    assert.equal(at(gate, proc), false, `${proc} at ${gate}`);
  }
  assert.equal(at("FIN", "FIN", { gateState: "coming" }), false);
  assert.equal(at("FIN", "FIN", { passedGate: true }), false);
});

const open = (capacityMin: number | null, hasOt = false): CapacityDay => ({
  off: false, hasOt, capacityMin,
  shifts: { day: { open: true, otOn: hasOt, capacityMin }, night: { open: false, otOn: false, capacityMin: 0 } },
});
const closed: CapacityDay = {
  off: true, hasOt: false, capacityMin: 0,
  shifts: { day: { open: false, otOn: false, capacityMin: 0 }, night: { open: false, otOn: false, capacityMin: 0 } },
};

const card = (overrides: Partial<ApiCard> = {}): ApiCard => ({
  id: "LOT|L1|2026-11-25|FADL", workKey: "LOT|L1|2026-11-25", gate: "FADL", prdName: "PRD-A", lotNo: "L1",
  item: null, qty: 1000, sheets: 84, status: "production plan", gateState: "in_gate", processGroup: "EFPC_GEN",
  currentGate: "FADL", currentProc: "A", isHold: false, dueDate: "2026-11-25", arriveBy: "2026-11-16",
  mustOut: "2026-11-18", baseDate: overrides.arriveBy ?? "2026-11-16", plannedDate: overrides.arriveBy ?? "2026-11-16", moved: false, overdue: false,
  sourceChanged: false, prevGate: "FVAC", prevDate: "2026-11-16", nextGate: "FIN", nextDate: "2026-11-19",
  loadMin: 950, leadDays: 2, standardShiftMin: { day: 475, night: 475 }, ...overrides,
});

const data = (cards: ApiCard[]): LevelingData => ({
  today: "2026-11-16",
  days: ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"].map((date) => ({ date, isWorking: true })),
  calendarDays: Array.from({ length: 30 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, index + 1));
    return { date: date.toISOString().slice(0, 10), isWorking: date.getUTCDay() !== 0 };
  }),
  gates: [
    { gate: "FADL", group: "FPC", standardShiftMin: { day: 475, night: 475 } },
    { gate: "FIN", group: "FPC", standardShiftMin: { day: 475, night: 475 } },
    { gate: "MMOT", group: "SMT", standardShiftMin: { day: 475, night: 475 } },
  ],
  capacity: {
    FADL: { "2026-11-16": open(1900), "2026-11-17": open(1900), "2026-11-18": open(2620, true), "2026-11-19": closed },
    FIN: { "2026-11-16": open(950), "2026-11-17": open(950), "2026-11-18": open(950), "2026-11-19": open(950) },
    MMOT: { "2026-11-16": open(null), "2026-11-17": open(null), "2026-11-18": open(null), "2026-11-19": open(null) },
  },
  arrivalRows: cards.map((item, index) => ({
    pri: index, gate_order: 1, prd_name: item.prdName, item: item.item, lot_no: item.lotNo,
    due_date: item.dueDate, status: item.status, qty: item.qty, pcs_per_sheet: 12,
    gate_name: item.gate, gate_state: item.gateState, process_group: item.processGroup,
    arrive_by: item.arriveBy, must_out: item.mustOut, next_gate: item.nextGate ?? "",
    lead_days: item.leadDays ?? 0, workKey: item.workKey,
  })),
  undatedArrivalCount: 0, loadBasis: "summary_gate_arrivals_v1",
  cards, orphanMoves: [], undatedCount: 0, duplicateWorkCount: 0,
  calculationMethod: "gate_arrival_max_target_v1", legacyPlanAvailable: false, revisions: [],
});

const cellOf = (grid: ReturnType<typeof buildGrid>, date: string, gate: string) =>
  grid.find((day) => day.date === date)!.gates[gate];

const shiftDay = (day: number | null, night: number | null): CapacityDay => ({
  off: false, hasOt: false, capacityMin: day === null || night === null ? null : day + night,
  shifts: { day: { open: true, otOn: false, capacityMin: day }, night: { open: true, otOn: false, capacityMin: night } },
});

test("same-day reordering changes shift priority without changing dates, quantities or the load grid", () => {
  const source = data([0, 1, 2].map(i => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  source.capacity.FADL["2026-11-16"] = shiftDay(950, 950);
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  const original = structuredClone(board);
  const order = reorderBoardCards(board, new Map(), [board[2].id], board[0].id, "before");
  const reordered = applyBoardCardOrder(board, order);
  assert.deepEqual(reordered.map(lot => lot.label), ["LOT-2", "LOT-0", "LOT-1"]);
  const shifts = allocateBoardShifts(source, reordered);
  assert.deepEqual(reordered.map(lot => shifts.get(lot.id)?.status), ["day", "night", "over"]);
  assert.deepEqual(buildGrid(source, reordered), buildGrid(source, board));
  assert.deepEqual(board, original);
  assert.deepEqual(applyBoardCardOrder(board, reorderBoardCards(board, order, [board[2].id], board[0].id, "after"))
    .map(lot => lot.label), ["LOT-0", "LOT-2", "LOT-1"]);
});

test("same-day reorder history records the moved card's old and new positions and survives board rebuilding", () => {
  const source = data([0, 1, 2].map(i => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  const order = reorderBoardCards(board, new Map(), [board[2].id], board[0].id, "before");
  const events = reorderMoveHistory(board, applyBoardCardOrder(board, order), [board[2].id],
    { id: "drag-1", changedAt: "2026-11-16T02:00:00Z", changedBy: "Planner - Draft" });
  const rebuilt = buildBoardLots(source, appendMoveHistory(lots, events));
  const history = rebuilt.find(lot => lot.id === board[2].id)!.moveHistory!;
  assert.equal(history.length, 1);
  assert.deepEqual([history[0].kind, history[0].fromPosition, history[0].toPosition], ["reorder", 3, 1]);
  assert.equal(history[0].fromDate, history[0].toDate);
  assert.equal(lots[2].moveHistory, undefined);
  assert.equal(rebuilt[0].moveHistory?.length, 0);
  assert.equal(reorderMoveHistory(board, board, [board[0].id],
    { id: "no-op", changedAt: "2026-11-16T02:00:00Z", changedBy: "Planner" }).size, 0);
});

test("merged board cards preserve all members' histories without duplicating a shared move", () => {
  const source = data([card(), card({ id: "other", workKey: "other", arriveBy: "2026-11-17" })]);
  const event = { id: "shared", kind: "reorder" as const, fromDate: "2026-11-16", toDate: "2026-11-16",
    fromPosition: 2, toPosition: 1, changedAt: "2026-11-16T02:00:00Z", changedBy: "Planner" };
  const earlier = { ...event, id: "earlier", changedAt: "2026-11-16T01:00:00Z", revision: 1 };
  const lots = source.cards.map(toLotItem).map((lot, i) => ({ ...lot, plannedDate: "2026-11-16",
    moveHistory: i === 0 ? [event] : [event, earlier] }));
  const merged = buildBoardLots(source, lots);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].moveHistory?.map(entry => entry.id), ["shared", "earlier"]);
  assert.deepEqual(mergeMoveHistory([earlier], [event]).map(entry => entry.id), ["shared", "earlier"]);
  // API adaptation must preserve saved history, including server actor and version.
  assert.deepEqual(toLotItem({ ...source.cards[0], moveHistory: [earlier] }).moveHistory, [earlier]);
});

test("move history helpers filter kinds, format revision/draft actors, and hide boilerplate notes", () => {
  const entries = [
    { id: "d1", kind: "date" as const, fromDate: "2026-12-05", toDate: "2026-12-08", changedAt: "2026-12-07T09:34:00Z", changedBy: "Tong", revision: 14, note: "Customer urgent" },
    { id: "r1", kind: "reorder" as const, fromDate: "2026-12-08", toDate: "2026-12-08", fromPosition: 24, toPosition: 17, changedAt: "2026-12-07T09:00:00Z", changedBy: "yo · Draft", note: "Reordered within the same day" },
    { id: "mh-saved-plan", fromDate: "2026-12-04", toDate: "2026-12-05", changedAt: "", changedBy: "Saved FADL r3" },
  ];
  assert.deepEqual(countMoveHistoryKinds(entries), { all: 3, date: 2, reorder: 1 });
  assert.deepEqual(filterMoveHistory(entries, "all").map(e => e.id), ["d1", "r1", "mh-saved-plan"]);
  assert.deepEqual(filterMoveHistory(entries, "date").map(e => e.id), ["d1", "mh-saved-plan"]);
  assert.deepEqual(filterMoveHistory(entries, "reorder").map(e => e.id), ["r1"]);

  assert.deepEqual(formatHistoryActor(entries[0]), { name: "Tong", badge: "Version 14", isDraft: false });
  assert.deepEqual(formatHistoryActor(entries[1]), { name: "yo", badge: "Draft", isDraft: true });
  assert.deepEqual(formatHistoryActor(entries[2]), { name: "Saved FADL r3", badge: null, isDraft: false });
  assert.deepEqual(formatHistoryActor({ id: "x", changedBy: "Planner - Draft" }), { name: "Planner", badge: "Draft", isDraft: true });

  assert.equal(meaningfulHistoryNote("Reordered within the same day"), null);
  assert.equal(meaningfulHistoryNote("Arrival date changed"), null);
  assert.equal(meaningfulHistoryNote("Pulled 2d earlier"), null);
  assert.equal(meaningfulHistoryNote("Pushed +3d later"), null);
  assert.equal(meaningfulHistoryNote("   "), null);
  assert.equal(meaningfulHistoryNote("  Customer urgent  "), "Customer urgent");
  assert.equal(meaningfulHistoryNote("Restored from FVAC r3"), "Restored from FVAC r3");

  // Keep saved entries from the gate's current revision and 2 prior revisions (e.g. r10-r12), plus active drafts.
  const multiRev = [
    { id: "draft-1", kind: "reorder" as const, fromDate: "2026-12-08", toDate: "2026-12-08", fromPosition: 5, toPosition: 2, changedAt: "2026-12-08T05:00:00Z", changedBy: "Tong · Draft" },
    { id: "r12", kind: "reorder" as const, fromDate: "2026-12-08", toDate: "2026-12-08", fromPosition: 16, toPosition: 15, changedAt: "2026-12-07T09:34:00Z", changedBy: "Tong", revision: 12 },
    { id: "r11", kind: "reorder" as const, fromDate: "2026-12-08", toDate: "2026-12-08", fromPosition: 17, toPosition: 16, changedAt: "2026-12-06T09:34:00Z", changedBy: "Tong", revision: 11 },
    { id: "r10", kind: "date" as const, fromDate: "2026-12-05", toDate: "2026-12-08", changedAt: "2026-12-05T09:34:00Z", changedBy: "yo", revision: 10 },
    { id: "r9", kind: "reorder" as const, fromDate: "2026-12-05", toDate: "2026-12-05", fromPosition: 24, toPosition: 17, changedAt: "2026-12-04T09:39:00Z", changedBy: "yo", revision: 9 },
    { id: "mh-saved-plan", fromDate: "2026-12-05", toDate: "2026-12-08", changedAt: "", changedBy: "Saved FADL r12" },
  ];
  assert.deepEqual(keepRecentRevisionsHistory(multiRev, 12).map(e => e.id), ["draft-1", "r12", "r11", "r10"]);
  assert.deepEqual(keepRecentRevisionsHistory(multiRev.slice(1), 12).map(e => e.id), ["r12", "r11", "r10"]);
  // When the gate moves to r14, r12 stays inside r12-r14 while r11 and older are hidden.
  assert.deepEqual(keepRecentRevisionsHistory(multiRev.slice(1), 14).map(e => e.id), ["r12"]);
  // When the gate moves to r15, r12 and older are all outside r13-r15; drafts still show.
  assert.deepEqual(keepRecentRevisionsHistory(multiRev, 15).map(e => e.id), ["draft-1"]);
  assert.deepEqual(keepRecentRevisionsHistory(multiRev.slice(1), 15), []);
  // Unsaved gate (no revision yet) keeps drafts and fallback entries.
  assert.deepEqual(keepRecentRevisionsHistory([multiRev[0], multiRev[5]], null).map(e => e.id), ["draft-1", "mh-saved-plan"]);
  assert.deepEqual(keepRecentRevisionsHistory([], 12), []);
});

test("batch reordering preserves the visible selection order and rejects cross-day, cross-gate and stale selections", () => {
  const source = data([0, 1, 2, 3].map(i => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const empty = new Map<string, string[]>();
  const order = reorderBoardCards(board, empty, [board[2].id, board[0].id], board[3].id, "after");
  assert.deepEqual(applyBoardCardOrder(board, order).map(lot => lot.label), ["LOT-1", "LOT-3", "LOT-0", "LOT-2"]);
  for (const invalid of [
    [board[0].id], ["missing"], [board[1].id, "missing"], [],
  ]) assert.equal(reorderBoardCards(board, empty, invalid, board[0].id, "before"), empty);
  for (const patch of [{ plannedDate: "2026-11-17" }, { gate: "FIN" }]) {
    const mixed = board.map((lot, i) => i === 1 ? { ...lot, ...patch } : lot);
    assert.equal(reorderBoardCards(mixed, empty, [mixed[1].id], mixed[0].id, "before"), empty);
  }
});

test("saved order survives a JSON round trip, retains other groups and appends new cards in source priority", () => {
  const source = data([0, 1, 2].map(i => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const order = reorderBoardCards(board.slice(0, 2), new Map(), [board[1].id], board[0].id, "before");
  const saved = serializeBoardCardOrder(board, order, source.today);
  const restored = readBoardCardOrder(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(applyBoardCardOrder([...board].reverse(), restored).map(lot => lot.label), ["LOT-1", "LOT-0", "LOT-2"]);
  const filtered = board.filter(lot => lot.id !== board[0].id);
  assert.deepEqual(applyBoardCardOrder(filtered, restored).map(lot => lot.label), ["LOT-1", "LOT-2"]);
  const moved = board.map((lot, i) => i === 0 ? { ...lot, plannedDate: "2026-11-17" } : lot);
  assert.deepEqual(serializeBoardCardOrder(moved, restored, source.today)[0].cardIds, [board[1].id, board[2].id]);
  assert.deepEqual(serializeBoardCardOrder(board, restored, "2026-11-17"), []);
});

test("shift allocation fills day before night and leaves excess work on its planned date", () => {
  const source = data(Array.from({ length: 5 }, (_, i) => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  source.capacity.FADL["2026-11-16"] = shiftDay(1900, 950);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const before = structuredClone(source);
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["day", "day", "night", "over", "over"]);
  assert.equal(allocations.get(board[3].id)?.overflowMin, 950);
  assert.ok(board.every(lot => lot.plannedDate === "2026-11-16"));
  assert.deepEqual(source, before);
});

test("a lot that does not fit the remaining Day moves wholly to Night; leftovers signal OT", () => {
  const source = data(Array.from({ length: 3 }, (_, i) => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}` })));
  source.capacity.FADL["2026-11-16"] = shiftDay(1425, 1425);
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)), [
    { status: "day", dayMin: 950, nightMin: 0, overflowMin: 0 },
    { status: "night", dayMin: 0, nightMin: 950, overflowMin: 0 },
    { status: "over", dayMin: 0, nightMin: 0, overflowMin: 950,
      reason: "Day has 475 min and Night has 475 min left; neither fits the whole lot. Open OT or move the date." },
  ]);
  const allocated = board.reduce((sum, lot) => {
    const item = allocations.get(lot.id)!;
    return sum + item.dayMin + item.nightMin + item.overflowMin;
  }, 0);
  assert.equal(allocated, cellOf(buildGrid(source, lots), "2026-11-16", "FADL").loadMin);
  // Day OT (3 machines x 180 min) lets the second lot stay wholly in Day.
  source.capacity.FADL["2026-11-16"] = shiftDay(1965, 1425);
  const withOt = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => withOt.get(lot.id)?.status), ["day", "day", "night"]);
});

test("a lot larger than any whole shift overflows without splitting shifts or locking normal lots", () => {
  const source = data([
    card({ loadMin: 950 }),
    card({ id: "second", workKey: "second", lotNo: "SECOND", loadMin: 400 }),
    card({ id: "third", workKey: "third", lotNo: "THIRD", loadMin: 400 }),
  ]);
  source.capacity.FADL["2026-11-16"] = shiftDay(600, 500);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["over", "day", "night"]);
  assert.deepEqual(allocations.get(board[0].id), {
    status: "over", dayMin: 0, nightMin: 0, overflowMin: 950,
    reason: "Lot requires 950 min, which exceeds one full shift (Day 600 min, Night 500 min). Open OT, add MC, or move the date.",
  });
  assert.deepEqual(allocations.get(board[1].id), { status: "day", dayMin: 400, nightMin: 0, overflowMin: 0 });
  assert.deepEqual(allocations.get(board[2].id), { status: "night", dayMin: 0, nightMin: 400, overflowMin: 0 });
});

test("variable workloads keep strict Day -> Night -> Over order without jumping backward into leftover minutes", () => {
  const source = data([
    card({ id: "c1", workKey: "w1", lotNo: "LOT-1", loadMin: 633.33 }),
    card({ id: "c2", workKey: "w2", lotNo: "LOT-2", loadMin: 633.33 }),
    card({ id: "c3", workKey: "w3", lotNo: "LOT-3", loadMin: 316.67 }),
    card({ id: "c4", workKey: "w4", lotNo: "LOT-4", loadMin: 633.33 }),
    card({ id: "c5", workKey: "w5", lotNo: "LOT-5", loadMin: 316.67 }),
  ]);
  source.capacity.FADL["2026-11-16"] = shiftDay(950, 950);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["day", "night", "night", "over", "over"]);
  assert.equal(allocations.get(board[3].id)?.overflowMin, 633.33);
  assert.equal(allocations.get(board[4].id)?.overflowMin, 316.67);
});

test("asymmetric Day OT overflow locks Day without blocking Night for normal-sized lots", () => {
  const source = data([
    card({ id: "c1", workKey: "w1", lotNo: "LOT-1", loadMin: 910 }),
    card({ id: "c2", workKey: "w2", lotNo: "LOT-2", loadMin: 1000 }),
    card({ id: "c3", workKey: "w3", lotNo: "LOT-3", loadMin: 300 }),
  ]);
  source.capacity.FADL["2026-11-16"] = shiftDay(1310, 950);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["day", "over", "night"]);
});

test("closed shifts are skipped, closed days overflow, and updated capacity changes assignments", () => {
  const source = data([card(), card({ id: "second", workKey: "second", lotNo: "SECOND" })]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  source.capacity.FADL["2026-11-16"] = shiftDay(null, 950);
  source.capacity.FADL["2026-11-16"].shifts.day.open = false;
  let allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["night", "over"]);
  source.capacity.FADL["2026-11-16"] = closed;
  allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["over", "over"]);
  source.capacity.FADL["2026-11-16"] = shiftDay(1900, 0);
  source.capacity.FADL["2026-11-16"].shifts.day.otOn = true;
  allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["day", "day"]);
});

test("missing or invalid open-shift capacity never invents a shift assignment", () => {
  const source = data([card()]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  for (const invalid of [null, NaN, Infinity, -1, Number.MAX_VALUE]) {
    source.capacity.FADL["2026-11-16"] = shiftDay(950, invalid);
    const allocation = allocateBoardShifts(source, board).get(board[0].id)!;
    assert.equal(allocation.status, "unassigned");
    assert.match(allocation.reason!, /capacity/);
  }
  delete source.capacity.FADL["2026-11-16"];
  assert.equal(allocateBoardShifts(source, board).get(board[0].id)?.status, "unassigned");
});

test("a zero-workload lot is No load and never blocks the lots after it", () => {
  const source = data([
    card({ id: "first", workKey: "first", lotNo: "FIRST", loadMin: 600 }),
    card({ id: "zero", workKey: "zero", lotNo: "ZERO", loadMin: 0, loadReason: "missing_uph" }),
    card({ id: "third", workKey: "third", lotNo: "THIRD", loadMin: 300 }),
    card({ id: "fourth", workKey: "fourth", lotNo: "FOURTH", loadMin: 500 }),
  ]);
  source.capacity.FADL["2026-11-16"] = shiftDay(950, 950);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(["first", "zero", "third", "fourth"].map(id => allocations.get(id)?.status), ["day", "no_load", "day", "night"]);
  const zero = allocations.get("zero")!;
  assert.deepEqual([zero.dayMin, zero.nightMin, zero.overflowMin], [0, 0, 0]);
  assert.match(zero.reason!, /gate's own process has no UPH/);
});

test("unknown workload blocks lower priorities in that gate and date only", () => {
  const source = data([
    card({ loadMin: null }), card({ id: "second", workKey: "second", lotNo: "SECOND" }),
    card({ id: "other-date", workKey: "other-date", lotNo: "OTHER-DATE", arriveBy: "2026-11-17" }),
    card({ id: "other-gate", workKey: "other-gate", lotNo: "OTHER-GATE", gate: "FIN" }),
  ]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.equal(allocations.get(source.cards[0].id)?.status, "unassigned");
  assert.equal(allocations.get(source.cards[1].id)?.status, "unassigned");
  assert.equal(allocations.get(source.cards[2].id)?.status, "day");
  assert.equal(allocations.get(source.cards[3].id)?.status, "day");
});

test("Need WIP and missing identifiers do not reserve shift capacity; duplicate physical lots reserve once", () => {
  const source = data([
    card(), card({ id: "need", workKey: "need", lotNo: "NEED WIP", gateState: "need_wip", loadMin: 0 }),
    card({ id: "missing", workKey: "missing", lotNo: null, kind: "unidentified" }),
    card({ id: "second", workKey: "second", lotNo: "SECOND" }),
  ]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const duplicate = { ...board[0], id: "duplicate-card", sourceIds: ["duplicate-source"] };
  const allocations = allocateBoardShifts(source, [board[0], duplicate, ...board.slice(1)]);
  assert.equal(allocations.get("need")?.status, "none");
  assert.equal(allocations.get("missing")?.status, "none");
  assert.equal(allocations.get("second")?.status, "day");
  assert.deepEqual(allocations.get("duplicate-source"), allocations.get(board[0].id));
});

test("decimal minutes fit exact capacity without floating-point overflow", () => {
  const source = data(Array.from({ length: 3 }, (_, i) => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: `LOT-${i}`, loadMin: 0.1 })));
  source.capacity.FADL["2026-11-16"] = shiftDay(0.3, 0);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const allocations = allocateBoardShifts(source, board);
  assert.deepEqual(board.map(lot => allocations.get(lot.id)?.status), ["day", "day", "day"]);
});

test("move previews reapply priority and retain stable source IDs after destination merging", () => {
  const source = data([
    card({ id: "first", workKey: "first", lotNo: "FIRST" }),
    card({ id: "moving", workKey: "moving", lotNo: "MOVING", arriveBy: "2026-11-17" }),
    card({ id: "last", workKey: "last", lotNo: "LAST" }),
  ]);
  source.capacity.FADL["2026-11-16"] = shiftDay(950, 950);
  source.arrivalRows[1].proc_disp = "GATE_A";
  source.arrivalRows[1].current_gate = "GATE_A";
  const lots = source.cards.map(toLotItem);
  const projected = lots.map(lot => lot.id === "moving" ? { ...lot, plannedDate: "2026-11-16" } : lot);
  const allocations = allocateBoardShifts(source, buildBoardLots(source, projected));
  assert.equal(allocations.get("moving")?.status, "day");
  assert.equal(allocations.get("first")?.status, "night");
  assert.equal(allocations.get("last")?.status, "over");
  assert.equal(lots[1].plannedDate, "2026-11-17");

  // Two source arrivals for the same physical lot merge at the destination and share one reservation.
  source.arrivalRows[1].lot_no = "FIRST";
  lots[1].label = "FIRST";
  const merged = lots.map(lot => lot.id === "moving" ? { ...lot, plannedDate: "2026-11-16" } : lot);
  const mergedAllocations = allocateBoardShifts(source, buildBoardLots(source, merged));
  assert.equal(mergedAllocations.get("first"), mergedAllocations.get("moving"));
  assert.equal(mergedAllocations.get("last")?.status, "night");
});


test("load counts arrivals once on arrive_by, not every occupied date or release date", () => {
  const source = data([card(), card({ id: "b", workKey: "LOT|L2|2026-11-25", lotNo: "L2" })]);
  const grid = buildGrid(source, source.cards.map(toLotItem));
  const cell = cellOf(grid, "2026-11-16", "FADL");
  assert.deepEqual([cell.loadMin, cell.pct, cell.lotCount, cell.totalPcs], [1900, 100, 2, 2000]);
  assert.equal(Math.ceil(cell.totalSheets!), 167);
  assert.equal(cellOf(grid, "2026-11-17", "FADL").lotCount, 0);
  assert.deepEqual([80, 81, 90, 91].map(loadStatus), ["green", "yellow", "yellow", "red"]);
});

test("without its line plan (withMpPlan), AT-FIN's % is its lines' alone", () => {
  // The mentor's example: 2 lines a shift (1,860 a day);
  // 20 ICI lots (UPH 1,570, MP 2) and 8 EPP lots (UPH 104, no MP -> 4), 1,000 pcs each.
  const ici = Array.from({ length: 20 }, (_, i) => card({ id: `ici-${i}`, workKey: `ici-${i}`, lotNo: `ICI-${i}`, gate: "AT-FIN", processGroup: "EFPC_AUTO", loadMin: 19.11 }));
  const epp = Array.from({ length: 8 }, (_, i) => card({ id: `epp-${i}`, workKey: `epp-${i}`, lotNo: `EPP-${i}`, gate: "AT-FIN", processGroup: "EFPC_AUTO", loadMin: 144.23 }));
  const build = (manpower: number | null) => {
    const source = data([...ici, ...epp]);
    source.gates.push({ gate: "AT-FIN", group: "FPC", standardShiftMin: { day: 465, night: 465 } });
    const base = shiftDay(930, 930);
    const day = { ...base, shifts: { day: { ...base.shifts.day, manpower }, night: { ...base.shifts.night, manpower } } };
    source.capacity["AT-FIN"] = { "2026-11-16": day, "2026-11-17": day, "2026-11-18": day, "2026-11-19": day };
    source.arrivalRows = source.arrivalRows.map((row) => ({
      ...row,
      route_runtime_min: row.workKey.startsWith("ici") ? 19.11 : 144.23,
      ...(row.workKey.startsWith("ici") ? { route_mp: 2 } : {}),
    }));
    const grid = buildGrid(source, source.cards.map(toLotItem));
    return { cell: cellOf(grid, "2026-11-16", "AT-FIN"), dot: grid[0].gateStatusDots["AT-FIN"] };
  };

  for (const manpower of [6, null]) {
    const { cell, dot } = build(manpower);
    assert.deepEqual([cell.loadMin, cell.pct, dot], [1536.04, 83, "yellow"]);
  }
});

test("same Summary Gate helper produces 32 actual lots and 3 separate need items", () => {
  const source = data(Array.from({ length: 32 }, (_, i) => card({ id: `id-${i}`, lotNo: `LOT-${i}`, workKey: `work-${i}` })));
  const first = source.arrivalRows[0];
  source.arrivalRows.push({ ...first, pri: 100, due_date: "2026-12-01", workKey: "another-allocation" });
  for (let i = 0; i < 3; i++) source.arrivalRows.push({ ...first, pri: 200 + i, lot_no: "NEED WIP", gate_state: "need_wip", workKey: `need-${i}` });
  const expected = summarizeGateQuantities(source.arrivalRows);
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem), false, "EFPC_GEN"), "2026-11-16", "FADL");
  assert.deepEqual([cell.lotCount, cell.needCount], [32, 3]);
  assert.deepEqual([cell.totalPcs, cell.totalSheets], [expected.total.piece, expected.total.sheet]);
  assert.equal(cell.loadMin, 32 * 950);
  assert.equal(cell.pct, Math.round(32 * 950 / 1900 * 100));
});

test("trimmed lot identity ignores due dates, quantity is max and Need WIP variants are not actual lots", () => {
  const source = data([card()]);
  const first = source.arrivalRows[0];
  source.arrivalRows.push(
    { ...first, lot_no: " L1 ", pri: 2, due_date: "2026-12-01", qty: 2000 },
    { ...first, lot_no: " need wip ", pri: 3 },
    { ...first, lot_no: "L-NEED", gate_state: "need_wip", pri: 4 },
    { ...first, lot_no: "PASSED", gate_state: "passed", pri: 5 },
    { ...first, lot_no: null, pri: 6 },
  );
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.deepEqual([cell.lotCount, cell.needCount, cell.unidentifiedCount, cell.loadMin], [1, 2, 1, 950]);
  assert.equal(cell.totalPcs, 5000);
});

test("source rows omitted from release cards still count as arrivals without requiring lead time", () => {
  const source = data([card({ loadMin: null, leadDays: null })]);
  source.arrivalRows[0].must_out = "";
  source.arrivalRows[0].route_runtime_min = 950;
  source.cards = [];
  const cell = cellOf(buildGrid(source, []), "2026-11-16", "FADL");
  assert.deepEqual([cell.lotCount, cell.loadMin, cell.missingPlanning, cell.pct], [1, 950, 0, 50]);
});

test("overdue releases clamped to today do not pull historical arrivals into today", () => {
  const source = data([card({ arriveBy: "2026-11-10", mustOut: "2026-11-12", baseDate: "2026-11-10", plannedDate: "2026-11-10", overdue: true })]);
  assert.equal(cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL").lotCount, 0);
});

test("process filter applies to both arrivals and load; FULL products at SMT gates match SMT and unknown FPC groups appear only in ALL", () => {
  const source = data([
    card(),
    card({ id: "smt-full-gen", workKey: "smt-full-gen", gate: "MMOT", lotNo: "FULL-GEN", processGroup: "EFPC_GEN" }),
    card({ id: "smt-full-auto", workKey: "smt-full-auto", gate: "MMOT", lotNo: "FULL-AUTO", processGroup: "EFPC_AUTO" }),
    card({ id: "smt-only", workKey: "smt-only", gate: "MMOT", lotNo: "SMT-ONLY", processGroup: "SMT" }),
  ]);
  const first = source.arrivalRows[0];
  source.arrivalRows.push(
    { ...first, lot_no: "AUTO", process_group: "EFPC_AUTO" },
    { ...first, lot_no: "UNKNOWN", process_group: null },
  );
  const lots = source.cards.map(toLotItem);
  for (const [category, fadlCount, mmotCount] of [
    ["EFPC_GEN", 1, 0],
    ["EFPC_AUTO", 1, 0],
    ["SMT", 0, 3],
    ["ALL", 3, 3],
  ] as const) {
    const grid = buildGrid(source, lots, false, category);
    const fadl = cellOf(grid, "2026-11-16", "FADL");
    const mmot = cellOf(grid, "2026-11-16", "MMOT");
    assert.deepEqual([fadl.lotCount, fadl.loadMin], [fadlCount, fadlCount * 950]);
    assert.deepEqual([mmot.lotCount, mmot.loadMin], [mmotCount, mmotCount * 950]);
  }
  assert.deepEqual(buildBoardLots(source, lots, "SMT").map((lot) => lot.label).sort(), ["FULL-AUTO", "FULL-GEN", "SMT-ONLY"]);
  assert.deepEqual(buildBoardLots(source, lots, "EFPC_GEN").map((lot) => lot.label), ["L1"]);
});

test("calculateKpis scopes overload, late and moved counts to the selected category and visible gates", () => {
  const source = data([
    card({ id: "gen-fadl", workKey: "gen-fadl", gate: "FADL", lotNo: "L1", processGroup: "EFPC_GEN", plannedDate: "2026-11-17", mustOut: "2026-11-25" }),
    card({ id: "full-mmot-1", workKey: "full-mmot-1", gate: "MMOT", lotNo: "L2", processGroup: "EFPC_GEN", plannedDate: "2026-11-18", mustOut: "2026-11-17" }),
    card({ id: "full-mmot-2", workKey: "full-mmot-2", gate: "MMOT", lotNo: "L3", processGroup: "EFPC_GEN", plannedDate: "2026-11-18", mustOut: "2026-11-25" }),
  ]);
  source.capacity.MMOT["2026-11-18"] = open(950);
  source.capacity.FADL["2026-11-17"] = open(1900);
  const lots = source.cards.map(toLotItem);
  const fpcGates = source.gates.filter((g) => g.group === "FPC");
  const smtGates = source.gates.filter((g) => g.group === "SMT");

  // EFPC_GEN must only count FADL (1 moved, 0 overload, 0 late) and ignore MMOT's FULL overload/late cards.
  const genGrid = buildGrid(source, lots, false, "EFPC_GEN");
  const genReq = buildGrid(source, lots, true, "EFPC_GEN");
  const genKpis = calculateKpis(genGrid, genReq, lots, source, { category: "EFPC_GEN", visibleGates: fpcGates });
  assert.equal(genKpis.totalCount, 1);
  assert.equal(genKpis.movedCount, 1);
  assert.equal(genKpis.overloadCells, 0);
  assert.equal(genKpis.lateCards, 0);

  // SMT must count both FULL lots on MMOT (2 moved, 1 overloaded cell at 200%, 1 late card).
  const smtGrid = buildGrid(source, lots, false, "SMT");
  const smtReq = buildGrid(source, lots, true, "SMT");
  const smtKpis = calculateKpis(smtGrid, smtReq, lots, source, { category: "SMT", visibleGates: smtGates });
  assert.equal(smtKpis.totalCount, 2);
  assert.equal(smtKpis.movedCount, 2);
  assert.equal(smtKpis.overloadCells, 1);
  assert.equal(smtKpis.lateCards, 1);

  // The Save dialog adds up the chosen gates only, by the same rules.
  const checks = planCheckByGate(buildGrid(source, lots, false, "ALL"), lots, source);
  assert.deepEqual(checks.get("FADL"), { moved: 1, late: 0, overloadedDays: [] });
  assert.deepEqual(checks.get("MMOT"), { moved: 2, late: 1, overloadedDays: ["18/11"] });
  assert.equal(checks.has("FVAC"), false);
});

test("Need WIP quantities match Summary Gate and exclude Need WIP from load", () => {
  const source = data([card({ lotNo: "NEED WIP", kind: "need", gateState: "need_wip", loadMin: 600 })]);
  source.arrivalRows[0].route_runtime_min = 600;
  source.arrivalRows.push({ ...source.arrivalRows[0] });
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.deepEqual([cell.lotCount, cell.needCount, cell.loadMin, cell.pct, cell.totalPcs], [0, 1, 0, 0, 1000]);
});

test("missing or conflicting conversion factors stay unknown without losing the physical lot", () => {
  const source = data([card()]);
  source.arrivalRows.push({ ...source.arrivalRows[0], pcs_per_sheet: 20 });
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.deepEqual([cell.totalSheets, cell.lotCount, cell.loadMin], [null, 1, 950]);
  source.arrivalRows[0].qty = null;
  assert.equal(cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL").totalPcs, null);
});

test("missing and invalid arrival dates are excluded without inventing today's date", () => {
  const source = data([card()]);
  for (const arrive_by of [null, "", "2026-02-30", "not-a-date"]) {
    source.arrivalRows[0].arrive_by = arrive_by;
    assert.equal(buildGrid(source, source.cards.map(toLotItem)).reduce((sum, day) => sum + day.gates.FADL.lotCount, 0), 0);
  }
});

test("moving arrivals uses the target date directly, previews the selected group and leaves Required unchanged", () => {
  const source = data([card(), card({ id: "fin", gate: "FIN" }), card({ id: "auto", lotNo: "AUTO", workKey: "auto", processGroup: "EFPC_AUTO" })]);
  const lots = source.cards.map(toLotItem);
  const before = buildGrid(source, lots, false, "EFPC_GEN");
  const { previewGrid, impactRows } = computeMovePreview(source, before, lots, [lots[0]], "2026-11-18", "EFPC_GEN");
  assert.equal(cellOf(previewGrid, "2026-11-16", "FADL").previewPct, 0);
  assert.equal(cellOf(previewGrid, "2026-11-18", "FADL").previewPct, 36);
  assert.equal(cellOf(previewGrid, "2026-11-18", "FADL").lotCount, 1);
  assert.equal(cellOf(previewGrid, "2026-11-16", "FIN").pct, 100);
  assert.deepEqual(impactRows.map(row => [row.date, row.beforePct, row.afterPct]), [["2026-11-16", 50, 0], ["2026-11-18", 0, 36]]);
  const moved = lots.map(lot => lot.id === lots[0].id ? { ...lot, plannedDate: "2026-11-18" } : lot);
  assert.equal(cellOf(buildGrid(source, moved, true, "EFPC_GEN"), "2026-11-16", "FADL").lotCount, 1);
  assert.equal(plannedArrivalDate(lots[0].arriveBy, moved[0]), "2026-11-18");
});

test("removing one allocation does not subtract a physical lot still represented by another", () => {
  const source = data([card()]);
  source.arrivalRows.push({ ...source.arrivalRows[0], workKey: "other-due-date", due_date: "2026-12-01", route_runtime_min: 950 });
  source.arrivalRows = source.arrivalRows.filter(row => row.workKey !== source.cards[0].workKey);
  assert.equal(cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL").loadMin, 950);
});

test("a physical lot can appear on separate arrival dates exactly as in Summary Gate", () => {
  const source = data([card()]);
  source.arrivalRows.push({ ...source.arrivalRows[0], workKey: "another-arrival", arrive_by: "2026-11-17" });
  const grid = buildGrid(source, source.cards.map(toLotItem));
  assert.deepEqual([cellOf(grid, "2026-11-16", "FADL").lotCount, cellOf(grid, "2026-11-17", "FADL").lotCount], [1, 1]);
});

test("an arrival remains visible when its release is outside the displayed period", () => {
  const source = data([card({ mustOut: "2026-11-23", leadDays: 6 })]);
  const grid = buildGrid(source, source.cards.map(toLotItem));
  assert.equal(cellOf(grid, "2026-11-16", "FADL").lotCount, 1);
  assert.equal(cellOf(grid, "2026-11-17", "FADL").lotCount, 0);
});

test("agreed Max Target examples use only actual arrivals and keep demand fixed when capacity changes", () => {
  const scenarios = [
    { count: 6, day: 3800, night: 3800, pct: 75 },
    { count: 9, day: 3800, night: 3800, pct: 113 },
    { count: 6, day: 3800, night: 2850, pct: 86 },
    { count: 6, day: 5240, night: 3800, pct: 63 },
    { count: 6, day: 5240, night: 5240, pct: 54 },
    { count: 9, day: 5240, night: 5240, pct: 82 },
    { count: 6, day: 3800, night: 0, pct: 150 },
  ];
  for (const scenario of scenarios) {
    const source = data(Array.from({ length: scenario.count }, (_, i) => card({ id: `lot-${i}`, lotNo: `LOT-${i}`, workKey: `work-${i}`, qty: i === 0 ? 1 : 100000 })));
    source.capacity.FADL["2026-11-16"] = {
      off: false, hasOt: scenario.day > 3800, capacityMin: scenario.day + scenario.night,
      shifts: { day: { open: true, otOn: scenario.day > 3800, capacityMin: scenario.day }, night: { open: scenario.night > 0, otOn: scenario.night > 3800, capacityMin: scenario.night } },
    };
    const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
    assert.equal(cell.pct, scenario.pct);
    assert.equal(cell.loadMin, scenario.count * 950);
    assert.deepEqual(cell.shiftLoadMin, { day: scenario.count * 475, night: scenario.count * 475 });
  }
});

test("runtime load uses route_runtime_min even when release cards are empty", () => {
  const source = data([card()]);
  source.arrivalRows[0].route_runtime_min = 600;
  source.gates[0].standardShiftMin.night = 420;
  const cell = cellOf(buildGrid(source, []), "2026-11-16", "FADL");
  assert.equal(cell.loadMin, 600);
  assert.equal(cell.lotCount, 1);
});

test("missing runtime_min preserves lot counts and counts 0 min load", () => {
  const source = data([card({ loadMin: 0 })]);
  source.arrivalRows[0].route_runtime_min = null;
  const cell = cellOf(buildGrid(source, source.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.deepEqual([cell.lotCount, cell.loadMin, cellPct(cell)], [1, 0, 0]);
});

test("missing MC and closed days never display zero percent as free capacity", () => {
  const source = data([card({ gate: "MMOT" }), card({ arriveBy: "2026-11-19" })]);
  const grid = buildGrid(source, source.cards.map(toLotItem));
  const unset = cellOf(grid, "2026-11-16", "MMOT");
  assert.deepEqual([unset.configured, unset.lotCount, cellPct(unset)], [false, 1, null]);
  const off = cellOf(grid, "2026-11-19", "FADL");
  assert.deepEqual([off.off, off.lotCount, cellPct(off)], [true, 1, null]);
});

test("opening OT on a closed arrival day changes capacity only", () => {
  const source = data([card({ arriveBy: "2026-11-19" })]);
  const lots = source.cards.map(toLotItem);
  const before = cellOf(buildGrid(source, lots), "2026-11-19", "FADL");
  assert.equal(before.loadMin, 950);
  assert.equal(cellPct(before), null);
  source.capacity.FADL["2026-11-19"] = open(1310, true);
  const after = cellOf(buildGrid(source, lots), "2026-11-19", "FADL");
  assert.equal(after.loadMin, before.loadMin);
  assert.equal(after.pct, 73);
});

test("zero capacity with arrivals is unavailable and counts as an overloaded gate-day", () => {
  const source = data([card()]);
  source.capacity.FADL["2026-11-16"] = open(0);
  const lots = source.cards.map(toLotItem);
  const grid = buildGrid(source, lots);
  assert.equal(cellPct(cellOf(grid, "2026-11-16", "FADL")), null);
  assert.equal(calculateKpis(grid, grid, lots, source).overloadCells, 1);
});

test("shift capacity: 465 min per machine on both shifts after the fixed 10 minutes, OT on top, empty MC defaults to 1 MC", () => {
  const shift: ShiftConfig = {
    enabled: true, mcLines: 2, manpower: null, minPerShift: 540, otEnabled: false, otMinutes: 150,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1, specialDays: {},
  };
  assert.deepEqual(SHIFT_FIXED_MIN, { day: 10, night: 10 });
  assert.equal(shiftMinutesPerMachine(shift, "night"), 465);
  assert.equal(shiftMinutesPerMachine(shift, "day"), 465);
  assert.equal(shiftCapacityMin(shift, "night", "FVAC"), 930);
  assert.equal(shiftCapacityMin(shift, "day", "FVAC"), 930);
  // 2 MC × (465 + 150 OT).
  assert.equal(shiftCapacityMin(shift, "night", "FVAC", true), 1230);
  assert.equal(shiftCapacityMin(shift, "day", "FVAC", true), 1230);
  assert.equal(shiftCapacityMin({ ...shift, mcLines: null }, "day", "FVAC"), 465);
  assert.equal(shiftCapacityMin(shift, "day", "FVAC", false, 5), 2325);
  assert.equal(shiftCapacityMin({ ...shift, enabled: false }, "day", "FVAC"), 0);
});

test("FADL and AT-FADL multiply MC by manpower, as the backend does; other gates ignore manpower", () => {
  const shift: ShiftConfig = {
    enabled: true, mcLines: 5, manpower: 4, minPerShift: 540, otEnabled: false, otMinutes: 150,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1, specialDays: {},
  };
  assert.deepEqual([...MANPOWER_GATES], ["FADL", "AT-FADL"]);
  assert.equal(shiftCapacityMin(shift, "day", "FADL"), 9300);
  // AT-FADL: 4 lines × 3 man (Man / Line) × 465.
  assert.equal(shiftCapacityMin({ ...shift, mcLines: 4, manpower: 3 }, "day", "AT-FADL"), 5580);
  // AT-FIN: its lines × 445 (610 with OT), as the backend's capacityMin; its people are never turned into minutes.
  assert.equal(shiftCapacityMin({ ...shift, mcLines: 2, manpower: 24 }, "day", "AT-FIN"), 890);
  assert.equal(shiftCapacityMin({ ...shift, mcLines: 2, manpower: 24, otEnabled: true }, "day", "AT-FIN"), 1220);
  assert.equal(shiftCapacityMin({ ...shift, mcLines: 2, manpower: null }, "day", "AT-FIN"), 890);
  assert.equal(shiftCapacityMin({ ...shift, mcLines: 0, manpower: 24 }, "day", "AT-FIN"), 0);
  assert.equal(shiftCapacityMin(shift, "night", "FADL"), 9300);
  // A Daily MC replaces MC, not manpower.
  assert.equal(shiftCapacityMin(shift, "day", "FADL", false, 2), 2 * 4 * 465);
  assert.equal(shiftCapacityMin({ ...shift, manpower: null }, "day", "FADL"), 2325);
  for (const gate of ["NON-FADL", "FVAC", "MMOT"]) assert.equal(shiftCapacityMin(shift, "day", gate), 2325, gate);
});

test("the FIN gates count manpower instead of MC, as the backend does", () => {
  const shift: ShiftConfig = {
    enabled: true, mcLines: 9, manpower: 3, minPerShift: 540, otEnabled: false, otMinutes: 150,
    break1: true, break1Min: 10, break2: true, break2Min: 10, lunch: true, lunchMin: 45, efficiency: 1, specialDays: {},
  };
  assert.deepEqual([...MANPOWER_ONLY_GATES], ["FIN", "NON-FIN", "MFIN"]);
  for (const gate of MANPOWER_ONLY_GATES) {
    assert.equal(shiftCapacityMin(shift, "day", gate), 3 * 465, gate);
    // A Daily MC does not change it.
    assert.equal(shiftCapacityMin(shift, "day", gate, false, 2), 3 * 465, gate);
  }
  assert.equal(shiftCapacityMin({ ...shift, manpower: null, mcLines: null }, "day", "FIN"), 465);
});



const priorityData = (rows: Partial<GateArrivalRow>[]) => {
  const source = data(rows.map((_, index) => card({ id: `card-${index}`, workKey: `work-${index}`, lotNo: `LOT-${index}` })));
  source.arrivalRows = source.arrivalRows.map((row, index) => ({
    ...row, pri: index + 1, proc_disp: "PROCESS_A", current_gate: "GATE_A", ...rows[index],
  }));
  return source;
};

test("board prioritizes gate state, then process matches, then remaining processes descending", () => {
  const source = priorityData([
    { gate_state: "in_gate", rem_proc_in_gate: 99 },
    { proc_disp: "GATE_A", gate_state: "coming", rem_proc_in_gate: 100 },
    { proc_disp: "GATE_A", gate_state: "in_gate", rem_proc_in_gate: 3 },
    { proc_disp: "GATE_A", gate_state: "in_gate", rem_proc_in_gate: 8, pri: 99 },
    { proc_disp: "GATE_A", gate_state: "need_wip", rem_proc_in_gate: 200 },
    { gate_state: "coming", rem_proc_in_gate: 999 },
    { gate_state: "need_wip", rem_proc_in_gate: 999 },
    { proc_disp: "GATE_A", gate_state: "unknown", rem_proc_in_gate: 999 },
  ]);
  const before = structuredClone(source);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  assert.deepEqual(board.map(lot => lot.label), ["LOT-3", "LOT-2", "LOT-0", "LOT-1", "LOT-5", "LOT-4", "LOT-6", "LOT-7"]);
  assert.deepEqual(source, before);
});

test("process matching trims spaces and ignores case without matching blanks or partial names", () => {
  const source = priorityData([
    { proc_disp: "  ", current_gate: "" },
    { proc_disp: " gate_a ", current_gate: "GATE_A " },
    { proc_disp: null, current_gate: null },
    { proc_disp: "GATE_A_EXTRA" },
  ]);
  assert.deepEqual(buildBoardLots(source, source.cards.map(toLotItem)).map(lot => lot.label), ["LOT-1", "LOT-0", "LOT-2", "LOT-3"]);
});

test("remaining processes sort descending with zero ahead of missing and invalid values", () => {
  const source = priorityData([
    { rem_proc_in_gate: 2 }, { rem_proc_in_gate: 9 }, { rem_proc_in_gate: 0 },
    { rem_proc_in_gate: null }, {}, { rem_proc_in_gate: NaN },
    { rem_proc_in_gate: Infinity }, { rem_proc_in_gate: -1 },
  ]);
  assert.deepEqual(buildBoardLots(source, source.cards.map(toLotItem)).map(lot => lot.label), ["LOT-1", "LOT-0", "LOT-2", "LOT-3", "LOT-4", "LOT-5", "LOT-6", "LOT-7"]);
});

test("equal board priorities use source PRI and deterministic ties regardless of arrival order", () => {
  const source = priorityData([
    { rem_proc_in_gate: 5, pri: 9 }, { rem_proc_in_gate: 5, pri: 2 },
    { rem_proc_in_gate: 5, pri: NaN }, { rem_proc_in_gate: 5, pri: 2 },
  ]);
  const expected = ["LOT-1", "LOT-3", "LOT-0", "LOT-2"];
  assert.deepEqual(buildBoardLots(source, source.cards.map(toLotItem)).map(lot => lot.label), expected);
  source.arrivalRows.reverse();
  assert.deepEqual(buildBoardLots(source, source.cards.map(toLotItem)).map(lot => lot.label), expected);
});

test("merged cards use one allocation's best priority without mixing fields or adding duplicates", () => {
  const source = priorityData([
    { proc_disp: "GATE_A", gate_state: "coming", rem_proc_in_gate: 2 },
    { proc_disp: "GATE_A", gate_state: "coming", rem_proc_in_gate: 3 },
    { gate_state: "in_gate", rem_proc_in_gate: 99 },
  ]);
  const first = source.arrivalRows[0];
  source.arrivalRows.push(
    { ...first, pri: 4, proc_disp: "PROCESS_A", gate_state: "in_gate", rem_proc_in_gate: 50 },
    { ...first, pri: 5 },
  );
  const lots = source.cards.map(toLotItem);
  const gridBefore = buildGrid(source, lots);
  let board = buildBoardLots(source, lots);
  assert.deepEqual(board.map(lot => lot.label), ["LOT-2", "LOT-0", "LOT-1"]);
  assert.equal(board.find(lot => lot.label === "LOT-0")?.allocations?.length, 3);
  assert.deepEqual(boardCounts(board), { lots: 3, need: 0, unidentified: 0 });
  // A better allocation must win even when it is not the first or the display representative.
  source.arrivalRows.push({ ...first, pri: 6, gate_state: "in_gate", rem_proc_in_gate: 4 });
  board = buildBoardLots(source, lots);
  assert.deepEqual(board.map(lot => lot.label), ["LOT-0", "LOT-2", "LOT-1"]);
  assert.deepEqual(buildGrid(source, lots), gridBefore);
});

test("board recalculates current state after coming becomes in_gate while keeping dates primary", () => {
  const source = priorityData([
    { gate_state: "coming", rem_proc_in_gate: 9 },
    { gate_state: "in_gate", rem_proc_in_gate: 2 },
    { proc_disp: "GATE_A", gate_state: "in_gate", rem_proc_in_gate: 99 },
  ]);
  const lots = source.cards.map(toLotItem);
  lots[2].plannedDate = "2026-11-17";
  assert.deepEqual(buildBoardLots(source, lots).map(lot => lot.label), ["LOT-1", "LOT-0", "LOT-2"]);
  source.arrivalRows[0].gate_state = "in_gate";
  assert.deepEqual(buildBoardLots(source, lots).map(lot => lot.label), ["LOT-0", "LOT-1", "LOT-2"]);
});

test("locked board keeps unchanged in_gate and coming order while placing newly promoted in_gate lots right after unchanged in_gate", () => {
  const source = priorityData([
    { lot_no: "LOT-B", gate_state: "in_gate", saved_gate_state: "in_gate", current_gate: "FADL", proc_disp: "FADL", saved_current_gate: "FADL", saved_proc_disp: "FADL", rem_proc_in_gate: 1, saved_rem_proc_in_gate: 10, pri: 2, saved_pri: 2 },
    { lot_no: "LOT-A", gate_state: "in_gate", saved_gate_state: "in_gate", current_gate: "FADL", proc_disp: "FADL", saved_current_gate: "FADL", saved_proc_disp: "FADL", rem_proc_in_gate: 5, saved_rem_proc_in_gate: 5, pri: 1, saved_pri: 1 },
    { lot_no: "LOT-C", gate_state: "coming", saved_gate_state: "coming", rem_proc_in_gate: 1, saved_rem_proc_in_gate: 1, pri: 99, saved_pri: 1 },
    { lot_no: "LOT-D", gate_state: "in_gate", saved_gate_state: "coming", current_gate: "FADL", proc_disp: "OTHER", rem_proc_in_gate: 20, pri: 4 },
    { lot_no: "LOT-E", gate_state: "coming", saved_gate_state: "coming", rem_proc_in_gate: 1, saved_rem_proc_in_gate: 1, pri: 1, saved_pri: 2 },
    { lot_no: "LOT-F", gate_state: "in_gate", saved_gate_state: "coming", current_gate: "FADL", proc_disp: "FADL", rem_proc_in_gate: 30, pri: 6 },
  ]);
  source.cards = source.cards.map((item, index) => ({ ...item, lotNo: `LOT-${"BADCFE"[index]}`, ...(index === 0 ? { lotNo: "LOT-B" } : {}) }));
  source.cards[0].lotNo = "LOT-B";
  source.cards[1].lotNo = "LOT-A";
  source.cards[2].lotNo = "LOT-C";
  source.cards[3].lotNo = "LOT-D";
  source.cards[4].lotNo = "LOT-E";
  source.cards[5].lotNo = "LOT-F";
  const lots = source.cards.map(toLotItem);

  // Without explicit boardCardOrder: unchanged in_gate (LOT-B -> LOT-A by saved priority)
  // -> promoted in_gate (LOT-F -> LOT-D by live priority) -> unchanged coming (LOT-C -> LOT-E by saved priority).
  const autoOrdered = buildBoardLots(source, lots);
  assert.deepEqual(autoOrdered.map(lot => lot.label), ["LOT-B", "LOT-A", "LOT-F", "LOT-D", "LOT-C", "LOT-E"]);
  assert.equal(autoOrdered.find(lot => lot.label === "LOT-F")?.promotedToInGate, true);
  assert.equal(autoOrdered.find(lot => lot.label === "LOT-B")?.promotedToInGate, false);

  // With explicit boardCardOrder saving LOT-A before LOT-B and LOT-E before LOT-C:
  const cardId = (label: string) => JSON.stringify(["FADL", "2026-11-16", "lot", label]);
  const savedOrder = readBoardCardOrder([{
    gate: "FADL",
    date: "2026-11-16",
    cardIds: [cardId("LOT-A"), cardId("LOT-B"), cardId("LOT-E"), cardId("LOT-D"), cardId("LOT-C"), cardId("LOT-F")],
  }]);
  const ordered = applyBoardCardOrder(autoOrdered, savedOrder);
  assert.deepEqual(ordered.map(lot => lot.label), ["LOT-A", "LOT-B", "LOT-F", "LOT-D", "LOT-E", "LOT-C"]);

  // Dragging a promoted card manually still takes effect and serializes both promoted and reordered groups.
  const dragged = reorderBoardCards(autoOrdered, savedOrder, [cardId("LOT-F")], cardId("LOT-A"), "before");
  assert.deepEqual(applyBoardCardOrder(autoOrdered, dragged).map(lot => lot.label), ["LOT-F", "LOT-A", "LOT-B", "LOT-D", "LOT-E", "LOT-C"]);
  assert.deepEqual(serializeBoardCardOrder(autoOrdered, new Map(), source.today)[0]?.cardIds, [
    cardId("LOT-B"), cardId("LOT-A"), cardId("LOT-F"), cardId("LOT-D"), cardId("LOT-C"), cardId("LOT-E"),
  ]);

  // Cloned / JSON-restored draft orders (losing WeakSet identity) still keep manual reorders when manualOrderKeys is provided.
  const dayKey = JSON.stringify(["FADL", "2026-11-16"]);
  const clonedDraftOrder = new Map([[dayKey, [...(dragged.get(dayKey) ?? [])]]]);
  const manualKeys = new Set([dayKey]);
  assert.deepEqual(
    applyBoardCardOrder(autoOrdered, clonedDraftOrder, manualKeys).map(lot => lot.label),
    ["LOT-F", "LOT-A", "LOT-B", "LOT-D", "LOT-E", "LOT-C"]
  );
  assert.deepEqual(
    serializeBoardCardOrder(autoOrdered, clonedDraftOrder, source.today, undefined, manualKeys)[0]?.cardIds,
    [cardId("LOT-F"), cardId("LOT-A"), cardId("LOT-B"), cardId("LOT-D"), cardId("LOT-E"), cardId("LOT-C")]
  );
  const draftSummary = summarizeGateDrafts(
    lots,
    autoOrdered,
    savedOrder,
    clonedDraftOrder,
    clonedDraftOrder.keys(),
    ["FADL"]
  );
  assert.equal(draftSummary.length, 1);
  assert.equal(draftSummary[0].reorderedDays, 1);
});

test("Option 1 promotion ignores passedGate lots, inserts unranked in_gate ahead of coming, and preserves intentionally saved below-coming in_gate lots", () => {
  const source = priorityData([
    // P1 & P2 passed FVAC/FADL (passed_gate: true, still carrying gate_state: "in_gate" from baseline)
    { lot_no: "LOT-P1", gate_state: "in_gate", saved_gate_state: "in_gate", passed_gate: true, pri: 1, saved_pri: 1 },
    { lot_no: "LOT-SOA1", gate_state: "coming", saved_gate_state: "coming", pri: 2, saved_pri: 2 },
    { lot_no: "LOT-SOA2", gate_state: "coming", saved_gate_state: "coming", pri: 3, saved_pri: 3 },
    { lot_no: "LOT-P2", gate_state: "in_gate", saved_gate_state: "in_gate", passed_gate: true, pri: 4, saved_pri: 4 },
    // Promoted from coming -> in_gate
    { lot_no: "LOT-NKG", gate_state: "in_gate", saved_gate_state: "coming", current_gate: "FADL", proc_disp: "FADL", rem_proc_in_gate: 10, pri: 5 },
    { lot_no: "LOT-SYG", gate_state: "in_gate", saved_gate_state: "coming", current_gate: "FADL", proc_disp: "OTHER", rem_proc_in_gate: 5, pri: 6 },
    // Intentionally saved in_gate placed below coming
    { lot_no: "LOT-HOLD", gate_state: "in_gate", saved_gate_state: "in_gate", pri: 7, saved_pri: 7 },
    // Newly pulled via Update Lots (no saved_gate_state, not in savedOrder): one in_gate, one coming
    { lot_no: "LOT-NEW-IG", gate_state: "in_gate", current_gate: "FADL", proc_disp: "FADL", rem_proc_in_gate: 20, pri: 1 },
    { lot_no: "LOT-NEW-C", gate_state: "coming", pri: 99 },
  ]);
  const names = ["LOT-P1", "LOT-SOA1", "LOT-SOA2", "LOT-P2", "LOT-NKG", "LOT-SYG", "LOT-HOLD", "LOT-NEW-IG", "LOT-NEW-C"];
  source.cards.forEach((c, idx) => {
    c.lotNo = names[idx];
    if (names[idx] === "LOT-P1" || names[idx] === "LOT-P2") c.passedGate = true;
  });
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  const cardId = (label: string) => JSON.stringify(["FADL", "2026-11-16", "lot", label]);

  // Saved order has P2 (passed, gateState="in_gate") and LOT-HOLD (saved in_gate) below SOA1/SOA2 (coming).
  const savedOrder = readBoardCardOrder([{
    gate: "FADL",
    date: "2026-11-16",
    cardIds: [
      cardId("LOT-P1"),
      cardId("LOT-SOA1"),
      cardId("LOT-SOA2"),
      cardId("LOT-P2"),
      cardId("LOT-NKG"),
      cardId("LOT-SYG"),
      cardId("LOT-HOLD"),
    ],
  }]);

  const ordered = applyBoardCardOrder(board, savedOrder);
  const activeLabels = ordered.filter((lot) => !lot.passedGate).map((lot) => lot.label);
  // Active order: unranked NEW-IG + promoted NKG/SYG jump above SOA1/SOA2 (ignoring P2 and LOT-HOLD);
  // LOT-HOLD stays where the planner saved it below SOA2; unranked coming NEW-C stays at the end.
  assert.deepEqual(activeLabels, ["LOT-NEW-IG", "LOT-NKG", "LOT-SYG", "LOT-SOA1", "LOT-SOA2", "LOT-HOLD", "LOT-NEW-C"]);

  // When no lot changed status and no unranked in_gate lot exists, LOT-HOLD stays below SOA1/SOA2 untouched.
  const staticBoard = board.filter((lot) => ["LOT-P1", "LOT-SOA1", "LOT-SOA2", "LOT-P2", "LOT-HOLD"].includes(lot.label));
  const staticOrdered = applyBoardCardOrder(staticBoard, savedOrder);
  assert.deepEqual(
    staticOrdered.filter((lot) => !lot.passedGate).map((lot) => lot.label),
    ["LOT-SOA1", "LOT-SOA2", "LOT-HOLD"]
  );
});

test("board and grid show the same 32 actual lots and 3 need cards with allocation details retained", () => {
  const cards = Array.from({ length: 32 }, (_, i) => card({ id: `actual-${i}`, lotNo: `LOT-${i}`, workKey: `actual-${i}` }));
  cards.push(...Array.from({ length: 3 }, (_, i) => card({ id: `need-${i}`, lotNo: "NEED WIP", gateState: "need_wip", workKey: `need-${i}`, loadMin: 0 })));
  const source = data(cards);
  source.arrivalRows.push({ ...source.arrivalRows[0], due_date: "2026-12-01", qty: 2000 });
  const lots = cards.map(toLotItem);
  const board = buildBoardLots(source, lots, "EFPC_GEN");
  const cell = cellOf(buildGrid(source, lots, false, "EFPC_GEN"), "2026-11-16", "FADL");
  assert.deepEqual(boardCounts(board), { lots: 32, need: 3, unidentified: 0 });
  assert.deepEqual([cell.lotCount, cell.needCount], [32, 3]);
  const first = board.find(lot => lot.label === "LOT-0")!;
  assert.equal(first.allocations?.length, 2);
  assert.equal(first.qty, 2000);
  assert.equal(board.filter(lot => lot.kind === "need").reduce((sum, lot) => sum + (lot.loadMin ?? 0), 0), 0);
});

test("merging the same lot on one arrival date creates one card and dragging it moves all source allocations", () => {
  const source = data([card({ id: "first", workKey: "first" }), card({ id: "second", workKey: "second", arriveBy: "2026-11-17", plannedDate: "2026-11-16" })]);
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  assert.equal(board.length, 1);
  assert.equal(board[0].allocations?.length, 2);
  assert.deepEqual(new Set(board[0].sourceIds), new Set(["first", "second"]));
  assert.equal(expandBoardLots(lots, board).length, 2);
  const before = buildGrid(source, lots);
  assert.equal(cellOf(before, "2026-11-16", "FADL").loadMin, 950);
  const { previewGrid } = computeMovePreview(source, before, lots, board, "2026-11-18");
  assert.deepEqual([cellOf(previewGrid, "2026-11-16", "FADL").lotCount, cellOf(previewGrid, "2026-11-18", "FADL").lotCount], [0, 1]);
  const members = new Set(expandBoardLots(lots, board).map(lot => lot.id));
  const moved = lots.map(lot => members.has(lot.id) ? { ...lot, plannedDate: "2026-11-18" } : lot);
  assert.equal(buildBoardLots(source, moved)[0].plannedDate, "2026-11-18");
  const required = buildGrid(source, moved, true);
  assert.deepEqual([cellOf(required, "2026-11-16", "FADL").lotCount, cellOf(required, "2026-11-17", "FADL").lotCount], [1, 1]);
});

test("board category filters, closed-day arrivals and unknown lot identifiers agree with grid totals", () => {
  const source = data([
    card({ id: "gen", workKey: "gen", arriveBy: "2026-11-19" }),
    card({ id: "auto", workKey: "auto", lotNo: "AUTO", processGroup: "EFPC_AUTO", arriveBy: "2026-11-19" }),
    card({ id: "unknown", workKey: "unknown", lotNo: null, kind: "unidentified", arriveBy: "2026-11-19" }),
  ]);
  const lots = source.cards.map(toLotItem);
  for (const category of ["ALL", "EFPC_GEN", "EFPC_AUTO", "SMT"] as const) {
    const counts = boardCounts(buildBoardLots(source, lots, category));
    const cell = cellOf(buildGrid(source, lots, false, category), "2026-11-19", "FADL");
    assert.deepEqual([counts.lots, counts.need, counts.unidentified], [cell.lotCount, cell.needCount, cell.unidentifiedCount]);
  }
});

test("historical arrivals retain their dates on the board instead of being clamped to today", () => {
  const source = data([card({ arriveBy: "2026-11-10", mustOut: "2026-11-12" })]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  assert.equal(board[0].plannedDate, "2026-11-10");
  assert.equal(board.filter(lot => lot.plannedDate === source.today).length, 0);
});

test("arrival duration runs forward through working days and does not depend on OT", () => {
  const source = data([card({ arriveBy: "2026-11-21", leadDays: 2 })]);
  const lot = toLotItem(source.cards[0]);
  assert.deepEqual(occupancyWindow(source, lot)?.dates, ["2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"]);
  source.capacity.FADL["2026-11-21"] = open(1310, true);
  assert.equal(occupancyWindow(source, lot)?.endDate, "2026-11-24");
  assert.equal(occupancyWindow(source, { ...lot, leadDays: 30 }), null);
});

test("arrival warnings compare projected completion and every allocation with neighboring planned gates", () => {
  const source = data([card(), card({ id: "next", workKey: "next", gate: "FIN", arriveBy: "2026-11-19", mustOut: "2026-11-20" })]);
  const rows = source.arrivalRows;
  rows[0].prev_gate = "FVAC";
  rows[0].prev_must_out = "2026-11-14";
  rows[0].next_gate = "FIN";
  rows[0].next_arrive_by = "2026-11-19";
  rows[1].pri = rows[0].pri;
  rows[1].next_gate = "";
  const lots = source.cards.map((item, index) => ({ ...toLotItem(item), allocations: [rows[index]] }));
  assert.equal(moveWarning(lots[0], "2026-11-16", plannedDateIndex(lots, source), source), "none");
  assert.equal(moveWarning(lots[0], "2026-11-17", plannedDateIndex(lots, source), source), "late");
  assert.equal(moveWarning(lots[0], "2026-11-18", plannedDateIndex(lots, source), source), "order");
  // Coming lot pulled earlier than previous gate -> "early" (yellow); once In gate -> "none" (green).
  assert.equal(moveWarning({ ...lots[0], gateState: "coming" }, "2026-11-13", plannedDateIndex(lots, source), source), "early");
  assert.equal(moveWarning({ ...lots[0], gateState: "in_gate" }, "2026-11-13", plannedDateIndex(lots, source), source), "none");
  const movedNext = [lots[0], { ...lots[1], plannedDate: "2026-11-20" }];
  assert.equal(moveWarning(lots[0], "2026-11-18", plannedDateIndex(movedNext, source), source), "late");
  const other = { ...rows[0], pri: 99, next_arrive_by: "2026-11-17" };
  assert.equal(moveWarning({ ...lots[0], allocations: [rows[0], other] }, "2026-11-16", undefined, source), "order");

  const index = plannedDateIndex(lots, source);
  assert.deepEqual(lateLotsOn([lots[0]], "2026-11-16", index, source), []);
  assert.deepEqual(lateLotsOn([lots[0]], "2026-11-17", index, source), [lots[0]]);
  assert.deepEqual(lateLotsOn([lots[0]], "2026-11-18", index, source), [lots[0]]);
});

test("buildGrid sums runtime_min across distinct physical lots and handles default 1 MC", () => {
  const oneLotSource = data([card({ loadMin: 1583.33 })]);
  oneLotSource.arrivalRows[0].route_runtime_min = 1583.33;
  oneLotSource.capacity.FADL["2026-11-16"] = { ...open(950), isDefaultMc: true };
  const oneGrid = buildGrid(oneLotSource, oneLotSource.cards.map(toLotItem));
  const oneCell = cellOf(oneGrid, "2026-11-16", "FADL");
  assert.equal(oneCell.loadMin, 1583.33);
  assert.equal(oneCell.isDefaultMc, true);
  assert.equal(oneCell.pct, 167);
  assert.ok(calculateKpis(oneGrid, oneGrid, oneLotSource.cards.map(toLotItem), oneLotSource).unsetCapacityGates.includes("FADL"));

  const sixLots = Array.from({ length: 6 }, (_, i) =>
    card({ id: `lot-${i}`, lotNo: `LOT-${i}`, workKey: `work-${i}`, loadMin: 1200 })
  );
  const sixSource = data(sixLots);
  sixSource.arrivalRows.forEach((row) => { row.route_runtime_min = 1200; });
  sixSource.capacity.FADL["2026-11-16"] = shiftDay(3800, 3800);
  const sixCell = cellOf(buildGrid(sixSource, sixSource.cards.map(toLotItem)), "2026-11-16", "FADL");
  assert.equal(sixCell.loadMin, 7200);
  assert.equal(sixCell.pct, 95);
});

test("passed_gate rows are excluded from buildGrid, calculateKpis and Capacity Leveling shift allocations while kept by buildBoardLots", () => {
  const source = data([
    card({ id: "passed-1", workKey: "passed-1", lotNo: "PASSED-1", passedGate: true, qty: 3000, plannedDate: "2026-11-18", mustOut: "2026-11-17", loadMin: null, leadDays: null }),
    card({ id: "active-1", workKey: "active-1", lotNo: "ACTIVE-1", passedGate: false, qty: 1000 }),
    card({ id: "need-1", workKey: "need-1", lotNo: "NEED WIP", gateState: "need_wip", passedGate: false, qty: 500, loadMin: 0 }),
  ]);
  source.arrivalRows[0].passed_gate = true;
  source.arrivalRows[0].qty = 3000;
  source.arrivalRows[1].passed_gate = false;
  source.arrivalRows[2].passed_gate = false;
  source.capacity.FADL["2026-11-16"] = shiftDay(950, 950);

  const lots = source.cards.map(toLotItem);
  const grid = buildGrid(source, lots, false, "EFPC_GEN");
  const required = buildGrid(source, lots, true, "EFPC_GEN");
  const cell = cellOf(grid, "2026-11-16", "FADL");
  const reqCell = cellOf(required, "2026-11-16", "FADL");
  const board = buildBoardLots(source, lots, "EFPC_GEN");
  const visibleBoard = board.filter((lot) => !lot.passedGate);

  assert.equal(board.length, 3, "buildBoardLots retains passedGate cards for Planning In Gate and boardCardOrder");
  assert.equal(board.find((lot) => lot.label === "PASSED-1")?.passedGate, true);
  assert.deepEqual(boardCounts(visibleBoard), { lots: 1, need: 1, unidentified: 0 });
  assert.deepEqual([cell.lotCount, cell.needCount, cell.totalPcs, cell.loadMin, cell.pct], [1, 1, 1500, 950, 50]);
  assert.deepEqual([reqCell.lotCount, reqCell.needCount, reqCell.totalPcs, reqCell.loadMin, reqCell.pct], [1, 1, 1500, 950, 50]);

  const kpis = calculateKpis(grid, required, lots, source);
  assert.deepEqual(
    [kpis.overloadCells, kpis.lateCards, kpis.movedLateCards, kpis.movedCount, kpis.totalCount, kpis.missingPlanningCards],
    [0, 0, 0, 0, 2, 0]
  );

  // Move PASSED-1 back to 2026-11-16 to verify allocateBoardShifts({ excludePassed: true }) does not reserve Day capacity for it.
  const sameDayBoard = buildBoardLots(source, lots.map((lot) => lot.id === "passed-1" ? { ...lot, plannedDate: "2026-11-16", loadMin: 950 } : lot), "EFPC_GEN");
  const withPassed = allocateBoardShifts(source, sameDayBoard);
  assert.equal(withPassed.get("active-1")?.status, "night");
  const withoutPassed = allocateBoardShifts(source, sameDayBoard, { excludePassed: true });
  assert.equal(withoutPassed.get("passed-1")?.status, "none");
  assert.equal(withoutPassed.get("active-1")?.status, "day");
});

test("Required grid uses pre-OT requiredCapacity when provided while Planned uses OT-enabled capacity", () => {
  const source = data([
    card({ id: "c1", workKey: "w1", lotNo: "L1", arriveBy: "2026-11-16", loadMin: 1100 }),
    card({ id: "c2", workKey: "w2", lotNo: "L2", arriveBy: "2026-11-19", loadMin: 950 }),
  ]);
  source.arrivalRows[0].lead_days = 1;
  source.arrivalRows[0].total_proc_in_gate = null;
  // Total load on 2026-11-16 is 950 (from 1 actual lot * standard 950). Use 2 lots on 2026-11-16 so pre-OT is overloaded (>100%) and with-OT fits (<=100%).
  source.arrivalRows[0] = { ...source.arrivalRows[0], lot_no: "L1", route_runtime_min: 950 };
  source.arrivalRows.push({ ...source.arrivalRows[0], workKey: "w1b", lot_no: "L1B", pri: 99, route_runtime_min: 950 });
  source.capacity.FADL["2026-11-16"] = open(2620, true);
  source.capacity.FADL["2026-11-19"] = open(1310, true); // holiday opened via Special-Day OT
  source.requiredCapacity = structuredClone(source.capacity);
  source.requiredCapacity.FADL["2026-11-16"] = open(1900, false);
  source.requiredCapacity.FADL["2026-11-19"] = closed;

  const lots = source.cards.map(toLotItem);
  const planned = buildGrid(source, lots, false, "EFPC_GEN");
  const required = buildGrid(source, lots, true, "EFPC_GEN");

  const plannedMon = cellOf(planned, "2026-11-16", "FADL");
  const requiredMon = cellOf(required, "2026-11-16", "FADL");
  assert.deepEqual([plannedMon.loadMin, plannedMon.capacityMin, plannedMon.pct, plannedMon.hasOt], [1900, 2620, 73, true]);
  assert.deepEqual([requiredMon.loadMin, requiredMon.capacityMin, requiredMon.pct, requiredMon.hasOt], [1900, 1900, 100, false]);

  // Move L1 from 2026-11-16 to 2026-11-17 and check holiday 2026-11-19 (OFF in Required vs OT open in Planned).
  const plannedSun = cellOf(planned, "2026-11-19", "FADL");
  const requiredSun = cellOf(required, "2026-11-19", "FADL");
  assert.deepEqual([plannedSun.off, plannedSun.pct, plannedSun.hasOt], [false, 73, true]);
  assert.deepEqual([requiredSun.off, requiredSun.capacityMin, cellPct(requiredSun)], [true, 0, null]);

  // Add a 3rd lot on 2026-11-16 so Required (2850/1900 = 150%) is red while Planned (2850/2620 = 109% -> make cap 3000) differs.
  source.capacity.FADL["2026-11-16"] = open(3000, true);
  source.arrivalRows.push({ ...source.arrivalRows[0], workKey: "w1c", lot_no: "L1C", pri: 100 });
  const planned3 = buildGrid(source, lots, false, "EFPC_GEN");
  const required3 = buildGrid(source, lots, true, "EFPC_GEN");
  assert.equal(cellOf(required3, "2026-11-16", "FADL").pct, 150);
  assert.equal(cellOf(planned3, "2026-11-16", "FADL").pct, 95);
  const kpis = calculateKpis(planned3, required3, lots, source);
  assert.equal(kpis.overloadCells, 0);
  assert.equal(kpis.overloadCellsRequired, 2); // 2026-11-16 (150%) + 2026-11-19 (OFF with arrival)
});

test("move preview recomputes only changed cells and equals a full rebuild of the projected lots", () => {
  const source = data([
    card({ id: "a", workKey: "a", lotNo: "SAME" }),
    card({ id: "b", workKey: "b", lotNo: "SAME", arriveBy: "2026-11-17" }),
    card({ id: "c", workKey: "c", lotNo: "C", arriveBy: "2026-11-17" }),
    card({ id: "need", workKey: "need", lotNo: "NEED WIP", gateState: "need_wip", loadMin: 0 }),
    card({ id: "fin", workKey: "a", gate: "FIN", lotNo: "SAME" }),
    card({ id: "auto", workKey: "auto", lotNo: "AUTO", processGroup: "EFPC_AUTO", arriveBy: "2026-11-18" }),
  ]);
  const lots = source.cards.map(toLotItem);
  const fullPreview = (current: ReturnType<typeof buildGrid>, moving: string[], target: string, category: "ALL" | "EFPC_GEN") => {
    const projected = buildGrid(source, lots.map((lot) => moving.includes(lot.id) ? { ...lot, plannedDate: target } : lot), false, category);
    return current.map((day, index) => ({
      ...day,
      gates: Object.fromEntries(Object.entries(day.gates).map(([gate, cell]) => {
        const next = projected[index].gates[gate];
        return [gate, { ...next, pct: cell.pct, previewPct: next.pct !== cell.pct ? next.pct : undefined }];
      })),
    }));
  };
  for (const category of ["ALL", "EFPC_GEN"] as const) {
    const current = buildGrid(source, lots, false, category);
    for (const moving of [["a"], ["a", "b"], ["c", "need"], ["fin"], ["auto"]]) {
      for (const target of ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-12-01"]) {
        const movingLots = lots.filter((lot) => moving.includes(lot.id));
        const { previewGrid } = computeMovePreview(source, current, lots, movingLots, target, category);
        assert.deepEqual(previewGrid, fullPreview(current, moving, target, category), `${category} ${moving} → ${target}`);
      }
    }
  }
  // A grid built from other lots falls back to a full rebuild.
  const other = buildGrid(source, lots.map((lot) => ({ ...lot })));
  const { previewGrid } = computeMovePreview(source, other, lots, [lots[2]], "2026-11-18");
  assert.deepEqual(previewGrid, fullPreview(other, ["c"], "2026-11-18", "ALL"));
});

test("adjacentGateDates and moveWarning link real-lot sibling gates even when per-gate pri differs", () => {
  const fvacCard = card({
    id: "fvac-1", workKey: "LOT|261052832|2026-11-16", gate: "FVAC", lotNo: "261052832",
    arriveBy: "2026-11-16", mustOut: "2026-11-18", baseDate: "2026-11-16", plannedDate: "2026-11-16",
    nextGate: "FADL", nextDate: null, leadDays: 2,
  });
  const fadlCard = card({
    id: "fadl-1", workKey: "LOT|261052832|2026-11-18", gate: "FADL", lotNo: "261052832",
    arriveBy: "2026-11-18", mustOut: "2026-11-20", baseDate: "2026-11-18", plannedDate: "2026-11-18",
    prevGate: "FVAC", prevDate: null, nextGate: "FIN", nextDate: null, leadDays: 2,
  });
  const finCard = card({
    id: "fin-1", workKey: "LOT|261052832|2026-11-20", gate: "FIN", lotNo: "261052832",
    arriveBy: "2026-11-20", mustOut: "2026-11-22", baseDate: "2026-11-20", plannedDate: "2026-11-20",
    prevGate: "FADL", prevDate: null, leadDays: 2,
  });
  const source = data([fvacCard, fadlCard, finCard]);
  // Give each gate a different pri, matching real planning_summary_gate rows.
  source.arrivalRows[0] = { ...source.arrivalRows[0], pri: 548, next_gate: "FADL", next_arrive_by: null };
  source.arrivalRows[1] = { ...source.arrivalRows[1], pri: 537, prev_gate: "FVAC", prev_must_out: null, next_gate: "FIN", next_arrive_by: null };
  source.arrivalRows[2] = { ...source.arrivalRows[2], pri: 1030, prev_gate: "FADL", prev_must_out: null };
  source.cards[0].allocations = [source.arrivalRows[0]];
  source.cards[1].allocations = [source.arrivalRows[1]];
  source.cards[2].allocations = [source.arrivalRows[2]];

  const lots = source.cards.map(toLotItem);
  const index = plannedDateIndex(lots, source);

  assert.equal(adjacentGateDates(lots[0], index).next, "2026-11-18");
  assert.equal(adjacentGateDates(lots[1], index).next, "2026-11-20");
  assert.equal(adjacentGateDates(lots[1], index).previous, "2026-11-18");
  // Pushing FVAC onto 2026-11-18 finishes after FADL's 2026-11-18 arrival -> order warning.
  assert.equal(moveWarning(lots[0], "2026-11-18", index, source), "order");
});

test("allocatePreviewMoveShifts matches full-board allocation across gates and merged physical lots", () => {
  const c1 = card({
    id: "fvac-1", workKey: "LOT|L1|2026-11-16", gate: "FVAC", lotNo: "L1", loadMin: 300,
    arriveBy: "2026-11-16", mustOut: "2026-11-18", baseDate: "2026-11-16", plannedDate: "2026-11-16",
  });
  const c2 = card({
    id: "fvac-2", workKey: "LOT|L2|2026-11-17", gate: "FVAC", lotNo: "L2", loadMin: 300,
    arriveBy: "2026-11-17", mustOut: "2026-11-19", baseDate: "2026-11-17", plannedDate: "2026-11-17",
  });
  const c3 = card({
    id: "fadl-1", workKey: "LOT|L1|2026-11-18", gate: "FADL", lotNo: "L1", loadMin: 300,
    arriveBy: "2026-11-18", mustOut: "2026-11-20", baseDate: "2026-11-18", plannedDate: "2026-11-18",
  });
  const source = data([c1, c2, c3]);
  const lots = source.cards.map(toLotItem);
  const emptyOrder: BoardCardOrder = new Map();
  const baseBoard = applyBoardCardOrder(buildBoardLots(source, lots, "ALL"), emptyOrder);
  const baseShifts = allocateBoardShifts(source, baseBoard, { excludePassed: true });

  const incremental = allocatePreviewMoveShifts(
    source,
    lots,
    new Set(["fvac-1"]),
    "2026-11-17",
    emptyOrder,
    baseShifts,
  );
  const projectedLots = lots.map((lot) => lot.id === "fvac-1" ? { ...lot, plannedDate: "2026-11-17" } : lot);
  const projectedBoard = applyBoardCardOrder(buildBoardLots(source, projectedLots, "ALL"), emptyOrder);
  const full = allocateBoardShifts(source, projectedBoard, { excludePassed: true });

  for (const lot of projectedBoard) {
    assert.deepEqual(incremental.get(lot.id), full.get(lot.id));
    for (const srcId of lot.sourceIds ?? []) {
      assert.deepEqual(incremental.get(srcId), full.get(srcId));
    }
  }
});

test("classifyPlanUpdates classifies all 7 categories with strict priority deduplication and safety guards", () => {
  const savedCards: ApiCard[] = [
    // 1. Removed from WIP (not in live lots, not in wipLots)
    card({ id: "c-ghost", workKey: "LOT|L-GHOST", gate: "FVAC", prdName: "P-GHOST", lotNo: "L-GHOST", baseDate: "2026-12-12", plannedDate: "2026-12-12", currentProc: "PRE_FFPC" }),
    // 2. Not in Routing (in wipLots, not in live lots, FVAC removed from routing)
    card({ id: "c-unrouted", workKey: "LOT|L-UNROUTED", gate: "FVAC", prdName: "P-UNROUTED", lotNo: "L-UNROUTED", baseDate: "2026-12-13", plannedDate: "2026-12-13" }),
    // Still in wipLots & routed, transiently absent from Summary Gate -> must NOT be flagged (no flickering No SO alerts)
    card({ id: "c-noso", workKey: "LOT|L-NOSO", gate: "FADL", prdName: "P-NOSO", lotNo: "L-NOSO", dueDate: "2026-12-20", baseDate: "2026-12-14", plannedDate: "2026-12-14" }),
    // 3. Need WIP -> Real Lot (disappeared from needWips, replaced by L-FROM-NEED)
    card({ id: "c-need-rep", workKey: "NEED|P-REP", gate: "FVAC", kind: "need", gateState: "need_wip", prdName: "P-REP", lotNo: "NEED WIP", dueDate: "2026-12-22", baseDate: "2026-12-15", plannedDate: "2026-12-15", qty: 3200 }),
    // 4. Need WIP Changed (qty changed from 2000 -> 4000)
    card({ id: "c-need-qty", workKey: "NEED|P-QTY", gate: "FIN", kind: "need", gateState: "need_wip", prdName: "P-QTY", lotNo: "NEED WIP", dueDate: "2026-12-24", baseDate: "2026-12-16", plannedDate: "2026-12-16", qty: 2000 }),
    // 6a. Arrival Date Changed earlier (16/12 -> 12/12 = 4d earlier)
    card({ id: "c-date", workKey: "LOT|L-DATE", gate: "FVAC", prdName: "P-DATE", lotNo: "L-DATE", dueDate: "2026-12-20", baseDate: "2026-12-16", plannedDate: "2026-12-16" }),
    // 6b. Arrival Date Changed later (14/12 -> 19/12 = 5d later) -> must sort BEFORE earlier!
    card({ id: "c-late", workKey: "LOT|L-LATE", gate: "FVAC", prdName: "P-LATE", lotNo: "L-LATE", dueDate: "2026-12-24", baseDate: "2026-12-14", plannedDate: "2026-12-14" }),
    // 7. SO Due Changed (same arriveBy 15/12, due 18/12 -> 16/12)
    card({ id: "c-due", workKey: "LOT|L-DUE", gate: "FIN", prdName: "P-DUE", lotNo: "L-DUE", dueDate: "2026-12-18", mustOut: "2026-12-16", baseDate: "2026-12-15", plannedDate: "2026-12-15" }),
    // Passed card must NEVER trigger removal or drift alerts
    card({ id: "c-passed", workKey: "LOT|L-PASSED", gate: "FVAC", prdName: "P-PASSED", lotNo: "L-PASSED", passedGate: true, baseDate: "2026-12-10", plannedDate: "2026-12-10" }),
  ];

  const source = {
    lots: [
      // Replaces Need WIP P-REP on FVAC @ due 2026-12-22 -> must be claimed by need_to_lot (NOT duplicated in new_lot!)
      { key: "FVAC|L-FROM-NEED|2026-12-15", gate: "FVAC", lotNo: "L-FROM-NEED", prdName: "P-REP", dueDate: "2026-12-22", mustOut: "2026-12-19", processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy: "2026-12-15", gateState: "coming" },
      // Brand new lot
      { key: "FVAC|L-NEW|2026-12-13", gate: "FVAC", lotNo: "L-NEW", prdName: "P-NEW", dueDate: "2026-12-21", mustOut: "2026-12-18", processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy: "2026-12-13", gateState: "coming" },
      // Arrival date changed earlier + due changed -> must only emit date_changed (not also due_changed)
      { key: "FVAC|L-DATE|2026-12-12", gate: "FVAC", lotNo: "L-DATE", prdName: "P-DATE", dueDate: "2026-12-19", mustOut: "2026-12-17", processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy: "2026-12-12", gateState: "coming" },
      // Arrival date changed later -> must appear before earlier in date_changed
      { key: "FVAC|L-LATE|2026-12-19", gate: "FVAC", lotNo: "L-LATE", prdName: "P-LATE", dueDate: "2026-12-24", mustOut: "2026-12-22", processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy: "2026-12-19", gateState: "coming" },
      // Due changed only
      { key: "FIN|L-DUE|2026-12-15", gate: "FIN", lotNo: "L-DUE", prdName: "P-DUE", dueDate: "2026-12-16", mustOut: "2026-12-14", processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy: "2026-12-15", gateState: "coming" },
    ],
    needWips: [
      // P-QTY qty changed 2000 -> 4000
      { gate: "FIN", prdName: "P-QTY", dueDate: "2026-12-24", arriveBy: "2026-12-16", mustOut: "2026-12-20", qty: 4000, rowCount: 1, processGroup: "EFPC_GEN", prdCategory: "FPC" },
      // Brand new Need WIP
      { gate: "FADL", prdName: "P-NEW-NEED", dueDate: "2026-12-25", arriveBy: "2026-12-18", mustOut: "2026-12-22", qty: 1500, rowCount: 1, processGroup: "EFPC_GEN", prdCategory: "FPC" },
    ],
    wipLots: ["L-UNROUTED", "L-NOSO", "L-FROM-NEED", "L-NEW", "L-DATE", "L-LATE", "L-DUE"],
    routedGatesByPrd: {
      "P-UNROUTED": ["FIN"],
      "P-NOSO": ["FADL", "FIN"],
    },
  };

  const savedGates = new Set(["FVAC", "FADL", "FIN"]);
  const updates = classifyPlanUpdates(savedCards, source, "2026-12-10", "2027-01-06", savedGates);

  assert.deepEqual(
    updates.map((u) => [u.category, u.gate, u.lotNo, u.badge, u.actionLabel, u.syncTokens]),
    [
      ["removed_wip", "FVAC", "L-GHOST", "Removed", "Remove", ["L-GHOST"]],
      ["not_in_routing", "FVAC", "L-UNROUTED", "Unrouted", "Remove", ["L-UNROUTED"]],
      ["need_to_lot", "FVAC", "L-FROM-NEED", "Input WIP", "Replace", ["NEED:P-REP", "L-FROM-NEED"]],
      ["need_changed", "FIN", "Input WIP", "+2,000 pcs", "Update", ["NEED:P-QTY"]],
      ["need_changed", "FADL", "Input WIP", "New Need", "Update", ["NEED:P-NEW-NEED"]],
      ["new_lot", "FVAC", "L-NEW", "New lot", "Add", ["L-NEW"]],
      ["date_changed", "FVAC", "L-LATE", "5d later", "Update", ["L-LATE"]],
      ["date_changed", "FVAC", "L-DATE", "4d earlier", "Update", ["L-DATE"]],
      ["due_changed", "FIN", "L-DUE", "Earlier", "Update", ["L-DUE"]],
    ]
  );

  const removedItem = updates.find((u) => u.category === "removed_wip");
  assert.equal(removedItem?.newText, "Plan 12/12/26 · Process: PRE_FFPC");
  const dueItem = updates.find((u) => u.category === "due_changed");
  assert.equal(dueItem?.oldText, "");
  assert.equal(dueItem?.oldDueDate, "2026-12-18");
  assert.equal(dueItem?.newText, "Due updated from 18/12/26 to 16/12/26");

  // Safety guard: when wipLots is empty, L-GHOST must NOT be flagged as removed_wip
  const withoutWip = classifyPlanUpdates(savedCards, { ...source, wipLots: [] }, "2026-12-10", "2027-01-06", savedGates);
  assert.equal(withoutWip.filter((u) => u.category === "removed_wip").length, 0);

  // Excluded Need WIP keys must not trigger need_changed alerts
  const withExcludedNeed = classifyPlanUpdates(
    savedCards,
    { ...source, excludedNeedWipKeys: ["FADL|P-NEW-NEED|2026-12-25", "FIN|P-QTY|2026-12-24"] },
    "2026-12-10",
    "2027-01-06",
    savedGates
  );
  assert.equal(withExcludedNeed.filter((u) => u.category === "need_changed").length, 0);

  // A lot that just passed its gate in live Summary Gate must NEVER be flagged as removed_wip
  const withPassed = classifyPlanUpdates(
    savedCards,
    { ...source, passedGateLotKeys: ["FVAC|L-GHOST"] },
    "2026-12-10",
    "2027-01-06",
    savedGates
  );
  assert.equal(withPassed.some((u) => u.lotNo === "L-GHOST"), false);
});

test("classifyPlanUpdates offers new lots whose arrival date has passed, on that date", () => {
  const live = (lotNo: string, arriveBy: string) => ({
    key: `FVAC|${lotNo}|${arriveBy}`, gate: "FVAC", lotNo, prdName: "P", dueDate: "2027-01-05", mustOut: "",
    processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy, gateState: "in_gate",
  });
  const saved = [
    { ...card({ id: "c-in-plan", workKey: "LOT|L-IN-PLAN", gate: "FVAC", lotNo: "L-IN-PLAN", dueDate: "2027-01-05", arriveBy: "2026-12-20" }), prdCategory: null },
    { ...card({ id: "c-passed", workKey: "LOT|L-PASSED", gate: "FVAC", lotNo: "L-PASSED", passedGate: true, arriveBy: "2026-12-20" }), prdCategory: null },
  ];
  const updates = classifyPlanUpdates(
    saved,
    { lots: [live("L-TODAY", "2026-12-25"), live("L-LATE", "2026-12-23"), live("L-FAR", "2027-01-22"), live("L-IN-PLAN", "2026-12-20"), live("L-PASSED", "2026-12-20")] },
    "2026-12-25", "2027-01-21", new Set(["FVAC"])
  );
  // The late lot comes first and keeps its own date; lots already in the plan or beyond the range are not offered.
  assert.deepEqual(
    updates.map((u) => [u.category, u.lotNo, u.arriveBy, u.pastDate, u.addedLotKeys]),
    [
      ["new_lot", "L-LATE", "2026-12-23", true, ["FVAC|L-LATE|2026-12-23"]],
      ["new_lot", "L-TODAY", "2026-12-25", false, ["FVAC|L-TODAY|2026-12-25"]],
    ]
  );
});

test("classifyPlanUpdates offers late Input WIP and flags every Input WIP update that lands on a past date", () => {
  const need = (prdName: string, arriveBy: string, qty = 100) =>
    ({ gate: "FVAC", prdName, dueDate: "2027-01-04", arriveBy, mustOut: "", qty, rowCount: 1, processGroup: "EFPC_GEN", prdCategory: "FPC" });
  const savedNeed = (prdName: string, baseDate: string, plannedDate = baseDate) => ({
    ...card({ id: prdName, workKey: `NEED|${prdName}`, gate: "FVAC", kind: "need", gateState: "need_wip", prdName, lotNo: "NEED WIP", qty: 100, dueDate: "2027-01-04", baseDate, plannedDate }),
    prdCategory: null,
  });
  const updates = classifyPlanUpdates(
    [
      savedNeed("P-DATE", "2026-12-28"), savedNeed("P-MOVED", "2026-12-28", "2026-12-29"),
      savedNeed("P-QTY", "2026-12-20"), savedNeed("P-LOT", "2026-12-28"),
    ],
    {
      lots: [{ key: "", gate: "FVAC", lotNo: "L1", prdName: "P-LOT", dueDate: "2027-01-04", mustOut: "", processGroup: null, prdCategory: null, arriveBy: "2026-12-22", gateState: "coming" }],
      needWips: [
        need("P-LATE", "2026-12-15"), need("P-TODAY", "2026-12-25"), need("P-FAR", "2027-01-22"),
        need("P-DATE", "2026-12-21"), need("P-MOVED", "2026-12-21"), need("P-QTY", "2026-12-20", 300),
      ],
    },
    "2026-12-25", "2027-01-21", new Set(["FVAC"])
  );
  assert.deepEqual(
    Object.fromEntries(updates.map((u) => [u.prdName, [u.needChangeKind ?? u.category, u.arriveBy, u.pastDate]])),
    {
      "P-LOT": ["need_to_lot", "2026-12-22", true],
      "P-LATE": ["new", "2026-12-15", true],
      "P-TODAY": ["new", "2026-12-25", false],
      "P-DATE": ["date", "2026-12-21", true],
      // The planner's own date is kept, and a changed quantity does not move the card.
      "P-MOVED": ["date", "2026-12-21", false],
      "P-QTY": ["qty", "2026-12-20", false],
    }
  );
});

test("classifyPlanUpdates flags a planned lot whose new date has passed, unless the planner moved it", () => {
  const saved = (lotNo: string, baseDate: string, plannedDate = baseDate) =>
    ({ ...card({ id: lotNo, workKey: `LOT|${lotNo}`, gate: "FVAC", lotNo, dueDate: "2027-01-05", baseDate, plannedDate }), prdCategory: null });
  const live = (lotNo: string, arriveBy: string, dueDate = "2027-01-05") => ({
    key: "", gate: "FVAC", lotNo, prdName: "P", dueDate, mustOut: "",
    processGroup: "EFPC_GEN", prdCategory: "FPC", arriveBy, gateState: "coming",
  });
  const updates = classifyPlanUpdates(
    [
      saved("L-PAST", "2026-12-28"), saved("L-STILL-PAST", "2026-12-20"), saved("L-TODAY", "2026-12-28"),
      saved("L-MOVED", "2026-12-28", "2026-12-29"), saved("L-DUE", "2026-12-20"),
    ],
    { lots: [
      live("L-PAST", "2026-12-21"), live("L-STILL-PAST", "2026-12-22"), live("L-TODAY", "2026-12-25"),
      live("L-MOVED", "2026-12-21"), live("L-DUE", "2026-12-20", "2027-01-04"),
    ] },
    "2026-12-25", "2027-01-21", new Set(["FVAC"])
  );
  assert.deepEqual(
    Object.fromEntries(updates.map((u) => [u.lotNo, [u.category, u.arriveBy, Boolean(u.pastDate)]])),
    {
      "L-PAST": ["date_changed", "2026-12-21", true],
      "L-STILL-PAST": ["date_changed", "2026-12-22", true],
      "L-TODAY": ["date_changed", "2026-12-25", false],
      // The planner's own date is kept, and a new due date alone does not move the card.
      "L-MOVED": ["date_changed", "2026-12-21", false],
      "L-DUE": ["due_changed", "2026-12-20", false],
    }
  );
});

test("Capacity Leveling displays Need WIP variants as Input WIP without breaking lot kind detection", () => {
  const fromEmpty = toCapacityLotItem(card({ id: "n1", lotNo: "", kind: "need", gateState: "need_wip" }));
  const fromRaw = toCapacityLotItem(card({ id: "n2", lotNo: "NEED WIP", kind: "need", gateState: "need_wip" }));
  const fromMixed = toCapacityLotItem(card({ id: "n3", lotNo: "Need WIP", kind: undefined, gateState: "coming" }));
  const realLot = toCapacityLotItem(card({ id: "l1", lotNo: "LOT-001", kind: "lot", gateState: "in_gate" }));

  assert.equal(fromEmpty.label, INPUT_WIP_LABEL);
  assert.equal(fromRaw.label, INPUT_WIP_LABEL);
  assert.equal(fromMixed.label, INPUT_WIP_LABEL);
  assert.equal(realLot.label, "LOT-001");

  assert.equal(isNeedWipLabel("Need WIP"), true);
  assert.equal(isNeedWipLabel(" NEED WIP "), true);
  assert.equal(isNeedWipLabel("Input WIP"), true);
  assert.equal(isNeedWipLabel("LOT-001"), false);

  assert.equal(lotKind({ ...fromRaw, kind: undefined, gateState: "coming" }), "need");
  assert.equal(boardCountLabel([realLot, fromEmpty, fromRaw]), "1 lots / 2 Input WIP");
});

test("Input WIP cards normalize to zero load across toCapacityLotItem, buildBoardLots and move preview", () => {
  const realCard = card({ id: "l1", workKey: "l1", lotNo: "LOT-001", kind: "lot", gateState: "in_gate", loadMin: 950, loadReason: "runtime", routeRuntimeMin: 950 });
  const legacyNeedCard = card({ id: "n1", workKey: "n1", lotNo: "NEED WIP", kind: "need", gateState: "need_wip", loadMin: 480, loadReason: "runtime", routeRuntimeMin: 480 });
  const capLot = toCapacityLotItem(realCard);
  const capNeed = toCapacityLotItem(legacyNeedCard);
  assert.equal(capLot.loadMin, 950);
  assert.equal(capNeed.loadMin, 0);
  assert.equal(capNeed.loadReason, null);
  assert.equal(capNeed.routeRuntimeMin, null);

  const source = data([realCard, legacyNeedCard]);
  source.arrivalRows[0].route_runtime_min = 950;
  source.arrivalRows[1].route_runtime_min = 480;

  const board = buildBoardLots(source, source.cards.map(toLotItem));
  const boardNeed = board.find((lot) => lotKind(lot) === "need")!;
  assert.equal(boardNeed.loadMin, 0);
  assert.equal(boardNeed.loadReason, null);
  assert.equal(boardNeed.routeRuntimeMin, null);

  const lots = source.cards.map(toCapacityLotItem);
  const grid = buildGrid(source, lots);
  assert.equal(cellOf(grid, "2026-11-16", "FADL").loadMin, 950);
  assert.equal(cellOf(grid, "2026-11-16", "FADL").pct, 50);

  const { previewGrid, impactRows } = computeMovePreview(source, grid, lots, [lots[1]], "2026-11-17");
  assert.equal(cellOf(previewGrid, "2026-11-16", "FADL").previewPct, undefined);
  assert.equal(cellOf(previewGrid, "2026-11-17", "FADL").previewPct, undefined);
  assert.deepEqual(
    impactRows.map((row) => [row.date, row.beforePct, row.afterPct]),
    [["2026-11-16", 50, 50], ["2026-11-17", 0, 0]]
  );
});

test("AT-FVAC grid separates Q and P load %, tracks unassigned products, carries fixedMcNos, and previews Q/P moves", () => {
  const qCard = card({
    id: "q1", workKey: "q1", gate: "AT-FVAC", prdName: "OPR-046W-0B", lotNo: "L-Q1",
    loadMin: 1860, loadReason: "runtime", routeRuntimeMin: 1860,
    mcType: "Q", fixedMcNos: ["D-13-64", "D-13-65"],
  });
  const pCard = card({
    id: "p1", workKey: "p1", gate: "AT-FVAC", prdName: "ICI-076S-1B", lotNo: "L-P1",
    loadMin: 1627.5, loadReason: "runtime", routeRuntimeMin: 1627.5,
    mcType: "P",
  });
  const unmappedCard = card({
    id: "u1", workKey: "u1", gate: "AT-FVAC", prdName: "NEW-PRD-1", lotNo: "L-U1",
    loadMin: 465, loadReason: "runtime", routeRuntimeMin: 465,
  });

  const source = data([qCard, pCard, unmappedCard]);
  source.gates = [{ gate: "AT-FVAC", group: "FPC", standardShiftMin: { day: 465, night: 465 } }];
  const dayCap = {
    off: false,
    hasOt: false,
    capacityMin: 10230, // Day (Q4+P5=9) + Night (Q4+P9=13) = 22 * 465
    mcTypeCapacityMin: { Q: 3720, P: 6510 },
    shifts: {
      day: { open: true, otOn: false, capacityMin: 4185, mcTypeCapacityMin: { Q: 1860, P: 2325 }, mcNos: ["D-13-64", "F-49-35"] },
      night: { open: true, otOn: false, capacityMin: 6045, mcTypeCapacityMin: { Q: 1860, P: 4185 } },
    },
  };
  source.capacity = { "AT-FVAC": { "2026-11-16": dayCap, "2026-11-17": dayCap } };
  source.capacityByGroup = undefined;
  source.arrivalRows[0].route_mc_type = "Q";
  source.arrivalRows[0].fixed_mc_nos = ["D-13-64", "D-13-65"];
  source.arrivalRows[1].route_mc_type = "P";

  const lots = source.cards.map(toCapacityLotItem);
  const board = buildBoardLots(source, lots);
  const qBoard = board.find((lot) => lot.label === "L-Q1")!;
  assert.equal(qBoard.mcType, "Q");
  assert.deepEqual(qBoard.fixedMcNos, ["D-13-64", "D-13-65"]);

  const grid = buildGrid(source, lots);
  const mon = cellOf(grid, "2026-11-16", "AT-FVAC");
  assert.equal(mon.mcTypeBreakdown?.Q.loadMin, 1860);
  assert.equal(mon.mcTypeBreakdown?.Q.capacityMin, 3720);
  assert.equal(mon.mcTypeBreakdown?.Q.pct, 50);
  assert.equal(mon.mcTypeBreakdown?.Q.lotCount, 1);
  assert.equal(mon.mcTypeBreakdown?.P.loadMin, 1627.5);
  assert.equal(mon.mcTypeBreakdown?.P.capacityMin, 6510);
  assert.equal(mon.mcTypeBreakdown?.P.pct, 25);
  assert.equal(mon.unassignedMcType?.lotCount, 1);
  assert.equal(mon.unassignedMcType?.loadMin, 465);
  // The cell shows its fullest type (Q 50%), not every machine together (3,952.5 / 10,230 = 39%).
  assert.deepEqual([mon.pct, mon.totalPct], [50, 39]);

  // Q full while P is free: the cell is red, though all machines together are only 55%.
  const busy = data([{ ...qCard, loadMin: 3500, routeRuntimeMin: 3500 }, pCard, unmappedCard]);
  busy.gates = source.gates;
  busy.capacity = source.capacity;
  busy.capacityByGroup = undefined;
  busy.arrivalRows[0].route_mc_type = "Q";
  busy.arrivalRows[0].route_runtime_min = 3500;
  busy.arrivalRows[1].route_mc_type = "P";
  const busyGrid = buildGrid(busy, busy.cards.map(toCapacityLotItem));
  const busyMon = cellOf(busyGrid, "2026-11-16", "AT-FVAC");
  assert.deepEqual([busyMon.mcTypeBreakdown?.Q.pct, busyMon.pct, busyMon.totalPct], [94, 94, 55]);
  assert.equal(busyGrid.find((day) => day.date === "2026-11-16")!.gateStatusDots["AT-FVAC"], "red");

  const { previewGrid } = computeMovePreview(source, grid, lots, [lots[0]], "2026-11-17");
  assert.equal(cellOf(previewGrid, "2026-11-16", "AT-FVAC").previewMcTypeBreakdown?.Q.pct, 0);
  assert.equal(cellOf(previewGrid, "2026-11-17", "AT-FVAC").previewMcTypeBreakdown?.Q.pct, 50);
});

test("moving a card directly to Night Shift when Day Shift still has room moves only that card and supports returning to Day Shift", () => {
  const cA = card({ id: "wA|FVAC", workKey: "LOT:A@2026-11-16", gate: "FVAC", lotNo: "A", loadMin: 120, arriveBy: "2026-11-16", baseDate: "2026-11-16", plannedDate: "2026-11-16" });
  const cB = card({ id: "wB|FVAC", workKey: "LOT:B@2026-11-16", gate: "FVAC", lotNo: "B", loadMin: 120, arriveBy: "2026-11-16", baseDate: "2026-11-16", plannedDate: "2026-11-16" });
  const cC = card({ id: "wC|FVAC", workKey: "LOT:C@2026-11-16", gate: "FVAC", lotNo: "C", loadMin: 120, arriveBy: "2026-11-16", baseDate: "2026-11-16", plannedDate: "2026-11-16" });
  const cD = card({ id: "wD|FVAC", workKey: "LOT:D@2026-11-16", gate: "FVAC", lotNo: "D", loadMin: 120, arriveBy: "2026-11-16", baseDate: "2026-11-16", plannedDate: "2026-11-16" });
  const source = data([cA, cB, cC, cD]);
  // Day = 600 min, Night = 300 min (all 4 = 480 min fit comfortably in Day; Night is empty)
  source.capacity.FVAC = {
    ...source.capacity.FVAC,
    "2026-11-16": {
      off: false,
      hasOt: false,
      capacityMin: 900,
      shifts: {
        day: { open: true, otOn: false, capacityMin: 600 },
        night: { open: true, otOn: false, capacityMin: 300 },
      },
    },
  };
  source.capacityByGroup = undefined;

  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots, "ALL");
  const idOf = (label: string) => board.find((lot) => lot.label === label)!.id;
  const emptyOrder: BoardCardOrder = new Map();
  const emptyNight: BoardNightCardMap = new Map();

  // Initially all 4 fit in Day Shift
  const initialShifts = allocateBoardShifts(source, board, { excludePassed: true });
  assert.deepEqual(board.map((lot) => [lot.label, initialShifts.get(lot.id)?.status]), [
    ["A", "day"], ["B", "day"], ["C", "day"], ["D", "day"],
  ]);

  // 1. Drag B into empty Night Shift -> only B moves to Night; A, C, D stay in Day
  const movedB = moveBoardCardsToShift(board, emptyOrder, emptyNight, [idOf("B")], "night", initialShifts);
  assert.equal(movedB.changed, true);
  const afterBBoard = applyBoardCardOrder(board, movedB.order);
  assert.deepEqual(afterBBoard.map((lot) => lot.label), ["A", "C", "D", "B"]);
  const afterBShifts = allocateBoardShifts(source, afterBBoard, {
    excludePassed: true,
    nightCardIds: flattenBoardNightCardIds(movedB.nightCards),
  });
  assert.deepEqual(afterBBoard.map((lot) => [lot.label, afterBShifts.get(lot.id)?.status]), [
    ["A", "day"], ["C", "day"], ["D", "day"], ["B", "night"],
  ]);

  // Dropping B onto Night Shift again is a no-op
  const noopB = moveBoardCardsToShift(board, movedB.order, movedB.nightCards, [idOf("B")], "night", afterBShifts);
  assert.equal(noopB.changed, false);

  // 2. Drag C before B (target B is in Night Shift) -> C joins Night Shift ahead of B
  const movedC = reorderBoardCardsWithShift(board, movedB.order, movedB.nightCards, [idOf("C")], idOf("B"), "before", "night");
  assert.equal(movedC.changed, true);
  const afterCBoard = applyBoardCardOrder(board, movedC.order);
  assert.deepEqual(afterCBoard.map((lot) => lot.label), ["A", "D", "C", "B"]);
  const afterCShifts = allocateBoardShifts(source, afterCBoard, {
    excludePassed: true,
    nightCardIds: flattenBoardNightCardIds(movedC.nightCards),
  });
  assert.deepEqual(afterCBoard.map((lot) => [lot.label, afterCShifts.get(lot.id)?.status]), [
    ["A", "day"], ["D", "day"], ["C", "night"], ["B", "night"],
  ]);

  // 3. Drag D into Night Shift too -> Night capacity is 300 min (C=120 + B=120 = 240, D=120 overflows Night!)
  const movedD = moveBoardCardsToShift(board, movedC.order, movedC.nightCards, [idOf("D")], "night", afterCShifts);
  assert.equal(movedD.changed, true);
  const afterDBoard = applyBoardCardOrder(board, movedD.order);
  const afterDShifts = allocateBoardShifts(source, afterDBoard, {
    excludePassed: true,
    nightCardIds: flattenBoardNightCardIds(movedD.nightCards),
  });
  assert.deepEqual(afterDBoard.map((lot) => [lot.label, afterDShifts.get(lot.id)?.status]), [
    ["A", "day"], ["C", "night"], ["B", "night"], ["D", "over"],
  ]);

  // 4. Drag B back to Day Shift -> B returns to Day Shift, D now fits in Night Shift!
  const backB = moveBoardCardsToShift(board, movedD.order, movedD.nightCards, [idOf("B")], "day", afterDShifts);
  assert.equal(backB.changed, true);
  const afterBackBoard = applyBoardCardOrder(board, backB.order);
  const afterBackShifts = allocateBoardShifts(source, afterBackBoard, {
    excludePassed: true,
    nightCardIds: flattenBoardNightCardIds(backB.nightCards),
  });
  assert.deepEqual(afterBackBoard.map((lot) => [lot.label, afterBackShifts.get(lot.id)?.status]), [
    ["A", "day"], ["B", "day"], ["C", "night"], ["D", "night"],
  ]);

  // 5. Moving the LAST card D (from initial Day-only board) into empty Night Shift keeps order [A,B,C,D]
  //    but still counts as changed, serializes nightCardIds, and marks the gate dirty in summarizeGateDrafts.
  const moveLastOnly = moveBoardCardsToShift(board, emptyOrder, emptyNight, [idOf("D")], "night", initialShifts);
  assert.equal(moveLastOnly.changed, true);
  const serialized = serializeBoardCardOrder(board, moveLastOnly.order, source.today, moveLastOnly.nightCards);
  assert.deepEqual(serialized, [{
    gate: "FVAC",
    date: "2026-11-16",
    cardIds: [idOf("A"), idOf("B"), idOf("C"), idOf("D")],
    nightCardIds: [idOf("D")],
  }]);
  const reloadedNight = readBoardNightCards(serialized);
  assert.deepEqual([...(reloadedNight.get(JSON.stringify(["FVAC", "2026-11-16"])) ?? [])], [idOf("D")]);
  const draftSummary = summarizeGateDrafts(
    lots,
    board,
    emptyOrder,
    moveLastOnly.order,
    moveLastOnly.order.keys(),
    ["FVAC"],
    new Set(),
    new Set(),
    emptyNight,
    moveLastOnly.nightCards,
    moveLastOnly.nightCards.keys(),
  );
  assert.equal(draftSummary.length, 1);
  assert.equal(draftSummary[0].reorderedDays, 1);
});

test("buildBoardLots preserves hasTf2 and hasAtTf2 independently from arrival rows and source cards", () => {
  const source = data([
    card({
      id: "LOT:L-GEN@2026-11-16|FADL",
      workKey: "LOT:L-GEN@2026-11-16",
      gate: "FADL",
      prdName: "GEN-PRD",
      lotNo: "L-GEN",
      processGroup: "EFPC_GEN",
      hasTf2: true,
      hasAtTf2: false,
    }),
    card({
      id: "LOT:L-AUTO@2026-11-16|AT-FADL",
      workKey: "LOT:L-AUTO@2026-11-16",
      gate: "AT-FADL",
      prdName: "AUTO-PRD",
      lotNo: "L-AUTO",
      processGroup: "EFPC_AUTO",
      hasTf2: false,
      hasAtTf2: false,
    }),
    card({
      id: "LOT:L-AUTO2@2026-11-16|AT-FADL",
      workKey: "LOT:L-AUTO2@2026-11-16",
      gate: "AT-FADL",
      prdName: "AUTO-PRD-2",
      lotNo: "L-AUTO2",
      processGroup: "EFPC_AUTO",
      hasTf2: false,
      hasAtTf2: true,
    }),
  ]);
  source.gates.push({ gate: "AT-FADL", group: "FPC", standardShiftMin: { day: 475, night: 475 } });
  source.arrivalRows = source.arrivalRows.map((row) =>
    row.prd_name === "AUTO-PRD" ? { ...row, route_has_at_tf2: true } : row
  );

  const board = buildBoardLots(source, source.cards.map(toLotItem), "ALL");
  assert.deepEqual(
    board.map((lot) => [lot.label, lot.hasTf2, lot.hasAtTf2]),
    [
      ["L-GEN", true, false],
      ["L-AUTO", false, true],
      ["L-AUTO2", false, true],
    ]
  );
});

test("AT-FIN's cells, KPI and move preview take the % of its line plan", () => {
  const FIN = "AT-FIN";
  const finCard = (id: string, loadMin: number, arriveBy = "2026-11-16") =>
    card({ id, workKey: id, lotNo: id, gate: FIN, processGroup: "EFPC_AUTO", loadMin, arriveBy });
  // MP 4 lots of 430 minutes: one line each. 8 people a shift run two lines; no max lines entered.
  const source = data([...["A", "B", "C"].map((id) => finCard(id, 430)), finCard("LONG", 479, "2026-11-17")]);
  source.gates.push({ gate: FIN, group: "FPC", standardShiftMin: { day: 465, night: 465 } });
  source.arrivalRows = source.arrivalRows.map((row) => ({ ...row, route_mp: 4, route_runtime_min: row.lot_no === "LONG" ? 479 : 430 }));
  const base = open(445);
  const day: CapacityDay = { ...base, shifts: { ...base.shifts, day: { ...base.shifts.day, mc: 1, isDefaultMc: true, manpower: 8 } }, isDefaultMc: true };
  source.capacity[FIN] = Object.fromEntries(source.days.map(({ date }) => [date, day]));
  const lots = source.cards.map(toLotItem);
  const plan = (dateOf: (lot: LotItem) => string) => mpDaysOn(source, lots, dateOf);
  const grid = withMpPlan(buildGrid(source, lots, false, "EFPC_AUTO"), plan((lot) => lot.plannedDate));
  const at = (days: DayGateLoad[], date: string) => cellPct(cellOf(days, date, FIN), true);
  // Three lines need 12 of 8 people; the 479-minute lot needs OT, not people; an empty day is free.
  assert.deepEqual(["2026-11-16", "2026-11-17", "2026-11-18"].map((date) => at(grid, date)), [150, 0, 0]);
  assert.equal(calculateKpis(grid, grid, lots, source).overloadCells, 1);
  assert.deepEqual([FIN, "FADL"].map((gate) => cellOf(grid, "2026-11-16", gate).byPeople), [true, undefined]);
  assert.equal(cellOf(grid, "2026-11-18", FIN).isDefaultMc, false, "a blank max is a choice, not a missing setting");

  const moving = [lots[0]];
  const target = "2026-11-18";
  const moved = plan((lot) => (lot === lots[0] ? target : lot.plannedDate));
  const { previewGrid, impactRows } = computeMovePreview(source, grid, lots, moving, target, "EFPC_AUTO", moved);
  assert.deepEqual(["2026-11-16", "2026-11-17", target].map((date) => at(previewGrid, date)), [100, 0, 50]);
  assert.deepEqual(impactRows.map((row) => [row.date, row.beforePct, row.afterPct]), [["2026-11-16", 150, 100], [target, 0, 50]]);

  // Nobody at the gate: no capacity, not 0%.
  source.capacity[FIN]["2026-11-16"] = { ...day, shifts: { ...day.shifts, day: { ...day.shifts.day, manpower: 0 } } };
  assert.equal(cellOf(withMpPlan(grid, plan((lot) => lot.plannedDate)), "2026-11-16", FIN).capacityMin, 0);
});

test("a board built with a cache equals a fresh one after moves, and keeps the cards that did not change", () => {
  const source = data([0, 1, 2, 3].map((i) => card({ id: `card-${i}`, workKey: `work-${i}`, lotNo: i < 2 ? "SAME" : `LOT-${i}` })));
  const lots = source.cards.map(toLotItem);
  const cache: BoardCardCache = new Map();
  const first = buildBoardLots(source, lots, "ALL", cache);
  assert.deepEqual(first, buildBoardLots(source, lots));

  // One of the two allocations of SAME leaves the day, so both the card it leaves and its new card are built.
  const moved = lots.map((lot) => (lot.id === "card-1" ? { ...lot, plannedDate: "2026-11-17" } : lot));
  const second = buildBoardLots(source, moved, "ALL", cache);
  assert.deepEqual(second, buildBoardLots(source, moved));
  assert.equal(second.length, 4);
  assert.equal(second.filter((lot) => first.includes(lot)).length, 2);

  // The same day and id, with a changed lot: never the old card.
  const noted = moved.map((lot) => (lot.id === "card-3" ? { ...lot, isHold: true } : lot));
  const third = buildBoardLots(source, noted, "ALL", cache);
  assert.deepEqual(third, buildBoardLots(source, noted));
  assert.equal(third.find((lot) => lot.label === "LOT-3")?.isHold, true);
  assert.deepEqual(buildBoardLots(source, lots, "ALL", cache), first);
});

test("the board of a Process Group taken from the whole board equals the one built for it", () => {
  const source = data([
    card({ id: "gen", workKey: "gen", lotNo: "GEN" }),
    card({ id: "auto", workKey: "auto", lotNo: "AUTO", processGroup: "EFPC_AUTO" }),
    card({ id: "smt", workKey: "smt", lotNo: "FULL", gate: "MMOT" }),
  ]);
  const lots = source.cards.map(toLotItem);
  const board = buildBoardLots(source, lots);
  assert.equal(boardLotsInCategory(source, lots, board, "ALL"), board);
  for (const category of ["EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"] as const) {
    assert.deepEqual(boardLotsInCategory(source, lots, board, category), buildBoardLots(source, lots, category));
  }

  // One lot shared by two groups: its card in a group counts only that group's rows.
  const shared = data([
    card({ id: "a", workKey: "a", lotNo: "SHARED", qty: 1000 }),
    card({ id: "b", workKey: "b", lotNo: "SHARED", qty: 3000, processGroup: "EFPC_AUTO" }),
  ]);
  const sharedLots = shared.cards.map(toLotItem);
  const gen = boardLotsInCategory(shared, sharedLots, buildBoardLots(shared, sharedLots), "EFPC_GEN");
  assert.deepEqual(gen, buildBoardLots(shared, sharedLots, "EFPC_GEN"));
  assert.deepEqual(gen.map((lot) => [lot.qty, lot.allocations?.length]), [[1000, 1]]);
});

test("lotsOnDays keeps only the cards of the given gate and day, in board order", () => {
  const source = data([
    card({ id: "1", workKey: "1", lotNo: "A" }),
    card({ id: "2", workKey: "2", lotNo: "B", gate: "FIN" }),
    card({ id: "3", workKey: "3", lotNo: "C", arriveBy: "2026-11-17" }),
    card({ id: "4", workKey: "4", lotNo: "D" }),
  ]);
  const board = buildBoardLots(source, source.cards.map(toLotItem));
  assert.deepEqual(lotsOnDays(board, new Set([JSON.stringify(["FADL", "2026-11-16"])])).map((lot) => lot.label), ["A", "D"]);
  assert.deepEqual(lotsOnDays(board, new Set()), []);
});

test("an impossible or malformed date never becomes a planned date, also when asked again", () => {
  for (const bad of ["2026-02-30", "2026-13-01", "2026-1-05", "2026-12-25T00:00:00", "abc", "", null, undefined]) {
    assert.equal(plannedArrivalDate(bad), null);
    assert.equal(plannedArrivalDate(bad), null);
    assert.equal(plannedArrivalDate("2026-12-25", { plannedDate: bad as string, baseDate: "2026-12-25" }), null);
  }
  assert.equal(plannedArrivalDate("2024-02-29"), "2024-02-29");
});
