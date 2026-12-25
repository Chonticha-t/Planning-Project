/// <reference types="node" />
// Run with: npm test  (Node's built-in runner; no browser needed)
import test from "node:test";
import assert from "node:assert/strict";
import { keepValidUndoSteps, readUndoSteps, storeUndoSteps, type StoredUndoSteps, type UndoBoardState, type UndoEntry } from "./undoSteps.ts";

const move = (id: string, cards: string[], from: string | null, to: string | null, gate = "FVAC"): UndoEntry => ({
  kind: "move", id, gate, undoLabel: "back", redoLabel: "move",
  beforeMoves: cards.map((cardId) => ({ cardId, plannedDate: from })),
  afterMoves: cards.map((cardId) => ({ cardId, plannedDate: to })),
});
const DAY = JSON.stringify(["FVAC", "2026-12-28"]);
const reorder = (id: string, before: string[] | null, after: string[], beforeNight: string[] | null = null, afterNight: string[] = []): UndoEntry => ({
  kind: "reorder", id, gate: "FVAC", date: "2026-12-28", undoLabel: "back", redoLabel: "queue",
  beforeOrder: before, afterOrder: after, beforeNight, afterNight,
});
// Every card is saved on 28/12.
const board = (dates: Record<string, string>, over: Partial<UndoBoardState> = {}): UndoBoardState => ({
  revisions: new Map([["FVAC", 3]]), dates: new Map(Object.entries(dates)), dateWithoutDraft: (id) => (id in dates ? "2026-12-28" : undefined),
  order: new Map(), nightCards: new Map(), ...over,
});
const stored = (undo: UndoEntry[], redo: UndoEntry[] = []): StoredUndoSteps => ({ user: "tong", revisions: { FVAC: 3 }, undo, redo });
const ids = (kept: ReturnType<typeof keepValidUndoSteps>) => [kept.undo.map((step) => step.id), kept.redo.map((step) => step.id)];

test("steps come back in order after a refresh, for one card moved twice and for undone steps", () => {
  const steps = stored(
    [move("1", ["A"], null, "2026-12-29"), move("2", ["B"], null, "2026-12-29"), move("3", ["A"], "2026-12-29", "2027-01-05")],
    [move("5", ["B"], "2027-01-06", "2027-01-07"), move("4", ["B"], "2026-12-29", "2027-01-06")],
  );
  assert.deepEqual(ids(keepValidUndoSteps(steps, board({ A: "2027-01-05", B: "2026-12-29" }))), [["1", "2", "3"], ["5", "4"]]);
});

test("a card another planner moved meanwhile loses its steps; other cards keep theirs", () => {
  const steps = stored([move("1", ["A"], null, "2026-12-29"), move("2", ["B"], null, "2026-12-29"), move("3", ["A"], "2026-12-29", "2027-01-05")]);
  assert.deepEqual(ids(keepValidUndoSteps(steps, board({ A: "2027-01-08", B: "2026-12-29" }))), [["2"], []]);
  // A card that left the board cannot be moved back, also when its step goes to the saved date.
  assert.deepEqual(ids(keepValidUndoSteps(stored([move("1", ["A", "GONE"], "2026-12-29", null)]), board({ A: "2026-12-28" }))), [[], []]);
});

test("a gate saved since then, here or by someone else, has nothing left to undo", () => {
  const steps = stored([move("1", ["A"], null, "2026-12-29"), move("2", ["S"], null, "2026-12-29", "FADL")]);
  const state = board({ A: "2026-12-29", S: "2026-12-29" }, { revisions: new Map([["FVAC", 4]]) });
  assert.deepEqual(ids(keepValidUndoSteps(steps, state)), [["2"], []]);
});

test("a step that never reached the server is dropped, the older ones on that card stay", () => {
  const steps = stored([move("1", ["A"], null, "2026-12-29"), move("2", ["A"], "2026-12-29", "2027-01-05")]);
  assert.deepEqual(ids(keepValidUndoSteps(steps, board({ A: "2026-12-29" }))), [["1"], []]);
});

test("a reorder comes back only while the day still has that order and night shift", () => {
  const steps = stored([reorder("1", null, ["B", "A"]), reorder("2", ["B", "A"], ["A", "B"], [], ["B", "A"])]);
  const day = (order: string[], night: string[]) => board({ A: "2026-12-28", B: "2026-12-28" }, { order: new Map([[DAY, order]]), nightCards: new Map([[DAY, new Set(night)]]) });
  assert.deepEqual(ids(keepValidUndoSteps(steps, day(["A", "B"], ["A", "B"]))), [["1", "2"], []]);
  assert.deepEqual(ids(keepValidUndoSteps(steps, day(["A", "B"], ["A"]))), [[], []]);
  // Undone completely: the day has no draft order any more, and Redo still works.
  assert.deepEqual(ids(keepValidUndoSteps(stored([], [reorder("2", ["B", "A"], ["A", "B"]), reorder("1", null, ["B", "A"])]), board({}))), [[], ["2", "1"]]);
});

test("steps are kept per tab for the planner who made them, and unreadable ones are ignored", (t) => {
  const items = new Map<string, string>();
  const holder = globalThis as unknown as { window?: unknown };
  assert.equal(readUndoSteps("tong"), null, "no storage at all");
  storeUndoSteps(stored([move("1", ["A"], null, "2026-12-29")]));
  holder.window = { sessionStorage: { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value), removeItem: (key: string) => items.delete(key) } };
  t.after(() => { delete holder.window; });
  const steps = stored([move("1", ["A"], null, "2026-12-29")]);
  storeUndoSteps(steps);
  assert.deepEqual(readUndoSteps("tong"), steps);
  assert.equal(readUndoSteps("other"), null);
  assert.equal(readUndoSteps(undefined), null);
  storeUndoSteps(stored([]));
  assert.equal(items.size, 0);
  items.set("planning-leveling-undo", "{broken");
  assert.equal(readUndoSteps("tong"), null);
});
