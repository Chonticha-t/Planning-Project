/// <reference types="node" />
// Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import type {
  BoardShiftAllocation,
  CapacityDay,
  DayGateLoad,
  GateRevisionInfo,
  LotItem,
  LotNoteEntry,
  MoveWarning,
  ShiftNoteEntry,
} from "../types";
import {
  buildGateBoardExportDataset,
  buildGateBoardExportFileName,
  formatFilterSummary,
} from "./exportGateBoardExcel.ts";

const makeLot = (overrides: Partial<LotItem> & { id: string; label: string; plannedDate: string }): LotItem => ({
  workKey: overrides.id,
  gate: "FVAC",
  product: "PROD-A",
  item: "ITEM-1",
  qty: 1000,
  kind: "lot",
  sheets: 10,
  status: "WIP",
  gateState: "in_gate",
  processGroup: "EFPC_GEN",
  currentGate: "FVAC",
  currentProc: "FVAC-01",
  isHold: false,
  dueDate: "2026-12-10",
  arriveBy: overrides.plannedDate,
  mustOut: "2026-12-09",
  baseDate: overrides.plannedDate,
  savedDate: overrides.plannedDate,
  overdue: false,
  sourceChanged: false,
  prevGate: null,
  prevDate: null,
  nextGate: "FADL",
  nextDate: "2026-12-08",
  loadMin: 120,
  leadDays: 1,
  standardShiftMin: { day: 600, night: 600 },
  ...overrides,
});

const makeCapDay = (opts: { hasOt?: boolean; dayCap?: number; nightCap?: number } = {}): CapacityDay => {
  const dayCap = opts.dayCap ?? 600;
  const nightCap = opts.nightCap ?? 600;
  return {
    off: false,
    hasOt: Boolean(opts.hasOt),
    capacityMin: dayCap + nightCap,
    shifts: {
      day: { open: dayCap > 0, otOn: Boolean(opts.hasOt), capacityMin: dayCap },
      night: { open: nightCap > 0, otOn: false, capacityMin: nightCap },
    },
  };
};

