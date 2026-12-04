export interface EdgeScrollConfig {
  /** Edge hot-zone thickness in px (clamped to maxZoneRatio of the visible span). */
  edgePx: number;
  /** Maximum fraction of visible span each edge zone can take so opposing zones never overlap. */
  maxZoneRatio: number;
  /** Scroll speed in px/s right inside the edge threshold. */
  minSpeedPxPerSec: number;
  /** Scroll speed in px/s at or past the container boundary. */
  maxSpeedPxPerSec: number;
  /** Acceleration curve exponent (> 1 eases in gently and speeds up near the border). */
  exponent: number;
}

export const HORIZONTAL_AUTO_SCROLL: EdgeScrollConfig = {
  edgePx: 110,
  maxZoneRatio: 0.25,
  minSpeedPxPerSec: 160,
  maxSpeedPxPerSec: 960,
  exponent: 1.6,
};

export const COLUMN_VERTICAL_AUTO_SCROLL: EdgeScrollConfig = {
  edgePx: 76,
  maxZoneRatio: 0.28,
  minSpeedPxPerSec: 130,
  maxSpeedPxPerSec: 720,
  exponent: 1.5,
};

export const OUTER_VERTICAL_AUTO_SCROLL: EdgeScrollConfig = {
  edgePx: 72,
  maxZoneRatio: 0.22,
  minSpeedPxPerSec: 160,
  maxSpeedPxPerSec: 760,
  exponent: 1.5,
};

export interface ScrollBounds {
  scrollPos: number;
  clientSize: number;
  scrollSize: number;
}

/**
 * Returns true if the container still has scrollable distance in the direction of `speed`.
 */
export function canScrollInDirection(bounds: ScrollBounds, speed: number): boolean {
  if (speed < 0) return bounds.scrollPos > 0.5;
  if (speed > 0) return bounds.scrollPos + bounds.clientSize < bounds.scrollSize - 0.5;
  return false;
}

/**
 * Computes signed scroll velocity (px/s) along a single axis for a pointer coordinate
 * against the visible `[start, end]` range of a scroll container.
 * Negative = scroll left/up, positive = scroll right/down, 0 = inside safe middle zone.
 */
export function computeAxisScrollSpeed(
  pointer: number,
  start: number,
  end: number,
  config: EdgeScrollConfig
): number {
  const span = end - start;
  if (!Number.isFinite(pointer) || !Number.isFinite(span) || span <= 0) return 0;

  const zone = Math.min(config.edgePx, span * config.maxZoneRatio);
  if (zone <= 0) return 0;

  if (pointer < start + zone) {
    const depth = Math.min(1, Math.max(0, (start + zone - pointer) / zone));
    if (depth <= 0) return 0;
    const magnitude =
      config.minSpeedPxPerSec +
      (config.maxSpeedPxPerSec - config.minSpeedPxPerSec) * Math.pow(depth, config.exponent);
    return -magnitude;
  }

  if (pointer > end - zone) {
    const depth = Math.min(1, Math.max(0, (pointer - (end - zone)) / zone));
    if (depth <= 0) return 0;
    const magnitude =
      config.minSpeedPxPerSec +
      (config.maxSpeedPxPerSec - config.minSpeedPxPerSec) * Math.pow(depth, config.exponent);
    return magnitude;
  }

  return 0;
}

export interface VerticalScrollPlanInput {
  columnSpeedY: number;
  outerSpeedY: number;
  boardBottom: number;
  outerVisibleBottom: number;
}

export interface VerticalScrollPlan {
  columnSpeedY: number;
  outerSpeedY: number;
}

/**
 * Coordinates vertical auto-scroll between a hovered day column and the outer page container:
 * - When dragging down and the board's bottom is clipped below the viewport, scroll the outer
 *   page first to bring the full board into view before scrolling inside the column.
 * - Otherwise prefer scrolling the hovered day column (keeping the outer page steady), and
 *   fall back to the outer page once the column reaches its scroll limit or isn't scrollable.
 */
export function resolveVerticalScrollPlan({
  columnSpeedY,
  outerSpeedY,
  boardBottom,
  outerVisibleBottom,
}: VerticalScrollPlanInput): VerticalScrollPlan {
  if (outerSpeedY > 0 && boardBottom > outerVisibleBottom + 4) {
    return { columnSpeedY: 0, outerSpeedY };
  }
  if (columnSpeedY !== 0) {
    return { columnSpeedY, outerSpeedY: 0 };
  }
  if (outerSpeedY !== 0) {
    return { columnSpeedY: 0, outerSpeedY };
  }
  return { columnSpeedY: 0, outerSpeedY: 0 };
}

/**
 * Converts frame velocity into an integer pixel delta while preserving sub-pixel remainder
 * so slow scrolling stays smooth on high-refresh-rate displays.
 */
export function stepWithRemainder(
  velocityPxPerSec: number,
  dtSec: number,
  remainder: number
): { deltaPx: number; nextRemainder: number } {
  if (velocityPxPerSec === 0 || dtSec <= 0) {
    return { deltaPx: 0, nextRemainder: 0 };
  }
  const baseRemainder =
    remainder !== 0 && Math.sign(remainder) !== Math.sign(velocityPxPerSec) ? 0 : remainder;
  const raw = velocityPxPerSec * dtSec + baseRemainder;
  const deltaPx = Math.trunc(raw) || 0;
  return {
    deltaPx,
    nextRemainder: raw - deltaPx,
  };
}
