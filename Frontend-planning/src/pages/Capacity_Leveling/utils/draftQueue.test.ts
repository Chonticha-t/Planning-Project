import test from "node:test";
import assert from "node:assert/strict";
import type { SharedDraftOpPayload } from "../hooks/api";
import type { SharedGateDraft } from "./sharedDraft.ts";
import {
  applyPendingChange,
  classifySendFailure,
  createDraftQueue,
  describeChanges,
  DraftChangedError,
  rejectedMessage,
  type DraftQueueEvent,
  type PendingChange,
} from "./draftQueue.ts";

const me = { by: "planner.a", byName: "Planner A", knownDraftAt: null };
const move = (lot: string, plannedDate: string | null, baseRevision = 5): SharedDraftOpPayload =>
  ({ type: "move", baseRevision, moves: [{ cardId: `LOT:${lot}`, plannedDate, fromDate: "2027-01-06", lotLabel: lot, product: "P1" }] });
const discard: SharedDraftOpPayload = { type: "discard" };
const offline = new Error("Network Error");
const answer = (status: number, code?: string, message?: string) => Object.assign(new Error(String(status)), { response: { status, data: { code, message } } });
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A queue on a fake server: each send waits until the test answers it, and time moves only when asked. */
const bench = () => {
  const sent: { change: PendingChange; ok: () => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  const events: DraftQueueEvent<string>[] = [];
  const timers: { callback: () => void; ms: number }[] = [];
  const queue = createDraftQueue<string>({
    send: (change) => new Promise((resolve, reject) => {
      sent.push({ change, ok: async () => { resolve("saved"); await tick(); }, fail: async (error) => { reject(error); await tick(); } });
    }),
    onEvent: (event) => events.push(event),
    setTimer: (callback, ms) => { const timer = { callback, ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer as never); if (at >= 0) timers.splice(at, 1); },
    now: () => "2026-12-25T08:00:00.000Z",
  });
  const names = () => sent.map(({ change }) => describeChanges([change]));
  const wake = async () => { const timer = timers.shift(); assert.ok(timer, "no retry is planned"); timer.callback(); await tick(); return timer.ms; };
  return { queue, sent, events, timers, names, wake, kinds: () => events.map((event) => event.type) };
};

test("a change is stored at once and nothing is shown while all goes well", async () => {
  const { queue, sent, kinds, timers } = bench();
  const seen: number[] = [];
  queue.watch((status) => seen.push(status.count));
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  assert.equal(sent.length, 1);
  await sent[0].ok();
  assert.deepEqual(kinds(), ["stored"]);
  assert.deepEqual(seen, [0]);
  assert.deepEqual([queue.pendingGates(), timers.length], [[], 0]);
});

test("changes of one gate are sent one at a time in order; another gate does not wait for them", async () => {
  const { queue, sent, names } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  queue.push("FVAC", move("L2", "2027-01-08"), me);
  queue.push("FIN", move("L3", "2027-01-08"), me);
  assert.deepEqual(names(), ["L1", "L3"]);
  await sent[0].ok();
  assert.deepEqual(names(), ["L1", "L3", "L2"]);
});

test("while the server cannot be reached the changes stay counted and are sent again in order until stored", async () => {
  const { queue, sent, names, kinds, wake, timers } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  await sent[0].fail(offline);
  assert.deepEqual(queue.status(), { count: 1, waitingFor: "connection" });
  queue.push("FVAC", move("L2", "2027-01-07"), me);
  assert.deepEqual(names(), ["L1", "L1"], "L2 must not overtake L1");
  assert.equal(queue.status().count, 2);
  await sent[1].fail(answer(503, "UNAVAILABLE"));
  assert.equal(timers.length, 1, "one retry is planned, not one per change");
  const waits = [await wake()];
  await sent[2].fail(offline);
  waits.push(await wake());
  assert.deepEqual(waits, [2000, 4000]);
  await sent[3].ok();
  await sent[4].ok();
  assert.deepEqual(names(), ["L1", "L1", "L1", "L1", "L2"]);
  assert.deepEqual(kinds(), ["waiting", "stored", "stored", "recovered"], "the planner is told once, then once when it is over");
  assert.deepEqual([queue.status(), timers.length], [{ count: 0, waitingFor: null }, 0]);
});

test("retryNow sends at once when the network is back, and never the same change twice at a time", async () => {
  const { queue, sent } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  await sent[0].fail(offline);
  queue.retryNow();
  queue.retryNow();
  assert.equal(sent.length, 2);
});

test("after a lost login nothing is sent until the same planner signs in; another planner's changes are refused", async () => {
  const { queue, sent, events, timers } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  await sent[0].fail(answer(401));
  assert.deepEqual([queue.status(), timers.length], [{ count: 1, waitingFor: "sign-in" }, 0]);
  queue.signedIn("planner.a");
  assert.equal(sent.length, 2);
  assert.equal(queue.status().count, 1, "still counted until it is stored");
  await sent[1].fail(answer(401));
  queue.signedIn("planner.b");
  assert.equal(sent.length, 2);
  const last = events[events.length - 1];
  assert.deepEqual(last.type === "rejected" && [last.gate, last.reason], ["FVAC", "other-user"]);
  assert.deepEqual(queue.status(), { count: 0, waitingFor: null });
});

test("when someone saved the gate first, every waiting change of that gate is given back and named; other gates go on", async () => {
  const { queue, sent, events } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  queue.push("FVAC", move("L2", "2027-01-08"), me);
  queue.push("FIN", move("L3", "2027-01-08"), me);
  await sent[0].fail(answer(409, "GATE_REVISION_CONFLICT", "Someone saved FVAC (Version 6)."));
  const event = events[0];
  assert.ok(event.type === "rejected");
  assert.equal(rejectedMessage(event), "Not stored on FVAC: L1, L2. Someone saved FVAC first. The board shows the saved plan, please do it again.");
  assert.deepEqual(queue.pendingGates(), ["FIN"]);
});

test("a change the server refuses is given back alone; a database without shared drafts keeps it on the screen", async () => {
  const { queue, sent, events, names } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  queue.push("FVAC", move("L2", "2027-01-08"), me);
  await sent[0].fail(answer(400, "INVALID_REQUEST", "Invalid planned date."));
  const event = events[0];
  assert.ok(event.type === "rejected");
  assert.equal(rejectedMessage(event), "Not stored on FVAC: L1. Invalid planned date. The board shows what is stored.");
  assert.deepEqual(names(), ["L1", "L2"]);
  await sent[1].fail(answer(503, "SCHEMA_NOT_READY"));
  assert.deepEqual([events[1].type, queue.pendingGates()], ["unavailable", []]);
});

test("a save holds its gates: a saved gate needs its changes no more, one that was not saved sends them", async () => {
  const { queue, sent, kinds } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  queue.push("FIN", move("L2", "2027-01-08"), me);
  queue.push("FIN", move("L3", "2027-01-08"), me);
  queue.hold(["FVAC", "FIN"]);
  await sent[0].fail(answer(409, "GATE_REVISION_CONFLICT"));
  await sent[1].ok();
  assert.deepEqual([kinds(), sent.length], [["stored"], 2], "our own save is not reported as someone else's, and nothing is sent beside it");
  queue.release(["FVAC", "FIN"], ["FVAC"]);
  assert.deepEqual([queue.pendingGates(), sent.length], [["FIN"], 3]);
});

test("a save waits for the change that is already on its way and gets its answer; one that failed gives none", async () => {
  const { queue, sent } = bench();
  assert.equal((await queue.hold(["MBLK"])).size, 0, "nothing on its way: no waiting");
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  queue.push("FIN", move("L2", "2027-01-08"), me);
  queue.push("FVAC", move("L3", "2027-01-08"), me);
  let answers: Map<string, string> | null = null;
  void queue.hold(["FVAC", "FIN"]).then((result) => { answers = result; });
  await sent[0].ok();
  assert.equal(answers, null, "FIN is still on its way");
  await sent[1].fail(offline);
  assert.deepEqual([...(answers ?? [])], [["FVAC", "saved"]]);
  assert.equal(sent.length, 2, "L3 is not sent while the gate is being saved");
});

test("a gate is busy while a change waits or is on its way, and while it is being saved", async () => {
  const { queue, sent } = bench();
  assert.equal(queue.isBusy("FVAC"), false);
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  assert.equal(queue.isBusy("FVAC"), true);
  await sent[0].ok();
  assert.equal(queue.isBusy("FVAC"), false);
  void queue.hold(["FVAC"]);
  assert.equal(queue.isBusy("FVAC"), true);
  queue.release(["FVAC"], ["FVAC"]);
  assert.equal(queue.isBusy("FVAC"), false);
});

test("a discard replaces what waited before it, and is dropped when a colleague's save already cleared the draft", async () => {
  const { queue, sent, names, events } = bench();
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  await sent[0].fail(offline);
  queue.push("FVAC", move("L2", "2027-01-08"), me); // sends L1 again
  queue.push("FVAC", discard, me);
  await sent[1].ok();
  assert.deepEqual(names(), ["L1", "L1", "discard"]);
  await sent[2].fail(new DraftChangedError());
  const event = events[events.length - 1];
  assert.ok(event.type === "rejected");
  assert.equal(rejectedMessage(event), "Not stored on FVAC: discard. Someone changed FVAC in the meantime. Check the board, then do it again.");
  queue.push("FIN", move("L3", "2027-01-08"), me);
  queue.push("FIN", discard, me);
  queue.dropDiscards(["FIN"]);
  await sent[3].ok();
  assert.equal(sent.length, 4);
});

const serverDraft = (overrides: Partial<SharedGateDraft> = {}): SharedGateDraft => ({
  gate: "FVAC", baseRevision: 5, draftSeq: 3, draftMode: "normal", boardOrder: {}, nightOrder: {}, syncLots: [],
  moves: { "LOT:L9": { plannedDate: "2027-01-09", changedAt: "2026-12-25T07:00:00.000Z", changedBy: "Planner B · Draft" } },
  updatedBy: "planner.b", updatedByName: "Planner B", updatedAt: "2026-12-25T07:00:00.000Z", ...overrides,
});

test("overlay shows a colleague's draft together with the changes still on their way, on the same version only", () => {
  const { queue } = bench();
  const draft = serverDraft();
  assert.equal(queue.overlay("FVAC", draft, 5), draft, "nothing waiting: the server's draft as it is");
  queue.push("FVAC", move("L1", "2027-01-08"), me);
  const both = queue.overlay("FVAC", draft, 5)!;
  assert.deepEqual(Object.entries(both.moves).map(([id, item]) => [id, item.plannedDate]), [["LOT:L9", "2027-01-09"], ["LOT:L1", "2027-01-08"]]);
  assert.deepEqual([both.updatedBy, Object.keys(draft.moves)], ["planner.b", ["LOT:L9"]], "the server's own draft is not touched");
  assert.equal(queue.overlay("FVAC", null, 5)!.moves["LOT:L1"].plannedDate, "2027-01-08");
  assert.equal(queue.overlay("FVAC", null, 6), null, "made on an older version: not shown on the new one");
});

test("applyPendingChange follows the server's rules for every kind of change", () => {
  const on = (draft: SharedGateDraft | null, op: SharedDraftOpPayload) =>
    applyPendingChange(draft, { id: 1, gate: "FVAC", op, ...me, queuedAt: "2026-12-25T08:00:00.000Z" });
  assert.equal(on(serverDraft(), move("L9", null)), null, "an undo of the only move leaves no draft");
  const order: SharedDraftOpPayload = { type: "reorder", baseRevision: 5, date: "2027-01-08", cardIds: ["b", "a"], nightCardIds: ["a"] };
  const ordered = on(null, order)!;
  assert.deepEqual([ordered.boardOrder, ordered.nightOrder], [{ "2027-01-08": ["b", "a"] }, { "2027-01-08": ["a"] }]);
  assert.equal(on(ordered, { ...order, cardIds: null, nightCardIds: null }), null);
  const synced = on(serverDraft({ draftMode: "sync", syncLots: ["L2"] }), { type: "sync", baseRevision: 5, syncLots: ["L1"] })!;
  assert.deepEqual([synced.draftMode, synced.syncLots], ["sync", ["L1", "L2"]]);
  assert.deepEqual(on(serverDraft({ draftMode: "sync" }), { type: "sync", baseRevision: 5, syncLots: ["L1"] })!.syncLots, [], "a full update stays full");
  const reset = on(serverDraft(), { type: "reset", baseRevision: 5 })!;
  assert.deepEqual([reset.draftMode, reset.moves], ["reset", {}]);
  assert.equal(on(serverDraft(), discard), null);
});

test("failures are sorted by what can be done about them, and changes are named for the planner", () => {
  const kind = (error: unknown) => classifySendFailure(error).kind;
  assert.deepEqual(
    [offline, answer(500), answer(503, "UNAVAILABLE"), answer(429), answer(401), answer(403), answer(400), answer(409, "GATE_REVISION_CONFLICT")].map(kind),
    ["retry", "retry", "retry", "retry", "sign-in", "refused", "refused", "conflict"]
  );
  const change = (op: SharedDraftOpPayload): PendingChange => ({ id: 1, gate: "FVAC", op, ...me, queuedAt: "" });
  const need: SharedDraftOpPayload = { type: "move", baseRevision: 5, moves: [{ cardId: "NEED:x", plannedDate: null, lotLabel: "Input WIP", product: "JDTZ-112MW-6C" }] };
  assert.equal(describeChanges([change(need), change({ type: "reorder", baseRevision: 5, date: "2027-01-08", cardIds: null })]), "JDTZ-112MW-6C Input WIP, queue order of 08/01");
  assert.equal(describeChanges(["1", "2", "3", "4", "5", "6"].map((lot) => change(move(lot, null)))), "1, 2, 3, 4 +2 more");
});
