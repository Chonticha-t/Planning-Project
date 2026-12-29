import React, { startTransition, useState, useMemo, useCallback, useDeferredValue, useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import dayjs from "dayjs";
import toast from "react-hot-toast";
import { AlertTriangle, RefreshCw } from "lucide-react";

import "../../Planning_Summary_Gate/gateTheme.css";
import "../darkTheme.css";
import { fpcLineOf, gateInCategory, processGroupFromUrl } from "../../Planning_Summary_Gate/utils/gateUnits";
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
  GatePlanCheck,
} from "../types";
import {
  buildGrid,
  boardLotsInCategory,
  buildBoardLots,
  expandBoardLots,
  lotKind,
  calculateKpis,
  planCheckByGate,
  computeMovePreview,
  isMoved,
  isNeedWipLabel,
  INPUT_WIP_LABEL,
  lateLotsOn,
  moveWarning,
  occupancyWindow,
  plannedDateIndex,
  toCapacityLotItem,
  requiredGridSignature,
  resolveCapacityForCategory,
  formatPlanLabel,
  classifyPlanUpdates,
  LINE_MP_GATES,
  withMpPlan,
  type BoardCardCache,
} from "../utils/levelingCalculations";
import { allocateBoardShifts, allocatePreviewMoveShifts, mpDaysOn } from "../utils/boardShiftAllocation";
import {
  applyBoardCardOrder,
  flattenBoardNightCardIds,
  lotsOnDays,
  moveBoardCardsToShift,
  readBoardCardOrder,
  readBoardNightCards,
  reorderBoardCardsWithShift,
  sameNightSet,
  type BoardCardOrder,
  type BoardNightCardMap,
} from "../utils/boardCardOrder";
import { appendMoveHistory, mergeMoveHistory, reorderMoveHistory } from "../utils/moveHistory";
import { keepValidUndoSteps, readUndoSteps, storeUndoSteps, type UndoEntry } from "../utils/undoSteps";
import { buildGateSaveEntries, carryDraftToNewCards, draftCompareDate, gateMode, passedKeptMessage, summarizeGateDrafts } from "../utils/gateDraft";
import {
  applySharedDraftOp,
  fetchAllLotNotes,
  fetchLevelingData,
  fetchSharedDrafts,
  fetchShiftNotes,
  fetchSourceCheck,
  excludeNeedWip,
  restoreExcludedNeedWip,
  saveGates,
  shiftNoteKey,
  toApiFailure,
  type ApiFailure,
  type PlanUpdateItem,
  type SharedDraftMoveOpItem,
  type SharedDraftOpPayload,
  type SourceCheckLot,
} from "../hooks/api";
import {
  applyAllSharedDrafts,
  applyGateSharedDraft,
  buildSharedNewLotKeys,
  describeMissedChanges,
  gatesBehind,
  needWipEventMessage,
  type DraftVersions,
  type NeedWipEvent,
  type NoteUpdatedEvent,
  type PassedDraftLotNotice,
  type PlanSavedEvent,
  type SharedDraftEvent,
  type SharedGateDraft,
} from "../utils/sharedDraft";
import type { DraftQueueStatus } from "../utils/draftQueue";
import { draftSync, followDraftSync, type DraftSyncEvent } from "../utils/draftSync";

import { LevelingHeader } from "../components/LevelingHeader";
import { GateLoadGrid } from "../components/GateLoadGrid";
import { ReleaseBoard, type BoardJumpTarget } from "../components/ReleaseBoard";
import { LotDetailSidePanel } from "../components/LotDetailSidePanel";
import { shiftUse } from "../utils/mcTypes";
import { countsPeople, isMpGate, mpDays, mpWorseDays } from "../utils/mpLines";
import { GateDaySummaryCard } from "../components/GateDaySummaryCard";
import { ConfirmExcludeNeedWipModal } from "../components/ConfirmExcludeNeedWipModal";
import { dismissBoardToast, showBoardToast } from "../components/BoardToast";
import { CapacityModal } from "../components/CapacityModal";
import { SavePlanModal } from "../components/SavePlanModal";
import { ResetRequiredModal } from "../components/ResetRequiredModal";
import { PlanUpdatesPopover, type PlanUpdatesInitialFocus } from "../components/UpdateLotsModal";
import { findSameCard } from "../utils/lotUpdates";
import { buildSelectionFromItems, type UpdateLotsSelection } from "../utils/updateSelection";
import { DraftChangesPopover, type GateDraftDetail, type DraftMovedItem, type DraftReorderedDay, type DraftSyncedItem } from "../components/DraftChangesPopover";
import { UnstoredChangesNotice } from "../components/UnstoredChangesNotice";
import { GateHistoryModal } from "../components/GateHistoryModal";
import { useAuth } from "@/context/AuthContext";
import { Skeleton, SkeletonRegion } from "@/components/Skeleton";
import { useEditingPresence } from "../hooks/useEditingPresence";
import { useExtraMachines } from "../../Planning_In_Gate/hooks/useExtraMachines";
import { useGateMachines } from "../../Planning_In_Gate/hooks/useGateMachines";
import { factoryWorkDate } from "../../Planning_In_Gate/utils/todayRollover";
import { withCapacityChanges } from "../utils/capacityChanges";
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
/** How far ahead a machine can be added or stopped (DAYS_AHEAD in the backend's inGateExtraMachine.js). */
const CHANGES_DAYS_AHEAD = 90;
const SOURCE_CHECK_INTERVAL_MS = 60_000;

const formatGateList = (gates: readonly string[]): string =>
  gates.length <= 3 ? gates.join(", ") : `${gates.slice(0, 2).join(", ")} +${gates.length - 2}`;

const stepLabel = (step: UndoEntry | undefined, key: "undoLabel" | "redoLabel"): string | null =>
  step ? `${step.gate} · ${step[key]}` : null;

interface StagedReorder {
  mode: "card" | "shift";
  movingIds: string[];
  targetId?: string;
  position?: "before" | "after";
  targetShift: Shift | null;
  /** The day's cards in order, before and after the change. */
  before: LotItem[];
  after: LotItem[];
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
  // The process group lives in the URL (?cat=SMT), like Planning In Gate, so a refresh or a shared link keeps it.
  const [params, setParams] = useSearchParams();
  // A gate's history view holds that gate only: open it on the gate's own process group, and leave the live page's URL alone.
  const [snapshotCategory, setSnapshotCategory] = useState<ProcessCategory>(
    () => (snapshot?.gates.length !== 1 ? "EFPC_GEN"
      : snapshot.gates[0].group === "SMT" ? "SMT"
        : fpcLineOf(snapshot.gates[0].gate)));
  const category = readOnly ? snapshotCategory : processGroupFromUrl(params);
  const setCategory = useCallback((next: ProcessCategory) => {
    if (readOnly) {
      setSnapshotCategory(next);
      return;
    }
    setParams((current) => {
      const updated = new URLSearchParams(current);
      updated.set("cat", next);
      return updated;
    }, { replace: true });
  }, [readOnly, setParams]);
  const [planMode, setPlanMode] = useState<PlanMode>("planned");

