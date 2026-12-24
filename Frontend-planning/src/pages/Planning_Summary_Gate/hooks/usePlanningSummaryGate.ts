import { startTransition, useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from "react";
import { useSearchParams } from "react-router-dom";
import axios from "axios";
import dayjs from "dayjs";
import { useGateToday } from "./useGateToday";
import { gateInCategory, processGroupFromUrl } from "../utils/gateUnits";
import {
  PLANNING_SUMMARY_GATE_VIEW_API,
  PLANNING_SUMMARY_GATE_CALENDAR_API,
} from "./api";
import type {
  GateFlowSummary,
  GateFilterState,
  MatrixGateRow,
  GateDailyChartData,
  ProcessGroupFilter,
  PlanWindow,
  GateStatusFilter,
  LotStatusFilter,
  GateUnit,
  GateUnitMode,
  GateViewPayload,
  GateQuantitySummary,
} from "../types";

// FPC-AUTO work runs on the AT- gates and FPC-NON work on the NON- gates, shown next to the GEN gate of the same step.
const DEFAULT_GATES_FPC = [
  "FFPC", "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN", "W/H",
];
const DEFAULT_GATES_SMT = ["MFPC", "MMOT", "MBLK", "MFIN", "MW/H"];

const CALENDAR_TTL_MS = 60000;
const TABLE_REFRESH_MS = 60000;
const TABLE_RETRY_MS = 5000;
const PAGE_SIZE = 50;

const emptyQuantities = (): GateQuantitySummary => ({
  total: { piece: 0, sheet: 0, lot: 0 },
  in_gate: { piece: 0, sheet: 0, lot: 0 },
  coming: { piece: 0, sheet: 0, lot: 0 },
  need_wip: { piece: 0, sheet: 0, lot: 0 },
  other: { piece: 0, sheet: 0, lot: 0 },
  needCount: 0,
  unidentifiedCount: 0,
});

const emptyTableStats = () => ({
  quantities: emptyQuantities(),
  inGateLots: 0,
  comingLots: 0,
  needWipLots: 0,
  totalLots: 0,
  totalPcs: 0 as number | null,
});

// Calendar validity and retries are independent of gate-row refreshes.
const useGateCalendar = (today: string) => {
  const [holidaySet, setHolidaySet] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const cacheRef = useRef<{ start: string; expiresAt: number } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async function load(force = false) {
    if (!force && controllerRef.current) return;
    if (!force && cacheRef.current?.start === today && cacheRef.current.expiresAt > Date.now()) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (cacheRef.current?.start !== today) {
      setLoading(true);
      setHolidaySet(new Set());
      setError(null);
      setWarning(null);
    }
    let nextDelay = CALENDAR_TTL_MS;
    try {
      const response = await axios.get<{ status: string; data: { date: string; is_working: boolean }[]; cache_ttl_ms?: number }>(
        PLANNING_SUMMARY_GATE_CALENDAR_API,
        {
          params: { startdate: today, stopdate: dayjs(today).add(28, "day").format("YYYY-MM-DD"), refresh: force },
          signal: controller.signal,
          timeout: 15000,
        }
      );
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      if (response.data?.status !== "OK" || !Array.isArray(response.data.data)) {
        throw new Error("Invalid working-day calendar response");
      }
      const calendar = new Map(response.data.data.map(day => [day.date, day.is_working]));
      if (response.data.data.length !== 29 || calendar.size !== 29 || Array.from({ length: 29 }, (_, i) =>
        dayjs(today).add(i, "day").format("YYYY-MM-DD")
      ).some(date => typeof calendar.get(date) !== "boolean")) {
        throw new Error("Incomplete working-day calendar response");
      }
      // Honor the server's remaining lifetime instead of extending an older cache.
      const remaining = response.data.cache_ttl_ms;
      nextDelay = typeof remaining === "number" && Number.isFinite(remaining)
        ? Math.max(1000, Math.min(CALENDAR_TTL_MS, remaining)) : CALENDAR_TTL_MS;
      cacheRef.current = { start: today, expiresAt: Date.now() + nextDelay };
      setHolidaySet(new Set([...calendar].filter(([, working]) => !working).map(([date]) => date)));
      setError(null);
      setWarning(null);
    } catch {
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      if (cacheRef.current?.start === today) {
        // Never replace a known calendar with invented working days on failure.
        cacheRef.current.expiresAt = 0;
        setWarning("Working-day calendar refresh failed. Calendar markings may be out of date. Retrying automatically.");
      } else {
        setError("Unable to load the working-day calendar. Retrying automatically, or select Refresh to try again.");
      }
      nextDelay = 5000;
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setLoading(false);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (document.visibilityState === "visible" && navigator.onLine) void load();
        }, nextDelay);
      }
    }
  }, [today]);

  useEffect(() => {
    void refresh();
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [refresh]);

  return { holidaySet, loading, error, warning, refresh };
};

