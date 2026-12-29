import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import React, { useMemo, useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { copyText } from "@/utils/copyText";
import {
  ArrowUpToLine,
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  CircleCheck,
  CirclePause,
  Copy,
  Layers,
  ListOrdered,
  LogOut,
  MapPin,
  Package,
  Pin,
  Settings,
  TriangleAlert,
  X,
  ArrowRight,
  type LucideIcon,
} from "lucide-react";
import type { CapacityDay, LotItem, LotNoteEntry, DayGateLoad, MoveHistoryEntry, LevelingData, ProcessCategory, Shift } from "../types";
import { countsPeople } from "../utils/mpLines";
import { adjacentGateDates, expandBoardLots, occupancyWindow, buildGrid, cellPct, formatMinutes, isNeedWipLabel, loadStatus, lotKind, moveWarning, plannedArrivalDate, WARNING_TEXT, ZERO_LOAD_TEXT, zeroLoadReason } from "../utils/levelingCalculations";
import { mcTypesOf } from "../utils/mcTypes";
import { checkFixedMachineStatus } from "../utils/fixedMachines";
import { DatePickerPopover } from "./DatePickerPopover";
import { LotNoteBox } from "./LotNoteBox";
import { ProductWipRoutingModal } from "./ProductWipRoutingModal";
import { LotUpdatesTab } from "./LotUpdatesTab";
import { prefetchProductWipRouting, type PlanUpdateItem } from "../hooks/api";
import { useLotStatus } from "../hooks/useLotStatus";
import { lotUpdatesOf, sameCardKey } from "../utils/lotUpdates";
import type { UpdateLotsSelection } from "../utils/updateSelection";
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
  /** The plan updates of the bell (Plan Updates); the Updates tab shows the open card's own. */
  planUpdates: readonly PlanUpdateItem[];
  /** False while the list is being read again. */
  planUpdatesReady: boolean;
  /** Every gate in board order. */
  gateNames: readonly string[];
  busy: boolean;
  onApplyUpdates: (selection: UpdateLotsSelection) => void;
}

const formatDate = (value: string | null) => (value ? dayjs(value).format("DD/MM/YYYY") : "-");
const INITIAL_VISIBLE_HISTORY = 5;

type DetailTab = "overview" | "dues" | "history" | "updates";
type ChipTone = "plain" | "good" | "warn" | "bad";

const BTN_OUTLINE =
  "inline-flex items-center justify-center gap-1.5 border border-slate-200 bg-white text-[12.5px] font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-white cursor-pointer disabled:cursor-default";
const STAT_STRIP = "grid divide-x divide-slate-200 rounded-xl border border-slate-200";

const TONE_CLASS: Record<ChipTone, string> = {
  plain: "bg-slate-100 text-slate-700",
  good: "bg-emerald-50 text-emerald-700",
  warn: "bg-amber-50 text-amber-800",
  bad: "bg-rose-50 text-rose-700",
};

const Chip = ({ icon: Icon, tone = "plain", children }: { icon: LucideIcon; tone?: ChipTone; children: React.ReactNode }) => (
  <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[12px] font-medium ${TONE_CLASS[tone]}`}>
    <Icon size={13} className="shrink-0 opacity-80" />
    <span>{children}</span>
  </span>
);

const CopyButton = ({ text, what }: { text: string; what: string }) => {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? "Copied" : `Copy ${what}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        if (await copyText(text)) setCopied(true);
        else toast.error(`Unable to copy the ${what}`);
      }}
      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-slate-100 cursor-pointer ${
        copied ? "text-emerald-600" : "text-slate-400 hover:text-slate-800"
      }`}
    >
      {copied ? <Check size={14} /> : <Copy size={13} />}
    </button>
  );
};

const Callout = ({ tone, children }: { tone: Exclude<ChipTone, "plain">; children: React.ReactNode }) => {
  const Icon = tone === "good" ? CircleCheck : TriangleAlert;
  return (
    <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-snug ${TONE_CLASS[tone]}`}>
      <Icon size={14} className="mt-px shrink-0" />
      <span>{children}</span>
    </div>
  );
};

