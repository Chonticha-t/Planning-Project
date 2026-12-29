import { useState, type Ref } from "react";
import { ChevronRight } from "lucide-react";
import { ProductWipRoutingModal } from "../../Capacity_Leveling/components/ProductWipRoutingModal";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { SHIFT_END, SHIFT_START } from "../utils/extraLines";
import { outputHours, type OutputRow } from "../utils/finishedPlan";

const SHIFTS = [
  { key: "day", code: "D/S", band: "bg-amber-50 text-[#8a5a00]" },
  { key: "night", code: "N/S", band: "bg-violet-50 text-[#5a3fc0]" },
] as const;
const TIMINGS = ["On plan", "Late", "Early", "Not in plan"] as const;
const lotsText = (count: number) => `${count} lot${count === 1 ? "" : "s"}`;
/** Sheets round up per lot, as in the Lines totals; lots without a count are named, never taken as 0. */
const sheetsText = (rows: readonly OutputRow[]) => {
  const unknown = rows.filter((row) => row.sheets === null).length;
  const total = rows.reduce((sum, row) => sum + Math.ceil(row.sheets ?? 0), 0);
  return `${total.toLocaleString()} sheets${unknown ? ` (no count for ${lotsText(unknown)})` : ""}`;
};

/**
 * The lots that finished at the gate on the day, hour by hour, below the Lines table: which lots are done, whether
 * they kept to the plan, and when the gate was quiet. They stand apart from the lines because no scan says which
 * machine ran a lot. What most lots share (the next gate) is said once; a lot shows only what differs.
 */
