import React, { useState, useCallback, useEffect, useMemo, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { CalendarRange, ClipboardList } from "lucide-react";
import toast from "react-hot-toast";
import type { GridSortModel } from "@mui/x-data-grid";

import { ITEM_UNIT_OPTIONS, type PlanningFilter, type PlanningRow } from "../types";
import useSOBalance, { EMPTY_FILTER } from "../hooks/useSOBalance";
import SummaryCards from "../components/SummaryCards";
import FilterBar from "../components/FilterBar";
import ExchangeRateModal from "../components/ExchangeRateModal";
import SOBalanceTable, { type TableScopeFilter } from "../components/SOBalanceTable";
import SOBalanceHistoryModal from "../components/SOBalanceHistoryModal";
import StockSkipModal, { type StockSkipMode } from "../components/StockSkipModal";
import { useAuth } from "@/context/AuthContext";
import { PageSkeleton } from "@/components/Skeleton";
import { exportToExcel } from "@/utils/excel/exportToExcel";
import "../../Planning_Summary_Gate/gateTheme.css";
import { getStockSkipState, isOprProduct, statusText, toDMY } from "../utils/soBalanceUtils";

const Planning_Overview = React.lazy(
  () => import("@/pages/Planning_Overview/main/Planning_Overview")
);

export type SOBalanceTab = "balance" | "overview";

interface SOBalanceProps {
  defaultTab?: SOBalanceTab;
}

const SO_Balance = ({ defaultTab = "balance" }: SOBalanceProps) => {
  const [activeTab, setActiveTab] = useState<SOBalanceTab>(defaultTab);
  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);
  // The type lives in the URL (?cat=SMT), like Planning In Gate, so a refresh or a shared link keeps it. Overview reads it too.
  const [params, setParams] = useSearchParams();
  const itemPrefix = ITEM_UNIT_OPTIONS.find((option) => option.label === params.get("cat"))?.value ?? "";
  const [localFilter, setFilter] = useState<PlanningFilter>(EMPTY_FILTER);
  const filter = useMemo(() => ({ ...localFilter, item_prefix: itemPrefix }), [localFilter, itemPrefix]);
  const [sortModel, setSortModel] = useState<GridSortModel>([]);
  const [isExchangeRateModalOpen, setIsExchangeRateModalOpen] = useState(false);
  const [selectedHistoryRow, setSelectedHistoryRow] = useState<PlanningRow | null>(null);
  const [scopeFilter, setScopeFilter] = useState<TableScopeFilter>("all");
  const [stockSkip, setStockSkip] = useState<{
    row: PlanningRow | null;
    bulkRows?: PlanningRow[];
    mode: StockSkipMode;
  } | null>(null);
  const { rows, summary, products, lastUpdatedAt, recalcMeta, loading, hasLoaded, loadFailed, fetchData, dbVersion } =
    useSOBalance(activeTab === "balance", itemPrefix);
  const { requirePlanner } = useAuth();

  // PO Return for OPR (Skip Stock) is a planner action: ask for login first when needed (viewing/editing still checked on save)
  const handleStockSkip = useCallback(
    (row: PlanningRow, mode: StockSkipMode) => {
      void requirePlanner(() => setStockSkip({ row, mode }));
    },
    [requirePlanner]
  );
  const handleBulkStockSkip = useCallback(
    (bulkRows: PlanningRow[], mode: "bulk-skip" | "bulk-undo") => {
      void requirePlanner(() => setStockSkip({ row: null, bulkRows, mode }));
    },
    [requirePlanner]
  );
  const handleCloseStockSkip = useCallback(() => setStockSkip(null), []);
  const handleStockSkipDone = useCallback(() => fetchData(filter), [fetchData, filter]);

  const handleSearch = useCallback((f: PlanningFilter = filter) => {
    fetchData(f);
    setParams((current) => {
      const updated = new URLSearchParams(current);
      updated.set("cat", ITEM_UNIT_OPTIONS.find((option) => option.value === f.item_prefix)?.label ?? "ALL");
      return updated;
    }, { replace: true });
  }, [filter, fetchData, setParams]);

  const handleReset = useCallback(() => {
    setFilter(EMPTY_FILTER);
    setScopeFilter("all");
    setSortModel([]);
    handleSearch(EMPTY_FILTER);
  }, [handleSearch]);

  const handleOpenExchangeRate = useCallback(() => {
    setIsExchangeRateModalOpen(true);
  }, []);

  const handleCloseExchangeRate = useCallback(() => {
    setIsExchangeRateModalOpen(false);
  }, []);

  const { oprCount, pendingCount, pendingSkipCount, pendingUndoCount, visibleRows } = useMemo(() => {
    let opr = 0;
    let pSkip = 0;
    let pUndo = 0;
    for (const r of rows) {
      if (isOprProduct(r.prd_name)) opr++;
      const state = getStockSkipState(r);
      if (state === "pending_skip") pSkip++;
      else if (state === "pending_undo") pUndo++;
    }
    const pending = pSkip + pUndo;
    const filtered =
      scopeFilter === "opr"
        ? rows.filter((r) => isOprProduct(r.prd_name))
        : scopeFilter === "pending"
        ? rows.filter((r) => Boolean(r.stock_skip_pending))
        : rows;
    return {
      oprCount: opr,
      pendingCount: pending,
      pendingSkipCount: pSkip,
      pendingUndoCount: pUndo,
      visibleRows: filtered,
    };
  }, [rows, scopeFilter]);

  const handleExport = useCallback(async () => {
    if (visibleRows.length === 0) {
      toast("No data to export");
      return;
    }
    try {
      await exportToExcel({
        fileName: "production_plan",
        columns: [
          { header: "PRODUCT", key: "prd_name", align: "left" },
          { header: "DUE DATE", key: "due_date", align: "center" },
          { header: "SO BAL", key: "po_bal", align: "center", numFmt: "#,##0" },
          { header: "PO RETURN QTY", key: "so_return_bal", align: "center", numFmt: "#,##0" },
          { header: "UNMOVEMENT", key: "unmovement", group: "INVENTORY", align: "center", numFmt: "#,##0" },
          { header: "REM UNMOVE", key: "rem_unmovement", group: "INVENTORY", align: "center", numFmt: "#,##0" },
          { header: "F/G", key: "f_g", group: "INVENTORY", align: "center", numFmt: "#,##0" },
          { header: "REM F/G", key: "rem_fg", group: "INVENTORY", align: "center", numFmt: "#,##0" },
          { header: "NET REQUIRED", key: "net_required_pcs", align: "center", numFmt: "#,##0" },
          { header: "W/H F/G", key: "wh_fg_amount", align: "center", numFmt: "#,##0.00" },
          { header: "OUTPUT AMT", key: "output_amount", align: "center", numFmt: "#,##0.00" },
          { header: "STATUS", key: "status", align: "center" },
          { header: "PO RETURN (OPR) STATE", key: "skip_state", align: "center" },
          { header: "PO RETURN REASON", key: "skip_reason", align: "left" },
          { header: "PO RETURN BY", key: "skipped_by", align: "center" },
          { header: "PO RETURN AT", key: "skipped_at", align: "center" },
        ],
        data: visibleRows.map((r) => {
          const skipState = getStockSkipState(r);
          return {
            prd_name: r.prd_name,
            due_date: toDMY(r.due_date),
            po_bal: r.po_bal,
            so_return_bal: r.so_return_bal ?? 0,
            unmovement: r.unmovement,
            rem_unmovement: r.rem_unmovement,
            f_g: r.f_g,
            rem_fg: r.rem_fg,
            net_required_pcs: r.net_required_pcs,
            wh_fg_amount: r.wh_fg_amount,
            output_amount: r.output_amount,
            // The page's status text ("PO Return (2Z)", "PO Return (OPR)", ...), not the raw value
            status: statusText(r.status),
            skip_state:
              skipState === "pending_skip"
                ? "Pending PO Return"
                : skipState === "pending_undo"
                ? "Pending Undo"
                : skipState === "skipped"
                ? "PO Return"
                : "",
            skip_reason: r.stock_skip_reason ?? "",
            skipped_by: r.stock_skipped_by_name || r.stock_skipped_by || "",
            skipped_at: r.stock_skipped_at ?? "",
          };
        }),
      });
    } catch (err) {
      console.error("Failed to export SO Balance:", err);
      toast.error("Unable to export Excel file. Please try again.");
    }
  }, [visibleRows]);

  const productCount = useMemo(() => new Set(rows.map((r) => r.prd_name)).size, [rows]);

  return (
    <div className="planning-summary-gate flex flex-col gap-3 w-full">
      {/* Tab switcher: SO Balance / Overview */}
      <div className="flex items-center">
        <div
          role="tablist"
          aria-label="SO Balance views"
          className="inline-flex items-center gap-1 rounded-xl border border-base-content/9 bg-base-100 p-1 shadow-2xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "balance"}
            onClick={() => setActiveTab("balance")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === "balance"
                ? "bg-[#4f46e5] text-white shadow-xs"
                : "text-base-content/70 hover:text-base-content hover:bg-base-200/70"
            }`}
          >
            <ClipboardList size={14} />
            <span>SO Balance</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            onClick={() => setActiveTab("overview")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === "overview"
                ? "bg-[#4f46e5] text-white shadow-xs"
                : "text-base-content/70 hover:text-base-content hover:bg-base-200/70"
            }`}
          >
            <CalendarRange size={14} />
            <span>Overview</span>
          </button>
        </div>
      </div>

      {activeTab === "overview" ? (
        <Suspense
          fallback={<PageSkeleton label="Loading Overview…" />}
        >
          <Planning_Overview />
        </Suspense>
      ) : (
        <>
          <FilterBar
            filter={filter}
            products={products}
            sortModel={sortModel}
            onSortModelChange={setSortModel}
            onChange={setFilter}
            onSearch={handleSearch}
            onReset={handleReset}
          />
          <SummaryCards
            loading={!hasLoaded && !loadFailed}
            summary={summary}
            lastUpdatedAt={lastUpdatedAt}
            productCount={productCount}
            pendingSkipCount={pendingSkipCount}
            pendingUndoCount={pendingUndoCount}
          />
          <SOBalanceTable
            rows={visibleRows}
            // Skeleton rows only while the first fetch runs; later fetches keep the old rows
            loading={loading && !hasLoaded}
            sortModel={sortModel}
            onSortModelChange={setSortModel}
            onViewHistory={setSelectedHistoryRow}
            onStockSkip={handleStockSkip}
            onBulkStockSkip={handleBulkStockSkip}
            scopeFilter={scopeFilter}
            onScopeFilterChange={setScopeFilter}
            oprCount={oprCount}
            pendingCount={pendingCount}
            recalcMeta={recalcMeta}
            onExport={handleExport}
            onOpenExchangeRate={handleOpenExchangeRate}
          />
          <ExchangeRateModal
            isOpen={isExchangeRateModalOpen}
            onClose={handleCloseExchangeRate}
            dbVersion={dbVersion}
          />
          <SOBalanceHistoryModal
            isOpen={Boolean(selectedHistoryRow)}
            row={selectedHistoryRow}
            onClose={() => setSelectedHistoryRow(null)}
          />
          <StockSkipModal
            row={stockSkip?.row ?? null}
            bulkRows={stockSkip?.bulkRows}
            allRows={rows}
            mode={stockSkip?.mode ?? "skip"}
            onClose={handleCloseStockSkip}
            onDone={handleStockSkipDone}
          />
        </>
      )}
    </div>
  );
};

export default SO_Balance;
