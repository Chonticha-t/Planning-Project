import type { ShiftCapacity } from "../../Capacity_Leveling/types";
import { Check, SlidersHorizontal } from "lucide-react";
import type { LineBoardData } from "../hooks/useLineBoard";
import type { OutputRow } from "../utils/finishedPlan";
import { MpQuota } from "../../Capacity_Leveling/components/MpQuota";
import { shiftHoursText, stopTakes } from "../utils/extraLines";

/** "MC 6 + Line 7 − Line 2 · 4 man": the lines set in capacity, those added and stopped during the shift, then people and OT. */
const shiftText = (shift: ShiftCapacity | undefined, changes: string) =>
  shift?.open ? `MC ${shift.mc ?? "—"}${changes}${shift.manpower ? ` · ${shift.manpower} man` : ""}${shift.otOn ? " · OT" : ""}` : "OFF";

/**
 * The gate's day at a glance, above the Lines table: lines open, each shift, the lots waiting and those finished.
 * `title` (on hover over the gate) tells which plan revision and In Gate order the queue follows.
 */
export function LineSummary({ board, gate, title, output, onShowOutput, onAdjust, adjustBlocked }: {
  board: LineBoardData;
  gate: string;
  title: string;
  /** The lots finished on the day; null until they are known. */
  output: readonly OutputRow[] | null;
  /** Goes to the OUTPUT list below the lines. */
  onShowOutput: () => void;
  /** Opens the "Adjust capacity" dialog; absent on a past day. */
  onAdjust?: () => void;
  /** Why no machine can be added or stopped, shown beside the disabled button. */
  adjustBlocked?: string | null;
}) {
  const { mp, setup, running, closed, placed, capacity, opened, stopped, lineTotal, schedule, otOn } = board;
  const changesIn = (code: "day" | "night") => [
    ...opened.filter((line) => line.shifts[code]).map((line) => ` + ${line.label}`),
    ...stopped.filter((line) => stopTakes(line.stop, code, { otOn: otOn[code], schedule })).map((line) => ` − ${line.label}`),
  ].join("");
  const day = capacity?.shifts?.day;
  const night = capacity?.shifts?.night;
  return <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-2xl border border-base-300 bg-base-100 px-4 py-3 text-xs tabular-nums shadow-xs sm:px-5">
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
      <span className="cursor-help text-sm font-extrabold text-base-content" title={title}>{gate}</span>
      {!mp && <><span className="inline-flex items-baseline gap-1.5">
        <span className="text-lg font-extrabold leading-none text-base-content">{running}</span>
        <span className="font-semibold text-base-content/50">/ {lineTotal} lines</span>
      </span>
      <Divider /></>}
      {(["day", "night"] as const).map((code) => {
        const shift = code === "day" ? day : night;
        const quota = mp?.day.plan.shifts[code];
        const ended = Boolean(mp && shift?.open && shift.timeLeft === 0);
        return <span key={code} className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          <ShiftInfo code={code === "day" ? "D/S" : "N/S"} hours={shiftHoursText(code, otOn[code], schedule)} open={Boolean(shift?.open)}
            text={!mp || !shift?.open ? shiftText(shift, changesIn(code)) : ended ? "Shift ended" : shift.otOn ? "OT" : ""} />
          {quota?.open && <>
            {quota.lines === null
              ? <span className="text-base-content/60" title="No max lines entered: as many as the people allow">Line <span className="font-bold text-base-content">{quota.linesUsed}</span></span>
              : <MpQuota label="Line" used={quota.linesUsed} total={quota.lines} />}
            <MpQuota label="People" used={quota.peopleUsed} total={quota.people} />
          </>}
        </span>;
      })}
      {closed.length > 0 && <span className="text-base-content/45" title="Machines not running in the capacity setting">Off: {closed.map((option) => option.label).join(", ")}</span>}
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <span className="font-semibold text-base-content/60"><span className="font-extrabold text-base-content">{placed.length}</span> lots waiting</span>
      {output && <button type="button" onClick={onShowOutput}
        title={`${output.length} lot${output.length === 1 ? "" : "s"} finished at ${gate} on this date. Click to see the list.`}
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 font-bold text-emerald-800 transition-colors hover:bg-emerald-100">
        <Check size={13} aria-hidden />
        OUTPUT {output.length}
      </button>}
      {onAdjust && <span className="inline-flex flex-wrap items-center gap-2">
        {adjustBlocked && <span id="adjust-capacity-blocked" className="font-medium text-base-content/65">{adjustBlocked}</span>}
        <button type="button" aria-describedby={adjustBlocked ? "adjust-capacity-blocked" : undefined} disabled={Boolean(adjustBlocked)} onClick={onAdjust}
          className="btn btn-xs btn-primary h-8 rounded-lg px-3 text-xs font-bold shadow-xs">
          <SlidersHorizontal size={13} />
          Adjust capacity
        </button>
      </span>}
    </div>
    {mp && (["day", "night"] as const).some((code) => mp.day.shifts[code].open && mp.day.shifts[code].people === null) && <p className="basis-full text-[11px] text-amber-700">
      People are not entered for every shift, so they do not limit the lines. Enter them in Capacity Configuration.
    </p>}
    {setup.assumed && <p className="basis-full text-[11px] text-amber-700">
      Line count unavailable from the server. Restart the backend to read MC per shift; showing 1 line.
    </p>}
  </div>;
}

const Divider = () => <span className="h-4 w-px bg-slate-300" aria-hidden />;

/** One shift: the same colours as the Lines table (D/S amber square, N/S purple dot). */
function ShiftInfo({ code, hours, text, open }: { code: "D/S" | "N/S"; hours: string; text: string; open: boolean }) {
  const day = code === "D/S";
  return <span className={`inline-flex items-center gap-1.5 ${open ? "" : "text-base-content/40"}`} title={`${code} ${hours}`}>
    <span className={`h-2 w-2 ${day ? "rounded-xs" : "rounded-full"}`} style={{ background: open ? (day ? "#f59e0b" : "#6d4fd8") : "#cbd5e1" }} />
    <span className={`font-extrabold ${open ? (day ? "text-[#8a5a00]" : "text-[#5a3fc0]") : ""}`}>{code}</span>
    <span className="font-semibold text-base-content/70">{text}</span>
  </span>;
}
