/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { LevelingData, LotItem } from "../../Capacity_Leveling/types";
import { applyBoardCardOrder, readBoardCardOrder, reorderBoardCards } from "../../Capacity_Leveling/utils/boardCardOrder.ts";
import {
  buildSaveOrderItems,
  computeOrderDiff,
  findDirtyOrderScopes,
  hasActiveInGateOrder,
  mergeInGateOrders,
  orderScopeKey,
} from "./inGateOrder.ts";
import type { InGateQueueOrder } from "../types";

const DAY = "2026-11-23";

function makeLot(
  name: string,
  overrides: Partial<LotItem> = {},
): LotItem {
  const gate = overrides.gate ?? "FVAC";
  const plannedDate = overrides.plannedDate ?? DAY;
  const kind = overrides.kind ?? "lot";
  const label = overrides.label ?? (kind === "need" ? "Need WIP" : `LOT-${name}`);
  const id = overrides.id ?? JSON.stringify([gate, plannedDate, kind, kind === "lot" ? label : `WORK-${name}`]);
  return {
    id,
    workKey: `WORK-${name}`,
    gate,
    product: `PRODUCT-${name}`,
    label,
    item: null,
    qty: 100,
    sheets: 10,
    kind,
    status: "production plan",
    gateState: "in_gate",
    processGroup: "EFPC_GEN",
    currentGate: gate,
    currentProc: "PROC-1",
    isHold: false,
    dueDate: "2026-11-28",
    arriveBy: plannedDate,
    mustOut: "2026-11-25",
    baseDate: plannedDate,
    plannedDate,
    savedDate: plannedDate,
    overdue: false,
    sourceChanged: false,
    prevGate: null,
    prevDate: null,
    nextGate: null,
    nextDate: null,
    loadMin: 300,
    leadDays: 1,
    standardShiftMin: { day: 450, night: 450 },
    passedGate: false,
    ...overrides,
  };
}

function capacitySnapshot(dayCap = 450, nightCap = 450): Pick<LevelingData, "capacity"> {
  return {
    capacity: {
      FVAC: {
        [DAY]: {
          off: false,
          hasOt: false,
          capacityMin: dayCap + nightCap,
          shifts: {
            day: { open: dayCap > 0, otOn: false, capacityMin: dayCap },
            night: { open: nightCap > 0, otOn: false, capacityMin: nightCap },
          },
        },
      },
    },
  };
}

test("Option A mergeInGateOrders overlays In Gate order on top of Capacity Leveling plan order and appends new lots", () => {
  const lotA = makeLot("A");
  const lotB = makeLot("B");
  const lotC = makeLot("C");
  const lotD = makeLot("D"); // Newly added in a newer Capacity Leveling plan version

  const planOrder = readBoardCardOrder([
    { gate: "FVAC", date: DAY, cardIds: [lotA.id, lotB.id, lotC.id, lotD.id] },
    { gate: "FADL", date: DAY, cardIds: [makeLot("X", { gate: "FADL" }).id] },
  ]);

  const inGateOrders: InGateQueueOrder[] = [
    {
      orderId: "ord-1",
      gate: "FVAC",
      date: DAY,
      planRevision: 10,
      revision: 2,
      // Saved under Plan v10 before lotD existed and before lotB was removed in Plan v11
      cardIds: [lotC.id, lotB.id, lotA.id],
      note: null,
      updatedBy: "planner",
      updatedAt: "2026-11-23T09:00:00.000Z",
    },
  ];

  const merged = mergeInGateOrders(planOrder, inGateOrders);
  // Plan v11 has [lotA, lotC, lotD] (lotB removed, lotD added)
  const ordered = applyBoardCardOrder([lotA, lotC, lotD], merged);
  assert.deepEqual(ordered.map((lot) => lot.label), ["LOT-C", "LOT-A", "LOT-D"]);
  // Unrelated gate keeps Capacity Leveling order untouched
  assert.ok(merged.has(orderScopeKey("FADL", DAY)));

  // Staging a reset for (FVAC, DAY) restores Capacity Leveling's plan order
  const resetMerged = mergeInGateOrders(planOrder, inGateOrders, new Set([orderScopeKey("FVAC", DAY)]));
  const resetOrdered = applyBoardCardOrder([lotA, lotC, lotD], resetMerged);
  assert.deepEqual(resetOrdered.map((lot) => lot.label), ["LOT-A", "LOT-C", "LOT-D"]);

  // Persisted reset (cardIds: []) is treated as inactive so planOrder applies automatically
  assert.equal(hasActiveInGateOrder(inGateOrders[0]), true);
  assert.equal(hasActiveInGateOrder({ ...inGateOrders[0], cardIds: [] }), false);
});