export function OutputSection({ output, gate, search, now, ref }: {
  output: readonly OutputRow[];
  gate: string;
  search: string;
  /** The factory minute on today's board, else null. */
  now: number | null;
  ref?: Ref<HTMLDetailsElement>;
}) {
  const [routingLot, setRoutingLot] = useState<OutputRow | null>(null);
  const query = search.trim().toLowerCase();
  const matches = (row: OutputRow) => !query || [row.product, row.lotNo].some((value) => value.toLowerCase().includes(query));
  const counts = new Map<string, number>();
  for (const row of output) counts.set(row.nextGate, (counts.get(row.nextGate) ?? 0) + 1);
  const nextGates = [...counts].sort((a, b) => b[1] - a[1]);
  const timings = TIMINGS.map((timing) => ({ timing, count: output.filter((row) => row.timing === timing).length })).filter((item) => item.count > 0);
  const shifts = SHIFTS.map((shift) => ({ ...shift, rows: output.filter((row) => row.shift === shift.code) }))
    .filter(({ key, rows }) => rows.length > 0 || (now !== null && now >= SHIFT_START[key] && now < SHIFT_END[key]))
    .map((shift) => ({ ...shift, hours: outputHours(shift.rows, shift.key, now) }));
  // Both shifts share one scale, so their bars compare.
  const busiest = Math.max(1, ...shifts.flatMap(({ hours }) => hours.map((hour) => hour.rows.length)));

  return <>
    <details ref={ref} open className="in-gate-output group [--done:#047857] [--late:#b45309] overflow-hidden rounded-xl border border-slate-300 tabular-nums">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 px-3 py-2.5 text-xs font-medium text-base-content/65 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-1.5">
          <ChevronRight size={14} aria-hidden className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
          <h3 className="text-sm font-extrabold text-base-content">OUTPUT {gate}</h3>
        </span>
        <span><span className="text-lg font-extrabold leading-none text-(--done)">{output.length}</span> lot{output.length === 1 ? "" : "s"}</span>
        {output.length > 0 && <>
          <span>{sheetsText(output)}</span>
          <span>to {nextGates.map(([name, count]) => `${name} ${count}`).join(", ")}</span>
          <span className="flex flex-wrap gap-x-3 border-l border-slate-300 pl-5" title={`The day a lot finished against its planned date at ${gate} in the current plan`}>
            {timings.map(({ timing, count }) => <span key={timing} className={timing === "Late" ? "text-(--late)" : ""}>
              {timing} <span className={`font-extrabold ${timing === "Late" ? "" : "text-base-content"}`}>{count}</span>
            </span>)}
          </span>
          <span className="ml-auto text-base-content/50" title={`Not when the machine at ${gate} stopped`}>Time = next gate scan in</span>
        </>}
      </summary>
      {output.length === 0 ? <p className="border-t border-base-300 px-3 py-6 text-center text-sm text-base-content/50">No lot finished on this day.</p>
        : <div className={`grid items-start border-t border-base-300 ${shifts.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {shifts.map(({ key, code, band, rows, hours }, index) => <section key={key} className={index > 0 ? "h-full border-slate-300 max-lg:border-t lg:border-l" : ""}>
            <h4 className={`px-3 py-1.5 text-[11px] font-extrabold ${band}`}>
              {/* One shift alone has the totals of the header above it. */}
              {code}{shifts.length > 1 && <span className="ml-2.5 font-semibold">{lotsText(rows.length)}{rows.length > 0 && `, ${sheetsText(rows)}`}</span>}
            </h4>
            <ol>
              {hours.map((hour) => hour.rows.length === 0 && !hour.now
                ? <li key={hour.from} className="border-t border-base-300 bg-slate-50/80 px-3 py-0.5 text-[11px] text-base-content/60">
                  {hour.from}–{hour.to}<span className="ml-3 font-semibold">No output</span>
                </li>
                : <li key={hour.from} className={`grid grid-cols-[66px_minmax(0,1fr)] gap-x-6 border-t border-base-300 px-3 py-1.5 text-sm ${hour.now ? "shadow-[inset_3px_0_0_#316be8]" : ""}`}>
                  <div title={hour.now ? "The hour now" : undefined}>
                    <div className="flex justify-between">
                      <span className={`font-bold ${hour.now ? "text-blue-600" : ""}`}>{hour.from}</span>
                      <span className="font-extrabold text-(--done)" title={lotsText(hour.rows.length)}>{hour.rows.length || ""}</span>
                    </div>
                    <div aria-hidden className="mt-1 h-1.5 rounded-full bg-(--done)/40" style={{ width: `${(hour.rows.length / busiest) * 100}%` }} />
                  </div>
                  {hour.rows.length === 0 ? <span className="text-xs leading-5 text-base-content/60">No output yet</span>
                    : <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,168px),1fr))] gap-x-6 gap-y-1">
                      {hour.rows.map((row) => <OutputLot key={row.key} row={row} dimmed={!matches(row)} usualNextGate={nextGates[0][0]} onOpen={() => setRoutingLot(row)} />)}
                    </ul>}
                </li>)}
            </ol>
          </section>)}
        </div>}
    </details>
    <ProductWipRoutingModal
      isOpen={Boolean(routingLot)}
      prdName={routingLot?.product ?? ""}
      lotNo={routingLot?.lotNo}
      highlightGate={gate}
      onClose={() => setRoutingLot(null)}
    />
  </>;
}

/** The same lines as a lot in the Lines table, with the time it finished in the corner. Opens the lot's Routing WIP. */
function OutputLot({ row, dimmed, usualNextGate, onOpen }: { row: OutputRow; dimmed: boolean; usualNextGate: string; onOpen: () => void }) {
  return <li className={`-mx-1.5 min-w-0 ${dimmed ? "opacity-30" : ""}`}>
    <button type="button" onClick={onOpen} title={`${row.product} ${row.lotNo}\nClick to view Routing WIP`}
      className="block w-full cursor-pointer rounded-md px-1.5 py-0.5 text-left text-xs text-base-content/65 transition-colors hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-[#316be8]">
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] font-bold text-base-content">{row.product}</span>
        <span className="shrink-0 font-semibold text-(--done)">{row.time}</span>
      </span>
      <span className="flex justify-between gap-2">
        <span className="truncate">{row.lotNo}</span>
        <span className="shrink-0">{row.sheets === null ? "—" : `${formatGateQuantity(row.sheets, "sheet")} sht`}</span>
      </span>
      {(row.timing !== "On plan" || row.nextGate !== usualNextGate) && <span className="flex flex-wrap items-center gap-x-2 text-[11px] leading-4">
        {row.nextGate !== usualNextGate && <span className="font-semibold text-blue-600">to {row.nextGate}</span>}
        {row.timing === "Late" && <span className="font-semibold text-(--late)">Late {row.planned}</span>}
        {row.timing === "Early" && <span>Early {row.planned}</span>}
        {row.timing === "Not in plan" && <span className="rounded border border-base-content/25 px-1">Not in plan</span>}
      </span>}
    </button>
  </li>;
}