test("buildGateBoardExportDataset orders cards by day and shift bucket with notes and warnings", () => {
  const dayLot = makeLot({
    id: "L1",
    label: "LOT-001",
    plannedDate: "2026-12-04",
    baseDate: "2026-12-04",
    qty: 500,
    sheets: 5.2,
    loadMin: 180,
  });
  const nightLot = makeLot({
    id: "L2",
    label: "LOT-002",
    plannedDate: "2026-12-04",
    baseDate: "2026-12-03",
    gateState: "coming",
    qty: 800,
    sheets: 8,
    loadMin: 240,
  });
  const overLot = makeLot({
    id: "L3",
    label: "LOT-003",
    plannedDate: "2026-12-04",
    isHold: true,
    loadMin: 700,
  });
  const needLot = makeLot({
    id: "N1",
    label: "Input WIP",
    kind: "need",
    gateState: "need_wip",
    plannedDate: "2026-12-04",
    qty: 200,
    sheets: 2,
    loadMin: 0,
  });

  const boardDays: DayGateLoad[] = [
    {
      date: "2026-12-04",
      dayLabel: "Fri",
      displayDate: "04/12",
      isToday: true,
      isOff: false,
      gates: {
        FVAC: {
          loadMin: 1120,
          capacityMin: 1200,
          pct: 93,
          configured: true,
          off: false,
          hasOt: true,
          lotCount: 3,
          needCount: 1,
          unidentifiedCount: 0,
          totalPcs: 1500,
          totalSheets: 16,
          missingPlanning: 0,
          shiftLoadMin: { day: 180, night: 240 },
        },
      },
      gateStatusDots: { FVAC: "red" },
    },
    {
      date: "2026-12-05",
      dayLabel: "Sat",
      displayDate: "05/12",
      isToday: false,
      isOff: false,
      gates: {
        FVAC: {
          loadMin: 0,
          capacityMin: 1200,
          pct: 0,
          configured: true,
          off: false,
          hasOt: false,
          lotCount: 0,
          needCount: 0,
          unidentifiedCount: 0,
          totalPcs: 0,
          totalSheets: 0,
          missingPlanning: 0,
          shiftLoadMin: { day: 0, night: 0 },
        },
      },
      gateStatusDots: { FVAC: "green" },
    },
  ];

  // Input order intentionally mixed; dataset must output day -> night -> over -> other
  const lotsByDate = new Map<string, LotItem[]>([
    ["2026-12-04", [needLot, overLot, dayLot, nightLot]],
  ]);

  const shiftAllocations = new Map<string, BoardShiftAllocation>([
    ["L1", { status: "day", dayMin: 180, nightMin: 0, overflowMin: 0 }],
    ["L2", { status: "night", dayMin: 0, nightMin: 240, overflowMin: 0 }],
    ["L3", { status: "over", dayMin: 0, nightMin: 0, overflowMin: 700 }],
    ["N1", { status: "none", dayMin: 0, nightMin: 0, overflowMin: 0 }],
  ]);

  const warnings = new Map<string, MoveWarning>([
    ["L1", "none"],
    ["L2", "late"],
    ["L3", "none"],
    ["N1", "none"],
  ]);

  const dayPositions = new Map([
    ["L1", { position: 1, total: 4 }],
    ["L2", { position: 2, total: 4 }],
    ["L3", { position: 3, total: 4 }],
    ["N1", { position: 4, total: 4 }],
  ]);

  const lotNotes: Record<string, LotNoteEntry> = {
    "LOT-001": {
      note: "Urgent customer lot",
      revision: 1,
      updatedBy: "planner1",
      updatedAt: "2026-12-04T08:00:00Z",
    },
  };

  const shiftNotes: Record<string, ShiftNoteEntry> = {
    "FVAC|2026-12-04|day": {
      note: "Run MC #1-3 first",
      revision: 1,
      updatedBy: "planner1",
      updatedAt: "2026-12-04T08:05:00Z",
    },
    "FVAC|2026-12-04|night": {
      note: "PM at 22:00",
      revision: 1,
      updatedBy: "planner2",
      updatedAt: "2026-12-04T08:10:00Z",
    },
  };

  const revision: GateRevisionInfo = {
    gate: "FVAC",
    revision: 4,
    saveMode: "normal",
    restoredFrom: null,
    baselineRevision: 4,
    note: null,
    savedBy: "planner1",
    savedByName: "Planner One",
    savedAt: "2026-12-04T07:30:00Z",
    cardCount: 4,
    movedCount: 1,
    hasSnapshot: true,
  };

  const dataset = buildGateBoardExportDataset({
    boardGate: "FVAC",
    category: "EFPC_GEN",
    gateRevision: revision,
    isDraftModified: false,
    data: {
      capacity: {
        FVAC: {
          "2026-12-04": makeCapDay({ hasOt: true, dayCap: 600, nightCap: 600 }),
          "2026-12-05": makeCapDay({ hasOt: false, dayCap: 600, nightCap: 600 }),
        },
      },
    },
    boardDays,
    lotsByDate,
    shiftAllocations,
    warnings,
    dayPositions,
    lotNotes,
    shiftNotes,
    newLotKeys: new Set(["FVAC|LOT-001|2026-12-04"]),
  });

  assert.equal(dataset.categoryLabel, "FPC-GEN");
  assert.equal(dataset.dailyColumns.length, 2);

  const day1 = dataset.dailyColumns[0];
  assert.equal(day1.ot, true);
  assert.equal(day1.pct, 93);
  assert.equal(day1.actualLotCount, 3);
  assert.equal(day1.needCount, 1);
  assert.equal(day1.dayUsedMin, 180);
  assert.equal(day1.nightUsedMin, 240);
  assert.equal(day1.dayShiftNote?.note, "Run MC #1-3 first");
  assert.equal(day1.nightShiftNote?.note, "PM at 22:00");

  assert.deepEqual(
    dataset.detailRows.map((r) => [r.lotLabel, r.shiftBucket]),
    [
      ["LOT-001", "day"],
      ["LOT-002", "night"],
      ["LOT-003", "over"],
      ["Input WIP", "other"],
    ]
  );

  const r1 = dataset.detailRows[0];
  assert.equal(r1.queuePos, 1);
  assert.equal(r1.sheets, 6); // ceil(5.2)
  assert.equal(r1.isNew, true);
  assert.equal(r1.lotNote, "Urgent customer lot");
  assert.equal(r1.shiftNote, "Run MC #1-3 first");
  assert.equal(r1.movedLabel, "");

  const r2 = dataset.detailRows[1];
  assert.equal(r2.movedLabel, "Moved");
  assert.equal(r2.warning, "late");
  assert.equal(r2.shiftNote, "PM at 22:00");

  const r3 = dataset.detailRows[2];
  assert.equal(r3.holdLabel, "Hold");
  assert.equal(r3.shiftMin, 700);

  const r4 = dataset.detailRows[3];
  assert.equal(r4.kindLabel, "Input WIP");
  assert.equal(r4.gateStateLabel, "Input WIP");
  assert.equal(r4.shiftLabel, "Input WIP");
  assert.equal(r4.shiftMin, "");
});

