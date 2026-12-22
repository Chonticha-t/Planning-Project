import { Fragment, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { ProductWipRoutingModal } from "../../Capacity_Leveling/components/ProductWipRoutingModal";
import { prefetchProductWipRouting } from "../../Capacity_Leveling/hooks/api";
import { lineGroups, type LineShiftPlan, type ShiftPlan, type ShiftSlice } from "../utils/lineBoard";
import type { LineBoardData } from "../hooks/useLineBoard";
import { ROUTING_MESSAGES, useLotRouting, type LotRouting } from "../hooks/useLotRouting";
import { routeBadge } from "../utils/routeBadge";

const num = (value: number) => Math.round(value).toLocaleString();
/** Sheets round up, as the List shows them (`formatGateQuantity`): a part sheet is still a sheet. */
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

interface Props {
  board: LineBoardData;
  search: string;
  activeQueueLots?: readonly LotItem[];
  canEdit?: boolean;
  onDragReorder?: (movingLotId: string, targetLotId: string, position: "before" | "after") => void;
}

/**
 * The day per line, the way the production plan sheet reads: a column per line open in the capacity
 * setting, and for each shift its lots in run order with sheets, minutes and the shift's % MC run.
 * Lots keep the List's shift and queue order; SO priority (Planning Summary's) is a tag only.
 * A gate with machine types (AT-FVAC Q-CURE, P-TYPE) gets one table per type.
 * In Planning (edit) mode, lots can be reordered by drag-and-drop.
 */
export function LineBoard({
  board,
  search,
  activeQueueLots = [],
  canEdit = false,
  onDragReorder,
}: Props) {
  const { lines, columns, placed } = board;
  const plans = useMemo(() => columns.map((column) => column.plan), [columns]);
  const groups = useMemo(() => lineGroups(columns), [columns]);
  const boardLots = useMemo(() => placed.map((item) => item.lot), [placed]);
  const routing = useLotRouting(boardLots);
  const [routingLot, setRoutingLot] = useState<LotItem | null>(null);
  const [draggedLotId, setDraggedLotId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ lotId: string; position: "before" | "after" } | null>(null);
  const activeQueueIds = useMemo(
    () => new Set(activeQueueLots.map((lot) => lot.id)),
    [activeQueueLots],
  );
  const query = search.trim().toLowerCase();
  const matches = (lot: LotItem) => !query || [lot.label, lot.product, lot.item].some((value) => value?.toLowerCase().includes(query));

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
    setDropTarget((prev) => (prev?.lotId === targetLot.id && prev.position === position ? prev : { lotId: targetLot.id, position }));
  };

  const handleDrop = (targetLot: LotItem, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const movingId = e.dataTransfer.getData("text/plain") || draggedLotId;
    const currentTarget = dropTarget;
    setDraggedLotId(null);
    setDropTarget(null);
    if (movingId && movingId !== targetLot.id && currentTarget?.lotId === targetLot.id) {
      onDragReorder?.(movingId, targetLot.id, currentTarget.position);
    }
  };

  if (lines.length === 0) {
    return <div role="status" className="rounded-[10px] border border-slate-300 py-10 text-center text-sm text-base-content/50">Gate closed on this date. No line runs.</div>;
  }

  const renderTable = (tableColumns: readonly Column[], tablePlans: readonly LineShiftPlan[], numbers: readonly number[]) => (
    <ShiftTable
      columns={tableColumns}
      plans={tablePlans}
      numbers={numbers}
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
    />
  );

  return <>
    {routing.error && (
      <div role="alert" className="text-xs text-amber-700">
        {routing.error}{" "}
        <button type="button" className="link font-semibold" onClick={routing.retry}>Retry routing</button>
      </div>
    )}
    {groups.length < 2
      ? renderTable(columns, plans, columns.map((_, index) => index + 1))
      : <div className="flex flex-col gap-4">
          {groups.map((group) => {
            const groupColumns = group.indexes.map((index) => columns[index]);
            const lots = groupColumns.reduce((total, column) => total + column.lots.length, 0);
            return <section key={group.title ?? "none"} className="flex flex-col gap-2">
              <h3 className="flex items-baseline gap-2 text-xs">
                <span className="text-sm font-extrabold text-base-content">{group.title ?? "No machine type"}</span>
                <span className="font-semibold text-base-content/50">{groupColumns.length} lines · {lots} lots</span>
              </h3>
              {renderTable(groupColumns, group.indexes.map((index) => plans[index]), group.indexes.map((_, index) => index + 1))}
            </section>;
          })}
        </div>}
    <ProductWipRoutingModal
      isOpen={Boolean(routingLot)}
      prdName={routingLot?.product ?? ""}
      lotNo={routingLot?.kind === "lot" ? routingLot.label.trim() || null : null}
      highlightGate={routingLot?.gate}
      onClose={() => setRoutingLot(null)}
    />
  </>;
}

function ShiftTable({
  columns,
  plans,
  numbers,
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
}: {
  columns: readonly Column[];
  plans: readonly LineShiftPlan[];
  /** Line number shown in each column head. */
  numbers: readonly number[];
  matches: (lot: LotItem) => boolean;
  routes: ReadonlyMap<string, LotRouting>;
  routeLoading: boolean;
  routeUnavailable: boolean;
  onOpenRouting: (lot: LotItem) => void;
  activeQueueIds: ReadonlySet<string>;
  canEdit: boolean;
  draggedLotId: string | null;
  dropTarget: { lotId: string; position: "before" | "after" } | null;
  onDragStart: (lot: LotItem, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (lot: LotItem, e: React.DragEvent) => void;
  onDrop: (lot: LotItem, e: React.DragEvent) => void;
}) {
  const sections = SECTIONS.filter((section) => section.key === "day" || section.key === "night" || plans.some((plan) => slicesOf(plan, section.key).length));
  const empty = columns.every((column) => column.lots.length === 0);
  return <div className="overflow-x-auto rounded-xl border border-base-300">
    <table className="w-full table-fixed text-sm tabular-nums" style={{ minWidth: 56 + columns.length * 220 }}>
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
                  ? <LotCell
                      key={columns[index].key}
                      part={part}
                      dimmed={!matches(part.item.lot)}
                      route={routes.get(part.item.lot.id)}
                      routeLoading={routeLoading}
                      routeUnavailable={routeUnavailable}
                      onOpenRouting={onOpenRouting}
                      canDrag={Boolean(canEdit && activeQueueIds.has(part.item.lot.id) && !part.item.lot.passedGate)}
                      isDragging={draggedLotId === part.item.lot.id}
                      dropPosition={dropTarget?.lotId === part.item.lot.id ? dropTarget.position : null}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onDragOver={onDragOver}
                      onDrop={onDrop}
                    />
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
      canDrag ? "\nDrag to reorder in queue" : ""}`}
    className={`border-r border-slate-300 px-3 py-1.5 align-top transition-colors last:border-r-0 ${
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
