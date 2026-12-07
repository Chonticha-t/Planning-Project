import { useEffect } from "react";
import type React from "react";
import {
  COLUMN_VERTICAL_AUTO_SCROLL,
  HORIZONTAL_AUTO_SCROLL,
  OUTER_VERTICAL_AUTO_SCROLL,
  canScrollInDirection,
  computeAxisScrollSpeed,
  resolveVerticalScrollPlan,
  stepWithRemainder,
} from "../utils/dragAutoScroll";

const MAX_FRAME_DT_SEC = 0.05;
const COLUMN_HIT_PADDING_X = 4;
const COLUMN_HIT_PADDING_Y = 24;

function isVerticallyScrollableStyle(overflowY: string): boolean {
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function findOuterVerticalScroller(startEl: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = startEl.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    // Do not scroll page ancestors behind a fixed fullscreen overlay.
    if (style.position === "fixed") {
      return isVerticallyScrollableStyle(style.overflowY) && node.scrollHeight > node.clientHeight + 1
        ? node
        : null;
    }
    if (isVerticallyScrollableStyle(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }

  const root = document.scrollingElement as HTMLElement | null;
  if (root && root.scrollHeight > root.clientHeight + 1) {
    return root;
  }
  return null;
}

function findHoveredColumnScroller(
  boardEl: HTMLElement,
  clientX: number,
  clientY: number
): HTMLElement | null {
  const columns = boardEl.querySelectorAll<HTMLElement>("[data-day-col]");
  for (const colEl of columns) {
    const rect = colEl.getBoundingClientRect();
    if (
      clientX >= rect.left - COLUMN_HIT_PADDING_X &&
      clientX <= rect.right + COLUMN_HIT_PADDING_X &&
      clientY >= rect.top - COLUMN_HIT_PADDING_Y &&
      clientY <= rect.bottom + COLUMN_HIT_PADDING_Y
    ) {
      return colEl.querySelector<HTMLElement>("[data-day-scroll-body]");
    }
  }
  return null;
}

function applyInstantScroll(el: HTMLElement, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  const style = window.getComputedStyle(el);
  if (style.scrollBehavior === "smooth" && typeof el.scrollBy === "function") {
    el.scrollBy({ left: dx, top: dy, behavior: "instant" });
    return;
  }
  if (dx !== 0) el.scrollLeft += dx;
  if (dy !== 0) el.scrollTop += dy;
}

/**
 * Smoothly auto-scrolls the Capacity Leveling board horizontally (left/right across days)
 * and vertically (up/down inside the hovered day column and outer page container) while
 * a card is being dragged near container edges.
 */
export function useDragAutoScroll(
  boardRef: React.RefObject<HTMLElement | null>,
  active: boolean
): void {
  useEffect(() => {
    if (!active) return;

    let pointer: { x: number; y: number } | null = null;
    let rafId: number | null = null;
    let lastTime = 0;
    let remBoardX = 0;
    let remColY = 0;
    let remOuterY = 0;
    let lastColEl: HTMLElement | null = null;

    const resetAccumulators = () => {
      remBoardX = 0;
      remColY = 0;
      remOuterY = 0;
      lastColEl = null;
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTime = 0;
      pointer = null;
      resetAccumulators();
    };

    const tick = (now: number) => {
      rafId = null;
      const boardEl = boardRef.current;
      if (!pointer || !boardEl) {
        lastTime = 0;
        return;
      }

      const dtSec = lastTime > 0 ? Math.min(MAX_FRAME_DT_SEC, Math.max(0, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;

      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      const boardRect = boardEl.getBoundingClientRect();

      // 1. Horizontal auto-scroll on the day-column board container
      const boardVisLeft = Math.max(boardRect.left, 0);
      const boardVisRight = Math.min(boardRect.right, viewportW);
      let speedX = computeAxisScrollSpeed(pointer.x, boardVisLeft, boardVisRight, HORIZONTAL_AUTO_SCROLL);
      if (
        !canScrollInDirection(
          {
            scrollPos: boardEl.scrollLeft,
            clientSize: boardEl.clientWidth,
            scrollSize: boardEl.scrollWidth,
          },
          speedX
        )
      ) {
        speedX = 0;
      }

      // 2. Vertical auto-scroll: hovered day column + outer page container
      const outerEl = findOuterVerticalScroller(boardEl);
      const outerRect =
        outerEl && outerEl !== document.documentElement && outerEl !== document.body
          ? outerEl.getBoundingClientRect()
          : null;
      const outerVisTop = outerRect ? Math.max(outerRect.top, 0) : 0;
      const outerVisBottom = outerRect ? Math.min(outerRect.bottom, viewportH) : viewportH;

      let rawOuterSpeedY = 0;
      if (outerEl) {
        const candidate = computeAxisScrollSpeed(
          pointer.y,
          outerVisTop,
          outerVisBottom,
          OUTER_VERTICAL_AUTO_SCROLL
        );
        if (
          canScrollInDirection(
            {
              scrollPos: outerEl.scrollTop,
              clientSize: outerEl.clientHeight,
              scrollSize: outerEl.scrollHeight,
            },
            candidate
          )
        ) {
          rawOuterSpeedY = candidate;
        }
      }

      const colEl = findHoveredColumnScroller(boardEl, pointer.x, pointer.y);
      if (colEl !== lastColEl) {
        remColY = 0;
        lastColEl = colEl;
      }

      let rawColSpeedY = 0;
      if (colEl) {
        const colRect = colEl.getBoundingClientRect();
        const colVisTop = Math.max(colRect.top, outerVisTop);
        const colVisBottom = Math.min(colRect.bottom, outerVisBottom);
        const candidate = computeAxisScrollSpeed(
          pointer.y,
          colVisTop,
          colVisBottom,
          COLUMN_VERTICAL_AUTO_SCROLL
        );
        if (
          canScrollInDirection(
            {
              scrollPos: colEl.scrollTop,
              clientSize: colEl.clientHeight,
              scrollSize: colEl.scrollHeight,
            },
            candidate
          )
        ) {
          rawColSpeedY = candidate;
        }
      }

      const { columnSpeedY, outerSpeedY } = resolveVerticalScrollPlan({
        columnSpeedY: rawColSpeedY,
        outerSpeedY: rawOuterSpeedY,
        boardBottom: boardRect.bottom,
        outerVisibleBottom: outerVisBottom,
      });

      const stepX = stepWithRemainder(speedX, dtSec, remBoardX);
      remBoardX = stepX.nextRemainder;
      if (stepX.deltaPx !== 0) {
        applyInstantScroll(boardEl, stepX.deltaPx, 0);
      }

      const stepColY = stepWithRemainder(columnSpeedY, dtSec, remColY);
      remColY = stepColY.nextRemainder;
      if (colEl && stepColY.deltaPx !== 0) {
        applyInstantScroll(colEl, 0, stepColY.deltaPx);
      }

      const stepOuterY = stepWithRemainder(outerSpeedY, dtSec, remOuterY);
      remOuterY = stepOuterY.nextRemainder;
      if (outerEl && stepOuterY.deltaPx !== 0) {
        applyInstantScroll(outerEl, 0, stepOuterY.deltaPx);
      }

      if (speedX !== 0 || columnSpeedY !== 0 || outerSpeedY !== 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastTime = 0;
      }
    };

    const ensureLoop = () => {
      if (rafId === null && pointer) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const handleDragOver = (e: DragEvent) => {
      // Ignore synthetic (0, 0) drag coordinates emitted by some browsers during drag transitions.
      if (e.clientX === 0 && e.clientY === 0) return;
      pointer = { x: e.clientX, y: e.clientY };
      ensureLoop();
    };

    const handleDragLeave = (e: DragEvent) => {
      if (
        !e.relatedTarget &&
        (e.clientX <= 0 ||
          e.clientY <= 0 ||
          e.clientX >= window.innerWidth ||
          e.clientY >= window.innerHeight)
      ) {
        stopLoop();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") stopLoop();
    };

    document.addEventListener("dragover", handleDragOver, true);
    document.addEventListener("drop", stopLoop, true);
    document.addEventListener("dragend", stopLoop, true);
    document.addEventListener("dragleave", handleDragLeave, true);
    window.addEventListener("blur", stopLoop);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      stopLoop();
      document.removeEventListener("dragover", handleDragOver, true);
      document.removeEventListener("drop", stopLoop, true);
      document.removeEventListener("dragend", stopLoop, true);
      document.removeEventListener("dragleave", handleDragLeave, true);
      window.removeEventListener("blur", stopLoop);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [boardRef, active]);
}
