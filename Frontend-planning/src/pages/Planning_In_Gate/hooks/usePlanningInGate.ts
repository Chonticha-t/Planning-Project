import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { exportToExcel } from "@/utils/excel/exportToExcel";
import { buildGateGroupMap, formatGateQuantity, gateInCategory, matchesGateCategory } from "../../Planning_Summary_Gate/utils/gateUnits";
import { allocateBoardShifts } from "../../Capacity_Leveling/utils/boardShiftAllocation";
import {
  applyBoardCardOrder,
  flattenBoardNightCardIds,
  readBoardCardOrder,
  readBoardNightCards,
  reorderBoardCards,
  type BoardCardOrder,
} from "../../Capacity_Leveling/utils/boardCardOrder";
import { buildBoardLots, toLotItem } from "../../Capacity_Leveling/utils/levelingCalculations";
import type { LotItem } from "../../Capacity_Leveling/types";
import type { CountUnit, InGateCategory, InGateView, MonthOutputScope, WorkMode } from "../types";
import { gateRevisionLabel, gateRevisionOf, planStatus, savedPlanGates, savedViewRows } from "../utils/savedPlan";
import { waitingLots } from "../utils/finishedPlan";
import { factoryWorkDate, followToday } from "../utils/todayRollover";
import { capacityLeft, factoryMinute, shiftScheduleOf } from "../utils/extraLines";
import { dayStepper } from "../utils/dayStep";
import {
  buildSaveOrderItems,
  computeOrderDiff,
  findDirtyOrderScopes,
  hasActiveInGateOrder,
  mergeInGateOrders,
  orderScopeKey,
} from "../utils/inGateOrder";
import { pinChanges, pinsOnDay, samePins, type LotPin } from "../utils/lotPins";
import { saveInGateOrder } from "./inGateOrderApi";
import { useInGateOrders } from "./useInGateOrders";
import { useSavedPlan } from "./useSavedPlan";
import { useFinishedToday } from "./useFinishedToday";
import { useMonthlyOutput } from "./useMonthlyOutput";

const CATEGORIES: InGateCategory[] = ["ALL", "EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"];
const DEFAULT_FPC_GATES = ["FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN"];
const DEFAULT_SMT_GATES = ["MMOT", "MBLK", "MFIN"];
const TODAY_CHECK_MS = 60000;
const NO_PINS: readonly LotPin[] = [];

export interface StagedReorder {
  scopeKey: string;
  before: LotItem[];
  after: LotItem[];
  beforePositions: ReadonlyMap<string, number>;
  afterPositions: ReadonlyMap<string, number>;
  movingIds: string[];
  nextOrder: BoardCardOrder;
}

