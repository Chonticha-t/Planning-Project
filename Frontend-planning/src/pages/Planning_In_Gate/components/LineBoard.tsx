import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ChevronRight, X } from "lucide-react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { smallToggleClass } from "../../Capacity_Leveling/utils/dialogStyles";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { adviseMpDay, lotMp, mpAdviceText, mpShiftGroups } from "../../Capacity_Leveling/utils/mpLines";
import type { ShiftOff } from "../../Capacity_Leveling/utils/shiftCalendar";
import { ProductWipRoutingModal } from "../../Capacity_Leveling/components/ProductWipRoutingModal";
import { prefetchProductWipRouting } from "../../Capacity_Leveling/hooks/api";
import { lineGroups, type LineShiftPlan, type ShiftPlan, type ShiftSlice } from "../utils/lineBoard";
import {
  CHANGE_DONE, changeHours, isShiftEnded, otOf, shiftTimeNote, stopTakes, type ExtraMachine, type ShiftClockOptions,
} from "../utils/extraLines";
import type { DropPlace, PinShift } from "../utils/lotPins";
import type { LineBoardData } from "../hooks/useLineBoard";
import { ROUTING_MESSAGES, useLotRouting, type LotRouting } from "../hooks/useLotRouting";
import { routeBadge } from "../utils/routeBadge";

