import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BoardShiftAllocation, LevelingData, LotItem } from "../../Capacity_Leveling/types";
import type { CountUnit, InGateCategory, MonthOutputScope } from "../types";
import type { useMonthlyOutput } from "../hooks/useMonthlyOutput";
import { actualForShift, observedMonth, planForShift, planVsActual, type ShiftView } from "../utils/monthlyOutput";
import { ObservedLotDrawer } from "./ObservedLotDrawer";
import { PlannedArrivalDrawer } from "./PlannedArrivalDrawer";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { planShiftTotals, savedMonth, type PlanShiftSummary } from "../utils/savedPlan";
import { MonthlyChart, type ChartDay } from "./MonthlyChart";
import { Maximize2, Minimize2 } from "lucide-react";
import { Skeleton } from "@/components/Skeleton";

interface Props {
  rows: LotItem[];
  snapshot?: LevelingData;
  month: string;
  today: string;
  unit: CountUnit;
  search: string;
  /** The gate's revision, for example "FVAC r3" (undefined = the gate has not been saved). */
  planName?: string;
  /** "current" or YYYY-MM-DD; undefined = no saved plan. */
  planScope?: string;
  gate: string;
  category: InGateCategory;
  output: ReturnType<typeof useMonthlyOutput>;
  outputScope?: MonthOutputScope;
  onOutputScopeChange?: (scope: MonthOutputScope) => void;
  allocations?: ReadonlyMap<string, BoardShiftAllocation>;
  tvMode?: boolean;
}

const fmtQuantity = (value: number | null, unit: CountUnit) =>
  formatGateQuantity(value, unit === "lots" ? "lot" : unit === "pcs" ? "piece" : "sheet");

const showQuantity = (value: number | null | undefined, unit: CountUnit, present = value !== undefined) =>
  present ? fmtQuantity(value ?? null, unit) : "—";

const formatPlanBreakdown = (shifts: PlanShiftSummary, unit: CountUnit) => {
  const parts = [
    `D/S ${shifts.hasDs ? fmtQuantity(shifts.ds, unit) : "—"}`,
    `N/S ${shifts.hasNs ? fmtQuantity(shifts.ns, unit) : "—"}`,
  ];
  if (shifts.hasOver) parts.push(`Over ${fmtQuantity(shifts.over, unit)}`);
  if (shifts.hasNoLoad) parts.push(`No load ${fmtQuantity(shifts.noLoad, unit)}`);
  if (shifts.hasNeed) parts.push(`Need WIP ${fmtQuantity(shifts.need, unit)}`);
  if (shifts.hasUnassigned) parts.push(`Unassigned ${fmtQuantity(shifts.unassigned, unit)}`);
  parts.push(`Total ${fmtQuantity(shifts.total, unit)}`);
  return parts.join(" · ");
};

/** Shift the monthly view compares; one pair of PLN / ACT columns a day. */
const SHIFT_OPTIONS: { value: ShiftView; label: string; title: string }[] = [
  { value: "all", label: "All", title: "Whole day" },
  { value: "ds", label: "D/S", title: "Day shift" },
  { value: "ns", label: "N/S", title: "Night shift" },
];
/** Column-group name of each shift in the table. */
const SHIFT_HEAD: Record<ShiftView, string> = { all: "TTL", ds: "D/S", ns: "N/S" };

const formatPlanTooltip = (shifts: PlanShiftSummary, unit: CountUnit) => `Plan · ${formatPlanBreakdown(shifts, unit)}`;

/** 2026-12-24 → 24/12/2026, as in the planners' sheet. */
const fmtSheetDate = (date: string) => date.split("-").reverse().join("/");

interface ShiftSide { value: number | null | undefined; has: boolean; title?: string; label?: string; onClick?: () => void }

/** Column tint shared by a day's header and body cells. */
const dayTone = (day: { date: string; off: boolean }, workToday: string) =>
  day.date === workToday ? "bg-[#316be8]/[0.06]" : day.off ? "bg-base-200/60" : "";

