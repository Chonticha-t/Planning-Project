import assert from "node:assert/strict";
import test from "node:test";
import type { LotItem, LotStatus } from "../types";
import type { PlanUpdateItem } from "./levelingCalculations.ts";
import { countUpdates, describeUpdate, findSameCard, lotPlaceText, lotUpdatesOf, notNeededText } from "./lotUpdates.ts";
import { buildSelectionFromItems } from "./updateSelection.ts";

const GATES = ["AT-FVAC", "AT-FADL", "AT-FIN"];

const card = (over: Partial<LotItem> = {}): LotItem => ({
  id: "LOT:L1@2026-12-25|AT-FADL", gate: "AT-FADL", kind: "lot", gateState: "coming", label: "L1", product: "PRD-A", item: "24",
  dueDate: "2026-12-30", ...over,
} as LotItem);

const update = (over: Partial<PlanUpdateItem>): PlanUpdateItem => ({
  id: `${over.gate ?? "AT-FADL"}|${over.category ?? "date_changed"}|${over.lotNo ?? "L1"}`, category: "date_changed", gate: "AT-FADL",
  prdName: "PRD-A", lotNo: "L1", syncTokens: ["L1"], addedLotKeys: [], oldText: "", newText: "", badge: "26 days earlier", badgeTone: "blue",
  actionLabel: "Update", arriveBy: "2026-12-23", dueDate: "2026-12-30", processGroup: null, prdCategory: null, sortDate: "2026-12-23",
  ...over,
} as PlanUpdateItem);

const inputWip = (over: Partial<PlanUpdateItem> = {}) => update({
  category: "need_changed", lotNo: "Input WIP", syncTokens: ["NEED:PRD-A"], needChangeKind: "removed", oldQty: 20639, actionLabel: "Remove", ...over,
});

test("a lot shows its own updates on every gate, in board order", () => {
  const found = lotUpdatesOf(card(), [
    update({ gate: "AT-FIN", lotNo: "L1" }), update({ lotNo: "L2" }), update({ lotNo: "L1" }), update({ gate: "AT-FVAC", lotNo: "L1", category: "removed_wip" }),
  ], GATES);
  assert.deepEqual(found.own.map((group) => group.gate), GATES);
  assert.equal(countUpdates(found.own), 3);
  assert.deepEqual(found.inputWip, []);
});

test("Input WIP of the same product at the same gate is listed apart from the lot", () => {
  const found = lotUpdatesOf(card(), [
    inputWip(), inputWip({ gate: "AT-FIN" }), inputWip({ prdName: "PRD-B" }), update({ lotNo: "L1" }),
  ], GATES);
  assert.equal(countUpdates(found.own), 1);
  assert.deepEqual(found.inputWip.map((group) => [group.gate, group.items.length]), [["AT-FADL", 1]]);
});

test("a lot that replaces Input WIP owns that update; the product's other lots do not", () => {
  const replaced = inputWip({ category: "need_to_lot", lotNo: "L1, L3", lotNos: ["L1", "L3"], actionLabel: "Replace" });
  assert.equal(countUpdates(lotUpdatesOf(card(), [replaced], GATES).own), 1);
  const other = lotUpdatesOf(card({ label: "L2" }), [replaced], GATES);
  assert.deepEqual([countUpdates(other.own), countUpdates(other.inputWip)], [0, 1]);
});

test("an Input WIP card lists every due that its Apply changes at the gate", () => {
  const need = card({ id: "NEED:1", kind: "need", label: "Input WIP" });
  const found = lotUpdatesOf(need, [inputWip(), inputWip({ dueDate: "2027-01-15" }), inputWip({ gate: "AT-FIN", dueDate: "2027-01-15" })], GATES);
  assert.deepEqual(found.own.map((group) => [group.gate, group.items.length]), [["AT-FADL", 2]]);
  assert.deepEqual(found.inputWip, []);
});