test("a saved In Gate queue shows as saved when its lots reached the gate after the plan was saved", () => {
  const arrived = { savedGateState: "coming", gateState: "in_gate", promotedToInGate: true } as const;
  const lotA = makeLot("A", arrived);
  const lotB = makeLot("B", arrived);
  const lotC = makeLot("C", arrived);
  const lotD = makeLot("D", { gateState: "coming" });
  const lotE = makeLot("E", { gateState: "coming" });
  const allLots = [lotA, lotB, lotC, lotD, lotE];
  const labels = (lots: readonly LotItem[]) => lots.map((lot) => lot.label);
  const planOrder = readBoardCardOrder([{ gate: "FVAC", date: DAY, cardIds: allLots.map((lot) => lot.id) }]);

  // Drag C to the front and A below the coming lot D, then save.
  let draft = reorderBoardCards(allLots, planOrder, [lotC.id], lotA.id, "before");
  draft = reorderBoardCards(allLots, draft, [lotA.id], lotD.id, "after");
  const shown = applyBoardCardOrder(allLots, draft);
  assert.deepEqual(labels(shown), ["LOT-C", "LOT-B", "LOT-D", "LOT-A", "LOT-E"]);

  // The API returns the saved queue as a new array.
  const reload = (cardIds: string[]): InGateQueueOrder[] => [{
    orderId: "ord-1", gate: "FVAC", date: DAY, planRevision: 10, revision: 1,
    cardIds: JSON.parse(JSON.stringify(cardIds)), note: null, updatedBy: "planner", updatedAt: "2026-11-23T09:00:00.000Z",
  }];
  const orders = reload(shown.map((lot) => lot.id));
  const saved = mergeInGateOrders(planOrder, orders);
  assert.deepEqual(labels(applyBoardCardOrder(allLots, saved)), labels(shown));
  assert.deepEqual(findDirtyOrderScopes(allLots, saved, new Map(saved)), []);

  // A lot pulled into the day after the queue was saved still goes behind the leading in-gate lots.
  const lotF = makeLot("F", arrived);
  assert.deepEqual(labels(applyBoardCardOrder([...allLots, lotF], saved)), ["LOT-C", "LOT-B", "LOT-F", "LOT-D", "LOT-A", "LOT-E"]);

  // Reset, staged or saved, returns to the plan, where lots that reached the gate still move up.
  const plan = readBoardCardOrder([{ gate: "FVAC", date: DAY, cardIds: [lotD.id, lotA.id, lotB.id, lotC.id, lotE.id] }]);
  const planShown = ["LOT-A", "LOT-B", "LOT-C", "LOT-D", "LOT-E"];
  assert.deepEqual(labels(applyBoardCardOrder(allLots, mergeInGateOrders(plan, orders, new Set([orderScopeKey("FVAC", DAY)])))), planShown);
  assert.deepEqual(labels(applyBoardCardOrder(allLots, mergeInGateOrders(plan, reload([])))), planShown);
});

test("findDirtyOrderScopes detects real changes and clears when moved back to original position", () => {
  const lotA = makeLot("A");
  const lotB = makeLot("B");
  const lotC = makeLot("C", { processGroup: "EFPC_AUTO" });
  const allLots = [lotA, lotB, lotC];
  const savedOrder = readBoardCardOrder([]);

  // Move C before A
  const moved = reorderBoardCards(allLots, savedOrder, [lotC.id], lotA.id, "before");
  const dirty = findDirtyOrderScopes(allLots, savedOrder, moved);
  assert.equal(dirty.length, 1);
  assert.deepEqual(dirty[0].beforeIds, [lotA.id, lotB.id, lotC.id]);
  assert.deepEqual(dirty[0].afterIds, [lotC.id, lotA.id, lotB.id]);

  // Move C back after B -> identical to original order -> no dirty scopes
  const reverted = reorderBoardCards(allLots, moved, [lotC.id], lotB.id, "after");
  assert.deepEqual(findDirtyOrderScopes(allLots, savedOrder, reverted), []);
});

test("computeOrderDiff reports 1-based moves and shift overflow transitions (pushedOut / nowFit)", () => {
  // Day = 450m, Night = 450m (total 900m)
  // lotA (400m) fits Day, lotB (400m) fits Night, lotC (400m) overflows -> Over
  const lotA = makeLot("A", { loadMin: 400 });
  const lotB = makeLot("B", { loadMin: 400 });
  const lotC = makeLot("C", { loadMin: 400 });
  const passed = makeLot("P", { loadMin: 400, passedGate: true });

  // Move lotC to top -> lotC fits Day (nowFit), lotA moves to Night, lotB overflows (pushedOut)
  // Also exclude an already-finished lot from 1-based active queue positions while preserving its shift impact.
  const finishedNotPassed = makeLot("F", { loadMin: 50, passedGate: false });
  const diff = computeOrderDiff(
    capacitySnapshot(500, 450),
    [passed, finishedNotPassed, lotA, lotB, lotC],
    [passed, finishedNotPassed, lotC, lotA, lotB],
    new Set([finishedNotPassed.id]),
  );
  assert.ok(diff);
  assert.deepEqual(
    diff.moves.map((m) => [m.lotId, m.from, m.to]),
    [
      ["LOT-C", 3, 1],
      ["LOT-A", 1, 2],
      ["LOT-B", 2, 3],
    ],
  );
  assert.deepEqual(diff.nowFit, ["LOT-C"]);
  assert.deepEqual(diff.pushedOut, ["LOT-B"]);
});

test("buildSaveOrderItems maps lot, need and unidentified cards cleanly", () => {
  const lot = makeLot("A");
  const need = makeLot("N", { kind: "need", label: "Need WIP" });
  const unidentified = makeLot("U", { kind: "unidentified", label: "No lot" });
  assert.deepEqual(buildSaveOrderItems([lot, need, unidentified]), [
    { cardId: lot.id, lotNo: "LOT-A", prdName: "PRODUCT-A", itemKind: "lot" },
    { cardId: need.id, lotNo: null, prdName: "PRODUCT-N", itemKind: "need" },
    { cardId: unidentified.id, lotNo: null, prdName: "PRODUCT-U", itemKind: "unidentified" },
  ]);
});
