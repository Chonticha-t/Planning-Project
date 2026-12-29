/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import type { LotItem } from "../../Capacity_Leveling/types";
import type { FinishedEvidence } from "../hooks/useFinishedToday";
import { gateOutput, outputHours, waitingLots, type OutputRow } from "./finishedPlan.ts";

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

const DAY = "2026-11-13";
const onDay = (label: string, extra: Partial<LotItem> = {}) => lot(label, { plannedDate: DAY, sheets: 24, nextGate: "GATE-B", ...extra });
const scan = (lotNo: string, extra: Partial<FinishedEvidence> = {}) => finished(lotNo, { workDate: DAY, shift: "D/S", ...extra });

test("OUTPUT says whether a lot finished on its planned day, late, early, or was not planned", () => {
  const plan = [onDay("DONE"), onDay("WAITING"), lot("EARLY", { plannedDate: "2026-11-15", sheets: 10 }), lot("LATE", { plannedDate: "2026-10-30", sheets: 8 })];
  assert.deepEqual(gateOutput(plan, [scan("DONE "), scan("EARLY"), scan("LATE"), scan("DROPPED")], DAY).map((row) => [row.lotNo, row.sheets, row.timing, row.planned]),
    [["DONE", 24, "On plan", "13/11"], ["EARLY", 10, "Early", "15/11"], ["LATE", 8, "Late", "30/10"], ["DROPPED", null, "Not in plan", ""]]);
});

test("OUTPUT lists only the lots that finished on the day, in the shift they finished in", () => {
  const plan = [onDay("DAY"), onDay("NIGHT"), onDay("BEFORE"), onDay("PASSED", { passedGate: true })];
  const rows = gateOutput(plan, [
    scan("DAY", { scannedAt: "2026-11-13T10:42:31.000" }),
    // After midnight the night shift still belongs to the factory day it started on.
    scan("NIGHT", { scannedAt: "2026-11-14T02:10:00.000", shift: "N/S" }),
    scan("BEFORE", { scannedAt: "2026-11-12T21:05:00.000", workDate: "2026-11-12", shift: "N/S" }),
  ], DAY);
  assert.deepEqual(rows.map((row) => [row.lotNo, row.shift, row.time]), [["DAY", "D/S", "10:42"], ["NIGHT", "N/S", "02:10"]]);
});

test("OUTPUT of a lot planned on several other days counts from the first, shows every date and guesses no quantity", () => {
  const plan = [lot("SPLIT", { id: "a", plannedDate: "2026-11-15", sheets: 5 }), lot("SPLIT", { id: "b", plannedDate: "2026-11-11", sheets: 7 })];
  const [row] = gateOutput(plan, [scan("SPLIT")], DAY);
  assert.deepEqual([row.timing, row.planned, row.sheets], ["Late", "11/11, 15/11", null]);
});

const at = (...times: string[]) => times.map((time) => ({ time }) as OutputRow);
const hoursOf = (...args: Parameters<typeof outputHours>) =>
  outputHours(...args).map((hour) => `${hour.from}-${hour.to}${hour.now ? " now" : ""}: ${hour.rows.map((row) => row.time).join(" ")}`.trim());

test("OUTPUT hours run from the shift's start to its last lot, oldest first, with quiet hours together", () => {
  assert.deepEqual(hoursOf(at("13:40", "13:05", "10:20"), "day", null),
    ["08:00-10:00:", "10:00-11:00: 10:20", "11:00-13:00:", "13:00-14:00: 13:05 13:40"]);
});

test("OUTPUT hours of the night shift go on past midnight", () => {
  assert.deepEqual(hoursOf(at("01:10", "20:30"), "night", null),
    ["20:00-21:00: 20:30", "21:00-01:00:", "01:00-02:00: 01:10"]);
});

test("OUTPUT hours of the running shift go on to the hour now, which stands alone; an ended shift stops at its last lot", () => {
  const now = 14 * 60 + 15;
  assert.deepEqual(hoursOf(at("09:10"), "day", now), ["08:00-09:00:", "09:00-10:00: 09:10", "10:00-14:00:", "14:00-15:00 now:"]);
  assert.deepEqual(hoursOf(at("08:10"), "day", 21 * 60), ["08:00-09:00: 08:10"]);
});
