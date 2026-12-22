import { Fragment, useMemo } from "react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { lineGroups, type LineShiftPlan, type ShiftPlan, type ShiftSlice, type SoPriority } from "../utils/lineBoard";
import type { LineBoardData } from "../hooks/useLineBoard";
import { PRIORITY_STYLE } from "./priorityStyle";

const num = (value: number) => Math.round(value).toLocaleString();
/** Sheets round up, as the List shows them (`formatGateQuantity`): a part sheet is still a sheet. */
const sheetNum = (value: number) => Math.ceil(value).toLocaleString();
const shortDate = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}` : value || "—");
const sum = (slices: readonly ShiftSlice[], pick: (slice: ShiftSlice) => number | null) =>
  slices.reduce((total, slice) => total + (pick(slice) ?? 0), 0);

type SectionKey = "day" | "night" | "over" | "other";
const SECTIONS: { key: SectionKey; code: string; band: string; text: string }[] = [
  { key: "day", code: "D/S", band: "bg-amber-50", text: "text-[#8a5a00]" },
  { key: "night", code: "N/S", band: "bg-violet-50", text: "text-[#5a3fc0]" },
  { key: "over", code: "Over capacity", band: "bg-rose-50", text: "text-rose-700" },
  { key: "other", code: "No load", band: "bg-slate-100", text: "text-base-content/60" },
];
const slicesOf = (plan: LineShiftPlan, key: SectionKey) => (key === "over" || key === "other" ? plan[key] : plan[key].slices);

type Column = LineBoardData["columns"][number];

interface Props {
  board: LineBoardData;
  search: string;
}

/**
 * The day per line, the way the production plan sheet reads: a column per line open in the capacity
 * setting, and for each shift its lots in run order with sheets, minutes and the shift's % MC run.
 * Lots keep the List's shift and queue order; SO priority (Planning Summary's) is a tag only.
 * A gate with machine types (AT-FVAC Q-CURE, P-TYPE) gets one table per type. Read only.
 */
export function LineBoard({ board, search }: Props) {
  const { lines, columns } = board;
  const plans = useMemo(() => columns.map((column) => column.plan), [columns]);
  const groups = useMemo(() => lineGroups(columns), [columns]);
  const query = search.trim().toLowerCase();
  const matches = (lot: LotItem) => !query || [lot.label, lot.product, lot.item].some((value) => value?.toLowerCase().includes(query));

  if (lines.length === 0) {
    return <div role="status" className="rounded-[10px] border border-slate-300 py-10 text-center text-sm text-base-content/50">Gate closed on this date. No line runs.</div>;
  }
  if (groups.length < 2) return <ShiftTable columns={columns} plans={plans} numbers={columns.map((_, index) => index + 1)} matches={matches} />;
  return <div className="flex flex-col gap-4">
    {groups.map((group) => {
      const groupColumns = group.indexes.map((index) => columns[index]);
      const lots = groupColumns.reduce((total, column) => total + column.lots.length, 0);
      return <section key={group.title ?? "none"} className="flex flex-col gap-2">
        <h3 className="flex items-baseline gap-2 text-xs">
          <span className="text-sm font-extrabold text-base-content">{group.title ?? "No machine type"}</span>
          <span className="font-semibold text-base-content/50">{groupColumns.length} lines · {lots} lots</span>
        </h3>
        <ShiftTable columns={groupColumns} plans={group.indexes.map((index) => plans[index])}
          numbers={group.indexes.map((_, index) => index + 1)} matches={matches} />
      </section>;
    })}
  </div>;
}

function ShiftTable({ columns, plans, numbers, matches }: {
  columns: readonly Column[];
  plans: readonly LineShiftPlan[];
  /** Line number shown in each column head. */
  numbers: readonly number[];
  matches: (lot: LotItem) => boolean;
}) {
  const sections = SECTIONS.filter((section) => section.key === "day" || section.key === "night" || plans.some((plan) => slicesOf(plan, section.key).length));
  const empty = columns.every((column) => column.lots.length === 0);
  return <div className="overflow-x-auto rounded-xl border border-base-300">
    <table className="w-full table-fixed text-sm tabular-nums" style={{ minWidth: 56 + columns.length * 210 }}>
      <colgroup>
        <col style={{ width: 56 }} />
        {columns.map((column) => <col key={column.key} />)}
      </colgroup>
      <thead>
        <tr className="border-b border-base-300 bg-slate-100 text-slate-700">
          <th scope="col" className="border-r border-slate-300 px-2 py-2.5 text-center text-[11px] font-extrabold uppercase tracking-wide">No</th>
          {columns.map((column, index) => <th key={column.key} scope="col" className="border-r border-slate-300 px-3 py-2 text-left font-normal last:border-r-0">
            {/* The machine's name when the shift chose its machines; otherwise "Line n" alone. */}
            {column.mcNo ? <>
              <div className="text-[11px] font-extrabold uppercase tracking-wide">Line {numbers[index]}</div>
              <div className="truncate text-sm font-bold text-base-content">{column.mcNo}</div>
            </> : <div className="text-sm font-bold text-base-content">Line {numbers[index]}</div>}
          </th>)}
        </tr>
      </thead>
      <tbody>
        {empty && <tr><td colSpan={columns.length + 1} className="py-10 text-center text-base-content/50">No lot waiting for these lines on this date.</td></tr>}
        {!empty && sections.map((section) => {
          const depth = Math.max(0, ...plans.map((plan) => slicesOf(plan, section.key).length));
          return <Fragment key={section.key}>
            <tr className={`border-b border-base-300 ${section.band}`}>
              <th scope="rowgroup" colSpan={columns.length + 1} className={`px-3 py-1.5 text-left text-[11px] font-extrabold uppercase tracking-wide ${section.text}`}>
                {section.code}
              </th>
            </tr>
            {Array.from({ length: depth }, (_, row) => <tr key={row} className="border-b border-base-200">
              <td className="border-r border-slate-300 bg-slate-50/60 px-2 text-center text-xs font-bold">{row + 1}</td>
              {plans.map((plan, index) => {
                const part = slicesOf(plan, section.key)[row];
                return part
                  ? <LotCell key={columns[index].key} part={part} dimmed={!matches(part.item.lot)} />
                  : <td key={columns[index].key} className="border-r border-slate-300 last:border-r-0" />;
              })}
            </tr>)}
            {depth === 0 && <tr className="border-b border-base-200">
              <td className="border-r border-slate-300 bg-slate-50/60" />
              {columns.map((column) => <td key={column.key} className="border-r border-slate-300 px-3 py-2 text-xs text-base-content/35 last:border-r-0">—</td>)}
            </tr>}
            {(section.key === "day" || section.key === "night") && <tr className="border-b border-base-300 bg-slate-50 text-xs">
              <td className="border-r border-slate-300 px-1 text-center text-[10px] font-extrabold uppercase tracking-wide text-slate-700">Total</td>
              {plans.map((plan, index) => <TotalCell key={columns[index].key} plan={plan[section.key as "day" | "night"]} running={columns[index].shifts[section.key as "day" | "night"]} />)}
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
  </div>;
}

function PriorityTag({ priority }: { priority: SoPriority }) {
  const style = PRIORITY_STYLE[priority];
  if (!style) return null;
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase leading-none tracking-wide ${style.badge}`}>{priority}</span>;
}

