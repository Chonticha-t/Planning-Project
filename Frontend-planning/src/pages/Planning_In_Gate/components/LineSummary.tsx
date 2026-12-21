import type { ShiftCapacity } from "../../Capacity_Leveling/types";
import { LEADING_PRIORITIES } from "../utils/lineBoard";
import type { LineBoardData } from "../hooks/useLineBoard";
import { PRIORITY_STYLE } from "./priorityStyle";

const shiftText = (shift?: ShiftCapacity) =>
  shift?.open ? `MC ${shift.mc ?? "—"}${shift.manpower ? ` · ${shift.manpower} man` : ""}${shift.otOn ? " · OT" : ""}` : "OFF";

interface PlanInfo {
  /** The Capacity Leveling revision the queue follows, e.g. FVAC r17. */
  label: string;
  /** When and by whom it was saved, shown on hover. */
  title: string;
  /** The saved In Gate order, when there is one. */
  order?: { label: string; title: string };
}

/** The gate's day at a glance, above the Queue: lines open, each shift, and lots by SO priority. */
export function LineSummary({ board, plan }: { board: LineBoardData; plan: PlanInfo }) {
  const { setup, lines, closed, placed, so, countOf, capacity } = board;
  const day = capacity?.shifts?.day;
  const night = capacity?.shifts?.night;
  return <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-2xl border border-base-300 bg-base-100 px-4 py-3 text-xs tabular-nums shadow-xs sm:px-5">
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
      <span className="inline-flex items-baseline gap-2">
        <span className="cursor-help text-sm font-extrabold text-base-content" title={plan.title}>{plan.label}</span>
        {plan.order && <span className="cursor-help font-bold text-emerald-700" title={plan.order.title}>{plan.order.label}</span>}
      </span>
      <span className="inline-flex items-baseline gap-1.5">
        <span className="text-lg font-extrabold leading-none text-base-content">{lines.length}</span>
        <span className="font-semibold text-base-content/50">/ {setup.options.length} lines</span>
      </span>
      <span className="h-4 w-px bg-slate-300" aria-hidden />
      <ShiftInfo code="D/S" hours="08:00–20:00" text={shiftText(day)} open={Boolean(day?.open)} />
      <ShiftInfo code="N/S" hours="20:00–08:00" text={shiftText(night)} open={Boolean(night?.open)} />
      {closed.length > 0 && <span className="text-base-content/45" title="Machines not running in the capacity setting">Off: {closed.map((option) => option.label).join(", ")}</span>}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 font-semibold text-base-content/60"><span className="font-extrabold text-base-content">{placed.length}</span> lots</span>
      {LEADING_PRIORITIES.map((priority) => {
        const count = countOf(priority);
        return <span key={priority} className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-extrabold uppercase tracking-wide ${
          count && !so.loading ? PRIORITY_STYLE[priority]?.badge : "bg-base-200 text-base-content/35"}`}>
          {priority}<span className="tabular-nums">{so.loading ? "…" : count}</span>
        </span>;
      })}
    </div>
    {(so.error || setup.assumed) && <p className="basis-full text-[11px] text-amber-700">
      {so.error ?? "Line count unavailable from the server. Restart the backend to read MC per shift; showing 1 line."}
    </p>}
  </div>;
}

/** One shift: the same colour key as the Queue table (D/S amber square, N/S purple dot). */
function ShiftInfo({ code, hours, text, open }: { code: "D/S" | "N/S"; hours: string; text: string; open: boolean }) {
  const day = code === "D/S";
  return <span className={`inline-flex items-center gap-1.5 ${open ? "" : "text-base-content/40"}`} title={`${code} ${hours}`}>
    <span className={`h-2 w-2 ${day ? "rounded-xs" : "rounded-full"}`} style={{ background: open ? (day ? "#f59e0b" : "#6d4fd8") : "#cbd5e1" }} />
    <span className={`font-extrabold ${open ? (day ? "text-[#8a5a00]" : "text-[#5a3fc0]") : ""}`}>{code}</span>
    <span className="font-semibold text-base-content/70">{text}</span>
  </span>;
}
