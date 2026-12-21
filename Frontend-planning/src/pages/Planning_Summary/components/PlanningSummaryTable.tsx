import { memo, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DataGrid,
  GridColDef,
  GridSortModel,
} from "@mui/x-data-grid";
import {
  FileSpreadsheet,
  Info,
  AlertCircle,
  AlertTriangle,
  FastForward,
  RotateCcw,
  Calendar,
  CalendarCheck2,
} from "lucide-react";
import { useConfirm } from "@/components/ConfirmDialog";
import { useAuth } from "@/context/AuthContext";
import { DATA_GRID_SKELETON } from "@/components/skeletonConfig";
import { type PlanningSummaryRow } from "../types";
import { WipAssignModal } from "./WipAssignModal";
import { toDMY } from "../../SO_Balance/utils/soBalanceUtils";
import { assignRemovalNotice } from "../utils/skipNotice";

interface PlanningSummaryTableProps {
  rows: PlanningSummaryRow[];
  loading?: boolean;
  sortModel: GridSortModel;
  onSortModelChange: (model: GridSortModel) => void;
  onExport?: () => void;
  onSkipDue?: (row: PlanningSummaryRow) => Promise<void> | void;
  onUnskipDue?: (row: PlanningSummaryRow) => Promise<void> | void;
  onAssignWipDue?: (row: PlanningSummaryRow, targetDueDate: string) => Promise<void> | void;
  onUnassignWipDue?: (row: PlanningSummaryRow) => Promise<void> | void;
}

const num = (value: number | null | undefined, decimals = 0) =>
  value == null
    ? ""
    : Number(value).toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

// แปลง "YYYY-MM-DD HH:MI:SS" -> "DD/MM/YYYY HH:MI" สำหรับแสดงผลคอลัมน์ Scan WIP FFPC
export const formatScanWip = (value: string | null | undefined) => {
  if (!value) return "";
  const str = String(value).trim();
  if (!str) return "";
  const datePart = toDMY(str.slice(0, 10));
  const timePart = str.slice(11, 16); // HH:MI
  if (timePart && timePart !== "00:00") {
    return `${datePart} ${timePart}`;
  }
  return datePart;
};

const NumberCell = ({
  value,
  strong,
  decimals = 0,
  colorClass = "text-base-content/85",
}: {
  value: number | null | undefined;
  strong?: boolean;
  decimals?: number;
  colorClass?: string;
}) => (
  <span
    className={`tabular-nums text-[14px] ${
      !value
        ? "text-base-content/25"
        : strong
        ? "font-bold text-error"
        : colorClass
    }`}
  >
    {num(value, decimals)}
  </span>
);

// ── Status Pill ตรงตามสไตล์หน้า PO (Pill พร้อม Dot สวยงาม คมชัด) ──
const StatusPill = ({ value }: { value: string }) => {
  if (!value) return <span className="text-base-content/30">-</span>;
  const s = value.toLowerCase().trim();

  const isReady = s === "ready" || s === "ok";
  const isPlan = s.includes("plan") || s === "production plan";

  if (isReady) {
    return (
      <span className="status-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold status-pill-ready whitespace-nowrap shrink-0">
        <span className="status-dot size-2 rounded-full shrink-0" />
        <span>Ready</span>
      </span>
    );
  }

  if (isPlan) {
    return (
      <span className="status-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold status-pill-plan whitespace-nowrap shrink-0">
        <span className="status-dot size-2 rounded-full shrink-0" />
        <span>Production Plan</span>
      </span>
    );
  }

  return (
    <span className="status-pill status-pill-wip inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap shrink-0">
      <span className="status-dot size-2 rounded-full shrink-0" />
      <span>{value}</span>
    </span>
  );
};

// ── Priority Cell ──
const PriorityCell = ({ priority }: { priority: string | null | undefined }) => {
  if (!priority || priority.trim() === "") return <span className="text-base-content/25">-</span>;
  const p = priority.trim();
  const upper = p.toUpperCase();

  if (upper.includes("TOP")) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#2563eb] text-white font-bold text-[12px] tracking-wider uppercase select-all">
        {p}
      </div>
    );
  }

  if (upper.includes("URGENT") || upper === "P1") {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#dc2626] text-white font-bold text-[12px] tracking-wider uppercase select-all">
        {p}
      </div>
    );
  }

  if (upper.includes("HIGH") || upper === "P2") {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#facc15] text-black font-bold text-[12px] tracking-wider uppercase select-all">
        {p}
      </div>
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center text-base-content/75 font-medium text-[12px] tracking-wide">
      {p}
    </div>
  );
};

