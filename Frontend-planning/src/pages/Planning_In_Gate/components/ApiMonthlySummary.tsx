import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import type { BoardShiftAllocation, LevelingData, LotItem } from "../../Capacity_Leveling/types";
import type { CountUnit, InGateCategory, MonthOutputScope } from "../types";
import type { useMonthlyOutput } from "../hooks/useMonthlyOutput";
import { computeMonthlyKpis, observedMonth } from "../utils/monthlyOutput";
import { ObservedLotDrawer } from "./ObservedLotDrawer";
import { PlannedArrivalDrawer } from "./PlannedArrivalDrawer";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { planShiftTotals, savedMonth, type PlanShiftSummary } from "../utils/savedPlan";
import { MonthlyChart, type ChartDay } from "./MonthlyChart";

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
  /** Empty = the current plan; YYYY-MM-DD = the plan as it stood at the end of that day. */
  planAsOf?: string;
  onPlanAsOfChange?: (value: string) => void;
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

const formatPlanTooltip = (shifts: PlanShiftSummary, unit: CountUnit) => `Plan · ${formatPlanBreakdown(shifts, unit)}`;

function TotalProgress({
  observed,
  hasObserved,
  planned,
  hasPlan,
  unit,
  showPlanSlot = true,
  showNoPlanLabel = true,
}: {
  observed: number | null | undefined;
  hasObserved: boolean;
  planned: number | null | undefined;
  hasPlan: boolean;
  unit: CountUnit;
  showPlanSlot?: boolean;
  showNoPlanLabel?: boolean;
}) {
  const obsNum = hasObserved && typeof observed === "number" ? observed : null;
  const planNum = hasPlan && typeof planned === "number" ? planned : null;
  const canCompare = obsNum !== null && planNum !== null && planNum > 0;
  const rawPct = canCompare ? Math.round((obsNum / planNum) * 100) : null;
  const fillPct = canCompare ? Math.min(100, Math.max(0, (obsNum / planNum) * 100)) : 0;
  const metPlan = canCompare && obsNum >= planNum;

  const obsText = showQuantity(observed, unit, hasObserved);
  const planText = hasPlan ? fmtQuantity(planned ?? null, unit) : "—";

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="whitespace-nowrap leading-tight tabular-nums">
        <span
          className={
            !hasObserved
              ? "font-semibold text-base-content/35"
              : metPlan
                ? "font-bold text-emerald-600"
                : "font-bold text-base-content"
          }
        >
          {obsText}
        </span>
        {hasPlan ? (
          <span className="text-xs font-medium text-base-content/45"> / {planText}</span>
        ) : showPlanSlot ? (
          <span className="text-xs font-normal text-base-content/30"> / —</span>
        ) : null}
      </div>

      {hasPlan ? (
        <div className="flex w-full items-center gap-1.5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-base-200">
            {fillPct > 0 && (
              <div
                style={{ width: `${fillPct}%` }}
                className={`h-full rounded-full transition-all duration-300 ${
                  metPlan ? "bg-emerald-500" : "bg-[#316be8]"
                }`}
              />
            )}
          </div>
          <span
            className={`inline-flex items-center justify-end gap-0.5 text-[10px] font-bold tabular-nums leading-none shrink-0 min-w-[34px] ${
              metPlan
                ? "text-emerald-600"
                : rawPct !== null
                  ? "text-base-content/60"
                  : "text-base-content/35 font-medium"
            }`}
          >
            {metPlan && <Check size={10} strokeWidth={3} className="shrink-0" />}
            {rawPct !== null ? `${rawPct}%` : hasObserved || planNum === null ? "N/A" : "—"}
          </span>
        </div>
      ) : (
        showPlanSlot && showNoPlanLabel && (
          <div className="text-[10px] font-medium leading-none text-base-content/40">No plan</div>
        )
      )}
    </div>
  );
}

/** 2026-12-24 → 24/12/2026, as in the planners' sheet. */
const fmtSheetDate = (date: string) => date.split("-").reverse().join("/");

interface ShiftSide { value: number | null | undefined; has: boolean; title?: string; label?: string; onClick?: () => void }

