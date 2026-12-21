import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import toast from "react-hot-toast";
import { CornerUpLeft, Info, Loader2, Undo2, X } from "lucide-react";
import {
  SO_BALANCE_STOCK_SKIP_API,
  SO_BALANCE_STOCK_SKIP_BULK_API,
  SO_BALANCE_STOCK_SKIP_BULK_UNDO_API,
  SO_BALANCE_STOCK_SKIP_CHECK_API,
} from "../hooks/api";
import type { PlanningRow } from "../types";
import { estimateSkipWaterfallImpact, toDMY } from "../utils/soBalanceUtils";

export type StockSkipMode = "skip" | "edit" | "undo" | "bulk-skip" | "bulk-undo";

interface StockSkipModalProps {
  row: PlanningRow | null;
  bulkRows?: PlanningRow[];
  allRows?: PlanningRow[];
  mode: StockSkipMode;
  onClose: () => void;
  /** Called after the backend saved the PO Return, Edit, or Undo */
  onDone: () => void;
}

const REASON_MAX = 500;

interface ApiError {
  code?: string;
  message?: string;
  data?: { lots?: string[] };
}

interface PreCheckResult {
  canSkip: boolean;
  code: string;
  message: string | null;
  assignedLots: string[];
}

const fmt = (n: number | null | undefined) => Number(n || 0).toLocaleString("en-US");