const num = (value: number) => Math.round(value).toLocaleString();
/** Sheets round up (as `formatGateQuantity` does): a part sheet is still a sheet. */
const sheetNum = (value: number) => Math.ceil(value).toLocaleString();
const shortDate = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}` : value || "—");
const sum = (slices: readonly ShiftSlice[], pick: (slice: ShiftSlice) => number | null) =>
  slices.reduce((total, slice) => total + (pick(slice) ?? 0), 0);

const ROUTE_BTN_CLASS = "bg-blue-50/90 text-[#2563eb] hover:bg-blue-100";

type SectionKey = "day" | "night" | "over" | "other";
const SECTIONS: { key: SectionKey; code: string; band: string; text: string }[] = [
  { key: "day", code: "D/S", band: "bg-amber-50", text: "text-[#8a5a00]" },
  { key: "night", code: "N/S", band: "bg-violet-50", text: "text-[#5a3fc0]" },
  { key: "over", code: "Over capacity", band: "bg-rose-50", text: "text-rose-700" },
  { key: "other", code: "No load", band: "bg-slate-100", text: "text-base-content/60" },
];
const slicesOf = (plan: LineShiftPlan, key: SectionKey) => (key === "over" || key === "other" ? plan[key] : plan[key].slices);

type Column = LineBoardData["columns"][number];

/** Why a whole shift is closed on the date (shiftOff, the same words as Planning Leveling); null while it is open. */
export type ShiftsOff = Record<"day" | "night", ShiftOff | null>;

type StoredChange = Pick<ExtraMachine, "id" | "mcNo" | "action">;
/** The tint of a line added (blue) or stopped (grey) during the shift. */
const lineTint = (column: Column, head = false) => (column.extra ? (head ? "bg-[#316be8]/15" : "bg-[#316be8]/8")
  : column.stop ? (head ? "bg-base-content/15" : "bg-base-content/6") : "");

/** Where a dragged lot would land: beside a lot, or at the end of a line's shift. */
type DropSpot = { lineKey: string; shift: PinShift };
type DropTarget = { lotId: string; position: "before" | "after" } | DropSpot;

/** Putting lots on a line and shift by hand; without it a drag only reorders the queue. */
export interface PlaceByHand {
  onPlace: (lotId: string, spot: DropSpot, target?: DropPlace["target"]) => void;
  /** Lets the board place the lot again. */
  onGiveBack: (lotId: string) => void;
}

interface Props {
  board: LineBoardData;
  shiftsOff: ShiftsOff;
  search: string;
  activeQueueLots?: readonly LotItem[];
  canEdit?: boolean;
  onDragReorder?: (movingLotId: string, targetLotId: string, position: "before" | "after") => void;
  placeByHand?: PlaceByHand;
  /** Asks to stop a running line of the capacity setting; absent when that is not possible now. */
  onStopMachine?: (mcNo: string) => void;
  /** Asks to undo a change: an added machine leaves, a stopped one runs again. */
  onUndoChange?: (change: StoredChange) => void;
  saving?: boolean;
  /** The machine this planner just added: its column is scrolled into view once, since it sits after every other line. */
  justOpened?: { mcNo: string } | null;
}

/**
 * The day per line, the way the production plan sheet reads: a column per line open in the capacity
 * setting, and for each shift its lots in run order with sheets, minutes and the shift's % MC run.
 * Lots keep the plan's shift and the queue order.
 * A gate with machine types (AT-FVAC Q-CURE, P-TYPE) gets one table per type.
 * In Planning (edit) mode, a lot can be dragged to any line and shift, an empty or a full one too, and stays there
 * (utils/lotPins.ts); AT-FIN, and a database that cannot keep such lots yet, only reorder the queue.
 * A machine added during the shift is a blue column at the end and a stopped one a grey column; the lots
 * they moved say where they came from.
 * AT-FIN gets one table per MP group (people per line) and a list of the lots that fit on no line, with why.
 */
export function LineBoard({
  board,
  shiftsOff,
  search,
  activeQueueLots = [],
  canEdit = false,
  onDragReorder,
  placeByHand,
  onStopMachine,
  onUndoChange,
  saving = false,
  justOpened = null,
}: Props) {
  const { mp, lines, columns, placed, moved, baseLines, now, opened, stopped, over, overBefore, clock, placeBlocked } = board;
  const placing = canEdit && !mp ? placeByHand : undefined;
  // Where each moved lot was before a machine was added or stopped: "Line 2 N/S" or "over capacity".
  const movedFrom = useMemo(() => new Map([...moved].map(([id, item]) => [id, item.shift === "over" ? "over capacity"
    : `${baseLines[item.line]?.label ?? "another line"} ${item.shift === "day" ? "D/S" : "N/S"}`])), [moved, baseLines]);
  const plans = useMemo(() => columns.map((column) => column.plan), [columns]);
  const groups = useMemo(() => lineGroups(columns), [columns]);
  const boardLots = useMemo(() => placed.map((item) => item.lot), [placed]);
  const routing = useLotRouting(boardLots);
  const [routingLot, setRoutingLot] = useState<LotItem | null>(null);
  const [draggedLotId, setDraggedLotId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  /** Why the line under the dragged lot cannot take it, told when it is let go there. */
  const refused = useRef<string | null>(null);
  const activeQueueIds = useMemo(
    () => new Set(activeQueueLots.map((lot) => lot.id)),
    [activeQueueLots],
  );
  const boardRef = useRef<HTMLDivElement>(null);
  const shownOpened = useRef<typeof justOpened>(null);
  useEffect(() => {
    if (!justOpened || shownOpened.current === justOpened) return;
    const column = [...(boardRef.current?.querySelectorAll<HTMLElement>("[data-opened]") ?? [])]
      .find((item) => item.dataset.opened === justOpened.mcNo);
    if (!column) return; // The added machines have not come back yet.
    shownOpened.current = justOpened;
    column.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [justOpened, opened]);
  const query = search.trim().toLowerCase();
  const matches = (lot: LotItem) => !query || [lot.label, lot.product, lot.item].some((value) => value?.toLowerCase().includes(query));

  const draggedLot = useMemo(() => boardLots.find((lot) => lot.id === draggedLotId) ?? null, [boardLots, draggedLotId]);
  const blockedAt = (spot: DropSpot) => (placing && draggedLot ? placeBlocked(draggedLot, spot.lineKey, spot.shift) : null);

  const handleDragStart = (lot: LotItem, e: React.DragEvent) => {
    e.dataTransfer.setData("text/plain", lot.id);
    e.dataTransfer.effectAllowed = "move";
    refused.current = null;
    setDraggedLotId(lot.id);
  };

  const handleDragEnd = () => {
    if (refused.current) toast.error(refused.current);
    refused.current = null;
    setDraggedLotId(null);
    setDropTarget(null);
  };

  /** False over a place that cannot take the lot: the drop is then not offered. */
  const accepts = (spot: DropSpot | undefined): boolean => {
    if (!placing) return true;
    refused.current = spot ? blockedAt(spot) : "Drop the lot on D/S or N/S of a line.";
    if (!refused.current) return true;
    if (dropTarget) setDropTarget(null);
    return false;
  };

  const handleDragOver = (targetLot: LotItem, e: React.DragEvent, spot?: DropSpot) => {
    if (!draggedLotId || draggedLotId === targetLot.id) {
      refused.current = null;
      if (dropTarget) setDropTarget(null);
      return;
    }
    if (!accepts(spot)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const bounds = e.currentTarget.getBoundingClientRect();
    const position = e.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    setDropTarget((prev) => (prev && "lotId" in prev && prev.lotId === targetLot.id && prev.position === position ? prev : { lotId: targetLot.id, position }));
  };

  /** Over the free part of a line's shift: the lot goes behind its last lot. */
  const handleDragOverEnd = (spot: DropSpot, e: React.DragEvent) => {
    if (!placing || !draggedLotId || !accepts(spot)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget((prev) => (prev && "lineKey" in prev && prev.lineKey === spot.lineKey && prev.shift === spot.shift ? prev : spot));
  };

  const handleDropEnd = (spot: DropSpot, e: React.DragEvent) => {
    e.preventDefault();
    const movingId = e.dataTransfer.getData("text/plain") || draggedLotId;
    setDraggedLotId(null);
    setDropTarget(null);
    if (movingId) placing?.onPlace(movingId, spot);
  };

  const handleDrop = (targetLot: LotItem, e: React.DragEvent, spot?: DropSpot) => {
    e.preventDefault();
    e.stopPropagation();
    const movingId = e.dataTransfer.getData("text/plain") || draggedLotId;
    const currentTarget = dropTarget;
    setDraggedLotId(null);
    setDropTarget(null);
    if (movingId && movingId !== targetLot.id && currentTarget && "lotId" in currentTarget && currentTarget.lotId === targetLot.id) {
      if (!placing) onDragReorder?.(movingId, targetLot.id, currentTarget.position);
      else if (spot) placing.onPlace(movingId, spot, currentTarget);
    }
  };

  const waitingTable = (title: string, tone: "over" | "other", parts: readonly ShiftSlice[]) => parts.length > 0 && (
    <WaitingTable title={title} tone={tone} parts={parts}
      reasonOf={(lot) => mp?.allocations.get(lot.id)?.reason ?? null}
      advice={tone === "over" && mp ? mpAdviceText(adviseMpDay(mp.day.gate, mp.day.lots, mp.day.shifts)) : []}
      cell={(part) => <LotCell part={part} dimmed={!matches(part.item.lot)} route={routing.routes.get(part.item.lot.id)} routeLoading={routing.loading}
        routeUnavailable={Boolean(routing.error)} onOpenRouting={setRoutingLot}
        canDrag={Boolean(canEdit && activeQueueIds.has(part.item.lot.id) && !part.item.lot.passedGate)}
        isDragging={draggedLotId === part.item.lot.id}
        dropPosition={dropTarget && "lotId" in dropTarget && dropTarget.lotId === part.item.lot.id ? dropTarget.position : null}
        onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragOver={handleDragOver} onDrop={handleDrop} tint="" />} />
  );

  if (lines.length === 0 && !mp) {
    return <div role="status" className="rounded-[10px] border border-slate-300 px-4 py-10 text-center text-sm text-base-content/50">
      Gate closed on this date. No line runs.
      {activeQueueLots.length > 0 && <p className="mt-2 font-medium text-amber-700">
        {activeQueueLots.length} lot{activeQueueLots.length === 1 ? " is" : "s are"} still planned here: {activeQueueLots.map((lot) => (lot.kind === "lot" ? lot.label : lot.product)).join(", ")}. Move {activeQueueLots.length === 1 ? "it" : "them"} in Planning Leveling.
      </p>}
    </div>;
  }

  const renderTable = (tableColumns: readonly Column[], tablePlans: readonly LineShiftPlan[], numbers: readonly number[]) => (
    <ShiftTable
      columns={tableColumns}
      plans={tablePlans}
      numbers={numbers}
      shiftsOff={shiftsOff}
      matches={matches}
      routes={routing.routes}
      routeLoading={routing.loading}
      routeUnavailable={Boolean(routing.error)}
      onOpenRouting={setRoutingLot}
      activeQueueIds={activeQueueIds}
      canEdit={canEdit}
      draggedLotId={draggedLotId}
      dropTarget={dropTarget}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragOverEnd={handleDragOverEnd}
      onDropEnd={handleDropEnd}
      placing={placing}
      blockedAt={blockedAt}
      pinned={board.pinned}
      lost={board.lost}
      movedFrom={movedFrom}
      now={now}
      clock={clock}
      onStopMachine={onStopMachine}
      onUndoChange={onUndoChange}
      saving={saving}
    />
  );

  return <>
    {(opened.length > 0 || stopped.length > 0) && <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-medium tabular-nums text-blue-950">
      {opened.length > 0 && <strong>{opened.map((line) => line.label).join(", ")} added</strong>}
      {stopped.length > 0 && <strong>{stopped.map((line) => line.label).join(", ")} stopped</strong>}
      <span>Over capacity: {overBefore !== over && `from ${overBefore} to `}{over} lot{over === 1 ? "" : "s"}</span>
      <span>{moved.size} lot{moved.size === 1 ? "" : "s"} moved{moved.size > 0 && ", marked in blue"}</span>
      <span className="text-blue-950/70">Planning Leveling counts the same change in this date's capacity.</span>
    </div>}
    {routing.error && (
      <div role="alert" className="text-xs text-amber-700">
        {routing.error}{" "}
        <button type="button" className="link font-semibold" onClick={routing.retry}>Retry routing</button>
      </div>
    )}
    {mp && waitingTable("Over capacity", "over", mp.over)}
    <div ref={boardRef} onDragOverCapture={() => { refused.current = null; }}
      onDragLeave={(e) => {
        // Letting go also fires this, with no related target, just before the drag ends: the reason must stay for that.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) refused.current = null;
      }}>{groups.length < 2 && !mp
      ? renderTable(columns, plans, columns.map((_, index) => index + 1))
      : <div className="flex flex-col gap-4">
          {groups.map((group) => {
            const groupColumns = group.indexes.map((index) => columns[index]);
            const lots = groupColumns.reduce((total, column) => total + column.lots.length, 0);
            return <section key={group.title ?? "none"} className="flex flex-col gap-2">
              <h3 className="flex items-baseline gap-2 text-xs">
                <span className="text-sm font-extrabold text-base-content">{group.title ?? "No machine type"}</span>
                <span className="font-semibold text-base-content/50">{groupColumns.length} line{groupColumns.length === 1 ? "" : "s"} · {lots} lot{lots === 1 ? "" : "s"}</span>
                {mp && (["day", "night"] as const).map((code) => {
                  const load = mpShiftGroups(mp.day.plan.shifts[code]).find((item) => `MP ${item.mp}` === group.title);
                  if (!load || load.pct === null) return null;
                  const status = loadStatus(load.pct);
                  return <span key={code} className="font-semibold tabular-nums text-base-content/60" title={`${load.lines} line${load.lines === 1 ? "" : "s"} × ${load.mp} people`}>
                    {code === "day" ? "D/S" : "N/S"} {load.people} people <span className={`font-extrabold ${status === "red" ? "text-rose-600" : status === "yellow" ? "text-amber-700" : "text-emerald-700"}`}>{load.pct}%</span>
                  </span>;
                })}
              </h3>
              {renderTable(groupColumns, group.indexes.map((index) => plans[index]), group.indexes.map((_, index) => index + 1))}
            </section>;
          })}
        </div>}</div>
    {mp && waitingTable("No load", "other", mp.other)}
    <ProductWipRoutingModal
      isOpen={Boolean(routingLot)}
      prdName={routingLot?.product ?? ""}
      lotNo={routingLot?.kind === "lot" ? routingLot.label.trim() || null : null}
      highlightGate={routingLot?.gate}
      onClose={() => setRoutingLot(null)}
    />
  </>;
}

/** AT-FIN's lots on no line: each with its MP group and why, and what would make the day fit. */
function WaitingTable({ title, tone, parts, reasonOf, advice, cell }: {
  title: string;
  tone: "over" | "other";
  parts: readonly ShiftSlice[];
  reasonOf: (lot: LotItem) => string | null;
  advice: readonly string[];
  cell: (part: ShiftSlice) => React.ReactNode;
}) {
  const over = tone === "over";
  return <section className={`overflow-hidden rounded-xl border ${over ? "border-rose-300" : "border-base-300"}`}>
    <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 px-3 py-2 text-xs ${over ? "bg-rose-50 text-rose-950" : "bg-slate-100 text-base-content/70"}`}>
      <h3 className="text-sm font-extrabold">{title}: {parts.length} lot{parts.length === 1 ? "" : "s"}</h3>
      {advice.length > 0 && <p><span className="font-bold">What would help:</span> {advice.join(", or ")}</p>}
    </div>
    <div className="max-h-[320px] overflow-auto">
      <table className="w-full table-fixed text-sm tabular-nums" style={{ minWidth: 640 }}>
        <colgroup><col style={{ width: 56 }} /><col style={{ width: 300 }} /><col style={{ width: 72 }} /><col /></colgroup>
        <tbody>
          {parts.map((part, index) => <tr key={part.item.lot.id} className="border-t border-base-200">
            <td className="border-r border-slate-300 bg-slate-50/60 px-2 text-center text-xs font-bold">{index + 1}</td>
            {cell(part)}
            <td className="border-r border-slate-300 px-2 text-center text-xs font-semibold">MP {lotMp(part.item.lot)}</td>
            <td className="px-3 py-1.5 text-xs text-base-content/75">{reasonOf(part.item.lot) ?? "Takes no line time."}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

function ShiftTable({
  columns,
  plans,
  numbers,
  shiftsOff,
  matches,
  routes,
  routeLoading,
  routeUnavailable,
  onOpenRouting,
  activeQueueIds,
  canEdit,
  draggedLotId,
  dropTarget,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onDragOverEnd,
  onDropEnd,
  placing,
  blockedAt,
  pinned,
  lost,
  movedFrom,
  now,
  clock,
  onStopMachine,
  onUndoChange,
  saving,
}: {
  columns: readonly Column[];
  plans: readonly LineShiftPlan[];
  /** Line number shown in each column head. */
  numbers: readonly number[];
  shiftsOff: ShiftsOff;
  matches: (lot: LotItem) => boolean;
  routes: ReadonlyMap<string, LotRouting>;
  routeLoading: boolean;
  routeUnavailable: boolean;
  onOpenRouting: (lot: LotItem) => void;
  activeQueueIds: ReadonlySet<string>;
  canEdit: boolean;
  draggedLotId: string | null;
  dropTarget: DropTarget | null;
  onDragStart: (lot: LotItem, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (lot: LotItem, e: React.DragEvent, spot?: DropSpot) => void;
  onDrop: (lot: LotItem, e: React.DragEvent, spot?: DropSpot) => void;
  onDragOverEnd: (spot: DropSpot, e: React.DragEvent) => void;
  onDropEnd: (spot: DropSpot, e: React.DragEvent) => void;
  placing?: PlaceByHand;
  /** Why the lot being dragged cannot go there; null when it can, or nothing is dragged. */
  blockedAt: (spot: DropSpot) => string | null;
  /** Lots standing where a person put them. */
  pinned: ReadonlySet<string>;
  /** Lots a person placed that their line cannot take now, with why. */
  lost: ReadonlyMap<string, string>;
  movedFrom: ReadonlyMap<string, string>;
  /** The factory minute now on today's board: its running shift counts only the time left. */
  now: number | null;
  /** When the gate's shifts end on this date. */
  clock: ShiftClockOptions;
  onStopMachine?: (mcNo: string) => void;
  onUndoChange?: (change: StoredChange) => void;
  saving: boolean;
}) {
  const { schedule } = clock;
  const otOn = otOf(clock);
  const timeNote = (key: SectionKey) => (key === "day" || key === "night" ? shiftTimeNote(key, now, otOn[key], schedule) : null);
  const sections = SECTIONS.filter((section) => section.key === "day" || section.key === "night" || plans.some((plan) => slicesOf(plan, section.key).length));
  // While lots can be placed by hand, lines without a lot keep their shifts, so that one can be dropped there.
  const empty = !placing && columns.every((column) => column.lots.length === 0);
  return <div className="overflow-x-auto rounded-xl border border-base-300">
    <table className="w-full table-fixed text-sm tabular-nums" style={{ minWidth: 56 + columns.length * 220 }}>
      <colgroup>
        <col style={{ width: 56 }} />
        {columns.map((column) => <col key={column.key} />)}
      </colgroup>
      <thead>
        <tr className="border-b border-base-300 bg-slate-100 text-slate-700">
          <th scope="col" className="border-r border-slate-300 px-2 py-2.5 text-center text-[11px] font-extrabold uppercase tracking-wide">No</th>
          {columns.map((column, index) => {
            const change = column.extra ?? column.stop;
            return <th key={column.key} scope="col" data-opened={column.extra ? column.label : undefined}
            title={change?.openedBy ? `${column.stop ? "Stopped" : "Added"} by ${change.openedBy}` : undefined}
            className={`border-r border-slate-300 px-3 py-2 text-left font-normal last:border-r-0 ${lineTint(column, true)}`}>
            <div className="flex items-center justify-between gap-2">
              {/* The machine's name when the shift chose its machines; otherwise "Line n" alone. */}
              <div className="min-w-0">
                {column.mcNo ? <>
                  <div className="text-[11px] font-extrabold uppercase tracking-wide">Line {numbers[index]}</div>
                  <div className="truncate text-sm font-bold text-base-content">{column.mcNo}</div>
                </> : <div className="text-sm font-bold text-base-content">{column.extra ? column.label : `Line ${numbers[index]}`}</div>}
                {change && <div className="text-[11px] font-semibold tabular-nums text-base-content/65">{CHANGE_DONE[change.action]} {changeHours(change, clock)}</div>}
              </div>
              {change?.id && onUndoChange && <LineAction label={`Undo ${column.label}`} disabled={saving}
                onClick={() => onUndoChange({ id: change.id!, mcNo: column.label, action: change.action })}>Undo</LineAction>}
              {!change && onStopMachine && <LineAction label={`Stop ${column.label}`} disabled={saving} onClick={() => onStopMachine(column.label)}>Stop</LineAction>}
            </div>
          </th>;
          })}
        </tr>
      </thead>
      <tbody>
        {empty && <tr><td colSpan={columns.length + 1} className="py-10 text-center text-base-content/50">No lot waiting for these lines on this date.</td></tr>}
        {!empty && sections.map((section) => {
          const depth = Math.max(0, ...plans.map((plan) => slicesOf(plan, section.key).length));
          const shift = section.key === "day" || section.key === "night" ? section.key : null;
          const off = shift && shiftsOff[shift];
          const spotOf = (column: Column): DropSpot | undefined => (placing && shift ? { lineKey: column.key, shift } : undefined);
          /** The free part of a line's shift: takes a dropped lot, marked when one is held over the line. */
          const freeCell = (column: Column, landing: boolean) => {
            const spot = spotOf(column);
            if (!spot) return { className: "" };
            const held = landing && dropTarget && "lineKey" in dropTarget && dropTarget.lineKey === column.key && dropTarget.shift === shift;
            return {
              onDragOver: (e: React.DragEvent) => onDragOverEnd(spot, e),
              onDrop: (e: React.DragEvent) => onDropEnd(spot, e),
              className: held ? "bg-[#316be8]/10 shadow-[inset_0_0_0_2px_#316be8]" : draggedLotId && blockedAt(spot) ? "bg-base-content/10" : "",
            };
          };
          // A closed shift is one row that says so, instead of a dash and "Not running" under every line.
          if (shift && off && depth === 0 && !columns.some((column) => column.shifts[shift])) {
            return <Fragment key={section.key}>
              <tr className="border-b border-base-300 bg-slate-200">
                <th scope="rowgroup" colSpan={columns.length + 1} className="px-3 py-1.5 text-left text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                  {section.code}
                  <span className="ml-2 rounded bg-slate-600 px-1.5 py-0.5 text-white">{off.label}</span>
                </th>
              </tr>
              <tr className="border-b border-base-300" title={off.reason}>
                <td colSpan={columns.length + 1} className="bg-[repeating-linear-gradient(-45deg,#f8fafc,#f8fafc_8px,#e9eef4_8px,#e9eef4_16px)] px-3 py-3 text-sm font-bold text-slate-700">
                  {shift === "day" ? "Day" : "Night"} Shift is closed. No line runs.
                </td>
              </tr>
            </Fragment>;
          }
          return <Fragment key={section.key}>
            <tr className={`border-b border-base-300 ${section.band}`}>
              <th scope="rowgroup" colSpan={columns.length + 1} className={`px-3 py-1.5 text-left text-[11px] font-extrabold uppercase tracking-wide ${section.text}`}>
                {section.code}
                {timeNote(section.key) && <span className="ml-1.5 font-semibold normal-case tracking-normal">· {timeNote(section.key)}</span>}
              </th>
            </tr>
            {Array.from({ length: depth }, (_, row) => <tr key={row} className="border-b border-base-200">
              <td className="border-r border-slate-300 bg-slate-50/60 px-2 text-center text-xs font-bold">{row + 1}</td>
              {plans.map((plan, index) => {
                const part = slicesOf(plan, section.key)[row];
                const spot = spotOf(columns[index]);
                const free = part ? null : freeCell(columns[index], row === slicesOf(plan, section.key).length);
                return part
                  ? <LotCell
                      key={columns[index].key}
                      part={part}
                      dimmed={!matches(part.item.lot)}
                      route={routes.get(part.item.lot.id)}
                      routeLoading={routeLoading}
                      routeUnavailable={routeUnavailable}
                      onOpenRouting={onOpenRouting}
                      canDrag={Boolean(canEdit && activeQueueIds.has(part.item.lot.id) && !part.item.lot.passedGate
                        && (!placing || part.item.lot.kind === "lot"))}
                      isDragging={draggedLotId === part.item.lot.id}
                      dropPosition={dropTarget && "lotId" in dropTarget && dropTarget.lotId === part.item.lot.id ? dropTarget.position : null}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onDragOver={(lot, e) => onDragOver(lot, e, spot)}
                      onDrop={(lot, e) => onDrop(lot, e, spot)}
                      tint={lineTint(columns[index])}
                      movedFrom={movedFrom.get(part.item.lot.id)}
                      dragHint={placing ? "Drag to any line and shift" : undefined}
                      byHand={pinned.has(part.item.lot.id)}
                      byHandLost={lost.get(part.item.lot.id)}
                      onGiveBack={placing?.onGiveBack}
                    />
                  : <td key={columns[index].key} onDragOver={free?.onDragOver} onDrop={free?.onDrop}
                      className={`border-r border-slate-300 last:border-r-0 ${lineTint(columns[index])} ${free?.className ?? ""}`} />;
              })}
            </tr>)}
            {depth === 0 && <tr className="border-b border-base-200">
              <td className="border-r border-slate-300 bg-slate-50/60" />
              {columns.map((column) => {
                const free = freeCell(column, true);
                return <td key={column.key} onDragOver={free.onDragOver} onDrop={free.onDrop}
                  className={`border-r border-slate-300 px-3 text-xs text-base-content/35 last:border-r-0 ${placing ? "py-5" : "py-2"} ${lineTint(column)} ${free.className}`}>—</td>;
              })}
            </tr>}
            {(section.key === "day" || section.key === "night") && <tr className="border-b border-base-300 bg-slate-50 text-xs">
              <td className="border-r border-slate-300 px-1 text-center text-[10px] font-extrabold uppercase tracking-wide text-slate-700">Total</td>
              {plans.map((plan, index) => {
                const shiftCode = section.key as "day" | "night";
                // The longest line of the shift has no free row above its total, so the total marks the place.
                return <TotalCell key={columns[index].key} plan={plan[shiftCode]} running={columns[index].shifts[shiftCode]}
                  drop={freeCell(columns[index], depth > 0 && plan[shiftCode].slices.length === depth)}
                  closed={stopTakes(columns[index].stop, shiftCode, { otOn: otOn[shiftCode], schedule })}
                  ended={isShiftEnded(shiftCode, now, otOn[shiftCode], schedule)} />;
              })}
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
  </div>;
}

function LotCell({
  part,
  dimmed,
  route,
  routeLoading,
  routeUnavailable,
  onOpenRouting,
  canDrag,
  isDragging,
  dropPosition,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  tint,
  movedFrom,
  dragHint = "Drag to reorder in queue",
  byHand = false,
  byHandLost,
  onGiveBack,
}: {
  part: ShiftSlice;
  dimmed: boolean;
  route?: LotRouting;
  routeLoading: boolean;
  routeUnavailable: boolean;
  onOpenRouting: (lot: LotItem) => void;
  canDrag: boolean;
  isDragging: boolean;
  dropPosition: "before" | "after" | null;
  onDragStart: (lot: LotItem, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (lot: LotItem, e: React.DragEvent) => void;
  onDrop: (lot: LotItem, e: React.DragEvent) => void;
  /** Background of a line added or stopped during the shift. */
  tint: string;
  /** Where the lot was before a machine was added or stopped, when that moved it. */
  movedFrom?: string;
  dragHint?: string;
  /** A person put the lot here. */
  byHand?: boolean;
  /** Why the line a person chose cannot take the lot now. */
  byHandLost?: string;
  onGiveBack?: (lotId: string) => void;
}) {
  const { lot } = part.item;
  const badge = routeBadge(route, routeLoading, routeUnavailable);
  const currentGate = route?.status === "matched" ? route.current?.gate : null;
  const inSelectedGate = badge.tone === "at" && (!currentGate || currentGate === lot.gate);
  const lotNo = lot.kind === "lot" ? lot.label.trim() || null : null;
  const routeHint = badge.tone === "before"
    ? `${ROUTING_MESSAGES.outside_displayed_routing}\nClick to view Routing WIP`
    : badge.tone === "at" && !inSelectedGate && currentGate
      ? `Currently at ${currentGate} (${badge.label}), outside ${lot.gate}\nClick to view Routing WIP`
      : "Click to view Routing WIP";

  const cellShadow = dropPosition === "before"
    ? "inset 0 3px 0 0 #316be8"
    : dropPosition === "after"
      ? "inset 0 -3px 0 0 #316be8"
      : undefined;

  return <td
    draggable={canDrag}
    onDragStart={canDrag ? (e) => onDragStart(lot, e) : undefined}
    onDragEnd={canDrag ? () => onDragEnd() : undefined}
    onDragOver={canDrag ? (e) => onDragOver(lot, e) : undefined}
    onDrop={canDrag ? (e) => onDrop(lot, e) : undefined}
    style={cellShadow ? { boxShadow: cellShadow } : undefined}
    title={`${lot.product} · ${lot.label}\nDue ${lot.dueDate || "—"} · Must out ${lot.mustOut || "—"}${
      part.secPerSheet !== null ? `\n${part.secPerSheet.toFixed(2)} sec/sheet` : ""}${
      part.item.fixedNotOpen ? `\nFixed machine not open: ${(lot.fixedMcNos ?? []).join(", ")}` : ""}${
      canDrag ? `\n${dragHint}` : ""}`}
    className={`border-r border-slate-300 px-3 py-1.5 align-top transition-colors last:border-r-0 ${tint} ${
      isDragging ? "opacity-35 bg-base-200/70" : canDrag ? "cursor-grab active:cursor-grabbing hover:bg-slate-50/80" : ""
    } ${dimmed ? "opacity-30" : ""}`}>
    <div className="flex items-center justify-between gap-2">
      <span className="min-w-0 flex-1 truncate font-bold">{lot.product || "—"}</span>
      {lot.product && (
        <button
          type="button"
          draggable={false}
          onDragStart={(e) => e.stopPropagation()}
          onMouseEnter={() => prefetchProductWipRouting(lot.product, lotNo)}
          onClick={() => onOpenRouting(lot)}
          title={routeHint}
          className={`group/route inline-flex max-w-[48%] shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold leading-tight transition-colors cursor-pointer ${ROUTE_BTN_CLASS}`}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2563eb]" />
          <span className="truncate">{badge.label}</span>
          <ChevronRight size={11} className="shrink-0 opacity-45 transition-transform group-hover/route:translate-x-0.5 group-hover/route:opacity-100" />
        </button>
      )}
    </div>
    <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-base-content/55">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{lot.kind === "unidentified" ? "No lot identity" : lot.label}</span>
        {lot.isHold && <span className="shrink-0 rounded border border-amber-300 bg-amber-50 px-1 text-[9.5px] font-bold leading-4 text-amber-700">HOLD</span>}
      </div>
      <span className="shrink-0">Due {shortDate(lot.dueDate)}</span>
    </div>
    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-base-content/55">
      <span className="shrink-0">{part.sheets !== null ? `${sheetNum(part.sheets)} sht` : "—"}</span>
      <span className="shrink-0">{part.min === null ? <span className="text-rose-600">No UPH</span> : `${num(part.min)} min`}</span>
    </div>
    {(movedFrom || part.item.fixedNotOpen || byHand || byHandLost) && <div className="mt-1 flex flex-wrap gap-1 text-[11px] font-semibold leading-4">
      {(byHand || byHandLost) && <span className={`inline-flex items-center gap-1 rounded px-1.5 ${byHand ? "bg-teal-700 text-white" : "border border-amber-300 bg-amber-50 text-amber-800"}`}>
        {byHand ? "Moved by hand" : `Moved by hand, not used: ${byHandLost}`}
        {onGiveBack && canDrag && <button type="button" draggable={false} onClick={() => onGiveBack(lot.id)}
          aria-label={`Undo the move of ${lot.label}`} title="Undo this move: the board places the lot again"
          className="-mr-1 inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-black/20">
          <X size={11} />
        </button>}
      </span>}
      {movedFrom && <span className="rounded bg-[#316be8] px-1.5 text-white">from {movedFrom}</span>}
      {part.item.fixedNotOpen && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 text-amber-800">Fixed to {(lot.fixedMcNos ?? []).join(", ")}, not open</span>}
    </div>}
  </td>;
}

/** A small button in a line's head, the same as the small ones in the Save Plan dialog. */
function LineAction({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: string }) {
  return <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
    className={`${smallToggleClass(false)} shrink-0`}>{children}</button>;
}

function TotalCell({ plan, running, closed, ended, drop }: {
  plan: ShiftPlan;
  running: boolean;
  closed: boolean;
  ended: boolean;
  /** Takes a lot dropped on the total, as the end of the line. */
  drop: { className: string; onDragOver?: (e: React.DragEvent) => void; onDrop?: (e: React.DragEvent) => void };
}) {
  const { className: dropClass, ...onDrag } = drop;
  if (running && ended) return <td {...onDrag} className={`border-r border-slate-300 px-3 py-1.5 text-base-content/45 last:border-r-0 ${dropClass}`}>Shift ended</td>;
  if (!running) return <td {...onDrag} className={`border-r border-slate-300 px-3 py-1.5 text-base-content/35 last:border-r-0 ${dropClass}`}>{closed ? "Stopped" : "Not running"}</td>;
  const pct = plan.capacityMin ? Math.round((plan.usedMin / plan.capacityMin) * 100) : null;
  const status = pct === null ? null : loadStatus(pct);
  const barClass = status === "red" ? "bg-rose-500" : status === "yellow" ? "bg-amber-500" : "bg-emerald-500";
  const textClass = status === "red" ? "text-rose-600" : status === "yellow" ? "text-amber-700" : "text-emerald-700";
  const lots = plan.slices.length;
  const sheets = sum(plan.slices, (slice) => (slice.sheets === null ? null : Math.ceil(slice.sheets)));
  const overMin = plan.capacityMin === null ? 0 : Math.round(plan.usedMin - plan.capacityMin);
  return <td {...onDrag} className={`border-r border-slate-300 px-3 py-2 last:border-r-0 ${dropClass}`}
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
    {overMin > 0 && <div className="mt-0.5 text-right text-[11px] font-bold text-rose-600">Over by {num(overMin)} min</div>}
  </td>;
}
