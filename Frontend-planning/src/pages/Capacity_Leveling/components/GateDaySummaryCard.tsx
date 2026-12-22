import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { ChevronDown, X } from "lucide-react";
import type { CapacityDay, DayGateLoad, LoadStatus } from "../types";
import { cellLotLoads } from "../utils/levelingCalculations";
import { buildGateDaySummary, hoursText, type AddSuggestion, type DayCheck, type GateDaySummary, type ProductDayLoad } from "../utils/gateDaySummary";

interface GateDaySummaryCardProps {
  /** The Gate Load by Day cell that was clicked; the card is open while both are set. */
  gate: string | null;
  date: string | null;
  grid: DayGateLoad[];
  capacity: Record<string, Record<string, CapacityDay>>;
  onClose: () => void;
  onOpenCapacity: (gate: string) => void;
  /** Scrolls the Gate Arrival Board to the day; absent while the board is not shown. */
  onShowOnBoard?: (date: string) => void;
}

const INK: Record<LoadStatus, string> = { green: "text-emerald-700", yellow: "text-amber-700", red: "text-rose-600" };
const TH = "py-1.5 px-3 font-semibold";

/** Every open shift's count when they agree ("2"), else each shift's ("2/3"). */
const perShift = (values: (number | null | undefined)[]) => {
  const known = values.filter((value): value is number => typeof value === "number");
  if (!known.length) return "0";
  return known.every((value) => value === known[0]) ? String(known[0]) : known.join("/");
};

const count = (n: number | string, one: string, many: string) => `${n} ${String(n) === "1" ? one : many}`;

/** The answer in one sentence: does the day fit, and if not, what runs out. */
const headlineOf = (summary: GateDaySummary, lines: string, people: string) => {
  if (!summary.lotCount) return "No lots on this day";
  if (summary.short === "both") {
    const over = (pct: number | null | undefined) => pct == null || pct > 100;
    return over(summary.line.pct) || over(summary.people?.pct) ? "Not enough lines or people" : "Lines and people almost full";
  }
  if (summary.short) {
    const isLine = summary.short === "line";
    const pct = (isLine ? summary.line : summary.people)?.pct ?? null;
    // Red starts at 90%, so up to 100% the work still fits, with nothing to spare.
    if (pct !== null && pct <= 100) return isLine ? "Lines almost full" : "People almost full";
    return isLine
      ? `${count(lines, "line", "lines")} per shift is not enough`
      : `${count(people, "person", "people")} per shift is not enough`;
  }
  return summary.status === "yellow" ? "The work fits, with little room left" : "The work fits";
};

const GROW = { duration: 0.5, ease: [0.22, 1, 0.36, 1] } as const;

/** One bar of the load chart: work up to the capacity mark, then what is over it. Hours show beside it, the gap on hover. */
const LoadBar: React.FC<{ label: string; setting: string; check: DayCheck | null; unit: string; max: number }> = ({ label, setting, check, unit, max }) => {
  const pct = check?.pct ?? 0;
  const gap = check ? check.needMin - check.haveMin : 0;
  return (
    <div>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-bold">{label}</span>
        {check && <span className="text-[11px] text-base-content/60">{setting}</span>}
        <span className="ml-auto text-[11px] text-base-content/60">
          {check ? `${hoursText(check.needMin)} of ${hoursText(check.haveMin)} ${unit}` : "Manpower not entered"}
        </span>
        {check && (
          <span className={`w-12 text-right text-base font-extrabold leading-none ${INK[check.status]}`}>
            {check.pct === null ? "—" : `${check.pct}%`}
          </span>
        )}
      </div>
      <div className="group relative mt-1 py-1">
        <div className="flex h-3 gap-0.5 rounded-r bg-base-200">
          {pct > 0 && (
            <motion.div
              className={`h-full bg-[#4f46e5] ${pct > 100 ? "" : "rounded-r"}`}
              initial={{ width: 0 }}
              animate={{ width: `${(Math.min(100, pct) / max) * 100}%` }}
              transition={GROW}
            />
          )}
          {pct > 100 && (
            <motion.div
              className="h-full rounded-r bg-rose-600"
              initial={{ width: 0 }}
              animate={{ width: `${((pct - 100) / max) * 100}%` }}
              transition={{ ...GROW, delay: 0.25 }}
            />
          )}
        </div>
        <span aria-hidden className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-base-content" style={{ left: `${(100 / max) * 100}%` }} />
        {check && (
          <span className="pointer-events-none absolute left-1/2 top-full z-10 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-800 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow transition-opacity group-hover:opacity-100">
            {hoursText(Math.abs(gap))} {unit} {gap > 0 ? "over capacity" : "still free"}
          </span>
        )}
      </div>
    </div>
  );
};

