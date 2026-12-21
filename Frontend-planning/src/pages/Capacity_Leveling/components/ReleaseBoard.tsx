import React, { useCallback, useMemo, useRef, useEffect, useState } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Maximize2,
  Minimize2,
  PackagePlus,
  Pencil,
  Redo2,
  Search,
  Undo2,
  X,
} from "lucide-react";
import type {
  BoardShiftAllocation,
  LotItem,
  LotNoteEntry,
  ProcessCategory,
  Shift,
  ShiftNoteEntry,
  DayGateLoad,
  GateInfo,
  GateRevisionInfo,
  LevelingData,
  BoardGateStateFilter,
} from "../types";
import { boardCountLabel, isNeedWipLabel, lotKind, moveWarning } from "../utils/levelingCalculations";
import { mcTypesOf } from "../utils/mcTypes";
import { exportGateBoardExcel } from "../utils/exportGateBoardExcel";
import { shiftNoteKey } from "../hooks/api";
import { useDragAutoScroll } from "../hooks/useDragAutoScroll";
import {
  indexGatePeerActivities,
  type LivePeerActivity,
} from "../utils/editingPresence";
import { ShiftBoardView } from "./ShiftBoardView";
import { ExcludedNeedWipPopover } from "./ExcludedNeedWipPopover";
import type { ExcludedNeedWipItem } from "../types";

export interface BoardJumpTarget {
  gate: string;
  lotId: string;
  searchText: string;
  gateStateFilter?: BoardGateStateFilter;
  product: string;
  date: string | null;
  isPast: boolean;
  nonce: number;
}

interface ReleaseBoardProps {
  readOnly?: boolean;
  category?: ProcessCategory;
  gateRevision?: GateRevisionInfo | null;
  data: LevelingData;
  gates: GateInfo[];
  /** The board shows the cards of one gate; a move changes that gate only */
  boardGate: string;
  onBoardGateChange: (gate: string) => void;
  /** Gates with unsaved changes (shown as a dot on the gate tab). */
  dirtyGates?: ReadonlySet<string>;
  /** Cards of this gate inside the visible date range */
  lots: LotItem[];
  /** Unfinished cards of this gate planned before today (expandable via the left Past rail). */
  pastLots?: LotItem[];
  shiftAllocations: ReadonlyMap<string, BoardShiftAllocation>;
  /** Cards of this gate planned after the visible date range */
  beyondRangeCount: number;
  pastArrivalCount: number;
  gridData: DayGateLoad[];
  today: string;
  plannedIndex: Map<string, string>;
  selectedLot: LotItem | null;
  onSelectLot: (lot: LotItem) => void;
  selectedLotIds: ReadonlySet<string>;
  onSelectionChange: (ids: string[]) => void;
  /** Adds or removes one card from the batch selection; must be stable for memoized cards. */
  onToggleSelection: (id: string) => void;
  onMoveLots: (lots: LotItem[], targetDate: string) => void;
  onReorderLots: (movingIds: string[], targetId: string, position: "before" | "after") => void;
  onMoveToShift?: (movingIds: string[], targetDate: string, targetShift: Shift) => void;
  dayPositions?: ReadonlyMap<string, { position: number; total: number }>;
  draggedLot: LotItem | null;
  onDragStart: (lot: LotItem) => void;
  onDragEnd: () => void;
  onHoverTargetDate: (targetDate: string | null) => void;
  hoverTargetDate: string | null;
  activeMovingLots: LotItem[];
  activePreviewTargetDate: string | null;
  focusedDate?: string | null;
  newLotKeys?: ReadonlySet<string>;
  lotNotes?: Readonly<Record<string, LotNoteEntry>>;
  shiftNotes?: Readonly<Record<string, ShiftNoteEntry>>;
  onShiftNoteChange?: (gate: string, date: string, shift: Shift, entry: ShiftNoteEntry | null) => void;
  isDraftModified?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  onUndo?: () => void;
  onRedo?: () => void;
  editingPresence?: React.ReactNode;
  peerActivities?: readonly LivePeerActivity[];
  currentUsername?: string;
  onFocusedLotItemChange?: (lot: LotItem | null) => void;
  onReorderHoverChange?: (target: { lot: LotItem; position: "before" | "after" } | null) => void;
  excludedNeedWips?: readonly ExcludedNeedWipItem[];
  excludedBusy?: boolean;
  onRequestExcludeNeedWip?: (lot: LotItem) => void;
  onRestoreExcludedNeedWip?: (item: ExcludedNeedWipItem) => void;
  onRestoreAllExcludedNeedWips?: (gate: string) => void;
  removedWipLotKeys?: ReadonlySet<string>;
  onOpenRemovedWipNotice?: (lot: LotItem) => void;
  pendingLots?: Readonly<Record<string, string | null>>;
  jumpTarget?: BoardJumpTarget | null;
}

