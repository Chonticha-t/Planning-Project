import { useMemo, useState } from "react";
import { AlertTriangle, Flame } from "lucide-react";
import type { CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { assignLotsToLines, lineSetup, type PlacedLot } from "../utils/lineBoard";

const URGENT_WINDOWS = [0, 1, 2, 3, 5, 7];

const minutes = (value: number) => (value >= 60 ? `${(value / 60).toFixed(1)} h` : `${Math.round(value)} min`);

interface Props {
  gate: string;
  date: string;
  /** Lots still waiting at the gate, in queue order. */
  lots: readonly LotItem[];
  capacity?: CapacityDay;
  search: string;
}

/** Spread the day's queue over the open lines: urgent lots first, each lot to the line free soonest. */
export function LineBoard({ gate, date, lots, capacity, search }: Props) {
  const [urgentWithinDays, setUrgentWithinDays] = useState(2);
  const setup = useMemo(() => lineSetup(capacity), [capacity]);
  const columns = useMemo(
    () => assignLotsToLines(lots, setup.lines, { date, urgentWithinDays }),
    [lots, setup.lines, date, urgentWithinDays],
  );
  const query = search.trim().toLowerCase();
  const matches = (lot: LotItem) => !query || [lot.label, lot.product, lot.item].some((value) => value?.toLowerCase().includes(query));
  const urgentCount = columns.reduce((sum, column) => sum + column.lots.filter((placed) => placed.urgency).length, 0);
  const shifts = capacity ? Object.entries(capacity.shifts ?? {}).filter(([, shift]) => shift?.open) : [];

  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-base-300 bg-base-200/40 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-bold text-base-content">{gate} · {date}</span>
        {setup.lines.length === 0
          ? <span className="font-semibold text-rose-600">Gate closed on this date</span>
          : <>
            <span className="rounded-full bg-[#316be8]/10 px-2.5 py-0.5 font-bold text-[#316be8]">
              {setup.lines.length} line{setup.lines.length === 1 ? "" : "s"} open
            </span>
            {shifts.map(([code, shift]) => <span key={code} className="rounded bg-base-100 px-2 py-0.5 text-base-content/70 border border-base-300">
              {code === "day" ? "Day" : "Night"}: MC {shift.mc ?? "—"}{shift.manpower ? ` · ${shift.manpower} man` : ""}{shift.otOn ? " · OT" : ""}
            </span>)}
            {setup.capacityPerLineMin !== null && <span className="text-base-content/60">{minutes(setup.capacityPerLineMin)} per line</span>}
            {setup.assumed && <span className="text-amber-700">Line count unavailable, showing 1 line</span>}
          </>}
      </div>
      <label className="flex items-center gap-2 text-xs">
        <Flame size={13} className="text-rose-500" />
        <span className="font-medium">Urgent: due</span>
        <select className="select select-xs" value={urgentWithinDays} onChange={(event) => setUrgentWithinDays(Number(event.target.value))}>
          {URGENT_WINDOWS.map((days) => <option key={days} value={days}>{days === 0 ? "overdue or today" : `within ${days} day${days === 1 ? "" : "s"}`}</option>)}
        </select>
        <span className="text-base-content/60">{urgentCount} urgent</span>
      </label>
    </div>

    {setup.lines.length > 0 && (lots.length === 0
      ? <div role="status" className="rounded-xl border border-base-300 p-6 text-center text-sm text-base-content/60">No lot waiting at this gate on this date.</div>
      : <div className="flex gap-3 overflow-x-auto pb-2">
        {columns.map((column) => {
          const fill = setup.capacityPerLineMin ? column.loadMin / setup.capacityPerLineMin : null;
          return <section key={column.key} aria-label={column.label} className="flex w-64 shrink-0 flex-col rounded-xl border border-base-300 bg-base-100">
            <header className="border-b border-base-200 px-3 py-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold">{column.label}</h3>
                <span className="text-xs text-base-content/60">{column.lots.length} lot{column.lots.length === 1 ? "" : "s"}</span>
              </div>
              <div className="mt-1 text-[11px] text-base-content/60">
                {minutes(column.loadMin)}{setup.capacityPerLineMin !== null ? ` / ${minutes(setup.capacityPerLineMin)}` : ""}
              </div>
              {fill !== null && <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-base-200">
                <div className={`h-full ${fill > 1 ? "bg-rose-500" : fill > 0.85 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, fill * 100)}%` }} />
              </div>}
            </header>
            <ol className="flex flex-col gap-1.5 p-2">
              {column.lots.map((placed, index) => <LotCard key={placed.lot.id} placed={placed} order={index + 1}
                capacityPerLineMin={setup.capacityPerLineMin} dimmed={!matches(placed.lot)} />)}
              {column.lots.length === 0 && <li className="py-4 text-center text-xs text-base-content/40">Free</li>}
            </ol>
          </section>;
        })}
      </div>)}
  </div>;
}

function LotCard({ placed, order, capacityPerLineMin, dimmed }: { placed: PlacedLot; order: number; capacityPerLineMin: number | null; dimmed: boolean }) {
  const { lot, urgency } = placed;
  const overCapacity = capacityPerLineMin !== null && placed.endMin > capacityPerLineMin;
  const tone = urgency === "overdue" ? "border-rose-300 bg-rose-50" : urgency === "near" ? "border-orange-300 bg-orange-50" : "border-base-300 bg-base-100";
  return <li className={`rounded-lg border px-2.5 py-1.5 text-xs ${tone} ${dimmed ? "opacity-30" : ""}`}>
    <div className="flex items-center justify-between gap-2">
      <span className="font-bold"><span className="mr-1 text-base-content/50">{order}.</span>{lot.kind === "unidentified" ? "No lot identity" : lot.label}</span>
      {urgency && <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-white ${urgency === "overdue" ? "bg-rose-600" : "bg-orange-500"}`}>
        {urgency === "overdue" ? "OVERDUE" : "URGENT"}
      </span>}
    </div>
    <div className="truncate text-base-content/70" title={lot.product}>{lot.product}</div>
    <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-base-content/60">
      <span>Due {lot.dueDate || "—"}</span>
      <span>{formatGateQuantity(lot.qty, "piece")} pcs · {placed.loadMin !== null ? minutes(placed.loadMin) : "no UPH"}</span>
    </div>
    {(overCapacity || placed.fixedNotOpen || lot.isHold) && <div className="mt-1 flex flex-wrap gap-1 text-[10px] font-semibold">
      {overCapacity && <span className="inline-flex items-center gap-0.5 text-rose-600"><AlertTriangle size={10} />Past today's capacity</span>}
      {placed.fixedNotOpen && <span className="text-amber-700" title={(lot.fixedMcNos ?? []).join(", ")}>Fixed machine not open</span>}
      {lot.isHold && <span className="text-amber-700">HOLD</span>}
    </div>}
  </li>;
}
