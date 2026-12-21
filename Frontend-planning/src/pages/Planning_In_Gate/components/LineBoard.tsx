import { useEffect, useState } from "react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import {
  formatClock, lineClock, lineDayMin,
  type LineColumn, type LineOption, type PlacedLot, type SoPriority,
} from "../utils/lineBoard";
import type { LineBoardData } from "../hooks/useLineBoard";
import { PRIORITY_STYLE } from "./priorityStyle";

const min = (value: number) => Math.round(value).toLocaleString();
const shortDate = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}` : value || "—");

/** Minutes after 08:00 of the factory day, for the running-now mark. */
const factoryNow = () => {
  const now = new Date();
  return (now.getHours() * 60 + now.getMinutes() - 480 + 1440) % 1440;
};

interface Props {
  isToday: boolean;
  board: LineBoardData;
  search: string;
}

/**
 * One table for the gate and day: a column per line open in the capacity setting, a row per run
 * order (1, 2, 3 …). Lots whose SO is Urgent, High or Top (Planning Summary's priority) come first,
 * in that order; other lots keep the queue order. Each lot goes on the line free soonest. Read only.
 */
export function LineBoard({ isToday, board, search }: Props) {
  const [now, setNow] = useState(factoryNow);
  useEffect(() => {
    if (!isToday) return;
    const timer = window.setInterval(() => setNow(factoryNow()), 60000);
    return () => window.clearInterval(timer);
  }, [isToday]);

  const { lines, columns } = board;
  const depth = Math.max(0, ...columns.map((column) => column.lots.length));
  const query = search.trim().toLowerCase();
  const matches = (lot: LotItem) => !query || [lot.label, lot.product, lot.item].some((value) => value?.toLowerCase().includes(query));

  return <div className="flex flex-col gap-3">
    {lines.length === 0
      ? <div role="status" className="rounded-[10px] border border-slate-300 py-10 text-center text-sm text-base-content/50">Gate closed on this date. No line runs.</div>
      : <div className="overflow-x-auto rounded-xl border border-base-300">
        <table className="w-full table-fixed text-sm tabular-nums" style={{ minWidth: 64 + columns.length * 200 }}>
          <colgroup>
            <col style={{ width: 64 }} />
            {columns.map((column) => <col key={column.key} />)}
          </colgroup>
          <thead>
            <tr className="border-b border-base-300 bg-slate-100 text-slate-700">
              <th scope="col" className="border-r border-base-300 px-2 py-2.5 text-center text-[11px] font-extrabold uppercase tracking-wide">No</th>
              {columns.map((column, index) => <LineHead key={column.key} number={index + 1} column={column} />)}
            </tr>
          </thead>
          <tbody>
            {depth === 0 && <tr><td colSpan={columns.length + 1} className="py-10 text-center text-base-content/50">No lot waiting at this gate on this date.</td></tr>}
            {Array.from({ length: depth }, (_, row) => <tr key={row} className="border-b border-base-300">
              <td className="border-r border-base-200 bg-slate-50/60 px-2 text-center text-xs font-bold">{row + 1}</td>
              {columns.map((column) => {
                const item = column.lots[row];
                return item
                  ? <LotCell key={column.key} item={item} line={column} isToday={isToday} now={now} dimmed={!matches(item.lot)} />
                  : <td key={column.key} className="border-r border-base-200 last:border-r-0" />;
              })}
            </tr>)}
          </tbody>
          {depth > 0 && <tfoot>
            <tr className="h-10 bg-slate-50 text-xs">
              <td className="border-r border-base-200 px-2 text-center text-[11px] font-extrabold uppercase tracking-wide text-slate-700">Load</td>
              {columns.map((column) => <LoadCell key={column.key} column={column} />)}
            </tr>
          </tfoot>}
        </table>
      </div>}
  </div>;
}

function PriorityTag({ priority }: { priority: SoPriority }) {
  const style = PRIORITY_STYLE[priority];
  if (!style) return null;
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase leading-none tracking-wide ${style.badge}`}>{priority}</span>;
}

