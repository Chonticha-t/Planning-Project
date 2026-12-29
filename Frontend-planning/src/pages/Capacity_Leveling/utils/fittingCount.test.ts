import assert from "node:assert/strict";
import test from "node:test";
import { fittingCount } from "./fittingCount.ts";

test("every button shows, with no room kept for the … button, when the row fits", () => {
  assert.equal(fittingCount([100, 100, 100], 30, 10, 320), 3);
  assert.equal(fittingCount([100, 100, 100], 30, 10, 319.7), 3);
  assert.equal(fittingCount([], 30, 10, 0), 0);
});

test("the buttons that do not fit leave room for the … button", () => {
  // 100 + 10 + 100 + 10 + 30 = 250
  assert.equal(fittingCount([100, 100, 100], 30, 10, 319), 2);
  assert.equal(fittingCount([100, 100, 100], 30, 10, 250), 2);
  assert.equal(fittingCount([100, 100, 100], 30, 10, 249), 1);
  assert.equal(fittingCount([100, 100, 100], 30, 10, 20), 0);
});

test("a short button never jumps ahead of a longer one that did not fit", () => {
  assert.equal(fittingCount([100, 200, 20], 30, 10, 200), 1);
});