const BeforeAfter: React.FC<{ before: React.ReactNode; after: React.ReactNode; tone?: string }> = ({ before, after, tone = "text-base-content" }) => (
  <span className="whitespace-nowrap">
    <span className="text-base-content/55">{before}</span>
    <span className="mx-1.5 text-base-content/35">→</span>
    <span className={`font-bold ${tone}`}>{after}</span>
  </span>
);

const pctText = (pct: number | null) => (pct === null ? "—" : `${pct}%`);
const toneOf = (pct: number) => INK[pct > 90 ? "red" : pct > 80 ? "yellow" : "green"];

const AddRow: React.FC<{ label: string; add: AddSuggestion; before: number | null }> = ({ label, add, before }) => (
  <tr className="border-b border-base-200 last:border-0">
    <td className="px-3 py-2 font-medium">{label}</td>
    <td className="px-3 py-2 text-right">
      {add.from !== null && add.to !== null ? <BeforeAfter before={add.from} after={add.to} /> : <span className="font-bold">+{add.add}</span>}
    </td>
    <td className="px-3 py-2 text-right"><BeforeAfter before={pctText(before)} after={`${add.pct}%`} tone={toneOf(add.pct)} /></td>
  </tr>
);

const SummaryDialog: React.FC<GateDaySummaryCardProps & { gate: string; date: string }> = ({
  gate, date, grid, capacity, onClose, onOpenCapacity, onShowOnBoard,
}) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [showProducts, setShowProducts] = useState(false);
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

  const cell = grid.find((day) => day.date === date)?.gates[gate];
  const capacityDay = capacity[gate]?.[date];
  const summary = useMemo(
    () => (cell ? buildGateDaySummary(cell, capacityDay, cellLotLoads(grid, date, gate)) : null),
    [cell, capacityDay, grid, date, gate]
  );
  const open = capacityDay ? Object.values(capacityDay.shifts).filter((shift) => shift.open) : [];
  const lines = perShift(open.map((shift) => shift.mc));
  const people = perShift(open.map((shift) => shift.manpower));
  const dayPct = summary ? Math.max(summary.line.pct ?? 0, summary.people?.pct ?? 0) : null;
  // Lines and people share one scale, so the capacity mark is at the same place on both bars.
  const chartMax = Math.max(100, dayPct ?? 0);
  const limitAt = (100 / chartMax) * 100;
  // The product bars show the hours of the check that is fuller: that is what a planner would move.
  const byPeople = (summary?.people?.pct ?? 0) >= (summary?.line.pct ?? 0) && Boolean(summary?.people);
  const workOf = (product: ProductDayLoad) => (byPeople ? product.peopleMin ?? 0 : product.lineMin);
  const products = [...(summary?.products ?? [])].sort((a, b) => workOf(b) - workOf(a));
  const heaviest = products.length ? workOf(products[0]) : 0;
  const ready = Boolean(cell && !cell.off && cell.configured);
  const headline = !cell || !summary || cell.off ? `${gate} is closed on this day`
    : !cell.configured ? "Lines are not set for this day"
      : headlineOf(summary, lines, people);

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
        className="relative flex max-h-[90vh] w-full max-w-[420px] flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl"
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.99 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-base-300 px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 id="gate-day-summary-title" className="text-sm font-bold">{headline}</h3>
              <span className="shrink-0 rounded-md bg-[#4f46e5] px-2 py-0.5 text-[11px] font-bold text-white">{gate}</span>
            </div>
            <div className="mt-0.5 text-xs text-base-content/60 tabular-nums">{dayjs(date).format("ddd DD/MM/YYYY")}{summary && summary.lotCount > 0 && `, ${count(summary.lotCount, "lot", "lots")}`}</div>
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

        {summary && (ready || summary.products.length > 0) && (
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4 tabular-nums">
            {ready && (
              <div className="shrink-0 rounded-xl border border-base-300 px-3.5 pb-2 pt-3">
                <div className="flex flex-col gap-2">
                  <LoadBar label="Lines" setting={`${lines} / shift`} check={summary.line} unit="h" max={chartMax} />
                  <LoadBar label="People" setting={`${people} / shift`} check={summary.people} unit="person-h" max={chartMax} />
                </div>
                <div className="relative h-4 text-[10.5px] text-base-content/60">
                  <span className="absolute whitespace-nowrap" style={{ left: `${limitAt}%`, transform: `translateX(-${limitAt}%)` }}>Capacity</span>
                </div>
              </div>
            )}

            {ready && summary.short && (
              <div className="shrink-0 overflow-hidden rounded-xl border border-base-300">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-base-300 bg-base-200/40 text-[10px] uppercase text-base-content/60">
                      <th scope="col" className={`${TH} text-left`}>Suggestions</th>
                      <th scope="col" className={`${TH} text-right`}>Per shift</th>
                      <th scope="col" className={`${TH} text-right`}>Load</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.addLines && <AddRow label="Add lines" add={summary.addLines} before={summary.line.pct} />}
                    {summary.addPeople && <AddRow label={summary.addLines ? "And add people" : "Add people"} add={summary.addPeople} before={summary.people?.pct ?? null} />}
                    {summary.move && (
                      <tr>
                        <td colSpan={2} className="px-3 py-2">
                          <span className="font-medium">
                            {summary.addLines || summary.addPeople ? "Or move " : "Move "}
                            {count(summary.move.lots, "lot", "lots")} to another day
                          </span>
                          <span className="mt-0.5 block text-[11px] text-base-content/60">
                            {summary.move.products.map((p) => `${p.lots} × ${p.prdName}`).join(", ")}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right align-top">
                          <BeforeAfter before={pctText(dayPct)} after={`${summary.move.pct}%`} tone={toneOf(summary.move.pct)} />
                        </td>
                      </tr>
                    )}
                    {!summary.addLines && !summary.addPeople && !summary.move && (
                      <tr><td colSpan={3} className="px-3 py-2 text-base-content/60">Adding capacity or moving a few lots will not be enough.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            <AnimatePresence initial={false}>
              {showProducts && (
                <motion.div
                  className="shrink-0 overflow-hidden rounded-xl border border-base-300"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: "easeOut" }}
                >
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-base-300 bg-base-200/40 text-[10px] uppercase text-base-content/60">
                        <th scope="col" className={`${TH} text-left`}>Product</th>
                        <th scope="col" className={`${TH} text-right`}>Lots</th>
                        <th scope="col" className={`${TH} text-right`}>Line h</th>
                        {summary.people && <th scope="col" className={`${TH} text-right`}>Person-h</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((product) => (
                        <tr key={product.prdName} className="border-b border-base-200 last:border-0">
                          <td className="w-1/2 px-3 py-1.5">
                            <span className="break-all font-bold">{product.prdName}</span>
                            <span aria-hidden className="mt-1 block h-1 rounded-r bg-[#4f46e5]" style={{ width: `${heaviest > 0 ? (workOf(product) / heaviest) * 100 : 0}%` }} />
                          </td>
                          <td className="px-3 py-1.5 text-right">{product.lots}</td>
                          <td className="px-3 py-1.5 text-right">{hoursText(product.lineMin)}</td>
                          {summary.people && <td className="px-3 py-1.5 text-right">{hoursText(product.peopleMin ?? 0)}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-base-300 bg-base-200/20 px-5 py-3">
          {summary && summary.products.length > 0 && (
            <button
              type="button"
              aria-expanded={showProducts}
              onClick={() => setShowProducts((value) => !value)}
              className="mr-auto inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-xs font-semibold text-base-content/70 hover:text-base-content"
            >
              {count(summary.products.length, "product", "products")}
              <ChevronDown size={14} className={`transition-transform duration-200 ${showProducts ? "rotate-180" : ""}`} />
            </button>
          )}
          {onShowOnBoard && summary && summary.lotCount > 0 && (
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

/** AT-FIN day summary, opened from its Gate Load by Day cell: does the day fit, what runs out, and what to change. */
export const GateDaySummaryCard: React.FC<GateDaySummaryCardProps> = React.memo((props) =>
  createPortal(
    <AnimatePresence>
      {props.gate && props.date && <SummaryDialog key="summary" {...props} gate={props.gate} date={props.date} />}
    </AnimatePresence>,
    document.body
  )
);
GateDaySummaryCard.displayName = "GateDaySummaryCard";