/** Column tint shared by a day's header and body cells. */
const dayTone = (day: { date: string; off: boolean }, workToday: string) =>
  day.date === workToday ? "bg-[#316be8]/[0.06]" : day.off ? "bg-base-200/60" : "";

/** Grey gutter that separates one day's block from the next. */
const DAY_GUTTER = "border-l-2 border-l-base-300";
/** Line between N/S and the TTL group. */
const TTL_EDGE = "border-l-2 border-l-[#334155]/20";

/** ACT chip: green when the plan is met, red when below it, actual-blue when there is no plan. */
const attainTone = (ratio: number | null) => ratio === null ? "text-[#316be8]"
  : ratio >= 1 ? "bg-emerald-500/15 text-emerald-700" : "bg-rose-500/[0.12] text-rose-600";

/** One group's PLN and ACT cells (D/S, N/S or the day's TTL). */
function ShiftPair({ plan, actual, unit, dayStart = false, total = false, tone = "", strong = false, extra }: {
  plan: ShiftSide; actual: ShiftSide; unit: CountUnit; dayStart?: boolean; total?: boolean; tone?: string; strong?: boolean; extra?: ReactNode;
}) {
  const ratio = plan.has && actual.has && typeof plan.value === "number" && typeof actual.value === "number" && plan.value > 0
    ? actual.value / plan.value : null;
  const pct = ratio === null ? "" : ` · ${Math.round(ratio * 100)}% of plan`;
  const cell = (side: ShiftSide, kind: "plan" | "actual") => {
    const text = side.has ? showQuantity(side.value ?? null, unit, true) : "–";
    const title = side.title && kind === "actual" ? side.title + pct : side.title;
    const body = <span className={!side.has ? "text-base-content/20"
      : kind === "plan" ? `font-medium ${strong ? "text-base-content" : "text-base-content/70"}`
        : `inline-block rounded-md px-1 py-px ${total ? "font-extrabold" : "font-bold"} ${attainTone(ratio)}`}>{text}</span>;
    const edge = kind === "actual" ? "border-l border-l-base-200/70"
      : dayStart ? DAY_GUTTER : total ? TTL_EDGE : "border-l border-l-base-200";
    const fill = total ? "bg-[#316be8]/[0.035]" : tone;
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
  rows, snapshot, month, today, unit, search, planName, planScope, planAsOf = "", onPlanAsOfChange, gate, category, output,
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
    const known = cell && cell.total !== null;
    return {
      date: day.date, label: String(day.day), off: day.off,
      phase: day.date === workToday ? "today" : day.date < workToday ? "past" : "future",
      ds: known ? (cell.ds ?? 0) : null, ns: known ? (cell.ns ?? 0) : null,
      planFuture: snapshot && !cell && day.date >= workToday ? day.plan : null,
      plan: snapshot ? day.plan : null,
      dateText: day.date,
      actualText: cell ? `D/S ${showQuantity(cell.ds, unit, cell.hasDs)} · N/S ${showQuantity(cell.ns, unit, cell.hasNs)} · Total ${showQuantity(cell.total, unit, true)}` : undefined,
      planText: snapshot ? formatPlanBreakdown(day.shifts, unit) : undefined,
    };
  }), [data, actual, workToday, snapshot, unit]);
  const selection = useMemo(() => selected?.mode === "actual" && selected.asOf ? {
    month, category, search, gate, date: selected.date, product: selected.product, asOf: selected.asOf,
    ...(outputScope === "plan" && planScope ? { plan: planScope } : {}),
  } : null, [selected, month, category, search, gate, outputScope, planScope]);
  const planLabel = planAsOf ? `plan as of ${planAsOf}` : "current plan";
  const selectedRows = selected ? filtered.filter(row => row.plannedDate === selected.date && (!selected.product || row.product === selected.product)) : [];
  const selectedSummary = selected?.mode === "plan" ? planShiftTotals(selectedRows, unit, allocations) : null;
  const planTooltip = snapshot ? formatPlanTooltip(data.shifts, unit) : undefined;
  const kpiMetrics = useMemo(
    () => computeMonthlyKpis(actual, data.days, workToday, Boolean(snapshot)),
    [actual, data.days, workToday, snapshot],
  );
  const dailyAvgValue = kpiMetrics.activeOutputDays === 0
    ? "—"
    : kpiMetrics.dailyAverage === null
      ? "N/A"
      : kpiMetrics.dailyAverage.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const dailyAvgSub = kpiMetrics.activeOutputDays === 0
    ? "No observed output"
    : kpiMetrics.dailyAverage === null
      ? `${unit}/day · Unknown quantity`
      : `${unit}/day · across ${kpiMetrics.activeOutputDays} ${kpiMetrics.activeOutputDays === 1 ? "output day" : "output days"}`;
  const belowPlanValue = !snapshot || kpiMetrics.comparedPlanDays === 0
    ? "—"
    : String(kpiMetrics.belowPlanDays);
  const belowPlanSub = !snapshot
    ? "No saved plan available"
    : kpiMetrics.comparedPlanDays === 0
      ? kpiMetrics.noOutputPlanDays > 0
        ? `No observed output (${kpiMetrics.noOutputPlanDays} past planned)`
        : "No past planned days"
      : kpiMetrics.noOutputPlanDays > 0
        ? `of ${kpiMetrics.comparedPlanDays} observed (${kpiMetrics.noOutputPlanDays} no output)`
        : `of ${kpiMetrics.comparedPlanDays} past planned ${kpiMetrics.comparedPlanDays === 1 ? "day" : "days"}`;
  const belowPlanTooltip = snapshot && kpiMetrics.comparedPlanDays > 0
    ? kpiMetrics.belowPlanDates.length > 0
      ? `Observed output below planned arrivals on: ${kpiMetrics.belowPlanDates.join(", ")}`
      : `All ${kpiMetrics.comparedPlanDays} observed past planned day(s) met or exceeded planned arrivals`
    : undefined;
  const kpis = [
    {
      title: "Observed output (month)",
      value: show(actual.total, records.length > 0),
      sub: outputScope === "plan" && snapshot
        ? `${unit} · Filtered to the ${planLabel} (${month})`
        : `${unit} · All recorded gate output`,
    },
    {
      title: "Plan this month",
      value: snapshot ? fmt(data.total) : "—",
      sub: snapshot
        ? `${planName ?? "Saved arrivals"} · D/S ${show(data.shifts.ds, data.shifts.hasDs)} · N/S ${show(data.shifts.ns, data.shifts.hasNs)}`
        : "No saved plan available",
      titleAttr: planTooltip,
    },
    { title: "Daily average", value: dailyAvgValue, sub: dailyAvgSub },
    {
      title: "By shift (month)",
      value: "",
      sub: snapshot
        ? `Observed · Plan: ${show(data.shifts.ds, data.shifts.hasDs)} D/S · ${show(data.shifts.ns, data.shifts.hasNs)} N/S`
        : "Observed output · All matching work dates",
      titleAttr: planTooltip,
    },
    {
      title: "Days below plan",
      value: belowPlanValue,
      sub: belowPlanSub,
      titleAttr: belowPlanTooltip,
      highlightError: Boolean(snapshot && kpiMetrics.comparedPlanDays > 0 && kpiMetrics.belowPlanDays > 0),
    },
  ];
  return <div className="p-6 flex flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-extrabold uppercase tracking-wider">Monthly summary</h2>
      {onOutputScopeChange && (
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-semibold text-base-content/60">Output</span>
          <div role="group" aria-label="Observed output scope" className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-300 bg-base-200/80 p-0.5">
            <button
              type="button"
              aria-pressed={outputScope === "all"}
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
          {outputScope === "plan" && onPlanAsOfChange && (
            <label className="inline-flex items-center gap-1.5" title="Each gate's plan as it stood at the end of this day. Empty = current plan.">
              <span className="font-semibold text-base-content/60">as of</span>
              <input type="date" aria-label="Plan as of" className="input input-xs h-8 w-auto rounded-lg" value={planAsOf} max={today}
                onChange={(event) => onPlanAsOfChange(event.target.value)} />
              {planAsOf && <button type="button" className="btn btn-ghost btn-xs h-8" onClick={() => onPlanAsOfChange("")}>Current</button>}
            </label>
          )}
        </div>
      )}
    </div>
    {output.loading && <p role="status" className="text-sm text-base-content/60">Loading observed output…</p>}
    {output.error && <div role="alert" className="rounded-lg border border-error/30 bg-error/10 p-3 text-sm">{output.error}{output.data && " Showing the last checked results."}<button type="button" className="btn btn-xs ml-2" onClick={output.reload}>Retry output</button></div>}
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
      {kpis.map(kpi => <div key={kpi.title} title={kpi.titleAttr} className="rounded-xl border border-base-300 px-4 py-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-base-content/60">{kpi.title}</div>
        <div className={`mt-0.5 text-2xl font-extrabold tabular-nums leading-tight ${kpi.highlightError ? "text-rose-600" : ""}`}>{kpi.title.startsWith('By shift') ? <><span className="text-[#c98a00]">{show(actual.ds, actual.hasDs)}</span><small className="text-sm text-base-content/60"> D/S · </small><span className="text-[#6d4fd8]">{show(actual.ns, actual.hasNs)}</span><small className="text-sm text-base-content/60"> N/S</small></> : kpi.value}</div>
        <div className="text-xs text-base-content/60">{kpi.sub}</div>
      </div>)}
    </div>
    <MonthlyChart compareOutputToPlan={Boolean(snapshot)} data={chart} onPick={date => setSelected({ date, mode: actual.dates.has(date) ? "actual" : "plan", asOf: output.data?.checkedAt })} />
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-base-content/70">
      <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-sm bg-[#f5c542]" />D/S</span>
      <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-sm bg-[#6d4fd8]" />N/S</span>
      <span className="inline-flex items-center gap-1.5"><b className="text-rose-600">!</b>Over capacity</span>
      <span><b className="text-orange-600">PLN</b> plan · <b className="text-[#316be8]">ACT</b> actual · <b>TTL</b> D/S + N/S</span>
      <span className="inline-flex items-center gap-1.5"><b className="rounded-md bg-emerald-500/15 px-1 text-emerald-700">ACT</b>met plan <b className="ml-1 rounded-md bg-rose-500/[0.12] px-1 text-rose-600">ACT</b>below plan</span>
      <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-5 bg-[#f97316]" />{planName ? `${planName} line` : "Saved arrivals unavailable"}</span>
      <span className="ml-auto">Click a PLN or ACT number to inspect lots · — No evidence · N/A Unknown quantity</span>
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
    <div ref={tableScrollRef} className="overflow-x-auto rounded-xl border border-base-300 bg-base-100">
      <table ref={tableRef} className="w-full border-separate border-spacing-0 text-xs tabular-nums">
        <thead ref={theadRef} className="text-xs text-base-content/60"><tr>
          <th scope="col" rowSpan={3} className="sticky left-0 z-20 bg-base-100 px-3 py-1 text-left text-[11px] font-bold uppercase tracking-wider text-base-content/60 border-b-2 border-base-300 min-w-[150px]">Product</th>
          {data.days.map(day => <th key={day.date} scope="colgroup" colSpan={6}
            className={`px-1.5 py-2 text-center ${DAY_GUTTER} ${day.date === workToday ? "bg-[#316be8] text-white" : day.off ? "bg-base-200/70 text-base-content/40" : "bg-[#316be8]/[0.07] text-[#2552b8]"}`}>
            <span className="text-[11px] font-extrabold">{fmtSheetDate(day.date).slice(0, 2)}</span>
            <span className="text-[11px] font-bold opacity-70">{fmtSheetDate(day.date).slice(2)}</span>
            <span className="ml-1.5 text-[10px] font-semibold opacity-60">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${day.date}T00:00:00Z`).getUTCDay()]}
              {day.off && " · Off"}
              {day.date === workToday && " · Today"}
            </span>
          </th>)}
          <th scope="col" rowSpan={3} className="sticky right-0 z-20 bg-base-100 px-3 py-1 text-right text-[11px] font-bold uppercase tracking-wider text-base-content/60 border-b-2 border-l border-base-300 min-w-[120px]">
            <div>Total</div>
            <div className="text-[10px] font-normal normal-case tracking-normal text-base-content/50">
              {snapshot ? "Actual / Plan" : "Observed"}
            </div>
          </th>
        </tr>
        <tr>{data.days.map(day => <Fragment key={day.date}>
          {[["D/S", "Day shift"], ["N/S", "Night shift"], ["TTL", "Day total (D/S + N/S)"]].map(([head, title], i) =>
            <th key={head} scope="colgroup" colSpan={2} title={title}
              className={`py-1 text-center text-[11px] font-extrabold tracking-wide ${i === 0 ? `${DAY_GUTTER} bg-[#f5c542] text-[#5c3d00]` : i === 1 ? "border-l border-l-white/40 bg-[#6d4fd8] text-white" : `${TTL_EDGE} bg-[#334155] text-white`}`}>{head}</th>)}
        </Fragment>)}</tr>
        <tr>{data.days.map(day => <Fragment key={day.date}>
          {[
            ["PLN", "text-orange-600", ""], ["ACT", "text-[#316be8]", ""],
            ["PLN", "text-orange-600", ""], ["ACT", "text-[#316be8]", ""],
            ["PLN", "text-orange-600", "bg-[#316be8]/[0.06]"], ["ACT", "text-[#316be8]", "bg-[#316be8]/[0.06]"],
          ].map(([head, color, fill], i) => <th key={i} scope="col" title={i % 2 ? "Actual (observed)" : "Plan (saved arrivals)"}
            className={`px-0.5 py-0.5 min-w-[36px] text-center text-[10px] font-bold tracking-wide border-b-2 border-b-base-300 ${i === 0 ? DAY_GUTTER : i === 4 ? TTL_EDGE : "border-l border-l-base-200"} ${color} ${fill || "bg-base-100"}`}>{head}</th>)}
        </Fragment>)}</tr></thead>
        <tbody>{products.map(product => {
          const plan = plans.get(product);
          const total = actual.products.get(product);
          const hasProductPlan = Boolean(snapshot && plan && plan.total !== 0);
          const totalTitle = [
            total ? `Observed · D/S ${show(total.ds, total.hasDs)} · N/S ${show(total.ns, total.hasNs)} · Total ${show(total.total, true)}` : null,
            hasProductPlan && plan ? formatPlanTooltip(plan.shifts, unit) : null,
          ].filter(Boolean).join("\n") || undefined;
          return <tr key={product} className="group even:bg-base-200/25 hover:bg-[#316be8]/[0.04]">
            <th scope="row" className="sticky left-0 z-10 bg-base-100 px-3 py-1 text-left border-b border-base-200 group-hover:bg-base-200">
              <div className="font-bold text-base-content">{product}</div>
              <div className="flex items-center gap-1 text-[10px] leading-tight font-normal text-base-content/50">
                <i className={`inline-block size-1.5 rounded-full ${plan ? "bg-emerald-500" : "bg-base-content/25"}`} />
                {plan ? "Saved arrivals" : "No saved arrivals"}{total ? " · Observed output" : ""}
              </div>
            </th>
            {data.days.map(day => {
              const cell = actual.cells.get(JSON.stringify([product, day.date]));
              const planCell = snapshot ? plan?.shiftCells[day.date] : undefined;
              const hasPlan = Boolean(planCell && planCell.total !== 0);
              const openPlan = hasPlan ? () => setSelected({ date: day.date, product, mode: "plan" }) : undefined;
              const openActual = cell && output.data ? () => setSelected({ date: day.date, product, mode: "actual", asOf: output.data?.checkedAt }) : undefined;
              const planTitle = hasPlan && planCell ? formatPlanTooltip(planCell, unit) : undefined;
              const actualTitle = cell ? `Observed · D/S ${show(cell.ds, cell.hasDs)} · N/S ${show(cell.ns, cell.hasNs)} · Total ${show(cell.total, true)}` : undefined;
              return <Fragment key={day.date}>
                <ShiftPair unit={unit} tone={dayTone(day, workToday)} dayStart
                  plan={{ value: planCell?.ds, has: hasPlan && Boolean(planCell?.hasDs), title: planTitle, label: `Planned arrivals ${product} ${day.date} D/S`, onClick: openPlan }}
                  actual={{ value: cell?.ds, has: Boolean(cell?.hasDs), title: actualTitle, label: `Observed output ${product} ${day.date} D/S`, onClick: openActual }} />
                <ShiftPair unit={unit} tone={dayTone(day, workToday)}
                  plan={{ value: planCell?.ns, has: hasPlan && Boolean(planCell?.hasNs), title: planTitle, label: `Planned arrivals ${product} ${day.date} N/S`, onClick: openPlan }}
                  actual={{ value: cell?.ns, has: Boolean(cell?.hasNs), title: actualTitle, label: `Observed output ${product} ${day.date} N/S`, onClick: openActual }}
                  extra={planCell?.hasOver && <sup title={`Over capacity: ${show(planCell.over, true)}`} className="ml-0.5 font-bold text-rose-600">!</sup>} />
                <ShiftPair unit={unit} total
                  plan={{ value: planCell?.total, has: hasPlan, title: planTitle, label: `Planned arrivals ${product} ${day.date} total`, onClick: openPlan }}
                  actual={{ value: cell?.total, has: Boolean(cell), title: actualTitle, label: `Observed output ${product} ${day.date} total`, onClick: openActual }} />
              </Fragment>;
            })}
            <td
              title={totalTitle}
              className="sticky right-0 z-10 bg-base-100 px-3 py-1 text-right border-b border-l border-base-200 align-middle group-hover:bg-base-200"
            >
              <TotalProgress
                observed={total?.total}
                hasObserved={Boolean(total)}
                planned={plan?.total}
                hasPlan={hasProductPlan}
                unit={unit}
                showPlanSlot={Boolean(snapshot)}
                showNoPlanLabel={Boolean(snapshot)}
              />
            </td>
          </tr>;
        })}
          {!products.length && <tr><td colSpan={data.days.length * 6 + 2} className="py-10 text-center text-base-content/50">{output.loading ? "Loading monthly output…" : "No saved arrivals or observed output match this month and filter."}</td></tr>}
        </tbody>
        <tfoot><tr className="bg-base-200/70 [&>td]:border-t-2 [&>td]:border-t-base-300 [&>td]:border-b-0"><th scope="row" className="sticky left-0 z-10 bg-base-200 px-3 py-1.5 text-left font-bold border-t-2 border-base-300">Daily total</th>
          {data.days.map(day => {
            const cell = actual.dates.get(day.date);
            const planTitle = snapshot ? formatPlanTooltip(day.shifts, unit) : undefined;
            return <Fragment key={day.date}>
              <ShiftPair unit={unit} tone={dayTone(day, workToday)} dayStart
                plan={{ value: day.shifts.ds, has: Boolean(snapshot && day.shifts.hasDs), title: planTitle }} strong
                actual={{ value: cell?.ds, has: Boolean(cell?.hasDs) }} />
              <ShiftPair unit={unit} tone={dayTone(day, workToday)}
                plan={{ value: day.shifts.ns, has: Boolean(snapshot && day.shifts.hasNs), title: planTitle }} strong
                actual={{ value: cell?.ns, has: Boolean(cell?.hasNs) }} />
              <ShiftPair unit={unit} total strong
                plan={{ value: day.plan, has: Boolean(snapshot && day.lots.length), title: planTitle }}
                actual={{ value: cell?.total, has: Boolean(cell) }} />
            </Fragment>;
          })}
          <td title={planTooltip} className="sticky right-0 z-10 bg-base-200 px-3 py-1.5 text-right border-t-2 border-l border-base-300 align-middle">
            <TotalProgress
              observed={actual.total}
              hasObserved={records.length > 0}
              planned={data.total}
              hasPlan={Boolean(snapshot && data.total !== 0)}
              unit={unit}
              showPlanSlot
              showNoPlanLabel={false}
            />
          </td>
        </tr></tfoot>
      </table>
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
