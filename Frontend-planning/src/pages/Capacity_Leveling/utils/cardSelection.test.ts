/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import { nextCardSelection } from "./cardSelection.ts";

const visibleIds = ["a", "b", "c", "d", "e"];
const pick = (input: Partial<Parameters<typeof nextCardSelection>[0]> & { clickedId: string }) =>
  nextCardSelection({ current: new Set(), visibleIds, mode: "toggle", ...input });

test("a Ctrl click adds a card and a second one takes it out", () => {
  assert.deepEqual(pick({ clickedId: "b" }), { ids: ["b"], anchorId: "b" });
  assert.deepEqual(pick({ current: new Set(["b"]), clickedId: "d" }).ids, ["b", "d"]);
  assert.deepEqual(pick({ current: new Set(["b", "d"]), clickedId: "b" }).ids, ["d"]);
});

test("the highlighted card joins the first Ctrl or Shift click only", () => {
  assert.deepEqual(pick({ clickedId: "c", focusedId: "a" }).ids, ["a", "c"]);
  assert.deepEqual(pick({ clickedId: "a", focusedId: "a" }).ids, ["a"]);
  assert.deepEqual(pick({ clickedId: "c", focusedId: "a", current: new Set(["e"]) }).ids, ["e", "c"]);
  // A highlighted card that is hidden or already passed the gate cannot be selected.
  assert.deepEqual(pick({ clickedId: "c", focusedId: "gone" }).ids, ["c"]);
});

test("a Shift click selects every visible card in between, in both directions", () => {
  assert.deepEqual(pick({ mode: "range", current: new Set(["b"]), anchorId: "b", clickedId: "d" }).ids, ["b", "c", "d"]);
  assert.deepEqual(pick({ mode: "range", current: new Set(["d"]), anchorId: "d", clickedId: "b" }).ids.sort(), ["b", "c", "d"]);
  assert.deepEqual(pick({ mode: "range", focusedId: "a", clickedId: "c" }).ids, ["a", "b", "c"]);
  // Without a usable start it selects the clicked card and never clears the rest.
  assert.deepEqual(pick({ mode: "range", clickedId: "c" }).ids, ["c"]);
  assert.deepEqual(pick({ mode: "range", current: new Set(["a"]), anchorId: "gone", clickedId: "c" }).ids, ["a", "c"]);
});