test("buildGateBoardExportFileName and formatFilterSummary reflect gate, revision, draft and filters", () => {
  const ts = new Date("2026-12-04T09:30:15").getTime();
  const rev = { revision: 7 } as GateRevisionInfo;

  assert.equal(
    buildGateBoardExportFileName("FVAC", rev, false, ts),
    "GateArrivalBoard_FVAC_Version_7_2026-12-04_09-30-15.xlsx"
  );
  assert.equal(
    buildGateBoardExportFileName("AT-FVAC", rev, true, ts),
    "GateArrivalBoard_AT-FVAC_Version_7_draft_2026-12-04_09-30-15.xlsx"
  );
  assert.equal(
    buildGateBoardExportFileName("MMOT", null, false, ts),
    "GateArrivalBoard_MMOT_unsaved_2026-12-04_09-30-15.xlsx"
  );

  assert.equal(
    formatFilterSummary({
      searchQuery: "ABC",
      gateStateFilter: "in_gate",
      shiftFilter: "day",
      notesOnlyFilter: true,
      newOnlyFilter: false,
    }),
    'Search: "ABC" · Status: In Gate · Shift: D/S · Notes only'
  );
  assert.equal(
    formatFilterSummary({ gateStateFilter: "need_wip" }),
    "Status: Input WIP"
  );
  assert.equal(formatFilterSummary({ gateStateFilter: "at_process" }, "AT-FIN"), "Status: At AT-FIN");
  assert.equal(formatFilterSummary({ gateStateFilter: "ALL", shiftFilter: "ALL" }), "");
});

test("a gate counted by people (AT-FIN) exports the usual colours and no capacity minutes", () => {
  const date = "2026-12-04";
  const cell = {
    loadMin: 960, capacityMin: 890, pct: 96, byPeople: true as const, configured: true, off: false, hasOt: false, lotCount: 0, needCount: 0,
    unidentifiedCount: 0, totalPcs: 0, totalSheets: 0, missingPlanning: 0, shiftLoadMin: { day: 0, night: 0 },
  };
  const capacity = makeCapDay({ dayCap: 445, nightCap: 445 });
  capacity.shifts.day.manpower = capacity.shifts.night.manpower = 24;
  const { dailyColumns: [day] } = buildGateBoardExportDataset({
    boardGate: "AT-FIN", category: "EFPC_AUTO", gateRevision: null, isDraftModified: false,
    data: { capacity: { "AT-FIN": { [date]: capacity } } },
    boardDays: [{ date, dayLabel: "Fri", displayDate: "04/12", isToday: false, isOff: false, gates: { "AT-FIN": cell }, gateStatusDots: {} }],
    lotsByDate: new Map(), shiftAllocations: new Map(), warnings: new Map(), dayPositions: new Map(), lotNotes: {}, shiftNotes: {},
    filters: { searchQuery: "", gateStateFilter: "all", shiftFilter: "all", notesOnlyFilter: false, newOnlyFilter: false },
  } as unknown as Parameters<typeof buildGateBoardExportDataset>[0]);
  assert.deepEqual([day.pct, day.status, day.loadMin, day.capacityMin, day.dayCapMin, day.nightCapMin], [96, "red", 960, null, null, null]);
});
