/// <reference types="node" />
// Run with: npm test  (Node's built-in runner; no browser needed)
import test from "node:test";
import assert from "node:assert/strict";
import type { LotItem } from "../types";
import { buildGateSaveEntries, carryDraftToNewCards, gateMode, summarizeGateDrafts } from "./gateDraft.ts";

const lot = (gate: string, lotNo: string, dates: { base?: string; saved?: string; planned?: string } = {}): LotItem => {
  const base = dates.base ?? "2026-12-05";
  const saved = dates.saved ?? base;
  return {
    id: `LOT:${lotNo}@${base}|${gate}`, workKey: `LOT:${lotNo}@${base}`, gate, label: lotNo, kind: "lot",
    baseDate: base, savedDate: saved, plannedDate: dates.planned ?? saved,
  } as unknown as LotItem;
};
const id = (gate: string, date: string, lotNo: string) => JSON.stringify([gate, date, "lot", lotNo]);
const TODAY = "2026-12-01";

test("summarizes unsaved date moves, reordered days and live-source gates per gate in board order", () => {
  const lots = [
    lot("FADL", "A", { planned: "2026-12-07" }),
    lot("FADL", "B"),
    lot("FVAC", "C"), lot("FVAC", "D"),
    lot("FIN", "E", { saved: "2026-12-06" }),
  ];
  const fvacDay = JSON.stringify(["FVAC", "2026-12-05"]);
  const local = new Map([[fvacDay, [id("FVAC", "2026-12-05", "D"), id("FVAC", "2026-12-05", "C")]]]);
  const summary = summarizeGateDrafts(lots, lots.map((item) => ({ ...item, id: id(item.gate, item.plannedDate, item.label) })),
    new Map(), local, local.keys(), ["FVAC", "FADL", "FIN"]);
  assert.deepEqual(summary, [
    { gate: "FVAC", movedCards: 0, reorderedDays: 1, mode: "normal" },
    { gate: "FADL", movedCards: 1, reorderedDays: 0, mode: "normal" },
  ]);
  // After Reset to Required on FIN its cards are compared with the source date; Update Lots on MMOT
  // counts even without a moved card because the new lot list is not saved yet.
  assert.deepEqual(summarizeGateDrafts(lots, [], new Map(), new Map(), [], ["FVAC", "FADL", "FIN", "MMOT"],
    new Set(["FIN"]), new Set(["MMOT", "FIN"])).map((item) => [item.gate, item.movedCards, item.mode]),
  [["FADL", 1, "normal"], ["FIN", 1, "reset"], ["MMOT", 0, "sync"]]);
  // An order identical to the saved one is not a change.
  assert.deepEqual(summarizeGateDrafts([lot("FVAC", "C")], [{ ...lot("FVAC", "C"), id: id("FVAC", "2026-12-05", "C") }],
    new Map([[fvacDay, [id("FVAC", "2026-12-05", "C")]]]), new Map([[fvacDay, [id("FVAC", "2026-12-05", "C")]]]),
    [fvacDay], ["FVAC"]), []);
  assert.equal(gateMode("FIN", new Set(["FIN"]), new Set(["FIN"])), "reset");
});

test("save entries carry only the chosen gates, each with its base revision, mode, moves and order", () => {
  const lots = [
    lot("FADL", "A", { planned: "2026-12-07" }),                       // draft move
    lot("FVAC", "C", { saved: "2026-12-06", planned: "2026-12-08" }),  // not chosen: not sent
    lot("FIN", "E", { saved: "2026-11-20", base: "2026-11-18" }),       // past saved move: the server keeps it
    lot("FADL", "B"),                                                  // unmoved: not a move
  ];
  const boardLots = lots.map((item) => ({ ...item, id: id(item.gate, item.plannedDate, item.label) }));
  const effective = new Map([
    [JSON.stringify(["FADL", "2026-12-07"]), [id("FADL", "2026-12-07", "A")]],
    [JSON.stringify(["FVAC", "2026-12-08"]), [id("FVAC", "2026-12-08", "C")]],
  ]);
  const revisions: Record<string, number> = { FADL: 3, FIN: 1 };
  const entries = buildGateSaveEntries(lots, boardLots, effective, TODAY, ["FADL", "FIN"],
    (gate) => revisions[gate] ?? 0, (gate) => (gate === "FIN" ? "reset" : "normal"));
  assert.deepEqual(entries, [
    { gate: "FADL", baseRevision: 3, mode: "normal",
      moves: [{ workKey: "LOT:A@2026-12-05", gate: "FADL", plannedDate: "2026-12-07" }],
      boardCardOrder: [{ gate: "FADL", date: "2026-12-07", cardIds: [id("FADL", "2026-12-07", "A")] }] },
    { gate: "FIN", baseRevision: 1, mode: "reset", moves: [], boardCardOrder: [] },
  ]);
});

test("an unsaved draft follows its lot to the new card when Update Lots changes the arrive date", () => {
  const card = (lotNo: string, arriveBy: string, gate = "FVAC", kind = "lot") =>
    ({ id: `LOT:${lotNo}@${arriveBy}|${gate}`, gate, kind, lotNo: kind === "lot" ? lotNo : "" });
  const sync = new Set(["FVAC"]);
  const before = [card("L001", "2026-12-07"), card("L003", "2026-12-08")];
  const oldL003 = card("L003", "2026-12-08").id;
  const newL003 = card("L003", "2026-12-09").id;

  // L003 arrives 08 -> 09: its draft (and only its draft) moves to the new card id.
  assert.deepEqual([...carryDraftToNewCards([oldL003, card("L001", "2026-12-07").id], before,
    [card("L001", "2026-12-07"), card("L003", "2026-12-09")], sync)], [[newL003, oldL003]]);

  // Not carried: gate not synced, lot split into two cards, lot had two cards, new card already has a draft, Need WIP.
  const none = (...args: Parameters<typeof carryDraftToNewCards>) => carryDraftToNewCards(...args).size;
  assert.equal(none([oldL003], before, [card("L003", "2026-12-09")], new Set(["FADL"])), 0);
  assert.equal(none([oldL003], before, [card("L003", "2026-12-09"), card("L003", "2026-12-11")], sync), 0);
  assert.equal(none([oldL003], [...before, card("L003", "2026-12-12")], [card("L003", "2026-12-09")], sync), 0);
  assert.equal(none([oldL003, newL003], before, [card("L003", "2026-12-09")], sync), 0);
  const need = card("NEED", "2026-12-08", "FVAC", "need");
  assert.equal(none([need.id], [need], [card("NEED", "2026-12-09", "FVAC", "need")], sync), 0);
});