// ── Gate Process Badge ──
const GateBadge = ({ gate }: { gate?: string | null }) => {
  if (!gate || gate.trim() === "") return null;
  const g = gate.trim();

  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold tracking-wide uppercase bg-base-200 text-base-content/70 border border-base-300 leading-none shrink-0">
      {g}
    </span>
  );
};

// ── Clean Lot Status Badge ──
const LotStatusBadge = ({
  status,
  row,
  onOpenPendingModal,
  onOpenWipModal,
}: {
  status: string;
  row?: PlanningSummaryRow;
  onOpenPendingModal?: (row: PlanningSummaryRow) => void;
  onOpenWipModal?: (row: PlanningSummaryRow) => void;
}) => {
  if (!status || status.trim() === "") return <span className="text-base-content/25">-</span>;
  const upper = status.toUpperCase().trim();

  if (upper === "PENDING" && onOpenPendingModal && row) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenPendingModal(row);
        }}
        className="lot-badge-pending inline-flex items-center justify-center gap-1 h-[22px] px-2.5 rounded-md text-[11px] tracking-wider uppercase font-bold leading-none whitespace-nowrap shrink-0 shadow-xs hover:ring-2 hover:ring-amber-500/40 active:scale-95 transition-all cursor-pointer"
        title="Click to view Pending Details"
      >
        <span>{upper}</span>
        <Info size={11} className="opacity-70 shrink-0" />
      </button>
    );
  }

  if (upper === "WIP" && onOpenWipModal && row) {
    const isAssigned = Boolean(row.assigned_due_date);
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenWipModal(row);
        }}
        className={`inline-flex items-center justify-center h-[22px] text-[11px] leading-none whitespace-nowrap shrink-0 cursor-pointer rounded-md tracking-wider uppercase shadow-xs active:scale-95 transition-all ${
          isAssigned
            ? "gap-1.5 bg-[#2563eb] text-white px-2.5 font-bold hover:bg-[#1d4ed8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb]"
            : "lot-badge-wip gap-1 px-2.5 font-semibold hover:ring-2 hover:ring-sky-500/40"
        }`}
        title={
          isAssigned
            ? `Inserted into Due Date: ${toDMY(row.assigned_due_date)} (Click to edit or undo)`
            : "Click to assign Due Date"
        }
      >
        {isAssigned && (
          <CalendarCheck2 size={12} aria-hidden="true" className="shrink-0" />
        )}
        <span>WIP</span>
        {!isAssigned && (
          <Info size={11} className="opacity-70 shrink-0" />
        )}
      </button>
    );
  }

  let colorClass = "bg-base-200 text-base-content/70 border border-base-content/20";
  if (upper === "HOLD") colorClass = "lot-badge-hold font-bold";
  else if (upper === "PENDING") colorClass = "lot-badge-pending font-bold";
  else if (upper === "WIP") colorClass = "lot-badge-wip font-semibold";
  else if (upper === "RUN") colorClass = "lot-badge-run font-semibold";
  else if (upper === "WAIT") colorClass = "lot-badge-wait font-semibold";

  return (
    <span
      className={`inline-flex items-center justify-center h-[22px] px-2.5 rounded-md text-[11px] tracking-wider uppercase leading-none whitespace-nowrap shrink-0 shadow-xs ${colorClass}`}
    >
      {upper}
    </span>
  );
};

const border = "color-mix(in oklab, var(--color-base-content) 9%, transparent)";
// หัวคอลัมน์: สีน้ำเงินทึบ ตัวหนังสือสีขาวทั้งตาราง
const headerBg = "#2563eb";
const headerText = "#ffffff";
const headerBorder = "rgba(255, 255, 255, 0.2)";

