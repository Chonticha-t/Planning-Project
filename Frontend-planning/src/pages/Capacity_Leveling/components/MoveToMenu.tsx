import React, { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { CalendarArrowUp, ChevronDown } from "lucide-react";
import type { DayGateLoad, LevelingData, LotItem } from "../types";
import { cellPct, lateLotsOn, loadStatus } from "../utils/levelingCalculations";

interface MoveToMenuProps {
  /** Cards to move; all belong to the same gate. */
  lots: LotItem[];
  gate: string;
  /** Days on which the gate is open. */
  days: DayGateLoad[];
  data: LevelingData;
  plannedIndex: Map<string, string>;
  onMove: (lots: LotItem[], targetDate: string) => void;
}

const PCT_CLASS = { green: "text-emerald-600", yellow: "text-amber-600", red: "text-rose-600" } as const;

/** "Move to" button of the board's action bars: picking a day moves the cards straight away. */
export const MoveToMenu: React.FC<MoveToMenuProps> = ({ lots, gate, days, data, plannedIndex, onMove }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes this menu only; it must not also clear the selection or leave full view.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  // Open the list at the day the cards are on now, not always at today.
  const fromDate = lots.reduce((min, lot) => (lot.plannedDate < min ? lot.plannedDate : min), lots[0].plannedDate);
  useEffect(() => {
    const menu = menuRef.current;
    const day = open ? menu?.querySelector<HTMLElement>("[data-from]") : null;
    if (menu && day) menu.scrollTop = day.offsetTop - menu.clientHeight / 3;
  }, [open, fromDate]);

  // From this day on at least one of the cards finishes late.
  const firstLateDate = useMemo(
    () => (open ? days.find((day) => lateLotsOn(lots, day.date, plannedIndex, data).length > 0)?.date : undefined),
    [open, days, lots, plannedIndex, data]
  );

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#4f46e5] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4338ca]"
      >
        <CalendarArrowUp size={13} className="shrink-0" />
        <span>Move to</span>
        <ChevronDown size={13} className={`shrink-0 transition-transform ${open ? "" : "rotate-180"}`} />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Move to day"
          className="thin-scrollbar absolute bottom-full left-1/2 z-[120] mb-2.5 max-h-72 w-60 -translate-x-1/2 overflow-y-auto rounded-xl border border-base-300 bg-base-100 p-1.5 shadow-xl"
        >
          {days.map((day) => {
            const pct = cellPct(day.gates[gate]);
            const isCurrent = lots.every((lot) => lot.plannedDate === day.date);
            return (
              <React.Fragment key={day.date}>
                {day.date === firstLateDate && (
                  <div role="presentation" className="mt-1 border-t border-base-300 px-2.5 pb-1 pt-2 text-[10.5px] font-semibold text-rose-600">
                    Finishes late from here
                  </div>
                )}
                <button
                  type="button"
                  role="menuitem"
                  data-from={day.date === fromDate ? "" : undefined}
                  disabled={isCurrent}
                  onClick={() => {
                    setOpen(false);
                    onMove(lots, day.date);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs tabular-nums text-base-content transition-colors hover:bg-base-200/70 disabled:cursor-default disabled:text-base-content/40 disabled:hover:bg-transparent"
                >
                  <span className="w-8 shrink-0 text-[11px] font-semibold text-base-content/55">{dayjs(day.date).format("ddd")}</span>
                  <span className="font-semibold">{dayjs(day.date).format("DD/MM")}</span>
                  {isCurrent && <span className="text-[11px]">now here</span>}
                  <span className={`ml-auto font-bold ${pct === null ? "text-base-content/40" : PCT_CLASS[loadStatus(pct)]}`}>
                    {pct === null ? "—" : `${pct}%`}
                  </span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};
