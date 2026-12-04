import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import toast from "react-hot-toast";
import { AnimatePresence, motion } from "motion/react";
import { Info, Loader2, SkipForward, Undo2, X } from "lucide-react";
import { SO_BALANCE_STOCK_SKIP_API } from "../hooks/api";
import type { PlanningRow } from "../types";
import { toDMY } from "../utils";

export type StockSkipMode = "skip" | "undo";

interface StockSkipModalProps {
  row: PlanningRow | null;
  mode: StockSkipMode;
  onClose: () => void;
  /** Called after the backend saved the Skip or the Undo */
  onDone: () => void;
}

const REASON_MAX = 500;

interface ApiError {
  code?: string;
  message?: string;
  data?: { lots?: string[] };
}

const fmt = (n: number | null | undefined) => Number(n || 0).toLocaleString("en-US");

/**
 * Skip Stock (OPR): a due date that cuts no stock and needs nothing. Saved by the backend at once;
 * smartfactory so_balance applies it on its next run (every 5 minutes), so the row shows "รอคำนวณ".
 */
const StockSkipModal = ({ row, mode, onClose, onDone }: StockSkipModalProps) => {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assignedLots, setAssignedLots] = useState<string[]>([]);

  useEffect(() => {
    if (!row) return;
    setReason("");
    setError(null);
    setAssignedLots([]);
  }, [row, mode]);

  useEffect(() => {
    if (!row) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [row, saving, onClose]);

  if (typeof document === "undefined") return null;

  const isSkip = mode === "skip";
  const trimmed = reason.trim();
  const canSubmit = !saving && (!isSkip || (trimmed.length > 0 && trimmed.length <= REASON_MAX));

  const submit = async () => {
    if (!row || !canSubmit) return;
    setSaving(true);
    setError(null);
    setAssignedLots([]);
    try {
      const key = { prd_name: row.prd_name, due_date: row.due_date };
      if (isSkip) {
        await axios.post(SO_BALANCE_STOCK_SKIP_API, { ...key, reason: trimmed });
        toast.success(`Skip Stock ${row.prd_name} ${toDMY(row.due_date)} — จะมีผลในรอบคำนวณถัดไป`);
      } else {
        await axios.delete(SO_BALANCE_STOCK_SKIP_API, { data: key });
        toast.success(`Undo Skip Stock ${row.prd_name} ${toDMY(row.due_date)} — จะมีผลในรอบคำนวณถัดไป`);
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

  return createPortal(
    <AnimatePresence>
      {row && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 bg-black/40 backdrop-blur-xs"
            onClick={() => !saving && onClose()}
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={isSkip ? "Skip Stock" : "Undo Skip Stock"}
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: 6 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            className="relative z-10 flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-base-300">
              <div className="flex min-w-0 items-center gap-3">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-base-200 text-base-content/70 ring-1 ring-base-300">
                  {isSkip ? <SkipForward size={18} /> : <Undo2 size={18} />}
                </span>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-base-content">
                    {isSkip ? "Skip Stock" : "Undo Skip Stock"}
                  </h2>
                  <p className="truncate text-xs text-base-content/60">
                    {row.prd_name} · Due {toDMY(row.due_date)} · SO Bal {fmt(row.po_bal)} pcs
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="btn btn-ghost btn-sm btn-square"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="flex flex-col gap-3 px-5 py-4 text-sm">
              {isSkip ? (
                <>
                  <div className="flex gap-2 rounded-xl border border-base-300 bg-base-200/60 p-3 text-xs text-base-content/75">
                    <Info size={15} className="mt-0.5 shrink-0 text-primary" />
                    <span>
                      Due date นี้จะ<strong>ไม่ตัดสต็อก</strong> (Unmovement / F/G ไหลไปตัด due date ถัดไป) และ
                      <strong> Net Required = 0</strong> จึงไม่มีการจับ WIP และไม่มีแผนผลิตใน Summary Gate /
                      Capacity Leveling — มีผลในรอบคำนวณ SO Balance ถัดไป (ทุก 5 นาที)
                    </span>
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-semibold text-base-content/70">
                      เหตุผล <span className="text-error">*</span>
                    </span>
                    <textarea
                      className="textarea textarea-bordered w-full min-h-24 text-sm"
                      value={reason}
                      maxLength={REASON_MAX}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="เช่น ลูกค้าเลื่อนรับของ"
                      autoFocus
                    />
                    <span className="self-end text-[11px] text-base-content/45 tabular-nums">
                      {reason.length}/{REASON_MAX}
                    </span>
                  </label>
                </>
              ) : (
                <div className="flex flex-col gap-2 text-xs text-base-content/75">
                  <p>
                    Due date นี้จะกลับมา<strong>ตัดสต็อกและคำนวณ Net Required</strong> ตามปกติในรอบคำนวณถัดไป
                  </p>
                  <div className="rounded-xl border border-base-300 bg-base-200/60 p-3">
                    <div>
                      Skip โดย <strong>{row.stock_skipped_by_name || row.stock_skipped_by || "-"}</strong>
                      {row.stock_skipped_at ? ` · ${toDMY(row.stock_skipped_at)} ${row.stock_skipped_at.slice(11, 16)}` : ""}
                    </div>
                    <div className="mt-1 whitespace-pre-wrap break-words">
                      เหตุผล: {row.stock_skip_reason || "-"}
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-error/25 bg-error/10 p-3 text-xs text-error">
                  <div>{error}</div>
                  {assignedLots.length > 0 && (
                    <div className="mt-1.5 font-mono text-[11px] break-words">{assignedLots.join(", ")}</div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-2 border-t border-base-300 bg-base-200/40 px-5 py-3">
              <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} disabled={saving}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary gap-1.5"
                onClick={submit}
                disabled={!canSubmit}
              >
                {saving && <Loader2 size={14} className="animate-spin" />}
                {isSkip ? "Skip Stock" : "Undo Skip"}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default StockSkipModal;
