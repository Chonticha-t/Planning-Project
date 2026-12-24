import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import React, { useMemo, useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import {
  ArrowUpToLine,
  Calendar as CalendarIcon,
  Layers,
  Settings,
  X,
  ArrowRight,
} from "lucide-react";
import type { CapacityDay, LotItem, LotNoteEntry, DayGateLoad, MoveHistoryEntry, LevelingData, ProcessCategory, Shift } from "../types";
import { countsPeople } from "../utils/mpLines";
import { adjacentGateDates, expandBoardLots, occupancyWindow, buildGrid, cellPct, formatMinutes, isNeedWipLabel, loadStatus, lotKind, moveWarning, plannedArrivalDate, WARNING_TEXT, ZERO_LOAD_TEXT, zeroLoadReason } from "../utils/levelingCalculations";
import { mcTypesOf } from "../utils/mcTypes";
import { checkFixedMachineStatus } from "../utils/fixedMachines";
import { DatePickerPopover } from "./DatePickerPopover";
import { LotNoteBox } from "./LotNoteBox";
import { ProductWipRoutingModal } from "./ProductWipRoutingModal";
import { prefetchProductWipRouting } from "../hooks/api";
import {
  countMoveHistoryKinds,
  filterMoveHistory,
  formatHistoryActor,
  isReorderHistoryEntry,
  keepRecentRevisionsHistory,
  meaningfulHistoryNote,
  mergeMoveHistory,
  RECENT_REVISION_PREVIOUS_COUNT,
  type MoveHistoryFilter,
} from "../utils/moveHistory";

interface LotDetailSidePanelProps {
  readOnly?: boolean;
  data: LevelingData;
  allLots: LotItem[];
  category: ProcessCategory;
  lot: LotItem | null;
  gridData: DayGateLoad[];
  capacity: Record<string, Record<string, CapacityDay>>;
  today: string;
  plannedIndex: Map<string, string>;
  onApply: (lot: LotItem, newDate: string) => void;
  onCancel: () => void;
  onOpenCapacityModal: () => void;
  queuePosition?: { position: number; total: number };
  onReorderToPosition?: (lot: LotItem, targetPosition: number) => void;
  isDraggingCard?: boolean;
  lotNotes?: Readonly<Record<string, LotNoteEntry>>;
  onLotNoteChange?: (lotNo: string, entry: LotNoteEntry | null) => void;
}

const formatDate = (value: string | null) => (value ? dayjs(value).format("DD/MM/YYYY") : "-");
const INITIAL_VISIBLE_HISTORY = 5;

const LotDetailSidePanelView: React.FC<LotDetailSidePanelProps> = ({
  data,
  allLots,
  category,
  lot,
  gridData,
  capacity,
  today,
  plannedIndex,
  onApply,
  onCancel,
  onOpenCapacityModal,
  queuePosition,
  onReorderToPosition,
  isDraggingCard = false,
  readOnly = false,
  lotNotes,
  onLotNoteChange,
}) => {
  const panelRef = useRef<HTMLElement>(null);
  const releaseBoxRef = useRef<HTMLDivElement>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [wipRoutingOpen, setWipRoutingOpen] = useState(false);
  const [posDraft, setPosDraft] = useState<{ key: string; value: string } | null>(null);
  const [expandedDueState, setExpandedDueState] = useState<{ lotId: string; dueDate: string } | null>(null);
  const [historyFilterState, setHistoryFilterState] = useState<{ lotId: string; filter: MoveHistoryFilter }>({
    lotId: "",
    filter: "all",
  });
  const [historyExpandedLotId, setHistoryExpandedLotId] = useState<string | null>(null);

  // Keep last non-null lot so the drawer can animate sliding out smoothly
  const [renderedLot, setRenderedLot] = useState<LotItem | null>(lot);
  useEffect(() => {
    if (lot) {
      setRenderedLot(lot);
    }
  }, [lot]);

  const activeLot = lot || renderedLot;
  const posKey = `${activeLot?.id ?? ""}|${queuePosition?.position ?? ""}`;
  const posInput = posDraft && posDraft.key === posKey ? posDraft.value : (queuePosition ? String(queuePosition.position) : "");
  const expandedDue = expandedDueState && activeLot && expandedDueState.lotId === activeLot.id ? expandedDueState.dueDate : null;
  const setExpandedDue = (dueDate: string | null) => {
    if (!activeLot || !dueDate) {
      setExpandedDueState(null);
    } else {
      setExpandedDueState({ lotId: activeLot.id, dueDate });
    }
  };

  const isOpen = Boolean(lot) && !isDraggingCard;

  // Close drawer on Escape or clicking blank space outside (leaving product highlight intact on the board)
  useEffect(() => {
    if (!isOpen) {
      setWipRoutingOpen(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !popoverOpen && !wipRoutingOpen) {
        onCancel();
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      if (popoverOpen || wipRoutingOpen) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest("[data-lot-id], [data-shift-note], button, a, input, select, textarea, [role='dialog'], [role='alertdialog']")) {
        return;
      }
      // Do not close when grabbing a horizontal or vertical scrollbar.
      const rect = target.getBoundingClientRect();
      const onHorizontalScrollbar =
        target.scrollWidth > target.clientWidth &&
        e.clientY >= rect.top + target.clientTop + target.clientHeight;
      const onVerticalScrollbar =
        target.scrollHeight > target.clientHeight &&
        e.clientX >= rect.left + target.clientLeft + target.clientWidth;
      if (onHorizontalScrollbar || onVerticalScrollbar) {
        return;
      }
      onCancel();
    };
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, popoverOpen, wipRoutingOpen, onCancel]);

  // Quietly prefetch Routing WIP shortly after opening Lot Detail so clicking "Routing WIP" opens instantly.
  useEffect(() => {
    if (!isOpen || !activeLot?.product) return;
    const lotStr = lotKind(activeLot) === "lot" ? activeLot.label.trim() || null : null;
    const timer = window.setTimeout(() => {
      prefetchProductWipRouting(activeLot.product, lotStr);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isOpen, activeLot]);

  // Group all active SO Due Dates for the same product at the same gate so the planner can see every due date at a glance.
  const combinedDues = useMemo(() => {
    if (!activeLot?.allocations?.length) return [];
    const byDue = new Map<string, { dueDate: string; arriveBy: string | null; mustOut: string | null }>();
    for (const alloc of activeLot.allocations) {
      const due = alloc.due_date;
      if (!due) continue;
      const origArrive = alloc.original_arrive_by || alloc.arrive_by || null;
      const mustOut = alloc.must_out || null;
      const existing = byDue.get(due);
      if (!existing) {
        byDue.set(due, { dueDate: due, arriveBy: origArrive, mustOut });
      } else {
        if (origArrive && (!existing.arriveBy || origArrive < existing.arriveBy)) {
          existing.arriveBy = origArrive;
        }
        if (mustOut && (!existing.mustOut || mustOut < existing.mustOut)) {
          existing.mustOut = mustOut;
        }
      }
    }
    return [...byDue.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }, [activeLot]);

  const sameProductDues = useMemo(() => {
    if (!activeLot?.product) return [];
    const currentLotNo = lotKind(activeLot) === "lot" ? activeLot.label.trim() : "";
    const currentDueSet = new Set<string>();
    if (activeLot.dueDate) currentDueSet.add(activeLot.dueDate);
    for (const alloc of activeLot.allocations ?? []) {
      if (alloc.due_date) currentDueSet.add(alloc.due_date);
    }

    const plannedByWorkKey = new Map<string, string>();
    for (const item of allLots) {
      if (item.gate === activeLot.gate) plannedByWorkKey.set(item.workKey, item.plannedDate);
    }

    const groups = new Map<string, {
      dueDate: string;
      lots: Map<string, { lotNo: string; plannedDate: string; isCurrentLot: boolean; gateState: string | null }>;
      needCount: number;
      isCurrentLotDue: boolean;
    }>();

    for (const row of data.arrivalRows) {
      if (
        row.prd_name !== activeLot.product ||
        row.gate_name !== activeLot.gate ||
        row.gate_state === "passed" ||
        row.passed_gate === true ||
        !row.due_date
      ) {
        continue;
      }
      let group = groups.get(row.due_date);
      if (!group) {
        group = {
          dueDate: row.due_date,
          lots: new Map(),
          needCount: 0,
          isCurrentLotDue: currentDueSet.has(row.due_date),
        };
        groups.set(row.due_date, group);
      }
      const trimmedLot = row.lot_no?.trim() ?? "";
      const isNeedRow = row.gate_state === "need_wip" || !trimmedLot || isNeedWipLabel(trimmedLot);
      if (isNeedRow) {
        group.needCount += 1;
      } else {
        const plannedDate = plannedByWorkKey.get(row.workKey) ?? row.arrive_by ?? "";
        const existing = group.lots.get(trimmedLot);
        if (!existing || (plannedDate && (!existing.plannedDate || plannedDate < existing.plannedDate))) {
          group.lots.set(trimmedLot, {
            lotNo: trimmedLot,
            plannedDate,
            isCurrentLot: Boolean(currentLotNo && trimmedLot === currentLotNo),
            gateState: row.gate_state ?? null,
          });
        }
      }
    }

    return [...groups.values()]
      .filter((group) => group.lots.size > 0 || group.isCurrentLotDue)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map((group) => ({
        dueDate: group.dueDate,
        lotCount: group.lots.size,
        needCount: group.needCount,
        isCurrentLotDue: group.isCurrentLotDue,
        lots: [...group.lots.values()].sort(
          (a, b) =>
            Number(b.isCurrentLot) - Number(a.isCurrentLot) ||
            a.plannedDate.localeCompare(b.plannedDate) ||
            a.lotNo.localeCompare(b.lotNo)
        ),
      }));
  }, [activeLot, allLots, data.arrivalRows]);

  const expandedDueGroup = expandedDue
    ? sameProductDues.find((group) => group.dueDate === expandedDue) ?? null
    : null;
  const totalProductLots = sameProductDues.reduce((sum, group) => sum + group.lotCount, 0);

  if (!activeLot || typeof document === "undefined") {
    return null;
  }

  const warning = moveWarning(activeLot, activeLot.plannedDate, plannedIndex, data);
  const isNeed = lotKind(activeLot) === "need" || activeLot.gateState === "need_wip" || isNeedWipLabel(activeLot.label);
  const standard = data.gates.find((gate) => gate.gate === activeLot.gate)?.standardShiftMin;
  const normalMinutes = standard ? standard.day + standard.night : null;
  const lotMinutes = isNeed ? 0 : (activeLot.loadMin ?? normalMinutes);
  const noLoad = zeroLoadReason(activeLot);
  const isLate = warning === "late" || warning === "order";
  const canMove = !readOnly && !activeLot.passedGate;
  const projectedEnd = occupancyWindow(data, activeLot)?.endDate;
  const diffDays = projectedEnd && activeLot.mustOut ? dayjs(activeLot.mustOut).diff(dayjs(projectedEnd), "day") : null;
  const openDays = gridData.filter((day) => day.date >= today && !day.gates[activeLot.gate]?.off);
  const arrivalDate = plannedArrivalDate(activeLot.arriveBy, activeLot);
  const cell = gridData.find((day) => day.date === arrivalDate)?.gates[activeLot.gate];
  const dayCapacity = arrivalDate ? capacity[activeLot.gate]?.[arrivalDate] : undefined;
  const pct = cellPct(cell);
  // Removing one allocation must not subtract a lot still represented by another allocation.
  // AT-FIN counted by people has none: lots share a line's people, so no lot has a % of its own.
  let lotPct: number | null = null;
  if (!cell?.byPeople && !isNeed && !activeLot.passedGate && arrivalDate && pct !== null) {
    const memberKeys = new Set(expandBoardLots(allLots, [activeLot]).map((lot) => lot.workKey));
    const withoutRows = data.arrivalRows.filter((row) => !memberKeys.has(row.workKey) || row.gate_name !== activeLot.gate);
    const withoutCell = buildGrid({ ...data, arrivalRows: withoutRows }, allLots, false, category)
      .find((day) => day.date === arrivalDate)?.gates[activeLot.gate];
    const pctWithout = cellPct(withoutCell);
    lotPct = pctWithout !== null ? Math.max(0, pct - pctWithout) : null;
  }
  const shiftCapacityText = (shift: Shift) => {
    const info = dayCapacity!.shifts[shift];
    return !info.open ? "Off" : countsPeople(activeLot.gate, dayCapacity) ? `${info.manpower} people` : formatMinutes(info.capacityMin);
  };
  const { next: nextPlanned } = adjacentGateDates(activeLot, plannedIndex);

  const noteLotNo = lotKind(activeLot) === "lot" ? activeLot.label.trim() || null : null;
  // The gate's current revision. Show changes from the current revision and 2 prior revisions, plus active drafts.
  const gateRevision = data.revisions?.find((item) => item.gate === activeLot.gate) ?? null;
  const minShownRevision = gateRevision ? Math.max(1, gateRevision.revision - RECENT_REVISION_PREVIOUS_COUNT) : null;
  const savedLabel = gateRevision ? `Saved ${activeLot.gate} Version ${gateRevision.revision}` : "Saved plan";
  const historyEntries: MoveHistoryEntry[] = keepRecentRevisionsHistory(
    mergeMoveHistory(
      activeLot.moveHistory,
      activeLot.savedDate !== activeLot.baseDate && !activeLot.moveHistory?.some((entry) => entry.revision && entry.kind !== "reorder")
        ? [{
            id: "mh-saved-plan",
            fromDate: activeLot.baseDate,
            toDate: activeLot.savedDate,
            changedAt: "",
            changedBy: savedLabel,
          }]
        : []
    ),
    gateRevision?.revision,
    RECENT_REVISION_PREVIOUS_COUNT
  );
  const historyCounts = countMoveHistoryKinds(historyEntries);
  const showHistoryFilter = historyCounts.date > 0 && historyCounts.reorder > 0;
  const historyFilter: MoveHistoryFilter =
    showHistoryFilter && historyFilterState.lotId === activeLot.id ? historyFilterState.filter : "all";
  const filteredHistoryEntries = filterMoveHistory(historyEntries, historyFilter);
  const historyExpanded = historyExpandedLotId === activeLot.id;
  const visibleHistoryEntries = historyExpanded
    ? filteredHistoryEntries
    : filteredHistoryEntries.slice(0, INITIAL_VISIBLE_HISTORY);
  const hiddenHistoryCount = Math.max(0, filteredHistoryEntries.length - visibleHistoryEntries.length);

  return createPortal(
    <>
      {/* Non-blocking right drawer with the details of one card */}
      <aside
        ref={panelRef}
        role="dialog"
        aria-label="Card detail drawer"
        className={`planning-summary-gate leveling-theme fixed inset-y-0 right-0 z-[115] w-[440px] max-w-[94vw] h-dvh bg-base-100 border-l border-base-300 shadow-2xl flex flex-col text-base-content transition-transform duration-300 ease-out ${
          isOpen ? "translate-x-0" : "translate-x-full pointer-events-none"
        }`}
      >
        {/* 1. Header */}
        <div className="px-5 pt-4 pb-3 bg-white shrink-0">
          {/* Top row: Gate & Status badges left, Close button right */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="px-2 py-0.5 rounded text-[10.5px] font-bold bg-indigo-600 text-white">
                {activeLot.gate}
              </span>
              {activeLot.passedGate ? (
                <span className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-emerald-600 text-white">
                  Output {activeLot.gate}
                  {activeLot.currentGate ? ` · now at ${activeLot.currentGate}` : ""}
                  {activeLot.currentProc ? ` · ${activeLot.currentProc}` : ""}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-slate-700 text-white">
                  {activeLot.gateState === "in_gate" ? "In gate" : activeLot.gateState === "need_wip" ? "Input WIP" : "Coming"}
                  {activeLot.currentProc ? ` · ${activeLot.currentProc}` : ""}
                </span>
              )}
              {activeLot.isHold && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">HOLD</span>
              )}
              {activeLot.overdue && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">Overdue</span>
              )}
              {(() => {
                const types = mcTypesOf(activeLot.gate);
                if (!types) return null;
                const matched = types.find((t) => t.key === activeLot.mcType);
                return (
                  <span className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-slate-200/80 text-slate-700">
                    {matched ? matched.label : "No type"}
                  </span>
                );
              })()}
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="btn btn-xs btn-ghost btn-square h-7 w-7 shrink-0 text-base-content/50 hover:text-base-content hover:bg-base-200 cursor-pointer"
              title="Close (Esc)"
            >
              <X size={16} />
            </button>
          </div>

          {/* Main row: Product & Lot left, Pcs & Sheets right */}
          <div className="mt-2.5 flex items-end justify-between gap-3">
            <div className="min-w-0">
              <h4 className="text-[17px] font-extrabold text-slate-900 leading-tight break-all">
                {activeLot.product}
              </h4>
              <div className="mt-1 flex items-center gap-2 flex-wrap">
                <span className="font-mono text-[14px] font-semibold tracking-wide text-slate-700 select-all tabular-nums">
                  {activeLot.label}
                </span>
                <button
                  type="button"
                  onMouseEnter={() => prefetchProductWipRouting(activeLot.product, noteLotNo)}
                  onClick={() => setWipRoutingOpen(true)}
                  title={`View full routing and WIP lot count per process for ${activeLot.product}`}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#4f46e5] px-2.5 py-1 text-[11px] font-semibold text-white shadow-xs hover:bg-[#4338ca] active:bg-[#3730a3] transition-colors cursor-pointer"
                >
                  <Layers size={11} />
                  <span>Routing WIP</span>
                </button>
              </div>
            </div>
            <div className="text-right shrink-0 tabular-nums leading-tight">
              <div className="text-[14px] font-semibold text-slate-900">
                {formatGateQuantity(activeLot.qty, "piece")}{" "}
                <span className="text-[12px] font-normal text-slate-500">pcs</span>
              </div>
              {activeLot.sheets !== null && (
                <div className="mt-0.5 text-[12.5px] font-medium text-slate-700">
                  {formatGateQuantity(activeLot.sheets, "sheet")}{" "}
                  <span className="text-[11.5px] font-normal text-slate-500">sheets</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 2. Scrollable Body — Borderless soft-surface blocks (zero divider lines) */}
        <div className="flex-1 overflow-y-auto bg-white px-4 pb-5 pt-1 space-y-3 text-[13px] tabular-nums">

          {/* Section 1: Plan Controls */}
          <div className="rounded-xl bg-[#f8fafc] px-4 py-3 flex flex-col gap-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
              Plan · {activeLot.gate}
            </span>

            {/* Arrival Date row */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-600 font-normal shrink-0">Arrival date</span>
              <div
                ref={releaseBoxRef}
                onClick={() => { if (canMove) setPopoverOpen((prev) => !prev); }}
                className={`inline-flex items-center gap-2 h-8.5 rounded-lg px-2.5 bg-white shadow-2xs transition-colors select-none ${
                  canMove ? "cursor-pointer hover:ring-1 hover:ring-[#4f46e5]/40" : "cursor-default"
                }`}
              >
                <CalendarIcon size={14} className="text-primary shrink-0" />
                <span className="font-bold text-slate-900 text-[13px]">
                  {formatDate(activeLot.plannedDate)}
                </span>
                {activeLot.passedGate ? (
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold text-white bg-emerald-600">
                    passed
                  </span>
                ) : (
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold text-white ${
                      isLate
                        ? "bg-rose-600"
                        : warning === "early"
                        ? "bg-amber-600"
                        : "bg-emerald-600"
                    }`}
                  >
                    {diffDays === null ? "Check" : warning === "order" ? "gate order" : isLate ? `late ${diffDays}d` : warning === "early" ? "early" : `on time · +${diffDays}d`}
                  </span>
                )}
              </div>
            </div>
            {activeLot.passedGate && (
              <div className="text-[12px] font-medium leading-snug text-emerald-700">
                This lot already passed {activeLot.gate}. It stays on the board for reference; it takes no capacity and cannot be moved.
              </div>
            )}

            {/* Queue Position row */}
            {!readOnly && queuePosition && queuePosition.total > 1 && onReorderToPosition && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = Number(posInput);
                  if (Number.isInteger(next) && next >= 1 && next <= queuePosition.total && next !== queuePosition.position) {
                    onReorderToPosition(activeLot, next);
                  }
                }}
                className="flex items-center justify-between gap-3"
              >
                <span className="text-slate-600 font-normal shrink-0">Queue position</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={queuePosition.total}
                    value={posInput}
                    onChange={(e) => setPosDraft({ key: posKey, value: e.target.value })}
                    aria-label="Queue position"
                    className="w-12 h-7.5 px-1.5 rounded-lg bg-white shadow-2xs text-center text-[13px] font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#4f46e5]"
                  />
                  <span className="text-[12px] text-slate-500 font-normal mr-1">/ {queuePosition.total}</span>
                  <button
                    type="submit"
                    disabled={
                      !posInput.trim() ||
                      !Number.isInteger(Number(posInput)) ||
                      Number(posInput) < 1 ||
                      Number(posInput) > queuePosition.total ||
                      Number(posInput) === queuePosition.position
                    }
                    className="btn btn-xs h-7.5 min-h-0 px-2.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] disabled:bg-slate-200 disabled:text-slate-400 text-white border-none text-[11.5px] font-semibold cursor-pointer"
                  >
                    Move
                  </button>
                  <button
                    type="button"
                    disabled={queuePosition.position === 1}
                    onClick={() => onReorderToPosition(activeLot, 1)}
                    title="Move to top (#1)"
                    className="btn btn-xs h-7.5 min-h-0 px-2 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-40 border-none shadow-2xs text-slate-700 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowUpToLine size={11} />
                    <span>Top</span>
                  </button>
                </div>
              </form>
            )}

            {warning !== "none" && !activeLot.passedGate && (
              <div className={`text-[12px] font-medium leading-snug ${isLate ? "text-rose-600" : "text-amber-700"}`}>
                {WARNING_TEXT[warning]}.
              </div>
            )}
            {activeLot.sourceChanged && (
              <div className="text-[12px] font-medium leading-snug text-amber-700">
                Source arrival changed in Summary Gate after this move was saved.
              </div>
            )}

            {popoverOpen && (
              <DatePickerPopover
                lot={activeLot}
                days={openDays}
                data={data}
                plannedIndex={plannedIndex}
                anchorEl={releaseBoxRef.current}
                onSelectDate={(newDate) => {
                  setPopoverOpen(false);
                  if (newDate !== activeLot.plannedDate) {
                    onApply(activeLot, newDate);
                  }
                }}
                onClose={() => setPopoverOpen(false)}
              />
            )}
          </div>

          {/* Section 2: Schedule & Same-Product SO Dues */}
          <div className="rounded-xl bg-[#f8fafc] px-4 py-3 flex flex-col gap-1.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-0.5">
              Schedule
            </span>
            <div className="flex items-center justify-between py-0.5">
              <span className="text-slate-600 font-normal">Source arrival</span>
              <span className="font-bold text-slate-900">{formatDate(activeLot.arriveBy)}</span>
            </div>
            <div className="flex items-center justify-between py-0.5">
              <span className="font-medium text-rose-600">Must out</span>
              <span className="font-bold text-rose-600">{formatDate(activeLot.mustOut)}</span>
            </div>
            {activeLot.nextGate && (
              <div className="flex items-center justify-between py-0.5">
                <span className="text-slate-600 font-normal">Next gate · {activeLot.nextGate}</span>
                <span className="font-bold text-slate-900">{formatDate(nextPlanned)}</span>
              </div>
            )}
            <div className="flex items-center justify-between py-0.5">
              <span className="font-medium text-blue-600">SO Due</span>
              <span className="font-bold text-blue-600 inline-flex items-center gap-1.5">
                <span>{formatDate(activeLot.dueDate)}</span>
                {combinedDues.length > 1 && (
                  <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-white">
                    +{combinedDues.length - 1} due
                  </span>
                )}
              </span>
            </div>

            {combinedDues.length > 1 && (
              <div className="mt-1 pt-1.5 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-slate-600">Combined SO dues in this lot</span>
                  <span className="text-slate-500 font-normal">{combinedDues.length} dues</span>
                </div>
                <div className="flex flex-col gap-1">
                  {combinedDues.map((entry, idx) => (
                    <div
                      key={entry.dueDate}
                      className="rounded-lg bg-white px-2.5 py-1.5 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-slate-900 tabular-nums">
                          {formatDate(entry.dueDate)}
                        </span>
                        {idx === 0 && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                            Primary
                          </span>
                        )}
                      </div>
                      <span className="text-[11.5px] text-slate-600 tabular-nums shrink-0">
                        Arrive {entry.arriveBy ? dayjs(entry.arriveBy).format("DD/MM") : "—"}
                        {entry.mustOut ? ` · Out ${dayjs(entry.mustOut).format("DD/MM")}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Same-Product SO Dues */}
            {sameProductDues.length > 0 && (
              <div className="mt-1.5 pt-2 flex flex-col gap-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-slate-600">Same PRD dues</span>
                  <span className="text-slate-500 font-normal">
                    {sameProductDues.length} dues · {totalProductLots} lots
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {sameProductDues.map((group) => {
                    const isSelectedDue = expandedDue === group.dueDate;
                    const shortDue = dayjs(group.dueDate).format("DD/MM");
                    return (
                      <button
                        key={group.dueDate}
                        type="button"
                        onClick={() => setExpandedDue(expandedDue === group.dueDate ? null : group.dueDate)}
                        title={`${formatDate(group.dueDate)} · ${group.lotCount} lot(s)${group.isCurrentLotDue ? " (This lot)" : ""} — click to view lots`}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors cursor-pointer ${
                          isSelectedDue
                            ? "bg-slate-800 text-white"
                            : group.isCurrentLotDue
                            ? "bg-blue-600 text-white hover:bg-blue-700"
                            : "bg-white text-slate-800 shadow-2xs hover:bg-slate-50"
                        }`}
                      >
                        <span>{shortDue}</span>
                        <span className={isSelectedDue || group.isCurrentLotDue ? "text-white/90 text-[11px] font-medium" : "text-slate-500 text-[11px] font-normal"}>
                          ({group.lotCount})
                        </span>
                      </button>
                    );
                  })}
                </div>

                {expandedDueGroup && expandedDueGroup.lots.length > 0 && (
                  <div className="mt-0.5 rounded-lg bg-white px-3 py-2 shadow-2xs flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500 pb-1">
                      <span>Due {formatDate(expandedDueGroup.dueDate)}</span>
                      <span>{expandedDueGroup.lotCount} lot(s) · Plan</span>
                    </div>
                    <div className="flex flex-col gap-1 max-h-[160px] overflow-y-auto pr-0.5 thin-scrollbar">
                      {expandedDueGroup.lots.map((item) => (
                        <div
                          key={item.lotNo}
                          className={`shrink-0 flex items-center justify-between px-2 py-1 rounded-md ${
                            item.isCurrentLot
                              ? "bg-blue-600 text-white font-semibold"
                              : "bg-[#f8fafc] text-slate-900"
                          }`}
                        >
                          <span className="font-mono text-[13px] font-semibold tracking-wide">{item.lotNo}</span>
                          <span className={`text-[12.5px] font-medium ${item.isCurrentLot ? "text-white/95" : "text-slate-600"}`}>
                            {item.plannedDate ? dayjs(item.plannedDate).format("DD/MM") : "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 3: Capacity & Load */}
          <div className="rounded-xl bg-[#f8fafc] px-4 py-3 flex flex-col gap-1.5">
            <div className="flex items-center justify-between mb-0.5">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                {activeLot.gate} Load · {arrivalDate ? dayjs(arrivalDate).format("DD/MM") : "-"}
              </span>
              <button
                type="button"
                disabled={readOnly}
                onClick={onOpenCapacityModal}
                className="text-primary hover:underline font-medium text-[12px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Settings size={12} />
                <span>Edit capacity</span>
              </button>
            </div>

            {!cell ? (
              <div className="text-slate-500 py-0.5">This date is outside the period shown.</div>
            ) : (
              <>
                <div className="flex items-center justify-between py-0.5">
                  <span className="text-slate-600 font-normal">This lot</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-900">
                      {isNeed
                        ? "0 min (not counted)"
                        : noLoad
                          ? `0 min (${ZERO_LOAD_TEXT[noLoad].short})`
                          : lotMinutes
                            ? `${lotMinutes < 1 ? lotMinutes.toFixed(2) : Math.round(lotMinutes).toLocaleString()} min`
                            : "-"}
                      {!isNeed && !noLoad && lotMinutes && lotMinutes >= 6 ? (
                        <span className="ml-1.5 font-normal text-slate-500 text-[12px]">
                          ({(lotMinutes / 60).toFixed(1)} hr)
                        </span>
                      ) : null}
                    </span>
                    {lotPct !== null && (
                      <span className="px-1.5 py-0.5 rounded bg-white text-slate-800 shadow-2xs text-[11px] font-semibold leading-none tabular-nums">
                        +{lotPct}%
                      </span>
                    )}
                  </div>
                </div>

                {dayCapacity && (
                  <div className="flex items-center justify-between py-0.5">
                    <span className="text-slate-600 font-normal">Shift capacity</span>
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800 text-[12px] tabular-nums">
                      <span>
                        Day {shiftCapacityText("day")}
                      </span>
                      {dayCapacity.shifts.day.open && dayCapacity.shifts.day.otOn && (
                        <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold leading-none">OT</span>
                      )}
                      <span className="text-slate-300">·</span>
                      <span>
                        Night {shiftCapacityText("night")}
                      </span>
                      {dayCapacity.shifts.night.open && dayCapacity.shifts.night.otOn && (
                        <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold leading-none">OT</span>
                      )}
                    </div>
                  </div>
                )}

                {(() => {
                  const types = mcTypesOf(activeLot.gate);
                  const breakdown = cell?.mcTypeBreakdown;
                  if (!types || !breakdown) return null;
                  return types.map(({ key, label }) => {
                    const info = breakdown[key];
                    if (!info) return null;
                    const isThisType = activeLot.mcType === key;
                    const noCapOver = info.capacityMin === 0 && info.loadMin > 0;
                    const st = noCapOver ? "red" : info.pct !== null ? loadStatus(info.pct) : null;
                    const pctCls =
                      st === "red"
                        ? "text-rose-600"
                        : st === "yellow"
                        ? "text-amber-600"
                        : "text-slate-900";
                    return (
                      <div key={key} className="flex items-center justify-between gap-3 py-0.5">
                        <span
                          className={`inline-flex items-center gap-1.5 shrink-0 ${
                            isThisType ? "font-semibold text-slate-900" : "font-normal text-slate-500"
                          }`}
                        >
                          {isThisType && (
                            <span
                              aria-label="This lot's machine type"
                              className="h-1.5 w-1.5 rounded-full bg-[#4f46e5] shrink-0"
                            />
                          )}
                          <span>{label}</span>
                        </span>
                        <div className="flex items-baseline gap-2 tabular-nums">
                          <span className="text-[12px] text-slate-500 font-normal">
                            {Math.round(info.loadMin).toLocaleString()} /{" "}
                            {info.capacityMin !== null ? Math.round(info.capacityMin).toLocaleString() : "—"} min · {info.lotCount} lots
                          </span>
                          <span className={`font-bold text-[12.5px] min-w-[38px] text-right ${pctCls}`}>
                            {noCapOver ? "No cap" : info.pct !== null ? `${info.pct}%` : "—"}
                          </span>
                        </div>
                      </div>
                    );
                  });
                })()}

                {(() => {
                  const fixedStatus = checkFixedMachineStatus(activeLot.fixedMcNos, dayCapacity);
                  if (!fixedStatus) return null;
                  const isClosed = fixedStatus.status === "closed" || fixedStatus.status === "shift_closed";
                  const isPartial = fixedStatus.status === "partial";
                  const anyExplicit = fixedStatus.shifts.day.explicit || fixedStatus.shifts.night.explicit;
                  return (
                    <>
                      <div className="flex items-baseline justify-between gap-3 py-0.5">
                        <span className="text-slate-600 font-normal shrink-0">Fixed M/C</span>
                        <div className="flex flex-wrap justify-end gap-x-1.5 gap-y-0.5 font-mono text-[12px] font-semibold">
                          {fixedStatus.fixedMcNos.map((mcNo, idx) => {
                            const closedMc = anyExplicit && !fixedStatus.openMcNos.includes(mcNo);
                            return (
                              <React.Fragment key={mcNo}>
                                {idx > 0 && <span className="text-slate-300 font-sans">·</span>}
                                <span
                                  className={closedMc ? "text-rose-600 line-through" : "text-slate-900"}
                                  title={closedMc ? `${mcNo} is not open on this date` : undefined}
                                >
                                  {mcNo}
                                </span>
                              </React.Fragment>
                            );
                          })}
                        </div>
                      </div>
                      {(isClosed || isPartial) && (
                        <div className={`text-[12px] font-medium leading-snug ${isClosed ? "text-rose-600" : "text-amber-700"}`}>
                          {fixedStatus.detail}
                        </div>
                      )}
                    </>
                  );
                })()}
              </>
            )}
          </div>

          {/* Section 4: Lot Note */}
          <div className="rounded-xl bg-[#f8fafc] px-4 py-3">
            <LotNoteBox
              key={noteLotNo ?? activeLot.id}
              lotNo={noteLotNo}
              readOnly={readOnly}
              externalEntry={noteLotNo && lotNotes ? (lotNotes[noteLotNo] ?? null) : undefined}
              onNoteChange={onLotNoteChange}
              flat
            />
          </div>

          {/* Section 5: Move History */}
          <div className="rounded-xl bg-[#f8fafc] px-4 py-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                Move History
              </span>
              <span className="text-slate-500 font-normal text-[12px] tabular-nums">
                {historyEntries.length} {historyEntries.length === 1 ? "change" : "changes"}
              </span>
            </div>

            {historyEntries.length === 0 ? (
              <div className="text-slate-500 text-[12.5px]">
                {gateRevision && minShownRevision !== null
                  ? minShownRevision < gateRevision.revision
                    ? `No changes in Version ${minShownRevision}–${gateRevision.revision} (Base: ${formatDate(activeLot.baseDate)})`
                    : `No changes in Version ${gateRevision.revision} (Base: ${formatDate(activeLot.baseDate)})`
                  : `No changes recorded (Base: ${formatDate(activeLot.baseDate)})`}
              </div>
            ) : (
              <>
                {showHistoryFilter && (
                  <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 border border-slate-200/80 self-start">
                    {(
                      [
                        { key: "all", label: "All", count: historyCounts.all },
                        { key: "date", label: "Date", count: historyCounts.date },
                        { key: "reorder", label: "Reorder", count: historyCounts.reorder },
                      ] as const
                    ).map((tab) => {
                      const active = historyFilter === tab.key;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => {
                            setHistoryFilterState({ lotId: activeLot.id, filter: tab.key });
                            setHistoryExpandedLotId(null);
                          }}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer tabular-nums ${
                            active
                              ? "bg-white text-slate-900 shadow-xs font-semibold"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {tab.label} {tab.count}
                        </button>
                      );
                    })}
                  </div>
                )}

                {visibleHistoryEntries.length === 0 ? (
                  <div className="text-slate-500 text-[12px] py-1">
                    {historyFilter === "date" ? "No date changes recorded" : "No same-day reorders recorded"}
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {visibleHistoryEntries.map((entry) => {
                      const delta = dayjs(entry.toDate).diff(dayjs(entry.fromDate), "day");
                      const isReorder = isReorderHistoryEntry(entry);
                      const actor = formatHistoryActor(entry);
                      const customNote = meaningfulHistoryNote(entry.note);
                      const formattedTime =
                        entry.changedAt && dayjs(entry.changedAt).isValid()
                          ? dayjs(entry.changedAt).format("DD/MM/YY HH:mm")
                          : "";
                      return (
                        <div
                          key={entry.id}
                          className="px-3 py-2 rounded-lg bg-white shadow-2xs flex flex-col gap-1 text-[12px]"
                        >
                          <div className="flex items-center justify-between gap-2 font-medium">
                            <div
                              className="flex items-center gap-1 text-slate-900 min-w-0 flex-wrap"
                              title={isReorder ? "Queue position within the same arrival day" : undefined}
                            >
                              {isReorder ? (
                                <>
                                  {typeof entry.fromPosition === "number" && (
                                    <>
                                      <span className="tabular-nums">#{entry.fromPosition}</span>
                                      <ArrowRight size={11} className="text-slate-400 shrink-0" />
                                    </>
                                  )}
                                  <span className="text-primary font-semibold tabular-nums">
                                    #{entry.toPosition ?? "-"}
                                  </span>
                                  {entry.toDate && dayjs(entry.toDate).isValid() && (
                                    <span className="text-[11px] font-normal text-slate-500 ml-0.5 tabular-nums">
                                      · {dayjs(entry.toDate).format("DD/MM/YY")}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <>
                                  <span className="tabular-nums">{formatDate(entry.fromDate)}</span>
                                  <ArrowRight size={11} className="text-slate-400 shrink-0" />
                                  <span className="text-primary font-semibold tabular-nums">
                                    {formatDate(entry.toDate)}
                                  </span>
                                </>
                              )}
                            </div>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold shrink-0 leading-none ${
                                isReorder
                                  ? "bg-indigo-50 text-indigo-700 border border-indigo-200/80"
                                  : delta < 0
                                    ? "bg-indigo-600 text-white"
                                    : "bg-amber-600 text-white"
                              }`}
                            >
                              {isReorder ? "Reorder" : delta < 0 ? `${delta}d` : `+${delta}d`}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="truncate">{actor.name}</span>
                              {actor.badge && (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none shrink-0 tabular-nums ${
                                    actor.isDraft
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-slate-200/80 text-slate-700"
                                  }`}
                                >
                                  {actor.badge}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 tabular-nums">{formattedTime}</span>
                          </div>

                          {customNote && (
                            <div className="text-[11px] text-slate-600 pt-1 border-t border-slate-200/60 break-words">
                              {customNote}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {(hiddenHistoryCount > 0 || (historyExpanded && filteredHistoryEntries.length > INITIAL_VISIBLE_HISTORY)) && (
                  <button
                    type="button"
                    onClick={() => setHistoryExpandedLotId(historyExpanded ? null : activeLot.id)}
                    className="w-full py-1.5 rounded-lg bg-white hover:bg-slate-50 shadow-2xs text-[11.5px] font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                  >
                    {historyExpanded
                      ? "Show less"
                      : `Show ${hiddenHistoryCount} more ${hiddenHistoryCount === 1 ? "change" : "changes"}`}
                  </button>
                )}
              </>
            )}
          </div>

        </div>
      </aside>
      <ProductWipRoutingModal
        isOpen={wipRoutingOpen}
        prdName={activeLot.product}
        lotNo={noteLotNo}
        onClose={() => setWipRoutingOpen(false)}
      />
    </>,
    document.body
  );
};

export const LotDetailSidePanel = React.memo(LotDetailSidePanelView);
