import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  DataGrid,
  GridColDef,
  GridColumnGroupingModel,
  GridRowHeightParams,
  GridSortModel,
} from "@mui/x-data-grid";
import {
  CheckSquare,
  ChevronDown,
  CircleDollarSign,
  Clock,
  CornerUpLeft,
  FileSpreadsheet,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import { DATA_GRID_SKELETON } from "@/components/skeletonConfig";
import { SORT_OPTIONS, type PlanningRow, type PlanningStatus } from "../types";
import type { StockSkipMode } from "./StockSkipModal";
import {
  formatIntervalLabel,
  formatWaitDuration,
  getRecalcCountdown,
  getStockSkipState,
  isOprProduct,
  STATUS_LABEL,
  stockSkipAction,
  toDMY,
  type RecalcMeta,
} from "../utils/soBalanceUtils";

export { SORT_OPTIONS };

export type TableScopeFilter = "all" | "opr" | "pending";

interface SOBalanceTableProps {
  rows: PlanningRow[];
  /** First load only (no data yet): shows skeleton rows. Refreshes keep the old rows on screen. */
  loading?: boolean;
  sortModel: GridSortModel;
  onSortModelChange: (model: GridSortModel) => void;
  onViewHistory?: (row: PlanningRow) => void;
  /** PO Return for OPR (Skip Stock): open the mark, Edit, Undo, or Bulk dialog */
  onStockSkip?: (row: PlanningRow, mode: StockSkipMode) => void;
  onBulkStockSkip?: (rows: PlanningRow[], mode: "bulk-skip" | "bulk-undo") => void;
  scopeFilter?: TableScopeFilter;
  onScopeFilterChange?: (scope: TableScopeFilter) => void;
  oprCount?: number;
  pendingCount?: number;
  recalcMeta?: RecalcMeta | null;
  onExport?: () => void;
  onOpenExchangeRate?: () => void;
}

const num = (value: number, decimals = 0) =>
  value == null
    ? ""
    : Number(value).toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

const NumberCell = ({
  value,
  strong,
  decimals,
  colorClass = "text-base-content/80",
  weightClass = "font-medium",
}: {
  value: number;
  strong?: boolean;
  decimals?: number;
  colorClass?: string;
  weightClass?: string;
}) => (
  <span
    className={`tabular-nums text-[13.5px] ${
      !value
        ? "text-base-content/35 font-normal"
        : strong
          ? "font-bold text-rose-600 dark:text-rose-400"
          : `${weightClass} ${colorClass}`
    }`}
  >
    {num(value, decimals)}
  </span>
);

// Synthetic sub-row injected right under a mixed due date (regular SO + PO Return 2Z) when expanded.
type TableRow = PlanningRow & {
  __isReturnSubRow?: boolean;
  __parentRow?: PlanningRow;
};

const ABS_SORT_FIELDS = new Set(["net_required_pcs", "output_amount"]);
const STRING_SORT_FIELDS = new Set(["prd_name", "due_date", "status"]);

const sortPlanningRows = (rows: PlanningRow[], sortModel: GridSortModel): PlanningRow[] => {
  const active = sortModel[0];
  if (!active || !active.sort) return rows;
  const dir = active.sort === "desc" ? -1 : 1;
  const field = active.field as keyof PlanningRow;
  const isAbs = ABS_SORT_FIELDS.has(active.field);
  const isStr = STRING_SORT_FIELDS.has(active.field);
  return [...rows].sort((a, b) => {
    if (isStr) {
      return String(a[field] ?? "").localeCompare(String(b[field] ?? "")) * dir;
    }
    const rawA = field === "po_bal" && a.status === "so return" ? a.so_return_bal : a[field];
    const rawB = field === "po_bal" && b.status === "so return" ? b.so_return_bal : b[field];
    if (isAbs) {
      return absSortComparator(rawA as number | null, rawB as number | null) * dir;
    }
    const numA = rawA == null ? -Infinity : Number(rawA);
    const numB = rawB == null ? -Infinity : Number(rawB);
    return (numA - numB) * dir;
  });
};

const isReturnOnlyRow = (row: TableRow) =>
  Boolean(row.__isReturnSubRow || row.status === "so return");

const SubRowDash = () => (
  <span className="tabular-nums text-[13px] text-base-content/30 select-none">—</span>
);

const numberCol = (
  field: keyof PlanningRow,
  headerName: string,
  strong = false,
  transform?: (value: number) => number,
  ignoreSign = false,
): GridColDef<TableRow> => ({
  field,
  headerName,
  type: "number",
  flex: 1,
  minWidth: 110,
  align: "center",
  headerAlign: "center",
  ...(ignoreSign && { sortComparator: absSortComparator }),
  ...(transform && {
    valueGetter: (value: number) => (value == null ? value : transform(value)),
  }),
  renderCell: ({ row, value }) =>
    isReturnOnlyRow(row) ? <SubRowDash /> : <NumberCell value={value} strong={strong} />,
});

// Inventory columns — แนวเดิมที่ชอบ มี edge สำหรับจัดกรุ๊ป
const invCol = (
  field: keyof PlanningRow,
  headerName: string,
  edge?: "inv-first" | "inv-last",
): GridColDef<TableRow> => ({
  ...numberCol(field, headerName),
  headerClassName: edge ? `inv-header ${edge}` : "inv-header",
});

// เรียงลำดับตามขนาดตัวเลขโดยไม่คิดเครื่องหมายลบ (-)
const absSortComparator = (
  v1: number | null | undefined,
  v2: number | null | undefined,
) => {
  const a = v1 == null ? -1 : Math.abs(Number(v1));
  const b = v2 == null ? -1 : Math.abs(Number(v2));
  return a - b;
};

// Amount columns (THB) — แสดงทศนิยม 2 ตำแหน่ง
const amountCol = (
  field: keyof PlanningRow,
  headerName: string,
  colorClass?: string,
  ignoreSign = false,
): GridColDef<TableRow> => ({
  ...numberCol(field, headerName),
  minWidth: 135,
  ...(ignoreSign && { sortComparator: absSortComparator }),
  renderCell: ({ row, value }) =>
    isReturnOnlyRow(row) ? (
      <SubRowDash />
    ) : (
      <NumberCell value={value} decimals={2} colorClass={colorClass} weightClass="font-semibold" />
    ),
});

export const netDisplay = (v: number) => v;

// Label and tag come from STATUS_LABEL; 2Z and OPR are both "PO Return", so they share one colour.
const STATUS_PILL: Record<PlanningStatus, { pill: string; dot: string; title?: string }> = {
  ready: {
    pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dot: "bg-emerald-500",
  },
  "production plan": {
    pill: "bg-rose-50 text-rose-700 border-rose-200",
    dot: "bg-rose-500",
  },
  "so return": {
    pill: "bg-base-100 text-violet-700 border-violet-400",
    dot: "bg-violet-600",
    title: "PO Return (2Z): this due date has only SO lines starting with 2Z; stock and Net Required are not calculated.",
  },
  skipped: {
    pill: "bg-base-100 text-violet-700 border-violet-400",
    dot: "bg-violet-600",
    title: "PO Return (OPR): a planner marked this due date as PO Return; it does not consume stock and Net Required = 0.",
  },
};

const skipTitle = (row: PlanningRow) => {
  const skipState = getStockSkipState(row);
  const who = row.stock_skipped_by_name || row.stock_skipped_by || "-";
  const reasonText = row.stock_skip_reason ? `\nReason: ${row.stock_skip_reason}` : "";
  if (skipState === "pending_skip") {
    const prevLabel = STATUS_LABEL[row.status]?.label ?? row.status;
    return `Pending PO Return (previously ${prevLabel})\nQueued by ${who}${reasonText}`;
  }
  if (skipState === "pending_undo") {
    return "Pending Undo\nWill resume normal calculation on the next run.";
  }
  if (!row.stock_skip_set) return undefined;
  return `PO Return (OPR) marked by ${who}${reasonText}`;
};

const StatusPill = ({
  row,
  value,
  onEditReason,
}: {
  row: PlanningRow;
  value: PlanningStatus;
  onEditReason?: (row: PlanningRow, mode: StockSkipMode) => void;
}) => {
  const skipState = getStockSkipState(row);
  const canEdit = Boolean(row.stock_skip_set && onEditReason);
  const editClickProps = canEdit
    ? {
        role: "button" as const,
        tabIndex: 0,
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation();
          onEditReason!(row, "edit");
        },
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onEditReason!(row, "edit");
          }
        },
      }
    : {};

  if (skipState === "pending_skip") {
    return (
      <div className="flex items-center justify-center w-full h-full">
        <span
          {...editClickProps}
          className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-semibold border bg-amber-50 text-amber-800 border-amber-300 shrink-0 ${
            canEdit ? "cursor-pointer hover:bg-amber-100/80 transition-colors" : ""
          }`}
          title={`${skipTitle(row)}${canEdit ? "\n(Click to view or edit reason)" : ""}`}
        >
          <span className="size-2 rounded-full shrink-0 bg-amber-500" />
          <span>Pending PO Return</span>
        </span>
      </div>
    );
  }
  if (skipState === "pending_undo") {
    return (
      <div className="flex items-center justify-center w-full h-full">
        <span
          className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-semibold border bg-sky-50 text-sky-800 border-sky-300 shrink-0"
          title={skipTitle(row)}
        >
          <span className="size-2 rounded-full shrink-0 bg-sky-500" />
          <span>Pending Undo</span>
        </span>
      </div>
    );
  }
  const style = STATUS_PILL[value] ?? STATUS_PILL["production plan"];
  const { label } = STATUS_LABEL[value] ?? STATUS_LABEL["production plan"];
  return (
    <div className="flex items-center justify-center w-full h-full">
      <span
        {...editClickProps}
        className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-semibold border shrink-0 ${style.pill} ${
          canEdit ? "cursor-pointer hover:opacity-85 transition-opacity" : ""
        }`}
        title={
          skipTitle(row)
            ? `${skipTitle(row)}${canEdit ? "\n(Click to view or edit reason)" : ""}`
            : style.title
        }
      >
        <span className={`size-2 rounded-full shrink-0 ${style.dot}`} />
        <span>{label}</span>
      </span>
    </div>
  );
};

