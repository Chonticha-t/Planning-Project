/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyAllSharedDrafts,
  applyGateSharedDraft,
  buildSharedNewLotKeys,
  describeMissedChanges,
  gatesBehind,
  needWipEventMessage,
  type SharedGateDraft,
} from "./sharedDraft.ts";
import type { LotItem } from "../types.ts";

const makeLot = (overrides: Partial<LotItem> = {}): LotItem => ({
  id: "w1|FVAC",
  workKey: "w1",
  gate: "FVAC",
  label: "2605-001",
  product: "PRD-A",
  item: "ITEM-1",
  qty: 100,
  kind: "lot",
  sheets: 10,
  status: "WIP",
  gateState: "in_gate",
  processGroup: "EFPC_GEN",
  currentGate: "FVAC",
  currentProc: "PROC1",
  isHold: false,
  passedGate: false,
  dueDate: "2026-12-15",
  arriveBy: "2026-12-04",
  mustOut: "2026-12-12",
  baseDate: "2026-12-04",
  plannedDate: "2026-12-04",
  savedDate: "2026-12-04",
  leadDays: 1,
  loadMin: 60,
  moveHistory: [],
  ...overrides,
});

const makeDraft = (overrides: Partial<SharedGateDraft> = {}): SharedGateDraft => ({
  gate: "FVAC",
  baseRevision: 3,
  draftSeq: 5,
  draftMode: "normal",
  moves: {},
  boardOrder: {},
  syncLots: [],
  updatedBy: "tong",
  updatedByName: "Tong",
  updatedAt: "2026-12-04T08:00:00.000Z",
  ...overrides,
});

test("gatesBehind finds gates with another number than this screen shows, higher or lower, but not busy ones", () => {
  const versions = {
    FVAC: { draftSeq: 7, baseRevision: 3 },
    FADL: { draftSeq: 4, baseRevision: 1 },
    FIN: { draftSeq: 2, baseRevision: 1 },
    MBLK: { draftSeq: 9, baseRevision: 0 },
  };
  const shown = new Map([["FVAC", 5], ["FADL", 4], ["FIN", 6]]);
  assert.deepEqual(gatesBehind(versions, shown, () => false), ["FVAC", "FIN", "MBLK"]);
  assert.deepEqual(gatesBehind(versions, shown, (gate) => gate === "FVAC"), ["FIN", "MBLK"]);
  assert.deepEqual(gatesBehind({}, shown, () => false), []);
});

test("describeMissedChanges says who moved what, and nothing about what is already on screen", () => {
  const board = [
    makeLot({ id: "w1|FVAC", label: "261162683" }),
    makeLot({ id: "w2|FVAC", label: "261052258" }),
    makeLot({ id: "w3|FVAC", label: "NEED WIP", kind: "need", product: "PRD-N" }),
    makeLot({ id: "w4|FIN", gate: "FIN", label: "261169751" }),
  ];
  const at = (dates: Record<string, string>) => board.map((lot) => (dates[lot.id] ? { ...lot, plannedDate: dates[lot.id] } : lot));
  const moved = (plannedDate: string, name: string) => ({ plannedDate, changedAt: "2026-12-04T08:00:00.000Z", changedBy: `${name} · Draft` });
  const draft = makeDraft({ updatedByName: "Tong", moves: {
    "w1|FVAC": moved("2026-12-07", "Tong"), "w3|FVAC": moved("2026-12-08", "Tong"), "w2|FVAC": moved("2026-12-09", "Mali"),
  } });
  const after = at({ "w1|FVAC": "2026-12-07", "w2|FVAC": "2026-12-09", "w3|FVAC": "2026-12-08", "w4|FIN": "2026-12-20" });
  assert.equal(describeMissedChanges("FVAC", board, after, draft, "Tong"),
    "Tong moved 261162683 to 07/12, PRD-N NEED WIP to 08/12 (FVAC). Mali moved 261052258 to 09/12 (FVAC)");
  // Already on screen: only what is new is named.
  assert.equal(describeMissedChanges("FVAC", at({ "w1|FVAC": "2026-12-07", "w3|FVAC": "2026-12-08" }), after, draft, "Tong"),
    "Mali moved 261052258 to 09/12 (FVAC)");
  assert.equal(describeMissedChanges("FVAC", after, after, draft, "Tong"), null);
  assert.equal(describeMissedChanges("FVAC", after, after, draft, "Tong", true), "Tong changed the queue order (FVAC)");
  // Moved back or discarded: it is not in the draft any more, so it was the last person.
  assert.equal(describeMissedChanges("FVAC", at({ "w1|FVAC": "2026-12-07" }), board, null, "Mali"), "Mali moved 261162683 to 04/12 (FVAC)");
  const many = Array.from({ length: 5 }, (_, index) => makeLot({ id: `m${index}|FVAC`, label: `L${index}` }));
  assert.equal(describeMissedChanges("FVAC", many, many.map((lot) => ({ ...lot, plannedDate: "2026-12-07" })), makeDraft(), "Tong"),
    "Tong moved L0 to 07/12, L1 to 07/12, L2 to 07/12 +2 more (FVAC)");
});