/** Grey gutter that separates one day's block from the next. */
const DAY_GUTTER = "border-l-2 border-l-base-content/15";
/** Thai colour of each weekday (Sun red … Sat purple), as a light header tint. */
const DAY_COLORS = [
  "bg-red-500/15 text-black",
  "bg-yellow-400/25 text-black",
  "bg-pink-400/20 text-black",
  "bg-green-500/15 text-black",
  "bg-orange-400/20 text-black",
  "bg-sky-400/20 text-black",
  "bg-purple-500/15 text-black",
];
/** No heavy line before the TTL group: its fill sets it apart. */
const TTL_EDGE = "border-l border-l-base-200";

/** One group's PLN and ACT cells (D/S, N/S or the day's TTL). */
function ShiftPair({ plan, actual, unit, dayStart = false, total = false, tone = "", strong = false, extra, markBelow = false, rowFill }: {
  plan: ShiftSide; actual: ShiftSide; unit: CountUnit; dayStart?: boolean; total?: boolean; tone?: string; strong?: boolean; extra?: ReactNode;
  /** "Below plan" filter on a past day: fill the ACT cell red when actual (none = 0) is under plan. */
  markBelow?: boolean;
  /** Background of a whole row (the Daily total), in place of the day and TTL tints. */
  rowFill?: string;
}) {
  const ratio = plan.has && actual.has && typeof plan.value === "number" && typeof actual.value === "number" && plan.value > 0
    ? actual.value / plan.value : null;
  const pct = ratio === null ? "" : ` · ${Math.round(ratio * 100)}% of plan`;
  const below = markBelow && plan.has && typeof plan.value === "number" && plan.value > 0
    && (!actual.has || (typeof actual.value === "number" && actual.value < plan.value));
  const cell = (side: ShiftSide, kind: "plan" | "actual") => {
    const text = side.has ? showQuantity(side.value ?? null, unit, true) : "–";
    const title = side.title && kind === "actual" ? side.title + pct : side.title;
    const body = <span className={!side.has ? (kind === "actual" && below ? "text-white/80" : "text-base-content/20")
      : kind === "plan" ? `font-medium ${strong ? "text-base-content" : "text-base-content/70"}`
        : `inline-block rounded-md px-1 py-px ${total ? "font-extrabold" : "font-bold"} ${kind === "actual" && below ? "text-white" : "text-[#316be8]"}`}>{text}</span>;
    const edge = kind === "actual" ? "border-l border-l-base-200/70"
      : dayStart ? DAY_GUTTER : total ? TTL_EDGE : "border-l border-l-base-200";
    const fill = kind === "actual" && below ? "bg-rose-500" : rowFill ?? (total ? "bg-[#334155]/[0.07]" : tone);
    return <td className={`px-0.5 py-1 text-center whitespace-nowrap border-b border-b-base-200 ${edge} ${fill}`}>
      {side.has && side.onClick
        ? <button type="button" aria-label={side.label} title={title} onClick={side.onClick}
            className="cursor-pointer rounded transition-colors hover:bg-[#316be8]/10 focus-visible:outline-2 focus-visible:outline-[#316be8]">{body}</button>
        : <span title={title}>{body}</span>}
      {kind === "plan" && extra}
    </td>;
  };
  return <>{cell(plan, "plan")}{cell(actual, "actual")}</>;
}

