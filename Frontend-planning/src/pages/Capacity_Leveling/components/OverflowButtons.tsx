import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Ellipsis } from "lucide-react";
import { fittingCount } from "../utils/fittingCount";

const MORE_CLASS = "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer";

const isOn = (child: React.ReactNode) =>
  React.isValidElement<{ "aria-pressed"?: boolean }>(child) && child.props["aria-pressed"] === true;

/**
 * Toggle buttons on one line. Those that do not fit go into the menu of a "…" button, which is colored while one of
 * them is on. It takes the width its flex row has left, so it never runs under what stands beside it.
 */
export function OverflowButtons({ label, children }: { label: string; children: React.ReactNode }) {
  const buttons = React.Children.toArray(children);
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(buttons.length);
  const [open, setOpen] = useState(false);
  const hidden = buttons.slice(shown);
  const menuOpen = open && hidden.length > 0;

  // An unseen copy of every button gives the widths, also of those in the menu; it resizes when a count changes.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const fit = () => {
      const widths = [...measure.children].map((child) => child.getBoundingClientRect().width);
      const more = widths.pop() ?? 0;
      const count = fittingCount(widths, more, parseFloat(getComputedStyle(measure).columnGap) || 0, row.getBoundingClientRect().width);
      // A filter turned on in the menu can make room on the line; its button stays in the menu until that closes.
      setShown((prev) => (menuOpen ? Math.min(prev, count) : count));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Escape closes the menu only: the board listens on window to leave full view.
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <div ref={rowRef} className="relative flex min-w-7 flex-1 items-center gap-2">
      <div aria-hidden="true" className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
        <div ref={measureRef} className="flex w-max items-center gap-2">
          {buttons}
          <span className={MORE_CLASS} />
        </div>
      </div>

      {buttons.slice(0, shown)}

      {hidden.length > 0 && (
        <div ref={moreRef} className="relative shrink-0">
          <button
            type="button"
            aria-label={label}
            aria-expanded={menuOpen}
            title={`${label} (${hidden.length})`}
            onClick={() => setOpen(!menuOpen)}
            className={`${MORE_CLASS} ${
              hidden.some(isOn)
                ? "bg-[#eef2ff] border-primary text-primary"
                : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
            }`}
          >
            <Ellipsis size={14} />
          </button>
          {menuOpen && (
            <div
              role="group"
              aria-label={label}
              className="absolute right-0 top-full z-[110] mt-1 flex w-max min-w-36 flex-col gap-1 rounded-xl border border-base-300 bg-base-100 p-1.5 shadow-xl [&>button]:w-full [&>button]:justify-between"
            >
              {hidden}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