export default function usePlanningInGate() {
  const [params, setParams] = useSearchParams();
  const rawCategory = params.get("cat") ?? (params.get("group") === "SMT" ? "SMT" : "EFPC_GEN");
  const category = CATEGORIES.includes(rawCategory as InGateCategory) ? rawCategory as InGateCategory : "EFPC_GEN";
  const [today, setToday] = useState(() => factoryWorkDate());
  const [date, setDate] = useState(today);
  const [selectedGate, setSelectedGate] = useState("FVAC");
  const [month, setMonth] = useState(today.slice(0, 7));
  // A page left open past the 08:00 factory-day rollover moves to the new day; a date or month the user picked stays.
  const todayRef = useRef(today);
  const [factoryNow, setFactoryNow] = useState(() => factoryMinute());
  useEffect(() => {
    function checkToday() {
      setFactoryNow(factoryMinute());
      const next = factoryWorkDate();
      const previous = todayRef.current;
      if (next === previous) return;
      todayRef.current = next;
      setToday(next);
      setDate((value) => followToday(previous, next, { date: value, month: "" }).date);
      setMonth((value) => followToday(previous, next, { date: "", month: value }).month);
    }
    const timer = window.setInterval(checkToday, TODAY_CHECK_MS);
    document.addEventListener("visibilitychange", checkToday);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkToday);
    };
  }, []);
  const view: InGateView = params.get("view") === "month" ? "month" : "day";
  const [workMode, setWorkMode] = useState<WorkMode>("view");
  const [outputScope, setOutputScope] = useState<MonthOutputScope>("plan");
  // Monthly "In Plan only": empty = each gate's current plan, YYYY-MM-DD = the plan at the end of that day.
  const [unit, setUnit] = useState<CountUnit>("lots");
  const [search, setSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const { saved, loading, error, reload } = useSavedPlan();
  const inGateOrders = useInGateOrders(true);
  const finished = useFinishedToday(date, view === "day");
  const effectiveOutputScope: MonthOutputScope = outputScope === "plan" && saved ? "plan" : "all";
  const monthlyPlan = effectiveOutputScope === "plan" ? "current" : null;
  const monthly = useMonthlyOutput(month, category, search, view === "month", monthlyPlan);

  const [draftCardOrder, setDraftCardOrder] = useState<BoardCardOrder>(new Map());
  const [resetScopes, setResetScopes] = useState<ReadonlySet<string>>(new Set());
  // Lots placed by hand and not saved yet, the whole list of a gate and day.
  const [draftPins, setDraftPins] = useState<ReadonlyMap<string, readonly LotPin[]>>(new Map());
  const [saving, setSaving] = useState(false);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);

  // Any gate saved again in Capacity Leveling replaces the plan the drafts were made on.
  const revisionFingerprint = saved?.revisions.map((item) => `${item.gate}:${item.revision}`).join(",") ?? "";
  useEffect(() => {
    setDraftCardOrder(new Map());
    setResetScopes(new Set());
    setDraftPins(new Map());
  }, [revisionFingerprint]);

  const planCardOrder = useMemo(() => readBoardCardOrder(saved?.snapshot.boardCardOrder), [saved]);
  const planNightCardIds = useMemo(
    () => flattenBoardNightCardIds(readBoardNightCards(saved?.snapshot.boardCardOrder)),
    [saved],
  );
  const savedCardOrder = useMemo(
    () => mergeInGateOrders(planCardOrder, inGateOrders.orders),
    [planCardOrder, inGateOrders.orders],
  );
  const effectiveCardOrder = useMemo(() => {
    const base = resetScopes.size > 0
      ? mergeInGateOrders(planCardOrder, inGateOrders.orders, resetScopes)
      : savedCardOrder;
    return new Map([...base, ...draftCardOrder]);
  }, [planCardOrder, inGateOrders.orders, resetScopes, savedCardOrder, draftCardOrder]);

  const allBoardLots = useMemo(() => {
    if (!saved) return [];
    return buildBoardLots(saved.snapshot, saved.snapshot.cards.map(toLotItem), "ALL");
  }, [saved]);

  const categoryBoardLots = useMemo(() => {
    if (!saved) return [];
    return category === "ALL"
      ? allBoardLots
      : buildBoardLots(saved.snapshot, saved.snapshot.cards.map(toLotItem), category);
  }, [saved, category, allBoardLots]);

  const savedPlanLots = useMemo(
    () => applyBoardCardOrder(allBoardLots, effectiveCardOrder),
    [allBoardLots, effectiveCardOrder],
  );

  const rows = useMemo(
    () => applyBoardCardOrder(categoryBoardLots, effectiveCardOrder),
    [categoryBoardLots, effectiveCardOrder],
  );

  const planAllocations = useMemo(
    () =>
      saved
        ? allocateBoardShifts(saved.snapshot, savedPlanLots, { excludePassed: true, nightCardIds: planNightCardIds })
        : new Map(),
    [saved, savedPlanLots, planNightCardIds],
  );
  // Today each shift counts only the time left, so a lot that no longer fits shows in the next shift or over capacity.
  const boardCapacity = useMemo(() => saved
    ? Object.fromEntries(Object.entries(saved.snapshot.capacity).map(([name, days]) =>
      [name, days[today]
        ? {
            ...days,
            [today]: capacityLeft(days[today], factoryNow, {
              schedule: shiftScheduleOf(name),
              requiredDay: saved.snapshot.requiredCapacity?.[name]?.[today],
            }),
          }
        : days]))
    : {}, [saved, today, factoryNow]);
  const monthAllocations = useMemo(
    () =>
      saved
        ? allocateBoardShifts(saved.snapshot, savedPlanLots, { excludePassed: false, nightCardIds: planNightCardIds })
        : new Map(),
    [saved, savedPlanLots, planNightCardIds],
  );
  const gates = useMemo(() => {
    if (saved) return savedPlanGates(saved, category);
    const list = category === "ALL" ? [...DEFAULT_FPC_GATES, ...DEFAULT_SMT_GATES] : category === "SMT" ? DEFAULT_SMT_GATES
      : DEFAULT_FPC_GATES.filter(gate => gateInCategory(gate, "FPC", category));
    return list.map(gate => ({ gate }));
  }, [saved, category]);
  const gate = gates.find(item => item.gate === selectedGate)?.gate ?? gates[0]?.gate ?? "";
  const gateGroups = useMemo(() => buildGateGroupMap(saved?.snapshot.gates), [saved]);
  const finishedRows = useMemo(
    () => finished.rows.filter(row => row.gate === gate && matchesGateCategory(row.gate, row.processGroup, category, gateGroups)),
    [finished.rows, gate, category, gateGroups],
  );
  const gateRows = useMemo(() => rows.filter(row => row.gate === gate), [rows, gate]);
  const dayRows = useMemo(() => savedViewRows(rows, view, view === "month" ? month : date), [rows, date, month, view]);
  const dayPlanLots = useMemo(() => rows.filter(row => row.plannedDate === date && row.gate === gate), [rows, date, gate]);
  const savedDayPlanLots = useMemo(
    () => applyBoardCardOrder(categoryBoardLots, savedCardOrder).filter(row => row.plannedDate === date && row.gate === gate),
    [categoryBoardLots, savedCardOrder, date, gate],
  );
  const scheduledDates = useMemo(() => [...new Set(gateRows.map(row => row.plannedDate))].sort(), [gateRows]);
  const stepDate = useMemo(() => dayStepper({
    calendarDays: saved?.snapshot.calendarDays ?? [], capacity: saved?.snapshot.capacity[gate], scheduledDates,
  }), [saved, gate, scheduledDates]);
  const queue = useMemo(() => dayRows.filter(row => row.gate === gate).map((lot, index) => ({ lot, sequence: index + 1 })), [dayRows, gate]);
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return queue.filter(({ lot }) => !query || [lot.label, lot.product, lot.item].some(value => value?.toLowerCase().includes(query)));
  }, [queue, search]);

  const activeQueueLots = useMemo(() => waitingLots(dayPlanLots, finishedRows), [dayPlanLots, finishedRows]);
  // Today's queue shares the time left without the lots already finished; every other row keeps its planned shift.
  const allocations = useMemo(
    () => (date === today
      ? new Map([...planAllocations, ...allocateBoardShifts({ capacity: boardCapacity }, activeQueueLots,
        { excludePassed: true, nightCardIds: planNightCardIds })])
      : planAllocations),
    [date, today, planAllocations, boardCapacity, activeQueueLots, planNightCardIds],
  );
  const activeQueueIdSet = useMemo(
    () => new Set(activeQueueLots.map((lot) => lot.id)),
    [activeQueueLots],
  );
  const excludedFromDayQueueIds = useMemo(
    () => new Set(dayPlanLots.filter((lot) => !activeQueueIdSet.has(lot.id)).map((lot) => lot.id)),
    [dayPlanLots, activeQueueIdSet],
  );

  /** Queue numbers of the lots still waiting. */
  const queuePositions = (lots: readonly LotItem[]): Map<string, number> =>
    new Map(lots.filter((lot) => activeQueueIdSet.has(lot.id)).map((lot, idx) => [lot.id, idx + 1]));

  const dirtyScopes = useMemo(() => {
    if (!saved || (draftCardOrder.size === 0 && resetScopes.size === 0)) return [];
    return findDirtyOrderScopes(allBoardLots, savedCardOrder, effectiveCardOrder);
  }, [saved, allBoardLots, savedCardOrder, effectiveCardOrder, draftCardOrder.size, resetScopes.size]);

  const savedPins = useMemo(
    () => new Map(inGateOrders.orders.map((order) => [orderScopeKey(order.gate, order.date), order.pins ?? NO_PINS])),
    [inGateOrders.orders],
  );
  /** The lots placed by hand on a gate and day as the board shows them: the draft, else what is saved. */
  const pinsOf = (key: string): readonly LotPin[] =>
    draftPins.get(key) ?? (resetScopes.has(key) ? NO_PINS : savedPins.get(key) ?? NO_PINS);
  // A saved draft stays until the saved list has come back, so the lots do not jump back in between.
  useEffect(() => {
    setDraftPins((prev) => {
      const open = [...prev].filter(([key, draft]) => !samePins(draft, savedPins.get(key) ?? NO_PINS));
      return open.length === prev.size ? prev : new Map(open);
    });
  }, [savedPins]);
  const dirtyPinKeys = [...draftPins].filter(([key, pins]) => !samePins(pins, savedPins.get(key) ?? NO_PINS)).map(([key]) => key);
  const pins = pinsOf(orderScopeKey(gate, date));
  // The day's whole queue, whatever the category shows, so a lot placed by hand keeps its place between the others.
  const dayIds = useMemo(
    () => savedPlanLots.filter((lot) => lot.gate === gate && lot.plannedDate === date).map((lot) => lot.id),
    [savedPlanLots, gate, date],
  );

  const hasUnsavedChanges = dirtyScopes.length > 0 || resetScopes.size > 0 || dirtyPinKeys.length > 0;

  const pendingDiff = useMemo(() => {
    if (!saved || !hasUnsavedChanges) return null;
    const diff = computeOrderDiff({ capacity: boardCapacity }, savedDayPlanLots, dayPlanLots, excludedFromDayQueueIds, planNightCardIds);
    const placed = pinChanges(pinsOnDay(savedPins.get(orderScopeKey(gate, date)) ?? NO_PINS, dayIds), pins, dayPlanLots);
    return diff || placed.length ? { moves: [], pushedOut: [], nowFit: [], ...diff, pins: placed } : null;
  }, [saved, boardCapacity, hasUnsavedChanges, savedDayPlanLots, dayPlanLots, excludedFromDayQueueIds, planNightCardIds, savedPins, pins, dayIds, gate, date]);

  const currentOrder = useMemo(
    () => inGateOrders.orders.find((order) => order.gate === gate && order.date === date) ?? null,
    [inGateOrders.orders, gate, date],
  );
  const currentScopeKey = orderScopeKey(gate, date);
  const hasSavedCurrentOrder = hasActiveInGateOrder(currentOrder) || Boolean(currentOrder?.pins?.length);
  const isCurrentScopeReset = resetScopes.has(currentScopeKey);
  const canResetOrder = Boolean(
    saved
    && !saving
    && (dirtyPinKeys.includes(currentScopeKey)
      || (!isCurrentScopeReset && (hasSavedCurrentOrder || dirtyScopes.some((scope) => scope.key === currentScopeKey)))),
  );

  const stageReorderById = (
    movingLotId: string,
    targetLotId: string,
    position: "before" | "after" = "before",
  ): StagedReorder | null => {
    if (!saved || !movingLotId || !targetLotId || movingLotId === targetLotId) return null;
    const target = allBoardLots.find((lot) => lot.id === targetLotId);
    if (!target) return null;
    const nextOrder = reorderBoardCards(allBoardLots, effectiveCardOrder, [movingLotId], targetLotId, position);
    if (nextOrder === effectiveCardOrder) return null;
    const after = applyBoardCardOrder(dayPlanLots, nextOrder);
    return {
      scopeKey: orderScopeKey(target.gate, target.plannedDate),
      before: dayPlanLots,
      after,
      beforePositions: queuePositions(dayPlanLots),
      afterPositions: queuePositions(after),
      movingIds: [movingLotId],
      nextOrder,
    };
  };

  const confirmReorder = (nextOrder: BoardCardOrder, scopeKey?: string) => {
    if (scopeKey) {
      const ids = nextOrder.get(scopeKey);
      if (!ids) return;
      setResetScopes((prev) => {
        if (!prev.has(scopeKey)) return prev;
        const next = new Set(prev);
        next.delete(scopeKey);
        return next;
      });
      setDraftCardOrder((prev) => {
        const updated = new Map(prev);
        updated.set(scopeKey, ids);
        return updated;
      });
      return;
    }
    setDraftCardOrder(nextOrder);
  };

  /** The day's lots placed by hand after one more was dropped or given back; back to what is saved is no draft. */
  const stagePins = (changed: readonly LotPin[]) => {
    const next = pinsOnDay(changed, dayIds);
    const stored = isCurrentScopeReset ? NO_PINS : savedPins.get(currentScopeKey) ?? NO_PINS;
    setDraftPins((prev) => {
      const drafts = new Map(prev);
      if (samePins(next, stored)) drafts.delete(currentScopeKey);
      else drafts.set(currentScopeKey, next);
      return drafts;
    });
  };

  const undoOrder = () => {
    setDraftCardOrder(new Map());
    setResetScopes(new Set());
    setDraftPins(new Map());
  };

  const resetCurrentOrder = () => {
    if (!saved || !gate || !date) return;
    const scopeKey = orderScopeKey(gate, date);
    setDraftCardOrder((prev) => {
      if (!prev.has(scopeKey)) return prev;
      const next = new Map(prev);
      next.delete(scopeKey);
      return next;
    });
    setDraftPins((prev) => new Map([...prev].filter(([key]) => key !== scopeKey)));
    if (hasSavedCurrentOrder) {
      setResetScopes((prev) => {
        const next = new Set(prev);
        next.add(scopeKey);
        return next;
      });
      toast.success(`Reset to ${gateRevisionLabel(saved, gate)}. Review the draft and click Save order to apply.`);
    } else {
      toast.success(`Draft changes reverted to ${gateRevisionLabel(saved, gate)}.`);
    }
  };

  const saveOrder = async (reason?: string) => {
    if (!saved || !hasUnsavedChanges || saving) return;
    setSaving(true);
    const ordersByScope = new Map(inGateOrders.orders.map((order) => [orderScopeKey(order.gate, order.date), order]));
    const scopesToSave = dirtyScopes.map((scope) => ({
      ...scope,
      isReset: resetScopes.has(scope.key),
    }));
    const includedKeys = new Set(scopesToSave.map((scope) => scope.key));
    // Days whose queue did not move: reset, or only with lots placed by hand.
    for (const resetKey of new Set([...resetScopes, ...dirtyPinKeys])) {
      if (includedKeys.has(resetKey)) continue;
      let parsedGate: string;
      let parsedDate: string;
      try {
        [parsedGate, parsedDate] = JSON.parse(resetKey) as [string, string];
      } catch {
        continue;
      }
      const scopeLots = allBoardLots.filter((lot) => lot.gate === parsedGate && lot.plannedDate === parsedDate);
      if (!scopeLots.length) continue;
      const beforeLots = applyBoardCardOrder(scopeLots, savedCardOrder);
      const afterLots = applyBoardCardOrder(scopeLots, effectiveCardOrder);
      scopesToSave.push({
        key: resetKey,
        gate: parsedGate,
        date: parsedDate,
        beforeIds: beforeLots.map((lot) => lot.id),
        afterIds: afterLots.map((lot) => lot.id),
        beforeLots,
        afterLots,
        isReset: resetScopes.has(resetKey),
      });
    }

    const savedKeys: string[] = [];
    let lastRevision: number | null = null;
    let lastWasReset = false;
    try {
      for (const scope of scopesToSave) {
        const existing = ordersByScope.get(scope.key);
        const inactiveSet = new Set(
          scope.afterLots
            .filter((lot) => lot.passedGate || (scope.key === currentScopeKey && !activeQueueIdSet.has(lot.id)))
            .map((lot) => lot.id),
        );
        const diff = computeOrderDiff({ capacity: boardCapacity }, scope.beforeLots, scope.afterLots, inactiveSet, planNightCardIds);
        const planRevision = gateRevisionOf(saved, scope.gate)?.revision;
        if (!planRevision) {
          throw new Error(`${scope.gate} has not been saved in Planning Leveling yet. Save it there before ordering its queue.`);
        }
        const result = await saveInGateOrder({
          gate: scope.gate,
          date: scope.date,
          planRevision,
          baseRevision: existing?.revision ?? 0,
          cardIdsBefore: scope.beforeIds,
          cardIds: scope.afterIds,
          inactiveCardIds: [...inactiveSet],
          items: buildSaveOrderItems(scope.afterLots),
          pushedOutLots: diff?.pushedOut ?? [],
          nowFitLots: diff?.nowFit ?? [],
          reason: reason ?? (scope.isReset ? `Reset to ${scope.gate} Version ${planRevision}` : undefined),
          resetToPlan: scope.isReset,
          ...(inGateOrders.pinReady ? { pins: pinsOnDay(pinsOf(scope.key), scope.afterIds) } : {}),
        });
        savedKeys.push(scope.key);
        lastRevision = result.order.revision;
        lastWasReset = scope.isReset;
      }
      toast.success(
        scopesToSave.length === 1 && lastRevision !== null
          ? lastWasReset
            ? `Queue order reset to ${gateRevisionLabel(saved, scopesToSave[0].gate)} (Order Version ${lastRevision})`
            : `Queue order saved (Order Version ${lastRevision})`
          : `Queue order saved for ${savedKeys.length} gates/days`,
      );
    } catch (err: unknown) {
      const responseData = (err as { response?: { data?: { code?: string; message?: string } } })?.response?.data;
      if (responseData?.code === "ORDER_VERSION_CONFLICT") {
        inGateOrders.reload();
      }
      const message = responseData?.message || (err instanceof Error ? err.message : "Failed to save queue order");
      toast.error(message);
    } finally {
      if (savedKeys.length > 0) {
        const savedSet = new Set(savedKeys);
        setDraftCardOrder((prev) => {
          const next = new Map(prev);
          for (const key of savedSet) next.delete(key);
          return next;
        });
        setResetScopes((prev) => {
          const next = new Set(prev);
          for (const key of savedSet) next.delete(key);
          return next;
        });
        setHistoryRefreshToken((token) => token + 1);
        inGateOrders.reload();
      }
      setSaving(false);
    }
  };

  const changeCategory = (nextCategory: InGateCategory) => {
    const next = new URLSearchParams(params);
    next.delete("group");
    next.set("cat", nextCategory);
    setParams(next, { replace: true });
  };
  const changeView = (nextView: InGateView) => {
    const next = new URLSearchParams(params);
    if (nextView === "month") next.set("view", "month");
    else next.delete("view");
    setParams(next, { replace: true });
  };
  // Tab counts for every gate, grouped in one pass over the rows.
  const gateCountTexts = useMemo(() => {
    const query = search.trim().toLowerCase();
    const byGate = new Map<string, typeof dayRows>();
    for (const row of dayRows) {
      if (view === "month" && query && !row.product.toLowerCase().includes(query) && !row.label.toLowerCase().includes(query)) continue;
      const items = byGate.get(row.gate);
      if (items) items.push(row);
      else byGate.set(row.gate, [row]);
    }
    const format = (items: typeof dayRows) => {
      const needs = items.filter(row => row.kind === "need").length;
      const unknown = items.filter(row => row.kind === "unidentified").length;
      const value = unit === "lots" ? items.filter(row => row.kind === "lot").length
        : items.reduce<number | null>((total, row) => {
          const amount = unit === "pcs" ? row.qty : row.sheets;
          return total === null || amount === null ? null : total + amount;
        }, 0);
      return `${formatGateQuantity(value, unit === "lots" ? "lot" : unit === "pcs" ? "piece" : "sheet")} ${unit}${needs ? ` · ${needs} need` : ""}${unknown ? ` · ${unknown} no ID` : ""}`;
    };
    return { byGate: new Map([...byGate].map(([gateName, items]) => [gateName, format(items)])), empty: format([]) };
  }, [dayRows, view, search, unit]);
  const countText = (gateName: string) => gateCountTexts.byGate.get(gateName) ?? gateCountTexts.empty;
  const refresh = () => {
    reload();
    inGateOrders.reload();
    setHistoryRefreshToken((token) => token + 1);
    if (view === "day") finished.reload();
    else monthly.reload();
  };
  const exportPlan = async () => {
    if (!saved || loading || error || exporting || !visible.length) return;
    setExporting(true);
    try {
      await exportToExcel({
        fileName: `InGate_${gateRevisionLabel(saved, gate)}_${view === "month" ? month : date}`.replace(/[^a-zA-Z0-9_-]/g, "_"),
        data: visible.map(({ lot, sequence }) => ({
          planRevision: gateRevisionLabel(saved, gate), savedAt: gateRevisionOf(saved, gate)?.savedAt ?? "",
          savedBy: gateRevisionOf(saved, gate)?.savedByName ?? "", sequence, gate, plannedDate: lot.plannedDate,
          product: lot.product, lot: lot.kind === "unidentified" ? "No lot identity" : lot.label, kind: lot.kind, pcs: lot.qty ?? "N/A",
          sheets: lot.sheets === null ? "N/A" : Math.ceil(lot.sheets),
          mustOut: lot.mustOut, capturedStatus: planStatus(lot),
        })),
        columns: [
          { header: "Gate version", key: "planRevision", width: 18 },
          { header: "Saved at", key: "savedAt", width: 22 },
          { header: "Saved by", key: "savedBy", width: 20 },
          { header: "Plan order", key: "sequence", width: 12 },
          { header: "Gate", key: "gate", width: 12 },
          { header: "Planned arrival", key: "plannedDate", width: 18 },
          { header: "Product", key: "product", width: 25 },
          { header: "Lot / Need WIP", key: "lot", width: 24 },
          { header: "Type", key: "kind", width: 16 },
          { header: "Pcs", key: "pcs", width: 14 },
          { header: "Sheets", key: "sheets", width: 14 },
          { header: "Source must out", key: "mustOut", width: 18 },
          { header: "Status at save", key: "capturedStatus", width: 22 },
        ],
      });
    } catch {
      toast.error("Unable to export the saved plan. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  return {
    today, category, view, date, setDate, month, setMonth, unit, setUnit, search, setSearch,
    workMode, setWorkMode, outputScope: effectiveOutputScope, setOutputScope, exporting,
    saved, loading, error, reload, finished, monthly,
    gates, gate, setSelectedGate, gateRows, dayPlanLots, scheduledDates, stepDate, visible,
    allocations, monthAllocations, planNightCardIds, activeQueueLots,
    dayCapacity: boardCapacity[gate]?.[date], factoryNow: date === today ? factoryNow : null,
    changeCategory, changeView, countText, refresh, exportPlan,
    hasUnsavedChanges, saving, currentOrder, hasSavedCurrentOrder, isCurrentScopeReset, canResetOrder,
    pendingDiff, historyRefreshToken,
    stageReorderById, confirmReorder, undoOrder, resetCurrentOrder, saveOrder,
    pins, dayIds, pinReady: inGateOrders.pinReady, stagePins,
  };
}