const ReleaseBoardView: React.FC<ReleaseBoardProps> = ({
  category,
  gateRevision = null,
  data,
  gates,
  boardGate,
  onBoardGateChange,
  dirtyGates,
  lots,
  pastLots = [],
  shiftAllocations,
  beyondRangeCount,
  pastArrivalCount,
  gridData,
  today,
  plannedIndex,
  selectedLot,
  onSelectLot,
  selectedLotIds,
  onSelectionChange,
  onToggleSelection,
  onMoveLots,
  onReorderLots,
  onMoveToShift,
  dayPositions,
  draggedLot,
  onDragStart,
  onDragEnd,
  onHoverTargetDate,
  hoverTargetDate,
  activeMovingLots,
  activePreviewTargetDate,
  focusedDate = null,
  newLotKeys,
  lotNotes,
  shiftNotes,
  onShiftNoteChange,
  readOnly = false,
  isDraftModified = false,
  canUndo = false,
  canRedo = false,
  undoLabel = null,
  redoLabel = null,
  onUndo,
  onRedo,
  editingPresence,
  peerActivities,
  currentUsername,
  onFocusedLotItemChange,
  onReorderHoverChange,
  excludedNeedWips,
  excludedBusy = false,
  onRequestExcludeNeedWip,
  onRestoreExcludedNeedWip,
  onRestoreAllExcludedNeedWips,
  removedWipLotKeys,
  onOpenRemovedWipNotice,
  pendingLots,
  jumpTarget = null,
}) => {
  const excludedForGate = useMemo(
    () => (excludedNeedWips ?? []).filter((item) => item.gate === boardGate),
    [excludedNeedWips, boardGate]
  );

  const orderedGates = useMemo(() => {
    const order = [
      "FVAC", "FADL", "FIN",
      "AT-FVAC", "AT-FADL", "AT-FIN",
      "NON-FADL", "NON-FBLK", "NON-FIN",
      "MMOT", "MBLK", "MFIN",
    ];
    const rank = new Map(order.map((g, idx) => [g, idx]));
    return [...gates].sort(
      (a, b) => (rank.get(a.gate) ?? order.length) - (rank.get(b.gate) ?? order.length)
    );
  }, [gates]);

  const gateGroupKey = (name: string) =>
    name.startsWith("AT-")
      ? "AUTO"
      : name.startsWith("NON-")
      ? "NON"
      : name.startsWith("M")
      ? "SMT"
      : "GEN";
  // Cards whose lot already passed this gate (saved gates only) stay on the board, marked as passed;
  // they take no capacity and cannot be moved, reordered or selected.
  const activeLots = useMemo(() => lots.filter((lot) => !lot.passedGate), [lots]);
  const passedCount = lots.length - activeLots.length;
  const [searchQuery, setSearchQuery] = useState("");
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const searchDropdownRef = useRef<HTMLDivElement>(null);
  const [gateStateFilter, setGateStateFilter] = useState<BoardGateStateFilter>("ALL");
  const [shiftFilter, setShiftFilter] = useState<"ALL" | BoardShiftAllocation["status"]>("ALL");
  const [mcTypeFilter, setMcTypeFilter] = useState<string>("ALL");
  const [fixedMcOnlyFilter, setFixedMcOnlyFilter] = useState(false);
  const [notesOnlyFilter, setNotesOnlyFilter] = useState(false);
  const [tf2OnlyFilter, setTf2OnlyFilter] = useState(false);
  const [atTf2OnlyFilter, setAtTf2OnlyFilter] = useState(false);
  const [pendingOnlyFilter, setPendingOnlyFilter] = useState(false);
  const [removedOnlyFilter, setRemovedOnlyFilter] = useState(false);
  const [newOnlyFilter, setNewOnlyFilter] = useState(false);
  const [showPastDays, setShowPastDays] = useState(false);

  const boardMcTypes = useMemo(() => mcTypesOf(boardGate), [boardGate]);

  useEffect(() => {
    setShowPastDays(false);
    setMcTypeFilter("ALL");
    setFixedMcOnlyFilter(false);
  }, [boardGate]);

  const fixedMcInGateCount = useMemo(
    () => lots.filter((lot) => !lot.passedGate && Boolean(lot.fixedMcNos?.length)).length,
    [lots]
  );

  const tf2InGateCount = useMemo(
    () => lots.filter((lot) => lot.hasTf2 === true).length,
    [lots]
  );

  const atTf2InGateCount = useMemo(
    () => lots.filter((lot) => lot.hasAtTf2 === true).length,
    [lots]
  );

  const boardGateGroup = gateGroupKey(boardGate);
  const showTf2Filter = boardGateGroup !== "AUTO" || tf2InGateCount > 0;
  const showAtTf2Filter = boardGateGroup === "AUTO" || atTf2InGateCount > 0;
  const effectiveTf2OnlyFilter = showTf2Filter && tf2OnlyFilter;
  const effectiveAtTf2OnlyFilter = showAtTf2Filter && atTf2OnlyFilter;

  useEffect(() => {
    if (!showTf2Filter && tf2OnlyFilter) setTf2OnlyFilter(false);
  }, [showTf2Filter, tf2OnlyFilter]);

  useEffect(() => {
    if (!showAtTf2Filter && atTf2OnlyFilter) setAtTf2OnlyFilter(false);
  }, [showAtTf2Filter, atTf2OnlyFilter]);

  const isPendingLot = useCallback(
    (lot: LotItem) =>
      !lot.passedGate &&
      lotKind(lot) === "lot" &&
      Boolean(pendingLots && Object.prototype.hasOwnProperty.call(pendingLots, lot.label.trim())),
    [pendingLots]
  );

  const pendingInGateCount = useMemo(
    () => lots.filter(isPendingLot).length + pastLots.filter(isPendingLot).length,
    [lots, pastLots, isPendingLot]
  );

  const isRemovedWipLot = useCallback(
    (lot: LotItem) =>
      !lot.passedGate &&
      lotKind(lot) === "lot" &&
      Boolean(removedWipLotKeys?.has(`${lot.gate}|${lot.label.trim()}`)),
    [removedWipLotKeys]
  );

  const removedInGateCount = useMemo(
    () => lots.filter(isRemovedWipLot).length + pastLots.filter(isRemovedWipLot).length,
    [lots, pastLots, isRemovedWipLot]
  );

  const hasLotNote = useCallback(
    (lot: LotItem) => lotKind(lot) === "lot" && Boolean(lotNotes?.[lot.label.trim()]),
    [lotNotes]
  );

  const dayHasShiftNote = useCallback(
    (date: string) => {
      if (!shiftNotes) return false;
      const hasDay = Boolean(shiftNotes[shiftNoteKey(boardGate, date, "day")]);
      const hasNight = Boolean(shiftNotes[shiftNoteKey(boardGate, date, "night")]);
      if (shiftFilter === "day") return hasDay;
      if (shiftFilter === "night") return hasNight;
      if (shiftFilter === "ALL") return hasDay || hasNight;
      return false;
    },
    [shiftNotes, boardGate, shiftFilter]
  );

  const isNewLot = useCallback(
    (lot: LotItem) =>
      Boolean(
        newLotKeys &&
        newLotKeys.size > 0 &&
        (newLotKeys.has(`${lot.gate}|${lot.label.trim()}|${lot.baseDate}`) ||
          lot.allocations?.some(
            (row) =>
              row.lot_no?.trim() &&
              newLotKeys.has(`${row.gate_name}|${row.lot_no.trim()}|${row.arrive_by}`)
          ))
      ),
    [newLotKeys]
  );

  const hasNewLots = Boolean(newLotKeys && newLotKeys.size > 0);
  const newLotsInGateCount = useMemo(
    () => (hasNewLots ? lots.filter(isNewLot).length : 0),
    [hasNewLots, lots, isNewLot]
  );

  useEffect(() => {
    if (!hasNewLots) setNewOnlyFilter(false);
  }, [hasNewLots]);

  useEffect(() => {
    if (!searchDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (searchDropdownRef.current && !searchDropdownRef.current.contains(e.target as Node)) {
        setSearchDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSearchDropdownOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [searchDropdownOpen]);

  const searchOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const productCounts = new Map<string, number>();
    for (const lot of lots) {
      if (!lot.product) continue;
      productCounts.set(lot.product, (productCounts.get(lot.product) ?? 0) + 1);
    }
    const products = [...productCounts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .filter(([prd]) => !q || prd.toLowerCase().includes(q))
      .map(([product, count]) => ({ product, count }));

    const matchingLots = q
      ? lots.filter((lot) => {
          const isNeedWip =
            lotKind(lot) === "need" ||
            isNeedWipLabel(lot.label);
          return !isNeedWip && (lot.label || "").toLowerCase().includes(q);
        })
      : [];

    return { products, matchingLots };
  }, [lots, searchQuery]);

  const filteredLots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return lots.filter((lot) => {
      if (q) {
        const matchLotNo = (lot.label || "").toLowerCase().includes(q);
        const matchProduct = (lot.product || "").toLowerCase().includes(q);
        const matchItem = lot.item ? lot.item.toLowerCase().includes(q) : false;
        if (!matchLotNo && !matchProduct && !matchItem) return false;
      }

      // A passed card keeps its saved gate state, so the other status filters leave it out explicitly.
      if (gateStateFilter === "passed") {
        if (!lot.passedGate) return false;
      } else if (gateStateFilter !== "ALL" && lot.passedGate) {
        return false;
      }
      if (gateStateFilter === "in_gate" && lot.gateState !== "in_gate") {
        return false;
      }
      if (gateStateFilter === "coming" && lot.gateState !== "coming") {
        return false;
      }
      if (gateStateFilter === "need_wip") {
        const isNeed =
          lot.gateState === "need_wip" ||
          isNeedWipLabel(lot.label) ||
          lotKind(lot) === "need";
        if (!isNeed) return false;
      }

      if (shiftFilter !== "ALL") {
        const shiftStatus = shiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status ?? "none";
        if (shiftStatus !== shiftFilter) return false;
      }

      if (boardMcTypes && mcTypeFilter !== "ALL") {
        if (mcTypeFilter === "UNASSIGNED") {
          if (lot.mcType) return false;
        } else if (lot.mcType !== mcTypeFilter) {
          return false;
        }
      }

      if (fixedMcOnlyFilter && !lot.fixedMcNos?.length) {
        return false;
      }

      if (notesOnlyFilter && !hasLotNote(lot)) {
        return false;
      }

      if (effectiveTf2OnlyFilter || effectiveAtTf2OnlyFilter) {
        const matchesTf2 = effectiveTf2OnlyFilter && lot.hasTf2 === true;
        const matchesAtTf2 = effectiveAtTf2OnlyFilter && lot.hasAtTf2 === true;
        if (!matchesTf2 && !matchesAtTf2) {
          return false;
        }
      }

      if (pendingOnlyFilter && !isPendingLot(lot)) {
        return false;
      }

      if (removedOnlyFilter && !isRemovedWipLot(lot)) {
        return false;
      }

      if (newOnlyFilter && !isNewLot(lot)) {
        return false;
      }

      return true;
    });
  }, [lots, searchQuery, gateStateFilter, shiftFilter, shiftAllocations, boardMcTypes, mcTypeFilter, fixedMcOnlyFilter, notesOnlyFilter, hasLotNote, effectiveTf2OnlyFilter, effectiveAtTf2OnlyFilter, pendingOnlyFilter, isPendingLot, removedOnlyFilter, isRemovedWipLot, newOnlyFilter, isNewLot]);

  const filteredPastLots = useMemo(() => {
    if (pastLots.length === 0) return [];
    const q = searchQuery.trim().toLowerCase();
    return pastLots.filter((lot) => {
      if (q) {
        const matchLotNo = (lot.label || "").toLowerCase().includes(q);
        const matchProduct = (lot.product || "").toLowerCase().includes(q);
        const matchItem = lot.item ? lot.item.toLowerCase().includes(q) : false;
        if (!matchLotNo && !matchProduct && !matchItem) return false;
      }
      if (gateStateFilter === "passed") return false;
      if (gateStateFilter === "in_gate" && lot.gateState !== "in_gate") return false;
      if (gateStateFilter === "coming" && lot.gateState !== "coming") return false;
      if (gateStateFilter === "need_wip") {
        const isNeed =
          lot.gateState === "need_wip" ||
          isNeedWipLabel(lot.label) ||
          lotKind(lot) === "need";
        if (!isNeed) return false;
      }
      if (boardMcTypes && mcTypeFilter !== "ALL") {
        if (mcTypeFilter === "UNASSIGNED") {
          if (lot.mcType) return false;
        } else if (lot.mcType !== mcTypeFilter) {
          return false;
        }
      }
      if (fixedMcOnlyFilter && !lot.fixedMcNos?.length) return false;
      if (notesOnlyFilter && !hasLotNote(lot)) return false;
      if (effectiveTf2OnlyFilter || effectiveAtTf2OnlyFilter) {
        const matchesTf2 = effectiveTf2OnlyFilter && lot.hasTf2 === true;
        const matchesAtTf2 = effectiveAtTf2OnlyFilter && lot.hasAtTf2 === true;
        if (!matchesTf2 && !matchesAtTf2) return false;
      }
      if (pendingOnlyFilter && !isPendingLot(lot)) return false;
      if (removedOnlyFilter && !isRemovedWipLot(lot)) return false;
      if (newOnlyFilter && !isNewLot(lot)) return false;
      return true;
    });
  }, [pastLots, searchQuery, gateStateFilter, boardMcTypes, mcTypeFilter, fixedMcOnlyFilter, notesOnlyFilter, hasLotNote, effectiveTf2OnlyFilter, effectiveAtTf2OnlyFilter, pendingOnlyFilter, isPendingLot, removedOnlyFilter, isRemovedWipLot, newOnlyFilter, isNewLot]);

  useEffect(() => {
    if (filteredPastLots.length === 0) setShowPastDays(false);
    else if (removedOnlyFilter || pendingOnlyFilter) setShowPastDays(true);
  }, [filteredPastLots.length, removedOnlyFilter, pendingOnlyFilter]);

  const isFiltered = searchQuery.trim() !== "" || gateStateFilter !== "ALL" || shiftFilter !== "ALL" || (Boolean(boardMcTypes) && mcTypeFilter !== "ALL") || fixedMcOnlyFilter || notesOnlyFilter || effectiveTf2OnlyFilter || effectiveAtTf2OnlyFilter || pendingOnlyFilter || removedOnlyFilter || newOnlyFilter;
  const clearAllFilters = useCallback(() => {
    setSearchQuery("");
    setGateStateFilter("ALL");
    setShiftFilter("ALL");
    setMcTypeFilter("ALL");
    setFixedMcOnlyFilter(false);
    setNotesOnlyFilter(false);
    setTf2OnlyFilter(false);
    setAtTf2OnlyFilter(false);
    setPendingOnlyFilter(false);
    setRemovedOnlyFilter(false);
    setNewOnlyFilter(false);
  }, []);
  const boardRootRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  useDragAutoScroll(scrollContainerRef, Boolean(draggedLot) && !readOnly);
  const [isEditMode, setIsEditMode] = useState(false);
  const [hasFocusedLot, setHasFocusedLot] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [batchTargetDate, setBatchTargetDate] = useState("");
  const [dateDropdownOpen, setDateDropdownOpen] = useState(false);
  const dateDropdownRef = useRef<HTMLDivElement>(null);

  const exitEditMode = useCallback(() => {
    onSelectionChange([]);
    setBatchTargetDate("");
    setDateDropdownOpen(false);
    setIsEditMode(false);
  }, [onSelectionChange]);

  useEffect(() => {
    if (!isEditMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dateDropdownOpen && !searchDropdownOpen) {
        exitEditMode();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isEditMode, dateDropdownOpen, searchDropdownOpen, exitEditMode]);

  useEffect(() => {
    if (!isFullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !searchDropdownOpen && !isEditMode) setIsFullscreen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isFullscreen, searchDropdownOpen, isEditMode]);

  useEffect(() => {
    if (!dateDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (dateDropdownRef.current && !dateDropdownRef.current.contains(e.target as Node)) {
        setDateDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDateDropdownOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [dateDropdownOpen]);

  const [reorderTarget, setReorderTarget] = useState<{
    lotId: string;
    position: "before" | "after";
  } | null>(null);
  const [shiftDropTarget, setShiftDropTarget] = useState<{
    date: string;
    shift: Shift;
  } | null>(null);

  const peerIndex = useMemo(
    () => indexGatePeerActivities(peerActivities ?? [], boardGate, currentUsername),
    [peerActivities, boardGate, currentUsername]
  );

  useEffect(() => {
    if (!onReorderHoverChange) return;
    if (!reorderTarget) {
      onReorderHoverChange(null);
      return;
    }
    const targetLot = filteredLots.find((lot) => lot.id === reorderTarget.lotId) ?? null;
    onReorderHoverChange(targetLot ? { lot: targetLot, position: reorderTarget.position } : null);
  }, [reorderTarget, filteredLots, onReorderHoverChange]);
  useEffect(() => () => onReorderHoverChange?.(null), [onReorderHoverChange]);

  // Scroll the day column into view when a cell/day is clicked in Gate Load by Day
  useEffect(() => {
    if (!focusedDate || !scrollContainerRef.current) return;
    const colEl = scrollContainerRef.current.querySelector<HTMLElement>(
      `[data-day-col="${focusedDate}"]`
    );
    if (colEl) {
      colEl.scrollIntoView({
        behavior: "smooth",
        inline: "center",
        block: "nearest",
      });
    }
  }, [focusedDate]);

  // Jump directly to a specific lot card (e.g., from Removed from WIP or Removed Need WIP link)
  useEffect(() => {
    if (!jumpTarget || jumpTarget.gate !== boardGate) return;
    setGateStateFilter(jumpTarget.gateStateFilter ?? "ALL");
    setShiftFilter("ALL");
    setMcTypeFilter("ALL");
    setFixedMcOnlyFilter(false);
    setNotesOnlyFilter(false);
    setTf2OnlyFilter(false);
    setAtTf2OnlyFilter(false);
    setPendingOnlyFilter(false);
    setRemovedOnlyFilter(false);
    setNewOnlyFilter(false);
    setSearchQuery(jumpTarget.searchText);
    setSearchDropdownOpen(false);
    if (jumpTarget.isPast) {
      setShowPastDays(true);
    }
    boardRootRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    const timer = window.setTimeout(() => {
      const scroller = scrollContainerRef.current;
      const container = boardRootRef.current;
      if (!container) return;
      const escapedId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(jumpTarget.lotId)
          : jumpTarget.lotId.replace(/"/g, '\\"');
      const cardEl = container.querySelector<HTMLElement>(`[data-lot-id="${escapedId}"]`);
      const colEl =
        (cardEl?.closest<HTMLElement>("[data-day-col]") ?? null) ||
        (jumpTarget.date && scroller
          ? scroller.querySelector<HTMLElement>(`[data-day-col="${jumpTarget.date}"]`)
          : null);
      if (colEl && scroller) {
        const scrollerRect = scroller.getBoundingClientRect();
        const colRect = colEl.getBoundingClientRect();
        const targetLeft =
          scroller.scrollLeft + (colRect.left - scrollerRect.left) - (scrollerRect.width - colRect.width) / 2;
        scroller.scrollTo({ left: Math.max(0, targetLeft), behavior: "smooth" });
      }
      if (cardEl) {
        const dayBody = cardEl.closest<HTMLElement>("[data-day-scroll-body]");
        if (dayBody) {
          const bodyRect = dayBody.getBoundingClientRect();
          const cardRect = cardEl.getBoundingClientRect();
          const targetTop =
            dayBody.scrollTop + (cardRect.top - bodyRect.top) - (bodyRect.height - cardRect.height) / 2;
          dayBody.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
        }
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [jumpTarget, boardGate]);

  const visibleDays = useMemo(() => gridData.filter((day) => day.date >= today), [gridData, today]);

  const noteItemsCount = useMemo(() => {
    const lotCount = lots.filter(hasLotNote).length;
    let shiftCount = 0;
    if (shiftNotes) {
      for (const day of visibleDays) {
        if (shiftNotes[shiftNoteKey(boardGate, day.date, "day")]) shiftCount++;
        if (shiftNotes[shiftNoteKey(boardGate, day.date, "night")]) shiftCount++;
      }
    }
    return lotCount + shiftCount;
  }, [lots, hasLotNote, shiftNotes, visibleDays, boardGate]);

  // Days on which this gate is open; a card cannot be planned on a closed day.
  const planningDays = useMemo(
    () => gridData.filter((d) => d.date >= today && !d.gates[boardGate]?.off),
    [gridData, today, boardGate]
  );

  // Columns shown on the board: always hide holidays / off days (unless lots or shift notes exist on them);
  // when Notes filter is active, show only days that have a shift note or at least one matching lot with a note.
  const boardDays = useMemo(() => {
    const plannedDates = new Set(filteredLots.map((lot) => lot.plannedDate));
    return visibleDays.filter((col) => {
      const hasNoteOnDay = dayHasShiftNote(col.date);
      if (notesOnlyFilter) {
        return plannedDates.has(col.date) || hasNoteOnDay;
      }
      if (removedOnlyFilter) {
        return plannedDates.has(col.date);
      }
      return !col.gates[boardGate]?.off || plannedDates.has(col.date) || hasNoteOnDay;
    });
  }, [visibleDays, boardGate, filteredLots, notesOnlyFilter, removedOnlyFilter, dayHasShiftNote]);

  // Past-day columns (only dates before today that still have unfinished lots), synthesized if outside gridData.
  const pastBoardDays = useMemo<DayGateLoad[]>(() => {
    if (filteredPastLots.length === 0) return [];
    const gridByDate = new Map(gridData.map((day) => [day.date, day]));
    const byDate = new Map<string, LotItem[]>();
    for (const lot of filteredPastLots) {
      const list = byDate.get(lot.plannedDate);
      if (list) list.push(lot);
      else byDate.set(lot.plannedDate, [lot]);
    }
    return [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, dateLots]) => {
        const existing = gridByDate.get(date);
        if (existing) return existing;
        const d = dayjs(date);
        const loadMin = dateLots.reduce(
          (sum, lot) => sum + (lotKind(lot) === "lot" ? (lot.loadMin ?? 0) : 0),
          0
        );
        const lotCount = dateLots.filter((lot) => lotKind(lot) === "lot").length;
        const needCount = dateLots.filter((lot) => lotKind(lot) === "need").length;
        const unidentifiedCount = dateLots.length - lotCount - needCount;
        const totalPcs = dateLots.reduce((sum, lot) => sum + (lot.qty ?? 0), 0);
        const totalSheets = dateLots.reduce((sum, lot) => sum + (lot.sheets ?? 0), 0);
        return {
          date,
          dayLabel: d.format("ddd"),
          displayDate: d.format("DD/MM"),
          isToday: false,
          isOff: false,
          gates: {
            [boardGate]: {
              loadMin,
              capacityMin: null,
              pct: 0,
              configured: false,
              off: false,
              hasOt: false,
              lotCount,
              needCount,
              unidentifiedCount,
              totalPcs,
              totalSheets,
              missingPlanning: 0,
              shiftLoadMin: { day: loadMin, night: 0 },
            },
          },
          gateStatusDots: {},
        };
      });
  }, [filteredPastLots, gridData, boardGate]);

  const canShowPastRail = pastBoardDays.length > 0;
  const displayedBoardDays = useMemo(
    () => (canShowPastRail && showPastDays ? [...pastBoardDays, ...boardDays] : boardDays),
    [canShowPastRail, showPastDays, pastBoardDays, boardDays]
  );

  // Cards per day, built once instead of filtering every column on each render. The Excel export
  // lists work still to do, so it gets the same map without passed cards.
  const { lotsByDate, activeLotsByDate } = useMemo(() => {
    const all = new Map<string, LotItem[]>();
    const active = new Map<string, LotItem[]>();
    const add = (byDate: Map<string, LotItem[]>, lot: LotItem) => {
      const list = byDate.get(lot.plannedDate);
      if (list) list.push(lot);
      else byDate.set(lot.plannedDate, [lot]);
    };
    for (const lot of filteredLots) {
      add(all, lot);
      if (!lot.passedGate) add(active, lot);
    }
    if (canShowPastRail && showPastDays) {
      for (const lot of filteredPastLots) {
        add(all, lot);
        if (!lot.passedGate) add(active, lot);
      }
    }
    return { lotsByDate: all, activeLotsByDate: active };
  }, [filteredLots, canShowPastRail, showPastDays, filteredPastLots]);

  const warnings = useMemo(
    () =>
      new Map(
        [...filteredLots, ...(canShowPastRail && showPastDays ? filteredPastLots : [])].map((lot) => [
          lot.id,
          moveWarning(lot, lot.plannedDate, plannedIndex, data),
        ])
      ),
    [filteredLots, canShowPastRail, showPastDays, filteredPastLots, plannedIndex, data]
  );
  // Days on which a moving card would finish after must-out or overlap another gate.
  const afterMustStartDates = useMemo(
    () =>
      new Set(
        activeMovingLots.length
          ? boardDays
              .filter((col) =>
                activeMovingLots.some((lot) =>
                  ["late", "order"].includes(moveWarning(lot, col.date, plannedIndex, data))
                )
              )
              .map((col) => col.date)
          : []
      ),
    [activeMovingLots, boardDays, plannedIndex, data]
  );

  const selectedLots = useMemo(
    () =>
      [...filteredLots, ...(canShowPastRail && showPastDays ? filteredPastLots : [])].filter((lot) =>
        selectedLotIds.has(lot.id)
      ),
    [filteredLots, canShowPastRail, showPastDays, filteredPastLots, selectedLotIds]
  );
  const movingIds = useMemo(() => new Set(activeMovingLots.map((lot) => lot.id)), [activeMovingLots]);
  const planningDates = useMemo(() => new Set(planningDays.map((day) => day.date)), [planningDays]);
  const selectableLots = useMemo(
    () =>
      [...filteredLots, ...(canShowPastRail && showPastDays ? filteredPastLots : [])].filter(
        (lot) => !lot.passedGate
      ),
    [filteredLots, canShowPastRail, showPastDays, filteredPastLots]
  );
  const currentTargetDate = hoverTargetDate || activePreviewTargetDate;

  const scrollBoard = (dir: "left" | "right") => {
    if (!scrollContainerRef.current) return;
    const offset = dir === "left" ? -420 : 420;
    scrollContainerRef.current.scrollBy({ left: offset, behavior: "smooth" });
  };

  const handleExportExcel = useCallback(async () => {
    if (exporting) return;
    if (boardDays.length === 0) {
      toast("No board data to export");
      return;
    }
    setExporting(true);
    try {
      await exportGateBoardExcel({
        boardGate,
        category,
        gateRevision,
        isDraftModified,
        data,
        boardDays,
        lotsByDate: activeLotsByDate,
        shiftAllocations,
        warnings,
        dayPositions,
        lotNotes,
        shiftNotes,
        newLotKeys,
        filters: {
          searchQuery,
          gateStateFilter,
          shiftFilter,
          notesOnlyFilter,
          newOnlyFilter,
        },
      });
    } catch {
      toast.error("Export failed — please try again");
    } finally {
      setExporting(false);
    }
  }, [
    exporting,
    boardDays,
    boardGate,
    category,
    gateRevision,
    isDraftModified,
    data,
    activeLotsByDate,
    shiftAllocations,
    warnings,
    dayPositions,
    lotNotes,
    shiftNotes,
    newLotKeys,
    searchQuery,
    gateStateFilter,
    shiftFilter,
    notesOnlyFilter,
    newOnlyFilter,
  ]);

  const handleCardDragStart = useCallback(
    (e: React.DragEvent<HTMLElement>, lot: LotItem) => {
      if (readOnly || lot.passedGate) {
        e.preventDefault();
        return;
      }
      e.dataTransfer.setData("text/plain", lot.id);
      e.dataTransfer.effectAllowed = "move";

      const dragCount = selectedLotIds.has(lot.id) ? selectedLots.length : 1;
      if (dragCount > 1 && typeof document !== "undefined") {
        const wrapper = document.createElement("div");
        wrapper.style.position = "fixed";
        wrapper.style.top = "-9999px";
        wrapper.style.left = "-9999px";
        wrapper.style.padding = "12px";
        wrapper.style.pointerEvents = "none";

        const card = document.createElement("div");
        card.style.position = "relative";
        card.style.display = "flex";
        card.style.alignItems = "center";
        card.style.justifyContent = "space-between";
        card.style.gap = "10px";
        card.style.minWidth = "190px";
        card.style.maxWidth = "240px";
        card.style.padding = "6px 10px";
        card.style.borderRadius = "8px";
        card.style.border = "1.5px solid #4f46e5";
        card.style.background = "#eef2ff";
        card.style.color = "#0f172a";
        card.style.fontFamily = "system-ui, -apple-system, sans-serif";
        card.style.fontSize = "11.5px";
        card.style.fontWeight = "600";
        card.style.boxShadow = "0 6px 16px rgba(79, 70, 229, 0.22)";

        const prdSpan = document.createElement("span");
        prdSpan.textContent = lot.product;
        prdSpan.style.overflow = "hidden";
        prdSpan.style.textOverflow = "ellipsis";
        prdSpan.style.whiteSpace = "nowrap";

        const lotSpan = document.createElement("span");
        lotSpan.textContent = lot.label;
        lotSpan.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, monospace";
        lotSpan.style.fontSize = "10.5px";
        lotSpan.style.color = "#475569";
        lotSpan.style.flexShrink = "0";

        const badge = document.createElement("div");
        badge.textContent = String(dragCount);
        badge.style.position = "absolute";
        badge.style.top = "-10px";
        badge.style.right = "-10px";
        badge.style.minWidth = "22px";
        badge.style.height = "22px";
        badge.style.padding = "0 6px";
        badge.style.borderRadius = "9999px";
        badge.style.background = "#4f46e5";
        badge.style.color = "#ffffff";
        badge.style.fontSize = "11px";
        badge.style.fontWeight = "700";
        badge.style.display = "flex";
        badge.style.alignItems = "center";
        badge.style.justifyContent = "center";
        badge.style.border = "2px solid #ffffff";
        badge.style.boxShadow = "0 2px 6px rgba(79, 70, 229, 0.45)";

        card.appendChild(prdSpan);
        card.appendChild(lotSpan);
        card.appendChild(badge);
        wrapper.appendChild(card);
        document.body.appendChild(wrapper);

        e.dataTransfer.setDragImage(wrapper, 28, 24);
        requestAnimationFrame(() => wrapper.remove());
      }

      onDragStart(lot);
    },
    [readOnly, onDragStart, selectedLotIds, selectedLots.length]
  );

  const handleCardDragEnd = useCallback(() => {
    setReorderTarget(null);
    setShiftDropTarget(null);
    onDragEnd();
    onHoverTargetDate(null);
  }, [onDragEnd, onHoverTargetDate]);

  const getSameDayMovingLots = (target: LotItem) => {
    if (!draggedLot) return [];
    const moving = selectedLotIds.has(draggedLot.id) ? selectedLots : [draggedLot];
    return moving.length > 0 && moving.every((lot) => lot.gate === target.gate && lot.plannedDate === target.plannedDate)
      ? moving
      : [];
  };

  const getSameDayShiftMovingLots = (dayDate: string) => {
    if (!draggedLot || readOnly) return [];
    const moving = selectedLotIds.has(draggedLot.id) ? selectedLots : [draggedLot];
    return moving.length > 0 &&
      moving.every(
        (lot) =>
          lot.gate === boardGate &&
          lot.plannedDate === dayDate &&
          !lot.passedGate
      )
      ? moving
      : [];
  };

  const getDropPosition = (e: React.DragEvent<HTMLElement>): "before" | "after" => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return e.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
  };

  // A passed card is not a reorder target; the drag falls through to its day column.
  const handleCardDragOver = (e: React.DragEvent<HTMLElement>, target: LotItem) => {
    if (target.passedGate) return;
    const moving = getSameDayMovingLots(target);
    if (!moving.length) return;
    e.preventDefault();
    e.stopPropagation();
    onHoverTargetDate(null);
    setShiftDropTarget(null);
    if (moving.some((lot) => lot.id === target.id)) {
      e.dataTransfer.dropEffect = "none";
      setReorderTarget(null);
      return;
    }
    e.dataTransfer.dropEffect = "move";
    const position = getDropPosition(e);
    setReorderTarget((current) =>
      current?.lotId === target.id && current.position === position ? current : { lotId: target.id, position }
    );
  };

  const handleCardDrop = (e: React.DragEvent<HTMLElement>, target: LotItem) => {
    if (target.passedGate) return;
    const moving = getSameDayMovingLots(target);
    if (!moving.length) return;
    e.preventDefault();
    e.stopPropagation();
    onReorderLots(moving.map((lot) => lot.id), target.id, getDropPosition(e));
    handleCardDragEnd();
  };

  const handleShiftDragOver = (
    e: React.DragEvent<HTMLElement>,
    dayDate: string,
    targetShift: Shift,
    _isShiftOpen: boolean
  ) => {
    if (!onMoveToShift) return;
    const moving = getSameDayShiftMovingLots(dayDate);
    if (!moving.length) return;
    e.preventDefault();
    e.stopPropagation();
    onHoverTargetDate(null);
    setReorderTarget(null);
    e.dataTransfer.dropEffect = "move";
    setShiftDropTarget((current) =>
      current?.date === dayDate && current.shift === targetShift ? current : { date: dayDate, shift: targetShift }
    );
  };

  const handleShiftDrop = (
    e: React.DragEvent<HTMLElement>,
    dayDate: string,
    targetShift: Shift,
    _isShiftOpen: boolean
  ) => {
    if (!onMoveToShift) return;
    const moving = getSameDayShiftMovingLots(dayDate);
    if (!moving.length) return;
    e.preventDefault();
    e.stopPropagation();
    onMoveToShift(moving.map((lot) => lot.id), dayDate, targetShift);
    handleCardDragEnd();
  };

  const renderReorderIndicator = (lot: LotItem) =>
    reorderTarget?.lotId === lot.id ? (
      <div
        aria-hidden="true"
        data-reorder-position={reorderTarget.position}
        className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full bg-primary ${
          reorderTarget.position === "before" ? "-top-1" : "-bottom-1"
        }`}
      />
    ) : null;

  const handleColDragOver = (e: React.DragEvent<HTMLElement>, dayDate: string) => {
    setReorderTarget(null);
    setShiftDropTarget(null);
    if (!planningDates.has(dayDate)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (hoverTargetDate !== dayDate) {
      onHoverTargetDate(dayDate);
    }
  };

  const handleColDrop = (e: React.DragEvent<HTMLElement>, dayDate: string) => {
    e.preventDefault();
    if (draggedLot && planningDates.has(dayDate)) {
      onMoveLots(selectedLotIds.has(draggedLot.id) ? selectedLots : [draggedLot], dayDate);
    }
    handleCardDragEnd();
  };

  const filterControls = (
    <div className="flex items-center gap-2 min-w-0 flex-wrap sm:flex-nowrap">
      {/* Search Input with Product & Lot Dropdown */}
      <div
        ref={searchDropdownRef}
        className={`relative shrink-0 ${isFullscreen ? "w-44 2xl:w-52" : "w-48 sm:w-56"}`}
      >
        <Search
          size={13}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 text-base-content/40 pointer-events-none"
        />
        <input
          type="text"
          placeholder="Search Product / Lot..."
          value={searchQuery}
          onFocus={() => setSearchDropdownOpen(true)}
          onClick={() => setSearchDropdownOpen(true)}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setSearchDropdownOpen(true);
          }}
          className={`input input-xs input-bordered w-full pl-7 pr-7 rounded-lg h-7 text-xs placeholder:text-base-content/40 ${
            searchQuery
              ? "bg-[#eef2ff] border-indigo-300 text-[#4f46e5] font-semibold focus:bg-base-100 focus:text-base-content"
              : "bg-base-200/40 focus:bg-base-100"
          }`}
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              setSearchDropdownOpen(false);
            }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 z-10 text-base-content/45 hover:text-base-content cursor-pointer"
            title="Clear search"
          >
            <X size={12} />
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setSearchDropdownOpen((prev) => !prev)}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 z-10 text-base-content/40 hover:text-base-content cursor-pointer"
            aria-label="Toggle product and lot list"
          >
            <ChevronDown
              size={12}
              className={`transition-transform ${searchDropdownOpen ? "rotate-180" : ""}`}
            />
          </button>
        )}

        {searchDropdownOpen && (
          <div className="absolute left-0 top-full z-[110] mt-1 w-64 sm:w-72 rounded-xl border border-base-300 bg-base-100 shadow-xl overflow-hidden">
            <ul className="max-h-80 overflow-y-auto py-1 text-xs thin-scrollbar">
              {searchOptions.products.length === 0 &&
              searchOptions.matchingLots.length === 0 ? (
                <li className="px-3 py-3 text-center text-base-content/40">
                  No matching product or lot
                </li>
              ) : (
                <>
                  {searchOptions.products.map(({ product, count }) => {
                    const isActive =
                      searchQuery.trim().toLowerCase() === product.toLowerCase();
                    return (
                      <li key={`prd-${product}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery(product);
                            setSearchDropdownOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-base-200 transition-colors cursor-pointer ${
                            isActive
                              ? "font-bold text-[#4f46e5] bg-[#eef2ff]/60"
                              : "text-base-content font-medium"
                          }`}
                        >
                          <span className="truncate">{product}</span>
                          <span className="inline-flex items-center gap-1 shrink-0">
                            <span className="text-[11px] tabular-nums text-base-content/45">
                              {count}
                            </span>
                            {isActive && (
                              <Check size={13} className="text-[#4f46e5] shrink-0" />
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                  {searchOptions.matchingLots.slice(0, 200).map((lot) => {
                    const isNeedWip =
                      lotKind(lot) === "need" ||
                      isNeedWipLabel(lot.label);
                    if (isNeedWip) return null;
                    const isActive =
                      searchQuery.trim().toLowerCase() === lot.label.toLowerCase();
                    return (
                      <li key={`lot-${lot.id}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery(lot.label);
                            setSearchDropdownOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-base-200 transition-colors cursor-pointer ${
                            isActive
                              ? "font-bold text-[#4f46e5] bg-[#eef2ff]/60"
                              : "text-base-content"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono font-semibold text-[11.5px] tabular-nums shrink-0">
                              {lot.label}
                            </span>
                            <span className="text-[11px] text-base-content/50 truncate">
                              {lot.product}
                            </span>
                          </div>
                          {isActive && (
                            <Check size={13} className="text-[#4f46e5] shrink-0" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </>
              )}
            </ul>
          </div>
        )}
      </div>

      {/* Status Filter */}
      <select
        aria-label="Filter by status"
        value={gateStateFilter}
        onChange={(e) => setGateStateFilter(e.target.value as BoardGateStateFilter)}
        className={`select select-xs h-7 min-h-0 w-28 shrink-0 pl-2.5 pr-6 text-xs font-semibold rounded-lg border focus:outline-none cursor-pointer ${
          gateStateFilter !== "ALL"
            ? "bg-[#eef2ff] border-primary text-primary"
            : "bg-base-200/40 border-base-content/9 text-base-content/75"
        }`}
      >
        <option value="ALL">All Status</option>
        <option value="in_gate">In Gate</option>
        <option value="coming">Coming</option>
        <option value="need_wip">Input WIP</option>
        <option value="passed">Passed Gate</option>
      </select>

      {/* Shift Filter */}
      <select
        aria-label="Filter by shift"
        value={shiftFilter}
        onChange={(e) => setShiftFilter(e.target.value as "ALL" | BoardShiftAllocation["status"])}
        className={`select select-xs h-7 min-h-0 w-28 shrink-0 pl-2.5 pr-6 text-xs font-semibold rounded-lg border focus:outline-none cursor-pointer ${
          shiftFilter !== "ALL"
            ? "bg-[#eef2ff] border-primary text-primary"
            : "bg-base-200/40 border-base-content/9 text-base-content/75"
        }`}
      >
        <option value="ALL">All Shift</option>
        <option value="day">D/S (Day)</option>
        <option value="night">N/S (Night)</option>
        <option value="over">Over</option>
      </select>

      {/* Machine Type Filter (only on typed gates such as AT-FVAC: Q-Cure / P Type) */}
      {boardMcTypes && (
        <select
          aria-label="Filter by machine type"
          value={mcTypeFilter}
          onChange={(e) => setMcTypeFilter(e.target.value)}
          className={`select select-xs h-7 min-h-0 w-30 shrink-0 pl-2.5 pr-6 text-xs font-semibold rounded-lg border focus:outline-none cursor-pointer ${
            mcTypeFilter !== "ALL"
              ? "bg-[#eef2ff] border-primary text-primary"
              : "bg-base-200/40 border-base-content/9 text-base-content/75"
          }`}
        >
          <option value="ALL">All Type</option>
          {boardMcTypes.map((type) => (
            <option key={type.key} value={type.key}>
              {type.label}
            </option>
          ))}
          <option value="UNASSIGNED">Unassigned</option>
        </select>
      )}

      {/* Fixed Machine Filter Toggle (shown when this gate has fixed-machine products) */}
      {fixedMcInGateCount > 0 && (
        <button
          type="button"
          aria-pressed={fixedMcOnlyFilter}
          onClick={() => setFixedMcOnlyFilter((prev) => !prev)}
          title={
            fixedMcOnlyFilter
              ? "Showing only Fixed M/C products (click to show all)"
              : `Filter board to Fixed M/C products at ${boardGate} (${fixedMcInGateCount})`
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
            fixedMcOnlyFilter
              ? "bg-teal-600 border-teal-600 text-white"
              : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
          }`}
        >
          <span>Fix M/C</span>
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
              fixedMcOnlyFilter
                ? "bg-white/20 text-white"
                : "bg-teal-100 text-teal-800"
            }`}
          >
            {fixedMcInGateCount}
          </span>
        </button>
      )}

      {/* Notes Filter Toggle (shows days with Shift Notes or pinned Lot Notes) */}
      <button
        type="button"
        aria-pressed={notesOnlyFilter}
        onClick={() => setNotesOnlyFilter((prev) => !prev)}
        title={
          notesOnlyFilter
            ? "Showing only shift notes & pinned lot notes (click to show all)"
            : `Filter board to items with notes at ${boardGate} (${noteItemsCount})`
        }
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
          notesOnlyFilter
            ? "bg-slate-900 border-slate-900 text-white"
            : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
        }`}
      >
        <FileText size={12} className="shrink-0" />
        <span>Notes</span>
        {noteItemsCount > 0 && (
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
              notesOnlyFilter
                ? "bg-white/20 text-white"
                : "bg-slate-200 text-slate-700"
            }`}
          >
            {noteItemsCount}
          </span>
        )}
      </button>

      {/* Excluded Input WIP Restore Popover (only shown when this gate has excluded items) */}
      {excludedForGate.length > 0 && onRestoreExcludedNeedWip && onRestoreAllExcludedNeedWips && (
        <ExcludedNeedWipPopover
          gate={boardGate}
          items={excludedForGate}
          readOnly={readOnly}
          busy={excludedBusy}
          onRestore={onRestoreExcludedNeedWip}
          onRestoreAll={onRestoreAllExcludedNeedWips}
        />
      )}

      {/* TF-2 Filter Toggle */}
      {showTf2Filter && (
        <button
          type="button"
          aria-pressed={effectiveTf2OnlyFilter}
          onClick={() => setTf2OnlyFilter((prev) => !prev)}
          title={
            effectiveTf2OnlyFilter
              ? "Showing only TF-2 routed products (click to show all)"
              : `Filter board to TF-2 routed products at ${boardGate} (${tf2InGateCount})`
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
            effectiveTf2OnlyFilter
              ? "bg-[#0284c7] border-[#0284c7] text-white"
              : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
          }`}
        >
          <span>TF-2</span>
          {tf2InGateCount > 0 && (
            <span
              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                effectiveTf2OnlyFilter
                  ? "bg-white/20 text-white"
                  : "bg-slate-200 text-slate-700"
              }`}
            >
              {tf2InGateCount}
            </span>
          )}
        </button>
      )}

      {/* AT-TF-2 Filter Toggle */}
      {showAtTf2Filter && (
        <button
          type="button"
          aria-pressed={effectiveAtTf2OnlyFilter}
          onClick={() => setAtTf2OnlyFilter((prev) => !prev)}
          title={
            effectiveAtTf2OnlyFilter
              ? "Showing only AT-TF-2 routed products (click to show all)"
              : `Filter board to AT-TF-2 routed products at ${boardGate} (${atTf2InGateCount})`
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
            effectiveAtTf2OnlyFilter
              ? "bg-[#0284c7] border-[#0284c7] text-white"
              : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
          }`}
        >
          <span>AT-TF-2</span>
          {atTf2InGateCount > 0 && (
            <span
              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                effectiveAtTf2OnlyFilter
                  ? "bg-white/20 text-white"
                  : "bg-slate-200 text-slate-700"
              }`}
            >
              {atTf2InGateCount}
            </span>
          )}
        </button>
      )}

      {/* Pending Filter Toggle */}
      <button
        type="button"
        aria-pressed={pendingOnlyFilter}
        onClick={() => setPendingOnlyFilter((prev) => !prev)}
        title={
          pendingOnlyFilter
            ? "Showing only Pending lots (click to show all)"
            : `Filter board to Pending lots at ${boardGate} (${pendingInGateCount})`
        }
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
          pendingOnlyFilter
            ? "bg-[#d97706] border-[#d97706] text-white"
            : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
        }`}
      >
        <span>Pending</span>
        {pendingInGateCount > 0 && (
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
              pendingOnlyFilter
                ? "bg-white/20 text-white"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {pendingInGateCount}
          </span>
        )}
      </button>

      {/* Removed from WIP Filter Toggle */}
      <button
        type="button"
        aria-pressed={removedOnlyFilter}
        onClick={() => setRemovedOnlyFilter((prev) => !prev)}
        title={
          removedOnlyFilter
            ? "Showing only Removed from WIP lots (click to show all)"
            : `Filter board to Removed from WIP lots at ${boardGate} (${removedInGateCount})`
        }
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
          removedOnlyFilter
            ? "bg-rose-600 border-rose-600 text-white"
            : "bg-base-200/40 border-base-content/9 text-base-content/75 hover:bg-base-200"
        }`}
      >
        <span>Removed</span>
        {removedInGateCount > 0 && (
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
              removedOnlyFilter
                ? "bg-white/20 text-white"
                : "bg-rose-100 text-rose-700"
            }`}
          >
            {removedInGateCount}
          </span>
        )}
      </button>

      {/* Solid New Only Filter Toggle (only visible right after Update Lots until Save/Discard) */}
      {hasNewLots && (
        <button
          type="button"
          aria-pressed={newOnlyFilter}
          onClick={() => setNewOnlyFilter((prev) => !prev)}
          title={
            newOnlyFilter
              ? "Showing only newly pulled lots (click to show all)"
              : `Filter board to ${newLotsInGateCount} newly pulled lot(s) at ${boardGate}`
          }
          className={`group/new inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition-colors cursor-pointer tabular-nums shadow-2xs ${
            newOnlyFilter
              ? "bg-[#4f46e5] hover:bg-[#4338ca] border-[#4338ca] text-white"
              : "bg-base-100 border-[#4f46e5] text-[#4f46e5] hover:bg-[#4f46e5] hover:text-white"
          }`}
        >
          <PackagePlus size={13} className="shrink-0" />
          <span>New Only</span>
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-extrabold leading-none ${
              newOnlyFilter
                ? "bg-white text-[#4f46e5]"
                : "bg-[#4f46e5] text-white group-hover/new:bg-white group-hover/new:text-[#4f46e5]"
            }`}
          >
            +{newLotsInGateCount}
          </span>
        </button>
      )}

      {isFiltered && (
        <button
          type="button"
          onClick={clearAllFilters}
          title="Clear all filters"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <X size={12} className="shrink-0" />
          <span>Clear</span>
        </button>
      )}

      {isEditMode && (
        <button
          type="button"
          onClick={() => onSelectionChange(selectableLots.map((lot) => lot.id))}
          disabled={selectableLots.length === 0}
          className="btn btn-xs btn-ghost text-xs text-primary font-semibold shrink-0"
        >
          Select all ({selectableLots.length})
        </button>
      )}
    </div>
  );

  const displayControls = (
    <div className="inline-flex items-center gap-1 shrink-0">
      <button
        type="button"
        onClick={() => scrollBoard("left")}
        className="btn btn-xs btn-square h-7 w-7 rounded-lg bg-base-100 border border-base-300 hover:bg-base-200 text-base-content/70 cursor-pointer"
        title="Scroll board left"
      >
        <ChevronLeft size={14} />
      </button>
      <button
        type="button"
        onClick={() => scrollBoard("right")}
        className="btn btn-xs btn-square h-7 w-7 rounded-lg bg-base-100 border border-base-300 hover:bg-base-200 text-base-content/70 cursor-pointer"
        title="Scroll board right"
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );

  const mergeFullscreenToolbar = isFullscreen && orderedGates.length <= 4;

  return (
    <div
      ref={boardRootRef}
      className={
        isFullscreen
          ? "fixed inset-0 z-[100] flex flex-col gap-2.5 p-3.5 bg-base-100 overflow-hidden shadow-2xl animate-in fade-in duration-150"
          : "flex flex-col gap-3 p-4 rounded-2xl bg-base-100 border border-base-content/9 shadow-xs"
      }
    >
      {/* ── ROW 1: Title, Gate Switcher, Total Badge (& Filters in Fullscreen when <=4 gates) & Primary Actions ── */}
      <div className={`flex items-center justify-between gap-2.5 pb-2.5 border-b border-base-content/9 ${mergeFullscreenToolbar ? "flex-wrap xl:flex-nowrap" : "flex-wrap"}`}>
        {/* Left: Title + Gate Switcher + Count Badge (+ Filters when single-row Fullscreen) */}
        <div className={`flex items-center gap-2.5 min-w-0 flex-wrap ${mergeFullscreenToolbar ? "xl:flex-nowrap" : ""}`}>
          {!isFullscreen && (
            <h3 className="font-bold text-sm tracking-wide text-base-content uppercase shrink-0">
              Gate Arrival Board
            </h3>
          )}

          {/* One gate at a time: moving a card changes this gate's date only */}
          <div
            role="group"
            aria-label="Gate shown on the board"
            className="inline-flex max-w-full overflow-x-auto shrink-0 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-200/70 p-0.5"
          >
            {orderedGates.map(({ gate }, idx) => {
              const showGroupSep =
                orderedGates.length > 4 &&
                idx > 0 &&
                gateGroupKey(orderedGates[idx - 1].gate) !== gateGroupKey(gate);
              return (
                <React.Fragment key={gate}>
                  {showGroupSep && (
                    <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-slate-300/90 shrink-0" />
                  )}
                  <button
                    type="button"
                    aria-pressed={boardGate === gate}
                    onClick={() => onBoardGateChange(gate)}
                    title={dirtyGates?.has(gate) ? `${gate} has unsaved changes` : undefined}
                    className={`relative rounded-md px-2.5 py-1 text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                      boardGate === gate
                        ? "bg-[#4f46e5] text-white shadow-xs"
                        : "text-base-content/70 hover:text-base-content hover:bg-base-100"
                    }`}
                  >
                    {gate}
                    {dirtyGates?.has(gate) && (
                      <span aria-label="unsaved changes" className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-base-100" />
                    )}
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          {/* Count Badge / Reset */}
          {isFiltered ? (
            <button
              type="button"
              onClick={clearAllFilters}
              className="badge badge-sm bg-primary/10 text-primary border-primary/20 hover:bg-primary/20 text-[11px] font-semibold gap-1 cursor-pointer shrink-0"
              title="Click to reset filters"
            >
              <span>{filteredLots.length} cards</span>
              <X size={10} />
            </button>
          ) : (
            <span
              className="badge badge-sm bg-base-200 text-base-content/65 border-base-300 font-semibold tabular-nums text-[11px] shrink-0"
              title={`${passedCount > 0 ? `${passedCount} card(s) already passed ${boardGate}. ` : ""}${pastArrivalCount > 0 ? `${pastArrivalCount} earlier arrivals. ` : ""}${beyondRangeCount > 0 ? `+${beyondRangeCount} after this period.` : ""}`}
            >
              {boardCountLabel(activeLots)}
              {passedCount > 0 ? ` / ${passedCount} passed` : ""}
            </span>
          )}

          {mergeFullscreenToolbar && (
            <>
              <div className="hidden xl:block h-5 w-px bg-base-300/80 shrink-0" />
              {filterControls}
            </>
          )}
        </div>

        {/* Right: (Scroll Controls when single-row Fullscreen) + Live Presence Avatars + Excel + Edit Mode + Maximize */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap xl:flex-nowrap">
          {mergeFullscreenToolbar && (
            <>
              {displayControls}
              <div className="hidden xl:block h-5 w-px bg-base-300/80 shrink-0" />
            </>
          )}

          {editingPresence && (
            <>
              {editingPresence}
              <div className="hidden sm:block h-4 w-px bg-base-300/80 shrink-0" />
            </>
          )}

          <button
            type="button"
            disabled={exporting || boardDays.length === 0}
            onClick={() => void handleExportExcel()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 px-2.5 text-xs font-semibold text-white shadow-2xs transition-colors cursor-pointer shrink-0 disabled:bg-base-200 disabled:text-base-content/40 disabled:cursor-not-allowed"
            title={`Export ${boardGate} Gate Arrival Board to Excel`}
          >
            <FileSpreadsheet size={13} className="shrink-0" />
            <span>{exporting ? "Exporting…" : "Excel"}</span>
          </button>

          <button
            type="button"
            disabled={readOnly}
            aria-pressed={isEditMode}
            onClick={() => {
              if (isEditMode) {
                exitEditMode();
              } else {
                setIsEditMode(true);
              }
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isEditMode
                ? "border-primary bg-primary text-primary-content"
                : "border-base-content/9 bg-base-100 text-base-content/70 hover:bg-base-200"
            }`}
          >
            {isEditMode ? <Check size={13} /> : <Pencil size={13} />}
            <span>{isEditMode ? "Done" : "Edit"}</span>
          </button>

          {/* Expand / Maximize Board Toggle */}
          <button
            type="button"
            aria-pressed={isFullscreen}
            onClick={() => setIsFullscreen((prev) => !prev)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isFullscreen
                ? "border-primary bg-primary text-primary-content shadow-xs"
                : "border-base-content/9 bg-base-100 text-base-content/70 hover:bg-base-200"
            }`}
            title={isFullscreen ? "Exit full view (Esc)" : "Expand board to full view"}
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            <span>{isFullscreen ? "Exit" : "Full"}</span>
          </button>
        </div>
      </div>

      {/* ── ROW 2: Search, Filters & Scroll Controls (shown in normal mode and Fullscreen when >4 gates) ── */}
      {!mergeFullscreenToolbar && (
        <div className="flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
          {filterControls}
          {displayControls}
        </div>
      )}

      {/* Floating Bottom Bar for Edit Mode (always visible while editing, with clear exit button) */}
      {isFiltered && (
        <button
          type="button"
          onClick={clearAllFilters}
          title="Clear all filters"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <X size={12} className="shrink-0" />
          <span>Clear</span>
        </button>
      )}

      {isEditMode && (
        <div
          role="region"
          aria-label="Edit mode actions"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[110] flex items-center gap-2.5 rounded-2xl border border-slate-300 bg-base-100/95 backdrop-blur-sm px-3.5 py-2 shadow-xl text-xs max-w-[95vw]"
        >
          {/* Left: Mode / Count Badge */}
          {selectedLots.length > 0 ? (
            <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full text-xs font-bold bg-[#4f46e5] text-white tabular-nums shadow-2xs shrink-0">
              {selectedLots.length} {selectedLots.length === 1 ? "lot" : "lots"} selected
            </span>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <span className="inline-block h-2 w-2 rounded-full bg-[#4f46e5]" />
              <span className="font-semibold text-base-content">Edit mode</span>
              <span className="text-base-content/55 hidden sm:inline">
                Select cards to move
              </span>
            </div>
          )}

          {/* Middle: Batch Move Controls (when cards are selected) */}
          {selectedLots.length > 0 && (
            <>
              <div className="h-5 w-px bg-base-300 shrink-0" />

              {/* Custom Aligned Date Dropdown (opens upward) */}
              <div className="relative" ref={dateDropdownRef}>
                <button
                  type="button"
                  onClick={() => setDateDropdownOpen((prev) => !prev)}
                  className="h-8 px-3 rounded-lg border border-base-300 bg-base-100 text-xs font-medium text-base-content hover:bg-base-200/60 inline-flex items-center gap-2 cursor-pointer shadow-2xs transition-colors whitespace-nowrap"
                >
                  <Calendar size={13} className="text-[#4f46e5] shrink-0" />
                  <span className="tabular-nums">
                    {batchTargetDate ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="font-bold text-[#4f46e5] uppercase text-[11px]">
                          {dayjs(batchTargetDate).format("ddd")}
                        </span>
                        <span>{dayjs(batchTargetDate).format("DD/MM/YYYY")}</span>
                      </span>
                    ) : (
                      "Choose target date"
                    )}
                  </span>
                  <ChevronDown
                    size={13}
                    className={`text-base-content/40 transition-transform shrink-0 ${
                      dateDropdownOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {dateDropdownOpen && (
                  <div className="absolute right-0 bottom-full mb-2 z-[120] w-52 max-h-64 overflow-y-auto rounded-xl border border-base-300 bg-base-100 p-1.5 shadow-xl thin-scrollbar">
                    {planningDays.map((day) => {
                      const isSelected = batchTargetDate === day.date;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          onClick={() => {
                            setBatchTargetDate(day.date);
                            setDateDropdownOpen(false);
                          }}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left ${
                            isSelected
                              ? "bg-[#eef2ff] text-[#4f46e5] font-bold"
                              : "text-base-content hover:bg-base-200/70"
                          }`}
                        >
                          <div className="flex items-center gap-2 tabular-nums">
                            <span
                              className={`w-9 text-[11px] font-bold uppercase shrink-0 ${
                                isSelected ? "text-[#4f46e5]" : "text-base-content/50"
                              }`}
                            >
                              {dayjs(day.date).format("ddd")}
                            </span>
                            <span className="font-mono text-xs font-semibold tracking-wide">
                              {dayjs(day.date).format("DD/MM/YYYY")}
                            </span>
                          </div>
                          {isSelected && <Check size={14} className="text-[#4f46e5] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!planningDates.has(batchTargetDate)}
                onClick={() => onMoveLots(selectedLots, batchTargetDate)}
                className="btn btn-xs h-8 px-3.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] text-white border-none text-xs font-semibold disabled:bg-base-200 disabled:text-base-content/30 cursor-pointer shadow-2xs shrink-0"
              >
                Move {selectedLots.length > 1 ? `(${selectedLots.length})` : ""}
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectionChange([]);
                  setBatchTargetDate("");
                  setDateDropdownOpen(false);
                }}
                className="btn btn-xs btn-ghost h-8 px-2.5 rounded-lg text-xs font-medium text-base-content/60 hover:text-base-content hover:bg-base-200 cursor-pointer shrink-0"
              >
                Clear
              </button>
            </>
          )}

          {isDraftModified && canUndo && (
            <>
              <div className="h-5 w-px bg-base-300 shrink-0" />

              {/* Undo / Redo curved arrow buttons */}
              <div className="inline-flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={() => onUndo?.()}
                  title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
                  aria-label="Undo"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-base-300 bg-base-100 hover:bg-base-200 text-base-content disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <Undo2 size={14} />
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={() => onRedo?.()}
                  title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : "Redo (Ctrl+Y)"}
                  aria-label="Redo"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-base-300 bg-base-100 hover:bg-base-200 text-base-content disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <Redo2 size={14} />
                </button>
              </div>
            </>
          )}

          <div className="h-5 w-px bg-base-300 shrink-0" />

          {/* Right: Clear Exit Edit Mode button */}
          <button
            type="button"
            onClick={exitEditMode}
            title="Exit edit mode (Esc)"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-base-100 hover:bg-base-200 px-3 text-xs font-semibold text-base-content transition-colors cursor-pointer shrink-0"
          >
            <X size={13} />
            <span>Exit Edit</span>
          </button>
        </div>
      )}

      {/* Standalone Floating Undo / Redo Pill (when not in Edit mode, no highlight bar, and draft still has changes) */}
      {!isEditMode && !hasFocusedLot && !readOnly && isDraftModified && canUndo && (
        <div
          role="region"
          aria-label="Undo and redo actions"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[110] inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-base-100/95 backdrop-blur-sm pl-1.5 pr-3.5 py-1.5 shadow-xl max-w-[92vw]"
        >
          <div className="inline-flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={!canUndo}
              onClick={() => onUndo?.()}
              title={undoLabel ? `Undo: ${undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
              aria-label="Undo"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-base-200 text-base-content disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={() => onRedo?.()}
              title={redoLabel ? `Redo: ${redoLabel} (Ctrl+Y)` : "Redo (Ctrl+Y)"}
              aria-label="Redo"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-base-200 text-base-content disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Redo2 size={14} />
            </button>
          </div>
          {(undoLabel || redoLabel) && (
            <>
              <div className="h-4 w-px bg-base-300 shrink-0" />
              <div className="flex items-center gap-1.5 text-xs whitespace-nowrap truncate">
                <span className="text-[11px] font-medium text-base-content/55 shrink-0">
                  {canUndo ? "Undo:" : "Redo:"}
                </span>
                <span className="font-semibold text-base-content tabular-nums truncate">
                  {canUndo ? undoLabel : redoLabel}
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {/* Board View (Day / Night / Overflow per day) */}
      {notesOnlyFilter && displayedBoardDays.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50/60 py-14 text-center">
          <FileText size={20} className="text-slate-400" />
          <div className="text-xs font-semibold text-slate-700">
            No lot or shift notes at {boardGate}
          </div>
          <button
            type="button"
            onClick={() => setNotesOnlyFilter(false)}
            className="mt-0.5 rounded-lg border border-slate-300 bg-base-100 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Show all days
          </button>
        </div>
      ) : removedOnlyFilter && displayedBoardDays.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50/60 py-14 text-center">
          <div className="text-xs font-semibold text-slate-700">
            No Removed from WIP lots at {boardGate}
          </div>
          <button
            type="button"
            onClick={() => setRemovedOnlyFilter(false)}
            className="mt-0.5 rounded-lg border border-slate-300 bg-base-100 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Show all days
          </button>
        </div>
      ) : (
        <ShiftBoardView
          data={data}
          boardGate={boardGate}
          boardDays={displayedBoardDays}
          today={today}
          leadingRail={
            canShowPastRail ? (
              showPastDays ? (
                <button
                  type="button"
                  onClick={() => setShowPastDays(false)}
                  title="Hide earlier days with unfinished lots"
                  aria-label="Hide earlier days"
                  className="sticky left-0 z-20 w-[30px] shrink-0 border-r border-slate-200 bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700 transition-colors cursor-pointer"
                >
                  <ChevronLeft size={14} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPastDays(true)}
                  title={`Show ${filteredPastLots.length} unfinished lot(s) from ${pastBoardDays.length} earlier day(s)`}
                  aria-label={`Show ${filteredPastLots.length} unfinished lots from earlier days`}
                  className="sticky left-0 z-20 w-[40px] shrink-0 border-r border-slate-200 bg-white hover:bg-slate-50 py-3 px-1 flex flex-col items-center justify-center gap-2 text-center transition-colors cursor-pointer"
                >
                  <span className="text-[11px] font-bold text-slate-700 [writing-mode:vertical-rl] tracking-wide whitespace-nowrap">
                    Past ({pastBoardDays.length}d)
                  </span>
                  <ChevronRight size={13} className="text-slate-500 shrink-0" />
                </button>
              )
            ) : undefined
          }
          lotsByDate={lotsByDate}
          shiftAllocations={shiftAllocations}
          warnings={warnings}
          selectedLot={selectedLot}
          onSelectLot={onSelectLot}
          isEditMode={isEditMode}
          selectedLotIds={selectedLotIds}
          onToggleSelection={onToggleSelection}
          onSelectionChange={onSelectionChange}
          dayPositions={dayPositions}
          readOnly={readOnly}
          isFullscreen={isFullscreen}
          focusedDate={focusedDate}
          newLotKeys={newLotKeys}
          lotNotes={lotNotes}
          shiftNotes={shiftNotes}
          onShiftNoteChange={onShiftNoteChange}
          scrollContainerRef={scrollContainerRef}
          draggedLot={draggedLot}
          activeMovingLots={activeMovingLots}
          movingIds={movingIds}
          currentTargetDate={currentTargetDate}
          afterMustStartDates={afterMustStartDates}
          onDragStart={handleCardDragStart}
          onDragEnd={handleCardDragEnd}
          onCardDragOver={handleCardDragOver}
          onCardDrop={handleCardDrop}
          renderReorderIndicator={renderReorderIndicator}
          shiftDropTarget={shiftDropTarget}
          onShiftDragOver={handleShiftDragOver}
          onShiftDrop={handleShiftDrop}
          onColDragOver={handleColDragOver}
          onColDrop={handleColDrop}
          onMoveLots={onMoveLots}
          isDraftModified={isDraftModified}
          canUndo={canUndo}
          canRedo={canRedo}
          undoLabel={undoLabel}
          redoLabel={redoLabel}
          onUndo={onUndo}
          onRedo={onRedo}
          onFocusedLotChange={setHasFocusedLot}
          onFocusedLotItemChange={onFocusedLotItemChange}
          peerIndex={peerIndex}
          onRequestExcludeNeedWip={onRequestExcludeNeedWip}
          removedWipLotKeys={removedWipLotKeys}
          onOpenRemovedWipNotice={onOpenRemovedWipNotice}
          pendingLots={pendingLots}
          focusedJumpLot={jumpTarget}
        />
      )}
    </div>
  );
};

export const ReleaseBoard = React.memo(ReleaseBoardView);