// Compact PO Return / Undo pill shown under OPR product names so the full product code stays unobstructed
const StockSkipInlineAction = ({
  row,
  onStockSkip,
}: {
  row: PlanningRow;
  onStockSkip?: (row: PlanningRow, mode: StockSkipMode) => void;
}) => {
  if (!isOprProduct(row.prd_name) || !onStockSkip) return null;

  const action = stockSkipAction(row);

  if (action === "undo") {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onStockSkip(row, "undo");
        }}
        className="inline-flex h-5 shrink-0 items-center justify-center gap-1 rounded-full border border-base-300 bg-base-100 px-2 text-[10.5px] font-semibold text-base-content/75 hover:bg-base-content hover:text-base-100 transition-colors cursor-pointer"
        title="Undo PO Return"
        aria-label={`Undo PO Return ${row.prd_name} due ${toDMY(row.due_date)}`}
      >
        <Undo2 size={10} />
        <span>Undo</span>
      </button>
    );
  }

  if (action === "skip") {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onStockSkip(row, "skip");
        }}
        className="inline-flex h-5 shrink-0 items-center justify-center gap-1 rounded-full border border-base-300 bg-base-100 px-2 text-[10.5px] font-semibold text-base-content/75 hover:bg-base-content hover:text-base-100 transition-colors cursor-pointer"
        title="PO Return: this due date will not consume stock and Net Required = 0"
        aria-label={`Mark PO Return ${row.prd_name} due ${toDMY(row.due_date)}`}
      >
        <CornerUpLeft size={10} />
        <span>PO Return</span>
      </button>
    );
  }

  return null;
};