function LotCell({ part, dimmed }: { part: ShiftSlice; dimmed: boolean }) {
  const { lot, priority } = part.item;
  return <td title={`${lot.product} · ${lot.label}\nPriority ${priority ?? "—"} · Due ${lot.dueDate || "—"} · Must out ${lot.mustOut || "—"}${
    part.secPerSheet !== null ? `\n${part.secPerSheet.toFixed(2)} sec/sheet` : ""}${
    part.item.fixedNotOpen ? `\nFixed machine not open: ${(lot.fixedMcNos ?? []).join(", ")}` : ""}`}
    className={`border-r border-slate-300 px-3 py-1.5 align-top last:border-r-0 ${dimmed ? "opacity-30" : ""}`}>
    <div className="flex items-center gap-1.5">
      <span className="min-w-0 flex-1 truncate font-bold">{lot.product || "—"}</span>
      {priority && <PriorityTag priority={priority} />}
      {lot.isHold && <span className="shrink-0 rounded border border-amber-300 bg-amber-50 px-1 text-[9.5px] font-bold leading-4 text-amber-700">HOLD</span>}
    </div>
    <div className="flex justify-between gap-2 text-xs text-base-content/55">
      <span className="min-w-0 truncate">{lot.kind === "unidentified" ? "No lot identity" : lot.label}</span>
      <span className="shrink-0">Due {shortDate(lot.dueDate)}</span>
    </div>
    <div className="text-[11px] text-base-content/55">
      {part.sheets !== null && `${sheetNum(part.sheets)} sht · `}
      {part.min === null ? <span className="text-rose-600">No UPH</span> : `${num(part.min)} min`}
    </div>
  </td>;
}

function TotalCell({ plan, running }: { plan: ShiftPlan; running: boolean }) {
  if (!running) return <td className="border-r border-slate-300 px-3 py-1.5 text-base-content/35 last:border-r-0">Not running</td>;
  const pct = plan.capacityMin ? Math.round((plan.usedMin / plan.capacityMin) * 100) : null;
  const status = pct === null ? null : loadStatus(pct);
  const barClass = status === "red" ? "bg-rose-500" : status === "yellow" ? "bg-amber-500" : "bg-emerald-500";
  const textClass = status === "red" ? "text-rose-600" : status === "yellow" ? "text-amber-700" : "text-emerald-700";
  const lots = plan.slices.length;
  const sheets = sum(plan.slices, (slice) => (slice.sheets === null ? null : Math.ceil(slice.sheets)));
  return <td className="border-r border-slate-300 px-3 py-2 last:border-r-0"
    title={`% MC run: minutes planned / minutes this line works in the shift\n${lots} lot${sheets ? ` · ${sheetNum(sheets)} sheets` : ""}`}>
    <div className="flex items-center gap-2">
      <div className="relative flex h-2 w-14 shrink-0 items-center rounded-full bg-slate-200/85">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct === null ? 0 : Math.min(100, pct)}%` }} />
      </div>
      <span className={`font-extrabold ${pct === null ? "text-base-content/40" : textClass}`}>
        {pct === null ? "—" : `${pct}%`}
      </span>
      <span className="ml-auto text-[11px] text-base-content/60">{num(plan.usedMin)}{plan.capacityMin ? ` / ${num(plan.capacityMin)}` : ""} min</span>
    </div>
  </td>;
}
