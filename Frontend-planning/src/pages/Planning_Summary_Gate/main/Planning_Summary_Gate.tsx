import React, { useCallback } from "react";
import usePlanningSummaryGate from "../hooks/usePlanningSummaryGate";
import { GateFilterBar } from "../components/GateFilterBar";
import { GateFlowCards } from "../components/GateFlowCards";
import { GateMatrixTable } from "../components/GateMatrixTable";
import { GateMustOutChart } from "../components/GateMustOutChart";
import { GateActionTable } from "../components/GateActionTable";
import { Skeleton, SkeletonRegion } from "@/components/Skeleton";
import type { GateUnit } from "../types";
import "../gateTheme.css";

/** First-load placeholder in the shape of GateFlowCards (a row of gate cards) + GateMatrixTable. */
const gatePageSkeleton = (
  <SkeletonRegion label="Loading planning gate data…" className="flex flex-col gap-3">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex flex-col gap-2.5 rounded-2xl border border-base-content/9 bg-base-100 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-12 rounded-full" />
          </div>
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
    <div className="flex flex-col gap-2.5 rounded-2xl border border-base-content/9 bg-base-100 p-4 shadow-xs">
      <div className="flex items-center gap-3">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-6 w-36" />
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex gap-1">
          <Skeleton className="h-8 w-20 shrink-0" />
          {Array.from({ length: 14 }, (_, d) => <Skeleton key={d} className="h-8 min-w-0 flex-1" />)}
        </div>
        {Array.from({ length: 3 }, (_, r) => (
          <div key={r} className="flex items-center gap-1">
            <Skeleton className="h-4 w-20 shrink-0" />
            {Array.from({ length: 14 }, (_, d) => <Skeleton key={d} className="h-12 min-w-0 flex-1" />)}
          </div>
        ))}
      </div>
    </div>
  </SkeletonRegion>
);

const Planning_Summary_Gate: React.FC = () => {
  const {
    loading,
    refreshing,
    error,
    refreshWarning,
    hasData,
    lastUpdated,
    filters,
    todayStr,
    availableProducts,
    gateFlowList,
    matrixRows,
    chartDataByUnit,
    unitMode,
    setUnitMode,
    summaryUnit,
    filteredTableRows,
    tableStats,
    page,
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
    setSearch,
    selectGate,
    selectDate,
    setActionTab,
    refreshData,
  } = usePlanningSummaryGate();

  const handleSelectCell = useCallback(
    (gName: string, dateStr: string | null) => {
      selectGate(gName);
      selectDate(dateStr);
    },
    [selectGate, selectDate]
  );

  const syncArrivalScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const source = event.target;
    if (!(source instanceof HTMLDivElement) || !source.hasAttribute("data-arrival-scroll")) return;
    event.currentTarget.querySelectorAll<HTMLDivElement>("[data-arrival-scroll]").forEach((target) => {
      if (target !== source && Math.abs(target.scrollLeft - source.scrollLeft) > 1) {
        target.scrollLeft = source.scrollLeft;
      }
    });
  }, []);

  return (
    <div className="planning-summary-gate flex flex-col gap-3 w-full">
      {/* 1. Global Filter & Control Bar */}
      <GateFilterBar
        todayStr={todayStr}
        category={filters.category}
        onCategoryChange={setCategory}
        planWindow={filters.planWindow}
        onPlanWindowChange={setPlanWindow}
        products={availableProducts}
        search={filters.search}
        onSearchChange={setSearch}
        lastUpdated={lastUpdated}
        loading={loading || refreshing}
        onRefresh={refreshData}
      />

      {refreshWarning && !loading && !error && (
        <div role="status" className="alert alert-warning text-sm">{refreshWarning}</div>
      )}

      {loading ? (
        gatePageSkeleton
      ) : error ? (
        <div role="alert" className="alert alert-error text-sm">{error}</div>
      ) : !hasData ? (
        <div role="status" className="p-4 text-sm text-base-content/70">No planning gate data found for the selected category.</div>
      ) : (
        <>
          {/* 2. Section 1: Gate WIP Overview */}
          <GateFlowCards
            unit={summaryUnit}
            gateFlowList={gateFlowList}
            selectedGate={filters.selectedGate}
            onSelectGate={selectGate}
          />

          {/* 3. Section 2: Gate Arrival Schedule */}
          <div className="flex min-w-0 flex-col gap-3" onScrollCapture={syncArrivalScroll}>
            <GateMatrixTable
              unitMode={unitMode}
              unit={summaryUnit}
              onUnitModeChange={setUnitMode}
              matrixRows={matrixRows}
              selectedGate={filters.selectedGate}
              selectedDate={filters.selectedDate}
              onSelectCell={handleSelectCell}
            />

            {/* 4. Section 2 (Bottom): Stacked Bar Chart for Selected Gate */}
            {(unitMode === "all" ? ["piece", "sheet", "lot"] as GateUnit[] : [summaryUnit]).map((unit) => (
              <GateMustOutChart key={unit} unit={unit}
                gateName={filters.selectedGate}
                chartData={chartDataByUnit[unit]}
                selectedDate={filters.selectedDate}
                onSelectDate={selectDate}
              />
            ))}
          </div>

          {/* 5. Section 3: Action & Task Table */}
          <GateActionTable
            unit={summaryUnit}
            todayStr={todayStr}
            gateName={filters.selectedGate}
            rows={filteredTableRows}
            totalRows={totalRows}
            totalPages={totalPages}
            page={page}
            onPageChange={setPage}
            sortKey={sortKey}
            sortDirection={sortDirection}
            onSortChange={setSort}
            actionTab={filters.actionTab}
            onTabChange={setActionTab}
            stats={tableStats}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            lotStatusFilter={lotStatusFilter}
            onLotStatusFilterChange={setLotStatusFilter}
            currentProcessFilter={currentProcessFilter}
            onCurrentProcessFilterChange={setCurrentProcessFilter}
            availableCurrentProcesses={availableCurrentProcesses}
          />
        </>
      )}
    </div>
  );
};

export default Planning_Summary_Gate;
