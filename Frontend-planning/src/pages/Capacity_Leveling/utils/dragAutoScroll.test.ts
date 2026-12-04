/// <reference types="node" />
import test from "node:test";
import assert from "node:assert/strict";
import {
  COLUMN_VERTICAL_AUTO_SCROLL,
  HORIZONTAL_AUTO_SCROLL,
  canScrollInDirection,
  computeAxisScrollSpeed,
  resolveVerticalScrollPlan,
  stepWithRemainder,
} from "./dragAutoScroll.ts";

test("computeAxisScrollSpeed stays 0 in the middle zone and ramps up near edges", () => {
  // Visible container from x = 100 to x = 1100 (width 1000, edgePx = 110)
  assert.equal(computeAxisScrollSpeed(600, 100, 1100, HORIZONTAL_AUTO_SCROLL), 0);
  assert.equal(computeAxisScrollSpeed(210, 100, 1100, HORIZONTAL_AUTO_SCROLL), 0);
  assert.equal(computeAxisScrollSpeed(990, 100, 1100, HORIZONTAL_AUTO_SCROLL), 0);

  // Near left edge -> negative speed, stronger closer to the border
  const leftGentle = computeAxisScrollSpeed(200, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  const leftStrong = computeAxisScrollSpeed(120, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  const leftEdge = computeAxisScrollSpeed(100, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  const leftPast = computeAxisScrollSpeed(40, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  assert.ok(leftGentle < 0);
  assert.ok(leftStrong < leftGentle);
  assert.equal(leftEdge, -HORIZONTAL_AUTO_SCROLL.maxSpeedPxPerSec);
  assert.equal(leftPast, -HORIZONTAL_AUTO_SCROLL.maxSpeedPxPerSec);

  // Near right edge -> positive speed, symmetric with left edge
  const rightGentle = computeAxisScrollSpeed(1000, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  const rightStrong = computeAxisScrollSpeed(1080, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  const rightEdge = computeAxisScrollSpeed(1100, 100, 1100, HORIZONTAL_AUTO_SCROLL);
  assert.ok(rightGentle > 0);
  assert.ok(rightStrong > rightGentle);
  assert.equal(rightEdge, HORIZONTAL_AUTO_SCROLL.maxSpeedPxPerSec);
  assert.ok(Math.abs(rightGentle + leftGentle) < 1e-9);
});

test("computeAxisScrollSpeed clamps edge zone on narrow viewports so zones never overlap", () => {
  // Span = 200px, maxZoneRatio = 0.28 -> zone = 56px (safe middle is [56, 144])
  assert.equal(computeAxisScrollSpeed(100, 0, 200, COLUMN_VERTICAL_AUTO_SCROLL), 0);
  assert.ok(computeAxisScrollSpeed(20, 0, 200, COLUMN_VERTICAL_AUTO_SCROLL) < 0);
  assert.ok(computeAxisScrollSpeed(180, 0, 200, COLUMN_VERTICAL_AUTO_SCROLL) > 0);
  assert.equal(computeAxisScrollSpeed(50, 100, 100, COLUMN_VERTICAL_AUTO_SCROLL), 0);
});

test("canScrollInDirection checks remaining scroll room", () => {
  assert.equal(canScrollInDirection({ scrollPos: 0, clientSize: 500, scrollSize: 1200 }, -200), false);
  assert.equal(canScrollInDirection({ scrollPos: 0, clientSize: 500, scrollSize: 1200 }, 200), true);
  assert.equal(canScrollInDirection({ scrollPos: 700, clientSize: 500, scrollSize: 1200 }, 200), false);
  assert.equal(canScrollInDirection({ scrollPos: 700, clientSize: 500, scrollSize: 1200 }, -200), true);
  assert.equal(canScrollInDirection({ scrollPos: 0, clientSize: 500, scrollSize: 500 }, 200), false);
});

test("resolveVerticalScrollPlan prioritizes revealing clipped board bottom, then column, then outer page", () => {
  // Board bottom is below the viewport -> scroll outer page down first without double-scrolling column
  assert.deepEqual(
    resolveVerticalScrollPlan({
      columnSpeedY: 300,
      outerSpeedY: 400,
      boardBottom: 920,
      outerVisibleBottom: 760,
    }),
    { columnSpeedY: 0, outerSpeedY: 400 }
  );

  // Board bottom is already visible -> scroll only the hovered day column
  assert.deepEqual(
    resolveVerticalScrollPlan({
      columnSpeedY: 300,
      outerSpeedY: 400,
      boardBottom: 750,
      outerVisibleBottom: 760,
    }),
    { columnSpeedY: 300, outerSpeedY: 0 }
  );

  // Column cannot scroll further (0) -> fall back to outer page container
  assert.deepEqual(
    resolveVerticalScrollPlan({
      columnSpeedY: 0,
      outerSpeedY: -350,
      boardBottom: 750,
      outerVisibleBottom: 760,
    }),
    { columnSpeedY: 0, outerSpeedY: -350 }
  );
});

test("stepWithRemainder accumulates sub-pixel movement smoothly and resets on stop or reversal", () => {
  // 90 px/s at ~120Hz (dt = 1/120s) = 0.75 px/frame -> 0, 1, 1, 1 = 3px over 4 frames
  let rem = 0;
  const deltas: number[] = [];
  for (let i = 0; i < 4; i++) {
    const step = stepWithRemainder(90, 1 / 120, rem);
    deltas.push(step.deltaPx);
    rem = step.nextRemainder;
  }
  assert.deepEqual(deltas, [0, 1, 1, 1]);
  assert.ok(Math.abs(rem) < 1e-9);

  // Reversing direction clears old positive remainder
  const reversed = stepWithRemainder(-90, 1 / 120, 0.8);
  assert.equal(reversed.deltaPx, 0);
  assert.ok(reversed.nextRemainder < 0);

  // Stopping clears remainder
  assert.deepEqual(stepWithRemainder(0, 1 / 60, 0.6), { deltaPx: 0, nextRemainder: 0 });
});