const PRODUCT_COL_MIN_WIDTH = 210;
const PRODUCT_COL_MAX_WIDTH = 340;
const PRODUCT_CHAR_PX = 9.2;

const hasRowProductActions = (
  row: TableRow,
  onStockSkip?: (row: PlanningRow, mode: StockSkipMode) => void,
) => {
  if (row.__isReturnSubRow) return false;
  const hasExpandableReturn = row.status !== "so return" && Number(row.so_return_bal) > 0;
  const hasSkipAction = Boolean(
    onStockSkip && isOprProduct(row.prd_name) && stockSkipAction(row) !== null,
  );
  return hasExpandableReturn || hasSkipAction;
};

const rowKey = (r: Pick<PlanningRow, "prd_name" | "due_date">) => `${r.prd_name}|${r.due_date}`;

const getColumns = (
  onViewHistory?: (row: PlanningRow) => void,
  onStockSkip?: (row: PlanningRow, mode: StockSkipMode) => void,
  bulkMode = false,
  selectedKeys?: ReadonlySet<string>,
  onToggleRow?: (row: PlanningRow) => void,
  collapsedReturnKeys?: ReadonlySet<string>,
  onToggleExpandReturn?: (key: string) => void,
  productColMinWidth = PRODUCT_COL_MIN_WIDTH,
): GridColDef<TableRow>[] => {
  const selectCol: GridColDef<TableRow> = {
    field: "__select",
    headerName: "",
    width: 44,
    minWidth: 44,
    maxWidth: 44,
    sortable: false,
    align: "center",
    headerAlign: "center",
    renderHeader: () => null,
    renderCell: ({ row }) => {
      if (row.__isReturnSubRow) return null;
      const action = stockSkipAction(row);
      if (!action) return null;
      const checked = Boolean(selectedKeys?.has(rowKey(row)));
      return (
        <div className="flex items-center justify-center w-full h-full">
          <input
            type="checkbox"
            aria-label={`Select ${row.prd_name} due ${toDMY(row.due_date)}`}
            checked={checked}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleRow?.(row)}
            className="w-3.5 h-3.5 rounded border border-base-300 accent-[#4f46e5] cursor-pointer"
          />
        </div>
      );
    },
  };

  return [
    ...(bulkMode ? [selectCol] : []),
    {
      field: "prd_name",
      headerName: "Product",
      headerAlign: "center",
      flex: 1.35,
      minWidth: productColMinWidth,
      renderCell: ({ row, value }) => {
        if (row.__isReturnSubRow) {
          return (
            <div className="flex items-center gap-2 w-full h-full pl-3 min-w-0">
              <span
                aria-hidden="true"
                className="w-2.5 h-3 -mt-2 shrink-0 border-l border-b border-slate-300 rounded-bl-[3px]"
              />
              <span className="text-[12.5px] font-medium text-slate-700 whitespace-nowrap">
                PO Return
              </span>
              <span className="inline-flex h-4 items-center rounded bg-slate-200/80 px-1.5 font-mono text-[10px] font-semibold text-slate-600 shrink-0">
                2Z
              </span>
            </div>
          );
        }
        const key = rowKey(row);
        const returnQty = Number(row.so_return_bal) || 0;
        const hasExpandableReturn = row.status !== "so return" && returnQty > 0;
        const hasActions = hasRowProductActions(row, onStockSkip);
        const isExpanded = !collapsedReturnKeys?.has(key);
        return (
          <div
            className={`flex flex-col justify-center w-full min-w-0 ${
              hasActions ? "gap-0.5 py-1.5" : "py-1"
            }`}
          >
            <span
              className="font-bold text-base-content text-[13.5px] leading-snug tracking-tight break-words"
              title={value}
            >
              {value}
            </span>
            {hasActions && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {hasExpandableReturn && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleExpandReturn?.(key);
                    }}
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? "Hide" : "Show"} PO Return (${returnQty.toLocaleString("en-US")} pcs) for ${row.prd_name}`}
                    title={`PO Return: ${returnQty.toLocaleString("en-US")} pcs — click to ${isExpanded ? "collapse" : "expand"}`}
                    className="-ml-1 inline-flex h-5 items-center gap-0.5 px-1 rounded text-[11px] font-semibold leading-none text-violet-700 hover:text-violet-900 hover:bg-violet-50 transition-colors cursor-pointer shrink-0"
                  >
                    <span>PO Return</span>
                    <ChevronDown
                      size={12}
                      strokeWidth={2.25}
                      className={`shrink-0 transition-transform duration-150 ${
                        isExpanded ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                )}
                <StockSkipInlineAction row={row} onStockSkip={onStockSkip} />
              </div>
            )}
          </div>
        );
      },
    },
  {
    field: "due_date",
    headerName: "Due Date",
    align: "center",
    headerAlign: "center",
    flex: 0.9,
    minWidth: 118,
    renderCell: ({ row, value }) => (
      <span
        className={`font-semibold tabular-nums text-[13.5px] whitespace-nowrap ${
          row.__isReturnSubRow ? "text-base-content/50" : "text-base-content/85"
        }`}
      >
        {toDMY(value)}
      </span>
    ),
  },
  {
    field: "po_bal",
    headerName: "PO Bal",
    type: "number",
    flex: 1.05,
    minWidth: 170,
    align: "center",
    headerAlign: "center",
    renderCell: ({ row, value }) => {
      const displayQty =
        row.__isReturnSubRow || row.status === "so return"
          ? Number(row.so_return_bal) || 0
          : value;
      const val = displayQty == null ? "" : Number(displayQty).toLocaleString("en-US");
      if (!val) {
        return <span className="tabular-nums text-[13.5px] text-base-content/30">-</span>;
      }
      const historyTarget = row.__parentRow ?? row;
      return (
        <div className="inline-flex items-center justify-end w-[136px] gap-2 whitespace-nowrap px-2 py-0.5 text-[13.5px] tabular-nums font-bold">
          <span className="flex-1 text-right text-base-content">
            {val}
          </span>
          {/* Click Rev button to view history */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onViewHistory?.(historyTarget);
            }}
            className="inline-flex h-5 w-11 shrink-0 items-center justify-center rounded-md text-[10.5px] font-bold bg-base-100 text-[#4f46e5] border border-base-300 hover:bg-[#4f46e5] hover:text-white hover:border-[#4f46e5] transition-colors cursor-pointer shadow-2xs"
            title="View SO History"
            aria-label={`View SO history for ${historyTarget.prd_name} due ${toDMY(historyTarget.due_date)}`}
          >
            {historyTarget.source_rev == null ? "Rev -" : `Rev ${historyTarget.source_rev}`}
          </button>
        </div>
      );
    },
  },
  // ── Inventory group (แนวเดิมตามภาพที่ชอบ) ────
  invCol("unmovement", "Unmovement", "inv-first"),
  invCol("rem_unmovement", "Rem Unmove"),
  invCol("f_g", "F/G"),
  invCol("rem_fg", "Rem F/G", "inv-last"),
  // ─────────────────────────────────────────────
  numberCol("net_required_pcs", "Net Required", true, undefined, true),
  amountCol("wh_fg_amount", "W/H F/G", "text-emerald-700"),
  amountCol("output_amount", "Output Amt", "text-rose-600", true),
  {
    field: "status",
    headerName: "Status",
    align: "center",
    headerAlign: "center",
    flex: 1.1,
    minWidth: 170,
    renderCell: ({ row, value }) => (
      <StatusPill row={row} value={value} onEditReason={onStockSkip} />
    ),
  },
];
};