test("Apply of one lot sends only that lot, per gate", () => {
  const { own } = lotUpdatesOf(card(), [update({}), update({ gate: "AT-FIN" }), update({ lotNo: "L2", syncTokens: ["L2"] })], GATES);
  const selection = buildSelectionFromItems(own.flatMap((group) => group.items), GATES);
  assert.deepEqual(selection.gates, ["AT-FADL", "AT-FIN"]);
  assert.deepEqual(selection.syncLotsByGate, { "AT-FADL": ["L1"], "AT-FIN": ["L1"] });
  assert.deepEqual([selection.selectedCount, selection.summaryText], [2, "Update 2"]);
});

test("Apply opens Past at the earliest past date of each gate", () => {
  const selection = buildSelectionFromItems([
    update({ pastDate: true, arriveBy: "2026-12-23" }), update({ pastDate: true, arriveBy: "2026-12-21" }), update({ gate: "AT-FIN" }),
  ], GATES);
  assert.deepEqual(selection.pastDateByGate, { "AT-FADL": "2026-12-21" });
});

test("updates are described with their old and new value", () => {
  assert.deepEqual(describeUpdate(update({ currentPlanDate: "2027-01-18", newPlanDate: "2026-12-23", pastDate: true })), {
    title: "Arrival date", from: "18/01/27", to: "23/12/26", detail: "26 days earlier · before today, so it goes to Past",
  });
  assert.deepEqual(describeUpdate(update({ category: "due_changed", oldDueDate: "2026-12-30", dueDate: "2027-01-05" })),
    { title: "SO due", from: "30/12/26", to: "05/01/27" });
  assert.deepEqual(describeUpdate(inputWip()),
    { title: "Input WIP no longer needed", detail: "20,639 pcs · Arrives 23/12/26 · Due 30/12/26" });
  assert.deepEqual(describeUpdate(inputWip({ needChangeKind: "qty", oldQty: 1000, newQty: 1500 })),
    { title: "Input WIP quantity", from: "1,000 pcs", to: "1,500 pcs", detail: "Due 30/12/26" });
});

const status = (over: Partial<LotStatus> = {}): LotStatus => ({
  inWip: true, procDisp: "AT-FPIC2", gate: "AT-FIN", inGate: true, summaryAt: null, notNeeded: null, ...over,
});

test("the place names the gate and the process, or what is known of them", () => {
  assert.equal(lotPlaceText(status()), "AT-FIN · AT-FPIC2");
  assert.equal(lotPlaceText(status({ gate: "FFPC", procDisp: "FFPC" })), "FFPC");
  assert.equal(lotPlaceText(status({ gate: null })), "AT-FPIC2");
  assert.equal(lotPlaceText(status({ gate: null, procDisp: null, inWip: false })), "Not in WIP");
});

test("a lot no SO due needs says why, with the numbers only when they explain it", () => {
  const text = (reason: "no_so" | "stock" | "other_lots" | "unknown", soBal: number | null = 30996, stock: number | null = 32704) =>
    notNeededText(status({ notNeeded: { reason, soBal, stock } }));
  assert.equal(notNeededText(status()), null);
  assert.equal(text("stock"), "Stock already covers the SO (32,704 pcs for 30,996 pcs).");
  // Stock of an earlier due covers this one, so its own numbers would read wrong.
  assert.equal(text("stock", 30996, 0), "Stock already covers every SO due of the product.");
  assert.equal(text("no_so"), "The product has no open SO due.");
  assert.equal(text("other_lots"), "Other lots in WIP already cover every SO due of the product.");
});

test("the open card is found again after its arrive date changed its id", () => {
  const moved = card({ id: "LOT:L1@2026-12-23|AT-FADL" });
  assert.equal(findSameCard([card({ id: "x", label: "L2" }), card({ id: "y", gate: "AT-FIN" }), moved], card()), moved);
  assert.equal(findSameCard([card({ id: "x", label: "L2" })], card()), null);
  // Two cards of the same lot on the gate: neither is surely the one that was open.
  assert.equal(findSameCard([moved, card({ id: "z" })], card()), null);
});