test("applyAllSharedDrafts overlays active moves/order, ignores stale revisions, and reports passedGate lots", () => {
  const lotActive = makeLot({ id: "w1|FVAC", label: "2605-001" });
  const lotPassed = makeLot({ id: "w2|FVAC", workKey: "w2", label: "2605-002", passedGate: true });
  const lotFin = makeLot({ id: "w3|FIN", workKey: "w3", gate: "FIN", label: "2605-003" });

  const drafts: Record<string, SharedGateDraft> = {
    FVAC: makeDraft({
      gate: "FVAC",
      baseRevision: 3,
      moves: {
        "w1|FVAC": {
          plannedDate: "2026-12-08",
          fromDate: "2026-12-04",
          lotLabel: "2605-001",
          product: "PRD-A",
          changedAt: "2026-12-04T08:00:00.000Z",
          changedBy: "Tong · Draft",
          note: "Pushed +4d later",
        },
        "w2|FVAC": {
          plannedDate: "2026-12-09",
          fromDate: "2026-12-04",
          lotLabel: "2605-002",
          product: "PRD-A",
          changedAt: "2026-12-04T08:00:00.000Z",
          changedBy: "Tong · Draft",
        },
        "w99|FVAC": {
          plannedDate: "2026-12-10",
          fromDate: "2026-12-04",
          lotLabel: "2605-099",
          product: "PRD-Z",
          changedAt: "2026-12-04T08:00:00.000Z",
          changedBy: "Tong · Draft",
        },
      },
      boardOrder: {
        "2026-12-08": ["card-b", "card-a"],
      },
    }),
    // Stale revision (draft built on r1, server is now r2) -> must be ignored
    FIN: makeDraft({
      gate: "FIN",
      baseRevision: 1,
      moves: {
        "w3|FIN": {
          plannedDate: "2026-12-10",
          changedAt: "2026-12-04T08:00:00.000Z",
          changedBy: "Yo · Draft",
        },
      },
    }),
  };

  const result = applyAllSharedDrafts(
    [lotActive, lotPassed, lotFin],
    drafts,
    new Map([
      ["FVAC", 3],
      ["FIN", 2],
    ]),
    "2026-12-04"
  );

  assert.equal(result.lots[0].plannedDate, "2026-12-08");
  assert.equal(result.lots[0].moveHistory?.[0].changedBy, "Tong · Draft");
  // Passed lot must NOT be moved back into draft date
  assert.equal(result.lots[1].plannedDate, "2026-12-04");
  // Stale FIN draft ignored
  assert.equal(result.lots[2].plannedDate, "2026-12-04");
  assert.deepEqual(
    result.boardCardOrder.get(JSON.stringify(["FVAC", "2026-12-08"])),
    ["card-b", "card-a"]
  );
  assert.deepEqual(
    result.passedDraftLots.map((n) => n.lotLabel).sort(),
    ["2605-002", "2605-099"]
  );
});

test("applyGateSharedDraft updates only the target gate and reverts cleanly on discard (null)", () => {
  const fvacLot = makeLot({ id: "w1|FVAC", gate: "FVAC", plannedDate: "2026-12-04" });
  const finLot = makeLot({ id: "w3|FIN", workKey: "w3", gate: "FIN", plannedDate: "2026-12-09" });
  const baselineById = new Map([
    [fvacLot.id, fvacLot],
    [finLot.id, makeLot({ id: "w3|FIN", workKey: "w3", gate: "FIN", plannedDate: "2026-12-04" })],
  ]);
  const initialOrder = new Map<string, string[]>([
    [JSON.stringify(["FIN", "2026-12-09"]), ["fin-1"]],
  ]);

  const applied = applyGateSharedDraft(
    [fvacLot, finLot],
    baselineById,
    initialOrder,
    "FVAC",
    makeDraft({
      moves: {
        "w1|FVAC": {
          plannedDate: "2026-12-07",
          changedAt: "2026-12-04T08:05:00.000Z",
          changedBy: "Yo · Draft",
        },
      },
      boardOrder: { "2026-12-07": ["fvac-2", "fvac-1"] },
    }),
    "2026-12-04"
  );

  assert.equal(applied.lots[0].plannedDate, "2026-12-07");
  // FIN lot and FIN order untouched
  assert.equal(applied.lots[1], finLot);
  assert.deepEqual(applied.boardCardOrder.get(JSON.stringify(["FIN", "2026-12-09"])), ["fin-1"]);
  assert.deepEqual(applied.boardCardOrder.get(JSON.stringify(["FVAC", "2026-12-07"])), ["fvac-2", "fvac-1"]);

  // Discard FVAC (draft = null) restores FVAC baseline without touching FIN
  const discarded = applyGateSharedDraft(
    applied.lots,
    baselineById,
    applied.boardCardOrder,
    "FVAC",
    null,
    "2026-12-04"
  );
  assert.equal(discarded.lots[0].plannedDate, "2026-12-04");
  assert.equal(discarded.lots[1], finLot);
  assert.equal(discarded.boardCardOrder.has(JSON.stringify(["FVAC", "2026-12-07"])), false);
  assert.deepEqual(discarded.boardCardOrder.get(JSON.stringify(["FIN", "2026-12-09"])), ["fin-1"]);
});