const columnGroupingModel: GridColumnGroupingModel = [
  {
    groupId: "inventory",
    headerName: "INVENTORY",
    headerAlign: "center",
    headerClassName: "inv-group",
    children: [
      { field: "unmovement" },
      { field: "rem_unmovement" },
      { field: "f_g" },
      { field: "rem_fg" },
    ],
  },
];

const GROUP_HEADER_H = 28;

const border = "color-mix(in oklab, var(--color-base-content) 9%, transparent)";
// หัวคอลัมน์: สีน้ำเงินทึบ ตัวหนังสือสีขาวทั้งตาราง
const headerBg = "#2563eb";
const invGroupBg = "#1e40af";
const headerText = "#ffffff";
const headerBorder = "rgba(255, 255, 255, 0.2)";

const RecalcCountdownBadge = memo(({ recalcMeta }: { recalcMeta?: RecalcMeta | null }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!recalcMeta || recalcMeta.elapsedSec == null) return;
    if (getRecalcCountdown(recalcMeta, Date.now()).phase === "delayed") return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (getRecalcCountdown(recalcMeta, now).phase === "delayed") {
        window.clearInterval(id);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [recalcMeta]);

  const effectiveNowMs = Math.max(nowMs, recalcMeta?.syncedAtMs ?? 0);
  const { phase, remainingSec, intervalSec, lastUpdatedAt } = getRecalcCountdown(
    recalcMeta,
    effectiveNowMs,
  );
  const intervalLabel = formatIntervalLabel(intervalSec);
  const lastCalcText = lastUpdatedAt
    ? `${toDMY(lastUpdatedAt)} ${lastUpdatedAt.slice(11, 19)}`
    : null;
  const tooltip = `PO Return changes apply on the next SO Balance recalculation (every ${intervalLabel}).${
    lastCalcText ? `\nLast calculated: ${lastCalcText}` : ""
  }`;

  return (
    <span
      role="status"
      aria-live="off"
      title={tooltip}
      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap select-none"
    >
      {phase === "recalculating" ? (
        <RefreshCw size={12} className="shrink-0 animate-spin text-amber-600" />
      ) : (
        <Clock size={12} className="shrink-0 text-amber-600" />
      )}

      {phase === "counting" ? (
        <span>
          Recalculating in{" "}
          <strong className="font-bold tabular-nums text-amber-900">
            {formatWaitDuration(remainingSec)}
          </strong>
        </span>
      ) : phase === "recalculating" ? (
        <span>Recalculating now...</span>
      ) : phase === "delayed" ? (
        <span>Waiting for recalculation...</span>
      ) : (
        <span>Recalculates every {intervalLabel}</span>
      )}
    </span>
  );
});

