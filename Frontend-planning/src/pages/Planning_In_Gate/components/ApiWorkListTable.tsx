import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, GripVertical } from "lucide-react";
import type { BoardShiftAllocation, CapacityDay, LotItem } from "../../Capacity_Leveling/types";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { mpDays } from "../../Capacity_Leveling/utils/mpLines";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { planStatus, summarizeActivePlan } from "../utils/savedPlan";
import { ROUTING_MESSAGES, useLotRouting, type LotRouting } from "../hooks/useLotRouting";
import { routeBadge, type RouteBadgeTone } from "../utils/routeBadge";

// Every pill keeps the same border, size and text weight so the column reads evenly; only the dot differs.
// at: blue dot; before (e.g. still in K1): hollow ring plus a muted factory prefix; check: amber, data disagree; none: grey.
const ROUTE_BADGE_STYLE: Record<RouteBadgeTone, { pill: string; dot: string }> = {
  at: { pill: "border-base-300/80 bg-base-100", dot: "bg-[#316be8]" },
  before: { pill: "border-base-300/80 bg-base-100", dot: "box-border border-2 border-base-content/40" },
  check: { pill: "border-amber-300 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  none: { pill: "border-base-300/80 bg-base-100 text-base-content/50", dot: "bg-base-300" },
};
import { ProductWipRoutingModal } from "../../Capacity_Leveling/components/ProductWipRoutingModal";
import { prefetchProductWipRouting } from "../../Capacity_Leveling/hooks/api";
import { Skeleton } from "@/components/Skeleton";
import type { FinishedEvidence, FinishedState } from "../hooks/useFinishedToday";
import { buildWorkRows, finishedTabLabel, finishedWhen } from "../utils/finishedPlan";

const unavailable = <span className="text-base-content/40" title="Not available in the saved plan">—</span>;
const PAGE_SIZE = 100;
type Filter = "all" | "queue" | "finished";
const rowShiftGroup = (lot: LotItem, allocation?: BoardShiftAllocation) =>
  lot.kind === "lot" && lot.passedGate ? "passed" : allocation?.status;

const shiftName = (allocation?: BoardShiftAllocation, lot?: LotItem | null) => {
  if (lot?.kind === "lot" && lot.passedGate) return "PASSED GATE · Already passed gate";
  switch (allocation?.status) {
    case "day": return "DAY SHIFT · Planned allocation";
    case "night": return "NIGHT SHIFT · Planned allocation";
    case "over": return "OVER CAPACITY · Review plan";
    case "no_load": return "NO LOAD · Not counted in shift capacity";
    case "none": return "REQUIREMENTS · No production lot";
    default: return "SHIFT UNASSIGNED · Capacity unavailable";
  }
};

interface Props {
  planOrder: LotItem[];
  savedPlanLots: LotItem[];
  search: string;
  allocations: ReadonlyMap<string, BoardShiftAllocation>;
  capacity?: CapacityDay;
  nightCardIds: ReadonlySet<string>;
  finished: FinishedState;
  /** The day shown (YYYY-MM-DD) and whether it is today: a lot that finished on another day shows that date. */
  date: string;
  isToday: boolean;
  canEdit?: boolean;
  onMoveUp?: (lot: LotItem, filter: "queue" | "all") => void;
  onMoveDown?: (lot: LotItem, filter: "queue" | "all") => void;
  onMoveToTop?: (lot: LotItem, filter: "queue" | "all") => void;
  onDragReorder?: (movingLotId: string, targetLotId: string, position: "before" | "after", filter: "queue" | "all") => void;
}

/** Keep the original queue design; all quantities come from the saved API snapshot. */
export function ApiWorkListTable({
  planOrder,
  savedPlanLots,
  search,
  allocations,
  capacity,
  nightCardIds,
  finished,
  date,
  isToday,
  canEdit = false,
  onMoveUp,
  onMoveDown,
  onMoveToTop,
  onDragReorder,
}: Props) {
  const [filter, setFilter] = useState<Filter>("queue");
  const [page, setPage] = useState(0);
  const [routeLot, setRouteLot] = useState<LotItem | null>(null);
  const [draggedLotId, setDraggedLotId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ lotId: string; position: "before" | "after" } | null>(null);
  const query = search.trim().toLowerCase();
  // A new search starts on the first page with the route details closed.
  const [searchedFor, setSearchedFor] = useState(query);
  if (searchedFor !== query) {
    setSearchedFor(query);
    setPage(0);
    setRouteLot(null);
  }
  const compactFinished = filter === "finished";
  const work = useMemo(() => buildWorkRows(planOrder, savedPlanLots, finished.rows), [planOrder, savedPlanLots, finished.rows]);
  const display = useMemo(() => work[filter].filter(row => !query || [row.lot?.product, row.lot?.label, row.evidence?.product, row.evidence?.lotNo]
    .some(value => value?.toLowerCase().includes(query))), [work, filter, query]);
  const summary = useMemo(() => summarizeActivePlan(planOrder, capacity?.capacityMin), [planOrder, capacity?.capacityMin]);
  // AT-FIN with its people entered: the same % as Capacity Leveling (people needed ÷ people there).
  const people = useMemo(() => {
    const gate = planOrder[0]?.gate;
    return gate && capacity ? mpDays({ [gate]: { [date]: capacity } }, planOrder, { excludePassed: true, nightCardIds }).get(`${gate}|${date}`)?.people : null;
  }, [planOrder, capacity, date, nightCardIds]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(display.length / PAGE_SIZE) - 1));
  const visible = display.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const routing = useLotRouting(visible.flatMap(row => row.lot ? [row.lot] : []));
  const pendingCount = work.queue.filter(row => row.lot?.kind === "lot").length;
  const allLotCount = work.all.filter(row => !row.lot || row.lot.kind === "lot").length;
  const countAvailable = Boolean(finished.checkedAt);
  const firstFinishedLoad = compactFinished && finished.loading && !countAvailable;
  const finishedCount = countAvailable ? finished.rows.length : "—";
  const activeQueueLots = useMemo(
    () => work.queue.map((row) => row.lot).filter((lot): lot is LotItem => Boolean(lot)),
    [work.queue],
  );
  const reorderFilter: "queue" | "all" = filter === "all" ? "all" : "queue";

  const handleDragStart = (lot: LotItem, e: React.DragEvent) => {
    e.dataTransfer.setData("text/plain", lot.id);
    e.dataTransfer.effectAllowed = "move";
    setDraggedLotId(lot.id);
  };

  const handleDragEnd = () => {
    setDraggedLotId(null);
    setDropTarget(null);
  };

  const handleDragOver = (targetLot: LotItem, e: React.DragEvent) => {
    if (!draggedLotId || draggedLotId === targetLot.id) {
      if (dropTarget) setDropTarget(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const bounds = e.currentTarget.getBoundingClientRect();
    const position = e.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    setDropTarget(prev => prev?.lotId === targetLot.id && prev.position === position ? prev : { lotId: targetLot.id, position });
  };

  const handleDrop = (targetLot: LotItem, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const movingId = e.dataTransfer.getData("text/plain") || draggedLotId;
    const currentTarget = dropTarget;
    setDraggedLotId(null);
    setDropTarget(null);
    if (movingId && movingId !== targetLot.id && currentTarget?.lotId === targetLot.id) {
      onDragReorder?.(movingId, targetLot.id, currentTarget.position, reorderFilter);
    }
  };

  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2.5 px-0.5 pt-0.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center gap-0.5 rounded-lg bg-base-200/80 p-0.5 border border-base-300">
          {([['all', `All lots (${countAvailable ? allLotCount : "—"})`], ['queue', `In queue (${pendingCount})`], ['finished', `${finishedTabLabel(isToday)} (${finishedCount})`]] as const).map(([value, text]) =>
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(0); }}
              className={`rounded-md px-3 py-1 text-xs font-bold transition-all cursor-pointer ${filter === value ? "bg-base-100 text-[#316be8] shadow-xs" : "text-base-content/60 hover:text-base-content"}`}>{text}</button>)}
        </div>
        {summary.needs > 0 && (
          <span className="text-xs text-base-content/50 font-medium">
            +{summary.needs} Need WIP
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 text-xs text-base-content/60">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span className="h-2 w-2 rounded-xs bg-[#f59e0b]" />
          <span>Day Shift</span>
        </span>
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span className="h-2 w-2 rounded-full bg-[#6d4fd8]" />
          <span>Night Shift</span>
        </span>
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span className="h-2 w-2 rounded-xs bg-[#ef4444]" />
          <span>Over</span>
        </span>
      </div>
    </div>
    {filter === "all" && <p className="text-xs text-base-content/60">Finished quantities, plan minutes and shift allocation are from the saved plan. They are not actual passed quantity or runtime. Unplanned or ambiguous matches have no plan values.</p>}
    {(finished.loading || finished.error || finished.unresolved > 0) && (
      <div className="text-xs text-base-content/60" role={finished.error ? "alert" : "status"}>
        {finished.loading ? "Loading next-gate SCAN IN evidence…"
          : finished.error ? <>{finished.error}{finished.checkedAt && " Showing the last checked results."} <button type="button" className="link" onClick={finished.reload}>Retry finished</button></>
          : <span>Some scans have unresolved routing or category and are excluded from the corresponding totals.</span>}
      </div>
    )}
    {routing.error && (
      <div className="text-xs text-amber-700" role="alert">
        {routing.error}{" "}
        <button type="button" className="link font-semibold" onClick={routing.retry}>Retry routing</button>
      </div>
    )}
    <div className="overflow-x-auto rounded-xl border border-base-300">
      <table className={`w-full ${compactFinished ? "min-w-[620px]" : "min-w-[980px]"} table-fixed text-sm text-base-content tabular-nums`}>
        <colgroup>{(compactFinished ? [7, 28, 18, 35, 12] : [5.5, 12.5, 9.5, 8.5, 8.5, 17, 7.5, 7.5, 13.5, 10]).map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}</colgroup>
        <thead><tr className="whitespace-nowrap bg-slate-100 border-b border-base-300 text-[11px] font-extrabold tracking-wide text-slate-700 uppercase">
          {[['NO', ''], ['PRODUCT', 'Lot No'], ['STATUS', filter === "queue" ? 'at save' : 'scan evidence / saved'], ['SHEET', '/ lot · plan'], ['PCS', '/ lot · plan'], ['ROUTE · WHERE NOW', 'latest WIP'], ['PLAN', '(Lot)'], ['PLAN', '(min)'], ['CAPACITY USED', 'planned'], ['ORDER', '']].map((column, index) => ({ column, index })).filter(({ index }) => !compactFinished || ![3, 4, 7, 8, 9].includes(index)).map(({ column: [title, sub], index }) =>
            <th key={index} scope="col" className={`px-2.5 py-2.5 border-r border-base-300 ${[3, 4, 7].includes(index) ? 'text-right' : index === 1 ? 'text-left' : 'text-center'}`}>
              <div>{title}</div>{sub && <div className="text-[10px] font-semibold normal-case text-slate-500">{sub}</div>}
            </th>)}
        </tr></thead>
        <tbody>
          <>
            {filter !== "finished" &&
            <tr className="h-10 bg-slate-50 border-b border-base-300 text-xs">
              <td colSpan={3} className="px-3 font-extrabold uppercase tracking-wider text-slate-700 border-r border-base-200">SAVED PLAN SUMMARY</td>
              <td className="px-2.5 text-right font-bold border-r border-base-200">{formatGateQuantity(summary.sheets, "sheet")}</td>
              <td className="px-2.5 text-right font-bold border-r border-base-200">{formatGateQuantity(summary.pcs, "piece")}</td>
              <td className="text-center border-r border-base-200">{unavailable}</td>
              <td className="text-center font-extrabold border-r border-base-200">{summary.lotCount}</td>
              <td className="px-2.5 text-right font-bold border-r border-base-200" title="Saved daily planning load; not remaining runtime">{summary.totalLoad === null ? unavailable : summary.totalLoad.toLocaleString()}</td>
              <td className="px-3 border-r border-base-200"><CapacityBar pct={!people ? summary.pct : people.available ? people.pct : null} byPeople={Boolean(people)} /></td>
              <td className="text-center">{unavailable}</td>
            </tr>}
            {visible.map((row, index) => {
              if (!row.lot && row.evidence) return <OutsidePlanFinishedRow key={row.key} record={row.evidence} sequence={row.sequence} ambiguous={row.matchStatus === "ambiguous"} compactFinished={compactFinished} date={date} />;
              if (!row.lot) return null;
              const { lot, sequence } = row;
              const allocation = allocations.get(lot.id);
              const group = rowShiftGroup(lot, allocation);
              const day = group === "day";
              const night = group === "night";
              const over = group === "over";
              const color = day ? "#f59e0b" : night ? "#6d4fd8" : over ? "#ef4444" : "#94a3b8";
              const previous = visible[index - 1];
              const showSection = !compactFinished && (!previous?.lot || rowShiftGroup(previous.lot, allocations.get(previous.lot.id)) !== group);
              return <QueueRow key={lot.id} lot={lot} sequence={sequence} color={color} showSection={showSection}
                section={shiftName(allocation, lot)} sectionClass={day ? "bg-amber-50 text-[#8a5a00]" : night ? "bg-violet-50 text-[#5a3fc0]" : over ? "bg-rose-50 text-rose-700" : "bg-base-200/50 text-base-content/60"}
                compactFinished={compactFinished} evidence={row.evidence} date={date} allocation={allocation} route={routing.routes.get(lot.id)} routeLoading={routing.loading}
                routeUnavailable={Boolean(routing.error)} onRoute={() => setRouteLot(lot)}
                activeQueueLots={activeQueueLots} canEdit={canEdit}
                onMoveUp={onMoveUp ? (item) => onMoveUp(item, reorderFilter) : undefined}
                onMoveDown={onMoveDown ? (item) => onMoveDown(item, reorderFilter) : undefined}
                onMoveToTop={onMoveToTop ? (item) => onMoveToTop(item, reorderFilter) : undefined}
                isDragging={draggedLotId === lot.id}
                isDropTarget={dropTarget?.lotId === lot.id}
                dropPosition={dropTarget?.lotId === lot.id ? dropTarget.position : null}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onDragOver={handleDragOver}
                onDrop={handleDrop} />;
            })}
            {/* Finished today, first check: skeleton rows in the table's own columns until evidence arrives. */}
            {!display.length && firstFinishedLoad && Array.from({ length: 5 }, (_, r) => <tr key={`skeleton-${r}`} aria-hidden className="h-14 border-b border-base-300">
              <td className="px-2 border-r border-base-200"><Skeleton className="mx-auto h-3 w-5" /></td>
              <td className="px-3 border-r border-base-200"><Skeleton className="h-3.5 w-32" /><Skeleton className="mt-1.5 h-2.5 w-20" /></td>
              <td className="px-2.5 border-r border-base-200"><Skeleton className="mx-auto h-5 w-24 rounded-full" /></td>
              <td className="px-3 border-r border-base-200"><Skeleton className="h-3 w-3/4" /></td>
              <td className="px-2.5"><Skeleton className="mx-auto h-3 w-12" /></td>
            </tr>)}
            {!display.length && !firstFinishedLoad && <tr><td colSpan={compactFinished ? 5 : 10} className="py-10 text-center text-base-content/50">{filter === "finished" ? countAvailable ? "No next-gate SCAN IN evidence found for this gate and date in latest WIP." : `${finishedTabLabel(isToday)} is not available yet.` : query ? "No lots match your search." : "No pending saved arrivals for this gate and day."}</td></tr>}
          </>
        </tbody>
      </table>
    </div>
    {display.length > PAGE_SIZE && <div className="flex justify-end items-center gap-3 text-xs">
      <span>{currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, display.length)} of {display.length}</span>
      <button type="button" className="btn btn-sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
      <button type="button" className="btn btn-sm" disabled={(currentPage + 1) * PAGE_SIZE >= display.length} onClick={() => setPage(currentPage + 1)}>Next</button>
    </div>}
    <ProductWipRoutingModal
      isOpen={Boolean(routeLot)}
      prdName={routeLot?.product ?? ""}
      lotNo={routeLot?.kind === "lot" ? routeLot.label.trim() || null : null}
      highlightGate={routeLot?.gate}
      onClose={() => setRouteLot(null)}
    />
  </div>;
}

function OutsidePlanFinishedRow({ record, sequence, ambiguous, compactFinished, date }: { record: FinishedEvidence; sequence: number; ambiguous: boolean; compactFinished: boolean; date: string }) {
  return <tr data-finished-row className="h-14 border-b border-base-300 bg-base-200/25" style={{ boxShadow: "inset 4px 0 0 #94a3b8" }}>
    <td className="px-2 text-center border-r border-base-200"><div className="inline-flex items-center gap-1"><Check size={13} className="text-base-content/40" /><span className="text-xs font-bold">{sequence}</span></div></td>
    <td className="px-3 py-1.5 border-r border-base-200"><div className="font-bold text-sm break-words">{record.product}</div><div className="text-xs text-base-content/55">{record.lotNo}</div></td>
    <td className="px-2.5 text-center border-r border-base-200">
      <span className="rounded-md bg-base-200 px-2.5 py-0.5 text-xs font-bold text-base-content/70">Finished</span>
      <div className="mt-1 text-[11px] tabular-nums" title={`Next gate SCAN IN: ${record.scannedAt}`}>
        {finishedWhen(record, date)}
        {record.shift && <span className="ml-1 text-[10px] font-semibold text-base-content/55">{record.shift}</span>}
      </div>
    </td>
    {!compactFinished && <><td className="px-2.5 text-right border-r border-base-200">{unavailable}</td>
    <td className="px-2.5 text-right border-r border-base-200">{unavailable}</td></>}
    <td className="px-3 text-center border-r border-base-200"><div className="text-xs font-bold">{record.gate} → {record.nextGate}</div><div className="text-[11px] text-base-content/60">SCAN IN · {record.currentProcess || record.nextGate}</div></td>
    <td className="px-2.5 text-center text-[10px] text-base-content/55 border-r border-base-200" title="No unique saved plan row is available">{ambiguous ? "Multiple plans" : "Unplanned"}</td>
    {!compactFinished && <><td className="px-2.5 text-center border-r border-base-200">{unavailable}</td>
    <td className="px-3 border-r border-base-200">{unavailable}</td>
    <td className="px-2.5 text-center">{unavailable}</td></>}
  </tr>;
}

function PlannedAllocation({ allocation }: { allocation?: BoardShiftAllocation }) {
  if (!allocation || ["none", "unassigned"].includes(allocation.status)) {
    return <div title={allocation?.reason ?? "Saved plan allocation; not actual utilization"}>{unavailable}</div>;
  }
  if (allocation.status === "no_load") {
    return <div title={allocation.reason ?? "Saved plan allocation"}><span className="text-[11px] font-semibold text-base-content/55">No load</span></div>;
  }

  const showDay = allocation.dayMin > 0 || allocation.status === "day";
  const showNight = allocation.nightMin > 0 || allocation.status === "night";
  const showOver = allocation.overflowMin > 0 || allocation.status === "over";

  return (
    <div title={allocation.reason ?? "Saved plan allocation; not actual utilization"} className="py-1 text-[11px] font-semibold tabular-nums leading-5">
      {showDay && <div className="text-[#8a5a00]">D/S {allocation.dayMin.toLocaleString()}m</div>}
      {showNight && <div className="text-[#5a3fc0]">N/S {allocation.nightMin.toLocaleString()}m</div>}
      {showOver && <div className="text-rose-600">Over {allocation.overflowMin.toLocaleString()}m</div>}
      {allocation.mpLine && <div className="text-base-content/60">MP {allocation.mpLine.mp}{allocation.mpLine.no ? ` · Line ${allocation.mpLine.no}` : ""}</div>}
    </div>
  );
}

function CapacityBar({ pct, byPeople }: { pct: number | null; byPeople: boolean }) {
  if (pct === null) {
    return (
      <div className="flex items-center gap-2" title="Planning load relative to saved capacity; not actual utilization">
        <div className="relative flex h-2 w-18 shrink-0 items-center rounded-full bg-slate-200/85">
          <span className="absolute -right-px top-1/2 h-3 w-[1.5px] -translate-y-1/2 bg-slate-700" />
        </div>
        <span className="text-xs font-extrabold text-base-content/40">—</span>
      </div>
    );
  }

  const status = loadStatus(pct);
  // Semantic colors matching Capacity Leveling: green (<=85%), yellow (86-100%), red (>100%)
  const barColor = status === "red" ? "bg-rose-500" : status === "yellow" ? "bg-amber-500" : "bg-emerald-500";
  const textColor = status === "red" ? "text-rose-600 dark:text-rose-400" : status === "yellow" ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400";

  return (
    <div
      className="flex items-center gap-2"
      title={byPeople ? `People needed: ${pct}% of the people there`
        : `Planning load: ${pct}% · ${status === "red" ? "Over capacity (>100%)" : status === "yellow" ? "High load (86–100%)" : "Normal load (≤85%)"}`}
    >
      <div className="relative flex h-2 w-18 shrink-0 items-center rounded-full bg-slate-200/85">
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
        <span className="absolute -right-px top-1/2 h-3 w-[1.5px] -translate-y-1/2 bg-slate-700" title="100% capacity threshold" />
      </div>
      <span className={`text-xs font-extrabold tabular-nums ${textColor}`}>
        {pct}%
      </span>
    </div>
  );
}

function QueueRow({
  lot,
  sequence,
  color,
  showSection,
  section,
  sectionClass,
  allocation,
  route,
  routeLoading,
  routeUnavailable,
  evidence,
  date,
  compactFinished,
  onRoute,
  activeQueueLots = [],
  canEdit = false,
  onMoveUp,
  onMoveDown,
  onMoveToTop,
  isDragging = false,
  isDropTarget = false,
  dropPosition = null,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  lot: LotItem;
  sequence: number;
  color: string;
  showSection: boolean;
  section: string;
  sectionClass: string;
  allocation?: BoardShiftAllocation;
  route?: LotRouting;
  routeLoading: boolean;
  routeUnavailable: boolean;
  onRoute: () => void;
  evidence?: FinishedEvidence;
  date: string;
  compactFinished: boolean;
  activeQueueLots?: LotItem[];
  canEdit?: boolean;
  onMoveUp?: (lot: LotItem) => void;
  onMoveDown?: (lot: LotItem) => void;
  onMoveToTop?: (lot: LotItem) => void;
  isDragging?: boolean;
  isDropTarget?: boolean;
  dropPosition?: "before" | "after" | null;
  onDragStart?: (lot: LotItem, e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (lot: LotItem, e: React.DragEvent) => void;
  onDrop?: (lot: LotItem, e: React.DragEvent) => void;
}) {
  const lotIndex = !lot.passedGate && !evidence ? activeQueueLots.findIndex((l) => l.id === lot.id) : -1;
  const canMoveUp = Boolean(canEdit && onMoveUp && lotIndex > 0);
  const canMoveDown = Boolean(canEdit && onMoveDown && lotIndex !== -1 && lotIndex < activeQueueLots.length - 1);
  const canMoveToTop = Boolean(canEdit && onMoveToTop && lotIndex > 0);
  const canDrag = Boolean(canEdit && !evidence && !lot.passedGate);

  const isTargetBefore = isDropTarget && dropPosition === "before";
  const isTargetAfter = isDropTarget && dropPosition === "after";
  const rowShadow = isTargetBefore
    ? `inset 4px 0 0 ${color}, inset 0 3px 0 0 #316be8`
    : isTargetAfter
    ? `inset 4px 0 0 ${color}, inset 0 -3px 0 0 #316be8`
    : `inset 4px 0 0 ${color}`;

  return <>
    {showSection && <tr className={`border-y border-base-300 ${sectionClass}`}><td colSpan={compactFinished ? 5 : 10} className="px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wide">{section}</td></tr>}
    <tr
      data-plan-row={!evidence ? true : undefined}
      data-finished-row={evidence ? true : undefined}
      draggable={canDrag}
      onDragStart={canDrag ? (e) => onDragStart?.(lot, e) : undefined}
      onDragEnd={canDrag ? () => onDragEnd?.() : undefined}
      onDragOver={canEdit && !evidence && !lot.passedGate ? (e) => onDragOver?.(lot, e) : undefined}
      onDrop={canEdit && !evidence && !lot.passedGate ? (e) => onDrop?.(lot, e) : undefined}
      className={`h-14 border-b border-base-300 transition-colors ${
        isDragging ? "opacity-35 bg-base-200/70" : "bg-base-100 hover:bg-base-200/60"
      }`}
      style={{ boxShadow: rowShadow }}
    >
      <td className="px-2 text-center border-r border-base-200">
        <div
          className={`inline-flex gap-1 items-center select-none ${
            canDrag ? "cursor-grab active:cursor-grabbing group/grip hover:text-primary" : ""
          }`}
          title={canDrag ? "Drag to reorder in queue" : undefined}
        >
          {evidence ? (
            <Check size={13} className="text-base-content/40" />
          ) : (
            <GripVertical
              size={14}
              className={
                canDrag
                  ? "text-base-content/45 group-hover/grip:text-primary transition-colors"
                  : "text-base-content/15"
              }
            />
          )}
          <span className="w-5 text-xs font-extrabold">{sequence}</span>
        </div>
      </td>
      <td className="px-3 py-1.5 border-r border-base-200"><div className="font-bold text-sm break-words">{lot.product}</div><div className="mt-0.5 text-xs font-semibold text-base-content/55">{lot.kind === "unidentified" ? "No lot identity" : lot.label}</div>{evidence && <div className="text-[10px] text-base-content/50">Plan: {lot.plannedDate}</div>}</td>
      <td className="px-2.5 text-center border-r border-base-200"><span title={evidence ? `Next gate SCAN IN: ${evidence.scannedAt}` : "Status captured when this plan was saved"} className={`inline-flex rounded-md px-2.5 py-0.5 text-xs font-bold ${evidence || lot.passedGate ? "bg-base-200 text-base-content/70" : lot.isHold ? "bg-[#fdecb3] text-[#8a5a00]" : lot.gateState === "in_gate" ? "bg-[#316be8] text-white" : "bg-base-200 text-base-content/70"}`}>{evidence ? "Finished" : lot.passedGate ? "Passed gate" : planStatus(lot)}</span>{evidence && <div className="mt-1 text-[11px] tabular-nums">{finishedWhen(evidence, date)}{evidence.shift && <span className="ml-1 text-[10px] font-semibold text-base-content/55">{evidence.shift}</span>}</div>}</td>
    {!compactFinished && <><td className="px-2.5 text-right font-bold text-xs border-r border-base-200">{formatGateQuantity(lot.sheets, "sheet")}</td>
      <td className="px-2.5 text-right font-bold text-xs border-r border-base-200">{formatGateQuantity(lot.qty, "piece")}</td></>}
      <td className="px-3 text-center border-r border-base-200">{(() => {
        const badge = routeBadge(route, routeLoading, routeUnavailable);
        const style = ROUTE_BADGE_STYLE[badge.tone];
        const lotNo = lot.kind === "lot" ? lot.label.trim() || null : null;
        const hint = badge.tone === "before" ? ROUTING_MESSAGES.outside_displayed_routing : "Click to view Routing WIP";
        return <button type="button" draggable={false} onDragStart={(e) => e.stopPropagation()} onMouseEnter={() => lot.product && prefetchProductWipRouting(lot.product, lotNo)} onClick={onRoute} title={hint} className={`inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 hover:border-[#316be8]/50 text-xs cursor-pointer ${style.pill}`}><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${style.dot}`} /><span className="truncate">{badge.prefix && <span className="font-semibold text-base-content/45">{badge.prefix} · </span>}{badge.label}</span></button>;
      })()}</td>
      <td className="px-2.5 text-center font-extrabold text-xs border-r border-base-200">{lot.kind === "lot" ? 1 : unavailable}</td>
      {!compactFinished && <><td className="px-2.5 text-right text-xs font-bold border-r border-base-200" title="Saved daily planning load; not runtime or ETA">{lot.kind === "lot" && lot.loadMin !== null ? lot.loadMin.toLocaleString() : unavailable}</td>
      <td className="px-3 border-r border-base-200" title={allocation?.reason ?? "Planned allocation from saved capacity; not actual utilization"}>
        <PlannedAllocation allocation={allocation} />
      </td>
      <td className="px-2 text-center">
        <div className="inline-flex gap-1">
          <button
            type="button"
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
            disabled={!canMoveUp}
            onClick={canMoveUp ? () => onMoveUp?.(lot) : undefined}
            title={canMoveUp ? "Move up in queue" : canEdit ? "Already at top" : "Switch to Planning mode to reorder"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border border-base-300 bg-base-100 text-base-content/80 transition-colors ${
              canMoveUp ? "hover:bg-primary hover:text-white hover:border-primary cursor-pointer shadow-2xs" : "disabled:opacity-25 cursor-not-allowed"
            }`}
          >
            <ArrowUp size={13} />
          </button>
          <button
            type="button"
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
            disabled={!canMoveDown}
            onClick={canMoveDown ? () => onMoveDown?.(lot) : undefined}
            title={canMoveDown ? "Move down in queue" : canEdit ? "Already at bottom" : "Switch to Planning mode to reorder"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border border-base-300 bg-base-100 text-base-content/80 transition-colors ${
              canMoveDown ? "hover:bg-primary hover:text-white hover:border-primary cursor-pointer shadow-2xs" : "disabled:opacity-25 cursor-not-allowed"
            }`}
          >
            <ArrowDown size={13} />
          </button>
          <button
            type="button"
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
            disabled={!canMoveToTop}
            onClick={canMoveToTop ? () => onMoveToTop?.(lot) : undefined}
            title={canMoveToTop ? "Move to top of queue" : canEdit ? "Already at top" : "Switch to Planning mode to reorder"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border border-base-300 bg-base-100 text-base-content/80 transition-colors ${
              canMoveToTop ? "hover:bg-primary hover:text-white hover:border-primary cursor-pointer shadow-2xs" : "disabled:opacity-25 cursor-not-allowed"
            }`}
          >
            <ArrowUpToLine size={13} />
          </button>
        </div>
      </td></>}
    </tr>
  </>;
}