export const usePlanningSummaryGate = () => {
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState(false);
  const [viewData, setViewData] = useState<GateViewPayload | null>(null);
  const todayStr = useGateToday();
  const calendar = useGateCalendar(todayStr);
  const { holidaySet, refresh: refreshCalendar } = calendar;
  const [lastUpdated, setLastUpdated] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [statusFilter, setStatusFilterState] = useState<GateStatusFilter>("all");
  const [lotStatusFilter, setLotStatusFilterState] = useState<LotStatusFilter>("ALL");
  const [currentProcessFilter, setCurrentProcessFilterState] = useState("");
  const [unitMode, setUnitMode] = useState<GateUnitMode>("lot");
  const summaryUnit: GateUnit = unitMode === "all" ? "piece" : unitMode;
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<string>("default");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  // The process group lives in the URL (?cat=SMT), like Planning In Gate, so a refresh or a shared link keeps it.
  const [params, setParams] = useSearchParams();
  const category = processGroupFromUrl(params);
  const [localFilters, setFilters] = useState<Omit<GateFilterState, "category">>({
    planWindow: "2w",
    skipHolidays: true,
    selectedProduct: "",
    search: "",
    selectedGate: category === "SMT" ? "MFPC" : "FFPC",
    selectedDate: null,
    actionTab: "all",
  });
  const filters: GateFilterState = { ...localFilters, category };

  // Deferred search value to keep typing smooth even on rapid keystrokes
  const deferredSearch = useDeferredValue(filters.search);

  const requestRef = useRef<{ controller: AbortController; forced: boolean; key: string } | null>(null);
  const hasLoadedRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextRefreshAtRef = useRef(0);

  const viewParams = useMemo(() => ({
    today: todayStr,
    category: filters.category,
    planWindow: filters.planWindow,
    skip_holidays: filters.skipHolidays,
    selectedProduct: filters.selectedProduct?.trim() || undefined,
    search: deferredSearch.trim() || undefined,
    selectedGate: filters.selectedGate,
    selectedDate: filters.selectedDate || undefined,
    actionTab: filters.actionTab,
    statusFilter,
    lotStatusFilter,
    currentProcess: currentProcessFilter || undefined,
    sortKey,
    sortDir: sortDirection,
    page,
    pageSize: PAGE_SIZE,
  }), [
    todayStr,
    filters.category,
    filters.planWindow,
    filters.skipHolidays,
    filters.selectedProduct,
    deferredSearch,
    filters.selectedGate,
    filters.selectedDate,
    filters.actionTab,
    statusFilter,
    lotStatusFilter,
    currentProcessFilter,
    sortKey,
    sortDirection,
    page,
  ]);
  const viewKey = useMemo(() => JSON.stringify(viewParams), [viewParams]);

  // Fetch view payload from server-side snapshot cache (summary + sliced page)
  const fetchData = useCallback(async function loadData(force = false) {
    const pending = requestRef.current;
    if (pending && pending.key === viewKey && (!force || pending.forced)) return;
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = null;
    pending?.controller.abort();
    const controller = new AbortController();
    requestRef.current = { controller, forced: force, key: viewKey };
    setRefreshing(force);
    if (!hasLoadedRef.current) {
      setLoading(true);
    }

    let nextDelay = TABLE_RETRY_MS;
    try {
      const viewRes = await axios.get<{
        status: string;
        data: GateViewPayload;
        cache_ttl_ms?: number | null;
      }>(
        PLANNING_SUMMARY_GATE_VIEW_API,
        {
          params: { ...viewParams, refresh: force },
          signal: controller.signal,
          timeout: 15000,
        }
      );

      if (controller.signal.aborted || requestRef.current?.controller !== controller) return;
      if (
        viewRes.data?.status !== "OK" || !viewRes.data.data || !Array.isArray(viewRes.data.data.rows)
      ) {
        throw new Error("Invalid planning gate response");
      }
      setViewData(viewRes.data.data);
      hasLoadedRef.current = true;
      setError(null);
      setRefreshWarning(null);
      setLastUpdated(dayjs().format("DD/MM/YYYY HH:mm:ss"));
      const remaining = viewRes.data.cache_ttl_ms;
      nextDelay = typeof remaining === "number" && Number.isFinite(remaining) && remaining >= 0
        ? Math.max(1000, Math.min(TABLE_REFRESH_MS, remaining)) : TABLE_REFRESH_MS;
    } catch {
      if (controller.signal.aborted || requestRef.current?.controller !== controller) return;
      if (hasLoadedRef.current) {
        setRefreshWarning("Planning data refresh failed. Displayed data may be out of date. Retrying automatically.");
      } else {
        setError("Unable to load planning gate data. Retrying automatically, or select Refresh to try again.");
      }
    } finally {
      if (requestRef.current?.controller === controller) {
        requestRef.current = null;
        setLoading(false);
        setRefreshing(false);
        nextRefreshAtRef.current = Date.now() + nextDelay;
        refreshTimerRef.current = setTimeout(() => {
          refreshTimerRef.current = null;
          if (document.visibilityState === "visible" && navigator.onLine) void loadData();
        }, nextDelay);
      }
    }
  }, [viewKey, viewParams]);

  useEffect(() => {
    nextRefreshAtRef.current = 0;
    if (document.visibilityState === "visible") void fetchData();
    const refresh = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        if (Date.now() >= nextRefreshAtRef.current) void fetchData();
        void refreshCalendar();
      }
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      requestRef.current?.controller.abort();
      requestRef.current = null;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [fetchData, refreshCalendar, todayStr]);

  const refreshData = useCallback(() => {
    void fetchData(true);
    void refreshCalendar(true);
  }, [fetchData, refreshCalendar]);

  const availableGates = useMemo(() => (
    filters.category === "ALL"
      ? [...DEFAULT_GATES_FPC, ...DEFAULT_GATES_SMT]
      : filters.category === "SMT"
        ? DEFAULT_GATES_SMT
        : DEFAULT_GATES_FPC.filter((gate) => gateInCategory(gate, "FPC", filters.category))
  ), [filters.category]);

  useEffect(() => {
    if (!availableGates.includes(filters.selectedGate) && availableGates.length > 0) {
      setFilters((prev) => ({ ...prev, selectedGate: availableGates[0] }));
      setPage(1);
    }
  }, [availableGates, filters.selectedGate]);

  useEffect(() => {
    setFilters((prev) => ({ ...prev, selectedDate: null }));
    setPage(1);
  }, [todayStr]);

  const calendarDays = useMemo(() => {
    if (viewData?.calendarDays) {
      return viewData.calendarDays.map((day) => ({
        ...day,
        isHoliday: holidaySet.has(day.dateStr),
      }));
    }
    const count = filters.planWindow === "2w" ? 14 : 28;
    const base = dayjs(todayStr);
    const days: { dateStr: string; dayName: string; dateDisplay: string; isToday: boolean; isHoliday: boolean }[] = [];
    for (let i = 1; i <= count; i++) {
      const d = base.add(i, "day");
      const dateStr = d.format("YYYY-MM-DD");
      days.push({
        dateStr,
        dayName: d.format("ddd").toUpperCase(),
        dateDisplay: d.format("DD/MM"),
        isToday: false,
        isHoliday: holidaySet.has(dateStr),
      });
    }
    return days;
  }, [viewData, filters.planWindow, todayStr, holidaySet]);

  const gateFlowList: GateFlowSummary[] = viewData?.gateFlowList ?? [];

  const matrixRows = useMemo<MatrixGateRow[]>(() => {
    if (!viewData?.matrixRows) return [];
    return viewData.matrixRows.map((row) => ({
      ...row,
      todayCell: {
        ...row.todayCell,
        isHoliday: holidaySet.has(row.todayCell.dateStr),
      },
      days: row.days.map((day) => ({
        ...day,
        isHoliday: holidaySet.has(day.dateStr),
      })),
    }));
  }, [viewData, holidaySet]);

  const chartDataByUnit = useMemo<Record<GateUnit, GateDailyChartData[]>>(() => {
    if (!viewData?.chartDataByUnit) return { piece: [], sheet: [], lot: [] };
    const markHolidays = (items: GateDailyChartData[]) => items.map((item) => ({
      ...item,
      isHoliday: item.fullDate === "late" ? false : holidaySet.has(item.fullDate),
    }));
    return {
      piece: markHolidays(viewData.chartDataByUnit.piece),
      sheet: markHolidays(viewData.chartDataByUnit.sheet),
      lot: markHolidays(viewData.chartDataByUnit.lot),
    };
  }, [viewData, holidaySet]);

  const chartData = chartDataByUnit[summaryUnit];
  const availableProducts = viewData?.availableProducts ?? [];
  const availableCurrentProcesses = viewData?.availableCurrentProcesses ?? [];
  const filteredTableRows = viewData?.rows ?? [];
  const tableStats = viewData?.tableStats ?? emptyTableStats();
  const totalRows = viewData?.totalRows ?? filteredTableRows.length;
  const totalPages = viewData?.totalPages ?? Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const hasData = viewData?.hasData ?? false;

  // Handlers
  const setStatusFilter = useCallback((status: GateStatusFilter) => {
    setStatusFilterState(status);
    setPage(1);
  }, []);

  const setLotStatusFilter = useCallback((status: LotStatusFilter) => {
    setLotStatusFilterState(status);
    setPage(1);
  }, []);

  const setCurrentProcessFilter = useCallback((process: string) => {
    setCurrentProcessFilterState(process);
    setPage(1);
  }, []);

  const setSort = useCallback((nextKey: string, nextDirection: "asc" | "desc") => {
    setSortKey(nextKey);
    setSortDirection(nextDirection);
    setPage(1);
  }, []);

  const setCategory = useCallback((cat: ProcessGroupFilter) => {
    // The router applies the new ?cat= in a transition; reset the rest in the same one, so the view is fetched once.
    startTransition(() => {
      setParams((current) => {
        const updated = new URLSearchParams(current);
        updated.set("cat", cat);
        return updated;
      }, { replace: true });
      setCurrentProcessFilterState("");
      setPage(1);
      setFilters((prev) => ({
        ...prev,
        selectedProduct: "",
        selectedGate: cat === "SMT" ? "MFPC" : "FFPC",
        selectedDate: null,
      }));
    });
  }, [setParams]);

  const setPlanWindow = useCallback((pw: PlanWindow) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, planWindow: pw, selectedDate: null }));
  }, []);

  const setSelectedProduct = useCallback((prd: string) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, selectedProduct: prd }));
  }, []);

  const setSearch = useCallback((val: string) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, search: val }));
  }, []);

  const selectGate = useCallback((gName: string) => {
    if (gName !== filters.selectedGate) setCurrentProcessFilterState("");
    setPage(1);
    setFilters((prev) => ({ ...prev, selectedGate: gName, selectedDate: null }));
  }, [filters.selectedGate]);

  const selectDate = useCallback((dateStr: string | null) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, selectedDate: dateStr }));
  }, []);

  const setActionTab = useCallback((tab: "all" | "today" | "in_gate" | "need_wip") => {
    setPage(1);
    setFilters((prev) => ({ ...prev, actionTab: tab, selectedDate: null }));
  }, []);

  return {
    loading: loading || calendar.loading,
    refreshing,
    error: error || calendar.error,
    refreshWarning: refreshWarning || calendar.warning,
    hasData,
    rows: filteredTableRows,
    lastUpdated,
    filters,
    todayStr,
    availableGates,
    availableProducts,
    calendarDays,
    gateFlowList,
    matrixRows,
    chartData,
    chartDataByUnit,
    unitMode,
    setUnitMode,
    summaryUnit,
    filteredTableRows,
    tableStats,
    page: viewData?.page ?? page,
    setPage,
    totalRows,
    totalPages,
    sortKey,
    sortDirection,
    setSort,
    statusFilter,
    setStatusFilter,
    lotStatusFilter,
    setLotStatusFilter,
    currentProcessFilter,
    setCurrentProcessFilter,
    availableCurrentProcesses,
    setCategory,
    setPlanWindow,
    setSelectedProduct,
    setSearch,
    selectGate,
    selectDate,
    setActionTab,
    refreshData,
  };
};

export default usePlanningSummaryGate;