test("buildSharedNewLotKeys rebuilds NEW badge keys for synced lots across clients and refreshes", () => {
  const newLot = makeLot({ id: "w1|FVAC", gate: "FVAC", label: "2605-001", baseDate: "2026-12-06" });
  const existingLot = makeLot({ id: "w2|FVAC", workKey: "w2", gate: "FVAC", label: "2605-002", baseDate: "2026-12-06" });
  const passedLot = makeLot({ id: "w3|FVAC", workKey: "w3", gate: "FVAC", label: "2605-003", baseDate: "2026-12-06", passedGate: true });

  const keys = buildSharedNewLotKeys(
    [newLot, existingLot, passedLot],
    {
      FVAC: makeDraft({
        gate: "FVAC",
        baseRevision: 3,
        draftMode: "sync",
        syncLots: ["2605-001", "2605-003"],
      }),
    },
    new Map([["FVAC", 3]])
  );

  assert.equal(keys.has("FVAC|2605-001|2026-12-06"), true);
  assert.equal(keys.has("FVAC|2605-002|2026-12-06"), false);
  assert.equal(keys.has("FVAC|2605-003|2026-12-06"), false);
});

test("a shared reset draft returns active cards to their Summary Gate date but leaves passed cards on their saved date", () => {
  const active = makeLot({ id: "w1|FVAC", baseDate: "2026-12-15", savedDate: "2026-12-16", plannedDate: "2026-12-16" });
  const passed = makeLot({ id: "w2|FVAC", workKey: "w2", passedGate: true, baseDate: "2026-12-15", savedDate: "2026-12-16", plannedDate: "2026-12-16" });
  const result = applyGateSharedDraft([active, passed], new Map(), new Map(), "FVAC", makeDraft({ draftMode: "reset" }), "2026-12-14");
  assert.deepEqual(result.lots.map((lot) => [lot.id, lot.plannedDate]), [["w1|FVAC", "2026-12-15"], ["w2|FVAC", "2026-12-16"]]);
});

test("an Input WIP change by another planner names who, what and which gate", () => {
  assert.equal(needWipEventMessage({ action: "exclude", gate: "FVAC", prdName: "PRD-A", dueDate: "2026-12-22", by: "tong", byName: "Tong" }),
    "Tong removed PRD-A (Input WIP, due 2026-12-22) from FVAC");
  assert.equal(needWipEventMessage({ action: "restore", gate: "FVAC", prdName: "PRD-A", dueDate: "2026-12-22", by: "tong", byName: "" }),
    "tong restored PRD-A (Input WIP, due 2026-12-22) to FVAC");
  assert.equal(needWipEventMessage({ action: "restore", gate: "FADL", restoreAll: true, by: "tong", byName: "Tong" }),
    "Tong restored all Input WIP to FADL");
});

test("applyGateSharedDraft syncs nightOrder and clears saved night placements when a peer moves cards back to Day", () => {
  const lotA = makeLot({ id: "w1|FVAC", gate: "FVAC" });
  const baselineById = new Map([[lotA.id, lotA]]);
  const key = JSON.stringify(["FVAC", "2026-12-08"]);

  const withNight = applyGateSharedDraft(
    [lotA],
    baselineById,
    new Map(),
    "FVAC",
    makeDraft({
      boardOrder: { "2026-12-08": ["card-a", "card-b"] },
      nightOrder: { "2026-12-08": ["card-b"] },
    }),
    "2026-12-04",
  );
  assert.deepEqual([...(withNight.boardNightCards.get(key) ?? [])], ["card-b"]);

  // Peer moves card-b back to Day: boardOrder still present, nightOrder empty -> explicit empty Set overrides saved night
  const clearedNight = applyGateSharedDraft(
    withNight.lots,
    baselineById,
    withNight.boardCardOrder,
    "FVAC",
    makeDraft({
      boardOrder: { "2026-12-08": ["card-b", "card-a"] },
      nightOrder: {},
    }),
    "2026-12-04",
    withNight.boardNightCards,
  );
  assert.equal(clearedNight.boardNightCards.has(key), true);
  assert.equal(clearedNight.boardNightCards.get(key)?.size, 0);
});