/** Keep saved arrivals separate from observed output and unknown historical coverage. */
export function ApiMonthlySummary({
  rows, snapshot, month, today, unit, search, planName, planScope, gate, category, output,
  outputScope = "all", onOutputScopeChange, allocations, tvMode = false,
}: Props) {
  const [selected, setSelected] = useState<{ date: string; product?: string; mode: "actual" | "plan"; asOf?: string } | null>(null);
  // A new search or output scope closes the open day details.
  const [searchedFor, setSearchedFor] = useState(`${search}\0${outputScope}`);
  const currentFilterKey = `${search}\0${outputScope}`;
  if (searchedFor !== currentFilterKey) {
    setSearchedFor(currentFilterKey);
    setSelected(null);
  }
  const [fullView, setFullView] = useState(false);
  const [shiftView, setShiftView] = useState<ShiftView>("all");
  // "Below plan" filter: past ACT cells under their plan turn solid red.
  const [showBelow, setShowBelow] = useState(false);
  // Esc leaves the full view, as on the Capacity Leveling board.
  useEffect(() => {
    if (!fullView) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setFullView(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullView]);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const dockedScrollbarRef = useRef<HTMLDivElement>(null);
  const dockedScrollContentRef = useRef<HTMLDivElement>(null);

  const handleDockedScroll = useCallback(() => {
    const docked = dockedScrollbarRef.current;
    const el = tableScrollRef.current;
    if (docked && docked.clientWidth > 0 && el && Math.abs(el.scrollLeft - docked.scrollLeft) > 0.5) {
      el.scrollLeft = docked.scrollLeft;
    }
  }, []);

  // Docked horizontal scrollbar (same behavior as Planning Summary): when the table's own
  // x-scrollbar is below the viewport, show a fixed copy docked at the bottom of the screen.
  useLayoutEffect(() => {
    const el = tableScrollRef.current;
    const head = theadRef.current;
    const table = tableRef.current;
    const docked = dockedScrollbarRef.current;
    const content = dockedScrollContentRef.current;
    if (!el || !head || !table || !docked || !content) return;
    let frame = 0;

    const updateScrollbar = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportBottom = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 1;
      const hasOverflow = el.scrollWidth > el.clientWidth;
      const shouldDock = hasOverflow && rect.bottom > viewportBottom &&
        head.getBoundingClientRect().bottom < viewportBottom - 24;
      docked.style.display = shouldDock ? "block" : "none";
      if (!shouldDock) return;

      // Match the native scrollbar's range so scrollLeft maps 1:1.
      const barHeight = Math.max(el.offsetHeight - el.clientHeight - el.clientTop, 17);
      docked.style.left = `${rect.left + el.clientLeft}px`;
      docked.style.top = `${viewportBottom - barHeight}px`;
      docked.style.width = `${el.clientWidth}px`;
      docked.style.height = `${barHeight}px`;
      content.style.width = `${el.scrollWidth}px`;
      if (Math.abs(docked.scrollLeft - el.scrollLeft) > 0.5) {
        docked.scrollLeft = el.scrollLeft;
      }
    };

    const scheduleUpdate = (event?: Event) => {
      if (event?.target === docked) return;
      if (!frame) frame = window.requestAnimationFrame(updateScrollbar);
    };
    const resizeObserver = new ResizeObserver(() => scheduleUpdate());
    resizeObserver.observe(el);
    resizeObserver.observe(table);
    const pageRoot = el.closest(".planning-summary-gate") ?? el.parentElement;
    if (pageRoot) resizeObserver.observe(pageRoot);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("scroll", scheduleUpdate, true);
    window.visualViewport?.addEventListener("resize", scheduleUpdate);
    window.visualViewport?.addEventListener("scroll", scheduleUpdate);
    updateScrollbar();

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", scheduleUpdate, true);
      window.visualViewport?.removeEventListener("resize", scheduleUpdate);
      window.visualViewport?.removeEventListener("scroll", scheduleUpdate);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [tvMode]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(row => !query || row.product.toLowerCase().includes(query) || row.label.toLowerCase().includes(query));
  }, [rows, search]);
  const data = useMemo(() => savedMonth(filtered, snapshot ?? { calendarDays: [] }, month, unit, allocations), [filtered, snapshot, month, unit, allocations]);
  const records = useMemo(() => output.data?.rows.filter(row => row.gate === gate) ?? [], [output.data, gate]);
  const actual = useMemo(() => observedMonth(records, unit), [records, unit]);
  const products = useMemo(() => [...new Set([...data.products.map(row => row.product), ...actual.products.keys()])].sort(), [data, actual]);
  const plans = useMemo(() => new Map(data.products.map(row => [row.product, row])), [data]);
  const fmt = (value: number | null) => fmtQuantity(value, unit);
  const show = (value: number | null | undefined, present = value !== undefined) => showQuantity(value, unit, present);
  const workToday = output.data?.workToday ?? today;
  const chart = useMemo<ChartDay[]>(() => data.days.map(day => {
    const cell = actual.dates.get(day.date);
    const observed = actualForShift(cell, shiftView);
    const known = observed !== undefined && observed !== null;
    const plan = snapshot ? planForShift(day, shiftView) : null;
    return {
      date: day.date, label: String(day.day), off: day.off,
      phase: day.date === workToday ? "today" : day.date < workToday ? "past" : "future",
      // Bars stack D/S + N/S; the D/S or N/S view keeps only that shift (0 for the other).
      ds: cell && known ? (shiftView === "ns" ? 0 : cell.ds ?? 0) : null,
      ns: cell && known ? (shiftView === "ds" ? 0 : cell.ns ?? 0) : null,
      planFuture: snapshot && observed === undefined && day.date >= workToday ? plan : null,
      plan,
      dateText: day.date,
      actualText: cell ? `D/S ${showQuantity(cell.ds, unit, cell.hasDs)} · N/S ${showQuantity(cell.ns, unit, cell.hasNs)} · Total ${showQuantity(cell.total, unit, true)}` : undefined,
      planText: snapshot ? formatPlanBreakdown(day.shifts, unit) : undefined,
    };
  }), [data, actual, workToday, snapshot, unit, shiftView]);
  const selection = useMemo(() => selected?.mode === "actual" && selected.asOf ? {
    month, category, search, gate, date: selected.date, product: selected.product, asOf: selected.asOf,
    ...(outputScope === "plan" && planScope ? { plan: planScope } : {}),
  } : null, [selected, month, category, search, gate, outputScope, planScope]);
  const planLabel = "current plan";
  const selectedRows = selected ? filtered.filter(row => row.plannedDate === selected.date && (!selected.product || row.product === selected.product)) : [];
  const selectedSummary = selected?.mode === "plan" ? planShiftTotals(selectedRows, unit, allocations) : null;
  const planTooltip = snapshot ? formatPlanTooltip(data.shifts, unit) : undefined;
  // Days off are hidden from the table, unless they hold plan or output.
  const tableDays = data.days.filter(day => !day.off || day.lots.length > 0 || actual.dates.has(day.date));
  const compare = useMemo(
    () => planVsActual(data.days, actual.dates, workToday, Boolean(snapshot), shiftView),
    [data.days, actual.dates, workToday, snapshot, shiftView],
  );
  // All shows D/S, N/S and the day total side by side; D/S or N/S shows that shift alone.
  const splitTable = shiftView === "all";
  const tableShifts: ShiftView[] = splitTable ? ["ds", "ns", "all"] : [shiftView];
  // All view: the same days split by shift, shown under the Plan and Actual numbers.
  const byShift = useMemo(() => shiftView === "all" ? {
    ds: planVsActual(data.days, actual.dates, workToday, Boolean(snapshot), "ds"),
    ns: planVsActual(data.days, actual.dates, workToday, Boolean(snapshot), "ns"),
  } : null, [data.days, actual.dates, workToday, snapshot, shiftView]);
  const shiftName = SHIFT_OPTIONS.find(option => option.value === shiftView)?.title ?? "";
  const rangeText = compare.fromDate && compare.toDate
    ? `${Number(compare.fromDate.slice(8))}–${Number(compare.toDate.slice(8))}/${compare.toDate.slice(5, 7)}`
    : "No past days yet";
  const signed = (value: number) => value === 0 ? fmt(0) : `${value > 0 ? "+" : "−"}${fmt(Math.abs(value))}`;
  const diffSub = !snapshot
    ? "No saved plan available"
    : compare.diff === null
      ? "Unknown quantity"
      : [
        compare.diffRatio === null ? null : `${compare.diffRatio > 0 ? "+" : compare.diffRatio < 0 ? "−" : ""}${Math.abs(compare.diffRatio * 100).toFixed(1)}%`,
        compare.comparedPlanDays + compare.noOutputPlanDays > 0
          ? `below plan ${compare.belowPlanDays} of ${compare.comparedPlanDays} days${compare.noOutputPlanDays ? ` (${compare.noOutputPlanDays} no output)` : ""}`
          : null,
      ].filter(Boolean).join(" · ");
  const diffTooltip = compare.belowPlanDates.length > 0
    ? `Below plan on: ${compare.belowPlanDates.map(fmtSheetDate).join(", ")}`
    : undefined;
  // First load of observed output: skeletons stand in for the numbers (a refresh keeps the old ones).
  const firstOutputLoad = output.loading && !output.data;
  const kpis: { title: string; value: string; sub: string; titleAttr?: string; tone?: string }[] = [
    {
      title: `Plan · ${rangeText}`,
      value: snapshot ? show(compare.plan, compare.fromDate !== null) : "—",
      sub: snapshot ? `${byShift ? `D/S ${show(byShift.ds.plan, byShift.ds.fromDate !== null)} · N/S ${show(byShift.ns.plan, byShift.ns.fromDate !== null)}` : shiftName} · month ${show(compare.monthPlan, true)} · ${planName ?? "saved plan"}` : "No saved plan available",
      titleAttr: planTooltip,
    },
    {
      title: `Actual · ${rangeText}`,
      value: show(compare.actual, compare.fromDate !== null),
      sub: `${byShift ? `D/S ${show(byShift.ds.actual, byShift.ds.fromDate !== null)} · N/S ${show(byShift.ns.actual, byShift.ns.fromDate !== null)}` : shiftName} · ${outputScope === "plan" && snapshot ? "lots in the plan" : "all output at the gate"}`,
      tone: "text-[#316be8]",
    },
    {
      title: "Difference",
      value: compare.diff === null ? "—" : signed(compare.diff),
      sub: diffSub,
      titleAttr: diffTooltip,
      tone: compare.diff === null ? "" : compare.diff < 0 ? "text-rose-600" : "text-emerald-700",
    },
  ];
  const renderProductRow = (product: string) => {
        const plan = plans.get(product);
        return <tr key={product} className="group even:bg-base-200/25 hover:bg-[#316be8]/[0.04]">
          <th scope="row" className="sticky left-0 z-10 bg-base-100 px-3 py-1 text-left border-b border-base-200 group-hover:bg-base-200">
            <div className="font-bold text-base-content">{product}</div>
          </th>
          {tableDays.map(day => {
            const cell = actual.cells.get(JSON.stringify([product, day.date]));
            const planCell = snapshot ? plan?.shiftCells[day.date] : undefined;
            const hasPlan = Boolean(planCell && planCell.total !== 0);
            const openPlan = hasPlan ? () => setSelected({ date: day.date, product, mode: "plan" }) : undefined;
            const openActual = cell && output.data ? () => setSelected({ date: day.date, product, mode: "actual", asOf: output.data?.checkedAt }) : undefined;
            const planTitle = hasPlan && planCell ? formatPlanTooltip(planCell, unit) : undefined;
            const actualTitle = cell ? `Observed · D/S ${show(cell.ds, cell.hasDs)} · N/S ${show(cell.ns, cell.hasNs)} · Total ${show(cell.total, true)}` : undefined;
            return <Fragment key={day.date}>{tableShifts.map((shift, i) => {
              const planValue = shift === "all" ? planCell?.total : shift === "ds" ? planCell?.ds : planCell?.ns;
              const planHas = hasPlan && (shift === "all" || Boolean(shift === "ds" ? planCell?.hasDs : planCell?.hasNs));
              const actualValue = actualForShift(cell, shift);
              const name = SHIFT_HEAD[shift];
              return <ShiftPair key={shift} markBelow={showBelow && day.date < workToday} unit={unit} dayStart={i === 0} total={splitTable && shift === "all"}
                tone={splitTable && shift === "all" ? "" : dayTone(day, workToday)}
                plan={{ value: planValue, has: planHas, title: planTitle, label: `Planned arrivals ${product} ${day.date} ${name}`, onClick: openPlan }}
                actual={{ value: actualValue, has: actualValue !== undefined, title: actualTitle, label: `Observed output ${product} ${day.date} ${name}`, onClick: openActual }} />;
            })}</Fragment>;
          })}
        </tr>;
  };
  return <div className="p-6 flex flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-extrabold uppercase tracking-wider">Monthly summary</h2>
      <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-1.5 text-xs">
        <span className="font-semibold text-base-content/60">Shift</span>
        <div role="group" aria-label="Shift to compare" className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-300 bg-base-200/80 p-0.5">
          {SHIFT_OPTIONS.map(option => <button key={option.value} type="button" aria-pressed={shiftView === option.value} title={option.title}
            onClick={() => setShiftView(option.value)}
            className={`btn btn-xs h-full min-h-0 rounded-md px-2.5 font-bold whitespace-nowrap transition-all ${shiftView === option.value ? "btn-primary shadow-xs" : "btn-ghost text-base-content/70 hover:bg-base-300/50"}`}>
            {option.label}
          </button>)}
        </div>
      </div>
      {onOutputScopeChange && (
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-semibold text-base-content/60">Output</span>
          <div role="group" aria-label="Observed output scope" className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-300 bg-base-200/80 p-0.5">
            <button
              type="button"
              aria-pressed={outputScope === "all"}
              title="Every lot logged at this gate this month: lots of the gate's last 20 saved revisions"
              onClick={() => onOutputScopeChange("all")}
              className={`btn btn-xs h-full min-h-0 rounded-md px-2.5 font-bold whitespace-nowrap transition-all ${outputScope === "all" ? "btn-primary shadow-xs" : "btn-ghost text-base-content/70 hover:bg-base-300/50"}`}
            >
              All output
            </button>
            <button
              type="button"
              disabled={!snapshot || !planScope}
              aria-pressed={outputScope === "plan"}
              title={snapshot && planScope ? `Show observed output only for lots in the ${planLabel} (${month})` : "No saved plan available"}
              onClick={() => onOutputScopeChange("plan")}
              className={`btn btn-xs h-full min-h-0 rounded-md px-2.5 font-bold whitespace-nowrap transition-all disabled:opacity-40 ${outputScope === "plan" ? "btn-primary shadow-xs" : "btn-ghost text-base-content/70 hover:bg-base-300/50"}`}
            >
              In Plan only
            </button>
          </div>
        </div>
      )}
      </div>
    </div>
    {output.loading && !firstOutputLoad && <p role="status" className="text-sm text-base-content/60">Loading observed output…</p>}
    {output.error && <div role="alert" className="rounded-lg border border-error/30 bg-error/10 p-3 text-sm">{output.error}{output.data && " Showing the last checked results."}<button type="button" className="btn btn-xs ml-2" onClick={output.reload}>Retry output</button></div>}
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" aria-busy={firstOutputLoad || undefined}>
      {firstOutputLoad && <span role="status" className="sr-only">Loading observed output…</span>}
      {kpis.map(kpi => <div key={kpi.title} title={kpi.titleAttr} className="rounded-xl border border-base-300 px-4 py-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-base-content/60">{kpi.title}</div>
        {firstOutputLoad ? <><Skeleton className="mt-1.5 mb-1 h-6 w-20" /><Skeleton className="h-3 w-28" /></> : <><div className={`mt-0.5 text-2xl font-extrabold tabular-nums leading-tight ${kpi.tone ?? ""}`}>{kpi.value}</div>
        <div className="text-xs text-base-content/60">{kpi.sub}</div></>}
      </div>)}
    </div>
    <MonthlyChart compareOutputToPlan={Boolean(snapshot)} data={chart} onPick={date => setSelected({ date, mode: actual.dates.has(date) ? "actual" : "plan", asOf: output.data?.checkedAt })} />
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-base-content/70">
      {shiftView !== "ns" && <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-sm bg-[#f5c542]" />D/S</span>}
      {shiftView !== "ds" && <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-sm bg-[#6d4fd8]" />N/S</span>}
      <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-5 bg-[#f97316]" />{planName ? `${planName} line` : "Saved arrivals unavailable"}</span>
    </div>
    {typeof document !== "undefined" && createPortal(
      <div
        ref={dockedScrollbarRef}
        role="region"
        aria-label="Monthly summary horizontal scroll"
        tabIndex={0}
        onScroll={handleDockedScroll}
        style={{
          display: "none",
          position: "fixed",
          overflowX: "scroll",
          overflowY: "hidden",
          boxSizing: "content-box",
          zIndex: tvMode ? 105 : 40,
          borderTop: "1px solid var(--color-base-300)",
          backgroundColor: "var(--color-base-100)",
        }}
      >
        <div ref={dockedScrollContentRef} style={{ height: 1 }} />
      </div>,
      document.body
    )}
    <div className={fullView ? "fixed inset-0 z-[100] flex flex-col gap-2.5 p-3.5 bg-base-100" : "flex flex-col gap-2"}>
    <div className="flex items-center justify-between gap-2 pt-1">
      <h3 className="text-sm font-extrabold uppercase tracking-wider">
        Daily plan vs actual <span className="ml-1 rounded-md bg-primary/10 px-2 py-0.5 text-primary">{gate}</span>
      </h3>
      <div className="flex items-center gap-2">
      <button type="button" aria-pressed={showBelow} onClick={() => setShowBelow(value => !value)}
        title={showBelow ? "Stop marking cells below plan" : "Mark past ACT cells that are below plan in red"}
        className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer ${showBelow ? "border-rose-500 bg-rose-500 text-white shadow-xs" : "border-base-content/9 bg-base-100 text-base-content/70 hover:bg-base-200"}`}>
        <i className={`size-2.5 rounded-sm ${showBelow ? "bg-white" : "bg-rose-500"}`} />
        <span>Below plan</span>
      </button>
      <button type="button" aria-pressed={fullView} onClick={() => setFullView(value => !value)}
        title={fullView ? "Exit full view (Esc)" : "Expand table to full view"}
        className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer ${fullView ? "border-primary bg-primary text-primary-content shadow-xs" : "border-base-content/9 bg-base-100 text-base-content/70 hover:bg-base-200"}`}>
        {fullView ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        <span>{fullView ? "Exit" : "Full"}</span>
      </button>
      </div>
    </div>
    <div ref={tableScrollRef} className={`${fullView ? "flex-1 min-h-0" : "max-h-[75vh]"} overflow-auto rounded-xl border border-base-300 bg-base-100`}>
      <table ref={tableRef} className="w-full border-separate border-spacing-0 text-xs tabular-nums">
        <thead ref={theadRef} className="sticky top-0 z-30 bg-base-100 text-xs text-base-content/60"><tr>
          <th scope="col" rowSpan={splitTable ? 3 : 2} className="sticky left-0 z-20 bg-base-100 px-3 py-1 text-left text-[11px] font-bold uppercase tracking-wider text-base-content/60 border-b-2 border-base-300 min-w-[150px]">Product</th>
          {tableDays.map(day => <th key={day.date} scope="colgroup" colSpan={tableShifts.length * 2}
            className={`px-1.5 py-2 text-center ${DAY_GUTTER} ${day.off ? "bg-base-200/70 text-base-content/40" : DAY_COLORS[new Date(`${day.date}T00:00:00Z`).getUTCDay()]}`}>
            <span className="text-[11px] font-bold">{fmtSheetDate(day.date)}</span>
          </th>)}
        </tr>
        {splitTable && <tr>{tableDays.map(day => <Fragment key={day.date}>
          {[["D/S", "Day shift"], ["N/S", "Night shift"], ["TTL", "Day total: every planned lot of the day, also those not in D/S or N/S (Over, No load, Unassigned)"]].map(([head, title], i) =>
            <th key={head} scope="colgroup" colSpan={2} title={title}
              className={`py-1 text-center text-[11px] font-extrabold tracking-wide ${i === 0 ? `${DAY_GUTTER} bg-[#f5c542] text-[#5c3d00]` : i === 1 ? "border-l border-l-white/40 bg-[#6d4fd8] text-white" : `${TTL_EDGE} bg-[#334155] text-white`}`}>{head}</th>)}
        </Fragment>)}</tr>}
        <tr>{tableDays.map(day => <Fragment key={day.date}>
          {tableShifts.map((shift, i) => {
            const ttl = splitTable && shift === "all";
            return <Fragment key={shift}>
              <th scope="col" title={`Plan (saved arrivals) · ${SHIFT_HEAD[shift]}`}
                className={`px-0.5 py-0.5 min-w-[36px] text-center text-[10px] font-bold tracking-wide border-b-2 border-b-base-300 ${i === 0 ? DAY_GUTTER : ttl ? TTL_EDGE : "border-l border-l-base-200"} text-orange-600 ${ttl ? "bg-[#334155]/[0.10]" : "bg-base-100"}`}>PLN</th>
              <th scope="col" title={`Actual (observed) · ${SHIFT_HEAD[shift]}`}
                className={`px-0.5 py-0.5 min-w-[36px] text-center text-[10px] font-bold tracking-wide border-b-2 border-b-base-300 border-l border-l-base-200 text-[#316be8] ${ttl ? "bg-[#334155]/[0.10]" : "bg-base-100"}`}>ACT</th>
            </Fragment>;
          })}
        </Fragment>)}</tr>
        <tr className="text-base-content [&>td]:border-b-base-content/12"><th scope="row" className="sticky left-0 z-10 bg-[#f3f4f6] px-3 py-1.5 text-left font-extrabold text-[#1e293b] border-b border-b-base-content/12">Daily total</th>
          {tableDays.map(day => <Fragment key={day.date}>{tableShifts.map((shift, i) => {
            const observed = actualForShift(actual.dates.get(day.date), shift);
            const planned = planForShift(day, shift);
            const ttl = splitTable && shift === "all";
            return <ShiftPair key={shift} markBelow={showBelow && day.date < workToday} unit={unit} tone={ttl ? "" : dayTone(day, workToday)} dayStart={i === 0} total={ttl} strong
              rowFill={ttl ? "bg-[#334155]/[0.09]" : "bg-[#334155]/[0.04]"}
              plan={{ value: planned, has: Boolean(snapshot && day.lots.some(lot => lot.kind === "lot")) && planned !== 0, title: snapshot ? formatPlanTooltip(day.shifts, unit) : undefined }}
              actual={{ value: observed, has: observed !== undefined }} />;
          })}</Fragment>)}
        </tr></thead>
        <tbody>
          {products.map(renderProductRow)}
          {!products.length && firstOutputLoad && Array.from({ length: 6 }, (_, r) => <tr key={`skeleton-${r}`} aria-hidden>
            <td className="sticky left-0 z-10 bg-base-100 px-3 py-2.5 border-b border-base-200"><Skeleton className="h-3 w-28" /></td>
            {tableDays.map(day => <td key={day.date} colSpan={tableShifts.length * 2} className={`px-1.5 py-2.5 border-b border-base-200 ${DAY_GUTTER}`}><Skeleton className="h-3 w-full" /></td>)}
          </tr>)}
          {!products.length && !firstOutputLoad && <tr><td colSpan={tableDays.length * tableShifts.length * 2 + 1} className="py-10 text-center text-base-content/50">{output.loading ? "Loading monthly output…" : "No saved arrivals or observed output match this month and filter."}</td></tr>}
        </tbody>
      </table>
    </div>
    </div>
    {selection && (
      <ObservedLotDrawer
        key={JSON.stringify(selection)}
        selection={selection}
        planLabel={planLabel}
        onClose={() => setSelected(null)}
      />
    )}
    {selected?.mode === "plan" && (
      <PlannedArrivalDrawer
        key={`${selected.date}\0${selected.product ?? ""}`}
        gate={gate}
        date={selected.date}
        product={selected.product}
        planName={planName}
        unit={unit}
        rows={selectedRows}
        summary={selectedSummary}
        allocations={allocations}
        onClose={() => setSelected(null)}
      />
    )}
  </div>;
}
