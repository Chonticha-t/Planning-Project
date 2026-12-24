import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { RotateCcw, Trash2, X } from "lucide-react";
import type { ExcludedNeedWipItem } from "../types";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";

interface ExcludedNeedWipPopoverProps {
  gate: string;
  items: readonly ExcludedNeedWipItem[];
  readOnly?: boolean;
  busy?: boolean;
  onRestore: (item: ExcludedNeedWipItem) => void;
  onRestoreAll: (gate: string) => void;
}

const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const parsed = dayjs(iso);
  return parsed.isValid() ? parsed.format("DD/MM/YY") : iso;
};

export const ExcludedNeedWipPopover: React.FC<ExcludedNeedWipPopoverProps> = ({
  gate,
  items,
  readOnly = false,
  busy = false,
  onRestore,
  onRestoreAll,
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  const updatePos = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") return;
    setPos({
      top: Math.round(rect.bottom + 6),
      right: Math.max(12, Math.round(window.innerWidth - rect.right)),
    });
  };

  useEffect(() => {
    if (items.length === 0) setIsOpen(false);
  }, [items.length]);

  useEffect(() => {
    if (!isOpen) return;
    updatePos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) setIsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [isOpen, busy]);

  if (items.length === 0) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={() => {
          if (!isOpen) updatePos();
          setIsOpen((prev) => !prev);
        }}
        title={`${items.length} excluded Input WIP item(s) at ${gate} (click to view or restore)`}
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
          isOpen
            ? "bg-rose-600 border-rose-600 text-white"
            : "bg-rose-50/70 border-rose-200 text-rose-700 hover:bg-rose-100/80"
        }`}
      >
        <Trash2 size={12} className="shrink-0" />
        <span>Excluded</span>
        <span
          className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold leading-none ${
            isOpen ? "bg-white/20 text-white" : "bg-rose-200/80 text-rose-800"
          }`}
        >
          {items.length}
        </span>
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {isOpen && (
              <div className="planning-summary-gate leveling-theme fixed inset-0 z-[120]">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  className="fixed inset-0 bg-slate-900/35"
                  onClick={() => {
                    if (!busy) setIsOpen(false);
                  }}
                />
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-label={`Excluded Input WIP at ${gate}`}
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.8 }}
                  style={pos ? { top: pos.top, right: pos.right } : { top: 80, right: 20 }}
                  className="fixed z-10 origin-top-right w-[420px] max-w-[calc(100vw-1.5rem)] max-h-[calc(100vh-6rem)] flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl tabular-nums"
                >
              {/* Header */}
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
                <div className="flex items-center gap-2 min-w-0">
                  <h3 className="truncate text-sm font-bold text-slate-900">
                    Excluded Input WIP
                  </h3>
                  <span className="rounded-md bg-[#4f46e5] px-1.5 py-0.5 text-[10.5px] font-bold text-white">
                    {gate}
                  </span>
                  <span className="text-xs font-medium text-slate-400">
                    {items.length}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setIsOpen(false)}
                  aria-label="Close excluded Input WIP list"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X size={15} />
                </button>
              </div>

              {/* List */}
              <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-slate-100">
                {items.map((item) => (
                  <div
                    key={`${item.gate}|${item.prdName}|${item.dueDate}`}
                    className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-semibold text-slate-900">
                        {item.prdName}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
                        <span>Plan {fmtDate(item.arriveBy)}</span>
                        <span>·</span>
                        <span>Due {fmtDate(item.dueDate)}</span>
                        {item.qty !== null && (
                          <>
                            <span>·</span>
                            <span>{formatGateQuantity(item.qty, "piece")} pcs</span>
                          </>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-slate-400">
                        Removed by {item.excludedByName || item.excludedBy} · {item.excludedAt}
                      </div>
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRestore(item)}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:border-[#4f46e5]/40 hover:bg-indigo-50 hover:text-[#4f46e5] disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <RotateCcw size={12} />
                        <span>Restore</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Footer */}
              {!readOnly && items.length > 1 && (
                <div className="flex items-center justify-end border-t border-slate-100 bg-slate-50/60 px-5 py-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRestoreAll(gate)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-[#4f46e5]/40 hover:bg-indigo-50 hover:text-[#4f46e5] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <RotateCcw size={12} />
                    <span>{busy ? "Restoring..." : `Restore all (${items.length})`}</span>
                  </button>
                </div>
              )}
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
};
