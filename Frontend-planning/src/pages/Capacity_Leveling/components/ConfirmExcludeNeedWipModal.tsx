import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { Calendar, Clock, Package, X } from "lucide-react";
import type { DayGateLoad, LotItem } from "../types";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { cellPct, loadStatus } from "../utils/levelingCalculations";

interface ConfirmExcludeNeedWipModalProps {
  isOpen: boolean;
  lot: LotItem | null;
  gridData: DayGateLoad[];
  busy?: boolean;
  onConfirm: (lot: LotItem) => void;
  onCancel: () => void;
}

const pctTextClass = (pct: number | null) => {
  if (pct === null) return "text-base-content/40";
  const status = loadStatus(pct);
  if (status === "red") return "text-rose-600";
  if (status === "yellow") return "text-amber-600";
  return "text-emerald-600";
};

export const ConfirmExcludeNeedWipModal: React.FC<ConfirmExcludeNeedWipModalProps> = ({
  isOpen,
  lot,
  gridData,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, busy, onCancel]);

  if (typeof document === "undefined") {
    return null;
  }

  const gate = lot?.gate ?? "";
  const day = lot ? gridData.find((d) => d.date === lot.plannedDate) : undefined;
  const cell = day && gate ? day.gates[gate] : undefined;
  const beforePct = cellPct(cell);
  const removedMin =
    lot && typeof lot.loadMin === "number" && Number.isFinite(lot.loadMin) && lot.loadMin > 0
      ? lot.loadMin
      : 0;
  const afterPct =
    removedMin > 0 && cell && cell.configured && cell.capacityMin && cell.capacityMin > 0 && beforePct !== null
      ? Math.max(0, Math.round(((cell.loadMin - removedMin) / cell.capacityMin) * 100))
      : beforePct;
  const hasLoadImpact = beforePct !== null && afterPct !== null && beforePct !== afterPct;

  const planDateLabel =
    lot?.plannedDate && dayjs(lot.plannedDate).isValid()
      ? dayjs(lot.plannedDate).format("DD/MM/YYYY")
      : lot?.plannedDate || "—";
  const planDayFullLabel =
    lot?.plannedDate && dayjs(lot.plannedDate).isValid()
      ? dayjs(lot.plannedDate).format("ddd DD/MM/YYYY")
      : planDateLabel;
  const dueDateLabel =
    lot?.dueDate && dayjs(lot.dueDate).isValid()
      ? dayjs(lot.dueDate).format("DD/MM/YYYY")
      : lot?.dueDate || "—";

  return createPortal(
    <AnimatePresence>
      {isOpen && lot && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="planning-summary-gate leveling-theme fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/35"
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={`Remove Input WIP at ${gate}`}
            aria-busy={busy}
            initial={{ opacity: 0, scale: 0.96, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 4 }}
            transition={{ type: "spring", stiffness: 460, damping: 34, mass: 0.8 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] max-h-[90vh] flex flex-col rounded-2xl bg-base-100 border border-base-300 shadow-2xl overflow-hidden text-base-content"
          >
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-base-300 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-base-content">
                  Remove Input WIP
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-[#4f46e5] text-white">
                  {gate}
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label="Close remove Input WIP confirmation"
                onClick={onCancel}
                className="btn btn-xs btn-ghost btn-square h-7 w-7 rounded-lg text-base-content/50 hover:text-base-content"
              >
                <X size={15} />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 flex flex-col gap-3.5 tabular-nums overflow-y-auto min-h-0">
              {/* Card Info Box (matches ConfirmMoveModal) */}
              <div className="rounded-xl border border-base-200 bg-base-200/40 p-3.5 flex flex-col gap-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-base-content/45 mb-0.5">
                      Product
                    </div>
                    <div className="text-sm font-bold text-base-content break-all leading-snug">
                      {lot.product}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-base-content/45 mb-0.5">
                      Type
                    </div>
                    <span className="inline-block font-mono text-xs font-bold text-base-content px-2 py-0.5 rounded-md bg-base-100 border border-base-300 shadow-2xs">
                      Input WIP
                    </span>
                  </div>
                </div>

                {/* Bottom meta row */}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-2 border-t border-base-300/60 text-xs">
                  <div className="inline-flex items-center gap-1.5 text-base-content/70">
                    <Package size={13} className="text-base-content/45 shrink-0" />
                    <span>
                      Qty:{" "}
                      <strong className="text-base-content font-bold tabular-nums">
                        {formatGateQuantity(lot.qty, "piece")}
                      </strong>{" "}
                      pcs
                    </span>
                  </div>
                  <span className="text-base-content/25">•</span>
                  <div className="inline-flex items-center gap-1.5 text-base-content/70">
                    <Calendar size={13} className="text-base-content/45 shrink-0" />
                    <span>
                      Plan: <strong className="text-base-content font-semibold tabular-nums">{planDateLabel}</strong>
                    </span>
                  </div>
                  <span className="text-base-content/25">•</span>
                  <div className="inline-flex items-center gap-1.5 text-base-content/70">
                    <Clock size={13} className="text-base-content/45 shrink-0" />
                    <span>
                      Due: <strong className="text-base-content font-semibold tabular-nums">{dueDateLabel}</strong>
                    </span>
                  </div>
                </div>
              </div>

              {/* Load Impact Table (matches ConfirmMoveModal) */}
              {hasLoadImpact && (
                <div>
                  <div className="text-[10.5px] font-semibold uppercase text-base-content/50 tracking-wide mb-1.5">
                    {gate} Load Impact
                  </div>
                  <div className="rounded-xl border border-base-300 overflow-hidden">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="bg-base-200/40 border-b border-base-300 text-[10px] font-semibold text-base-content/50 uppercase">
                          <th className="py-1.5 px-3 text-left">Date</th>
                          <th className="py-1.5 px-3 text-right">Before → After</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="py-2 px-3 font-medium text-base-content">
                            {planDayFullLabel}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            <span className="text-base-content/55 font-medium">
                              {beforePct}%
                            </span>
                            <span className="mx-1.5 text-base-content/35">→</span>
                            <span className={`font-bold ${pctTextClass(afterPct)}`}>
                              {afterPct}%
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <p className="text-xs leading-relaxed text-base-content/60">
                Removes this Input WIP from the <strong className="text-base-content/80">{gate}</strong> board.
                Source data in Summary Gate is kept and can be restored anytime from{" "}
                <strong className="text-base-content/80">Excluded</strong>.
              </p>
            </div>

            {/* Footer (matches ConfirmMoveModal) */}
            <div className="px-5 py-3 border-t border-base-300 bg-base-200/20 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onCancel}
                className="btn btn-sm h-9 px-4 rounded-xl bg-base-100 border border-base-300 hover:bg-base-200 text-xs font-semibold text-base-content cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onConfirm(lot)}
                className="btn btn-sm h-9 px-5 rounded-xl bg-[#4f46e5] hover:bg-[#4338ca] text-white border-none text-xs font-semibold cursor-pointer shadow-sm"
              >
                {busy ? "Removing..." : "Confirm Remove"}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
