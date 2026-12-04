import React, { useState, useMemo, useCallback, useDeferredValue, useEffect, useRef } from "react";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { AlertTriangle, RefreshCw } from "lucide-react";

import "../../Planning_Summary_Gate/gateTheme.css";
import { FPC_AUTO_GATES, gateInCategory } from "../../Planning_Summary_Gate/gateUnits";
import type {
  ProcessCategory,
  PlanMode,
  LotItem,
  LotNoteEntry,
  Shift,
  ShiftNoteEntry,
  LevelingData,
  MoveHistoryEntry,
  BoardShiftAllocation,
  DayGateLoad,
} from "../types";
import {
  buildGrid,
  buildBoardLots,
  expandBoardLots,
  lotKind,
  calculateKpis,
  computeMovePreview,
  isMoved,
  occupancyWindow,
  plannedDateIndex,
  toLotItem,
  requiredGridSignature,
  resolveCapacityForCategory,
  formatPlanLabel,
  classifyPendingSourceLots,
} from "../utils/levelingCalculations";
import { allocateBoardShifts, allocatePreviewMoveShifts } from "../utils/boardShiftAllocation";
import { applyBoardCardOrder, readBoardCardOrder, reorderBoardCards, type BoardCardOrder } from "../utils/boardCardOrder";
import { appendMoveHistory, mergeMoveHistory, reorderMoveHistory } from "../utils/moveHistory";
import { buildGateSaveEntries, carryDraftToNewCards, gateMode, summarizeGateDrafts } from "../utils/gateDraft";
import { fetchAllLotNotes, fetchLevelingData, fetchShiftNotes, fetchSourceCheck, saveGates, shiftNoteKey, toApiFailure, type ApiFailure, type PendingSourceLot, type SourceCheckLot } from "../hooks/api";

import { LevelingHeader } from "../components/LevelingHeader";
import { GateLoadGrid } from "../components/GateLoadGrid";
import { ReleaseBoard } from "../components/ReleaseBoard";
import { LotDetailSidePanel } from "../components/LotDetailSidePanel";
import { ConfirmMoveModal } from "../components/ConfirmMoveModal";
import { ConfirmReorderModal } from "../components/ConfirmReorderModal";
import { CapacityModal } from "../components/CapacityModal";
import { SavePlanModal } from "../components/SavePlanModal";
import { ResetRequiredModal } from "../components/ResetRequiredModal";
import { UpdateLotsModal, type UpdateLotsSelection } from "../components/UpdateLotsModal";
import { GateHistoryModal } from "../components/GateHistoryModal";
import { useAuth } from "@/context/AuthContext";
import { useEditingPresence } from "../hooks/useEditingPresence";
import { EditingPresence } from "../components/EditingPresence";
import {
  cardPresenceKey,
  uniqueScopes,
  type EditingScope,
  type LiveBoardActivity,
} from "../utils/editingPresence";

/** Days shown from today, inclusive. */
const RANGE_DAYS = 28;
const MAX_UNDO_STEPS = 50;
const SOURCE_CHECK_INTERVAL_MS = 60_000;

interface UndoEntry {
  id: string;
  undoLabel: string;
  redoLabel: string;
  lots: LotItem[];
  boardCardOrder: BoardCardOrder;
}

interface CapacityLevelingProps {
  snapshot?: LevelingData;
  onExitPreview?: () => void;
  onViewSnapshot?: (snapshot: LevelingData) => void;
  activePlanLabel?: string;
}

