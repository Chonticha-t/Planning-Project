/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { LotItem } from "../../Capacity_Leveling/types";
import type { FinishedEvidence } from "../hooks/useFinishedToday";
import { waitingLots } from "./finishedPlan.ts";

const lot = (label: string, extra: Partial<LotItem> = {}) =>
  ({ id: label, gate: "GATE-A", label, product: "PRODUCT-A", kind: "lot", passedGate: false, ...extra }) as LotItem;
const finished = (lotNo: string, extra: Partial<FinishedEvidence> = {}): FinishedEvidence => ({
  id: `scan:${lotNo}`, product: "PRODUCT-A", lotNo, gate: "GATE-A", nextGate: "GATE-B", currentProcess: "PROCESS-B",
  scannedAt: "2026-11-13T22:56:00.000", scanType: "SCAN IN", processGroup: "EFPC_GEN", sourceUpdatedAt: null, ...extra,
});
const labels = (lots: readonly LotItem[]) => lots.map((item) => item.label);

test("finished and passed lots leave the queue; the rest keep the plan order and their data", () => {
  const plan = [lot("FIRST"), lot("DONE"), lot("PASSED", { passedGate: true }), lot("LAST")];
  const queue = waitingLots(plan, [finished("DONE")]);
  assert.deepEqual(labels(queue), ["FIRST", "LAST"]);
  assert.equal(queue[0], plan[0]);
});

test("a finished lot leaves the queue whatever product name the scan carries, and spaces are ignored", () => {
  assert.deepEqual(waitingLots([lot("DONE ")], [finished(" DONE", { product: "PRODUCTA" })]), []);
});

test("a scan of another lot or at another gate removes nothing", () => {
  const plan = [lot("WAITING")];
  assert.deepEqual(waitingLots(plan, [finished("UNKNOWN"), finished("WAITING", { gate: "GATE-C" })]), plan);
});

test("Need WIP and unidentified cards are never finished by a scan", () => {
  const plan = [lot("SAME", { id: "need", kind: "need" }), lot("SAME", { id: "unknown", kind: "unidentified" })];
  assert.deepEqual(waitingLots(plan, [finished("SAME")]), plan);
});