function LineHead({ number, column }: { number: number; column: LineOption }) {
  return <th scope="col" className="border-r border-base-300 px-3 py-2 text-left font-normal last:border-r-0">
    <div className="text-[11px] font-extrabold uppercase tracking-wide">Line {number}</div>
    <div className="truncate text-sm font-bold text-base-content">
      {column.label}{column.mcType && <span className="ml-1 text-[11px] font-medium text-base-content/50">{column.mcType}</span>}
    </div>
    <div className="flex gap-1.5 text-[10px] font-bold">
      <span className={column.shifts.day ? "text-[#8a5a00]" : "text-base-content/25 line-through"}>D/S</span>
      <span className={column.shifts.night ? "text-[#5a3fc0]" : "text-base-content/25 line-through"}>N/S</span>
    </div>
  </th>;
}

function LotCell({ item, line, isToday, now, dimmed }: { item: PlacedLot; line: LineOption; isToday: boolean; now: number; dimmed: boolean }) {
  const { lot, priority } = item;
  const style = priority ? PRIORITY_STYLE[priority] : undefined;
  const start = item.loadMin === null ? null : lineClock(item.startMin, line.shiftMin);
  const end = item.loadMin === null ? null : lineClock(item.endMin, line.shiftMin);
  const running = isToday && start !== null && end !== null && start <= now && now < end;
  const over = item.loadMin !== null && end === null;
  const time = item.loadMin === null ? "No UPH" : start === null ? "Next day" : `${formatClock(start)}–${end === null ? "next day" : formatClock(end)}`;
  return <td title={`${lot.label} · ${lot.product}\nPriority ${priority ?? "—"} · Due ${lot.dueDate || "—"} · Must out ${lot.mustOut || "—"}${item.loadMin !== null ? `\n${min(item.loadMin)} min` : ""}${item.fixedNotOpen ? `\nFixed machine not open: ${(lot.fixedMcNos ?? []).join(", ")}` : ""}`}
    className={`border-r border-base-200 px-3 py-1.5 align-top last:border-r-0 ${running ? "bg-[#316be8]/8" : over ? "bg-rose-50/70" : ""} ${dimmed ? "opacity-30" : ""}`}>
    <div className="flex items-center gap-1.5">
      <span className="min-w-0 flex-1 truncate font-bold">{lot.kind === "unidentified" ? "No lot identity" : lot.label}</span>
      {running && <span className="shrink-0 rounded bg-[#316be8] px-1.5 py-0.5 text-[9.5px] font-extrabold leading-none text-white">NOW</span>}
      {priority && <PriorityTag priority={priority} />}
      {lot.isHold && <span className="shrink-0 rounded border border-amber-300 bg-amber-50 px-1 text-[9.5px] font-bold leading-4 text-amber-700">HOLD</span>}
    </div>
    <div className="truncate text-xs text-base-content/55">{lot.product}</div>
    <div className="flex justify-between text-[11px] text-base-content/55">
      <span className={over ? "font-semibold text-rose-600" : ""}>{time}</span>
      <span className={style ? `font-bold ${style.text}` : ""}>Due {shortDate(lot.dueDate)}</span>
    </div>
  </td>;
}

function LoadCell({ column }: { column: LineColumn & LineOption }) {
  const capacityMin = lineDayMin(column.shiftMin);
  const pct = capacityMin ? Math.round((column.loadMin / capacityMin) * 100) : null;
  const status = pct === null ? null : loadStatus(pct);
  const barClass = status === "red" ? "bg-rose-500" : status === "yellow" ? "bg-amber-500" : "bg-emerald-500";
  const textClass = status === "red" ? "text-rose-600" : status === "yellow" ? "text-amber-700" : "text-emerald-700";
  return <td className="border-r border-base-200 px-3 last:border-r-0">
    <div className="flex items-center gap-2">
      <div className="relative flex h-2 w-16 shrink-0 items-center rounded-full bg-slate-200/85">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct === null ? 0 : Math.min(100, pct)}%` }} />
        <span className="absolute -right-px top-1/2 h-3 w-[1.5px] -translate-y-1/2 bg-slate-700" />
      </div>
      <span className={`font-extrabold ${pct === null ? "text-base-content/40" : textClass}`}>{pct === null ? "—" : `${pct}%`}</span>
      <span className="ml-auto text-[11px] text-base-content/55">{column.lots.length} lot · {min(column.loadMin)} min</span>
    </div>
  </td>;
}