const Capacity_Leveling: React.FC<CapacityLevelingProps> = ({ snapshot, onExitPreview, onViewSnapshot, activePlanLabel }) => {
  const readOnly = Boolean(snapshot);
  const [preview, setPreview] = useState<LevelingData | null>(null);
  const { user, canEditPlanning, requirePlanner } = useAuth();
  // A gate's history view holds that gate only: open it on the gate's own process group.
  const [category, setCategory] = useState<ProcessCategory>(
    () => (snapshot?.gates.length !== 1 ? "EFPC_GEN"
      : snapshot.gates[0].group === "SMT" ? "SMT"
        : FPC_AUTO_GATES.has(snapshot.gates[0].gate) ? "EFPC_AUTO" : "EFPC_GEN"));
  const [planMode, setPlanMode] = useState<PlanMode>("planned");

  const [data, setData] = useState<LevelingData | null>(snapshot ?? null);
  const [loading, setLoading] = useState(!snapshot);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [lots, setLots] = useState<LotItem[]>(() => snapshot?.cards.map(toLotItem) ?? []);
  // The board before a reload, so an unsaved draft can follow a lot whose card id changed.
  const lotsRef = useRef<LotItem[]>(lots);
  lotsRef.current = lots;
  const [boardCardOrder, setBoardCardOrder] = useState<BoardCardOrder>(new Map());
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [redoStack, setRedoStack] = useState<UndoEntry[]>([]);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const redoStackRef = useRef<UndoEntry[]>([]);
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;
  const [saving, setSaving] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  // Gates loaded on live Summary Gate rows and not saved yet: after Reset to Required or Update Lots.
  // Each gate is saved on its own, so this is tracked per gate.
  const [resetGates, setResetGates] = useState<ReadonlySet<string>>(() => new Set());
  const resetGatesRef = useRef<ReadonlySet<string>>(new Set());
  const [syncGates, setSyncGates] = useState<ReadonlySet<string>>(() => new Set());
  const syncGatesRef = useRef<ReadonlySet<string>>(new Set());
  const syncLotsByGateRef = useRef<Readonly<Record<string, readonly string[]>>>({});
  const setLiveGates = useCallback((
    reset: ReadonlySet<string>,
    sync: ReadonlySet<string>,
    syncLots: Readonly<Record<string, readonly string[]>> = syncLotsByGateRef.current,
  ) => {
    const prunedSyncLots: Record<string, readonly string[]> = {};
    for (const [gate, list] of Object.entries(syncLots)) {
      if (sync.has(gate) && !reset.has(gate) && list.length > 0) {
        prunedSyncLots[gate] = list;
      }
    }
    resetGatesRef.current = reset;
    syncGatesRef.current = sync;
    syncLotsByGateRef.current = prunedSyncLots;
    setResetGates(reset);
    setSyncGates(sync);
  }, []);
  const [pendingNewLotsList, setPendingNewLotsList] = useState<PendingSourceLot[]>([]);
  const [lotNotes, setLotNotes] = useState<Readonly<Record<string, LotNoteEntry>>>({});
  const [shiftNotes, setShiftNotes] = useState<Readonly<Record<string, ShiftNoteEntry>>>({});
  const [justAddedLotKeys, setJustAddedLotKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [updateLotsModalOpen, setUpdateLotsModalOpen] = useState(false);
  const pendingNewLots = useMemo(
    () => new Set(pendingNewLotsList.map((item) => item.lotNo.trim()).filter(Boolean)).size,
    [pendingNewLotsList]
  );
  // Unsaved moves survive a reload (for example after capacity settings change).
  const draftRef = useRef(new Map<string, string>());
  const draftHistoryRef = useRef(new Map<string, MoveHistoryEntry[]>());
  const moveSequenceRef = useRef(0);
  const requestRef = useRef<AbortController | null>(null);

  const [boardGate, setBoardGate] = useState<string>(() => (snapshot?.gates.length === 1 ? snapshot.gates[0].gate : "FVAC"));
  const [selectedLotId, setSelectedLotId] = useState<string | null>(null);
  const [selectedLotIds, setSelectedLotIds] = useState<Set<string>>(new Set());

  const [draggedLot, setDraggedLot] = useState<LotItem | null>(null);
  const [hoverTargetDate, setHoverTargetDate] = useState<string | null>(null);

  const [selectedGridGate, setSelectedGridGate] = useState<string | null>(null);
  const [selectedGridDate, setSelectedGridDate] = useState<string | null>(null);
  const [focusedBoardDate, setFocusedBoardDate] = useState<string | null>(null);

  const [capacityModalOpen, setCapacityModalOpen] = useState(false);
  const [capacityModalTarget, setCapacityModalTarget] = useState<{
    gate?: string | null;
    tab?: "standard" | "special" | "table";
    date?: string | null;
  }>({});
  const handleOpenCapacity = useCallback((
    gate?: string | null,
    tab?: "standard" | "special" | "table",
    date?: string | null
  ) => {
    setSelectedLotId(null);
    setCapacityModalTarget({ gate, tab, date });
    setCapacityModalOpen(true);
  }, []);
  const [capacityEditingScopes, setCapacityEditingScopes] = useState<EditingScope[]>([]);
  const [focusedBoardLot, setFocusedBoardLot] = useState<LotItem | null>(null);
  const [reorderHoverTarget, setReorderHoverTarget] = useState<{
    lot: LotItem;
    position: "before" | "after";
  } | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [pendingMove, setPendingMove] = useState<{
    lots: LotItem[];
    targetDate: string;
  } | null>(null);
  const [pendingReorder, setPendingReorder] = useState<{
    movingIds: string[];
    targetId: string;
    position: "before" | "after";
    before: LotItem[];
    after: LotItem[];
  } | null>(null);
  const handleCancelReorder = useCallback(() => setPendingReorder(null), []);

  // keep: reload and keep every draft (the live gates stay live). saved: drop every draft and live gate.
  // dropDraftGates: gates whose draft is thrown away on this load (Reset to Required starts them from
  // the source dates, so dates moved earlier, saved or not, must not come back).
  const load = useCallback(async (refresh = false, mode: "keep" | "saved" = "keep", dropDraftGates: ReadonlySet<string> = new Set()) => {
    if (snapshot) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setPendingReorder(null);
    setLoading(true);
    try {
      const start = dayjs().format("YYYY-MM-DD");
      const stop = dayjs().add(RANGE_DAYS - 1, "day").format("YYYY-MM-DD");
      if (mode === "saved") setLiveGates(new Set(), new Set(), {});
      const reset = resetGatesRef.current;
      const sync = syncGatesRef.current;
      const syncLots = syncLotsByGateRef.current;
      const next = await fetchLevelingData(start, stop, controller.signal, refresh, {
        reset: [...reset],
        sync: [...sync],
        syncLots,
      });
      if (controller.signal.aborted || requestRef.current !== controller) return false;
      const keepDraft = mode === "keep";
      const draft = keepDraft ? draftRef.current : new Map<string, string>();
      // A card whose id changed (a lot's arrive date or a Need WIP card's pri was recomputed, on any
      // gate) keeps its unsaved draft.
      const carried = keepDraft
        ? carryDraftToNewCards(
          [...draft.keys(), ...draftHistoryRef.current.keys()],
          lotsRef.current.map((lot) => ({ id: lot.id, gate: lot.gate, kind: lot.kind, lotNo: lot.kind === "lot" ? lot.label : "",
            product: lot.product, item: lot.item, dueDate: lot.dueDate })),
          next.cards.map((card) => ({ id: card.id, gate: card.gate, kind: card.kind, lotNo: card.lotNo?.trim() ?? "",
            product: card.prdName, item: card.item, dueDate: card.dueDate })),
        )
        : new Map<string, string>();
      setData(next);
      setPendingNewLotsList([]);
      setLots(next.cards.map((card) => {
        const item = toLotItem(card);
        // Reset to Required: the gate starts again from the source arrival dates.
        const lot = reset.has(item.gate) ? { ...item, plannedDate: item.baseDate } : item;
        if (dropDraftGates.has(lot.gate)) return lot;
        const draftId = carried.get(lot.id) ?? lot.id;
        const draftDate = draft.get(draftId);
        const restored = draftDate && draftDate >= next.today ? { ...lot, plannedDate: draftDate } : lot;
        return { ...restored, moveHistory: mergeMoveHistory(keepDraft ? draftHistoryRef.current.get(draftId) : undefined, lot.moveHistory) };
      }));
      if (mode === "saved") {
        setJustAddedLotKeys(new Set());
        draftRef.current = new Map();
        draftHistoryRef.current = new Map();
        setBoardCardOrder(new Map());
        setUndoStack([]);
        setRedoStack([]);
      }
      setFailure(null);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(toApiFailure(error));
      return false;
    } finally {
      if (requestRef.current === controller) setLoading(false);
    }
  }, [snapshot, setLiveGates]);

  useEffect(() => {
    void load();
    return () => requestRef.current?.abort();
  }, [load]);

  // Load lot notes & per-shift notes once (and refresh on window focus).
  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    const refreshNotes = async () => {
      if (!active || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      const start = dayjs().format("YYYY-MM-DD");
      const stop = dayjs().add(RANGE_DAYS - 1, "day").format("YYYY-MM-DD");
      if (typeof fetchAllLotNotes === "function") {
        fetchAllLotNotes(signal)
          .then((next) => {
            if (active && !signal.aborted) setLotNotes(next);
          })
          .catch(() => {
            // Best-effort; cards simply omit the indicator if unavailable.
          });
      }
      if (typeof fetchShiftNotes === "function") {
        fetchShiftNotes(start, stop, signal)
          .then((next) => {
            if (active && !signal.aborted) setShiftNotes(next);
          })
          .catch(() => {
            // Best-effort; shifts simply omit notes if unavailable.
          });
      }
    };
    void refreshNotes();
    const onFocus = () => void refreshNotes();
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      controller?.abort();
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
    };
  }, [data?.plan?.planId]);

  const handleLotNoteChange = useCallback((lotNo: string, entry: LotNoteEntry | null) => {
    setLotNotes((prev) => {
      if (!entry) {
        if (!(lotNo in prev)) return prev;
        const next = { ...prev };
        delete next[lotNo];
        return next;
      }
      const existing = prev[lotNo];
      if (existing && existing.revision === entry.revision && existing.note === entry.note) return prev;
      return { ...prev, [lotNo]: entry };
    });
  }, []);

  const handleShiftNoteChange = useCallback((gate: string, date: string, shift: Shift, entry: ShiftNoteEntry | null) => {
    const key = shiftNoteKey(gate, date, shift);
    setShiftNotes((prev) => {
      if (!entry) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      const existing = prev[key];
      if (existing && existing.revision === entry.revision && existing.note === entry.note) return prev;
      return { ...prev, [key]: entry };
    });
  }, []);

  // Quietly check Summary Gate in the background while editing; notify via "Update Lots (+N)" without jumping the board.
  useEffect(() => {
    if (readOnly || preview || !data || typeof fetchSourceCheck !== "function") return;
    let active = true;
    let controller: AbortController | null = null;
    const check = async () => {
      if (!active || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
      controller?.abort();
      controller = new AbortController();
      try {
        const res = await fetchSourceCheck(controller.signal);
        if (!active || controller.signal.aborted) return;
        const incomingLots: SourceCheckLot[] = Array.isArray(res.lots)
          ? res.lots
          : (res.lotKeys ?? []).map((key) => {
              const [gate = "", lotNo = "", arriveBy = ""] = key.split("|");
              return { key, gate, lotNo, prdName: "", dueDate: "", processGroup: null, prdCategory: null, arriveBy, gateState: null };
            });
        const firstDay = data.days[0]?.date ?? data.today;
        const lastDay = data.days[data.days.length - 1]?.date ?? dayjs(data.today).add(RANGE_DAYS - 1, "day").format("YYYY-MM-DD");
        const classified = classifyPendingSourceLots(data.cards, incomingLots, firstDay, lastDay);
        setPendingNewLotsList(classified);
      } catch {
        // Background check is best-effort; ignore transient network errors.
      }
    };
    // Check immediately when the board loads so unaccepted updates stay visible across page switches.
    void check();
    const timer = typeof window !== "undefined" && typeof window.setInterval === "function"
      ? window.setInterval(() => void check(), SOURCE_CHECK_INTERVAL_MS)
      : null;
    const onFocus = () => void check();
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      controller?.abort();
      if (timer !== null && typeof window !== "undefined") window.clearInterval(timer);
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
    };
  }, [readOnly, preview, data]);

  const handleOpenUpdateLotsModal = useCallback(() => {
    setSelectedLotId(null);
    setUpdateLotsModalOpen(true);
  }, []);

  // Update Lots: pull either the selected lot numbers (selective sync) or full gates from Summary Gate; moved dates are kept.
  const handleConfirmUpdateLots = useCallback((selection: UpdateLotsSelection) => {
    const chosen = selection.gates;
    if (chosen.length === 0) return;
    const chosenSet = new Set(chosen);
    const previous = {
      reset: resetGatesRef.current,
      sync: syncGatesRef.current,
      syncLots: syncLotsByGateRef.current,
    };
    const nextSyncLots: Record<string, readonly string[]> = { ...previous.syncLots };
    for (const gate of chosen) {
      const wasFullSync = previous.sync.has(gate) && !previous.syncLots[gate]?.length;
      const incomingForGate = selection.syncLotsByGate[gate];
      if (wasFullSync) {
        delete nextSyncLots[gate];
      } else if (incomingForGate && incomingForGate.length > 0) {
        nextSyncLots[gate] = [...new Set([...(previous.syncLots[gate] ?? []), ...incomingForGate])];
      } else {
        delete nextSyncLots[gate];
      }
    }
    const incoming = pendingNewLotsList.filter((item) => {
      if (!chosenSet.has(item.gate)) return false;
      const selectedOnGate = selection.syncLotsByGate[item.gate];
      if (!selectedOnGate) return true;
      return selectedOnGate.includes(item.lotNo.trim());
    });
    const count = new Set(incoming.map((item) => item.lotNo.trim()).filter(Boolean)).size;
    const incomingKeys = incoming.map((item) => `${item.gate}|${item.lotNo.trim()}|${item.arriveBy}`);
    setLiveGates(previous.reset, new Set([...previous.sync, ...chosen]), nextSyncLots);
    void load(true, "keep").then((ok) => {
      if (ok) {
        setJustAddedLotKeys((prev) => new Set([...prev, ...incomingKeys]));
        setUpdateLotsModalOpen(false);
        // Undo steps hold whole-board snapshots from before the new lots arrived.
        setUndoStack([]);
        setRedoStack([]);
        toast.success(
          count > 0
            ? `Pulled ${count} selected lot(s) into ${chosen.join(", ")} as draft. Review % Load and click Save.`
            : `Updated the lots of ${chosen.join(", ")} from Summary Gate.`
        );
      } else if (ok === false) {
        setLiveGates(previous.reset, previous.sync, previous.syncLots);
      }
    });
  }, [load, pendingNewLotsList, setLiveGates]);

  // Reset to Required: the chosen gates drop their draft and load the source arrivals and order.
  const handleConfirmReset = useCallback((chosen: string[]) => {
    const chosenSet = new Set(chosen);
    const previous = { reset: resetGatesRef.current, sync: syncGatesRef.current };
    for (const lot of lots) {
      if (!chosenSet.has(lot.gate)) continue;
      draftRef.current.delete(lot.id);
      draftHistoryRef.current.delete(lot.id);
    }
    setBoardCardOrder((current) => new Map([...current].filter(([key]) => !chosenSet.has((JSON.parse(key) as [string, string])[0]))));
    setLiveGates(new Set([...previous.reset, ...chosen]), new Set([...previous.sync].filter((gate) => !chosenSet.has(gate))));
    void load(true, "keep", chosenSet).then((ok) => {
      if (ok) {
        setResetModalOpen(false);
        setUndoStack([]);
        setRedoStack([]);
        setSelectedLotId(null);
        setSelectedLotIds(new Set());
        setPendingMove(null);
        setDraggedLot(null);
        setHoverTargetDate(null);
        setPlanMode("planned");
        toast.success(`Reset ${chosen.join(", ")} to Required. Review the draft and click Save.`);
      } else if (ok === false) {
        setLiveGates(previous.reset, previous.sync);
      }
    });
  }, [lots, load, setLiveGates]);

  useEffect(() => {
    draftRef.current = new Map(
      lots.filter((lot) => lot.plannedDate !== (resetGates.has(lot.gate) ? lot.baseDate : lot.savedDate)).map((lot) => [lot.id, lot.plannedDate])
    );
    draftHistoryRef.current = new Map(lots.flatMap((lot) => {
      const entries = lot.moveHistory?.filter((entry) => !entry.revision) ?? [];
      return entries.length ? [[lot.id, entries] as const] : [];
    }));
  }, [lots, resetGates]);

  const today = data?.today ?? dayjs().format("YYYY-MM-DD");
  const activeCapacity = useMemo(
    () => (data ? resolveCapacityForCategory(data, category, false) : {}),
    [data, category]
  );
  const categoryData = useMemo(
    () =>
      data
        ? {
            ...data,
            capacity: activeCapacity,
            requiredCapacity: resolveCapacityForCategory(data, category, true),
          }
        : null,
    [data, activeCapacity, category]
  );
  const gates = useMemo(() => data?.gates ?? [], [data]);
  const gateNames = useMemo(() => gates.map((item) => item.gate), [gates]);
  const visibleGridGates = useMemo(
    () => gates.filter((gate) => gateInCategory(gate.gate, gate.group, category)),
    [gates, category]
  );

  // Follow the process group: SMT works on the SMT gates, FPC-GEN on FVAC/FADL/FIN, FPC-AUTO on the AT- gates.
  useEffect(() => {
    if (!gates.length) return;
    setBoardGate((current) => {
      const info = gates.find((gate) => gate.gate === current);
      if (info && gateInCategory(info.gate, info.group, category)) return current;
      return (gates.find((gate) => gateInCategory(gate.gate, gate.group, category)) ?? gates[0]).gate;
    });
  }, [category, gates]);

  // Count arrivals using Summary Gate's process filter and distinct physical-lot rules.
  const grid = useMemo(() => (data ? buildGrid(data, lots, false, category) : []), [data, lots, category]);
  // Moves change planned dates only; the Required grid is rebuilt when its own inputs change.
  const requiredKey = useMemo(() => requiredGridSignature(lots), [lots]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `lots` is covered by requiredKey
  const requiredGrid = useMemo(() => (data ? buildGrid(data, lots, true, category) : []), [data, requiredKey, category]);
  const plannedIndex = useMemo(() => plannedDateIndex(lots, data ?? undefined), [lots, data]);

  const rangeDates = useMemo(() => new Set(grid.map((day) => day.date)), [grid]);
  const savedBoardCardOrder = useMemo(() => readBoardCardOrder(data?.boardCardOrder), [data]);
  // Gates after Reset to Required start from the default order; the others from their saved order.
  const effectiveBoardCardOrder = useMemo(
    () => new Map([
      ...[...savedBoardCardOrder].filter(([key]) => !resetGates.has((JSON.parse(key) as [string, string])[0])),
      ...boardCardOrder,
    ]), [savedBoardCardOrder, boardCardOrder, resetGates]
  );
  const allCategoryBoardLots = useMemo(
    () => data ? applyBoardCardOrder(buildBoardLots(data, lots, "ALL"), effectiveBoardCardOrder) : [],
    [data, lots, effectiveBoardCardOrder]
  );
  const allBoardLots = useMemo(
    () => !data ? [] : category === "ALL" ? allCategoryBoardLots : applyBoardCardOrder(buildBoardLots(data, lots, category), effectiveBoardCardOrder),
    [data, lots, category, effectiveBoardCardOrder, allCategoryBoardLots]
  );
  const gateLots = useMemo(
    () => allBoardLots.filter((lot) => lot.gate === boardGate && !lot.passedGate),
    [allBoardLots, boardGate]
  );
  const boardLots = useMemo(
    () => gateLots.filter((lot) => rangeDates.has(lot.plannedDate)),
    [gateLots, rangeDates]
  );
  const selectedLot = useMemo(
    () => allBoardLots.find((lot) => lot.id === selectedLotId) ?? null,
    [allBoardLots, selectedLotId]
  );

  const activeMovingLots = useMemo(() => {
    if (draggedLot) {
      return selectedLotIds.has(draggedLot.id)
        ? boardLots.filter((lot) => selectedLotIds.has(lot.id))
        : [draggedLot];
    }
    return pendingMove?.lots || [];
  }, [draggedLot, selectedLotIds, boardLots, pendingMove]);
  const activePreviewTargetDate = hoverTargetDate || pendingMove?.targetDate || null;

  // Allocate shifts on ALL lots (matching Planning In Gate) because gate capacity is shared across categories.
  const baseShiftAllocations = useMemo(
    () => data ? allocateBoardShifts(data, allCategoryBoardLots, { excludePassed: true }) : new Map<string, BoardShiftAllocation>(),
    [data, allCategoryBoardLots]
  );

  // Dragging across columns changes the target often; the heavy preview follows it at lower priority,
  // and each target date is computed once per drag (dragging back to a date reuses its result).
  const deferredPreviewTargetDate = useDeferredValue(activePreviewTargetDate);
  const previewTarget = activeMovingLots.length > 0 ? deferredPreviewTargetDate : null;
  const previewCache = useMemo(
    () => new Map<string, { grid: DayGateLoad[]; shifts: Map<string, BoardShiftAllocation> }>(),
    // A new, empty cache whenever anything except the target date changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, grid, lots, allCategoryBoardLots, category, effectiveBoardCardOrder, activeMovingLots]
  );
  const movePreview = useMemo(() => {
    if (!data || !previewTarget) return null;
    const cached = previewCache.get(previewTarget);
    if (cached) return cached;
    const ids = new Set(activeMovingLots.flatMap((lot) => lot.sourceIds || [lot.id]));
    const entry = {
      grid: computeMovePreview(data, grid, lots, activeMovingLots, previewTarget, category).previewGrid,
      shifts: allocatePreviewMoveShifts(data, lots, ids, previewTarget, effectiveBoardCardOrder, baseShiftAllocations),
    };
    previewCache.set(previewTarget, entry);
    return entry;
  }, [previewCache, previewTarget, data, lots, grid, category, effectiveBoardCardOrder, activeMovingLots, baseShiftAllocations]);

  const shiftAllocations = movePreview?.shifts ?? baseShiftAllocations;
  const displayGrid = movePreview?.grid ?? grid;

  const kpis = useMemo(
    () => calculateKpis(grid, requiredGrid, lots, data ?? undefined, { category, visibleGates: visibleGridGates }),
    [grid, requiredGrid, lots, data, category, visibleGridGates]
  );
  const saveMissingPlanningCards = useMemo(() => {
    if (category === "ALL") return kpis.missingPlanningCards;
    return lots.filter(
      (lot) => !lot.passedGate && isMoved(lot) && (!data || lot.plannedDate >= data.today) && (lot.loadMin === null || (data && !occupancyWindow(data, lot)))
    ).length;
  }, [category, kpis.missingPlanningCards, lots, data]);
  const saveKpis = useMemo(() => {
    if (!saveModalOpen || category === "ALL" || !data) return kpis;
    return calculateKpis(
      buildGrid(data, lots, false, "ALL"),
      buildGrid(data, lots, true, "ALL"),
      lots,
      data
    );
  }, [saveModalOpen, category, data, lots, kpis]);
  const draftChangesCount = useMemo(() => {
    const movedLots = lots.filter((lot) => lot.plannedDate !== (resetGates.has(lot.gate) ? lot.baseDate : lot.savedDate)).length;
    return movedLots + boardCardOrder.size;
  }, [lots, resetGates, boardCardOrder]);
  // Unsaved changes per gate: drives the gate dots on the board and the gate choice in Save.
  const gateDrafts = useMemo(() => {
    if (!data) return [];
    const boardLotsForOrder = boardCardOrder.size > 0 ? buildBoardLots(data, lots) : [];
    return summarizeGateDrafts(lots, boardLotsForOrder, savedBoardCardOrder, effectiveBoardCardOrder,
      boardCardOrder.keys(), gateNames, resetGates, syncGates);
  }, [data, lots, boardCardOrder, savedBoardCardOrder, effectiveBoardCardOrder, gateNames, resetGates, syncGates]);
  const dirtyGates = useMemo(() => new Set(gateDrafts.map((item) => item.gate)), [gateDrafts]);
  const isDraftModified = useMemo(() => {
    if (resetGates.size > 0 || syncGates.size > 0) return true;
    if (lots.some((lot) => lot.plannedDate !== lot.savedDate)) return true;
    if (!data || boardCardOrder.size === 0) return false;
    const board = buildBoardLots(data, lots);
    const saved = applyBoardCardOrder(board, savedBoardCardOrder);
    return applyBoardCardOrder(board, effectiveBoardCardOrder).some((lot, index) => lot.id !== saved[index].id);
  }, [lots, data, boardCardOrder, savedBoardCardOrder, effectiveBoardCardOrder, resetGates, syncGates]);

  // Warn before closing or reloading browser tab when there are unsaved draft edits
  useEffect(() => {
    if (readOnly || !isDraftModified) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [readOnly, isDraftModified]);

  const handleDiscardDraft = useCallback(() => {
    if (readOnly || !data || loading || saving) return;
    const needReloadLocked = resetGatesRef.current.size > 0 || syncGatesRef.current.size > 0;
    setJustAddedLotKeys(new Set());
    draftRef.current = new Map();
    draftHistoryRef.current = new Map();
    setBoardCardOrder(new Map());
    setUndoStack([]);
    setRedoStack([]);
    setSelectedLotId(null);
    setSelectedLotIds(new Set());
    setPendingMove(null);
    setPendingReorder(null);
    setDraggedLot(null);
    setHoverTargetDate(null);
    if (needReloadLocked) {
      void load(true, "saved");
    } else {
      setLots(data.cards.map(toLotItem));
    }
    toast.success("Unsaved draft discarded. Every gate is back on its saved plan.");
  }, [readOnly, data, loading, saving, load]);

  const handleUndo = useCallback(() => {
    if (readOnly || loading || saving) return;
    const current = undoStackRef.current;
    if (current.length === 0) return;
    const top = current[current.length - 1];
    setUndoStack(current.slice(0, -1));
    setRedoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_STEPS - 1)),
      { id: top.id, undoLabel: top.undoLabel, redoLabel: top.redoLabel, lots, boardCardOrder: new Map(boardCardOrder) },
    ]);
    setLots(top.lots);
    setBoardCardOrder(top.boardCardOrder);
    setPendingMove(null);
    setPendingReorder(null);
    setSelectedLotIds(new Set());
    toast.success(`Undone: ${top.undoLabel}`, { id: "undo-redo", duration: 2500 });
  }, [readOnly, loading, saving, lots, boardCardOrder]);

  const handleRedo = useCallback(() => {
    if (readOnly || loading || saving) return;
    const current = redoStackRef.current;
    if (current.length === 0) return;
    const top = current[current.length - 1];
    setRedoStack(current.slice(0, -1));
    setUndoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_STEPS - 1)),
      { id: top.id, undoLabel: top.undoLabel, redoLabel: top.redoLabel, lots, boardCardOrder: new Map(boardCardOrder) },
    ]);
    setLots(top.lots);
    setBoardCardOrder(top.boardCardOrder);
    setPendingMove(null);
    setPendingReorder(null);
    setSelectedLotIds(new Set());
    toast.success(`Redone: ${top.redoLabel}`, { id: "undo-redo", duration: 2500 });
  }, [readOnly, loading, saving, lots, boardCardOrder]);

  // Ctrl+Z (Undo) and Ctrl+Y / Ctrl+Shift+Z (Redo) shortcuts
  useEffect(() => {
    if (readOnly || preview || (undoStack.length === 0 && redoStack.length === 0)) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (saveModalOpen || capacityModalOpen || historyModalOpen || resetModalOpen || updateLotsModalOpen) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest("input, textarea, select") || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        if (redoStackRef.current.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [readOnly, preview, undoStack.length, redoStack.length, saveModalOpen, capacityModalOpen, historyModalOpen, resetModalOpen, updateLotsModalOpen, handleUndo, handleRedo]);

  const editingScopes = useMemo(() => {
    const scopes: EditingScope[] = [...capacityEditingScopes];
    const planScope = (gate: string, date: string) => scopes.push({ kind: "plan", gate, date });
    for (const lot of lots) if (lot.plannedDate !== lot.savedDate) {
      planScope(lot.gate, lot.savedDate);
      planScope(lot.gate, lot.plannedDate);
    }
    if (isDraftModified) for (const key of boardCardOrder.keys()) {
      const [gate, date] = JSON.parse(key) as [string, string];
      planScope(gate, date);
    }
    for (const lot of pendingMove?.lots ?? []) {
      planScope(lot.gate, lot.plannedDate);
      planScope(lot.gate, pendingMove!.targetDate);
    }
    for (const lot of pendingReorder?.before ?? []) planScope(lot.gate, lot.plannedDate);
    if (draggedLot) {
      planScope(draggedLot.gate, draggedLot.plannedDate);
      if (hoverTargetDate) planScope(draggedLot.gate, hoverTargetDate);
    }
    return uniqueScopes(scopes);
  }, [capacityEditingScopes, lots, isDraftModified, boardCardOrder, pendingMove, pendingReorder, draggedLot, hoverTargetDate]);
  const liveActivity = useMemo<LiveBoardActivity | null>(() => {
    if (readOnly || preview || planMode !== "planned" || !boardGate) return null;
    const labelOf = (items: readonly LotItem[]) => {
      if (items.length === 0) return null;
      const first = items[0];
      return items.length > 1
        ? `${first.product} +${items.length - 1}`
        : `${first.product} · ${first.label}`;
    };
    if (draggedLot) {
      const moving = activeMovingLots.length > 0 ? activeMovingLots : [draggedLot];
      return {
        gate: draggedLot.gate,
        action: "dragging",
        cardKeys: moving.slice(0, 64).map(cardPresenceKey),
        primaryLabel: labelOf(moving),
        targetDate: hoverTargetDate,
        reorderCardKey: reorderHoverTarget ? cardPresenceKey(reorderHoverTarget.lot) : null,
        reorderPosition: reorderHoverTarget ? reorderHoverTarget.position : null,
      };
    }
    if (pendingMove && pendingMove.lots.length > 0) {
      return {
        gate: pendingMove.lots[0].gate,
        action: "dragging",
        cardKeys: pendingMove.lots.slice(0, 64).map(cardPresenceKey),
        primaryLabel: labelOf(pendingMove.lots),
        targetDate: pendingMove.targetDate,
        reorderCardKey: null,
        reorderPosition: null,
      };
    }
    if (pendingReorder && pendingReorder.before.length > 0) {
      const movingSet = new Set(pendingReorder.movingIds);
      const movingLots = pendingReorder.before.filter((lot) => movingSet.has(lot.id));
      const targetLot = pendingReorder.before.find((lot) => lot.id === pendingReorder.targetId) ?? null;
      return {
        gate: pendingReorder.before[0].gate,
        action: "dragging",
        cardKeys: movingLots.slice(0, 64).map(cardPresenceKey),
        primaryLabel: labelOf(movingLots),
        targetDate: null,
        reorderCardKey: targetLot ? cardPresenceKey(targetLot) : null,
        reorderPosition: targetLot ? pendingReorder.position : null,
      };
    }
    if (selectedLotIds.size > 0) {
      const batchLots = boardLots.filter((lot) => selectedLotIds.has(lot.id));
      if (batchLots.length > 0) {
        return {
          gate: boardGate,
          action: "selecting",
          cardKeys: batchLots.slice(0, 64).map(cardPresenceKey),
          primaryLabel: labelOf(batchLots),
          targetDate: null,
          reorderCardKey: null,
          reorderPosition: null,
        };
      }
    }
    if (selectedLot && selectedLot.gate === boardGate) {
      return {
        gate: boardGate,
        action: "selecting",
        cardKeys: [cardPresenceKey(selectedLot)],
        primaryLabel: labelOf([selectedLot]),
        targetDate: null,
        reorderCardKey: null,
        reorderPosition: null,
      };
    }
    if (focusedBoardLot && focusedBoardLot.gate === boardGate) {
      return {
        gate: boardGate,
        action: "selecting",
        cardKeys: [cardPresenceKey(focusedBoardLot)],
        primaryLabel: labelOf([focusedBoardLot]),
        targetDate: null,
        reorderCardKey: null,
        reorderPosition: null,
      };
    }
    return {
      gate: boardGate,
      action: "viewing",
      cardKeys: [],
      primaryLabel: null,
      targetDate: null,
      reorderCardKey: null,
      reorderPosition: null,
    };
  }, [
    readOnly,
    preview,
    planMode,
    boardGate,
    draggedLot,
    activeMovingLots,
    hoverTargetDate,
    reorderHoverTarget,
    pendingMove,
    pendingReorder,
    selectedLotIds,
    boardLots,
    selectedLot,
    focusedBoardLot,
  ]);
  const presence = useEditingPresence(editingScopes, !readOnly && !preview, liveActivity);

  // A card can only land on a day from today on which its gate is open.
  const isValidMoveTarget = useCallback(
    (gate: string, targetDate: string) => {
      const day = activeCapacity[gate]?.[targetDate];
      return Boolean(day && !day.off && targetDate >= today);
    },
    [activeCapacity, today]
  );

  const handleStageReorder = useCallback((movingIds: string[], targetId: string, position: "before" | "after") => {
    if (saving || loading || readOnly || !data) return;
    const board = buildBoardLots(data, lots);
    const next = reorderBoardCards(board, effectiveBoardCardOrder, movingIds, targetId, position);
    if (next === effectiveBoardCardOrder) return;
    const target = board.find((lot) => lot.id === targetId)!;
    const sameDay = (lot: LotItem) => lot.gate === target.gate && lot.plannedDate === target.plannedDate;
    setDraggedLot(null);
    setHoverTargetDate(null);
    // Leveling (moving/reordering cards) requires a planner login.
    void requirePlanner(() => {
      setSelectedLotId(null);
      setPendingReorder({ movingIds, targetId, position,
        before: applyBoardCardOrder(board, effectiveBoardCardOrder).filter(sameDay),
        after: applyBoardCardOrder(board, next).filter(sameDay) });
    });
  }, [saving, loading, readOnly, data, lots, effectiveBoardCardOrder, requirePlanner]);

  const dayPositions = useMemo(() => {
    const groups = new Map<string, LotItem[]>();
    for (const lot of allBoardLots) {
      if (lot.passedGate) continue;
      const key = `${lot.gate}|${lot.plannedDate}`;
      const list = groups.get(key) ?? [];
      list.push(lot);
      groups.set(key, list);
    }
    const map = new Map<string, { position: number; total: number }>();
    for (const list of groups.values()) {
      list.forEach((lot, idx) => map.set(lot.id, { position: idx + 1, total: list.length }));
    }
    return map;
  }, [allBoardLots]);

  const handleStageReorderToPosition = useCallback((lot: LotItem, targetPosition: number) => {
    const sameDay = allBoardLots.filter(
      (item) => !item.passedGate && item.gate === lot.gate && item.plannedDate === lot.plannedDate
    );
    const currentIndex = sameDay.findIndex((item) => item.id === lot.id);
    if (currentIndex < 0 || sameDay.length < 2) return;
    const clampedIndex = Math.max(0, Math.min(sameDay.length - 1, Math.trunc(targetPosition) - 1));
    if (clampedIndex === currentIndex) return;
    const target = sameDay[clampedIndex];
    handleStageReorder([lot.id], target.id, clampedIndex < currentIndex ? "before" : "after");
  }, [allBoardLots, handleStageReorder]);

  const handleConfirmReorder = useCallback(() => {
    if (saving || loading || readOnly || !data || !pendingReorder) return;
    if (!canEditPlanning) {
      void requirePlanner();
      return;
    }
    const { movingIds, targetId, position, before } = pendingReorder;
    const board = buildBoardLots(data, lots);
    const ordered = applyBoardCardOrder(board, effectiveBoardCardOrder);
    const currentDay = ordered.filter((lot) => lot.gate === before[0].gate && lot.plannedDate === before[0].plannedDate);
    // Do not apply a confirmation to cards whose order or merged source allocations have changed.
    if (currentDay.length !== before.length || currentDay.some((lot, index) =>
      lot.id !== before[index].id || JSON.stringify(lot.sourceIds) !== JSON.stringify(before[index].sourceIds))) {
      setPendingReorder(null);
      toast.error("The selected cards or their order have changed. Please try again.");
      return;
    }
    const next = reorderBoardCards(board, effectiveBoardCardOrder, movingIds, targetId, position);
    if (next === effectiveBoardCardOrder) {
      setPendingReorder(null);
      return;
    }
    const timestamp = Date.now();
    const reorderEventId = `mh-order-${timestamp}-${++moveSequenceRef.current}`;
    const history = reorderMoveHistory(ordered, applyBoardCardOrder(board, next), movingIds,
      { id: reorderEventId, changedAt: new Date(timestamp).toISOString(),
        changedBy: `${user?.full_name || user?.username || "Planner"} · Draft` });
    const dayStr = dayjs(before[0].plannedDate).format("DD/MM");
    let undoLabel = `${movingIds.length} lots · ${dayStr} (revert order)`;
    let redoLabel = `${movingIds.length} lots · ${dayStr} (reorder)`;
    if (movingIds.length === 1) {
      const movedId = movingIds[0];
      const beforePos = before.findIndex((item) => item.id === movedId) + 1;
      const afterPos = pendingReorder.after.findIndex((item) => item.id === movedId) + 1;
      const movedLot = before.find((item) => item.id === movedId);
      const lotLabel = movedLot?.label ?? "1 lot";
      if (beforePos > 0 && afterPos > 0) {
        undoLabel = `${lotLabel} · ${dayStr} (pos ${afterPos} → ${beforePos})`;
        redoLabel = `${lotLabel} · ${dayStr} (pos ${beforePos} → ${afterPos})`;
      }
    }
    setUndoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_STEPS - 1)),
      { id: reorderEventId, undoLabel, redoLabel, lots, boardCardOrder: new Map(boardCardOrder) },
    ]);
    setRedoStack([]);
    setBoardCardOrder((current) => new Map([...current,
      ...[...next].filter(([key, ids]) => ids !== effectiveBoardCardOrder.get(key))]));
    setLots((current) => appendMoveHistory(current, history));
    setPendingReorder(null);
  }, [saving, loading, readOnly, data, lots, boardCardOrder, effectiveBoardCardOrder, pendingReorder, user, canEditPlanning, requirePlanner]);

  // Stage the whole group without changing dates until the confirmation succeeds.
  const handleStageMoveLots = useCallback(
    (lotsToStage: LotItem[], targetDate: string) => {
      if (readOnly) return;
      setDraggedLot(null);
      setHoverTargetDate(null);
      const ids = new Set(lotsToStage.flatMap((lot) => lot.sourceIds || [lot.id]));
      const currentLots = expandBoardLots(lots, lotsToStage);
      if (currentLots.length !== ids.size || new Set(currentLots.map((lot) => lot.gate)).size > 1 ||
        currentLots.some((lot) => lotKind(lot) === "unidentified" || lot.loadMin === null || !isValidMoveTarget(lot.gate, targetDate) || !data || !occupancyWindow(data, lot, targetDate))) {
        toast.error("Choose an open arrival day with valid lead time and normal minutes.");
        return;
      }
      const changedLots = lotsToStage.filter((lot) => lot.plannedDate !== targetDate);
      if (changedLots.length === 0) return;
      // Leveling (moving cards) requires a planner login.
      void requirePlanner(() => {
        setSelectedLotId(null);
        setPendingMove({ lots: changedLots, targetDate });
      });
    },
    [lots, isValidMoveTarget, data, readOnly, requirePlanner]
  );

  const handleStageMoveLot = useCallback((lot: LotItem, targetDate: string) => {
    handleStageMoveLots([lot], targetDate);
  }, [handleStageMoveLots]);

  const handleSelectGridCell = useCallback(
    (gateId: string | null, dateStr: string | null) => {
      setSelectedGridGate(gateId);
      setSelectedGridDate(dateStr);
      // The board shows one gate at a time; picking a gate in the grid switches it.
      if (gateId) {
        setBoardGate(gateId);
        setSelectedLotIds(new Set());
      }
      // Grid and board use the same arrival date and process filter.
      setFocusedBoardDate(dateStr);
    },
    []
  );

  // Clear Gate Load by Day focus when clicking any blank space or pressing Escape
  useEffect(() => {
    if (!selectedGridGate && !selectedGridDate && !focusedBoardDate) return;

    const handleDocumentPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("[data-grid-focus-keep]")) return;
      if (target.closest("button, a, input, select, textarea, [role='dialog']")) return;

      setSelectedGridGate(null);
      setSelectedGridDate(null);
      setFocusedBoardDate(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedGridGate(null);
        setSelectedGridDate(null);
        setFocusedBoardDate(null);
      }
    };

    document.addEventListener("mousedown", handleDocumentPointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleDocumentPointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [selectedGridGate, selectedGridDate, focusedBoardDate]);

  const handleMoveLots = useCallback(
    (lotsToMove: LotItem[], targetDate: string) => {
      if (readOnly) return;
      if (!canEditPlanning) {
        void requirePlanner();
        return;
      }
      const ids = new Set(lotsToMove.flatMap((lot) => lot.sourceIds || [lot.id]));
      const stagedDates = new Map(lotsToMove.flatMap((lot) => (lot.sourceIds || [lot.id]).map((id) => [id, lot.plannedDate] as const)));
      const currentLots = expandBoardLots(lots, lotsToMove);
      if (currentLots.length !== ids.size || currentLots.some((lot) =>
        lot.plannedDate !== stagedDates.get(lot.id) || !isValidMoveTarget(lot.gate, targetDate) || !data || !occupancyWindow(data, lot, targetDate))) {
        toast.error("The selected cards or target date are no longer available.");
        return;
      }
      const moveTimestamp = Date.now();
      const eventId = `mh-${moveTimestamp}-${++moveSequenceRef.current}`;
      const boardIds = new Map(lotsToMove.flatMap((lot) => (lot.sourceIds ?? [lot.id]).map((id) => [id, lot.id] as const)));
      const changedAt = new Date(moveTimestamp).toISOString();
      const changedBy = `${user?.full_name || user?.username || "Planner"} · Draft`;
      const toStr = dayjs(targetDate).format("DD/MM");
      const fromDates = Array.from(new Set(lotsToMove.map((lot) => lot.plannedDate)));
      const subject = lotsToMove.length === 1 ? lotsToMove[0].label : `${lotsToMove.length} lots`;
      const undoLabel =
        fromDates.length === 1
          ? `${subject} · ${toStr} → ${dayjs(fromDates[0]).format("DD/MM")}`
          : `${subject} · ${toStr} → previous dates`;
      const redoLabel =
        fromDates.length === 1
          ? `${subject} · ${dayjs(fromDates[0]).format("DD/MM")} → ${toStr}`
          : `${subject} → ${toStr}`;
      setUndoStack((prev) => [
        ...prev.slice(-(MAX_UNDO_STEPS - 1)),
        { id: eventId, undoLabel, redoLabel, lots, boardCardOrder: new Map(boardCardOrder) },
      ]);
      setRedoStack([]);
      setLots((prevLots) => prevLots.map((lot) => {
        if (!ids.has(lot.id) || lot.plannedDate === targetDate) return lot;
        const shiftDays = dayjs(targetDate).diff(dayjs(lot.plannedDate), "day");
        return {
          ...lot,
          plannedDate: targetDate,
          moveHistory: [{
            id: `${eventId}-${boardIds.get(lot.id) ?? lot.id}`,
            kind: "date" as const,
            fromDate: lot.plannedDate,
            toDate: targetDate,
            changedAt,
            changedBy,
            note: shiftDays < 0 ? `Pulled ${Math.abs(shiftDays)}d earlier` : `Pushed +${shiftDays}d later`,
          }, ...(lot.moveHistory || [])],
        };
      }));
      setSelectedLotIds(new Set());
      setPendingMove(null);
      toast.success(
        `${lotsToMove.length} arrival card(s) moved to ${dayjs(targetDate).format("DD/MM/YYYY")} at ${currentLots[0].gate}`,
        { id: "move-lots", duration: 2500 }
      );
    },
    [lots, boardCardOrder, isValidMoveTarget, user, data, plannedIndex, readOnly, canEditPlanning, requirePlanner]
  );

  // Each chosen gate is saved as its own revision; the other gates keep their draft.
  const handleConfirmSave = useCallback(
    async (reason: string, selectedGates: readonly string[]) => {
      if (!data || saving || readOnly || selectedGates.length === 0) return;
      await requirePlanner(async () => {
        setSaving(true);
        try {
          const chosen = new Set(selectedGates);
          const revisionOf = (gate: string) => data.revisions.find((item) => item.gate === gate)?.revision ?? 0;
          // Only moved cards are stored; unmoved cards keep following the gate's saved source rows.
          const entries = buildGateSaveEntries(
            lots,
            buildBoardLots(data, lots),
            effectiveBoardCardOrder,
            today,
            [...chosen],
            revisionOf,
            (gate) => gateMode(gate, resetGatesRef.current, syncGatesRef.current),
            (gate) => syncLotsByGateRef.current[gate],
          );
          const result = await saveGates(entries, reason);
          setSaveModalOpen(false);
          for (const lot of lots) {
            if (!chosen.has(lot.gate)) continue;
            draftRef.current.delete(lot.id);
            draftHistoryRef.current.delete(lot.id);
          }
          const remainingOrder = new Map([...boardCardOrder].filter(([key]) => !chosen.has((JSON.parse(key) as [string, string])[0])));
          const without = (set: ReadonlySet<string>) => new Set([...set].filter((gate) => !chosen.has(gate)));
          setLiveGates(without(resetGatesRef.current), without(syncGatesRef.current));
          setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => !chosen.has(key.split("|")[0]))));
          const kept = gateDrafts.some((item) => !chosen.has(item.gate));
          toast.success([
            result.saved.length ? `Saved ${result.saved.map((item) => `${item.gate} r${item.revision}`).join(", ")}.` : null,
            result.unchanged.length ? `${result.unchanged.join(", ")} had no changes.` : null,
            kept ? "Unsaved changes on other gates are kept as draft." : null,
          ].filter(Boolean).join(" "), { duration: 4000 });
          await load(true, "keep");
          setBoardCardOrder(remainingOrder);
          // Undo steps hold whole-board snapshots and could bring back the saved gates' old draft.
          setUndoStack([]);
          setRedoStack([]);
        } catch (error) {
          const failed = toApiFailure(error);
          // Another planner saved one of these gates first, or Summary Gate changed: the board reloads by
          // itself and keeps the draft. Reloading the browser page would lose the draft, so do not ask for it.
          if (failed.code === "GATE_REVISION_CONFLICT" || failed.code === "WORK_NOT_FOUND") {
            toast.error(failed.code === "WORK_NOT_FOUND"
              ? "Nothing was saved: Summary Gate changed while you were editing. The board has been refreshed and your draft kept. Check it and click Save again."
              : "Nothing was saved: someone else saved one of these gates first. The board has been refreshed with their plan and your draft kept. Check it and click Save again.",
            { duration: 8000 });
            setSaveModalOpen(false);
            void load(true);
          } else {
            toast.error(failed.message, { duration: 6000 });
          }
        } finally {
          setSaving(false);
        }
      });
    },
    [data, saving, requirePlanner, lots, today, load, effectiveBoardCardOrder, readOnly, gateDrafts, boardCardOrder, setLiveGates]
  );

  // After a restore in gate History: that gate drops its draft and reloads on its new revision.
  const handleRestored = useCallback((gate: string) => {
    for (const lot of lots) {
      if (lot.gate !== gate) continue;
      draftRef.current.delete(lot.id);
      draftHistoryRef.current.delete(lot.id);
    }
    setBoardCardOrder((current) => new Map([...current].filter(([key]) => (JSON.parse(key) as [string, string])[0] !== gate)));
    const without = (set: ReadonlySet<string>) => new Set([...set].filter((item) => item !== gate));
    setLiveGates(without(resetGatesRef.current), without(syncGatesRef.current));
    setUndoStack([]);
    setRedoStack([]);
    void load(true, "keep");
  }, [lots, load, setLiveGates]);

  // Stable callbacks and values for the memoized grid, board, cards and side panel.
  const handlePlanModeChange = useCallback((mode: PlanMode) => {
    setPlanMode(mode);
    if (mode === "required") {
      setSelectedLotId(null);
      setSelectedLotIds(new Set());
      setPendingMove(null);
      setDraggedLot(null);
      setHoverTargetDate(null);
    }
  }, []);
  const handleBoardGateChange = useCallback((gate: string) => {
    setBoardGate(gate);
    setSelectedLotIds(new Set());
  }, []);
  const handleSelectLot = useCallback((lot: LotItem) => setSelectedLotId((prev) => (prev === lot.id ? null : lot.id)), []);
  const handleSelectionChange = useCallback((ids: string[]) => setSelectedLotIds(new Set(ids)), []);
  const handleToggleSelection = useCallback((id: string) => setSelectedLotIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const handleDragEnd = useCallback(() => setDraggedLot(null), []);
  const handleCloseLotDetail = useCallback(() => setSelectedLotId(null), []);
  const selectedLotGate = selectedLot?.gate;
  const handleOpenLotCapacity = useCallback(() => handleOpenCapacity(selectedLotGate, "standard"), [handleOpenCapacity, selectedLotGate]);
  const { beyondRangeCount, pastArrivalCount } = useMemo(() => {
    const first = grid[0]?.date ?? today;
    const last = grid[grid.length - 1]?.date ?? today;
    let beyond = 0;
    let past = 0;
    for (const lot of gateLots) {
      if (lot.plannedDate > last) beyond++;
      else if (lot.plannedDate < first) past++;
    }
    return { beyondRangeCount: beyond, pastArrivalCount: past };
  }, [gateLots, grid, today]);

  const dateRangeText = grid.length
    ? `${dayjs(grid[0].date).format("DD/MM")} - ${dayjs(grid[grid.length - 1].date).format("DD/MM/YYYY")}`
    : "-";

  // Keep the live editor mounted, including its unsaved dates, order and history.
  // A separate editor instance displays only the immutable server snapshot.
  if (preview) {
    const viewed = preview.revisions?.[0];
    const current = viewed ? data?.revisions.find((item) => item.gate === viewed.gate) : undefined;
    return <Capacity_Leveling key={viewed ? `${viewed.gate}:${viewed.revision}` : "preview"} snapshot={preview}
      activePlanLabel={current ? `${current.gate} r${current.revision}` : undefined} onExitPreview={() => setPreview(null)} onViewSnapshot={setPreview} />;
  }
  const viewedRevision = readOnly ? data?.revisions?.[0] : undefined;
  const syncOnlyGates = [...syncGates].filter((gate) => !resetGates.has(gate));

  return (
    <div className="planning-summary-gate flex flex-col gap-3 w-full">
      {readOnly && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        <span>
          Viewing {viewedRevision
            ? `${viewedRevision.gate} r${viewedRevision.revision} · saved ${formatPlanLabel(viewedRevision.savedAt)} by ${viewedRevision.savedByName}`
            : "a saved board"} · Read-only · Current: {activePlanLabel ?? "not saved"}
        </span>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>Saved Date Range</span>
          <input aria-label="History start date" type="date" className="input input-sm w-auto" value={data?.days[0]?.date ?? ""}
            min={snapshot?.days[0]?.date} max={data?.days.at(-1)?.date}
            onChange={(event) => {
              const start = event.target.value;
              const end = data?.days.at(-1)?.date;
              if (snapshot && end && start >= snapshot.days[0].date && start <= end)
                setData({ ...snapshot, days: snapshot.days.filter((day) => day.date >= start && day.date <= end) });
            }} />
          <span>to</span>
          <input aria-label="History end date" type="date" className="input input-sm w-auto" value={data?.days.at(-1)?.date ?? ""}
            min={data?.days[0]?.date} max={snapshot?.days.at(-1)?.date}
            onChange={(event) => {
              const end = event.target.value;
              const start = data?.days[0]?.date;
              if (snapshot && start && end >= start && end <= snapshot.days.at(-1)!.date)
                setData({ ...snapshot, days: snapshot.days.filter((day) => day.date >= start && day.date <= end) });
            }} />
        </div>
        <button type="button" onClick={onExitPreview} className="btn btn-sm rounded-lg">Back to Current Plan</button>
      </div>}
      {/* 1. Header Bar matching GateFilterBar */}
      <LevelingHeader
        readOnly={readOnly}
        category={category}
        onCategoryChange={(next) => {
          setCategory(next);
          setSelectedLotIds(new Set());
          setSelectedLotId(null);
          setPendingMove(null);
          setDraggedLot(null);
          setHoverTargetDate(null);
          setSelectedGridGate(null);
          setSelectedGridDate(null);
        }}
        dateRangeText={dateRangeText}
        onOpenCapacityModal={() => handleOpenCapacity(null, "standard")}
        onReload={() => void load(true)}
        isLoading={loading || saving}
        canReset={!readOnly && Boolean(data) && !loading && !saving}
        onResetRequired={() => {
          if (readOnly || loading || saving) return;
          void requirePlanner(() => {
            setSelectedLotId(null);
            setFailure(null);
            setResetModalOpen(true);
          });
        }}
        onSavePlan={() => {
          setSelectedLotId(null);
          setSaveModalOpen(true);
        }}
        canSave={!readOnly && Boolean(data) && !loading && !saving && saveMissingPlanningCards === 0}
        saveDisabledReason={
          readOnly
            ? "Viewing a historical plan snapshot (read-only)"
            : saveMissingPlanningCards > 0
            ? `Cannot save: ${saveMissingPlanningCards} card(s) are missing valid gate lead time or normal shift minutes`
            : loading || saving
            ? "Please wait while loading or saving…"
            : null
        }
        draftChangesCount={draftChangesCount}
        onDiscardDraft={handleDiscardDraft}
        pendingNewLots={pendingNewLots}
        onUpdateLots={handleOpenUpdateLotsModal}
        boardGate={boardGate}
        gateRevision={data?.revisions?.find((item) => item.gate === boardGate) ?? null}
        isDraftModified={isDraftModified}
        onOpenPlanHistory={() => {
          setSelectedLotId(null);
          setHistoryModalOpen(true);
        }}
      />

      {resetGates.size > 0 && !readOnly && <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
        Reset to Required · <strong>{[...resetGates].join(", ")}</strong> · Draft not saved. These gates were reset to source arrivals
        and default card order. Review any further changes, then click <strong>Save</strong>.
      </div>}
      {syncOnlyGates.length > 0 && !readOnly && <div role="status" className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
        Updated lots of <strong>{syncOnlyGates.join(", ")}</strong> from Summary Gate · Draft not saved. Existing moved dates were kept.
        Review % Load and click <strong>Save</strong> to save these gates, or <strong>Discard Draft</strong> to revert.
      </div>}
      {resetModalOpen && !readOnly && <ResetRequiredModal busy={loading} error={failure?.message}
        gates={gateNames} currentGate={boardGate}
        onCancel={() => setResetModalOpen(false)} onConfirm={handleConfirmReset} />}
      {updateLotsModalOpen && !readOnly && <UpdateLotsModal
        isOpen={updateLotsModalOpen}
        busy={loading}
        lots={pendingNewLotsList}
        dateRangeText={dateRangeText}
        draftChangesCount={draftChangesCount}
        gates={gateNames}
        currentGate={boardGate}
        onCancel={() => setUpdateLotsModalOpen(false)}
        onConfirm={handleConfirmUpdateLots}
      />}

      {failure && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="shrink-0 text-rose-600" />
            <span>
              {failure.message}
              {data ? " Showing the last loaded data." : ""}
            </span>
          </div>
          <button type="button" onClick={() => void load(true)}
            className="btn btn-xs h-8 rounded-lg border border-rose-300 bg-base-100 px-3 text-xs font-semibold text-rose-800">
            <RefreshCw size={13} />
            Try again
          </button>
        </div>
      )}

      {!data && loading && (
        <div className="rounded-2xl border border-base-300 bg-base-100 p-8 text-center text-sm text-base-content/60">
          Loading gate capacity and work from Summary Gate...
        </div>
      )}

      {data && (
        <>
          {/* 2. Gate Load Grid matching GateMatrixTable (with inline KPI badges) */}
          <GateLoadGrid
            gates={visibleGridGates}
            category={category}
            gridData={displayGrid}
            requiredGridData={requiredGrid}
            planMode={planMode}
            onPlanModeChange={handlePlanModeChange}
            kpis={kpis}
            selectedGate={selectedGridGate}
            boardGate={boardGate}
            selectedDate={selectedGridDate}
            onSelectCell={handleSelectGridCell}
          />

          {/* 3. Gate Arrival Board — Planned mode only; Required mode is a read-only comparison */}
          {planMode === "planned" && (
            <div className="w-full min-w-0">
              <ReleaseBoard
                readOnly={readOnly}
                category={category}
                gateRevision={data?.revisions?.find((item) => item.gate === boardGate) ?? null}
                gates={visibleGridGates}
                boardGate={boardGate}
                onBoardGateChange={handleBoardGateChange}
                dirtyGates={dirtyGates}
                lots={boardLots}
                shiftAllocations={shiftAllocations}
                data={categoryData!}
                beyondRangeCount={beyondRangeCount}
                pastArrivalCount={pastArrivalCount}
                gridData={grid}
                today={today}
                plannedIndex={plannedIndex}
                selectedLot={selectedLot}
                onSelectLot={handleSelectLot}
                selectedLotIds={selectedLotIds}
                onSelectionChange={handleSelectionChange}
                onToggleSelection={handleToggleSelection}
                onMoveLots={handleStageMoveLots}
                onReorderLots={handleStageReorder}
                dayPositions={dayPositions}
                draggedLot={draggedLot}
                onDragStart={setDraggedLot}
                onDragEnd={handleDragEnd}
                onHoverTargetDate={setHoverTargetDate}
                hoverTargetDate={hoverTargetDate}
                activeMovingLots={activeMovingLots}
                activePreviewTargetDate={activePreviewTargetDate}
                focusedDate={focusedBoardDate}
                newLotKeys={justAddedLotKeys}
                lotNotes={lotNotes}
                shiftNotes={shiftNotes}
                onShiftNoteChange={handleShiftNoteChange}
                isDraftModified={isDraftModified}
                canUndo={undoStack.length > 0}
                canRedo={redoStack.length > 0}
                undoLabel={undoStack[undoStack.length - 1]?.undoLabel ?? null}
                redoLabel={redoStack[redoStack.length - 1]?.redoLabel ?? null}
                onUndo={handleUndo}
                onRedo={handleRedo}
                editingPresence={!readOnly && <EditingPresence {...presence} scopes={editingScopes} username={user?.username} />}
                peerActivities={presence.activities}
                currentUsername={user?.username}
                onFocusedLotItemChange={setFocusedBoardLot}
                onReorderHoverChange={setReorderHoverTarget}
              />
            </div>
          )}

          {/* 4. Right Navigation Drawer (details of one card) */}
          <LotDetailSidePanel
            readOnly={readOnly}
            data={categoryData!}
            allLots={lots}
            category={category}
            lot={selectedLot}
            gridData={grid}
            capacity={activeCapacity}
            today={today}
            plannedIndex={plannedIndex}
            onApply={handleStageMoveLot}
            onCancel={handleCloseLotDetail}
            onOpenCapacityModal={handleOpenLotCapacity}
            queuePosition={selectedLot ? dayPositions.get(selectedLot.id) : undefined}
            onReorderToPosition={handleStageReorderToPosition}
            isDraggingCard={Boolean(draggedLot)}
            onLotNoteChange={handleLotNoteChange}
          />

          {/* Confirm popup when a card is dropped on another date */}
          {pendingReorder && <ConfirmReorderModal
            data={data}
            before={pendingReorder.before}
            after={pendingReorder.after}
            movingIds={pendingReorder.movingIds}
            onConfirm={handleConfirmReorder}
            onCancel={handleCancelReorder}
          />}
          <ConfirmMoveModal
            isOpen={Boolean(pendingMove)}
            data={data}
            category={category}
            lots={pendingMove?.lots || []}
            allLots={lots}
            targetDate={pendingMove?.targetDate || null}
            gridData={grid}
            plannedIndex={plannedIndex}
            onConfirm={handleMoveLots}
            onCancel={() => setPendingMove(null)}
          />

          <SavePlanModal
            isOpen={saveModalOpen}
            onClose={() => setSaveModalOpen(false)}
            onConfirmSave={(reason, selectedGates) => void handleConfirmSave(reason, selectedGates)}
            isSaving={saving}
            kpis={saveKpis}
            gateDrafts={gateDrafts}
            revisions={data.revisions}
            currentGate={boardGate}
            gates={gateNames}
            activeCategory={category}
            pendingNewLots={pendingNewLots}
          />
        </>
      )}

      {/* Capacity settings (usable even when work data could not be loaded) */}
      {historyModalOpen && <GateHistoryModal gates={gateNames.length ? gateNames : [boardGate]} initialGate={boardGate}
        dirtyGates={dirtyGates} onClose={() => setHistoryModalOpen(false)} onRestored={handleRestored} onPreview={(next) => {
        if (saving || loading) return;
        setHistoryModalOpen(false);
        setSelectedLotId(null);
        setSelectedLotIds(new Set());
        setPendingMove(null);
        setDraggedLot(null);
        setHoverTargetDate(null);
        (onViewSnapshot ?? setPreview)(next);
      }} />}
      <CapacityModal
        isOpen={capacityModalOpen}
        onEditingChange={setCapacityEditingScopes}
        onClose={() => setCapacityModalOpen(false)}
        onSaved={() => void load(true)}
        initialGate={capacityModalTarget.gate}
        initialCategory={category}
        initialTab={capacityModalTarget.tab}
        initialDate={capacityModalTarget.date}
      />
    </div>
  );
};

export default Capacity_Leveling;