const SectionTitle = ({ aside, children }: { aside?: React.ReactNode; children: React.ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3">
    <h5 className="text-[13.5px] font-semibold text-slate-900">{children}</h5>
    {aside && <div className="shrink-0 text-[12px] text-slate-500">{aside}</div>}
  </div>
);

const InfoRow = ({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) => (
  <div className="grid min-h-8.5 grid-cols-[132px_minmax(0,1fr)] items-center">
    <span className="inline-flex items-center gap-2 text-slate-500">
      <Icon size={15} className="shrink-0 text-slate-400" />
      {label}
    </span>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </div>
);

const Stat = ({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) => (
  <div className="min-w-0 px-3.5 py-2.5">
    <div className="text-[11.5px] text-slate-500">{label}</div>
    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-slate-900">{children}</div>
    {sub && <div className="mt-0.5 text-[11.5px] text-slate-500">{sub}</div>}
  </div>
);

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
  planUpdates,
  planUpdatesReady,
  gateNames,
  busy,
  onApplyUpdates,
}) => {
  const panelRef = useRef<HTMLElement>(null);
  const releaseBoxRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>("overview");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [wipRoutingOpen, setWipRoutingOpen] = useState(false);
  const [posDraft, setPosDraft] = useState<{ key: string; value: string } | null>(null);
  const [selectedDueState, setSelectedDueState] = useState<{ lotId: string; dueDate: string } | null>(null);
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

  // Keep the tab while the planner goes from card to card; a newly opened drawer starts on Overview.
  const hasLot = Boolean(lot);
  useEffect(() => {
    if (hasLot) setActiveTab("overview");
  }, [hasLot]);

  const activeLot = lot || renderedLot;
  const lotUpdates = useMemo(
    () => (activeLot && !readOnly ? lotUpdatesOf(activeLot, planUpdates, gateNames) : { own: [], inputWip: [] }),
    [activeLot, readOnly, planUpdates, gateNames]
  );
  const statusLotNo = lot && !readOnly && lotKind(lot) === "lot" ? lot.label.trim() || null : null;
  const { status: lotStatus, failed: lotStatusFailed } = useLotStatus(statusLotNo, lot?.product ?? "", lot?.dueDate ?? "", planUpdates);
  const posKey = `${activeLot?.id ?? ""}|${queuePosition?.position ?? ""}`;
  const posInput = posDraft && posDraft.key === posKey ? posDraft.value : (queuePosition ? String(queuePosition.position) : "");
  const nextPosition = Number(posInput);
  const canSubmitPosition = Boolean(queuePosition) && Number.isInteger(nextPosition) && nextPosition >= 1 &&
    nextPosition <= queuePosition!.total && nextPosition !== queuePosition!.position;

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

  // The due the planner picked for this card, else the card's own due.
  const selectedDue = selectedDueState && selectedDueState.lotId === activeLot?.id ? selectedDueState.dueDate : activeLot?.dueDate;
  const selectedDueGroup = sameProductDues.find((group) => group.dueDate === selectedDue) ?? sameProductDues[0] ?? null;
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

  const mcTypes = mcTypesOf(activeLot.gate);
  const ownMcType = mcTypes?.find((type) => type.key === activeLot.mcType) ?? null;
  const mcTypeLabel = mcTypes ? ownMcType?.label ?? "No type" : null;
  // The lot runs only on its own machine type; without a type, show them all.
  const shownMcTypes = ownMcType ? [ownMcType] : mcTypes;
  const stateText = activeLot.passedGate
    ? [`Output ${activeLot.gate}`, activeLot.currentGate ? `now at ${activeLot.currentGate}` : null, activeLot.currentProc]
    : [activeLot.gateState === "in_gate" ? "In gate" : activeLot.gateState === "need_wip" ? "Input WIP" : "Coming", activeLot.currentProc];
  const planStatus: { tone: ChipTone; text: string } =
    diffDays === null ? { tone: isLate ? "bad" : "warn", text: "Check dates" }
      : warning === "order" ? { tone: "bad", text: "Gate order" }
        : isLate ? { tone: "bad", text: `Late ${Math.abs(diffDays)}d` }
          : warning === "early" ? { tone: "warn", text: "Early" }
            : { tone: "good", text: diffDays > 0 ? `On time · +${diffDays}d` : "On time" };
  const fixedStatus = cell ? checkFixedMachineStatus(activeLot.fixedMcNos, dayCapacity) : null;
  const fixedExplicit = Boolean(fixedStatus && (fixedStatus.shifts.day.explicit || fixedStatus.shifts.night.explicit));
  const fixedClosed = fixedStatus?.status === "closed" || fixedStatus?.status === "shift_closed";
  const tabs: { id: DetailTab; label: string; count: number; unread?: boolean; alert?: string }[] = [
    { id: "overview", label: "Overview", count: 0 },
    { id: "dues", label: "SO dues", count: sameProductDues.length },
    { id: "history", label: "Move history", count: historyEntries.length },
    // A saved version is compared with nothing live, so its history view has no updates.
    ...(readOnly ? [] : [{
      id: "updates" as const, label: "Updates", count: lotUpdates.own.length, unread: true,
      alert: lotStatus?.notNeeded ? "No SO due needs this lot now" : undefined,
    }]),
  ];
  const tabPanelProps = (id: DetailTab) => ({
    role: "tabpanel",
    id: `lot-detail-panel-${id}`,
    "aria-labelledby": `lot-detail-tab-${id}`,
    className: activeTab === id ? "flex-1 min-h-0 overflow-y-auto thin-scrollbar px-5 py-5 flex flex-col gap-6" : "hidden",
  });

  return createPortal(
    <>
      {/* Non-blocking right drawer with the details of one card */}
      <aside
        ref={panelRef}
        role="dialog"
        aria-label="Card detail drawer"
        className={`planning-summary-gate leveling-theme fixed inset-y-0 right-0 z-[115] w-[570px] max-w-[94vw] h-dvh overflow-hidden border-l border-slate-200 bg-white shadow-2xl flex flex-col text-[13px] text-slate-800 tabular-nums transition-transform duration-300 ease-out ${
          isOpen ? "translate-x-0" : "translate-x-full pointer-events-none"
        }`}
      >
        <header className="shrink-0">
          {/* Toolbar */}
          <div className="flex h-13 items-center justify-between gap-3 border-b border-slate-200 pl-5 pr-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <h3 className="text-[14px] font-semibold text-slate-900">Lot details</h3>
              <span className="rounded-md bg-[#eef2ff] px-2 py-0.5 text-[11.5px] font-semibold text-[#4f46e5]">
                {activeLot.gate}
              </span>
            </div>
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close"
              title="Close (Esc)"
              className="inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-full border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>

          {/* Product and lot */}
          <div className="flex items-center gap-3 px-5 pt-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1">
                <h4 className="text-[16.5px] font-semibold leading-tight text-slate-900 break-all">{activeLot.product}</h4>
                <CopyButton key={activeLot.product} text={activeLot.product} what="product" />
              </div>
              <div className="flex items-center gap-1">
                <span className={noteLotNo ? "font-mono text-[16px] font-bold leading-tight tracking-wide text-slate-900 select-all" : "text-slate-500"}>
                  {activeLot.label}
                </span>
                {noteLotNo && <CopyButton key={noteLotNo} text={noteLotNo} what="lot number" />}
              </div>
            </div>
            <button
              type="button"
              onMouseEnter={() => prefetchProductWipRouting(activeLot.product, noteLotNo)}
              onClick={() => setWipRoutingOpen(true)}
              title={`View full routing and WIP lot count per process for ${activeLot.product}`}
              className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-full bg-[#4f46e5] px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[#4338ca] active:bg-[#3730a3] cursor-pointer"
            >
              <Layers size={14} />
              Routing WIP
            </button>
          </div>

          {/* What the lot is and where it stands */}
          <div className="flex flex-wrap gap-1.5 px-5 pt-3.5">
            {!activeLot.passedGate && (
              <Chip tone={planStatus.tone} icon={planStatus.tone === "good" ? CircleCheck : TriangleAlert}>{planStatus.text}</Chip>
            )}
            <Chip tone={activeLot.passedGate ? "good" : "plain"} icon={activeLot.passedGate ? CircleCheck : MapPin}>
              {stateText.filter(Boolean).join(" · ")}
            </Chip>
            <Chip icon={Package}>
              {formatGateQuantity(activeLot.qty, "piece")} pcs
              {activeLot.sheets !== null && ` · ${formatGateQuantity(activeLot.sheets, "sheet")} sheets`}
            </Chip>
            {mcTypeLabel && <Chip icon={Settings}>{mcTypeLabel}</Chip>}
            {activeLot.isHold && <Chip tone="bad" icon={CirclePause}>HOLD</Chip>}
          </div>

          {/* The dates everything else is planned against */}
          <div className={`${STAT_STRIP} mx-5 mt-3.5 grid-cols-3`}>
            <Stat label="Source arrival">{formatDate(activeLot.arriveBy)}</Stat>
            <Stat label="Must out">
              <span className={isLate && !activeLot.passedGate ? "text-rose-600" : ""}>{formatDate(activeLot.mustOut)}</span>
            </Stat>
            <Stat label="SO due">
              {formatDate(activeLot.dueDate)}
              {combinedDues.length > 1 && (
                <button
                  type="button"
                  onClick={() => setActiveTab("dues")}
                  title={`${combinedDues.length} SO dues are combined in this lot`}
                  className="rounded-md bg-[#eef2ff] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-[#4f46e5] hover:bg-[#e0e7ff] cursor-pointer"
                >
                  +{combinedDues.length - 1}
                </button>
              )}
            </Stat>
          </div>

          <div role="tablist" aria-label="Lot detail sections" className="mt-3 flex gap-6 border-b border-slate-200 px-5">
            {tabs.map(({ id, label, count, unread, alert }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`lot-detail-tab-${id}`}
                  aria-selected={active}
                  aria-controls={`lot-detail-panel-${id}`}
                  onClick={() => setActiveTab(id)}
                  className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 pt-1.5 text-[13px] font-medium transition-colors cursor-pointer ${
                    active ? "border-current text-[#4f46e5]" : "border-transparent text-slate-500 hover:text-slate-900"
                  }`}
                >
                  {label}
                  {count > 0 && (
                    <span className={`rounded-full px-1.5 py-px text-[11px] font-medium ${
                      unread ? "bg-rose-600 text-white" : active ? "bg-[#eef2ff] text-[#4f46e5]" : "bg-slate-100 text-slate-600"
                    }`}>
                      {count}
                    </span>
                  )}
                  {alert && <span role="img" aria-label={alert} title={alert} className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                </button>
              );
            })}
          </div>
        </header>

        {/* Overview stays mounted on the other tabs, so an unsaved note is not lost. */}
        <div {...tabPanelProps("overview")}>
          <section className="flex flex-col gap-2.5">
            <SectionTitle>Plan</SectionTitle>

            <InfoRow icon={CalendarIcon} label="Arrival date">
              <button
                ref={releaseBoxRef}
                type="button"
                disabled={!canMove}
                onClick={() => setPopoverOpen((prev) => !prev)}
                title={canMove ? "Change the arrival date" : undefined}
                className={canMove
                  ? `${BTN_OUTLINE} h-8.5 rounded-lg px-3 text-[13px]! font-semibold!`
                  : "font-semibold text-slate-900"}
              >
                {formatDate(activeLot.plannedDate)}
                {canMove && <ChevronDown size={14} className="text-slate-400" />}
              </button>
            </InfoRow>

            {!readOnly && queuePosition && queuePosition.total > 1 && onReorderToPosition && (
              <InfoRow icon={ListOrdered} label="Queue position">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canSubmitPosition) onReorderToPosition(activeLot, Number(posInput));
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="number"
                    min={1}
                    max={queuePosition.total}
                    value={posInput}
                    onChange={(e) => setPosDraft({ key: posKey, value: e.target.value })}
                    aria-label="Queue position"
                    className="h-8.5 w-14 rounded-lg border border-slate-200 bg-white px-1.5 text-center text-[13px] font-semibold text-slate-900 focus:border-[#4f46e5] focus:outline-none"
                  />
                  <span className="mr-1.5 text-slate-500">of {queuePosition.total}</span>
                  <button
                    type="submit"
                    disabled={!canSubmitPosition}
                    className="inline-flex h-8.5 items-center rounded-lg bg-[#4f46e5] px-3 text-[12.5px] font-medium text-white transition-colors hover:bg-[#4338ca] disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer disabled:cursor-default"
                  >
                    Move
                  </button>
                  <button
                    type="button"
                    disabled={queuePosition.position === 1}
                    onClick={() => onReorderToPosition(activeLot, 1)}
                    title="Move to top (#1)"
                    className={`${BTN_OUTLINE} h-8.5 rounded-lg px-2.5`}
                  >
                    <ArrowUpToLine size={13} />
                    Top
                  </button>
                </form>
              </InfoRow>
            )}

            {activeLot.nextGate && (
              <InfoRow icon={LogOut} label="Next gate">
                <span className="font-semibold text-slate-900">{activeLot.nextGate}</span>
                <span className="text-slate-500">{formatDate(nextPlanned)}</span>
              </InfoRow>
            )}

            {activeLot.passedGate && (
              <Callout tone="good">
                This lot already passed {activeLot.gate}. It stays on the board for reference; it takes no capacity and cannot be moved.
              </Callout>
            )}
            {/* "late" needs no sentence: the header already shows the days late and a red must out. */}
            {(warning === "order" || warning === "early") && !activeLot.passedGate && (
              <Callout tone={isLate ? "bad" : "warn"}>{WARNING_TEXT[warning]}.</Callout>
            )}
            {activeLot.sourceChanged && (
              <Callout tone="warn">Source arrival changed in Summary Gate after this move was saved.</Callout>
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
          </section>

          {/* A lot that passed the gate takes no capacity there, so its load says nothing. */}
          {!activeLot.passedGate && (
            <section className="flex flex-col gap-2.5">
              <SectionTitle
                aside={
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={onOpenCapacityModal}
                    className="font-medium text-[#4f46e5] hover:underline disabled:text-slate-400 disabled:no-underline cursor-pointer disabled:cursor-default"
                  >
                    Edit capacity
                  </button>
                }
              >
                {activeLot.gate} load on {arrivalDate ? dayjs(arrivalDate).format("DD/MM") : "-"}
              </SectionTitle>

              {!cell ? (
                <div className="text-slate-500">This date is outside the period shown.</div>
              ) : (
                <>
                  <div className={`${STAT_STRIP} ${dayCapacity ? "grid-cols-3" : "grid-cols-1"}`}>
                    <Stat
                      label="This lot"
                      sub={isNeed ? "Not counted" : noLoad ? ZERO_LOAD_TEXT[noLoad].short : undefined}
                    >
                      {isNeed || noLoad
                        ? "0 min"
                        : lotMinutes
                          ? `${lotMinutes < 1 ? lotMinutes.toFixed(2) : Math.round(lotMinutes).toLocaleString()} min`
                          : "-"}
                      {lotPct !== null && (
                        <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-slate-700">
                          +{lotPct}%
                        </span>
                      )}
                    </Stat>
                    {dayCapacity && (["day", "night"] as const).map((shift) => (
                      <Stat key={shift} label={shift === "day" ? "Day shift" : "Night shift"}>
                        <span className={dayCapacity.shifts[shift].open ? "" : "text-slate-400"}>{shiftCapacityText(shift)}</span>
                        {dayCapacity.shifts[shift].open && dayCapacity.shifts[shift].otOn && (
                          <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-amber-800">OT</span>
                        )}
                      </Stat>
                    ))}
                  </div>

                  {shownMcTypes?.map(({ key, label }) => {
                    const info = cell.mcTypeBreakdown?.[key];
                    if (!info) return null;
                    const noCapOver = info.capacityMin === 0 && info.loadMin > 0;
                    const level = noCapOver ? "red" : info.pct !== null ? loadStatus(info.pct) : null;
                    return (
                      <div key={key} className="flex flex-col gap-1.5 px-0.5 pt-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className={ownMcType ? "font-semibold text-slate-900" : "text-slate-500"}>{label}</span>
                          <span className="text-[12px] text-slate-500">
                            {Math.round(info.loadMin).toLocaleString()} /{" "}
                            {info.capacityMin !== null ? Math.round(info.capacityMin).toLocaleString() : "—"} min · {info.lotCount} lots
                            <span
                              className={`ml-2 inline-block min-w-[38px] text-right text-[13px] font-semibold ${
                                level === "red" ? "text-rose-600" : level === "yellow" ? "text-amber-600" : "text-slate-900"
                              }`}
                            >
                              {noCapOver ? "No cap" : info.pct !== null ? `${info.pct}%` : "—"}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${level === "red" ? "bg-rose-500" : level === "yellow" ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${noCapOver ? 100 : Math.min(100, info.pct ?? 0)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}

                  {fixedStatus && (
                    <>
                      <InfoRow icon={Pin} label="Fixed M/C">
                        {fixedStatus.fixedMcNos.map((mcNo) => {
                          const closedMc = fixedExplicit && !fixedStatus.openMcNos.includes(mcNo);
                          return (
                            <span
                              key={mcNo}
                              title={closedMc ? `${mcNo} is not open on this date` : undefined}
                              className={`rounded-full px-2.5 py-1 font-mono text-[12px] font-medium leading-none ${
                                closedMc ? "bg-rose-50 text-rose-700 line-through" : "bg-slate-100 text-slate-800"
                              }`}
                            >
                              {mcNo}
                            </span>
                          );
                        })}
                      </InfoRow>
                      {(fixedClosed || fixedStatus.status === "partial") && (
                        <Callout tone={fixedClosed ? "bad" : "warn"}>{fixedStatus.detail}</Callout>
                      )}
                    </>
                  )}
                </>
              )}
            </section>
          )}

          {noteLotNo && (
            <section>
              <LotNoteBox
                key={noteLotNo}
                lotNo={noteLotNo}
                readOnly={readOnly}
                externalEntry={lotNotes ? (lotNotes[noteLotNo] ?? null) : undefined}
                onNoteChange={onLotNoteChange}
                flat
              />
            </section>
          )}
        </div>

        <div {...tabPanelProps("dues")}>
          {combinedDues.length > 1 && (
            <section className="flex flex-col gap-2.5">
              <SectionTitle aside={`${combinedDues.length} dues`}>Combined in this lot</SectionTitle>
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                {combinedDues.map((entry, idx) => (
                  <div key={entry.dueDate} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <span className="inline-flex items-center gap-2 font-semibold text-slate-900">
                      {formatDate(entry.dueDate)}
                      {idx === 0 && (
                        <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium leading-none text-slate-600">Primary</span>
                      )}
                    </span>
                    <span className="text-[12px] text-slate-500">
                      Arrive {entry.arriveBy ? dayjs(entry.arriveBy).format("DD/MM") : "—"}
                      {entry.mustOut ? ` · Out ${dayjs(entry.mustOut).format("DD/MM")}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-2.5">
            <SectionTitle aside={selectedDueGroup ? `${sameProductDues.length} dues · ${totalProductLots} lots` : undefined}>
              All dues of this product at {activeLot.gate}
            </SectionTitle>
            {!selectedDueGroup ? (
              <div className="text-slate-500">No SO dues for this product at {activeLot.gate}.</div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {sameProductDues.map((group) => {
                    const selected = group.dueDate === selectedDueGroup.dueDate;
                    return (
                      <button
                        key={group.dueDate}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedDueState({ lotId: activeLot.id, dueDate: group.dueDate })}
                        title={`${formatDate(group.dueDate)} · ${group.lotCount} lot(s)${group.isCurrentLotDue ? " (This lot)" : ""}`}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors cursor-pointer ${
                          selected ? "bg-[#4f46e5] text-white" : "bg-slate-100 text-slate-800 hover:bg-slate-200"
                        }`}
                      >
                        {group.isCurrentLotDue && (
                          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${selected ? "bg-current" : "bg-[#4f46e5]"}`} />
                        )}
                        {dayjs(group.dueDate).format("DD/MM")}
                        <span className={selected ? "opacity-80" : "text-slate-500"}>{group.lotCount}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3.5 py-2.5 text-[12px] text-slate-500">
                    <span>Lots due {formatDate(selectedDueGroup.dueDate)}</span>
                    <span>Planned arrival</span>
                  </div>
                  {selectedDueGroup.lots.length === 0 ? (
                    <div className="px-3.5 py-3 text-slate-500">No lot at this due yet.</div>
                  ) : (
                    <div className="p-1.5">
                      {selectedDueGroup.lots.map((item) => (
                        <div
                          key={item.lotNo}
                          className={`flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 ${item.isCurrentLot ? "bg-[#eef2ff]" : ""}`}
                        >
                          <span className="inline-flex items-center gap-2 font-mono text-[13px] font-medium text-slate-900">
                            {item.lotNo}
                            {item.isCurrentLot && <span className="font-Inter text-[11.5px] text-[#4f46e5]">This lot</span>}
                          </span>
                          <span className="text-slate-600">{item.plannedDate ? dayjs(item.plannedDate).format("DD/MM") : "—"}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>

        {!readOnly && (
          <div {...tabPanelProps("updates")} className={activeTab === "updates" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <LotUpdatesTab
              key={sameCardKey(activeLot) ?? activeLot.id}
              isLot={Boolean(noteLotNo)}
              updates={lotUpdates}
              gates={gateNames}
              status={lotStatus}
              statusFailed={lotStatusFailed}
              busy={busy}
              checking={!planUpdatesReady}
              onApply={onApplyUpdates}
            />
          </div>
        )}

        <div {...tabPanelProps("history")}>
          {historyEntries.length === 0 ? (
            <div className="text-slate-500">
              {gateRevision && minShownRevision !== null
                ? minShownRevision < gateRevision.revision
                  ? `No changes in Version ${minShownRevision}–${gateRevision.revision} (Base: ${formatDate(activeLot.baseDate)})`
                  : `No changes in Version ${gateRevision.revision} (Base: ${formatDate(activeLot.baseDate)})`
                : `No changes recorded (Base: ${formatDate(activeLot.baseDate)})`}
            </div>
          ) : (
            <section className="flex flex-col gap-2.5">
              {showHistoryFilter && (
                <div className="mb-0.5 flex gap-1.5">
                  {(
                    [
                      { key: "all", label: "All", count: historyCounts.all },
                      { key: "date", label: "Date", count: historyCounts.date },
                      { key: "reorder", label: "Reorder", count: historyCounts.reorder },
                    ] as const
                  ).map((option) => {
                    const active = historyFilter === option.key;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setHistoryFilterState({ lotId: activeLot.id, filter: option.key });
                          setHistoryExpandedLotId(null);
                        }}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors cursor-pointer ${
                          active ? "bg-[#4f46e5] text-white" : "bg-slate-100 text-slate-800 hover:bg-slate-200"
                        }`}
                      >
                        {option.label}
                        <span className={active ? "opacity-80" : "text-slate-500"}>{option.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}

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
                  <article key={entry.id} className="rounded-xl border border-slate-200 px-3.5 py-3">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#eef2ff] text-[11px] font-semibold text-[#4f46e5]"
                      >
                        {[...actor.name][0]?.toUpperCase()}
                      </span>
                      <span className="truncate font-semibold text-slate-900">{actor.name}</span>
                      {actor.badge && (
                        <span
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-none ${
                            actor.isDraft ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {actor.badge}
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-[12px] text-slate-500">{formattedTime}</span>
                    </div>
                    <div
                      className="mt-2 flex items-center gap-1.5 text-slate-600"
                      title={isReorder ? "Queue position within the same arrival day" : undefined}
                    >
                      {isReorder ? (
                        <>
                          {typeof entry.fromPosition === "number" && (
                            <>
                              <span>#{entry.fromPosition}</span>
                              <ArrowRight size={12} className="shrink-0 text-slate-400" />
                            </>
                          )}
                          <span className="font-semibold text-slate-900">#{entry.toPosition ?? "-"}</span>
                          {entry.toDate && dayjs(entry.toDate).isValid() && (
                            <span className="text-slate-500">on {dayjs(entry.toDate).format("DD/MM/YY")}</span>
                          )}
                        </>
                      ) : (
                        <>
                          <span>{formatDate(entry.fromDate)}</span>
                          <ArrowRight size={12} className="shrink-0 text-slate-400" />
                          <span className="font-semibold text-slate-900">{formatDate(entry.toDate)}</span>
                        </>
                      )}
                      <span
                        className={`ml-auto shrink-0 rounded-md px-1.5 py-1 text-[11.5px] font-semibold leading-none ${
                          isReorder
                            ? "bg-slate-100 text-slate-700"
                            : delta < 0
                              ? "bg-indigo-50 text-indigo-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {isReorder ? "Reorder" : delta < 0 ? `${delta}d` : `+${delta}d`}
                      </span>
                    </div>
                    {customNote && <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600 break-words">{customNote}</p>}
                  </article>
                );
              })}

              {(hiddenHistoryCount > 0 || (historyExpanded && filteredHistoryEntries.length > INITIAL_VISIBLE_HISTORY)) && (
                <button
                  type="button"
                  onClick={() => setHistoryExpandedLotId(historyExpanded ? null : activeLot.id)}
                  className={`${BTN_OUTLINE} h-8.5 rounded-lg px-3`}
                >
                  {historyExpanded
                    ? "Show less"
                    : `Show ${hiddenHistoryCount} more ${hiddenHistoryCount === 1 ? "change" : "changes"}`}
                </button>
              )}
            </section>
          )}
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
