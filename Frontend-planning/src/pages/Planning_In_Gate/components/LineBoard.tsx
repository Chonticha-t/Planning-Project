import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AlertTriangle, Minus, Moon, Sun, X } from "lucide-react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { adviseMpDay, lotMp, mpAdviceText, mpShiftGroups } from "../../Capacity_Leveling/utils/mpLines";
import type { ShiftOff } from "../../Capacity_Leveling/utils/shiftCalendar";
import { ProductWipRoutingModal } from "../../Capacity_Leveling/components/ProductWipRoutingModal";
import { prefetchProductWipRouting } from "../../Capacity_Leveling/hooks/api";
import { lineGroups, shiftLoad, type LineShiftPlan, type ShiftPlan, type ShiftSlice } from "../utils/lineBoard";
import {
  CHANGE_DONE, changeHours, isShiftEnded, otOf, shiftTimeNote, stopTakes, type ExtraMachine, type ShiftClockOptions,
} from "../utils/extraLines";
import type { DropPlace, PinShift } from "../utils/lotPins";
import type { LineBoardData } from "../hooks/useLineBoard";
import { ROUTING_MESSAGES, useLotRouting, type LotRouting } from "../hooks/useLotRouting";
import { routeBadge } from "../utils/routeBadge";
import "../lineBoard.css";