  const [loadedData, setData] = useState<LevelingData | null>(snapshot ?? null);
  // Machines added or stopped on one date, here or in Planning In Gate, count in that date's capacity.
  // A saved version (snapshot) keeps the capacity it was opened with.
  const [changesFrom, changesTo] = useMemo(() => {
    const start = factoryWorkDate();
    return [start, dayjs(start).add(CHANGES_DAYS_AHEAD, "day").format("YYYY-MM-DD")];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new load may be on a new day
  }, [loadedData?.today]);
  const machineChanges = useExtraMachines(changesFrom, changesTo, !readOnly);
  const gateMachines = useGateMachines(!readOnly);
  const data = useMemo(
    () => (loadedData && !readOnly ? withCapacityChanges(loadedData, machineChanges.machines, gateMachines) : loadedData),
    [loadedData, readOnly, machineChanges.machines, gateMachines]
  );
  const dataRef = useRef<LevelingData | null>(data);
  dataRef.current = data;
  const [loading, setLoading] = useState(!snapshot);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [lots, setLots] = useState<LotItem[]>(() => snapshot?.cards.map(toCapacityLotItem) ?? []);
  // The board before a reload, so an unsaved draft can follow a lot whose card id changed.
  const lotsRef = useRef<LotItem[]>(lots);
  lotsRef.current = lots;
  // Saved/loaded baseline per card id (before shared draft overlays), used to re-apply live SSE drafts cleanly.
  const baselineByIdRef = useRef<Map<string, LotItem>>(
    new Map((snapshot?.cards.map(toCapacityLotItem) ?? []).map((lot) => [lot.id, lot]))
  );
  // Number of the last shared draft change each gate shows. The ref tells what is new; the state changes together
  // with the lots, so a Save always sends the number that belongs to the lots it carries.
  const sharedDraftSeqRef = useRef<Map<string, number>>(new Map());
  const [shownDraftSeqs, setShownDraftSeqs] = useState<ReadonlyMap<string, number>>(new Map());
  const noteDraftSeq = useCallback((gate: string, seq: number | null) => {
    if (seq === null) sharedDraftSeqRef.current.delete(gate);
    else sharedDraftSeqRef.current.set(gate, seq);
    setShownDraftSeqs(new Map(sharedDraftSeqRef.current));
  }, []);
  const presenceTabIdRef = useRef<string | null>(null);
  // Gates where a colleague's change arrived while one of ours was still on its way (see handleDraftSync).
  const overlappedGatesRef = useRef<Set<string>>(new Set());
  const [unstored, setUnstored] = useState<DraftQueueStatus>({ count: 0, waitingFor: null });
  const [passedDraftNotices, setPassedDraftNotices] = useState<PassedDraftLotNotice[]>([]);
  const [boardCardOrder, setBoardCardOrder] = useState<BoardCardOrder>(new Map());
  const boardCardOrderRef = useRef<BoardCardOrder>(boardCardOrder);
  boardCardOrderRef.current = boardCardOrder;
  const [boardNightCards, setBoardNightCards] = useState<BoardNightCardMap>(new Map());
  const boardNightCardsRef = useRef<BoardNightCardMap>(boardNightCards);
  boardNightCardsRef.current = boardNightCards;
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
  const [syncLotsByGate, setSyncLotsByGate] = useState<Readonly<Record<string, readonly string[]>>>({});
  const syncLotsByGateRef = useRef<Readonly<Record<string, readonly string[]>>>({});
  const [draftMetaByGate, setDraftMetaByGate] = useState<Readonly<Record<string, { updatedByName: string; updatedAt: string }>>>({});
  const draftMetaRef = useRef(draftMetaByGate);
  draftMetaRef.current = draftMetaByGate;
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
    setSyncLotsByGate(prunedSyncLots);
  }, []);
  const [planUpdatesList, setPlanUpdatesList] = useState<PlanUpdateItem[]>([]);
  // False until the list has been read for the board on screen.
  const [planUpdatesReady, setPlanUpdatesReady] = useState(false);
  const [lotNotes, setLotNotes] = useState<Readonly<Record<string, LotNoteEntry>>>({});
  const [shiftNotes, setShiftNotes] = useState<Readonly<Record<string, ShiftNoteEntry>>>({});
  const [justAddedLotKeys, setJustAddedLotKeys] = useState<ReadonlySet<string>>(() => new Set());
  /** Per gate, the past date the last applied Plan Updates put a card on (the board opens there once). */
  const [pastFocusByGate, setPastFocusByGate] = useState<Readonly<Record<string, string>>>({});
  const [updateLotsModalOpen, setUpdateLotsModalOpen] = useState(false);
  const [draftChangesOpen, setDraftChangesOpen] = useState(false);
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
  // The AT-FIN Gate Load by Day cell whose summary card is open.
  const [summaryCell, setSummaryCell] = useState<{ gate: string; date: string } | null>(null);
  // The cell is unselected too, so one click on it opens the card again.
  const handleCloseSummary = useCallback(() => {
    setSummaryCell(null);
    setSelectedGridGate(null);
    setSelectedGridDate(null);
  }, []);
  const [focusedBoardDate, setFocusedBoardDate] = useState<string | null>(null);
  const [boardJumpTarget, setBoardJumpTarget] = useState<BoardJumpTarget | null>(null);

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
  // keep: reload and keep every draft (the live gates stay live). saved: drop every draft and live gate.
  // dropDraftGates: gates whose draft is thrown away on this load (Reset to Required starts them from
  // the source dates, so dates moved earlier, saved or not, must not come back).
  const load = useCallback(async (refresh = false, mode: "keep" | "saved" = "keep", dropDraftGates: ReadonlySet<string> = new Set()) => {
    if (snapshot) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    try {
      if (mode === "saved") setLiveGates(new Set(), new Set(), {});
      const keepDraft = mode === "keep";
      const shouldFetchShared = keepDraft && !readOnly && typeof fetchSharedDrafts === "function";

      const fetchBoard = () =>
        fetchLevelingData(undefined, undefined, controller.signal, refresh, {
          days: RANGE_DAYS,
          reset: [...resetGatesRef.current],
          sync: [...syncGatesRef.current],
          syncLots: syncLotsByGateRef.current,
        });

      const [initialNext, shared] = await Promise.all([
        fetchBoard(),
        shouldFetchShared ? fetchSharedDrafts(controller.signal).catch(() => null) : Promise.resolve(null),
      ]);
      if (controller.signal.aborted || requestRef.current !== controller) return false;

      let next = initialNext;
      const revisionsByGate = new Map(next.revisions.map((item) => [item.gate, item.revision]));
      const sharedDrafts: Record<string, SharedGateDraft> = { ...shared?.drafts };
      const versions: DraftVersions = shared?.versions ?? {};
      // Changes the server does not have yet stay on the board.
      if (shouldFetchShared) {
        for (const gate of draftSync.pendingGates()) {
          const draft = draftSync.overlay(gate, sharedDrafts[gate] ?? null, revisionsByGate.get(gate) ?? 0);
          if (draft) sharedDrafts[gate] = draft;
          else delete sharedDrafts[gate];
        }
      }

      // If a shared draft on the server is in reset/sync mode (e.g. after a page refresh or colleague action),
      // adopt those live gates and reload the board once so baseline rows match Summary Gate.
      if (keepDraft && Object.keys(sharedDrafts).length > 0) {
        const nextReset = new Set(resetGatesRef.current);
        const nextSync = new Set(syncGatesRef.current);
        const nextSyncLots: Record<string, readonly string[]> = { ...syncLotsByGateRef.current };
        let liveChanged = false;
        for (const draft of Object.values(sharedDrafts)) {
          if (dropDraftGates.has(draft.gate)) continue;
          if (draft.baseRevision !== (revisionsByGate.get(draft.gate) ?? 0)) continue;
          if (draft.draftMode === "reset" && !nextReset.has(draft.gate)) {
            nextReset.add(draft.gate);
            nextSync.delete(draft.gate);
            delete nextSyncLots[draft.gate];
            liveChanged = true;
          } else if (draft.draftMode === "sync") {
            const prevLots = nextSyncLots[draft.gate] ?? [];
            const sameLots =
              nextSync.has(draft.gate) &&
              prevLots.length === draft.syncLots.length &&
              prevLots.every((val, idx) => val === draft.syncLots[idx]);
            if (!sameLots) {
              nextSync.add(draft.gate);
              if (draft.syncLots.length > 0) nextSyncLots[draft.gate] = draft.syncLots;
              else delete nextSyncLots[draft.gate];
              liveChanged = true;
            }
          }
        }
        if (liveChanged) {
          setLiveGates(nextReset, nextSync, nextSyncLots);
          next = await fetchBoard();
          if (controller.signal.aborted || requestRef.current !== controller) return false;
        }
      }

      const reset = resetGatesRef.current;
      const baselineLots = next.cards.map((card) => {
        const item = toCapacityLotItem(card);
        return reset.has(item.gate) && !item.passedGate ? { ...item, plannedDate: item.baseDate } : item;
      });
      baselineByIdRef.current = new Map(baselineLots.map((lot) => [lot.id, lot]));

      const activeSharedDrafts: Record<string, SharedGateDraft> = {};
      if (keepDraft) {
        for (const draft of Object.values(sharedDrafts)) {
          if (dropDraftGates.has(draft.gate)) continue;
          const currentRev = revisionsByGate.get(draft.gate) ?? 0;
          if (draft.baseRevision !== currentRev) continue;
          activeSharedDrafts[draft.gate] = draft;
        }
      }
      const sharedGateSet = new Set(Object.keys(activeSharedDrafts));
      // Nothing is unsaved on the server for these gates: a move still on this screen was taken back or saved by a
      // colleague meanwhile, so it must not come back. A change newer than this answer is left alone.
      const clearedGates = new Set(dropDraftGates);
      let fellBehind = false;
      for (const [gate, version] of Object.entries(versions)) {
        if (version.baseRevision > (revisionsByGate.get(gate) ?? 0)) continue;
        const isNewer = (sharedDraftSeqRef.current.get(gate) ?? 0) > version.draftSeq;
        if (isNewer) {
          fellBehind = true;
          noteDraftSeq(gate, null);
          continue;
        }
        if (!sharedDrafts[gate]) clearedGates.add(gate);
        const showsStored = dropDraftGates.has(gate)
          ? !shared?.drafts[gate]
          : (activeSharedDrafts[gate]?.draftMode ?? "normal") === gateMode(gate, resetGatesRef.current, syncGatesRef.current);
        if (showsStored) noteDraftSeq(gate, version.draftSeq);
      }
      const sharedApplied = keepDraft && sharedGateSet.size > 0
        ? applyAllSharedDrafts(baselineLots, activeSharedDrafts, revisionsByGate, next.today)
        : null;

      const draft = keepDraft ? draftRef.current : new Map<string, string>();
      // A card whose id changed (a lot's arrive date or a Need WIP card's pri was recomputed, on any
      // gate) keeps its unsaved local draft when no server shared draft exists for that gate.
      const carried = keepDraft
        ? carryDraftToNewCards(
          [...draft.keys(), ...draftHistoryRef.current.keys()],
          lotsRef.current.map((lot) => ({ id: lot.id, gate: lot.gate, kind: lot.kind, lotNo: lot.kind === "lot" ? lot.label : "",
            product: lot.product, item: lot.item, dueDate: lot.dueDate })),
          next.cards.map((card) => ({ id: card.id, gate: card.gate, kind: card.kind, lotNo: card.lotNo?.trim() ?? "",
            product: card.prdName, item: card.item, dueDate: card.dueDate })),
        )
        : new Map<string, string>();

      const mergedLots = (sharedApplied ? sharedApplied.lots : baselineLots).map((lot) => {
        if (clearedGates.has(lot.gate) || sharedGateSet.has(lot.gate)) return lot;
        const draftId = carried.get(lot.id) ?? lot.id;
        const draftDate = draft.get(draftId);
        const restored = draftDate && draftDate >= next.today && !lot.passedGate ? { ...lot, plannedDate: draftDate } : lot;
        return { ...restored, moveHistory: mergeMoveHistory(keepDraft ? draftHistoryRef.current.get(draftId) : undefined, lot.moveHistory) };
      });

      setData(next);
      // Keep the existing pending-lots badge steady during plain capacity/plan reloads so the header toolbar does not jump.
      if (
        resetGatesRef.current.size > 0 ||
        syncGatesRef.current.size > 0 ||
        Object.keys(syncLotsByGateRef.current).length > 0
      ) {
        setPlanUpdatesList([]);
        setPlanUpdatesReady(false);
      }
      setLots(mergedLots);

      if (mode === "saved") {
        setJustAddedLotKeys(new Set());
        draftRef.current = new Map();
        draftHistoryRef.current = new Map();
        sharedDraftSeqRef.current.clear();
        setShownDraftSeqs(new Map());
        setDraftMetaByGate({});
        setBoardCardOrder(new Map());
        setBoardNightCards(new Map());
        setPassedDraftNotices([]);
        setUndoStack([]);
        setRedoStack([]);
      } else if (sharedApplied) {
        const nextMeta: Record<string, { updatedByName: string; updatedAt: string }> = {};
        for (const [gate, draft] of Object.entries(activeSharedDrafts)) {
          nextMeta[gate] = {
            updatedByName: draft.updatedByName || draft.updatedBy,
            updatedAt: draft.updatedAt,
          };
        }
        setDraftMetaByGate(nextMeta);
        const sharedNewKeys = buildSharedNewLotKeys(mergedLots, activeSharedDrafts, revisionsByGate);
        setJustAddedLotKeys((prev) => {
          const nextKeys = new Set<string>();
          for (const key of prev) {
            const gate = key.split("|")[0];
            if (!sharedGateSet.has(gate) && !clearedGates.has(gate)) {
              nextKeys.add(key);
            }
          }
          for (const key of sharedNewKeys) nextKeys.add(key);
          return nextKeys;
        });
        setBoardCardOrder((prev) => {
          const nextOrder = new Map<string, readonly string[]>();
          for (const [key, ids] of prev) {
            const [orderGate] = JSON.parse(key) as [string, string];
            if (!sharedGateSet.has(orderGate) && !clearedGates.has(orderGate)) {
              nextOrder.set(key, ids);
            }
          }
          for (const [key, ids] of sharedApplied.boardCardOrder) {
            nextOrder.set(key, ids);
          }
          return nextOrder;
        });
        setBoardNightCards((prev) => {
          const nextNight = new Map<string, ReadonlySet<string>>();
          for (const [key, ids] of prev) {
            const [orderGate] = JSON.parse(key) as [string, string];
            if (!sharedGateSet.has(orderGate) && !clearedGates.has(orderGate)) {
              nextNight.set(key, ids);
            }
          }
          for (const [key, ids] of sharedApplied.boardNightCards) {
            nextNight.set(key, ids);
          }
          return nextNight;
        });
        setPassedDraftNotices(sharedApplied.passedDraftLots);
      } else {
        setDraftMetaByGate({});
        if (clearedGates.size > 0) {
          setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => !clearedGates.has(key.split("|")[0]))));
          const isKept = ([key]: readonly [string, unknown]) => !clearedGates.has((JSON.parse(key) as [string, string])[0]);
          setBoardCardOrder((prev) => new Map([...prev].filter(isKept)));
          setBoardNightCards((prev) => new Map([...prev].filter(isKept)));
        }
        setPassedDraftNotices([]);
      }

      setFailure(null);
      // A colleague's change arrived while this was loading: put it back on the board just loaded.
      if (fellBehind) window.setTimeout(() => void catchUpRef.current(), 0);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(toApiFailure(error));
      return false;
    } finally {
      if (requestRef.current === controller) setLoading(false);
    }
  }, [snapshot, readOnly, setLiveGates, noteDraftSeq]);
  const catchUpRef = useRef<() => Promise<unknown>>(async () => undefined);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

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
    if (readOnly || preview || !loadedData || typeof fetchSourceCheck !== "function") return;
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
        const firstDay = loadedData.days[0]?.date ?? loadedData.today;
        const lastDay = loadedData.days[loadedData.days.length - 1]?.date ?? dayjs(loadedData.today).add(RANGE_DAYS - 1, "day").format("YYYY-MM-DD");
        const savedGates = new Set(loadedData.revisions.map((item) => item.gate));
        const classified = classifyPlanUpdates(
          loadedData.cards,
          {
            lots: incomingLots,
            needWips: res.needWips,
            wipLots: res.wipLots,
            routedGatesByPrd: res.routedGatesByPrd,
            passedGateLotKeys: res.passedGateLotKeys,
            excludedNeedWipKeys: res.excludedNeedWipKeys,
          },
          firstDay,
          lastDay,
          savedGates
        );
        setPlanUpdatesList(classified);
        setPlanUpdatesReady(true);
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
  }, [readOnly, preview, loadedData]);

  const [planUpdatesFocus, setPlanUpdatesFocus] = useState<PlanUpdatesInitialFocus | null>(null);

  const removedWipLotKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of planUpdatesList) {
      if (item.category === "removed_wip" && item.lotNo?.trim()) {
        keys.add(`${item.gate}|${item.lotNo.trim()}`);
      }
    }
    return keys;
  }, [planUpdatesList]);

  const handleTogglePlanUpdates = useCallback((open: boolean) => {
    if (open) {
      setSelectedLotId(null);
      setDraftChangesOpen(false);
    } else {
      setPlanUpdatesFocus(null);
    }
    setUpdateLotsModalOpen(open);
  }, []);

  const handleOpenRemovedWipNotice = useCallback((lot: LotItem) => {
    setSelectedLotId(null);
    setDraftChangesOpen(false);
    setPlanUpdatesFocus({
      category: "removed_wip",
      gate: lot.gate,
      search: lot.label.trim(),
      nonce: Date.now(),
    });
    setUpdateLotsModalOpen(true);
  }, []);

  const handleToggleDraftChanges = useCallback((open: boolean) => {
    if (open) {
      setSelectedLotId(null);
      setUpdateLotsModalOpen(false);
    }
    setDraftChangesOpen(open);
  }, []);

  // Every board change goes to the server through one queue that sends it again until it is stored.
  const username = user?.username;
  const displayName = user?.full_name || username || "Planner";
  const pushSharedDraftOp = useCallback(
    (gate: string, payload: SharedDraftOpPayload) => {
      if (readOnly || typeof applySharedDraftOp !== "function") return;
      draftSync.push(gate, { ...payload, tabId: presenceTabIdRef.current }, {
        by: username ?? null,
        byName: displayName,
        knownDraftAt: draftMetaRef.current[gate]?.updatedAt ?? null,
      });
    },
    [readOnly, username, displayName]
  );
  useEffect(() => (readOnly ? undefined : draftSync.watch(setUnstored)), [readOnly]);
  // What waited for a sign-in is sent as soon as there is one.
  useEffect(() => {
    if (!readOnly && canEditPlanning && username) draftSync.signedIn(username);
  }, [readOnly, canEditPlanning, username]);

  // Plan Updates: apply selected changes (removals, Input WIP replacements, new lots, date/due updates) or full gate refresh.
  const handleConfirmUpdateLots = useCallback((selection: UpdateLotsSelection) => {
    const chosen = selection.gates;
    if (chosen.length === 0) return;
    if (!canEditPlanning) setUpdateLotsModalOpen(false);
    void requirePlanner(() => {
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
      const count = selection.selectedCount;
      const incomingKeys = selection.addedLotKeys;
      setLiveGates(previous.reset, new Set([...previous.sync, ...chosen]), nextSyncLots);
      void load(true, "keep").then((ok) => {
        if (ok) {
          if (incomingKeys.length > 0) {
            setJustAddedLotKeys((prev) => new Set([...prev, ...incomingKeys]));
          }
          setPastFocusByGate(selection.pastDateByGate);
          setUpdateLotsModalOpen(false);
          // Undo steps hold earlier card references from before the plan updates were applied.
          setUndoStack([]);
          setRedoStack([]);
          for (const gate of chosen) {
            const baseRevision = dataRef.current?.revisions.find((item) => item.gate === gate)?.revision ?? 0;
            pushSharedDraftOp(gate, {
              type: "sync",
              baseRevision,
              syncLots: [...(nextSyncLots[gate] ?? [])],
              summary: count > 0
                ? `applied ${count} plan update(s) on ${gate}${selection.summaryText ? ` (${selection.summaryText})` : ""}`
                : `refreshed ${gate} from Summary Gate`,
            });
          }
          toast.success(
            count > 0
              ? `${formatGateList(chosen)} updated (${count} ${count === 1 ? "item" : "items"}) — remember to Save`
              : `${formatGateList(chosen)} refreshed`
          );
        } else if (ok === false) {
          setLiveGates(previous.reset, previous.sync, previous.syncLots);
        }
      });
    });
  }, [canEditPlanning, requirePlanner, load, setLiveGates, pushSharedDraftOp]);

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
    setBoardNightCards((current) => new Map([...current].filter(([key]) => !chosenSet.has((JSON.parse(key) as [string, string])[0]))));
    setLiveGates(new Set([...previous.reset, ...chosen]), new Set([...previous.sync].filter((gate) => !chosenSet.has(gate))));
    void load(true, "keep", chosenSet).then((ok) => {
      if (ok) {
        setResetModalOpen(false);
        setUndoStack((prev) => prev.filter((step) => !chosenSet.has(step.gate)));
        setRedoStack((prev) => prev.filter((step) => !chosenSet.has(step.gate)));
        setPassedDraftNotices((prev) => prev.filter((item) => !chosenSet.has(item.gate)));
        setSelectedLotId(null);
        setSelectedLotIds(new Set());
        setDraggedLot(null);
        setHoverTargetDate(null);
        setPlanMode("planned");
        for (const gate of chosen) {
          const baseRevision = dataRef.current?.revisions.find((item) => item.gate === gate)?.revision ?? 0;
          pushSharedDraftOp(gate, {
            type: "reset",
            baseRevision,
            summary: `reset ${gate} to Required`,
          });
        }
        toast.success(`${formatGateList(chosen)} reset to original plan — remember to Save`);
      } else if (ok === false) {
        setLiveGates(previous.reset, previous.sync);
      }
    });
  }, [lots, load, setLiveGates, pushSharedDraftOp]);

  useEffect(() => {
    draftRef.current = new Map(
      lots.filter((lot) => lot.plannedDate !== draftCompareDate(lot, resetGates)).map((lot) => [lot.id, lot.plannedDate])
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
  const gates = useMemo(() => {
    const raw = data?.gates ?? [];
    const order = [
      "FVAC", "FADL", "FIN",
      "AT-FVAC", "AT-FADL", "AT-FIN",
      "NON-FADL", "NON-FBLK", "NON-FIN",
      "MMOT", "MBLK", "MFIN",
    ];
    const rank = new Map(order.map((g, idx) => [g, idx]));
    return [...raw].sort(
      (a, b) => (rank.get(a.gate) ?? order.length) - (rank.get(b.gate) ?? order.length)
    );
  }, [data]);
  const gateNames = useMemo(() => gates.map((item) => item.gate), [gates]);
  const visibleGridGates = useMemo(
    () => gates.filter((gate) => gateInCategory(gate.gate, gate.group, category)),
    [gates, category]
  );

  // Follow the process group: SMT works on the SMT gates, FPC-GEN on FVAC/FADL/FIN, FPC-AUTO on the AT- gates,
  // FPC-NON on the NON- gates.
  useEffect(() => {
    if (!gates.length) return;
    setBoardGate((current) => {
      const info = gates.find((gate) => gate.gate === current);
      if (info && gateInCategory(info.gate, info.group, category)) return current;
      return (gates.find((gate) => gateInCategory(gate.gate, gate.group, category)) ?? gates[0]).gate;
    });
  }, [category, gates]);

  // Count arrivals using Summary Gate's process filter and distinct physical-lot rules.
  const loadGrid = useMemo(() => (data ? buildGrid(data, lots, false, category) : []), [data, lots, category]);
  // Moves change planned dates only; the Required grid is rebuilt when its own inputs change.
  const requiredKey = useMemo(() => requiredGridSignature(lots), [lots]);
  const requiredMpPlan = useMemo(
    () => (data ? mpDaysOn(data, lots, (lot) => lot.baseDate, { capacity: resolveCapacityForCategory(data, "ALL", true) }) : new Map()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lots` is covered by requiredKey
    [data, requiredKey]
  );
  const requiredGrid = useMemo(
    () => (data ? withMpPlan(buildGrid(data, lots, true, category), requiredMpPlan) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lots` is covered by requiredKey
    [data, requiredKey, category, requiredMpPlan]
  );
  const plannedIndex = useMemo(() => plannedDateIndex(lots, data ?? undefined), [lots, data]);

  const rangeDates = useMemo(() => new Set(loadGrid.map((day) => day.date)), [loadGrid]);
  const savedBoardCardOrder = useMemo(() => readBoardCardOrder(data?.boardCardOrder), [data]);
  const savedBoardNightCards = useMemo(() => readBoardNightCards(data?.boardCardOrder), [data]);
  // Gates after Reset to Required start from the default order; the others from their saved order.
  const effectiveBoardCardOrder = useMemo(
    () => new Map([
      ...[...savedBoardCardOrder].filter(([key]) => !resetGates.has((JSON.parse(key) as [string, string])[0])),
      ...boardCardOrder,
    ]), [savedBoardCardOrder, boardCardOrder, resetGates]
  );
  const effectiveBoardNightCards = useMemo(
    () => new Map([
      ...[...savedBoardNightCards].filter(([key]) => !resetGates.has((JSON.parse(key) as [string, string])[0])),
      ...boardNightCards,
    ]), [savedBoardNightCards, boardNightCards, resetGates]
  );
  const effectiveNightCardIds = useMemo(
    () => flattenBoardNightCardIds(effectiveBoardNightCards),
    [effectiveBoardNightCards]
  );
  const manualOrderKeys = useMemo(
    () => new Set(boardCardOrder.keys()),
    [boardCardOrder]
  );
  // Every card of every gate in the default order. Building it is the slowest step of a move, so the
  // board, the draft checks and the move handlers all read this one, and unchanged cards are kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new, empty cache for each loaded plan
  const boardCardCache = useMemo<BoardCardCache>(() => new Map(), [data]);
  const sourceBoardLots = useMemo(
    () => (data ? buildBoardLots(data, lots, "ALL", boardCardCache) : []),
    [data, lots, boardCardCache]
  );
  const allCategoryBoardLots = useMemo(
    () => applyBoardCardOrder(sourceBoardLots, effectiveBoardCardOrder, manualOrderKeys),
    [sourceBoardLots, effectiveBoardCardOrder, manualOrderKeys]
  );
  const allBoardLots = useMemo(
    () => !data ? [] : category === "ALL" ? allCategoryBoardLots : applyBoardCardOrder(boardLotsInCategory(data, lots, sourceBoardLots, category), effectiveBoardCardOrder, manualOrderKeys),
    [data, lots, sourceBoardLots, category, effectiveBoardCardOrder, manualOrderKeys, allCategoryBoardLots]
  );
  // Includes cards whose lot already passed the gate: the board shows them marked as passed.
  const gateLots = useMemo(
    () => allBoardLots.filter((lot) => lot.gate === boardGate),
    [allBoardLots, boardGate]
  );
  const boardLots = useMemo(
    () => gateLots.filter((lot) => rangeDates.has(lot.plannedDate)),
    [gateLots, rangeDates]
  );
  const firstRangeDate = data?.days[0]?.date ?? today;
  const pastBoardLots = useMemo(
    () => gateLots.filter((lot) => !lot.passedGate && lot.plannedDate < firstRangeDate),
    [gateLots, firstRangeDate]
  );
  // The card whose details are open. An applied update can give it a new id, so the drawer follows it there.
  const lastSelectedLotRef = useRef<LotItem | null>(null);
  const selectedLot = useMemo(() => {
    if (!selectedLotId) return null;
    const last = lastSelectedLotRef.current;
    return allBoardLots.find((lot) => lot.id === selectedLotId)
      ?? (last?.id === selectedLotId ? findSameCard(allBoardLots, last) : null);
  }, [allBoardLots, selectedLotId]);
  useEffect(() => {
    if (!selectedLot) return;
    lastSelectedLotRef.current = selectedLot;
    if (selectedLot.id !== selectedLotId) setSelectedLotId(selectedLot.id);
  }, [selectedLot, selectedLotId]);

  const activeMovingLots = useMemo(() => {
    if (draggedLot) {
      return selectedLotIds.has(draggedLot.id)
        ? gateLots.filter((lot) => selectedLotIds.has(lot.id))
        : [draggedLot];
    }
    return [];
  }, [draggedLot, selectedLotIds, gateLots]);

  // Allocate shifts on ALL lots (matching Planning In Gate) because gate capacity is shared across categories.
  const baseShiftAllocations = useMemo(
    () =>
      data
        ? allocateBoardShifts(data, allCategoryBoardLots, {
            excludePassed: true,
            nightCardIds: effectiveNightCardIds,
          })
        : new Map<string, BoardShiftAllocation>(),
    [data, allCategoryBoardLots, effectiveNightCardIds]
  );

  // AT-FIN's lines and people per day, from the same lots and order as the shift allocations.
  const mpPlan = useMemo(
    () => mpDays(data?.capacity ?? {}, allCategoryBoardLots, { excludePassed: true, nightCardIds: effectiveNightCardIds }),
    [data, allCategoryBoardLots, effectiveNightCardIds]
  );
  // The planned grid; AT-FIN's % comes from its line plan.
  const grid = useMemo(() => withMpPlan(loadGrid, mpPlan), [loadGrid, mpPlan]);
  // Days this draft makes worse. The plan before it is the saved one, or the source after Reset to Required.
  const saveOverDays = useMemo(() => {
    if (!saveModalOpen || !data) return [];
    const before = lots.map((lot) => {
      const plannedDate = draftCompareDate(lot, resetGates);
      return plannedDate === lot.plannedDate ? lot : { ...lot, plannedDate };
    });
    const kept = <T,>(groups: ReadonlyMap<string, T>) =>
      new Map([...groups].filter(([key]) => !resetGates.has((JSON.parse(key) as [string, string])[0])));
    return mpWorseDays(
      mpDays(data.capacity, applyBoardCardOrder(buildBoardLots(data, before, "ALL"), kept(savedBoardCardOrder)),
        { excludePassed: true, nightCardIds: flattenBoardNightCardIds(kept(savedBoardNightCards)) }),
      mpPlan, today
    );
  }, [saveModalOpen, data, lots, resetGates, savedBoardCardOrder, savedBoardNightCards, mpPlan, today]);

  // Dragging across columns changes the target often; the heavy preview follows it at lower priority,
  // and each target date is computed once per drag (dragging back to a date reuses its result).
  const deferredPreviewTargetDate = useDeferredValue(hoverTargetDate);
  const previewTarget = activeMovingLots.length > 0 ? deferredPreviewTargetDate : null;
  const previewCache = useMemo(
    () => new Map<string, { grid: DayGateLoad[]; impactRows: ReturnType<typeof computeMovePreview>["impactRows"]; shifts: Map<string, BoardShiftAllocation> }>(),
    // A new, empty cache whenever anything except the target date changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, grid, lots, allCategoryBoardLots, category, effectiveBoardCardOrder, manualOrderKeys, effectiveNightCardIds, activeMovingLots]
  );
  const previewMove = useCallback((board: LevelingData, moving: LotItem[], targetDate: string) => {
    const ids = new Set(moving.flatMap((lot) => lot.sourceIds || [lot.id]));
    const movedMpPlan = isMpGate(moving[0].gate)
      ? mpDaysOn(board, lots, (lot) => (ids.has(lot.id) ? targetDate : lot.plannedDate),
          { order: effectiveBoardCardOrder, manualOrderKeys, nightCardIds: effectiveNightCardIds })
      : undefined;
    return computeMovePreview(board, grid, lots, moving, targetDate, category, movedMpPlan);
  }, [lots, grid, category, effectiveBoardCardOrder, manualOrderKeys, effectiveNightCardIds]);
  const movePreview = useMemo(() => {
    if (!data || !previewTarget) return null;
    const cached = previewCache.get(previewTarget);
    if (cached) return cached;
    const ids = new Set(activeMovingLots.flatMap((lot) => lot.sourceIds || [lot.id]));
    const { previewGrid, impactRows } = previewMove(data, activeMovingLots, previewTarget);
    const entry = {
      grid: previewGrid,
      impactRows,
      shifts: allocatePreviewMoveShifts(
        data,
        lots,
        ids,
        previewTarget,
        effectiveBoardCardOrder,
        baseShiftAllocations,
        effectiveNightCardIds,
        manualOrderKeys
      ),
    };
    previewCache.set(previewTarget, entry);
    return entry;
  }, [previewCache, previewTarget, previewMove, data, lots, effectiveBoardCardOrder, manualOrderKeys, effectiveNightCardIds, activeMovingLots, baseShiftAllocations]);

  const shiftAllocations = movePreview?.shifts ?? baseShiftAllocations;
  const displayGrid = movePreview?.grid ?? grid;

  const kpis = useMemo(
    () => calculateKpis(grid, requiredGrid, lots, data ?? undefined, { category, visibleGates: visibleGridGates, planned: plannedIndex }),
    [grid, requiredGrid, lots, data, category, visibleGridGates, plannedIndex]
  );
  const saveMissingPlanningCards = useMemo(() => {
    if (category === "ALL") return kpis.missingPlanningCards;
    return lots.filter(
      (lot) => !lot.passedGate && isMoved(lot) && (!data || lot.plannedDate >= data.today) && (lot.loadMin === null || (data && !occupancyWindow(data, lot)))
    ).length;
  }, [category, kpis.missingPlanningCards, lots, data]);
  // Every gate, also those outside the Process Group shown: a draft on them can be saved here too.
  const savePlanChecks = useMemo(() => {
    if (!saveModalOpen || !data) return new Map<string, GatePlanCheck>();
    return planCheckByGate(
      category === "ALL" ? grid : withMpPlan(buildGrid(data, lots, false, "ALL"), mpPlan),
      lots,
      data
    );
  }, [saveModalOpen, category, data, lots, grid, mpPlan]);
  const draftChangesCount = useMemo(() => {
    const movedLots = lots.filter((lot) => lot.plannedDate !== draftCompareDate(lot, resetGates)).length;
    const orderKeys = new Set([...boardCardOrder.keys(), ...boardNightCards.keys()]);
    return movedLots + orderKeys.size;
  }, [lots, resetGates, boardCardOrder, boardNightCards]);
  // Unsaved changes per gate: drives the gate dots on the board and the gate choice in Save.
  const gateDrafts = useMemo(() => {
    if (!data) return [];
    const hasOrderEdits = boardCardOrder.size > 0 || boardNightCards.size > 0;
    const boardLotsForOrder = hasOrderEdits ? sourceBoardLots : [];
    return summarizeGateDrafts(
      lots,
      boardLotsForOrder,
      savedBoardCardOrder,
      effectiveBoardCardOrder,
      boardCardOrder.keys(),
      gateNames,
      resetGates,
      syncGates,
      savedBoardNightCards,
      effectiveBoardNightCards,
      boardNightCards.keys()
    );
  }, [
    data,
    lots,
    sourceBoardLots,
    boardCardOrder,
    boardNightCards,
    savedBoardCardOrder,
    effectiveBoardCardOrder,
    savedBoardNightCards,
    effectiveBoardNightCards,
    gateNames,
    resetGates,
    syncGates,
  ]);
  const dirtyGates = useMemo(() => new Set(gateDrafts.map((item) => item.gate)), [gateDrafts]);
  const gateDraftDetails = useMemo<GateDraftDetail[]>(() => {
    if (!data || gateDrafts.length === 0) return [];
    const hasOrderEdits = boardCardOrder.size > 0 || boardNightCards.size > 0;
    const boardForOrder = hasOrderEdits ? sourceBoardLots : [];
    const groupKey = (gate: string, date: string) => JSON.stringify([gate, date]);

    const reorderedByGate = new Map<string, DraftReorderedDay[]>();
    if (hasOrderEdits) {
      const localKeys = new Set([...boardCardOrder.keys(), ...boardNightCards.keys()]);
      const sequence = (ordered: LotItem[]) => {
        const groups = new Map<string, string[]>();
        for (const lot of ordered) {
          const key = groupKey(lot.gate, lot.plannedDate);
          if (!localKeys.has(key)) continue;
          const ids = groups.get(key) ?? [];
          ids.push(lot.id);
          groups.set(key, ids);
        }
        return groups;
      };
      const editedDays = lotsOnDays(boardForOrder, localKeys);
      const savedSeq = sequence(applyBoardCardOrder(editedDays, savedBoardCardOrder));
      const effectiveSeq = sequence(applyBoardCardOrder(editedDays, effectiveBoardCardOrder, manualOrderKeys));
      for (const [key, ids] of effectiveSeq) {
        const idSet = new Set(ids);
        const savedNight = new Set([...(savedBoardNightCards.get(key) ?? [])].filter((id) => idSet.has(id)));
        const effectiveNight = new Set([...(effectiveBoardNightCards.get(key) ?? [])].filter((id) => idSet.has(id)));
        const orderSame = ids.join("\u0000") === (savedSeq.get(key) ?? []).join("\u0000");
        const nightSame = sameNightSet(savedNight, effectiveNight);
        if (orderSame && nightSame) continue;
        const [gate, date] = JSON.parse(key) as [string, string];
        const list = reorderedByGate.get(gate) ?? [];
        list.push({ gate, date, cardCount: ids.length });
        reorderedByGate.set(gate, list);
      }
      for (const list of reorderedByGate.values()) {
        list.sort((a, b) => a.date.localeCompare(b.date));
      }
    }

    const lotsByGate = new Map<string, LotItem[]>();
    for (const lot of lots) {
      const list = lotsByGate.get(lot.gate) ?? [];
      list.push(lot);
      lotsByGate.set(lot.gate, list);
    }

    return gateDrafts.map((summary) => {
      const gate = summary.gate;
      const gateLotList = lotsByGate.get(gate) ?? [];

      const movedItems: DraftMovedItem[] = [];
      for (const lot of gateLotList) {
        const fromDate = draftCompareDate(lot, resetGates);
        if (lot.plannedDate === fromDate) continue;
        const warn = moveWarning(lot, lot.plannedDate, plannedIndex, data);
        movedItems.push({
          id: lot.id,
          gate,
          product: lot.product,
          label: lot.label,
          fromDate,
          toDate: lot.plannedDate,
          isLate: warn === "late",
          isEarly: warn === "early",
        });
      }
      movedItems.sort((a, b) => a.toDate.localeCompare(b.toDate) || a.product.localeCompare(b.product));

      const tokens = summary.mode === "sync" ? (syncLotsByGate[gate] ?? []) : [];
      const isFullSync = summary.mode === "sync" && tokens.length === 0;
      const syncedItems: DraftSyncedItem[] = [];
      if (summary.mode === "sync" && tokens.length > 0) {
        const byLotNo = new Map<string, LotItem>();
        const needLots: LotItem[] = [];
        for (const lot of gateLotList) {
          if (lot.kind === "need") {
            needLots.push(lot);
          } else {
            const trimmed = lot.label.trim();
            if (trimmed && !byLotNo.has(trimmed)) byLotNo.set(trimmed, lot);
            for (const row of lot.allocations || []) {
              const rowLot = row.lot_no?.trim();
              if (rowLot && !byLotNo.has(rowLot)) byLotNo.set(rowLot, lot);
            }
          }
        }
        for (const token of tokens) {
          if (token.startsWith("need|")) {
            const [, prd = "", itemCode = "", due = ""] = token.split("|");
            const match = needLots.find(
              (lot) =>
                lot.product.trim() === prd.trim() &&
                (itemCode.trim() === "" || (lot.item ?? "").trim() === itemCode.trim()) &&
                (due.trim() === "" || (lot.dueDate ?? "").trim() === due.trim())
            );
            const dueShort = due ? dayjs(due).format("DD/MM/YY") : "";
            syncedItems.push({
              token,
              lotId: match?.id ?? null,
              product: match?.product ?? (prd || null),
              label: dueShort ? `${INPUT_WIP_LABEL} · Due ${dueShort}` : INPUT_WIP_LABEL,
              plannedDate: match?.plannedDate ?? null,
              isNeedWip: true,
              isNewOnBoard: false,
            });
          } else {
            const match = byLotNo.get(token);
            const isNewOnBoard = Boolean(
              match &&
                justAddedLotKeys.size > 0 &&
                (justAddedLotKeys.has(`${gate}|${match.label.trim()}|${match.baseDate}`) ||
                  match.allocations?.some(
                    (row) =>
                      row.lot_no?.trim() &&
                      justAddedLotKeys.has(`${row.gate_name}|${row.lot_no.trim()}|${row.arrive_by}`)
                  ))
            );
            syncedItems.push({
              token,
              lotId: match?.id ?? null,
              product: match?.product ?? null,
              label: token,
              plannedDate: match?.plannedDate ?? null,
              isNewOnBoard,
            });
          }
        }
      }

      const meta = draftMetaByGate[gate];
      return {
        gate,
        mode: summary.mode,
        movedItems,
        reorderedDays: reorderedByGate.get(gate) ?? [],
        syncedItems,
        isFullSync,
        updatedByName: meta?.updatedByName ?? null,
        updatedAt: meta?.updatedAt ?? null,
      };
    });
  }, [
    data,
    gateDrafts,
    lots,
    sourceBoardLots,
    boardCardOrder,
    boardNightCards,
    savedBoardCardOrder,
    effectiveBoardCardOrder,
    manualOrderKeys,
    savedBoardNightCards,
    effectiveBoardNightCards,
    resetGates,
    plannedIndex,
    syncLotsByGate,
    justAddedLotKeys,
    draftMetaByGate,
  ]);
  const isDraftModified = useMemo(() => {
    if (resetGates.size > 0 || syncGates.size > 0) return true;
    if (lots.some((lot) => lot.plannedDate !== lot.savedDate)) return true;
    if (!data || (boardCardOrder.size === 0 && boardNightCards.size === 0)) return false;
    const localKeys = new Set([...boardCardOrder.keys(), ...boardNightCards.keys()]);
    // Without a reset, every other day keeps its saved order.
    const board = lotsOnDays(sourceBoardLots, localKeys);
    const saved = applyBoardCardOrder(board, savedBoardCardOrder);
    if (applyBoardCardOrder(board, effectiveBoardCardOrder, manualOrderKeys).some((lot, index) => lot.id !== saved[index].id)) {
      return true;
    }
    for (const key of localKeys) {
      const [gate, date] = JSON.parse(key) as [string, string];
      const dayIds = new Set(board.filter((lot) => lot.gate === gate && lot.plannedDate === date).map((lot) => lot.id));
      const savedNight = new Set([...(savedBoardNightCards.get(key) ?? [])].filter((id) => dayIds.has(id)));
      const effectiveNight = new Set([...(effectiveBoardNightCards.get(key) ?? [])].filter((id) => dayIds.has(id)));
      if (!sameNightSet(savedNight, effectiveNight)) return true;
    }
    return false;
  }, [
    lots,
    data,
    sourceBoardLots,
    boardCardOrder,
    boardNightCards,
    savedBoardCardOrder,
    effectiveBoardCardOrder,
    manualOrderKeys,
    savedBoardNightCards,
    effectiveBoardNightCards,
    resetGates,
    syncGates,
  ]);

  // Warn before closing or reloading browser tab when there are unsaved draft edits, or an undo the server does not have yet
  const hasUnstored = unstored.count > 0;
  useEffect(() => {
    if (readOnly || (!isDraftModified && !hasUnstored)) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [readOnly, isDraftModified, hasUnstored]);

  const handleDiscardDraft = useCallback((targetGate?: string) => {
    if (readOnly || !data || loading || saving) return;
    if (!canEditPlanning) setDraftChangesOpen(false);
    void requirePlanner(() => {
      const gate = targetGate ?? boardGate;
      const needReloadLocked = resetGatesRef.current.has(gate) || syncGatesRef.current.has(gate);
      const nextReset = new Set([...resetGatesRef.current].filter((item) => item !== gate));
      const nextSync = new Set([...syncGatesRef.current].filter((item) => item !== gate));
      const nextSyncLots: Record<string, readonly string[]> = { ...syncLotsByGateRef.current };
      delete nextSyncLots[gate];
      setLiveGates(nextReset, nextSync, nextSyncLots);
      setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => key.split("|")[0] !== gate)));
      setDraftMetaByGate((prev) => {
        if (!(gate in prev)) return prev;
        const next = { ...prev };
        delete next[gate];
        return next;
      });
      for (const lot of lotsRef.current) {
        if (lot.gate !== gate) continue;
        draftRef.current.delete(lot.id);
        draftHistoryRef.current.delete(lot.id);
      }
      setBoardCardOrder(
        (prev) => new Map([...prev].filter(([key]) => (JSON.parse(key) as [string, string])[0] !== gate))
      );
      setBoardNightCards(
        (prev) => new Map([...prev].filter(([key]) => (JSON.parse(key) as [string, string])[0] !== gate))
      );
      setUndoStack((prev) => prev.filter((step) => step.gate !== gate));
      setRedoStack((prev) => prev.filter((step) => step.gate !== gate));
      setPassedDraftNotices((prev) => prev.filter((item) => item.gate !== gate));
      setSelectedLotId(null);
      setSelectedLotIds(new Set());
      setDraggedLot(null);
      setHoverTargetDate(null);
      pushSharedDraftOp(gate, {
        type: "discard",
        summary: `discarded ${gate} draft`,
      });
      if (needReloadLocked) {
        void load(true, "keep", new Set([gate]));
      } else {
        setLots((prevLots) =>
          prevLots.map((lot) => (lot.gate === gate ? (baselineByIdRef.current.get(lot.id) ?? lot) : lot))
        );
      }
      toast.success(`Cleared unsaved changes for ${gate}`);
    });
  }, [readOnly, data, loading, saving, canEditPlanning, boardGate, requirePlanner, setLiveGates, pushSharedDraftOp, load]);

  const handleJumpToDraftGate = useCallback(
    (gate: string, date?: string | null, lotId?: string | null) => {
      if (data && !visibleGridGates.some((g) => g.gate === gate)) {
        const info = data.gates.find((g) => g.gate === gate);
        setCategory(info?.group === "SMT" ? "SMT" : fpcLineOf(gate));
      }
      setPlanMode("planned");
      setBoardGate(gate);
      setSelectedLotIds(new Set());
      setSelectedGridGate(gate);
      setSelectedGridDate(date ?? null);
      // The router applies the new ?cat= in a transition; scroll the board in the same one, once its gate's days are shown.
      startTransition(() => setFocusedBoardDate(date ?? null));
      setSelectedLotId(lotId ?? null);
      setDraftChangesOpen(false);
    },
    [data, visibleGridGates, setCategory]
  );

  const handleJumpToRemovedLot = useCallback(
    (item: PlanUpdateItem) => {
      if (data && !visibleGridGates.some((g) => g.gate === item.gate)) {
        const info = data.gates.find((g) => g.gate === item.gate);
        setCategory(info?.group === "SMT" ? "SMT" : fpcLineOf(item.gate));
      }
      const isNeed = item.category === "need_changed";
      const normalizedLot = item.lotNo.trim();
      const normPrd = item.prdName.trim();
      const targetLot = isNeed
        ? (() => {
            const targetDue = item.dueDate?.trim() || "";
            const targetPlan = item.currentPlanDate || item.arriveBy || "";
            const matchesNeed = (l: LotItem) =>
              l.gate === item.gate &&
              (l.kind === "need" || l.gateState === "need_wip" || isNeedWipLabel(l.label)) &&
              l.product.trim() === normPrd;
            return (
              lots.find((l) => matchesNeed(l) && (!targetDue || l.dueDate === targetDue)) ??
              lots.find(
                (l) =>
                  matchesNeed(l) &&
                  (!targetPlan || l.baseDate === targetPlan || l.plannedDate === targetPlan)
              ) ??
              lots.find(matchesNeed) ??
              null
            );
          })()
        : lots.find((l) => l.gate === item.gate && l.label.trim() === normalizedLot) ?? null;
      const targetDate = targetLot?.plannedDate || item.currentPlanDate || item.sortDate || null;
      setPlanMode("planned");
      setBoardGate(item.gate);
      setSelectedLotIds(new Set());
      setSelectedGridGate(item.gate);
      setSelectedGridDate(targetDate);
      setSelectedLotId(null);
      setUpdateLotsModalOpen(false);
      // Same transition as the new ?cat=, so the board looks for the card once its process group is shown.
      startTransition(() => {
        setFocusedBoardDate(targetDate);
        if (targetLot) {
          setBoardJumpTarget({
            gate: item.gate,
            lotId: targetLot.id,
            searchText: isNeed ? normPrd : normalizedLot,
            gateStateFilter: isNeed ? "need_wip" : "ALL",
            product: targetLot.product,
            date: targetDate,
            isPast: Boolean(targetDate && targetDate < today),
            nonce: Date.now(),
          });
        }
      });
    },
    [data, visibleGridGates, setCategory, lots, today]
  );

  const applyPersonalStep = useCallback(
    (step: UndoEntry, direction: "undo" | "redo") => {
      const baseRevision = dataRef.current?.revisions.find((item) => item.gate === step.gate)?.revision ?? 0;
      if (step.kind === "move") {
        const moveOps = direction === "undo" ? step.beforeMoves : step.afterMoves;
        const byCardId = new Map(moveOps.map((item) => [item.cardId, item]));
        setLots((prevLots) =>
          prevLots.map((lot) => {
            const op = byCardId.get(lot.id);
            if (!op) return lot;
            const base = baselineByIdRef.current.get(lot.id);
            const fallbackDate = resetGatesRef.current.has(lot.gate)
              ? (base?.baseDate ?? lot.baseDate)
              : (base?.savedDate ?? lot.savedDate);
            const nextDate = op.plannedDate ?? fallbackDate;
            return {
              ...lot,
              plannedDate: nextDate,
              moveHistory: op.plannedDate === null ? (base?.moveHistory ?? []) : lot.moveHistory,
            };
          })
        );
        pushSharedDraftOp(step.gate, {
          type: "move",
          baseRevision,
          summary: `moved ${direction === "undo" ? step.undoLabel : step.redoLabel} (${step.gate})`,
          moves: moveOps,
        });
      } else {
        const nextIds = direction === "undo" ? step.beforeOrder : step.afterOrder;
        const nextNightIds = direction === "undo" ? step.beforeNight : step.afterNight;
        const key = JSON.stringify([step.gate, step.date]);
        setBoardCardOrder((prev) => {
          const next = new Map(prev);
          if (!nextIds || nextIds.length === 0) next.delete(key);
          else next.set(key, nextIds);
          return next;
        });
        setBoardNightCards((prev) => {
          const next = new Map(prev);
          if (nextNightIds === null) next.delete(key);
          else next.set(key, new Set(nextNightIds));
          return next;
        });
        pushSharedDraftOp(step.gate, {
          type: "reorder",
          baseRevision,
          date: step.date,
          cardIds: nextIds,
          nightCardIds: nextNightIds && nextNightIds.length > 0 ? nextNightIds : null,
          summary: `moved ${direction === "undo" ? step.undoLabel : step.redoLabel} (${step.gate})`,
        });
      }
      setSelectedLotIds(new Set());
    },
    [pushSharedDraftOp]
  );

  const undoRef = useRef<(stepId?: string) => void>(() => {});
  const redoRef = useRef<(stepId?: string) => void>(() => {});

  // stepId comes from a toast: its button only acts while that step is still the last one.
  const handleUndo = useCallback((stepId?: string) => {
    if (readOnly || loading || saving) return;
    const current = undoStackRef.current;
    if (current.length === 0) return;
    const top = current[current.length - 1];
    if (stepId && top.id !== stepId) return dismissBoardToast();
    setUndoStack(current.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), top]);
    applyPersonalStep(top, "undo");
    showBoardToast({ text: "Change undone", details: [{ text: `${top.gate} · ${top.undoLabel}` }], actionLabel: "Redo", onAction: () => redoRef.current(top.id) });
  }, [readOnly, loading, saving, applyPersonalStep]);

  const handleRedo = useCallback((stepId?: string) => {
    if (readOnly || loading || saving) return;
    const current = redoStackRef.current;
    if (current.length === 0) return;
    const top = current[current.length - 1];
    if (stepId && top.id !== stepId) return dismissBoardToast();
    setRedoStack(current.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), top]);
    applyPersonalStep(top, "redo");
    showBoardToast({ text: "Change redone", details: [{ text: `${top.gate} · ${top.redoLabel}` }], actionLabel: "Undo", onAction: () => undoRef.current(top.id) });
  }, [readOnly, loading, saving, applyPersonalStep]);
  undoRef.current = handleUndo;
  redoRef.current = handleRedo;

  // Undo and Redo survive a refresh of the tab, as the unsaved changes they belong to do. The steps come
  // back once, on the first board loaded, and only those that still fit it.
  const undoRestoredRef = useRef(false);
  useEffect(() => {
    if (readOnly || !data || undoRestoredRef.current) return;
    undoRestoredRef.current = true;
    const stored = readUndoSteps(username);
    if (!stored) return;
    const kept = keepValidUndoSteps(stored, {
      revisions: new Map(data.revisions.map((item) => [item.gate, item.revision])),
      dates: new Map(lotsRef.current.map((lot) => [lot.id, lot.plannedDate])),
      dateWithoutDraft: (cardId) => {
        const base = baselineByIdRef.current.get(cardId);
        return base && (resetGatesRef.current.has(base.gate) ? base.baseDate : base.savedDate);
      },
      order: boardCardOrderRef.current,
      nightCards: boardNightCardsRef.current,
    });
    setUndoStack(kept.undo);
    setRedoStack(kept.redo);
  }, [readOnly, data, username]);
  useEffect(() => {
    if (readOnly || !undoRestoredRef.current) return;
    const revisions = Object.fromEntries((dataRef.current?.revisions ?? []).map((item) => [item.gate, item.revision]));
    storeUndoSteps(username ? { user: username, revisions, undo: undoStack, redo: redoStack } : null);
  }, [readOnly, undoStack, redoStack, username]);

  // The toast's button must not outlive its steps: a save, a discard, a saved version on screen, or leaving the page.
  const noBoardSteps = undoStack.length === 0 && redoStack.length === 0;
  useEffect(() => {
    if (!readOnly && (noBoardSteps || preview)) dismissBoardToast();
  }, [readOnly, noBoardSteps, preview]);
  useEffect(() => () => dismissBoardToast(), []);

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
    if (draggedLot) {
      planScope(draggedLot.gate, draggedLot.plannedDate);
      if (hoverTargetDate) planScope(draggedLot.gate, hoverTargetDate);
    }
    return uniqueScopes(scopes);
  }, [capacityEditingScopes, lots, isDraftModified, boardCardOrder, draggedLot, hoverTargetDate]);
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
    selectedLotIds,
    boardLots,
    selectedLot,
    focusedBoardLot,
  ]);
  /** Puts one gate's shared draft on the board, with this screen's own changes that are still on their way. */
  const showGateDraft = useCallback((gate: string, draft: SharedGateDraft | null, today: string) => {
    const applied = applyGateSharedDraft(
      lotsRef.current,
      baselineByIdRef.current,
      boardCardOrderRef.current,
      gate,
      draft,
      today,
      boardNightCardsRef.current
    );
    // The next gate may be shown before this one is rendered; it must build on this board.
    lotsRef.current = applied.lots;
    boardCardOrderRef.current = applied.boardCardOrder;
    boardNightCardsRef.current = applied.boardNightCards;
    setLots(applied.lots);
    setBoardCardOrder(applied.boardCardOrder);
    setBoardNightCards(applied.boardNightCards);
    return applied.passedDraftLots;
  }, []);

  /**
   * Shows what the server has stored for one gate, and loads the board again when its source rows change too
   * (Plan Updates, Reset to Required). opType is what a colleague just did; without it this screen is catching up
   * on changes it missed, and the answer says in one line what those were (null when the board looks the same).
   */
  const showStoredDraft = useCallback(
    (gate: string, stored: SharedGateDraft | null, opType?: SharedDraftEvent["opType"], updatedByName?: string): string | null => {
      const current = dataRef.current;
      if (!current) return null;
      const lastPerson = updatedByName || stored?.updatedByName || stored?.updatedBy || "A colleague";
      setDraftMetaByGate((prev) => {
        const next = { ...prev };
        if (stored) next[gate] = { updatedByName: stored.updatedByName || stored.updatedBy, updatedAt: stored.updatedAt };
        else delete next[gate];
        return next;
      });
      const draft = draftSync.overlay(gate, stored, current.revisions.find((item) => item.gate === gate)?.revision ?? 0);
      const mode = draft?.draftMode ?? "normal";
      const isDiscarded = opType ? opType === "discard" : !draft;
      const shownLots = syncLotsByGateRef.current[gate] ?? [];
      const rowsChange =
        opType === "sync" ||
        opType === "reset" ||
        mode !== gateMode(gate, resetGatesRef.current, syncGatesRef.current) ||
        (mode === "sync" && (draft!.syncLots.length !== shownLots.length || draft!.syncLots.some((lot) => !shownLots.includes(lot))));

      if (rowsChange) {
        const nextReset = new Set(resetGatesRef.current);
        const nextSync = new Set(syncGatesRef.current);
        const nextSyncLots: Record<string, readonly string[]> = { ...syncLotsByGateRef.current };
        nextReset.delete(gate);
        nextSync.delete(gate);
        delete nextSyncLots[gate];
        if (mode === "reset") nextReset.add(gate);
        else if (mode === "sync") {
          nextSync.add(gate);
          if (draft?.syncLots.length) nextSyncLots[gate] = draft.syncLots;
        }
        setLiveGates(nextReset, nextSync, nextSyncLots);
        void load(true, "keep", isDiscarded ? new Set([gate]) : new Set());
        return `${lastPerson} updated ${gate}`;
      }

      const orderOf = (order: BoardCardOrder, night: BoardNightCardMap) =>
        JSON.stringify([...order, ...[...night].map(([key, ids]) => [key, [...ids]])]
          .filter(([key]) => (JSON.parse(key as string) as [string, string])[0] === gate).map((entry) => JSON.stringify(entry)).sort());
      const lotsBefore = lotsRef.current;
      const orderBefore = orderOf(boardCardOrderRef.current, boardNightCardsRef.current);
      const passedLots = showGateDraft(gate, draft, current.today);
      if (isDiscarded) {
        setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => key.split("|")[0] !== gate)));
        setUndoStack((prev) => prev.filter((step) => step.gate !== gate));
        setRedoStack((prev) => prev.filter((step) => step.gate !== gate));
        setPassedDraftNotices((prev) => prev.filter((item) => item.gate !== gate));
      } else if (passedLots.length > 0) {
        setPassedDraftNotices((prev) => [...prev.filter((item) => item.gate !== gate), ...passedLots]);
      }
      return describeMissedChanges(gate, lotsBefore, lotsRef.current, draft, lastPerson,
        orderBefore !== orderOf(boardCardOrderRef.current, boardNightCardsRef.current));
    },
    [load, setLiveGates, showGateDraft]
  );

  /**
   * Loads the shared drafts and shows every gate this screen fell behind on, or the given gates in any case.
   * Gives one line per gate that looked different, or null when the server could not be reached.
   */
  const isCatchingUpRef = useRef(false);
  const catchUp = useCallback(async (gates?: readonly string[]): Promise<string[] | null> => {
    if (readOnly || snapshot || typeof fetchSharedDrafts !== "function" || (!gates && isCatchingUpRef.current)) return [];
    isCatchingUpRef.current = true;
    const shownBefore = new Map(sharedDraftSeqRef.current);
    try {
      const { drafts, versions } = await fetchSharedDrafts();
      const current = dataRef.current;
      if (!current) return [];
      const lines: string[] = [];
      let hasNewerPlan = false;
      for (const gate of gates ?? gatesBehind(versions, shownBefore, draftSync.isBusy)) {
        const version = versions[gate];
        // Something newer reached this screen while this was on its way.
        if (!version || sharedDraftSeqRef.current.get(gate) !== shownBefore.get(gate)) continue;
        noteDraftSeq(gate, version.draftSeq);
        const revision = current.revisions.find((item) => item.gate === gate)?.revision ?? 0;
        if (version.baseRevision > revision) {
          hasNewerPlan = true;
          lines.push(`${version.updatedByName || "A colleague"} saved ${gate} plan`);
          continue;
        }
        const line = showStoredDraft(gate, drafts[gate]?.baseRevision === revision ? drafts[gate] : null, undefined, version.updatedByName);
        if (line) lines.push(line);
      }
      if (hasNewerPlan) void load(true, "keep");
      return lines;
    } catch {
      return null;
    } finally {
      isCatchingUpRef.current = false;
    }
  }, [readOnly, snapshot, load, noteDraftSeq, showStoredDraft]);

  const showMissedChanges = useCallback((lines: readonly string[] | null) => {
    if (lines?.length) toast(lines.join(". "), { id: "peer-draft-missed", duration: 6000, style: { maxWidth: 460 } });
  }, []);
  catchUpRef.current = () => catchUp().then(showMissedChanges);

  // Sent when the live connection opens (also after a background tab or a lost network) and every few seconds.
  const handleDraftVersions = useCallback((versions: DraftVersions) => {
    if (!dataRef.current || loadingRef.current) return;
    if (gatesBehind(versions, sharedDraftSeqRef.current, draftSync.isBusy).length) void catchUpRef.current();
  }, []);

  const handleIncomingDraft = useCallback(
    (event: SharedDraftEvent) => {
      if (readOnly || snapshot) return;
      if (event.tabId && event.tabId === presenceTabIdRef.current) return;
      const lastSeq = sharedDraftSeqRef.current.get(event.gate) ?? 0;
      if (event.draftSeq <= lastSeq) return;
      noteDraftSeq(event.gate, event.draftSeq);

      const currentData = dataRef.current;
      if (!currentData) return;
      const currentRev = currentData.revisions.find((item) => item.gate === event.gate)?.revision ?? 0;
      if (event.draft && event.draft.baseRevision !== currentRev) {
        void load(true, "keep");
        return;
      }

      if (draftSync.pendingGates().includes(event.gate)) overlappedGatesRef.current.add(event.gate);
      showStoredDraft(event.gate, event.draft, event.opType);

      const actorName = event.actor?.displayName || event.actor?.username || "Teammate";
      toast(
        event.summary ? `${actorName} ${event.summary}` : `${actorName} updated ${event.gate} draft`,
        { id: `peer-draft-${event.gate}`, duration: 2400 }
      );
    },
    [readOnly, snapshot, load, noteDraftSeq, showStoredDraft]
  );

  /** Forgets every unsaved change of these gates on this screen; the caller loads the board again. */
  const forgetGateDrafts = useCallback(
    (savedGates: ReadonlySet<string>) => {
      for (const gate of savedGates) {
        noteDraftSeq(gate, null);
        for (const lot of lotsRef.current) {
          if (lot.gate === gate) {
            draftRef.current.delete(lot.id);
            draftHistoryRef.current.delete(lot.id);
          }
        }
      }
      const nextReset = new Set([...resetGatesRef.current].filter((gate) => !savedGates.has(gate)));
      const nextSync = new Set([...syncGatesRef.current].filter((gate) => !savedGates.has(gate)));
      setLiveGates(nextReset, nextSync);
      setDraftMetaByGate((prev) => {
        const next = { ...prev };
        for (const gate of savedGates) delete next[gate];
        return next;
      });
      setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => !savedGates.has(key.split("|")[0]))));
      setBoardCardOrder(
        (prev) => new Map([...prev].filter(([key]) => !savedGates.has((JSON.parse(key) as [string, string])[0])))
      );
      setBoardNightCards(
        (prev) => new Map([...prev].filter(([key]) => !savedGates.has((JSON.parse(key) as [string, string])[0])))
      );
      setUndoStack((prev) => prev.filter((step) => !savedGates.has(step.gate)));
      setRedoStack((prev) => prev.filter((step) => !savedGates.has(step.gate)));
      setPassedDraftNotices((prev) => prev.filter((item) => !savedGates.has(item.gate)));
    },
    [setLiveGates, noteDraftSeq]
  );

  // What became of this screen's own changes on the server (their messages are in draftSync).
  const handleDraftSync = (event: DraftSyncEvent) => {
    if (event.type === "stored") {
      const { gate } = event.change;
      const { draft, draftSeq } = event.result;
      const shownSeq = sharedDraftSeqRef.current.get(gate) ?? 0;
      const isOverlapped = overlappedGatesRef.current.delete(gate);
      if (draftSeq <= shownSeq) {
        // A colleague's change came after ours and is on screen under it: show the two as the server has them.
        if (isOverlapped) void catchUp([gate]);
        return;
      }
      noteDraftSeq(gate, draftSeq);
      if (isOverlapped || draftSeq !== shownSeq + 1) {
        // The answer also holds a colleague's change, made at the same time or missed by this screen.
        showMissedChanges([showStoredDraft(gate, draft)].filter((line) => line !== null));
        return;
      }
      setDraftMetaByGate((prev) => {
        const next = { ...prev };
        if (draft) next[gate] = { updatedByName: draft.updatedByName || draft.updatedBy, updatedAt: draft.updatedAt };
        else delete next[gate];
        return next;
      });
    } else if (event.type === "rejected") {
      forgetGateDrafts(new Set([event.gate]));
      setLots((prev) => prev.map((lot) => (lot.gate === event.gate ? (baselineByIdRef.current.get(lot.id) ?? lot) : lot)));
      void load(true, "keep");
    }
  };
  const handleDraftSyncRef = useRef(handleDraftSync);
  handleDraftSyncRef.current = handleDraftSync;
  useEffect(() => (readOnly ? undefined : followDraftSync((event) => handleDraftSyncRef.current(event))), [readOnly]);

  const handleIncomingPlanSaved = useCallback(
    (event: PlanSavedEvent) => {
      if (readOnly || snapshot || !event.saved.length) return;
      const savedGates = new Set(event.saved.map((item) => item.gate));
      draftSync.dropDiscards(savedGates);
      forgetGateDrafts(savedGates);

      if (event.savedBy !== user?.username) {
        const label = formatGateList(event.saved.map((item) => item.gate));
        toast.success(
          `${event.savedByName || event.savedBy} ${event.kind === "restore" ? "restored" : "saved"} ${label} plan`,
          { id: "peer-plan-saved", duration: 3500 }
        );
      }
      void load(true, "keep", savedGates);
    },
    [readOnly, snapshot, user?.username, forgetGateDrafts, load]
  );

  const handleIncomingNoteUpdated = useCallback(
    (event: NoteUpdatedEvent) => {
      if (event.kind === "lot") {
        handleLotNoteChange(event.lotNo, event.entry ?? null);
      } else if (event.kind === "shift") {
        handleShiftNoteChange(event.gate, event.date, event.shift, event.entry ?? null);
      }
    },
    [handleLotNoteChange, handleShiftNoteChange]
  );

  // Another planner (or tab) excluded or restored Input WIP: reload so the board, its load and a
  // later Save match the server, which already leaves excluded Need WIP out.
  const handleIncomingNeedWip = useCallback(
    (event: NeedWipEvent) => {
      if (readOnly || snapshot) return;
      if (event.by !== user?.username) toast(needWipEventMessage(event), { id: "peer-need-wip", duration: 3500 });
      void load(true, "keep");
    },
    [readOnly, snapshot, user?.username, load]
  );

  const presence = useEditingPresence(
    editingScopes,
    !readOnly && !preview,
    liveActivity,
    {
      onDraft: handleIncomingDraft,
      onDraftVersions: handleDraftVersions,
      onPlanSaved: handleIncomingPlanSaved,
      onNoteUpdated: handleIncomingNoteUpdated,
      onNeedWip: handleIncomingNeedWip,
    }
  );
  presenceTabIdRef.current = presence.tabId ?? null;

  // A card can only land on a day from today on which its gate is open.
  const isValidMoveTarget = useCallback(
    (gate: string, targetDate: string) => {
      const day = activeCapacity[gate]?.[targetDate];
      return Boolean(day && !day.off && targetDate >= today);
    },
    [activeCapacity, today]
  );

  const notifyPastDayReorderBlocked = useCallback(() => {
    toast.error(
      <div className="leading-snug">
        <div className="font-semibold text-[12.5px]">Past days cannot be reordered</div>
        <div className="text-[11.5px] opacity-75 mt-0.5">
          Move the lot to today or a future date first
        </div>
      </div>,
      { id: "past-day-reorder", duration: 4000 }
    );
  }, []);

  const commitReorderRef = useRef<(staged: StagedReorder) => void>(() => {});
  const commitMoveRef = useRef<(lotsToMove: LotItem[], targetDate: string) => void>(() => {});
  // Moving cards needs a planner. Right after a sign-in the page has not rendered with the new user yet,
  // so the change waits a moment and then runs through the newest handler.
  const runAsPlanner = useCallback((action: () => void) => {
    void requirePlanner(canEditPlanning ? action : () => { window.setTimeout(action, 50); });
  }, [canEditPlanning, requirePlanner]);

  const handleStageReorder = useCallback((movingIds: string[], targetId: string, position: "before" | "after") => {
    if (saving || loading || readOnly || !data) return;
    const board = sourceBoardLots;
    const passedIds = new Set(board.filter((lot) => lot.passedGate).map((lot) => lot.id));
    if (passedIds.has(targetId) || movingIds.some((id) => passedIds.has(id))) return;
    const target = board.find((lot) => lot.id === targetId);
    if (!target) return;
    if (target.plannedDate < today) {
      setDraggedLot(null);
      setHoverTargetDate(null);
      notifyPastDayReorderBlocked();
      return;
    }
    const targetAlloc = baseShiftAllocations.get(target.sourceIds?.[0] ?? target.id)?.status;
    const targetShift: Shift | null =
      targetAlloc === "night" ? "night" : targetAlloc === "day" ? "day" : null;
    const result = reorderBoardCardsWithShift(
      board,
      effectiveBoardCardOrder,
      effectiveBoardNightCards,
      movingIds,
      targetId,
      position,
      targetShift,
      manualOrderKeys
    );
    if (!result.changed) return;
    const sameDay = (lot: LotItem) => lot.gate === target.gate && lot.plannedDate === target.plannedDate;
    const staged: StagedReorder = {
      mode: "card",
      movingIds,
      targetId,
      position,
      targetShift,
      before: applyBoardCardOrder(board, effectiveBoardCardOrder, manualOrderKeys).filter(sameDay),
      after: applyBoardCardOrder(board, result.order, manualOrderKeys).filter(sameDay),
    };
    setDraggedLot(null);
    setHoverTargetDate(null);
    runAsPlanner(() => commitReorderRef.current(staged));
  }, [
    saving,
    loading,
    readOnly,
    data,
    sourceBoardLots,
    today,
    notifyPastDayReorderBlocked,
    baseShiftAllocations,
    effectiveBoardCardOrder,
    manualOrderKeys,
    effectiveBoardNightCards,
    runAsPlanner,
  ]);

  const handleStageMoveToShift = useCallback(
    (movingIds: string[], targetDate: string, targetShift: Shift) => {
      if (saving || loading || readOnly || !data || movingIds.length === 0) return;
      const board = sourceBoardLots;
      const passedIds = new Set(board.filter((lot) => lot.passedGate).map((lot) => lot.id));
      if (movingIds.some((id) => passedIds.has(id))) return;
      const firstMoving = board.find((lot) => lot.id === movingIds[0]);
      if (!firstMoving || firstMoving.plannedDate !== targetDate) return;
      const movingIdSet = new Set(movingIds);
      const movingNonLots = board.filter((lot) => movingIdSet.has(lot.id) && lotKind(lot) !== "lot");
      if (movingNonLots.length > 0) {
        const isNeed = movingNonLots.every((lot) => lotKind(lot) === "need");
        setDraggedLot(null);
        setHoverTargetDate(null);
        toast.error(
          <div className="leading-snug">
            <div className="font-semibold text-[12.5px]">
              {isNeed ? "Input WIP has no shift load" : "Cards without a lot ID have no shift load"}
            </div>
            <div className="text-[11.5px] opacity-75 mt-0.5">
              Only actual lots can be assigned to Day or Night Shift
            </div>
          </div>,
          { id: "need-wip-no-shift", duration: 3500 }
        );
        return;
      }
      if (targetDate < today) {
        setDraggedLot(null);
        setHoverTargetDate(null);
        notifyPastDayReorderBlocked();
        return;
      }
      const dayCap = activeCapacity[firstMoving.gate]?.[targetDate];
      if (!dayCap || dayCap.off || !dayCap.shifts?.[targetShift]?.open) {
        const shiftName = targetShift === "night" ? "Night Shift" : "Day Shift";
        toast.error(
          <div className="leading-snug">
            <div className="font-semibold text-[12.5px] tabular-nums">
              {shiftName} is closed on {dayjs(targetDate).format("DD/MM")}
            </div>
            <div className="text-[11.5px] opacity-75 mt-0.5">
              Open the shift in Capacity Settings, or move to another day
            </div>
          </div>,
          { id: "shift-closed", duration: 4000 }
        );
        return;
      }
      const showShiftFullToast = (shift: Shift, blockedLots: LotItem[]) => {
        if (blockedLots.length === 0) return;
        const needMin = Math.round(
          blockedLots.reduce((sum, lot) => sum + (lot.loadMin ?? 0), 0)
        );
        // On AT-FVAC only the time of the lots' own machine type is free for them.
        const leftMin = Math.round(shiftUse(
          dayCap.shifts?.[shift],
          allCategoryBoardLots
            .filter((lot) => !lot.passedGate && lot.gate === firstMoving.gate && lot.plannedDate === targetDate)
            .map((lot) => ({
              mcType: lot.mcType,
              min: baseShiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.[shift === "day" ? "dayMin" : "nightMin"] ?? 0,
            })),
          blockedLots.map((lot) => ({ mcType: lot.mcType, min: lot.loadMin ?? 0 }))
        ).leftMin);
        const lotSubject = blockedLots.length === 1 ? "Lot takes" : `${blockedLots.length} lots take`;
        const shiftName = shift === "night" ? "Night Shift" : "Day Shift";
        const shortShift = shift === "night" ? "Night" : "Day";
        const byPeople = countsPeople(firstMoving.gate, dayCap);
        toast.error(
          <div className="leading-snug">
            <div className="font-semibold text-[12.5px] tabular-nums">
              {byPeople ? `No room in ${shiftName} for ${blockedLots.length === 1 ? "this lot" : `these ${blockedLots.length} lots`}`
                : `${shiftName} full — ${lotSubject} ${needMin.toLocaleString()} min, only ${leftMin.toLocaleString()} min free`}
            </div>
            <div className="text-[11.5px] opacity-75 mt-0.5">
              Drop above a {shortShift} card to swap, or add {byPeople ? "OT or people" : "OT/MC"}
            </div>
          </div>,
          { id: `${shift}-shift-full`, duration: 4000 }
        );
      };

      const movingSet = new Set(movingIds);
      const movingNotInTarget = board.filter(
        (lot) =>
          movingSet.has(lot.id) &&
          baseShiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status !== targetShift
      );
      const result = moveBoardCardsToShift(
        board,
        effectiveBoardCardOrder,
        effectiveBoardNightCards,
        movingIds,
        targetShift,
        baseShiftAllocations,
        manualOrderKeys
      );
      if (!result.changed) {
        if (movingNotInTarget.length > 0) {
          showShiftFullToast(targetShift, movingNotInTarget);
        }
        return;
      }
      const sameDay = (lot: LotItem) => lot.gate === firstMoving.gate && lot.plannedDate === targetDate;
      const key = JSON.stringify([firstMoving.gate, targetDate]);
      const beforeDay = applyBoardCardOrder(board, effectiveBoardCardOrder, manualOrderKeys).filter(sameDay);
      const afterDay = applyBoardCardOrder(board, result.order, manualOrderKeys).filter(sameDay);
      const afterNightCardIds = new Set(result.nightCards.get(key) ?? []);
      // If dragging Overflow card(s) onto a full Night Shift changes neither position nor shift (still Overflow),
      // explain that Night Shift is full instead of recording a change that does nothing.
      if (
        targetShift === "night" &&
        movingNotInTarget.length > 0 &&
        movingNotInTarget.every((lot) => baseShiftAllocations.get(lot.sourceIds?.[0] ?? lot.id)?.status === "over") &&
        beforeDay.every((lot, idx) => lot.id === afterDay[idx]?.id)
      ) {
        const projectedShifts = allocateBoardShifts(data, afterDay, {
          excludePassed: true,
          nightCardIds: afterNightCardIds,
        });
        if (movingNotInTarget.every((lot) => projectedShifts.get(lot.sourceIds?.[0] ?? lot.id)?.status === "over")) {
          showShiftFullToast("night", movingNotInTarget);
          return;
        }
      }
      setDraggedLot(null);
      setHoverTargetDate(null);
      runAsPlanner(() => commitReorderRef.current({ mode: "shift", movingIds, targetShift, before: beforeDay, after: afterDay }));
    },
    [
      saving,
      loading,
      readOnly,
      data,
      sourceBoardLots,
      today,
      notifyPastDayReorderBlocked,
      allCategoryBoardLots,
      activeCapacity,
      effectiveBoardCardOrder,
      manualOrderKeys,
      effectiveBoardNightCards,
      baseShiftAllocations,
      runAsPlanner,
    ]
  );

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

  const commitReorder = useCallback((staged: StagedReorder) => {
    if (saving || loading || readOnly || !data) return;
    const { mode, movingIds, targetId, position, targetShift, before, after } = staged;
    const board = sourceBoardLots;
    const ordered = applyBoardCardOrder(board, effectiveBoardCardOrder, manualOrderKeys);
    const currentDay = ordered.filter((lot) => lot.gate === before[0].gate && lot.plannedDate === before[0].plannedDate);
    // A sign-in can come between the drop and this point: do not apply it to a day that changed meanwhile.
    if (currentDay.length !== before.length || currentDay.some((lot, index) =>
      lot.id !== before[index].id || JSON.stringify(lot.sourceIds) !== JSON.stringify(before[index].sourceIds))) {
      toast.error("Plan changed — please try again");
      return;
    }
    const result =
      mode === "shift" && targetShift
        ? moveBoardCardsToShift(
            board,
            effectiveBoardCardOrder,
            effectiveBoardNightCards,
            movingIds,
            targetShift,
            baseShiftAllocations,
            manualOrderKeys
          )
        : targetId && position
          ? reorderBoardCardsWithShift(
              board,
              effectiveBoardCardOrder,
              effectiveBoardNightCards,
              movingIds,
              targetId,
              position,
              targetShift,
              manualOrderKeys
            )
          : { order: effectiveBoardCardOrder, nightCards: effectiveBoardNightCards, changed: false };
    if (!result.changed) return;
    const gate = before[0].gate;
    const date = before[0].plannedDate;
    const groupKey = JSON.stringify([gate, date]);
    const prevNightSet = effectiveBoardNightCards.get(groupKey) ?? new Set<string>();
    const nextNightSet = result.nightCards.get(groupKey) ?? new Set<string>();
    const changedShiftIds = new Set(
      movingIds.filter((id) => prevNightSet.has(id) !== nextNightSet.has(id))
    );
    const shiftNote =
      changedShiftIds.size > 0 && targetShift
        ? (targetShift === "night" ? "Moved to Night Shift" : "Moved to Day Shift")
        : undefined;
    const timestamp = Date.now();
    const reorderEventId = `mh-order-${timestamp}-${++moveSequenceRef.current}`;
    const history = reorderMoveHistory(
      ordered,
      applyBoardCardOrder(board, result.order, manualOrderKeys),
      movingIds,
      {
        id: reorderEventId,
        changedAt: new Date(timestamp).toISOString(),
        changedBy: `${user?.full_name || user?.username || "Planner"} · Draft`,
        ...(shiftNote ? { note: shiftNote } : {}),
      },
      changedShiftIds
    );
    const dayStr = dayjs(date).format("DD/MM");
    const newShift = targetShift === "night" ? "Night Shift" : "Day Shift";
    const toShift = shiftNote ? ` · ${newShift}` : "";
    let undoLabel = `${movingIds.length} lots back to their old ${mode === "shift" ? "shift" : "queue"} · ${dayStr}`;
    let redoLabel = `${movingIds.length} lots to ${mode === "shift" ? newShift : "a new queue"} · ${dayStr}`;
    let toastText = `Reordered ${movingIds.length} lots${toShift}`;
    if (movingIds.length === 1) {
      const movedId = movingIds[0];
      // The queue number on the card: lots that already passed the gate have none.
      const queuePos = (day: LotItem[]) => day.filter((item) => !item.passedGate).findIndex((item) => item.id === movedId) + 1;
      const beforePos = queuePos(before);
      const afterPos = queuePos(after);
      const movedLot = before.find((item) => item.id === movedId);
      const lotLabel = movedLot?.label ?? "1 lot";
      if (beforePos === afterPos) {
        const oldStatus = baseShiftAllocations.get(movedLot?.sourceIds?.[0] ?? movedId)?.status;
        const oldShift = oldStatus === "night" ? "Night Shift" : oldStatus === "day" ? "Day Shift" : "Overflow";
        toastText = `${lotLabel} · ${newShift} (was ${oldShift})`;
        undoLabel = `${lotLabel} back to ${oldShift} · ${dayStr}`;
        redoLabel = `${lotLabel} to ${newShift} · ${dayStr}`;
      } else {
        toastText = `${lotLabel} · Queue ${afterPos} (was ${beforePos})${toShift}`;
        undoLabel = `${lotLabel} back to queue ${beforePos} · ${dayStr}`;
        redoLabel = `${lotLabel} to queue ${afterPos} · ${dayStr}`;
      }
    }
    const beforeOrder = boardCardOrder.has(groupKey) ? [...(boardCardOrder.get(groupKey) ?? [])] : null;
    const afterOrder = result.order.has(groupKey) ? [...(result.order.get(groupKey) ?? [])] : null;
    const beforeNight = boardNightCards.has(groupKey) ? [...(boardNightCards.get(groupKey) ?? [])] : null;
    const afterNightList = [...nextNightSet];
    const baseRevision = data.revisions.find((item) => item.gate === gate)?.revision ?? 0;

    setUndoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_STEPS - 1)),
      {
        kind: "reorder",
        id: reorderEventId,
        gate,
        date,
        undoLabel,
        redoLabel,
        beforeOrder,
        afterOrder,
        beforeNight,
        afterNight: afterNightList,
      },
    ]);
    setRedoStack([]);
    setBoardCardOrder((current) => {
      const nextMap = new Map(current);
      if (afterOrder) nextMap.set(groupKey, afterOrder);
      return nextMap;
    });
    setBoardNightCards((current) => {
      const nextMap = new Map(current);
      nextMap.set(groupKey, new Set(afterNightList));
      return nextMap;
    });
    setLots((current) => appendMoveHistory(current, history));
    setSelectedLotIds(new Set());
    // A new order can push other lots of the day out of its shifts.
    const overCount = (day: LotItem[], nightCardIds: ReadonlySet<string>) => {
      const shifts = allocateBoardShifts(data, day, { excludePassed: true, nightCardIds });
      return day.filter((lot) => shifts.get(lot.id)?.status === "over").length;
    };
    const pushedOver = overCount(after, nextNightSet) - overCount(before, prevNightSet);
    showBoardToast({
      text: toastText,
      details: [
        { text: `${gate} · ${dayjs(date).format("ddd DD/MM")}` },
        ...(pushedOver > 0 ? [{ text: `${pushedOver} more in Overflow`, alert: true }] : []),
      ],
      actionLabel: "Undo",
      onAction: () => undoRef.current(reorderEventId),
    });
    pushSharedDraftOp(gate, {
      type: "reorder",
      baseRevision,
      date,
      cardIds: afterOrder,
      nightCardIds: afterNightList.length > 0 ? afterNightList : null,
      summary: `moved ${redoLabel} (${gate})`,
    });
  }, [
    saving,
    loading,
    readOnly,
    data,
    sourceBoardLots,
    boardCardOrder,
    boardNightCards,
    effectiveBoardCardOrder,
    manualOrderKeys,
    effectiveBoardNightCards,
    baseShiftAllocations,
    user,
    pushSharedDraftOp,
  ]);
  commitReorderRef.current = commitReorder;

  // Checks the whole group, then moves it at once. Nothing asks first: the toast says what is late or
  // overloaded and offers Undo, and Save checks the gate again.
  const handleStageMoveLots = useCallback(
    (lotsToStage: LotItem[], targetDate: string) => {
      if (readOnly) return;
      setDraggedLot(null);
      setHoverTargetDate(null);
      if (lotsToStage.some((lot) => lot.passedGate)) {
        toast.error("Cannot move — lot already passed this gate");
        return;
      }
      const ids = new Set(lotsToStage.flatMap((lot) => lot.sourceIds || [lot.id]));
      const currentLots = expandBoardLots(lots, lotsToStage);
      if (!data || currentLots.length !== ids.size) {
        toast.error("Plan changed — please try again");
        return;
      }
      if (new Set(currentLots.map((lot) => lot.gate)).size > 1) {
        toast.error("Cannot move — move one gate at a time");
        return;
      }
      if (targetDate < today) {
        toast.error("Cannot move to a past date");
        return;
      }
      const targetGate = currentLots[0]?.gate;
      if (!targetGate || !isValidMoveTarget(targetGate, targetDate)) {
        toast.error(`Cannot move — ${dayjs(targetDate).format("DD/MM")} is closed (Off)`);
        return;
      }
      if (currentLots.some((lot) => lotKind(lot) === "unidentified")) {
        toast.error("Cannot move — card has no lot ID");
        return;
      }
      if (currentLots.some((lot) => lot.loadMin === null)) {
        toast.error("Cannot move — lot workload is unavailable");
        return;
      }
      if (currentLots.some((lot) => !lot.leadDays || lot.leadDays < 1 || !Number.isInteger(lot.leadDays))) {
        toast.error("Cannot move — missing master lead time");
        return;
      }
      if (currentLots.some((lot) => !occupancyWindow(data, lot, targetDate))) {
        toast.error("Cannot move — exceeds planning calendar range");
        return;
      }
      const changedLots = lotsToStage.filter((lot) => lot.plannedDate !== targetDate);
      if (changedLots.length === 0) return;
      runAsPlanner(() => {
        setSelectedLotId(null);
        commitMoveRef.current(changedLots, targetDate);
      });
    },
    [lots, today, isValidMoveTarget, data, readOnly, runAsPlanner]
  );

  const handleStageMoveLot = useCallback((lot: LotItem, targetDate: string) => {
    handleStageMoveLots([lot], targetDate);
  }, [handleStageMoveLots]);

  const handleSelectGridCell = useCallback(
    (gateId: string | null, dateStr: string | null) => {
      setSelectedGridGate(gateId);
      setSelectedGridDate(dateStr);
      // AT-FIN (LINE_MP_GATES): a day cell opens its summary card; any other cell closes it.
      const summary = gateId && dateStr && Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gateId)
        ? { gate: gateId, date: dateStr }
        : null;
      setSummaryCell(summary);
      // The board shows one gate at a time; picking a gate in the grid switches it.
      if (gateId) {
        setBoardGate(gateId);
        setSelectedLotIds(new Set());
      }
      // Grid and board use the same arrival date and process filter.
      // Focusing a date scrolls the page down to the board, so a cell that opens the card leaves it to the card's link.
      setFocusedBoardDate(summary ? null : dateStr);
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

  const [pendingExcludeNeedWip, setPendingExcludeNeedWip] = useState<LotItem | null>(null);
  const [excludingNeedWip, setExcludingNeedWip] = useState(false);

  const handleRequestExcludeNeedWip = useCallback(
    (lot: LotItem) => {
      if (readOnly) return;
      if (!canEditPlanning) {
        void requirePlanner();
        return;
      }
      setPendingExcludeNeedWip(lot);
    },
    [readOnly, canEditPlanning, requirePlanner]
  );

  const handleConfirmExcludeNeedWip = useCallback(
    async (lot: LotItem) => {
      if (readOnly || excludingNeedWip) return;
      setExcludingNeedWip(true);
      try {
        await excludeNeedWip({
          gate: lot.gate,
          prdName: lot.product,
          dueDate: lot.dueDate,
          arriveBy: lot.plannedDate || lot.baseDate || null,
          qty: lot.qty,
        });
        setPendingExcludeNeedWip(null);
        setSelectedLotId((prev) => (prev === lot.id ? null : prev));
        setSelectedLotIds((prev) => {
          if (!prev.has(lot.id)) return prev;
          const next = new Set(prev);
          next.delete(lot.id);
          return next;
        });
        await load(true, "keep");
        toast.success(`Removed ${lot.product} (Input WIP) from ${lot.gate}`);
      } catch (err) {
        toast.error(toApiFailure(err).message);
      } finally {
        setExcludingNeedWip(false);
      }
    },
    [readOnly, excludingNeedWip, load]
  );

  const handleRestoreExcludedNeedWip = useCallback(
    async (item: { gate: string; prdName: string; dueDate: string }) => {
      if (readOnly || excludingNeedWip) return;
      if (!canEditPlanning) {
        void requirePlanner();
        return;
      }
      setExcludingNeedWip(true);
      try {
        await restoreExcludedNeedWip({
          gate: item.gate,
          prdName: item.prdName,
          dueDate: item.dueDate,
        });
        await load(true, "keep");
        toast.success(`Restored ${item.prdName} (Input WIP) to ${item.gate}`);
      } catch (err) {
        toast.error(toApiFailure(err).message);
      } finally {
        setExcludingNeedWip(false);
      }
    },
    [readOnly, excludingNeedWip, canEditPlanning, requirePlanner, load]
  );

  const handleRestoreAllExcludedNeedWips = useCallback(
    async (gate: string) => {
      if (readOnly || excludingNeedWip) return;
      if (!canEditPlanning) {
        void requirePlanner();
        return;
      }
      setExcludingNeedWip(true);
      try {
        await restoreExcludedNeedWip({ gate, restoreAll: true });
        await load(true, "keep");
        toast.success(`Restored all excluded Input WIP items to ${gate}`);
      } catch (err) {
        toast.error(toApiFailure(err).message);
      } finally {
        setExcludingNeedWip(false);
      }
    },
    [readOnly, excludingNeedWip, canEditPlanning, requirePlanner, load]
  );

  const commitMove = useCallback(
    (lotsToMove: LotItem[], targetDate: string) => {
      if (readOnly || !data) return;
      const ids = new Set(lotsToMove.flatMap((lot) => lot.sourceIds || [lot.id]));
      const stagedDates = new Map(lotsToMove.flatMap((lot) => (lot.sourceIds || [lot.id]).map((id) => [id, lot.plannedDate] as const)));
      const currentLots = expandBoardLots(lots, lotsToMove);
      if (currentLots.length !== ids.size || currentLots.some((lot) =>
        lot.plannedDate !== stagedDates.get(lot.id) || !isValidMoveTarget(lot.gate, targetDate) || !occupancyWindow(data, lot, targetDate))) {
        toast.error("Selected lots or date are no longer available");
        return;
      }
      const targetLoad = previewMove(data, lotsToMove, targetDate).impactRows.find((row) => row.isTarget);
      const late = lateLotsOn(lotsToMove, targetDate, plannedIndex, data);
      const moveTimestamp = Date.now();
      const eventId = `mh-${moveTimestamp}-${++moveSequenceRef.current}`;
      const boardIds = new Map(lotsToMove.flatMap((lot) => (lot.sourceIds ?? [lot.id]).map((id) => [id, lot.id] as const)));
      const changedAt = new Date(moveTimestamp).toISOString();
      const changedBy = `${user?.full_name || user?.username || "Planner"} · Draft`;
      const toStr = dayjs(targetDate).format("DD/MM");
      const fromDates = Array.from(new Set(lotsToMove.map((lot) => lot.plannedDate)));
      const subject = lotsToMove.length === 1 ? lotsToMove[0].label : `${lotsToMove.length} lots`;
      const undoLabel = `${subject} back to ${fromDates.length === 1 ? dayjs(fromDates[0]).format("DD/MM") : "their old dates"}`;
      const redoLabel = `${subject} to ${toStr}`;
      const gate = currentLots[0].gate;
      const baseRevision = data.revisions.find((item) => item.gate === gate)?.revision ?? 0;
      const beforeMoves: SharedDraftMoveOpItem[] = [];
      const afterMoves: SharedDraftMoveOpItem[] = [];
      for (const lot of currentLots) {
        if (lot.plannedDate === targetDate) continue;
        const base = baselineByIdRef.current.get(lot.id);
        const baselineDate = resetGatesRef.current.has(lot.gate)
          ? (base?.baseDate ?? lot.baseDate)
          : (base?.savedDate ?? lot.savedDate);
        const shiftDays = dayjs(targetDate).diff(dayjs(lot.plannedDate), "day");
        const note = shiftDays < 0 ? `Pulled ${Math.abs(shiftDays)}d earlier` : `Pushed +${shiftDays}d later`;
        beforeMoves.push({
          cardId: lot.id,
          plannedDate: lot.plannedDate === baselineDate ? null : lot.plannedDate,
          fromDate: baselineDate,
          lotLabel: lot.label,
          product: lot.product,
          note: `Reverted to ${dayjs(lot.plannedDate).format("DD/MM")}`,
          eventId: `${eventId}-undo-${boardIds.get(lot.id) ?? lot.id}`,
        });
        afterMoves.push({
          cardId: lot.id,
          plannedDate: targetDate === baselineDate ? null : targetDate,
          fromDate: lot.plannedDate,
          lotLabel: lot.label,
          product: lot.product,
          note,
          eventId: `${eventId}-${boardIds.get(lot.id) ?? lot.id}`,
        });
      }

      setUndoStack((prev) => [
        ...prev.slice(-(MAX_UNDO_STEPS - 1)),
        { kind: "move", id: eventId, gate, undoLabel, redoLabel, beforeMoves, afterMoves },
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
      if (afterMoves.length > 0) {
        pushSharedDraftOp(gate, {
          type: "move",
          baseRevision,
          summary: `moved ${subject} to ${toStr} (${gate})`,
          moves: afterMoves,
        });
      }
      showBoardToast({
        text: `Moved ${subject} to ${dayjs(targetDate).format("ddd DD/MM")}`,
        details: [
          targetLoad && targetLoad.afterPct !== null
            ? { text: `${gate} ${toStr}: ${targetLoad.beforePct === null || targetLoad.beforePct === targetLoad.afterPct ? "" : `${targetLoad.beforePct}% → `}${targetLoad.afterPct}%`, alert: targetLoad.afterPct > 100 }
            : { text: gate },
          ...(late.length === 0 ? []
            : [{ text: lotsToMove.length === 1 ? "Finishes late" : `${late.length} of ${lotsToMove.length} finish late`, alert: true }]),
        ],
        actionLabel: "Undo",
        onAction: () => undoRef.current(eventId),
      });
    },
    [lots, isValidMoveTarget, user, data, readOnly, plannedIndex, previewMove, pushSharedDraftOp]
  );
  commitMoveRef.current = commitMove;

  // Each chosen gate is saved as its own revision; the other gates keep their draft.
  const handleConfirmSave = useCallback(
    async (reason: string, selectedGates: readonly string[], releasedThroughDate?: string | null) => {
      if (!data || saving || readOnly || selectedGates.length === 0) return;
      await requirePlanner(async () => {
        setSaving(true);
        let stored: string[] = [];
        try {
          const chosen = new Set(selectedGates);
          const revisionOf = (gate: string) => data.revisions.find((item) => item.gate === gate)?.revision ?? 0;
          // Only moved cards are stored; unmoved cards keep following the gate's saved source rows.
          const boardEntries = buildGateSaveEntries(
            lots,
            sourceBoardLots,
            effectiveBoardCardOrder,
            today,
            [...chosen],
            revisionOf,
            (gate) => gateMode(gate, resetGatesRef.current, syncGatesRef.current),
            (gate) => syncLotsByGateRef.current[gate],
            effectiveBoardNightCards,
            manualOrderKeys,
          ).map((entry) => (
            releasedThroughDate !== undefined ? { ...entry, releasedThroughDate } : entry
          ));
          // The save carries everything on screen, stored or not; nothing of these gates is sent beside it.
          const justStored = await draftSync.hold(chosen);
          // Which shared changes this board shows. Our own change that was still on its way is one of them, unless a
          // colleague's came before it. The server refuses the save when it has one this board does not show.
          const entries = boardEntries.map((entry) => {
            const shownSeq = shownDraftSeqs.get(entry.gate) ?? 0;
            const ownSeq = justStored.get(entry.gate)?.draftSeq;
            return { ...entry, draftSeq: ownSeq === shownSeq + 1 ? ownSeq : shownSeq };
          });
          const result = await saveGates(entries, reason);
          stored = result.saved.map((item) => item.gate);
          setSaveModalOpen(false);
          for (const lot of lots) {
            if (!chosen.has(lot.gate)) continue;
            draftRef.current.delete(lot.id);
            draftHistoryRef.current.delete(lot.id);
          }
          const remainingOrder = new Map([...boardCardOrder].filter(([key]) => !chosen.has((JSON.parse(key) as [string, string])[0])));
          const remainingNight = new Map([...boardNightCards].filter(([key]) => !chosen.has((JSON.parse(key) as [string, string])[0])));
          const without = (set: ReadonlySet<string>) => new Set([...set].filter((gate) => !chosen.has(gate)));
          setLiveGates(without(resetGatesRef.current), without(syncGatesRef.current));
          setDraftMetaByGate((prev) => {
            const next = { ...prev };
            for (const gate of chosen) delete next[gate];
            return next;
          });
          setJustAddedLotKeys((prev) => new Set([...prev].filter((key) => !chosen.has(key.split("|")[0]))));
          for (const gate of chosen) noteDraftSeq(gate, null);
          setPassedDraftNotices((prev) => prev.filter((item) => !chosen.has(item.gate)));
          toast.success(
            result.saved.length
              ? `Saved ${formatGateList(result.saved.map((item) => item.gate))} plan`
              : `No changes to save (${formatGateList(result.unchanged)})`,
            { duration: 3500 }
          );
          const passedWarning = passedKeptMessage(result.passedKept ?? []);
          if (passedWarning) toast(passedWarning, { id: "save-passed-kept", duration: 6000 });
          setBoardCardOrder(remainingOrder);
          setBoardNightCards(remainingNight);
          await load(true, "keep", chosen);
          setUndoStack((prev) => prev.filter((step) => !chosen.has(step.gate)));
          setRedoStack((prev) => prev.filter((step) => !chosen.has(step.gate)));
        } catch (error) {
          const failed = toApiFailure(error);
          // Another planner saved one of these gates first, or Summary Gate changed: the board reloads by
          // itself and keeps the draft. Reloading the browser page would lose the draft, so do not ask for it.
          if (failed.code === "GATE_REVISION_CONFLICT" || failed.code === "WORK_NOT_FOUND") {
            toast.error(
              failed.code === "WORK_NOT_FOUND"
                ? "Source data changed — please review and Save again"
                : "Plan saved by another user — please review and Save again",
              { duration: 6000 }
            );
            setSaveModalOpen(false);
            void load(true);
          } else if (failed.code === "DRAFT_CHANGED") {
            // A colleague changed one of these gates and this board had not shown it: show it instead of losing it.
            const missed = await catchUp(selectedGates);
            setSaveModalOpen(false);
            toast.error(
              missed
                ? `Not saved yet. ${missed.join(". ") || `A colleague changed ${formatGateList(selectedGates)}`}. The board shows it now, please check and Save again`
                : failed.message,
              { id: "save-draft-changed", duration: 10000, style: { maxWidth: 460 } }
            );
          } else {
            toast.error(failed.message, { duration: 6000 });
          }
        } finally {
          draftSync.release(selectedGates, stored);
          setSaving(false);
        }
      });
    },
    [data, saving, requirePlanner, lots, sourceBoardLots, today, load, effectiveBoardCardOrder, manualOrderKeys, effectiveBoardNightCards, readOnly, boardCardOrder, boardNightCards, setLiveGates, shownDraftSeqs, noteDraftSeq, catchUp]
  );

  // After a restore in gate History: that gate drops its draft and reloads on its new revision.
  const handleRestored = useCallback((gate: string) => {
    draftSync.drop(gate);
    for (const lot of lots) {
      if (lot.gate !== gate) continue;
      draftRef.current.delete(lot.id);
      draftHistoryRef.current.delete(lot.id);
    }
    setBoardCardOrder((current) => new Map([...current].filter(([key]) => (JSON.parse(key) as [string, string])[0] !== gate)));
    setBoardNightCards((current) => new Map([...current].filter(([key]) => (JSON.parse(key) as [string, string])[0] !== gate)));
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
  const handleDragEnd = useCallback(() => setDraggedLot(null), []);
  const handleCloseLotDetail = useCallback(() => setSelectedLotId(null), []);
  // The Updates tab of the lot details: the same Apply as Plan Updates, for one card.
  const handleApplyLotUpdates = useCallback(
    (items: readonly PlanUpdateItem[]) => handleConfirmUpdateLots(buildSelectionFromItems(items, gateNames)),
    [handleConfirmUpdateLots, gateNames]
  );
  const selectedLotGate = selectedLot?.gate;
  const handleOpenLotCapacity = useCallback(() => handleOpenCapacity(selectedLotGate, "standard"), [handleOpenCapacity, selectedLotGate]);
  const handleSummaryShowOnBoard = useCallback((date: string) => {
    handleCloseSummary();
    setFocusedBoardDate(date);
  }, [handleCloseSummary]);
  const handleSummaryOpenCapacity = useCallback((gate: string) => {
    handleCloseSummary();
    handleOpenCapacity(gate, "standard");
  }, [handleCloseSummary, handleOpenCapacity]);
  const { beyondRangeCount, pastArrivalCount } = useMemo(() => {
    const first = grid[0]?.date ?? today;
    const last = grid[grid.length - 1]?.date ?? today;
    let beyond = 0;
    let past = 0;
    for (const lot of gateLots) {
      if (lot.passedGate) continue;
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
      activePlanLabel={current ? `${current.gate} Version ${current.revision}` : undefined} onExitPreview={() => setPreview(null)} onViewSnapshot={setPreview} />;
  }
  const viewedRevision = readOnly ? data?.revisions?.[0] : undefined;

  return (
    <div className="planning-summary-gate leveling-theme flex flex-col gap-3 w-full">
      {readOnly && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        <span>
          Viewing {viewedRevision
            ? `${viewedRevision.gate} Version ${viewedRevision.revision} · saved ${formatPlanLabel(viewedRevision.savedAt)} by ${viewedRevision.savedByName}`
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
        onDiscardDraft={() => handleDiscardDraft()}
        planUpdatesPopover={
          <PlanUpdatesPopover
            isOpen={updateLotsModalOpen}
            onOpenChange={handleTogglePlanUpdates}
            busy={loading}
            updates={planUpdatesList}
            dateRangeText={dateRangeText}
            draftChangesCount={draftChangesCount}
            gates={gateNames}
            currentGate={boardGate}
            initialFocus={planUpdatesFocus}
            onJumpToBoardLot={handleJumpToRemovedLot}
            onConfirm={handleConfirmUpdateLots}
          />
        }
        boardGate={boardGate}
        gateRevision={data?.revisions?.find((item) => item.gate === boardGate) ?? null}
        isDraftModified={isDraftModified}
        canDiscardGateDraft={dirtyGates.has(boardGate)}
        onOpenPlanHistory={() => {
          setSelectedLotId(null);
          setHistoryModalOpen(true);
        }}
      />

      {passedDraftNotices.length > 0 && !readOnly && (() => {
        const byGate = new Map<string, string[]>();
        for (const item of passedDraftNotices) {
          const list = byGate.get(item.gate) ?? [];
          const displayLabel = isNeedWipLabel(item.lotLabel) ? INPUT_WIP_LABEL : item.lotLabel;
          if (!list.includes(displayLabel)) list.push(displayLabel);
          byGate.set(item.gate, list);
        }
        return (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-950"
          >
            <span>
              <strong>{passedDraftNotices.length} {passedDraftNotices.length === 1 ? "lot" : "lots"} already passed this gate</strong> and were cleared:{" "}
              {[...byGate.entries()]
                .map(([gate, labels]) => `${gate} (${labels.slice(0, 6).join(", ")}${labels.length > 6 ? ` +${labels.length - 6}` : ""})`)
                .join(" · ")}
            </span>
            <button
              type="button"
              onClick={() => setPassedDraftNotices([])}
              className="btn btn-xs h-6 min-h-0 rounded-md border border-sky-300 bg-white/80 hover:bg-white px-2 text-[11px] font-semibold text-sky-900 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        );
      })()}

      {resetGates.size > 0 && !readOnly && <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
        <strong>{[...resetGates].join(", ")}</strong> reset to original plan — remember to click <strong>Save</strong>.
      </div>}
      {resetModalOpen && !readOnly && <ResetRequiredModal busy={loading} error={failure?.message}
        gates={gateNames} currentGate={boardGate} dirtyGates={dirtyGates}
        onCancel={() => setResetModalOpen(false)} onConfirm={handleConfirmReset} />}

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
        // First load only: placeholders shaped like GateLoadGrid (gates × days) and the board below it
        <SkeletonRegion label="Loading gate capacity and work from Summary Gate…" className="flex flex-col gap-3">
          <div className="flex flex-col gap-2.5 rounded-2xl border border-base-content/9 bg-base-100 p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-3">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-7 w-40" />
              <Skeleton className="ml-auto h-6 w-48 rounded-full" />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex gap-1">
                <Skeleton className="h-8 w-[72px] shrink-0" />
                {Array.from({ length: 12 }, (_, d) => <Skeleton key={d} className="h-8 min-w-0 flex-1" />)}
              </div>
              {Array.from({ length: 3 }, (_, r) => (
                <div key={r} className="flex items-center gap-1">
                  <Skeleton className="h-4 w-[72px] shrink-0" />
                  {Array.from({ length: 12 }, (_, d) => <Skeleton key={d} className="h-14 min-w-0 flex-1" />)}
                </div>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-3 rounded-2xl border border-base-content/9 bg-base-100 p-4 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-8 w-20 rounded-lg" />)}
              <Skeleton className="ml-auto h-8 w-32 rounded-lg" />
            </div>
            <div className="flex gap-2 overflow-hidden">
              {Array.from({ length: 6 }, (_, c) => (
                <div key={c} className="flex min-w-0 flex-1 flex-col gap-2 rounded-xl border border-base-200 p-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-2 w-full rounded-full" />
                  {Array.from({ length: 3 - (c % 2) }, (_, k) => <Skeleton key={k} className="h-16 w-full" />)}
                </div>
              ))}
            </div>
          </div>
        </SkeletonRegion>
      )}

      {data && (
        <>
          {machineChanges.error && (
            <div role="alert" className="text-xs text-amber-700">
              {machineChanges.error} Load % does not count them.{" "}
              <button type="button" className="link font-semibold" onClick={machineChanges.reload}>Retry</button>
            </div>
          )}

          {/* 2. Gate Load Grid matching GateMatrixTable (with inline KPI badges) */}
          <GateLoadGrid
            gates={visibleGridGates}
            category={category}
            gridData={displayGrid}
            requiredGridData={requiredGrid}
            mpDays={mpPlan}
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
                pastLots={pastBoardLots}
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
                onMoveLots={handleStageMoveLots}
                onReorderLots={handleStageReorder}
                onMoveToShift={handleStageMoveToShift}
                dayPositions={dayPositions}
                draggedLot={draggedLot}
                onDragStart={setDraggedLot}
                onDragEnd={handleDragEnd}
                onHoverTargetDate={setHoverTargetDate}
                hoverTargetDate={hoverTargetDate}
                activeMovingLots={activeMovingLots}
                focusedDate={focusedBoardDate}
                jumpTarget={boardJumpTarget}
                newLotKeys={justAddedLotKeys}
                pastFocusByGate={pastFocusByGate}
                lotNotes={lotNotes}
                shiftNotes={shiftNotes}
                onShiftNoteChange={handleShiftNoteChange}
                isDraftModified={isDraftModified}
                canUndo={undoStack.length > 0}
                canRedo={redoStack.length > 0}
                undoLabel={stepLabel(undoStack[undoStack.length - 1], "undoLabel")}
                redoLabel={stepLabel(redoStack[redoStack.length - 1], "redoLabel")}
                onUndo={handleUndo}
                onRedo={handleRedo}
                unstoredChanges={
                  !readOnly && <UnstoredChangesNotice status={unstored} onRetry={draftSync.retryNow} onSignIn={() => void requirePlanner()} />
                }
                draftChanges={
                  !readOnly && gateDraftDetails.length > 0 ? (
                    <DraftChangesPopover
                      isOpen={draftChangesOpen}
                      onOpenChange={handleToggleDraftChanges}
                      busy={loading || saving}
                      details={gateDraftDetails}
                      draftChangesCount={draftChangesCount}
                      currentGate={boardGate}
                      onJumpToGate={handleJumpToDraftGate}
                      onDiscardGate={(gate) => handleDiscardDraft(gate)}
                      onOpenSave={() => {
                        setSelectedLotId(null);
                        setSaveModalOpen(true);
                      }}
                    />
                  ) : null
                }
                editingPresence={!readOnly && <EditingPresence {...presence} scopes={editingScopes} username={user?.username} />}
                peerActivities={presence.activities}
                currentUsername={user?.username}
                onFocusedLotItemChange={setFocusedBoardLot}
                onReorderHoverChange={setReorderHoverTarget}
                excludedNeedWips={data?.excludedNeedWips}
                pendingLots={data?.pendingLots}
                excludedBusy={excludingNeedWip}
                onRequestExcludeNeedWip={handleRequestExcludeNeedWip}
                onRestoreExcludedNeedWip={handleRestoreExcludedNeedWip}
                onRestoreAllExcludedNeedWips={handleRestoreAllExcludedNeedWips}
                removedWipLotKeys={removedWipLotKeys}
                onOpenRemovedWipNotice={handleOpenRemovedWipNotice}
              />
            </div>
          )}

          {/* AT-FIN day summary: lines and people each shift uses, the lots that do not fit, and what would help. */}
          <GateDaySummaryCard
            gate={summaryCell?.gate ?? null}
            date={summaryCell?.date ?? null}
            grid={grid}
            capacity={activeCapacity}
            mpDay={summaryCell ? mpPlan.get(`${summaryCell.gate}|${summaryCell.date}`) : undefined}
            onClose={handleCloseSummary}
            onOpenCapacity={handleSummaryOpenCapacity}
            onShowOnBoard={planMode === "planned" ? handleSummaryShowOnBoard : undefined}
          />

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
            queuePosition={selectedLot && selectedLot.plannedDate >= today ? dayPositions.get(selectedLot.id) : undefined}
            onReorderToPosition={handleStageReorderToPosition}
            isDraggingCard={Boolean(draggedLot)}
            lotNotes={lotNotes}
            onLotNoteChange={handleLotNoteChange}
            planUpdates={planUpdatesList}
            planUpdatesReady={planUpdatesReady}
            gateNames={gateNames}
            busy={loading}
            onApplyUpdates={handleApplyLotUpdates}
          />

          <ConfirmExcludeNeedWipModal
            isOpen={Boolean(pendingExcludeNeedWip)}
            lot={pendingExcludeNeedWip}
            gridData={grid}
            busy={excludingNeedWip}
            onConfirm={(lot) => void handleConfirmExcludeNeedWip(lot)}
            onCancel={() => setPendingExcludeNeedWip(null)}
          />

          <SavePlanModal
            isOpen={saveModalOpen}
            onClose={() => setSaveModalOpen(false)}
            onConfirmSave={(reason, selectedGates, releasedThroughDate) =>
              void handleConfirmSave(reason, selectedGates, releasedThroughDate)
            }
            isSaving={saving}
            checks={savePlanChecks}
            gateDrafts={gateDrafts}
            revisions={data.revisions}
            currentGate={boardGate}
            gates={gateNames}
            workingDates={grid.filter((d) => d.date >= today && !d.gates[boardGate]?.off).map((d) => d.date)}
            lastDate={grid[grid.length - 1]?.date}
            today={today}
            activeCategory={category}
            overDays={saveOverDays}
          />
        </>
      )}

      {/* Capacity settings (usable even when work data could not be loaded) */}
      <GateHistoryModal isOpen={historyModalOpen} gates={gateNames.length ? gateNames : [boardGate]} initialGate={boardGate}
        dirtyGates={dirtyGates} onClose={() => setHistoryModalOpen(false)} onRestored={handleRestored} onPreview={(next) => {
        if (saving || loading) return;
        setHistoryModalOpen(false);
        setSelectedLotId(null);
        setSelectedLotIds(new Set());
        setDraggedLot(null);
        setHoverTargetDate(null);
        (onViewSnapshot ?? setPreview)(next);
      }} />
      <CapacityModal
        isOpen={capacityModalOpen}
        onEditingChange={setCapacityEditingScopes}
        onClose={() => setCapacityModalOpen(false)}
        onSaved={() => void load(true)}
        initialGate={capacityModalTarget.gate}
        initialCategory={category}
        initialTab={capacityModalTarget.tab}
        initialDate={capacityModalTarget.date}
        adjustments={{ store: machineChanges, machines: gateMachines, data: loadedData, lots }}
      />
    </div>
  );
};

export default Capacity_Leveling;