const PlanningSummaryTable = memo(
  ({
    rows,
    loading = false,
    sortModel,
    onSortModelChange,
    onExport,
    onSkipDue,
    onUnskipDue,
    onAssignWipDue,
    onUnassignWipDue,
  }: PlanningSummaryTableProps) => {
    const confirm = useConfirm();
    const { requirePlanner } = useAuth();
    const [selectedWipRow, setSelectedWipRow] = useState<PlanningSummaryRow | null>(null);
    const [activeSkipNote, setActiveSkipNote] = useState<{
      row: PlanningSummaryRow;
      top: number;
      left: number;
    } | null>(null);
    const skipNoteRef = useRef<HTMLDivElement | null>(null);
    const skipNoteAnchorRef = useRef<HTMLElement | null>(null);

    useEffect(() => {
      if (!activeSkipNote) return;
      const handleOutside = (e: MouseEvent) => {
        const target = e.target as Node;
        if (
          skipNoteRef.current?.contains(target) ||
          skipNoteAnchorRef.current?.contains(target)
        ) {
          return;
        }
        setActiveSkipNote(null);
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") setActiveSkipNote(null);
      };
      const handleScroll = () => setActiveSkipNote(null);

      document.addEventListener("mousedown", handleOutside);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("scroll", handleScroll, true);
      return () => {
        document.removeEventListener("mousedown", handleOutside);
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("scroll", handleScroll, true);
      };
    }, [activeSkipNote]);

    const handleToggleSkipNote = useCallback(
      (row: PlanningSummaryRow, buttonEl: HTMLElement) => {
        if (activeSkipNote && activeSkipNote.row.id === row.id) {
          setActiveSkipNote(null);
          return;
        }
        const rect = buttonEl.getBoundingClientRect();
        skipNoteAnchorRef.current = buttonEl;
        setActiveSkipNote({
          row,
          top: rect.bottom + 6,
          left: Math.min(Math.max(8, rect.left), window.innerWidth - 248),
        });
      },
      [activeSkipNote]
    );

    const handleOpenWipModal = useCallback((row: PlanningSummaryRow) => {
      setSelectedWipRow(row);
    }, []);

    const handleCloseWipModal = useCallback(() => {
      setSelectedWipRow(null);
    }, []);

    const handleAssignWip = useCallback(
      async (row: PlanningSummaryRow, targetDueDate: string) => {
        const isAuthorized = await requirePlanner();
        if (!isAuthorized) return;
        if (onAssignWipDue) {
          await onAssignWipDue(row, targetDueDate);
        }
      },
      [requirePlanner, onAssignWipDue]
    );

    const handleUnassignWip = useCallback(
      async (row: PlanningSummaryRow) => {
        const isAuthorized = await requirePlanner();
        if (!isAuthorized) return;
        if (onUnassignWipDue) {
          await onUnassignWipDue(row);
        }
      },
      [requirePlanner, onUnassignWipDue]
    );

    const gridContainerRef = useRef<HTMLDivElement>(null);
    const dockedScrollbarRef = useRef<HTMLDivElement>(null);
    const dockedScrollContentRef = useRef<HTMLDivElement>(null);

    const handleDockedScroll = useCallback(() => {
      const scrollbar = dockedScrollbarRef.current;
      const native = gridContainerRef.current?.querySelector<HTMLElement>(
        ".MuiDataGrid-scrollbar--horizontal"
      );
      if (scrollbar && scrollbar.clientWidth > 0 && native && Math.abs(native.scrollLeft - scrollbar.scrollLeft) > 0.5) {
        native.scrollLeft = scrollbar.scrollLeft;
      }
    }, []);

    useLayoutEffect(() => {
      const container = gridContainerRef.current;
      const scrollbar = dockedScrollbarRef.current;
      const content = dockedScrollContentRef.current;
      if (!container || !scrollbar || !content) return;
      let frame = 0;
      let observedContent: Element | null = null;

      const updateScrollbar = () => {
        frame = 0;
        const native = container.querySelector<HTMLElement>(".MuiDataGrid-scrollbar--horizontal");
        const headers = container.querySelector<HTMLElement>(".MuiDataGrid-columnHeaders");
        if (!native || !headers) {
          scrollbar.style.display = "none";
          return;
        }

        if (observedContent !== native.firstElementChild) {
          if (observedContent) resizeObserver.unobserve(observedContent);
          observedContent = native.firstElementChild;
          if (observedContent) resizeObserver.observe(observedContent);
        }

        const rect = native.getBoundingClientRect();
        const viewport = window.visualViewport;
        const viewportBottom = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 1;
        const hasOverflow = native.scrollWidth > native.clientWidth;
        const shouldDock = hasOverflow && rect.bottom > viewportBottom &&
          headers.getBoundingClientRect().bottom < viewportBottom - 24;
        scrollbar.style.display = shouldDock ? "block" : "none";
        if (!shouldDock) return;

        // Match the native scrollbar's range; MUI continues to synchronize the grid.
        scrollbar.style.left = `${rect.left}px`;
        scrollbar.style.top = `${viewportBottom - Math.max(native.offsetHeight, 17)}px`;
        scrollbar.style.width = `${native.clientWidth}px`;
        scrollbar.style.height = `${Math.max(native.offsetHeight, 17)}px`;
        content.style.width = `${native.scrollWidth}px`;
        if (Math.abs(scrollbar.scrollLeft - native.scrollLeft) > 0.5) {
          scrollbar.scrollLeft = native.scrollLeft;
        }
      };

      const scheduleUpdate = (event?: Event) => {
        if (event?.target === scrollbar) return;
        if (!frame) frame = window.requestAnimationFrame(updateScrollbar);
      };
      const resizeObserver = new ResizeObserver(() => scheduleUpdate());
      const mutationObserver = new MutationObserver(() => scheduleUpdate());
      resizeObserver.observe(container);
      if (container.parentElement) resizeObserver.observe(container.parentElement);
      mutationObserver.observe(container, { childList: true, subtree: true });
      window.addEventListener("resize", scheduleUpdate);
      window.addEventListener("scroll", scheduleUpdate, true);
      window.visualViewport?.addEventListener("resize", scheduleUpdate);
      window.visualViewport?.addEventListener("scroll", scheduleUpdate);
      updateScrollbar();

      return () => {
        resizeObserver.disconnect();
        mutationObserver.disconnect();
        window.removeEventListener("resize", scheduleUpdate);
        window.removeEventListener("scroll", scheduleUpdate, true);
        window.visualViewport?.removeEventListener("resize", scheduleUpdate);
        window.visualViewport?.removeEventListener("scroll", scheduleUpdate);
        if (frame) window.cancelAnimationFrame(frame);
      };
    }, []);

    const handleOpenPendingModal = useCallback(
      async (row: PlanningSummaryRow) => {
        let requestedUndo = false;
        const effectiveLotNo = row.lot_no || row.skipped_lot_no || "";
        const isWaitingSkippedLot = !row.lot_no && Boolean(row.skipped_lot_no);
        const effectiveProcDisp = row.proc_disp || row.skipped_lot_proc_disp || "";
        const effectiveGateName = row.gate_name || row.skipped_lot_gate_name || "";
        const effectivePendingReason =
          row.pending_reason || row.skipped_pending_reason || "";
        const effectiveLotProblem =
          row.lot_problem || row.skipped_lot_problem || "";

        const shouldSkip = await confirm({
          variant: "info",
          size: "md",
          title: "Pending Details",
          description: (
            <div className="flex flex-col gap-3 pt-1 text-sm">
              <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl border border-base-300 text-xs">
                <span className="font-semibold text-base-content">
                  Product: <span className="font-bold text-primary">{row.prd_name}</span>
                </span>
                <span className="text-base-content/40">•</span>
                <span className="font-semibold text-base-content">
                  Lot No: <span className="font-mono font-bold">{effectiveLotNo || "-"}</span>
                </span>
                {(effectiveProcDisp || effectiveGateName) && (
                  <>
                    <span className="text-base-content/40">•</span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-base-content">
                      <span>Process:</span>
                      {effectiveProcDisp && (
                        <span className="font-bold">{effectiveProcDisp}</span>
                      )}
                      <GateBadge gate={effectiveGateName} />
                    </span>
                  </>
                )}
                {row.due_date && (
                  <>
                    <span className="text-base-content/40">•</span>
                    <span className="font-semibold text-base-content">
                      Due Date: <span className="font-bold tabular-nums">{toDMY(row.due_date)}</span>
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-col gap-1.5 p-3 rounded-xl border border-amber-500/40">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
                  <AlertCircle size={14} />
                  <span>Pending Reason</span>
                </div>
                <p className="text-[13px] text-base-content/90 font-medium whitespace-pre-wrap leading-relaxed">
                  {effectivePendingReason && effectivePendingReason.trim() !== ""
                    ? effectivePendingReason
                    : "No pending reason specified"}
                </p>
              </div>

              {effectiveLotProblem && effectiveLotProblem.trim() !== "" && (
                <div className="flex flex-col gap-1.5 p-3 rounded-xl bg-rose-500/10 border border-rose-500/40">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-rose-700 dark:text-rose-400 uppercase tracking-wider">
                    <AlertTriangle size={14} />
                    <span>Lot Problem</span>
                  </div>
                  <p className="text-[13px] text-base-content/90 font-medium whitespace-pre-wrap leading-relaxed">
                    {effectiveLotProblem}
                  </p>
                </div>
              )}

              {row.skipped_due_date && (
                <div className="flex items-center gap-1.5 px-1 pt-0.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                  <FastForward size={14} className="shrink-0" />
                  <span>
                    Skipped from Due Date:{" "}
                    <span className="font-bold tabular-nums">
                      {toDMY(row.skipped_due_date)}
                    </span>
                    {isWaitingSkippedLot && (
                      <span className="ml-1.5 text-rose-600 dark:text-rose-400">
                        (Waiting for next Due Date)
                      </span>
                    )}
                  </span>
                </div>
              )}
            </div>
          ),
          leftAction:
            (row.skipped_due_date || isWaitingSkippedLot) &&
            effectiveLotNo &&
            onUnskipDue ? (
              <button
                type="button"
                onClick={() => {
                  requestedUndo = true;
                  window.dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Escape" })
                  );
                }}
                className="btn btn-sm !bg-amber-500 hover:!bg-amber-600 !border-amber-500 !text-white rounded-full px-4 font-semibold gap-1.5 shadow-xs"
              >
                <RotateCcw size={13} />
                <span>Undo Skip</span>
              </button>
            ) : undefined,
          cancelText: "Close",
          confirmText: isWaitingSkippedLot ? "Close" : "Skip Due",
          hideCancel: isWaitingSkippedLot,
        });

        if (requestedUndo && onUnskipDue && effectiveLotNo) {
          const isAuthorized = await requirePlanner();
          if (!isAuthorized) return;

          await new Promise((r) => setTimeout(r, 160));
          const isUndoConfirmed = await confirm({
            variant: "save",
            size: "sm",
            title: "Confirm Undo Skip?",
            description: (
              <div className="flex flex-col gap-2.5 pt-1 text-sm">
                <p className="text-base-content/70 text-[13px]">
                  Restore this lot back to its original Due Date queue?
                </p>
                <div className="flex flex-col gap-1.5 p-3 rounded-xl border border-base-300 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base-content/60 font-medium">Product</span>
                    <span className="font-bold text-primary">{row.prd_name}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base-content/60 font-medium">Lot No</span>
                    <span className="font-mono font-bold text-[15px] text-base-content">{effectiveLotNo}</span>
                  </div>
                  {row.skipped_due_date && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base-content/60 font-medium">Restore To</span>
                      <span className="font-bold text-[14px] text-base-content tabular-nums">
                        {toDMY(row.skipped_due_date)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ),
            cancelText: "Cancel",
            confirmText: "Confirm",
            hideCancel: false,
          });

          if (isUndoConfirmed) {
            await onUnskipDue({ ...row, lot_no: effectiveLotNo });
          }
          return;
        }

        if (shouldSkip && !isWaitingSkippedLot && onSkipDue) {
          const isAuthorized = await requirePlanner();
          if (!isAuthorized) return;

          await new Promise((r) => setTimeout(r, 160));
          const assignNotice = assignRemovalNotice(row.assigned_due_date);
          const isConfirmed = await confirm({
            variant: "save",
            size: "sm",
            title: "Confirm Skip Due?",
            description: (
              <div className="flex flex-col gap-2.5 pt-1 text-sm">
                <p className="text-base-content/70 text-[13px]">
                  Move this pending lot to the next nearest Due Date?
                </p>
                <div className="flex flex-col gap-1.5 p-3 rounded-xl border border-base-300 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base-content/60 font-medium">Product</span>
                    <span className="font-bold text-primary">{row.prd_name}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base-content/60 font-medium">Lot No</span>
                    <span className="font-mono font-bold text-[15px] text-base-content">{row.lot_no}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base-content/60 font-medium">Skip Due Date</span>
                    <span className="font-bold text-[14px] text-base-content tabular-nums">
                      {toDMY(row.due_date)}
                    </span>
                  </div>
                </div>
                {assignNotice && (
                  <p className="text-warning text-[13px] font-medium">{assignNotice}</p>
                )}
              </div>
            ),
            cancelText: "Cancel",
            confirmText: "Confirm",
            hideCancel: false,
          });

          if (isConfirmed) {
            await onSkipDue(row);
          }
        }
      },
      [confirm, onSkipDue, onUnskipDue, requirePlanner]
    );

    const columns: GridColDef<PlanningSummaryRow>[] = useMemo(
      () => [
        // ── Plan Overview ─────────────────────────
        {
          field: "prd_name",
          headerName: "Product",
          headerAlign: "center",
          minWidth: 170,
          flex: 1.2,
          renderCell: ({ value }) => (
            <span className="font-semibold text-base-content text-[14px] truncate">
              {value}
            </span>
          ),
        },
        {
          field: "due_date",
          headerName: "Due Date",
          headerAlign: "center",
          align: "center",
          minWidth: 120,
          flex: 0.9,
          renderCell: ({ value }) => (
            <span className="font-medium tabular-nums text-base-content text-[14px] whitespace-nowrap">
              {toDMY(value)}
            </span>
          ),
        },
        {
          field: "ship_to_p1",
          headerName: "Target Ship P1",
          headerAlign: "center",
          align: "center",
          minWidth: 140,
          flex: 0.9,
          renderCell: ({ value }) =>
            value ? (
              <span className="font-medium tabular-nums text-[#0D47A1] dark:text-[#60a5fa] text-[14px] whitespace-nowrap">
                {toDMY(value)}
              </span>
            ) : (
              <span className="text-base-content/25">-</span>
            ),
        },
        {
          field: "priority",
          headerName: "Priority",
          headerAlign: "center",
          align: "center",
          minWidth: 110,
          flex: 0.8,
          renderCell: ({ value }) => <PriorityCell priority={value} />,
        },
        {
          field: "day_left",
          headerName: "Day Left",
          headerAlign: "center",
          align: "center",
          type: "number",
          minWidth: 105,
          flex: 0.8,
          renderCell: ({ value }) => {
            if (value === null || value === undefined || value === "") {
              return <span className="text-base-content/25">-</span>;
            }
            const days = Number(value);
            const isNegative = days < 0;
            return (
              <span
                className={`tabular-nums text-[14px] ${
                  isNegative
                    ? "font-bold text-red-600 dark:text-red-400"
                    : "font-medium text-base-content/85"
                }`}
              >
                {num(days)}
              </span>
            );
          },
        },
        {
          field: "status",
          headerName: "Status",
          headerAlign: "center",
          align: "center",
          minWidth: 170,
          flex: 1.1,
          renderCell: ({ value }) => <StatusPill value={value} />,
        },

        // ── Group 1: Demand & Balance ────────────
        {
          field: "cal_net_required",
          headerName: "Net Required",
          headerAlign: "center",
          align: "center",
          type: "number",
          minWidth: 130,
          flex: 1,
          renderCell: ({ value }) => <NumberCell value={value} strong />,
        },

        // ── Group 2: WIP & Lot Tracking ──────────
        {
          field: "lot_no",
          headerName: "Lot No",
          headerAlign: "center",
          align: "center",
          minWidth: 160,
          flex: 1.1,
          renderCell: ({ row, value }) =>
            !value && row.skipped_lot_no ? (
              <div className="inline-flex items-center justify-center gap-1.5 max-w-full">
                <span className="font-mono font-bold text-[15px] text-base-content tracking-wide select-all truncate">
                  {row.skipped_lot_no}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleSkipNote(row, e.currentTarget);
                  }}
                  title="Waiting for next Due Date (click to view note)"
                  aria-label={`Skipped Lot ${row.skipped_lot_no} waiting for next Due Date`}
                  className="inline-flex items-center justify-center w-[21px] h-[21px] rounded-md border bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-100 dark:bg-rose-500/15 dark:border-rose-500/35 dark:text-rose-400 dark:hover:bg-rose-500/25 transition-colors cursor-pointer shrink-0"
                >
                  <AlertCircle size={12} />
                </button>
              </div>
            ) : (
              <span className="font-mono font-bold text-[15px] text-base-content tracking-wide select-all">
                {value || "-"}
              </span>
            ),
        },
        {
          field: "net_wip_qty",
          headerName: "Net WIP",
          headerAlign: "center",
          align: "center",
          type: "number",
          minWidth: 120,
          flex: 0.9,
          renderCell: ({ row, value }) =>
            value == null && row.skipped_lot_net_wip_qty != null ? (
              <NumberCell
                value={row.skipped_lot_net_wip_qty}
                colorClass="text-amber-600/85 dark:text-amber-400/85 font-semibold"
              />
            ) : (
              <NumberCell
                value={value}
                colorClass="text-emerald-600 dark:text-emerald-400 font-semibold"
              />
            ),
        },
        {
          field: "proc_disp",
          headerName: "Process ",
          headerAlign: "center",
          minWidth: 195,
          flex: 1.2,
          renderCell: ({ row, value }) => {
            const proc = value
              ? String(value).trim()
              : row.skipped_lot_proc_disp
              ? String(row.skipped_lot_proc_disp).trim()
              : "";
            const gate = row.gate_name
              ? String(row.gate_name).trim()
              : row.skipped_lot_gate_name
              ? String(row.skipped_lot_gate_name).trim()
              : "";
            if (!proc && !gate) {
              return <span className="text-base-content/25">-</span>;
            }
            return (
              <div className="flex items-center gap-1.5 h-full overflow-hidden">
                <span className="font-semibold text-[13.5px] text-base-content w-[52px] shrink-0 truncate">
                  {proc || "-"}
                </span>
                <GateBadge gate={gate} />
              </div>
            );
          },
        },
        {
          field: "scan_in",
          headerName: "Scan WIP FFPC",
          headerAlign: "center",
          align: "center",
          minWidth: 160,
          flex: 1,
          renderCell: ({ value }) =>
            value ? (
              <span className="font-medium tabular-nums text-base-content/85 text-[13.5px] whitespace-nowrap">
                {formatScanWip(value)}
              </span>
            ) : (
              <span className="text-base-content/25">-</span>
            ),
        },
        {
          field: "lot_status",
          headerName: "Lot Status",
          headerAlign: "center",
          align: "center",
          minWidth: 130,
          flex: 0.9,
          renderCell: ({ row, value }) => (
            <LotStatusBadge
              status={value || row.skipped_lot_status || ""}
              row={row}
              onOpenPendingModal={handleOpenPendingModal}
              onOpenWipModal={handleOpenWipModal}
            />
          ),
        },
      ],
      [handleOpenPendingModal, handleOpenWipModal, handleToggleSkipNote]
    );

    return (
      <div className="rounded-2xl border border-base-content/9 bg-base-100 shadow-[0_2px_8px_rgba(0,0,0,0.04)] overflow-hidden">
        {/* Table Top Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-base-content/9 bg-base-100">
          <div className="flex items-center gap-2.5">
            <h2 className="font-bold text-base-content tracking-wide text-sm">
              PLANNING SUMMARY
            </h2>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="badge badge-sm badge-ghost font-semibold text-xs text-base-content/70 tabular-nums">
              {rows.length.toLocaleString("en-US")} rows
            </span>
            {onExport && (
              <button
                type="button"
                className="btn btn-sm bg-emerald-600 hover:bg-emerald-700 text-white border-none rounded-lg text-[13px] gap-1.5 font-medium shadow-xs transition-colors cursor-pointer"
                onClick={onExport}
              >
                <FileSpreadsheet size={15} />
                Export Excel
              </button>
            )}
          </div>
        </div>

        {/* Escape DataGrid's transformed clipping container for viewport docking. */}
        {createPortal(
          <div
            ref={dockedScrollbarRef}
            role="region"
            aria-label="Planning Summary horizontal scroll"
            tabIndex={0}
            onScroll={handleDockedScroll}
            style={{
              display: "none",
              position: "fixed",
              overflowX: "scroll",
              overflowY: "hidden",
              boxSizing: "content-box",
              zIndex: 40,
              borderTop: `1px solid ${border}`,
              backgroundColor: "var(--color-base-100)",
            }}
          >
            <div ref={dockedScrollContentRef} style={{ height: 1 }} />
          </div>,
          document.body
        )}

        {/* DataGrid Container */}
        <div
          ref={gridContainerRef}
          className="datagrid-outer"
          style={{
            height: "calc(100vh - 260px)",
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
            rows={rows}
            columns={columns}
            // Skeleton rows only on the first load; refreshes keep the old rows on screen
            loading={loading && rows.length === 0}
            slotProps={{ loadingOverlay: DATA_GRID_SKELETON }}
            getRowId={(r) => r.id}
            getRowClassName={({ row }) =>
              row.skipped_due_date ? "skipped-due-row" : ""
            }
            rowHeight={44}
            resizeThrottleMs={0}
            columnHeaderHeight={40}
            disableRowSelectionOnClick
            disableColumnMenu
            showColumnVerticalBorder
            showCellVerticalBorder
            sortModel={sortModel}
            onSortModelChange={onSortModelChange}
            initialState={{
              pagination: { paginationModel: { pageSize: 50 } },
            }}
            pageSizeOptions={[25, 50, 100, 200]}
            sx={{
              border: 0,
              borderRadius: 0,
              fontSize: 14,
              color: "var(--color-base-content)",
              "--DataGrid-rowBorderColor": border,
              "--DataGrid-containerBackground": headerBg,

              // Borders & Sort Arrows Removal (เหมือนหน้า PO)
              "& .MuiDataGrid-withBorderColor": { borderColor: border },

              // ── Header Styling (Solid Blue) ──
              "& .MuiDataGrid-columnHeaders": {
                backgroundColor: headerBg,
                borderBottom: `1px solid ${headerBorder}`,
                "& .MuiDataGrid-withBorderColor": {
                  borderColor: headerBorder,
                },
              },
              "& .MuiDataGrid-columnHeader, & .MuiDataGrid-scrollbarFiller--header, & .MuiDataGrid-columnHeaders .MuiDataGrid-filler":
                {
                  backgroundColor: headerBg,
                },
              "& .MuiDataGrid-columnHeader": {
                px: 2,
                borderRight: `1px solid ${headerBorder} !important`,
              },
              "& .MuiDataGrid-columnHeaderTitle": {
                fontSize: 12.5,
                fontWeight: 700,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                color: headerText,
              },

              "& .MuiDataGrid-columnSeparator": { display: "none" },
              "& .MuiLinearProgress-root": { display: "none" },
              "& .MuiDataGrid-iconButtonContainer": { display: "none" },
              "& .MuiDataGrid-columnHeader--sortable": {
                cursor: "default",
              },

              // ── Cells / Rows ──
              "& .MuiDataGrid-cell": {
                px: 2,
                borderColor: border,
              },
              "& .MuiDataGrid-cell[data-field='status']": {
                px: 1,
                overflow: "visible",
                textOverflow: "clip",
              },
              "& .MuiDataGrid-cell[data-field='lot_status']": {
                justifyContent: "center",
                display: "flex",
                alignItems: "center",
              },
              "& .MuiDataGrid-cell[data-field='priority']": {
                p: "0 !important",
                display: "flex",
                alignItems: "stretch",
                justifyContent: "stretch",
              },
              "& .MuiDataGrid-row:hover": {
                backgroundColor:
                  "color-mix(in oklab, var(--color-base-content) 3.5%, transparent)",
              },
              "& .MuiDataGrid-row.skipped-due-row": {
                backgroundColor: "color-mix(in oklab, #f59e0b 14%, transparent)",
              },
              "& .MuiDataGrid-row.skipped-due-row:hover": {
                backgroundColor: "color-mix(in oklab, #f59e0b 22%, transparent)",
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
              "& .MuiDataGrid-overlay": {
                backgroundColor: "transparent",
              },
              "& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within, & .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-columnHeader:focus-within":
                { outline: "none" },

              // Keep the original scrollbar and pagination at the bottom of the grid.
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

              // ── Footer / Pagination ──
              "& .MuiDataGrid-footerContainer": {
                borderTop: `1px solid ${border}`,
                minHeight: 46,
              },
              "& .MuiTablePagination-root, & .MuiTablePagination-selectLabel, & .MuiTablePagination-displayedRows":
                {
                  fontSize: 13,
                  color:
                    "color-mix(in oklab, var(--color-base-content) 70%, transparent)",
                },
            }}
          />
        </div>
        {activeSkipNote &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              ref={skipNoteRef}
              onClick={(e) => e.stopPropagation()}
              style={{ top: activeSkipNote.top, left: activeSkipNote.left }}
              className="planning-summary-gate fixed z-[140] w-[236px] rounded-xl bg-base-100 border border-base-300 shadow-xl p-2.5 text-xs text-base-content tabular-nums space-y-1.5"
            >
              <div className="font-bold text-base-content border-b border-base-200 pb-1 flex items-center justify-between gap-2">
                <span className="min-w-0 break-all font-mono">
                  {activeSkipNote.row.skipped_lot_no}
                </span>
                <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400">
                  Skipped
                </span>
              </div>
              <div className="text-[11.5px] font-semibold leading-snug text-rose-700 dark:text-rose-400">
                Waiting for next Due Date
              </div>
              {activeSkipNote.row.skipped_due_date && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-base-content/55">Skipped from:</span>
                  <span className="font-semibold text-base-content">
                    {toDMY(activeSkipNote.row.skipped_due_date)}
                  </span>
                </div>
              )}
              <div className="text-[11px] leading-snug text-base-content/65">
                No next Due Date available yet. Click the PENDING badge to Undo Skip.
              </div>
            </div>,
            document.body
          )}
        <WipAssignModal
          isOpen={Boolean(selectedWipRow)}
          row={selectedWipRow}
          allRows={rows}
          onClose={handleCloseWipModal}
          onAssign={handleAssignWip}
          onUnassign={handleUnassignWip}
        />
      </div>
    );
  }
);

PlanningSummaryTable.displayName = "PlanningSummaryTable";

export default PlanningSummaryTable;