const SOBalanceTable = ({
  rows,
  loading = false,
  sortModel,
  onSortModelChange,
  onViewHistory,
  onStockSkip,
  onBulkStockSkip,
  scopeFilter = "all",
  onScopeFilterChange,
  oprCount = 0,
  pendingCount = 0,
  recalcMeta = null,
  onExport,
  onOpenExchangeRate,
}: SOBalanceTableProps) => {
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  // Mixed rows (regular SO + PO Return 2Z) start expanded by default; clicking toggles them collapsed.
  const [collapsedReturnKeys, setCollapsedReturnKeys] = useState<Set<string>>(() => new Set());

  const handleToggleExpandReturn = useCallback((key: string) => {
    setCollapsedReturnKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const displayRows = useMemo<TableRow[]>(() => {
    const sorted = sortPlanningRows(rows, sortModel);
    const out: TableRow[] = [];
    for (const r of sorted) {
      out.push(r);
      const key = rowKey(r);
      if (r.status !== "so return" && Number(r.so_return_bal) > 0 && !collapsedReturnKeys.has(key)) {
        out.push({
          ...r,
          po_bal: 0,
          unmovement: 0,
          rem_unmovement: 0,
          f_g: 0,
          rem_fg: 0,
          net_required_pcs: 0,
          wh_fg_amount: 0,
          output_amount: 0,
          status: "so return",
          stock_skip_set: false,
          stock_skip_pending: false,
          __isReturnSubRow: true,
          __parentRow: r,
        });
      }
    }
    return out;
  }, [rows, sortModel, collapsedReturnKeys]);

  const selectableRows = useMemo(
    () => rows.filter((r) => stockSkipAction(r) !== null),
    [rows],
  );

  const selectedRows = useMemo(
    () => selectableRows.filter((r) => selectedKeys.has(rowKey(r))),
    [selectableRows, selectedKeys],
  );

  const selectedSkipRows = useMemo(
    () => selectedRows.filter((r) => stockSkipAction(r) === "skip"),
    [selectedRows],
  );

  const selectedUndoRows = useMemo(
    () => selectedRows.filter((r) => stockSkipAction(r) === "undo"),
    [selectedRows],
  );

  const handleToggleRow = useCallback((row: PlanningRow) => {
    const key = rowKey(row);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const exitBulkMode = useCallback(() => {
    setBulkMode(false);
    setSelectedKeys(new Set());
  }, []);

  const productColMinWidth = useMemo(() => {
    let maxLen = 0;
    for (const r of rows) {
      const len = r.prd_name?.trim().length ?? 0;
      if (len > maxLen) maxLen = len;
    }
    return Math.min(
      PRODUCT_COL_MAX_WIDTH,
      Math.max(PRODUCT_COL_MIN_WIDTH, Math.ceil(maxLen * PRODUCT_CHAR_PX + 32)),
    );
  }, [rows]);

  const getRowHeight = useCallback(
    ({ model }: GridRowHeightParams) => {
      const row = model as TableRow;
      if (row.__isReturnSubRow) return 40;
      const hasActions = hasRowProductActions(row, onStockSkip);
      const usableWidth = Math.max(120, productColMinWidth - 28);
      const charsPerLine = Math.max(1, Math.floor(usableWidth / PRODUCT_CHAR_PX));
      const nameLines = Math.max(1, Math.ceil((row.prd_name?.trim().length ?? 0) / charsPerLine));
      const extraNameHeight = (nameLines - 1) * 18;
      return (hasActions ? 58 : 43) + extraNameHeight;
    },
    [onStockSkip, productColMinWidth],
  );

  const columns = useMemo(
    () =>
      getColumns(
        onViewHistory,
        onStockSkip,
        bulkMode,
        selectedKeys,
        handleToggleRow,
        collapsedReturnKeys,
        handleToggleExpandReturn,
        productColMinWidth,
      ),
    [
      onViewHistory,
      onStockSkip,
      bulkMode,
      selectedKeys,
      handleToggleRow,
      collapsedReturnKeys,
      handleToggleExpandReturn,
      productColMinWidth,
    ],
  );

  return (
    <section
      aria-label="SO Balance table"
      className="rounded-2xl bg-base-100 border border-base-content/9 shadow-xs overflow-hidden"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-base-content/9">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-[13.5px] font-extrabold tracking-wide text-base-content uppercase">SO Balance</h3>
          <span className="text-xs font-medium text-base-content/55 tabular-nums">
            {rows.length.toLocaleString("en-US")} rows
          </span>

          {onScopeFilterChange && (
            <div
              role="group"
              aria-label="Quick row filter"
              className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-200/70 p-0.5 ml-1"
            >
              <button
                type="button"
                aria-pressed={scopeFilter === "all"}
                onClick={() => onScopeFilterChange("all")}
                className={`rounded-md px-2.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer ${
                  scopeFilter === "all"
                    ? "bg-base-100 text-base-content shadow-2xs"
                    : "text-base-content/65 hover:text-base-content"
                }`}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={scopeFilter === "opr"}
                onClick={() => onScopeFilterChange(scopeFilter === "opr" ? "all" : "opr")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer ${
                  scopeFilter === "opr"
                    ? "bg-[#4f46e5] text-white shadow-2xs"
                    : "text-base-content/65 hover:text-base-content"
                }`}
                title="Show only OPR products, which can be marked PO Return"
              >
                <span>OPR Only</span>
                <span className="tabular-nums opacity-80">({oprCount})</span>
              </button>
              {pendingCount > 0 && (
                <button
                  type="button"
                  aria-pressed={scopeFilter === "pending"}
                  onClick={() => onScopeFilterChange(scopeFilter === "pending" ? "all" : "pending")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer ${
                    scopeFilter === "pending"
                      ? "bg-amber-600 text-white shadow-2xs"
                      : "text-amber-800 bg-amber-100/80 hover:bg-amber-200/80"
                  }`}
                  title="Show only Pending PO Return / Pending Undo items (applied on the next SO balance run)"
                >
                  <span>Pending</span>
                  <span className="tabular-nums">({pendingCount})</span>
                </button>
              )}
            </div>
          )}

          {onScopeFilterChange && scopeFilter === "opr" && pendingCount > 0 && (
            <RecalcCountdownBadge recalcMeta={recalcMeta} />
          )}
        </div>
        <div className="flex items-center gap-2">
          {onBulkStockSkip && oprCount > 0 && (
            <button
              type="button"
              aria-pressed={bulkMode}
              onClick={() => {
                if (bulkMode) {
                  exitBulkMode();
                } else {
                  setBulkMode(true);
                  if (scopeFilter === "all" && onScopeFilterChange) {
                    onScopeFilterChange("opr");
                  }
                }
              }}
              className={`btn btn-sm h-8 min-h-0 px-3 text-xs font-semibold rounded-lg normal-case gap-1.5 transition-colors cursor-pointer ${
                bulkMode
                  ? "btn-primary"
                  : "bg-base-100 hover:bg-base-200 text-base-content/75 border border-base-300"
              }`}
              title="Select multiple OPR rows to mark or undo PO Return in bulk"
            >
              <CheckSquare size={14} className="shrink-0" />
              <span className="hidden sm:inline">{bulkMode ? "Done" : "Bulk PO Return"}</span>
            </button>
          )}
          {onOpenExchangeRate && (
            <button
              type="button"
              onClick={onOpenExchangeRate}
              className="btn btn-sm h-8 min-h-0 px-3 btn-primary text-primary-content border-none text-xs font-semibold rounded-lg normal-case shadow-2xs gap-1.5 transition-colors cursor-pointer"
              title="Exchange Rate"
            >
              <CircleDollarSign size={14} className="shrink-0" />
              <span className="hidden sm:inline">Exchange Rate</span>
            </button>
          )}
          {onExport && (
            <button
              type="button"
              onClick={onExport}
              className="btn btn-sm h-8 min-h-0 px-3 bg-emerald-600 hover:bg-emerald-700 text-white border-none text-xs font-semibold rounded-lg normal-case shadow-2xs gap-1.5 transition-colors cursor-pointer"
              title="Export Excel"
            >
              <FileSpreadsheet size={14} className="shrink-0" />
              <span className="hidden sm:inline">Export Excel</span>
            </button>
          )}
        </div>
      </header>

      <div
        className="datagrid-outer bg-base-100"
        style={{
          height: "calc(100vh - 300px)",
          minHeight: 520,
          position: "relative",
        }}
        onClickCapture={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest(".MuiDataGrid-columnHeader")) {
            e.stopPropagation();
          }
        }}
      >
        <DataGrid
          rows={displayRows}
          columns={columns}
          columnGroupingModel={columnGroupingModel}
          loading={loading}
          getRowId={(r) =>
            r.__isReturnSubRow ? `${r.prd_name}|${r.due_date}|__po_return__` : `${r.prd_name}|${r.due_date}`
          }
          getRowClassName={(params) => (params.row.__isReturnSubRow ? "po-return-subrow" : "")}
          sortingMode="server"
          rowHeight={43}
          getRowHeight={getRowHeight}
          resizeThrottleMs={0}
          columnHeaderHeight={36}
          columnGroupHeaderHeight={GROUP_HEADER_H}
          disableRowSelectionOnClick
          disableColumnMenu
          slotProps={{ loadingOverlay: DATA_GRID_SKELETON }}
          sortModel={sortModel}
          onSortModelChange={onSortModelChange}
          showColumnVerticalBorder
          showCellVerticalBorder
          initialState={{ pagination: { paginationModel: { pageSize: 50 } } }}
          pageSizeOptions={[25, 50, 100]}
          sx={{
            border: 0,
            borderRadius: 0,
            fontSize: 13.5,
            color: "var(--color-base-content)",
            "--DataGrid-rowBorderColor": border,
            "--DataGrid-containerBackground": headerBg,

            // เส้นคั่นแนวตั้งระหว่างคอลัมน์ (เนื้อหาข้อมูล)
            "& .MuiDataGrid-withBorderColor": { borderColor: border },

            // ── Header Styling (Solid Blue) ───────────
            "& .MuiDataGrid-columnHeaders": {
              backgroundColor: headerBg,
              borderColor: headerBorder,
              "& .MuiDataGrid-withBorderColor": {
                borderColor: headerBorder,
              },
            },
            "& .MuiDataGrid-columnHeader, & .MuiDataGrid-columnHeaderGroupCell, & .MuiDataGrid-scrollbarFiller--header, & .MuiDataGrid-columnHeaders .MuiDataGrid-filler":
              {
                backgroundColor: headerBg,
              },
            "& .MuiDataGrid-columnHeader": {
              px: 1.25,
            },
            "& .MuiDataGrid-columnHeaderTitle": {
              fontSize: 13.5,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: headerText,
            },

            // คอลัมน์ที่ไม่มีกลุ่ม: จัดข้อความให้อยู่กึ่งกลางความสูง 2 แถว พร้อมเส้นคั่นแนวตั้งยาวเต็ม
            "& .MuiDataGrid-columnHeader:not(.inv-header):not(.MuiDataGrid-columnHeader--filledGroup):not(.MuiDataGrid-columnHeader--emptyGroup)":
              {
                overflow: "visible",
                "& .MuiDataGrid-columnHeaderTitleContainer": {
                  transform: `translateY(-${GROUP_HEADER_H / 2}px)`,
                },
                "&::after": {
                  content: '""',
                  position: "absolute",
                  top: -GROUP_HEADER_H,
                  right: -1,
                  width: "1px",
                  height: GROUP_HEADER_H,
                  backgroundColor: headerBorder,
                  pointerEvents: "none",
                },
              },

            // ── Inventory Group Header ────────────────
            "& .MuiDataGrid-columnHeader.inv-group": {
              backgroundColor: invGroupBg,
              px: 0,
            },
            "& .MuiDataGrid-columnHeader.inv-group .MuiDataGrid-columnHeaderTitle":
              {
                fontWeight: 800,
                letterSpacing: "0.06em",
                color: headerText,
              },
            "& .MuiDataGrid-columnHeader.inv-group .MuiDataGrid-columnHeaderTitleContainer":
              {
                borderBottom: `1px solid ${headerBorder}`,
              },

            "& .MuiDataGrid-columnSeparator": { display: "none" },
            "& .MuiLinearProgress-root": { display: "none" },
            "& .MuiDataGrid-iconButtonContainer": { display: "none" },
            "& .MuiDataGrid-columnHeader--sortable": {
              cursor: "default",
            },

            // ── Cells / Rows (Subtle zebra + Smooth hover) ──
            "& .MuiDataGrid-cell": {
              px: 1.5,
              borderColor: border,
            },
            "& .MuiDataGrid-cell[data-field='prd_name']": {
              display: "flex",
              alignItems: "center",
              whiteSpace: "normal",
              lineHeight: "normal",
            },
            "& .MuiDataGrid-cell[data-field='status'], & .MuiDataGrid-cell[data-field='__select']":
              {
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              },
            "& .MuiDataGrid-row:nth-of-type(even)": {
              backgroundColor:
                "color-mix(in oklab, var(--color-base-content) 1.5%, transparent)",
            },
            "& .MuiDataGrid-row.po-return-subrow": {
              backgroundColor: "#f8fafc",
              "& .MuiDataGrid-cell:first-of-type": {
                boxShadow: "inset 2px 0 0 0 #cbd5e1",
              },
            },
            "& .MuiDataGrid-row:hover": {
              backgroundColor:
                "color-mix(in oklab, var(--color-primary) 5%, transparent) !important",
              transition: "background-color 140ms ease",
            },
            "& .MuiDataGrid-virtualScroller": {
              opacity: "1 !important",
              willChange: "transform",
            },
            "& .MuiDataGrid-virtualScroller--hasScrollX": {
              flex: "0 0 calc(100% - var(--DataGrid-scrollbarSize, 17px)) !important",
              height: "calc(100% - var(--DataGrid-scrollbarSize, 17px)) !important",
              maxHeight: "calc(100% - var(--DataGrid-scrollbarSize, 17px)) !important",
            },
            "& .MuiDataGrid-virtualScrollerContent": {
              paddingBottom: "4px !important",
            },
            "& .MuiDataGrid-overlayWrapper": {
              display: "none !important",
            },
            "& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within, & .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-columnHeader:focus-within":
              { outline: "none" },

            // ── Horizontal Scrollbar: วางไว้ด้านล่างข้อมูล ไม่ลอยทับแถวตาราง ──
            "& .MuiDataGrid-scrollbar--horizontal": {
              position: "absolute !important",
              bottom: "0 !important",
              left: "0 !important",
              right: "0 !important",
              zIndex: 10,
              borderTop: `1px solid ${border}`,
              backgroundColor: "color-mix(in oklab, var(--color-base-200) 65%, var(--color-base-100))",
            },
            "& .MuiDataGrid-scrollbar--horizontal.MuiDataGrid-scrollbar--hidden": {
              display: "none !important",
            },

            // ── Footer / Pagination ──────────────────
            "& .MuiDataGrid-footerContainer": {
              borderTop: `1px solid ${border}`,
              minHeight: 46,
            },
            "& .MuiTablePagination-root, & .MuiTablePagination-selectLabel, & .MuiTablePagination-displayedRows":
              {
                fontSize: 12.5,
                fontWeight: 500,
                color:
                  "color-mix(in oklab, var(--color-base-content) 70%, transparent)",
              },
            "& .MuiDataGrid-overlay": { backgroundColor: "transparent" },

            // ── Slim scrollbars without the ▲ ▼ arrow buttons ──
            // daisyUI sets the standard `scrollbar-color` on :root (inherited); Chromium then ignores
            // ::-webkit-scrollbar rules, so reset it to auto inside the grid.
            "& *": { scrollbarColor: "auto", scrollbarWidth: "auto" },
            // The pagination bar overflowed by a pixel and showed its own tiny scrollbar.
            "& .MuiTablePagination-root": { overflow: "hidden" },
            "& *::-webkit-scrollbar": { width: 7, height: 7 },
            "& *::-webkit-scrollbar-button": { display: "none", width: 0, height: 0 },
            "& *::-webkit-scrollbar-track": { backgroundColor: "transparent" },
            "& *::-webkit-scrollbar-thumb": {
              backgroundColor: "color-mix(in oklab, var(--color-base-content) 18%, transparent)",
              borderRadius: 8,
            },
            "& *::-webkit-scrollbar-thumb:hover": {
              backgroundColor: "color-mix(in oklab, var(--color-base-content) 30%, transparent)",
            },
            "& *::-webkit-scrollbar-corner": { backgroundColor: "transparent" },
          }}
        />
      </div>

      {/* Floating Bulk Action Bar when bulkMode is active */}
      {bulkMode && onBulkStockSkip && (
        <div
          role="region"
          aria-label="Bulk PO Return actions"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[110] flex flex-wrap items-center gap-2 rounded-xl border border-base-300 bg-base-100/95 backdrop-blur-sm px-3.5 py-2 shadow-xl text-xs max-w-[95vw]"
        >
          <span className="font-semibold text-base-content tabular-nums">
            {selectedRows.length > 0
              ? `${selectedRows.length} selected`
              : "Select OPR rows"}
          </span>

          {selectedSkipRows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onBulkStockSkip(selectedSkipRows, "bulk-skip");
                exitBulkMode();
              }}
              className="btn btn-xs h-7 px-3 rounded-lg btn-primary text-xs font-semibold gap-1 cursor-pointer"
            >
              <CornerUpLeft size={12} />
              <span>PO Return ({selectedSkipRows.length})</span>
            </button>
          )}

          {selectedUndoRows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onBulkStockSkip(selectedUndoRows, "bulk-undo");
                exitBulkMode();
              }}
              className="btn btn-xs h-7 px-3 rounded-lg border border-base-300 bg-base-100 hover:bg-base-200 text-xs font-semibold gap-1 cursor-pointer"
            >
              <Undo2 size={12} />
              <span>Undo ({selectedUndoRows.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={exitBulkMode}
            className="btn btn-xs btn-ghost h-7 px-2 rounded-lg text-xs text-base-content/65 hover:text-base-content gap-1 cursor-pointer"
          >
            <X size={12} />
            <span>Close</span>
          </button>
        </div>
      )}
    </section>
  );
};

export default memo(SOBalanceTable);
