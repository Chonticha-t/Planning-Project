import React, { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { Moon, Sun, X } from "lucide-react";
import type { CapacityDay, DayGateLoad, LoadStatus } from "../types";
import { cellPct, loadStatus, otText } from "../utils/levelingCalculations";
import { adviseMpDay, mpAdviceText, mpLineMin, mpLongestMin, mpOverGroups, mpShifts, planMpLines, type MpDay, type MpLot } from "../utils/mpLines";

interface GateDaySummaryCardProps {
  /** The Gate Load by Day cell that was clicked; the card is open while both are set. */
  gate: string | null;
  date: string | null;
  grid: DayGateLoad[];
  capacity: Record<string, Record<string, CapacityDay>>;
  /** The day's lines and people per MP group; absent on a day without lots. */
  mpDay?: MpDay;
  onClose: () => void;
  onOpenCapacity: (gate: string) => void;
  /** Scrolls the Gate Arrival Board to the day; absent while the board is not shown. */
  onShowOnBoard?: (date: string) => void;
}

const SHIFTS = [
  { code: "day", name: "Day Shift", Icon: Sun, tone: "text-amber-500" },
  { code: "night", name: "Night Shift", Icon: Moon, tone: "text-indigo-500" },
] as const;
const INK: Record<LoadStatus, string> = { green: "text-emerald-700", yellow: "text-amber-700", red: "text-rose-600" };
const lotsText = (n: number) => `${n} ${n === 1 ? "lot" : "lots"}`;

const minText = (value: number) => Math.round(value).toLocaleString("en-US");

// Every bar of the dialog shares these columns and one scale, so a lot can be compared with a line by eye.
const ROW = "grid grid-cols-[108px_1fr_64px] items-center gap-4";
const FILL = "bg-[#6366f1]";
/** Minutes the full bar width stands for: the longest line, or the longest lot that no line can take. */
const scaleOf = (day: MpDay) => Math.max(1,
  ...SHIFTS.flatMap(({ code }) => {
    const shift = day.plan.shifts[code];
    return shift.open ? [shift.lineMin, ...shift.lineList.map((line) => mpLineMin(shift, line))] : [];
  }),
  ...mpOverGroups(day).filter((group) => group.tooLong).flatMap((group) => group.products.map((item) => item.longestMin)));

/** The lots that run in no shift: one too long for a line is drawn past the line's end, then why and what would help. */
const OverLots: React.FC<{ day: MpDay; scale: number }> = ({ day, scale }) => {
  const advice = mpAdviceText(adviseMpDay(day.gate, day.lots, day.shifts));
  // A lot that only lacks an OT line is drawn against a normal line, any other against the longest one.
  const endOf = (cause: string) => Math.max(0, ...SHIFTS.map(({ code }) => (!day.shifts[code].open ? 0
    : cause === "ot_lines" ? day.shifts[code].lineMin : mpLongestMin(day.shifts[code]))));
  const at = (min: number) => `${(min / scale) * 100}%`;
  return (
    <section className="shrink-0 space-y-5 text-[13px] leading-relaxed">
      {mpOverGroups(day).map((group) => ({ ...group, lineMin: endOf(group.cause) })).map(({ lineMin, ...group }) => (
        <div key={`${group.mp}|${group.cause}`} className="space-y-2">
          {group.products.map(({ product, lotNos, longestMin }) => (
            <div key={product}>
              <p className="break-words"><span className="text-sm font-bold">{product}</span> <span className="ml-1.5 text-base-content/65">{lotNos.join(", ")}</span></p>
              {group.tooLong && lineMin > 0 && (
                <div className={`${ROW} pb-1 pt-7`}>
                  <span className="whitespace-nowrap" title={`${group.mp} people per line`}><b>MP {group.mp}</b> <span className="ml-1 text-base-content/65">{lotsText(lotNos.length)}</span></span>
                  <div className="relative h-3" role="img" aria-label={`${minText(longestMin)} min, a line ends at ${minText(lineMin)} min`}>
                    <span className={`absolute inset-y-0 left-0 rounded-l ${FILL}`} style={{ width: at(Math.min(lineMin, longestMin)) }} />
                    <span className="absolute inset-y-0 rounded-r bg-rose-600" style={{ left: `calc(${at(lineMin)} + 2px)`, width: `calc(${at(Math.max(0, longestMin - lineMin))} - 2px)` }} />
                    <span aria-hidden className="absolute -bottom-1.5 -top-2 border-l-[1.5px] border-dashed border-base-content/70" style={{ left: at(lineMin) }} />
                    <span className="absolute -top-7 -translate-x-full whitespace-nowrap text-xs text-base-content/70" style={{ left: at(lineMin) }}>End of a line, {minText(lineMin)} min</span>
                  </div>
                  <span className="text-right font-bold">{minText(longestMin)} min</span>
                </div>
              )}
            </div>
          ))}
          <p className="text-base-content/75">{group.why}</p>
        </div>
      ))}
      {advice.length > 0 && (
        <div>
          <p className="font-bold">What would help</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-base-content/75">{advice.map((line) => <li key={line}>{line}</li>)}</ul>
        </div>
      )}
    </section>
  );
};

/** One line: a block per lot (its product, lot no. and minutes on hover), the pale rest is free time. */
const LineBar: React.FC<{ lots: MpLot[]; lineMin: number; scale: number; label: string }> = ({ lots, lineMin, scale, label }) => (
  <div role="img" aria-label={label} className="flex h-3 rounded bg-[#6366f1]/10" style={{ width: `${(lineMin / scale) * 100}%` }}>
    {lots.map((lot) => (
      <span key={lot.id} className="group relative h-full shrink-0 pr-0.5" style={{ width: `${lineMin > 0 ? (lot.loadMin / lineMin) * 100 : 0}%` }}>
        <span className={`block h-full ${FILL} transition-colors group-first:rounded-l group-last:rounded-r group-hover:bg-[#4338ca]`} />
        <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
          <b>{minText(lot.loadMin)} min</b> <span className="ml-1 text-white/80">{lot.product} {lot.label}</span>
        </span>
      </span>
    ))}
  </div>
);

/** A shift's lines as bars, fewest people first. Lines not in use share one empty bar. */
const ShiftLines: React.FC<{ day: MpDay; shift: (typeof SHIFTS)[number]; scale: number }> = ({ day, shift: { code, name, Icon, tone }, scale }) => {
  const shift = day.plan.shifts[code];
  const byId = new Map(day.lots.map((lot) => [lot.id, lot]));
  const lines = [...shift.lineList].sort((a, b) => a.mp - b.mp || a.no - b.no);
  const free = shift.lines - shift.linesUsed;
  return (
    <section className="shrink-0 border-t border-base-300 pt-5 text-[13px] first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2">
        <Icon size={16} className={tone} />
        <h4 className="text-sm font-bold">{name}</h4>
        {shift.open && shift.otOn && <span className="rounded border border-slate-300 bg-base-200 px-1 py-0.5 text-[10px] font-bold leading-none">{otText(shift.otLines, shift.otMp)}</span>}
        <span className="ml-auto flex gap-5 text-base-content/65">
          {!shift.open ? "Off" : <>
            <span><b className="text-base-content">{shift.linesUsed}</b> / {shift.lines} lines</span>
            <span><b className="text-base-content">{shift.peopleUsed}</b>{shift.people !== null && ` / ${shift.people}`} people</span>
          </>}
        </span>
      </div>
      {shift.open && (
        <div className="mt-3 space-y-2">
          {lines.map((line) => {
            const lots = line.lotIds.flatMap((id) => byId.get(id) ?? []);
            return (
              <div key={`${line.mp}|${line.no}`} className={ROW}>
                <span className="whitespace-nowrap" title={`${line.mp} people on this line`}><b>MP {line.mp}</b>{line.ot && <b className="ml-1 text-[11px] text-[#4f46e5]" title="This line works OT">OT</b>} <span className="ml-1 text-base-content/65">{lotsText(lots.length)}</span></span>
                <LineBar lots={lots} lineMin={mpLineMin(shift, line)} scale={scale} label={`MP ${line.mp}, ${lotsText(lots.length)}, ${minText(line.usedMin)} of ${minText(mpLineMin(shift, line))} min`} />
                <span className="text-right">{minText(line.usedMin)} min</span>
              </div>
            );
          })}
          {free > 0 && (
            <div className={ROW}>
              <span className="text-base-content/65">{free} {free === 1 ? "line" : "lines"} free</span>
              <LineBar lots={[]} lineMin={shift.lineMin} scale={scale} label={`${free} free, ${minText(shift.lineMin)} min each`} />
            </div>
          )}
        </div>
      )}
    </section>
  );
};

const SummaryDialog: React.FC<GateDaySummaryCardProps & { gate: string; date: string }> = ({
  gate, date, grid, capacity, mpDay, onClose, onOpenCapacity, onShowOnBoard,
}) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  const cell = grid.find((item) => item.date === date)?.gates[gate];
  const capacityDay = capacity[gate]?.[date];
  const ready = Boolean(cell && !cell.off && cell.configured);
  const day = useMemo((): MpDay | null => {
    if (!ready) return null;
    if (mpDay) return mpDay;
    const shifts = mpShifts(gate, capacityDay);
    return shifts && { gate, date, lots: [], shifts, plan: planMpLines(gate, [], shifts) };
  }, [ready, mpDay, gate, date, capacityDay]);
  const lotCount = cell?.lotCount ?? 0;
  const pct = ready ? cellPct(cell) : null;
  const over = day?.plan.over.length ?? 0;
  const scale = day ? scaleOf(day) : 1;
  const headline = !cell || cell.off ? `${gate} is closed on this day`
    : !day ? "Lines are not set for this day"
      : over ? `${lotsText(over)} ${over === 1 ? "does" : "do"} not fit`
        : lotCount ? "Every lot fits" : "No lots on this day";

  return (
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6">
      <motion.div
        aria-hidden
        className="absolute inset-0 bg-slate-900/75"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        onClick={onClose}
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gate-day-summary-title"
        className="relative flex max-h-[90vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl"
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.99 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-base-300 px-7 py-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h3 id="gate-day-summary-title" className="text-lg font-bold leading-tight">{headline}</h3>
              <span className="shrink-0 rounded-md bg-[#4f46e5] px-2 py-0.5 text-[11px] font-bold text-white">{gate}</span>
            </div>
            <div className="mt-1 text-[13px] text-base-content/65 tabular-nums">
              {dayjs(date).format("ddd DD/MM/YYYY")}{lotCount > 0 && `, ${lotsText(lotCount)}`}
              {pct !== null && <>, <span className={`font-bold ${INK[loadStatus(pct)]}`}>{pct}%</span> load</>}
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close (Esc)"
            className="btn btn-xs btn-ghost btn-square h-7 w-7 shrink-0 rounded-lg text-base-content/50 hover:text-base-content"
          >
            <X size={15} />
          </button>
        </div>

        {day && (
          <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-7 py-6 tabular-nums">
            {over > 0 && <OverLots day={day} scale={scale} />}
            {SHIFTS.map((shift) => <ShiftLines key={shift.code} day={day} shift={shift} scale={scale} />)}
            {SHIFTS.some(({ code }) => day.shifts[code].open && day.shifts[code].people === null) && (
              <p className="shrink-0 text-xs text-amber-700">People are not entered for every shift, so they do not limit the lines. Enter them in Capacity Configuration.</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-base-300 px-7 py-4">
          {onShowOnBoard && lotCount > 0 && (
            <button
              type="button"
              onClick={() => onShowOnBoard(date)}
              className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200"
            >
              Show on board
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenCapacity(gate)}
            className="btn btn-sm h-9 cursor-pointer rounded-xl border-none bg-[#4f46e5] px-5 text-xs font-semibold text-white shadow-sm hover:bg-[#4338ca]"
          >
            Change capacity
          </button>
        </div>
      </motion.div>
    </div>
  );
};

/** AT-FIN day summary, opened from its Gate Load by Day cell: does every lot fit, the lines and people used, and what to change. */
export const GateDaySummaryCard: React.FC<GateDaySummaryCardProps> = React.memo((props) =>
  createPortal(
    <AnimatePresence>
      {props.gate && props.date && <SummaryDialog key="summary" {...props} gate={props.gate} date={props.date} />}
    </AnimatePresence>,
    document.body
  )
);
GateDaySummaryCard.displayName = "GateDaySummaryCard";
