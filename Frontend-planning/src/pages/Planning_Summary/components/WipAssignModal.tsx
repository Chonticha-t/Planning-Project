import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import {
  CalendarCheck2,
  X,
  RotateCcw,
  Check,
} from "lucide-react";
import type { PlanningSummaryRow } from "../types";
import { toDMY } from "../../SO_Balance/utils/soBalanceUtils";
import { useConfirm } from "@/components/ConfirmDialog";
import { useProductDueDates } from "../hooks/useProductDueDates";

interface WipAssignModalProps {
  isOpen: boolean;
  row: PlanningSummaryRow | null;
  /** The rows on the page. They follow its search and filters, so they may miss due dates. */
  pageRows: PlanningSummaryRow[];
  onClose: () => void;
  onAssign: (row: PlanningSummaryRow, targetDueDate: string) => Promise<void> | void;
  onUnassign: (row: PlanningSummaryRow) => Promise<void> | void;
}

export const WipAssignModal: React.FC<WipAssignModalProps> = ({
  isOpen,
  row,
  pageRows,
  onClose,
  onAssign,
  onUnassign,
}) => {
  const confirm = useConfirm();
  const [selectedDueDate, setSelectedDueDate] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const { dueDates, loading, failed, retry } = useProductDueDates(
    isOpen && row ? row.prd_name : null,
    pageRows
  );

  // Only when the window opens for a lot: the page refreshes behind it, and that must not undo
  // the date the planner has just picked.
  useEffect(() => {
    if (row) setSelectedDueDate(row.assigned_due_date || row.due_date || "");
  }, [row]);

  if (!isOpen || !row) return null;

  // A date that has left the list (it became Ready meanwhile) can no longer be confirmed.
  const currentTargetDate = dueDates.some((d) => d.due_date === selectedDueDate)
    ? selectedDueDate
    : "";
  const isAlreadyAssigned = Boolean(row.assigned_due_date);

  const handleConfirm = async () => {
    if (!currentTargetDate) return;
    setIsSubmitting(true);
    try {
      await onAssign(row, currentTargetDate);
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUndo = async () => {
    const isConfirmed = await confirm({
      variant: "save",
      size: "sm",
      title: "Confirm Undo Insert?",
      description: (
        <div className="flex flex-col gap-2.5 pt-1 text-sm">
          <p className="text-base-content/70 text-[13px]">
            Remove this manual WIP assignment and restore the lot back to the normal FIFO queue?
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
            {row.assigned_due_date && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-base-content/60 font-medium">Inserted Due Date</span>
                <span className="font-bold text-[14px] text-base-content tabular-nums">
                  {toDMY(row.assigned_due_date)}
                </span>
              </div>
            )}
            {row.original_due_date && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-base-content/60 font-medium">Original Due Date</span>
                <span className="font-bold text-[14px] text-base-content tabular-nums">
                  {toDMY(row.original_due_date)}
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

    if (!isConfirmed) return;

    setIsSubmitting(true);
    try {
      await onUnassign(row);
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity"
        />

        {/* Modal Dialog */}
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 15 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 15 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          className="relative w-full max-w-lg rounded-2xl border border-base-300 bg-base-100 shadow-2xl overflow-hidden z-10"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-base-200 bg-base-100">
            <div>
              <h3 className="font-bold text-base text-base-content leading-snug">
                Assign WIP to Due Date
              </h3>
              <p className="text-xs text-base-content/60">
                Select a target Due Date to prioritize this WIP Lot
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="btn btn-sm btn-ghost btn-circle text-base-content/60 hover:text-base-content"
            >
              <X size={18} />
            </button>
          </div>

          {/* Body Content */}
          <div className="p-6 flex flex-col gap-4 text-sm max-h-[75vh] overflow-y-auto">
            {/* Current Assignment Status Banner (if assigned) */}
            {isAlreadyAssigned && (
              <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-blue-50 border border-blue-200 text-slate-800 text-xs">
                <div className="flex items-center gap-2">
                  <CalendarCheck2 size={15} className="text-[#2563eb] shrink-0" />
                  <span>
                    Currently inserted into Due Date:{" "}
                    <strong className="text-sm font-bold text-[#2563eb] tabular-nums">
                      {toDMY(row.assigned_due_date)}
                    </strong>
                    {row.original_due_date && (
                      <span className="text-slate-500 ml-1">
                        (Originally {toDMY(row.original_due_date)})
                      </span>
                    )}
                  </span>
                </div>
              </div>
            )}

            {/* Lot Information Card */}
            <div className="flex flex-col gap-2 p-3.5 rounded-xl border border-base-300 bg-base-200/40 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-base-content/60 font-medium">Product</span>
                <span className="font-bold text-primary text-[13px]">
                  {row.prd_name}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-base-content/60 font-medium">Lot No</span>
                <span className="font-mono font-bold text-base text-base-content">
                  {row.lot_no}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-base-content/60 font-medium">Net WIP Qty</span>
                <span className="font-bold text-base-content tabular-nums">
                  {Number(row.net_wip_qty || 0).toLocaleString()} pcs
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-base-content/60 font-medium">Current Due Date</span>
                <span className="font-bold text-base-content tabular-nums">
                  {toDMY(row.due_date)}
                </span>
              </div>
              {row.proc_disp && (
                <div className="flex items-center justify-between">
                  <span className="text-base-content/60 font-medium">Process</span>
                  <span className="font-medium text-base-content">
                    {row.proc_disp} {row.gate_name ? `(${row.gate_name})` : ""}
                  </span>
                </div>
              )}
            </div>

            {/* Target Due Date Selection */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-bold text-base-content uppercase tracking-wider">
                Select Target Due Date{loading ? "" : ` (${dueDates.length})`}
              </label>

              {loading && (
                <div
                  role="status"
                  className="flex items-center gap-2 p-2.5 text-xs text-base-content/60"
                >
                  <span className="loading loading-spinner loading-xs" />
                  Loading all due dates of this product...
                </div>
              )}

              {failed && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 text-xs text-amber-900"
                >
                  <span>
                    Could not load all due dates. Only the ones on the page are shown.
                  </span>
                  <button
                    type="button"
                    onClick={retry}
                    className="shrink-0 font-bold underline cursor-pointer"
                  >
                    Try again
                  </button>
                </div>
              )}

              <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto pr-1">
                {dueDates.map((item) => {
                  const isSelected = selectedDueDate === item.due_date;
                  const isCurrent = item.due_date === row.due_date;
                  return (
                    <div
                      key={item.due_date}
                      onClick={() => setSelectedDueDate(item.due_date)}
                      className={`flex items-center justify-between p-2.5 rounded-xl border text-xs cursor-pointer transition-all ${
                        isSelected
                          ? "border-primary bg-primary/10 shadow-xs"
                          : "border-base-300/80 hover:border-base-300 hover:bg-base-200/50"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="target_due_date"
                          checked={isSelected}
                          onChange={() => setSelectedDueDate(item.due_date)}
                          className="radio radio-primary radio-xs"
                        />
                        <span className="font-bold text-sm text-base-content tabular-nums">
                          {toDMY(item.due_date)}
                        </span>
                        {isCurrent && (
                          <span className="badge badge-ghost badge-xs text-[10px] py-1 font-semibold">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-base-content/70">
                        {item.day_left !== null && item.day_left !== undefined && (
                          <span className="tabular-nums">
                            Day left: {item.day_left}
                          </span>
                        )}
                        {item.priority && (
                          <span className="badge badge-outline badge-xs text-[10px]">
                            {item.priority}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-between px-6 py-4 border-t border-base-200 bg-base-100">
            <div>
              {isAlreadyAssigned && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleUndo}
                  className="btn btn-sm btn-outline btn-warning gap-1.5 rounded-xl font-semibold"
                >
                  <RotateCcw size={14} />
                  <span>Undo Insert</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="btn btn-sm btn-ghost rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmitting || !currentTargetDate}
                onClick={handleConfirm}
                className="btn btn-sm btn-primary rounded-xl gap-1.5 font-bold shadow-xs px-4"
              >
                {isSubmitting ? (
                  <span className="loading loading-spinner loading-xs" />
                ) : (
                  <Check size={15} />
                )}
                <span>Confirm Insert</span>
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};