const num = (value: number) => Math.round(value).toLocaleString();
/** Sheets round up (as `formatGateQuantity` does): a part sheet is still a sheet. */
const sheetNum = (value: number) => Math.ceil(value).toLocaleString();
const shortDate = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}` : value || "—");
const sum = (slices: readonly ShiftSlice[], pick: (slice: ShiftSlice) => number | null) =>
  slices.reduce((total, slice) => total + (pick(slice) ?? 0), 0);

const lotsText = (count: number) => `${count} lot${count === 1 ? "" : "s"}`;

type SectionKey = "day" | "night" | "over" | "other";
/** The blocks of the table. `code` is the shift's short name; `rail` tints the number column only, never the lots. */
const SECTIONS: { key: SectionKey; title: string; code?: string; Icon: typeof Sun; band: string; rail: string }[] = [
  { key: "day", title: "Day shift", code: "D/S", Icon: Sun, band: "bg-(--lb-day-band) text-(--lb-day)", rail: "bg-(--lb-day-rail)" },
  { key: "night", title: "Night shift", code: "N/S", Icon: Moon, band: "bg-(--lb-night-band) text-(--lb-night)", rail: "bg-(--lb-night-rail)" },
  { key: "over", title: "Over capacity", Icon: AlertTriangle, band: "bg-(--lb-over-band) text-(--lb-red)", rail: "bg-(--lb-over-rail)" },
  { key: "other", title: "No load", Icon: Minus, band: "bg-(--lb-other-band) text-base-content", rail: "bg-(--lb-head)" },
];
const sectionOf = (key: SectionKey) => SECTIONS.find((section) => section.key === key)!;
/** A lot reads in three columns: product over lot and place, due over sheets, minutes. */
const LOT_GRID = "grid grid-cols-[minmax(0,1fr)_60px_40px]";
const CELL = "border-b border-r border-b-(--lb-row) border-r-(--lb-rule)";
const RAIL = `${CELL} px-1 text-center text-(--lb-muted)`;
/** Only lots have a line under them; the last row of a block has a full rule. */
const FREE = "border-b-transparent";
const BLOCK = "[&>tr:last-child>*]:border-b-(--lb-rule)";
/** Least widths: a line without a lot is narrow, so the lines that have work get the room. */
const RAIL_WIDTH = 40;
const LINE_WIDTH = 236;
const IDLE_WIDTH = 116;
const loadText = (pct: number | null) => {
  const status = pct ? loadStatus(pct) : null;
  return status === "red" ? "text-(--lb-red)" : status === "yellow" ? "text-(--lb-yellow)" : status ? "text-(--lb-green)" : "text-(--lb-muted)";
};
const slicesOf = (plan: LineShiftPlan, key: SectionKey) => (key === "over" || key === "other" ? plan[key] : plan[key].slices);

type Column = LineBoardData["columns"][number];

/** Why a whole shift is closed on the date (shiftOff, the same words as Planning Leveling); null while it is open. */
export type ShiftsOff = Record<"day" | "night", ShiftOff | null>;

type StoredChange = Pick<ExtraMachine, "id" | "mcNo" | "action">;
/** The quiet tag of a change: a line added or stopped during the shift, a lot moved by it. Those lines look like any other. */
const TAG = "rounded border border-base-content/20 px-1.5 text-[11px] font-semibold leading-4 text-(--lb-muted)";

/** Where a dragged lot would land: beside a lot, or at the end of a line's shift. */
type DropSpot = { lineKey: string; shift: PinShift };
type DropTarget = { lotId: string; position: "before" | "after" } | DropSpot;

/** Putting lots on a line and shift by hand; without it a drag only reorders the queue. */
export interface PlaceByHand {
  /** The page asks before it puts the lot there. */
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
 * setting, and a block for D/S, N/S, over capacity and no load. A shift's block starts with each line's
 * % MC run, then its lots in run order.
 * Lots keep the plan's shift and the queue order.
 * A gate with machine types (AT-FVAC Q-CURE, P-TYPE) gets one table per type.
 * In Planning (edit) mode, a lot can be dragged to any line and shift, an empty or a full one too, and stays there
 * (utils/lotPins.ts); AT-FIN, and a database that cannot keep such lots yet, only reorder the queue.
 * A machine added during the shift is a column at the end; it and a stopped one have a tag in their head, and the lots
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

  const waitingTable = (tone: "over" | "other", parts: readonly ShiftSlice[]) => parts.length > 0 && (
    <WaitingTable tone={tone} parts={parts}
      reasonOf={(lot) => mp?.allocations.get(lot.id)?.reason ?? null}
      advice={tone === "over" && mp ? mpAdviceText(adviseMpDay(mp.day.gate, mp.day.lots, mp.day.shifts)) : []}
      cell={(part) => <LotCell part={part} dimmed={!matches(part.item.lot)} route={routing.routes.get(part.item.lot.id)} routeLoading={routing.loading}
        routeUnavailable={Boolean(routing.error)} onOpenRouting={setRoutingLot}
        canDrag={Boolean(canEdit && activeQueueIds.has(part.item.lot.id) && !part.item.lot.passedGate)}
        isDragging={draggedLotId === part.item.lot.id}
        dropPosition={dropTarget && "lotId" in dropTarget && dropTarget.lotId === part.item.lot.id ? dropTarget.position : null}
        onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragOver={handleDragOver} onDrop={handleDrop} />} />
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
    {(opened.length > 0 || stopped.length > 0) && <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-base-300 px-3 py-2 text-xs font-medium tabular-nums text-base-content">
      {opened.length > 0 && <strong>{opened.map((line) => line.label).join(", ")} added</strong>}
      {stopped.length > 0 && <strong>{stopped.map((line) => line.label).join(", ")} stopped</strong>}
      <span>Over capacity: {overBefore !== over && `from ${overBefore} to `}{over} lot{over === 1 ? "" : "s"}</span>
      <span>{moved.size} lot{moved.size === 1 ? "" : "s"} moved{moved.size > 0 && ', marked "from …"'}</span>
      <span className="text-base-content/70">Planning Leveling counts the same change in this date's capacity.</span>
    </div>}
    {routing.error && (
      <div role="alert" className="text-xs text-amber-700">
        {routing.error}{" "}
        <button type="button" className="link font-semibold" onClick={routing.retry}>Retry routing</button>
      </div>
    )}
    {mp && waitingTable("over", mp.over)}
    <div ref={boardRef} className="line-board" onDragOverCapture={() => { refused.current = null; }}
      onDragLeave={(e) => {
        // Letting go also fires this, with no related target, just before the drag ends: the reason must stay for that.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) refused.current = null;
      }}>{groups.length < 2 && !mp
      ? renderTable(columns, plans, columns.map((_, index) => index + 1))
      : <div className="flex flex-col gap-5">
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
                  return <span key={code} className="font-semibold tabular-nums text-base-content/60" title={`${load.lines} line${load.lines === 1 ? "" : "s"} × ${load.mp} people`}>
                    {code === "day" ? "D/S" : "N/S"} {load.people} people <span className={`font-extrabold ${loadText(load.pct)}`}>{load.pct}%</span>
                  </span>;
                })}
              </h3>
              {renderTable(groupColumns, group.indexes.map((index) => plans[index]), group.indexes.map((_, index) => index + 1))}
            </section>;
          })}
        </div>}</div>
    {mp && waitingTable("other", mp.other)}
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
function WaitingTable({ tone, parts, reasonOf, advice, cell }: {
  tone: "over" | "other";
  parts: readonly ShiftSlice[];
  reasonOf: (lot: LotItem) => string | null;
  advice: readonly string[];
  cell: (part: ShiftSlice) => React.ReactNode;
}) {
  const { title, Icon, band, rail } = sectionOf(tone);
  return <section className="line-board overflow-hidden rounded-lg border border-(--lb-rule)">
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs ${band}`}>
      <Icon size={16} aria-hidden className="shrink-0" />
      <h3 className="text-sm font-bold">{title}</h3>
      <span className="ml-1">{lotsText(parts.length)}</span>
      {advice.length > 0 && <p className="ml-2"><span className="font-bold">What would help:</span> {advice.join(", or ")}</p>}
    </div>
    <div className="max-h-[340px] overflow-auto">
      <table className="w-full table-fixed border-separate border-spacing-0 text-xs tabular-nums" style={{ minWidth: 640 }}>
        <colgroup><col style={{ width: 40 }} /><col style={{ width: 290 }} /><col style={{ width: 72 }} /><col /></colgroup>
        <thead className="text-[11px] text-(--lb-muted)">
          <tr className="*:border-y *:border-(--lb-rule) *:bg-(--lb-head) *:py-1.5 *:font-normal">
            <th scope="col">No.</th>
            <th scope="col" className="border-x px-2.5"><LotCaptions /></th>
            <th scope="col" className="border-r">People</th>
            <th scope="col" className="px-3 text-left">Why</th>
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>*]:border-b-0">
          {parts.map((part, index) => <tr key={part.item.lot.id}>
            <td className={`${CELL} ${rail} px-1 text-center text-(--lb-muted)`}>{index + 1}</td>
            {cell(part)}
            <td className={`${CELL} px-2 text-center font-semibold`}>MP {lotMp(part.item.lot)}</td>
            <td className="border-b border-(--lb-row) px-3 py-1.5 text-(--lb-muted)">{reasonOf(part.item.lot) ?? "Takes no line time."}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

/** What the numbers of a lot are, in the same columns as the lots below. */
const LotCaptions = () => <div className={`${LOT_GRID} text-left text-[11px] font-normal leading-snug text-(--lb-muted)`}>
  <span>Product<br />Lot · Now at</span>
  <span className="text-right">Due<br />Sheets</span>
  <span className="text-right">Min</span>
</div>;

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
  const span = columns.length + 1;
  const widths = columns.map((column) => (column.lots.length || column.extra || column.stop ? LINE_WIDTH : IDLE_WIDTH));
  const width = widths.reduce((total, value) => total + value, 0);
  return <div className="overflow-x-auto rounded-lg border border-(--lb-rule)">
    <table className="w-full table-fixed border-separate border-spacing-0 text-xs tabular-nums text-base-content [&>tbody:last-child>tr:last-child>*]:border-b-0 [&_tr>*:last-child]:border-r-0"
      style={{ minWidth: RAIL_WIDTH + width }}>
      <colgroup>
        <col style={{ width: RAIL_WIDTH }} />
        {columns.map((column, index) => <col key={column.key} style={{ width: `${(widths[index] / width) * 100}%` }} />)}
      </colgroup>
      <thead>
        <tr className="*:border-b *:border-r *:border-(--lb-rule)">
          <td className="bg-(--lb-head) text-center text-[11px] text-(--lb-muted)">No.</td>
          {columns.map((column, index) => {
            const change = column.extra ?? column.stop;
            // The machine's name when the shift chose its machines; otherwise "Line n" alone.
            const name = column.mcNo || (column.extra ? column.label : `Line ${numbers[index]}`);
            return <th key={column.key} scope="col" data-opened={column.extra ? column.label : undefined}
              title={change?.openedBy ? `${column.stop ? "Stopped" : "Added"} by ${change.openedBy}` : column.lots.length ? undefined : `Line ${numbers[index]} · no lots`}
              className="bg-(--lb-head) px-2.5 py-1.5 text-left align-top font-normal">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className={`truncate text-sm font-bold ${column.lots.length ? "" : "text-(--lb-muted)"}`}>{name}</span>
                  {column.lots.length > 0 && <span className="truncate text-(--lb-muted)">{column.mcNo ? `Line ${numbers[index]} · ` : ""}{lotsText(column.lots.length)}</span>}
                  {change && <span className={TAG}>{column.stop ? "−" : "+"} {CHANGE_DONE[change.action]} {changeHours(change, clock)}</span>}
                </div>
                {change?.id && onUndoChange && <LineAction label={`Undo ${column.label}`} disabled={saving}
                  onClick={() => onUndoChange({ id: change.id!, mcNo: column.label, action: change.action })}>Undo</LineAction>}
                {!change && onStopMachine && <LineAction label={`Stop ${column.label}`} disabled={saving} onClick={() => onStopMachine(column.label)}>Stop</LineAction>}
              </div>
            </th>;
          })}
        </tr>
      </thead>
      {empty && <tbody>
        <tr><td colSpan={span} className="py-9 text-center text-[13px] text-(--lb-muted)">No lots waiting on this date</td></tr>
      </tbody>}
      {!empty && sections.map((section) => {
        const parts = plans.map((plan) => slicesOf(plan, section.key));
        const depth = Math.max(0, ...parts.map((slices) => slices.length));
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
        // A closed shift is its heading alone, instead of "Not running" under every line.
        if (shift && off && depth === 0 && !columns.some((column) => column.shifts[shift])) {
          return <tbody key={section.key}>
            <Band section={section} span={span} note={off.label} title={off.reason} closed />
          </tbody>;
        }
        const lots = parts.flat();
        const note = section.key === "over" ? "no room on this day"
          : section.key === "other" ? (lots.every((part) => part.min === null) ? "no UPH, minutes unknown" : null)
            : timeNote(section.key);
        // The minutes a line works are told once for the shift when they are the same on every line.
        const minutes = shift ? [...new Set(plans.filter((_, index) => columns[index].shifts[shift]).map((plan) => plan[shift].capacityMin))] : [];
        const lineMin = minutes.length === 1 ? minutes[0] : null;
        const isStopped = (column: Column) => Boolean(shift && stopTakes(column.stop, shift, { otOn: otOn[shift], schedule }));
        // A shift without lots has nothing to add up: its Load row stays only to tell the lines that run from those that do not.
        const runs = shift ? columns.filter((column) => column.shifts[shift] && !isStopped(column)).length : 0;
        const loadRow = shift && (depth > 0 || (runs > 0 && runs < columns.length));
        const idleNote = shift && depth === 0 && runs === 0 ? "no line runs" : null;
        // While lots can be placed by hand, a free row under the lots takes one at the end of the longest line too.
        const rows = depth + (placing && shift ? 1 : 0);
        return <tbody key={section.key} className={BLOCK}>
          <Band section={section} span={span} note={[lotsText(lots.length), lineMin ? `${num(lineMin)} min per line` : idleNote, note].filter(Boolean).join(" · ")} />
          {loadRow && <tr>
            <td className={`${RAIL} ${section.rail} border-b-(--lb-rule)`}>Load</td>
            {plans.map((plan, index) => <LoadCell key={columns[index].key} plan={plan[shift]} running={columns[index].shifts[shift]} showCapacity={lineMin === null}
              drop={freeCell(columns[index], false)}
              closed={isStopped(columns[index])}
              ended={isShiftEnded(shift, now, otOn[shift], schedule)} />)}
          </tr>}
          {Array.from({ length: rows }, (_, row) => <tr key={row}>
            <td className={`${RAIL} ${FREE} ${section.rail} py-1.5 align-top ${row < depth ? "" : "h-9"}`}>{row < depth ? row + 1 : null}</td>
            {parts.map((slices, index) => {
              const part = slices[row];
              const spot = spotOf(columns[index]);
              if (part) {
                return <LotCell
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
                  movedFrom={movedFrom.get(part.item.lot.id)}
                  dragHint={placing ? "Drag to any line and shift" : undefined}
                  byHandLost={lost.get(part.item.lot.id)}
                  onGiveBack={placing?.onGiveBack}
                />;
              }
              const free = freeCell(columns[index], row === slices.length);
              return <td key={columns[index].key} onDragOver={free.onDragOver} onDrop={free.onDrop} className={`${CELL} ${FREE} ${free.className}`} />;
            })}
          </tr>)}
        </tbody>;
      })}
    </table>
  </div>;
}

/** The heading of a block, across every line. */
function Band({ section, span, note, title, closed = false }: {
  section: (typeof SECTIONS)[number];
  span: number;
  note: string;
  title?: string;
  /** A shift that takes no work: a quiet heading with nothing under it. */
  closed?: boolean;
}) {
  const { Icon } = section;
  return <tr>
    <th scope="rowgroup" colSpan={span} title={title}
      className={`border-b border-(--lb-rule) px-3 py-1.5 text-left font-normal ${section.band} ${closed ? "bg-(--lb-head)! text-(--lb-muted)!" : ""}`}>
      <div className="flex items-center gap-2">
        <Icon size={16} strokeWidth={2.2} aria-hidden className="shrink-0" />
        <span className="text-sm font-bold">{section.title}</span>
        {section.code && <span className="rounded border border-current px-1.5 text-[11px] font-semibold leading-4">{section.code}</span>}
        <span className="ml-1.5">{note}</span>
      </div>
    </th>
  </tr>;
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
  movedFrom,
  dragHint = "Drag to reorder in queue",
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
  /** Where the lot was before a machine was added or stopped, when that moved it. */
  movedFrom?: string;
  dragHint?: string;
  /** Why the line a person chose cannot take the lot now. */
  byHandLost?: string;
  onGiveBack?: (lotId: string) => void;
}) {
  const { lot } = part.item;
  const badge = routeBadge(route, routeLoading, routeUnavailable);
  const currentGate = route?.status === "matched" ? route.current?.gate : null;
  const inSelectedGate = badge.tone === "at" && (!currentGate || currentGate === lot.gate);
  const lotNo = lot.kind === "lot" ? lot.label.trim() || null : null;
  /** What stands under the product; a Need WIP has no lot to locate, so its label itself opens the routing. */
  const label = lot.kind === "unidentified" ? "No lot identity" : lot.label;
  const routeHint = badge.tone === "before"
    ? `${ROUTING_MESSAGES.outside_displayed_routing}\nClick to view Routing WIP`
    : badge.tone === "at" && !inSelectedGate && currentGate
      ? `Currently at ${currentGate} (${badge.label}), outside ${lot.gate}\nClick to view Routing WIP`
      : inSelectedGate ? `In ${lot.gate} now\nClick to view Routing WIP` : "Click to view Routing WIP";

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
      part.min === null ? "\nNo UPH, so its minutes are not known" : ""}${
      part.item.fixedNotOpen ? `\nFixed machine not open: ${(lot.fixedMcNos ?? []).join(", ")}` : ""}${
      canDrag ? `\n${dragHint}` : ""}`}
    className={`${CELL} px-2.5 py-1.5 align-top transition-colors ${
      isDragging ? "opacity-35 bg-base-200/70" : canDrag ? "cursor-grab active:cursor-grabbing hover:bg-base-content/5" : ""
    } ${dimmed ? "opacity-30" : ""}`}>
    <div className={LOT_GRID}>
      <div className="min-w-0">
        <div className="truncate text-[12.5px] font-semibold">{lot.product || "—"}</div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11.5px] text-(--lb-muted)">
          {(lot.kind === "lot" || !lot.product) && <span className="shrink-0">{label}</span>}
          {lot.product && <button
            type="button"
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
            onMouseEnter={() => prefetchProductWipRouting(lot.product, lotNo)}
            onClick={() => onOpenRouting(lot)}
            title={`${lot.kind === "lot" ? badge.label : label}\n${routeHint}`}
            className="min-w-0 cursor-pointer truncate rounded border border-base-content/20 bg-base-100 px-1 text-[11px] font-semibold leading-4 shadow-2xs transition-colors hover:border-base-content/45 hover:bg-base-content/8 hover:text-base-content"
          >{lot.kind === "lot" ? badge.label : label}</button>}
        </div>
      </div>
      <div className="text-right">
        <div className="whitespace-nowrap text-[12.5px]"><span className="text-[11px] text-(--lb-muted)">Due</span> {shortDate(lot.dueDate)}</div>
        {/* A Need WIP can have thousands of sheets: they may reach into the space left of the column. */}
        <div className="-ml-5 mt-0.5 whitespace-nowrap text-[11.5px] text-(--lb-muted)">{part.sheets !== null ? `${sheetNum(part.sheets)} sht` : "—"}</div>
      </div>
      <div className="text-right">
        <div className="text-[12.5px] font-semibold">{part.min === null ? "—" : num(part.min)}</div>
        {part.min !== null && <div className="mt-0.5 text-[11.5px] text-(--lb-muted)">min</div>}
      </div>
    </div>
    {(lot.isHold || movedFrom || part.item.fixedNotOpen || byHandLost) && <div className="mt-1 flex flex-wrap gap-1 text-[11px] font-semibold leading-4">
      {lot.isHold && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 text-amber-800">HOLD</span>}
      {byHandLost && <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 text-amber-800">
        Moved by hand, not used: {byHandLost}
        {onGiveBack && canDrag && <button type="button" draggable={false} onClick={() => onGiveBack(lot.id)}
          aria-label={`Undo the move of ${lot.label}`} title="Undo this move: the board places the lot again"
          className="-mr-1 inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-black/20">
          <X size={11} />
        </button>}
      </span>}
      {movedFrom && <span className={TAG}>from {movedFrom}</span>}
      {part.item.fixedNotOpen && <span className="rounded border border-amber-300 bg-amber-50 px-1.5 text-amber-800">Fixed to {(lot.fixedMcNos ?? []).join(", ")}, not open</span>}
    </div>}
  </td>;
}

/** A quiet button in a line's head: every line has one, so it is text until the mouse is over it. */
function LineAction({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: string }) {
  return <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
    className="-mr-1 shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-(--lb-muted) transition-colors hover:bg-base-content/10 hover:text-base-content disabled:cursor-not-allowed disabled:opacity-40">{children}</button>;
}

/** How full a line is in a shift, above its lots. */
function LoadCell({ plan, running, showCapacity, closed, ended, drop }: {
  plan: ShiftPlan;
  running: boolean;
  /** The lines work different minutes, so each tells its own; otherwise the shift's heading does. */
  showCapacity: boolean;
  closed: boolean;
  ended: boolean;
  /** Takes a lot dropped here, as the end of the line. */
  drop: { className: string; onDragOver?: (e: React.DragEvent) => void; onDrop?: (e: React.DragEvent) => void };
}) {
  const { className: dropClass, ...onDrag } = drop;
  const cell = `${CELL} border-b-(--lb-rule) px-2.5 py-2 ${dropClass}`;
  if (!running || ended) return <td {...onDrag} className={`${cell} text-(--lb-muted)`}>{running ? "Shift ended" : closed ? "Stopped" : "Not running"}</td>;
  const { pct } = shiftLoad(plan);
  const lots = plan.slices.length;
  const sheets = sum(plan.slices, (slice) => (slice.sheets === null ? null : Math.ceil(slice.sheets)));
  if (!lots) return <td {...onDrag} className={`${cell} text-(--lb-muted)`} title={plan.capacityMin ? `No lots. This line works ${num(plan.capacityMin)} min.` : "No lots"}>
    0%{showCapacity && plan.capacityMin ? <span className="float-right">{num(plan.capacityMin)} min</span> : null}
  </td>;
  return <td {...onDrag} className={cell}
    title={`% MC run: minutes planned / minutes this line works in the shift\n${lotsText(lots)}${sheets ? ` · ${sheetNum(sheets)} sheets` : ""}`}>
    <div className="flex items-baseline justify-between gap-2">
      <span className={`text-sm font-bold leading-tight ${loadText(pct)}`}>{pct === null ? "—" : `${pct}%`}</span>
      <span className="text-(--lb-muted)">{num(plan.usedMin)}{showCapacity && plan.capacityMin ? ` / ${num(plan.capacityMin)}` : ""} min</span>
    </div>
  </td>;
}