const StockSkipModal = ({
  row,
  bulkRows = [],
  allRows = [],
  mode,
  onClose,
  onDone,
}: StockSkipModalProps) => {
  const isBulk = mode === "bulk-skip" || mode === "bulk-undo";
  const isOpen = isBulk ? bulkRows.length > 0 : Boolean(row);

  const [activeMode, setActiveMode] = useState<StockSkipMode>(mode);
  const [reason, setReason] = useState("");
  // The "reason required" error shows once the field was left empty (blur)
  const [reasonTouched, setReasonTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preCheck, setPreCheck] = useState<PreCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assignedLots, setAssignedLots] = useState<string[]>([]);

  useEffect(() => {
    setActiveMode(mode);
  }, [mode, row, bulkRows.length]);

  useEffect(() => {
    if (!isOpen) return;
    setReason(mode === "edit" && row?.stock_skip_reason ? row.stock_skip_reason : "");
    setReasonTouched(false);
    setError(null);
    setAssignedLots([]);
    setPreCheck(null);
  }, [isOpen, row, mode]);

  // Silent pre-check so ASSIGNED_LOTS errors appear immediately before typing
  useEffect(() => {
    if (!isOpen || activeMode !== "skip" || !row) return;
    let active = true;
    const controller = new AbortController();
    axios
      .get<{ status: string; data: PreCheckResult }>(SO_BALANCE_STOCK_SKIP_CHECK_API, {
        params: { prd_name: row.prd_name, due_date: row.due_date, _t: Date.now() },
        signal: controller.signal,
      })
      .then((res) => {
        if (!active) return;
        const result = res.data?.data;
        if (result && !result.canSkip) {
          setPreCheck(result);
          setError(result.message || "This due date cannot be marked PO Return.");
          if (result.assignedLots?.length > 0) {
            setAssignedLots(result.assignedLots);
          }
        }
      })
      .catch(() => {
        // Fallback: POST /stock_skip still validates server-side
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isOpen, activeMode, row]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, saving, onClose]);

  const impact = useMemo(() => {
    if (!row || activeMode !== "skip") return null;
    return estimateSkipWaterfallImpact(allRows, row);
  }, [allRows, row, activeMode]);

  if (typeof document === "undefined" || !isOpen) return null;

  const needsReason = activeMode === "skip" || activeMode === "edit" || activeMode === "bulk-skip";
  const trimmed = reason.trim();
  const isBlocked = activeMode === "skip" && preCheck !== null && !preCheck.canSkip;
  const canSubmit =
    !saving &&
    !isBlocked &&
    (!needsReason || (trimmed.length > 0 && trimmed.length <= REASON_MAX)) &&
    (activeMode !== "edit" || trimmed !== (row?.stock_skip_reason ?? "").trim());
  const reasonError = needsReason && reasonTouched && trimmed.length === 0 ? "Please enter a reason." : null;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    setAssignedLots([]);
    try {
      if (activeMode === "skip" && row) {
        const res = await axios.post(SO_BALANCE_STOCK_SKIP_API, {
          prd_name: row.prd_name,
          due_date: row.due_date,
          reason: trimmed,
        });
        const recalc = Boolean(res.data?.data?.recalculated);
        toast.success(
          recalc
            ? `PO Return ${row.prd_name} ${toDMY(row.due_date)} — recalculated.`
            : `PO Return ${row.prd_name} ${toDMY(row.due_date)} — applies on the next run.`,
        );
      } else if (activeMode === "edit" && row) {
        await axios.put(SO_BALANCE_STOCK_SKIP_API, {
          prd_name: row.prd_name,
          due_date: row.due_date,
          reason: trimmed,
        });
        toast.success("PO Return reason updated.");
      } else if (activeMode === "undo" && row) {
        const res = await axios.delete(SO_BALANCE_STOCK_SKIP_API, {
          data: { prd_name: row.prd_name, due_date: row.due_date },
        });
        const recalc = Boolean(res.data?.data?.recalculated);
        toast.success(
          recalc
            ? `Undo PO Return ${row.prd_name} ${toDMY(row.due_date)} — recalculated.`
            : `Undo PO Return ${row.prd_name} ${toDMY(row.due_date)} — applies on the next run.`,
        );
      } else if (activeMode === "bulk-skip") {
        const res = await axios.post(SO_BALANCE_STOCK_SKIP_BULK_API, {
          items: bulkRows.map((r) => ({ prd_name: r.prd_name, due_date: r.due_date })),
          reason: trimmed,
        });
        const count = res.data?.data?.count ?? bulkRows.length;
        const recalc = Boolean(res.data?.data?.recalculated);
        toast.success(
          recalc
            ? `PO Return set for ${count} due date(s) — recalculated.`
            : `PO Return set for ${count} due date(s) — applies on the next run.`,
        );
      } else if (activeMode === "bulk-undo") {
        const res = await axios.post(SO_BALANCE_STOCK_SKIP_BULK_UNDO_API, {
          items: bulkRows.map((r) => ({ prd_name: r.prd_name, due_date: r.due_date })),
        });
        const count = res.data?.data?.count ?? bulkRows.length;
        const recalc = Boolean(res.data?.data?.recalculated);
        toast.success(
          recalc
            ? `Restored ${count} due date(s) — recalculated.`
            : `Restored ${count} due date(s) — applies on the next run.`,
        );
      }
      onDone();
      onClose();
    } catch (err) {
      const body: ApiError | undefined = axios.isAxiosError(err) ? err.response?.data : undefined;
      if (body?.code === "ASSIGNED_LOTS") setAssignedLots(body.data?.lots ?? []);
      setError(body?.message || "Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const titleText =
    activeMode === "skip"
      ? "PO Return"
      : activeMode === "edit"
      ? "PO Return Reason"
      : activeMode === "undo"
      ? "Undo PO Return"
      : activeMode === "bulk-skip"
      ? `PO Return (${bulkRows.length})`
      : `Undo PO Return (${bulkRows.length})`;

  const bulkTotalPcs = bulkRows.reduce((sum, r) => sum + (Number(r.po_bal) || 0), 0);
  const firstImpact = impact?.affectedDueDates[0];

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/35"
      onClick={() => !saving && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
        className="relative flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-base-300">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-base-200 text-base-content/70 border border-base-300">
              {activeMode === "undo" || activeMode === "bulk-undo" ? (
                <Undo2 size={16} />
              ) : (
                <CornerUpLeft size={16} />
              )}
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-base-content">{titleText}</h2>
              {isBulk ? (
                <p className="truncate text-xs text-base-content/60 tabular-nums">
                  {bulkRows.length} due dates · Total {fmt(bulkTotalPcs)} pcs
                </p>
              ) : row ? (
                <p className="truncate text-xs text-base-content/60 tabular-nums">
                  {row.prd_name} · Due {toDMY(row.due_date)} · {fmt(row.po_bal)} pcs
                </p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="btn btn-ghost btn-xs btn-square h-7 w-7 rounded-lg"
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-3 px-5 py-4 text-sm max-h-[75vh] overflow-y-auto">
          {(activeMode === "skip" || activeMode === "bulk-skip") && !isBlocked && (
            <div className="flex gap-2 rounded-xl border border-base-300 bg-base-200/50 p-3 text-xs text-base-content/75 leading-relaxed">
              <Info size={14} className="mt-0.5 shrink-0 text-primary" />
              <div className="flex flex-col gap-1">
                <span>
                  This due date will <strong>not consume stock</strong> and{" "}
                  <strong>Net Required = 0</strong>.
                </span>
                {firstImpact && (
                  <span className="text-base-content/65 tabular-nums">
                    {fmt(impact?.freedStock)} pcs stock will flow to Due {toDMY(firstImpact.due_date)} (Net Req {fmt(firstImpact.beforeNetReq)} → {fmt(firstImpact.afterNetReq)} pcs).
                  </span>
                )}
              </div>
            </div>
          )}

          {isBulk && (
            <div className="rounded-xl border border-base-300 bg-base-200/40 px-3 py-2 max-h-36 overflow-y-auto divide-y divide-base-200 text-xs">
              {bulkRows.map((item) => (
                <div
                  key={`${item.prd_name}|${item.due_date}`}
                  className="flex items-center justify-between gap-2 py-1.5"
                >
                  <span className="truncate font-semibold text-base-content">
                    {item.prd_name} ·{" "}
                    <span className="font-normal text-base-content/65 tabular-nums">
                      {toDMY(item.due_date)}
                    </span>
                  </span>
                  <span className="tabular-nums text-base-content/75 shrink-0">
                    {fmt(item.po_bal)} pcs
                  </span>
                </div>
              ))}
            </div>
          )}

          {(activeMode === "edit" || activeMode === "undo") && row && (
            <div className="rounded-xl border border-base-300 bg-base-200/50 p-3 text-xs text-base-content/75">
              <div>
                Marked PO Return by{" "}
                <strong>{row.stock_skipped_by_name || row.stock_skipped_by || "-"}</strong>
                {row.stock_skipped_at
                  ? ` · ${toDMY(row.stock_skipped_at)} ${row.stock_skipped_at.slice(11, 16)}`
                  : ""}
              </div>
              {activeMode === "undo" && (
                <div className="mt-1 whitespace-pre-wrap break-words">
                  Reason: {row.stock_skip_reason || "-"}
                </div>
              )}
            </div>
          )}

          {(activeMode === "undo" || activeMode === "bulk-undo") && (
            <p className="text-xs text-base-content/75">
              The selected due date(s) will resume{" "}
              <strong>normal stock deduction and Net Required calculation</strong>.
            </p>
          )}

          {needsReason && !isBlocked && (
            <label className="flex flex-col gap-1">
              <span className={`text-xs font-semibold ${reasonError ? "text-red-600" : "text-base-content/70"}`}>
                Reason <span className="text-red-600">*</span>
              </span>
              <textarea
                className={`textarea textarea-bordered w-full min-h-20 rounded-xl text-sm ${
                  reasonError ? "border-red-600 focus:border-red-600 focus:outline-red-600" : ""
                }`}
                value={reason}
                maxLength={REASON_MAX}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => setReasonTouched(true)}
                placeholder="e.g. Customer postponed delivery"
                aria-invalid={!!reasonError}
                aria-describedby={reasonError ? "stock-skip-reason-error" : undefined}
                autoFocus
              />
              <div className="flex items-start justify-between gap-2">
                <span id="stock-skip-reason-error" role="alert" className="text-[11px] font-medium text-red-600">
                  {reasonError}
                </span>
                <span className="shrink-0 text-[11px] text-base-content/45 tabular-nums">
                  {reason.length}/{REASON_MAX}
                </span>
              </div>
            </label>
          )}

          {error && (
            <div className="rounded-xl border border-error/25 bg-error/10 p-3 text-xs text-error">
              <div>{error}</div>
              {assignedLots.length > 0 && (
                <div className="mt-1.5 font-mono text-[11px] break-words">
                  {assignedLots.join(", ")}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-base-300 bg-base-200/40 px-5 py-3">
          <div>
            {activeMode === "edit" && row && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setActiveMode("undo");
                }}
                disabled={saving}
                className="btn btn-xs btn-ghost rounded-full px-3 text-error hover:bg-error/10 gap-1"
              >
                <Undo2 size={13} />
                <span>Undo PO Return</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-outline border-base-300 hover:bg-base-200 hover:border-base-300 hover:text-base-content text-base-content rounded-full px-5 font-semibold"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary rounded-full px-5 font-semibold gap-1.5"
              onClick={submit}
              disabled={!canSubmit}
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              {activeMode === "skip"
                ? "Mark PO Return"
                : activeMode === "edit"
                ? "Save"
                : activeMode === "undo"
                ? "Undo PO Return"
                : activeMode === "bulk-skip"
                ? `Mark ${bulkRows.length} PO Return`
                : `Undo ${bulkRows.length}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default StockSkipModal;
