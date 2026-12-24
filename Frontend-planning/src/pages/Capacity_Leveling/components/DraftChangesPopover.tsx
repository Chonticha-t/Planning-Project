import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  FileDiff,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";

export interface DraftMovedItem {
  id: string;
  gate: string;
  product: string;
  label: string;
  fromDate: string;
  toDate: string;
  isLate: boolean;
  isEarly: boolean;
}

export interface DraftReorderedDay {
  gate: string;
  date: string;
  cardCount: number;
}

export interface DraftSyncedItem {
  token: string;
  lotId?: string | null;
  product?: string | null;
  label: string;
  plannedDate?: string | null;
  isNeedWip?: boolean;
  isNewOnBoard?: boolean;
}

export interface GateDraftDetail {
  gate: string;
  mode: "normal" | "sync" | "reset";
  movedItems: DraftMovedItem[];
  reorderedDays: DraftReorderedDay[];
  syncedItems: DraftSyncedItem[];
  isFullSync: boolean;
  updatedByName?: string | null;
  updatedAt?: string | null;
}

interface DraftChangesPopoverProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  busy?: boolean;
  details: readonly GateDraftDetail[];
  draftChangesCount?: number;
  currentGate: string;
  onJumpToGate: (gate: string, date?: string | null, lotId?: string | null) => void;
  onDiscardGate: (gate: string) => void;
  onOpenSave: () => void;
}

const INITIAL_ITEMS_PER_SECTION = 6;

const formatShortDate = (iso?: string | null): string => {
  if (!iso) return "";
  const d = dayjs(iso);
  return d.isValid() ? d.format("DD/MM/YY") : iso;
};

const formatCompactDate = (iso?: string | null): string => {
  if (!iso) return "";
  const d = dayjs(iso);
  return d.isValid() ? d.format("DD/MM") : iso;
};

const formatUpdatedTime = (iso?: string | null): string => {
  if (!iso) return "";
  const d = dayjs(iso);
  if (!d.isValid()) return "";
  if (d.isSame(dayjs(), "day")) return d.format("HH:mm");
  return d.format("DD/MM HH:mm");
};

export const DraftChangesPopover: React.FC<DraftChangesPopoverProps> = ({
  isOpen,
  onOpenChange,
  busy = false,
  details,
  draftChangesCount = 0,
  currentGate,
  onJumpToGate,
  onDiscardGate,
  onOpenSave,
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchorPos, setAnchorPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const [gateFilter, setGateFilter] = useState<string>("ALL");
  const [confirmDiscardGate, setConfirmDiscardGate] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<string>>(new Set());

  const updateAnchorPos = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") return;
    const popoverWidth = Math.min(520, window.innerWidth - 24);
    const left = Math.max(12, Math.min(Math.round(rect.left), window.innerWidth - popoverWidth - 12));
    // The board can sit low on the page: open upward when there is little room below and more above.
    const above = rect.top - 24;
    if (window.innerHeight - rect.bottom - 24 < Math.min(420, above)) {
      setAnchorPos({ bottom: Math.round(window.innerHeight - rect.top + 8), left, maxHeight: Math.min(600, above) });
      return;
    }
    const top = Math.max(12, Math.min(Math.round(rect.bottom + 8), window.innerHeight - 280));
    const maxHeight = Math.min(600, Math.max(240, window.innerHeight - top - 16));
    setAnchorPos({ top, left, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updateAnchorPos();
  }, [isOpen, updateAnchorPos]);

  useEffect(() => {
    if (!isOpen) return;
    setGateFilter("ALL");
    setConfirmDiscardGate(null);
    setExpandedSections(new Set());
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && details.length === 0) {
      onOpenChange(false);
    }
  }, [isOpen, details.length, onOpenChange]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        if (confirmDiscardGate) setConfirmDiscardGate(null);
        else onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", updateAnchorPos);
    window.addEventListener("scroll", updateAnchorPos, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updateAnchorPos);
      window.removeEventListener("scroll", updateAnchorPos, true);
    };
  }, [isOpen, busy, confirmDiscardGate, onOpenChange, updateAnchorPos]);

  const visibleDetails = useMemo(() => {
    if (gateFilter === "ALL") return details;
    const filtered = details.filter((d) => d.gate === gateFilter);
    return filtered.length > 0 ? filtered : details;
  }, [details, gateFilter]);

  const toggleSection = (key: string) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (details.length === 0) return null;

  const gateCount = details.length;
  const triggerLabel =
    draftChangesCount > 0
      ? `${draftChangesCount.toLocaleString()} unsaved ${draftChangesCount === 1 ? "change" : "changes"}`
      : "Unsaved changes";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (!isOpen) updateAnchorPos();
          onOpenChange(!isOpen);
        }}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={`View unsaved changes across ${gateCount} ${gateCount === 1 ? "gate" : "gates"}`}
        className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-base-content/9 px-2.5 text-xs font-semibold tabular-nums text-base-content/80 transition-colors hover:bg-base-200 ${
          isOpen ? "bg-base-200" : "bg-base-100"
        }`}
      >
        <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
        <span>{triggerLabel}</span>
        <ChevronDown size={12} className={`shrink-0 text-base-content/50 transition-transform ${isOpen ? "rotate-180" : ""}`} />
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
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="fixed inset-0 bg-slate-900/45"
                  onClick={() => !busy && onOpenChange(false)}
                  aria-hidden="true"
                />
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Unsaved changes"
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ type: "spring", stiffness: 420, damping: 32, mass: 0.8 }}
                  style={
                    anchorPos
                      ? { top: anchorPos.top, bottom: anchorPos.bottom, left: anchorPos.left, maxHeight: anchorPos.maxHeight }
                      : { top: 64, left: 24, maxHeight: 520 }
                  }
                  className="fixed z-10 w-[520px] max-w-[calc(100vw-24px)] flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] text-slate-900 overflow-hidden"
                >
              {/* Header */}
              <div className="shrink-0 flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-100">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#eef2ff] text-[#4f46e5]">
                    <FileDiff size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[15px] font-bold text-slate-900 tracking-tight">
                        Unsaved Changes
                      </h2>
                      <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 tabular-nums">
                        {gateCount} {gateCount === 1 ? "gate" : "gates"}
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  disabled={busy}
                  aria-label="Close unsaved changes"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Gate Filter Pills (only when multiple gates have changes) */}
              {details.length > 1 && (
                <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto px-6 py-2.5 border-b border-slate-100 bg-slate-50/60">
                  <button
                    type="button"
                    onClick={() => setGateFilter("ALL")}
                    className={`inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                      gateFilter === "ALL"
                        ? "bg-[#4f46e5] text-white shadow-2xs"
                        : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    All ({details.length})
                  </button>
                  {details.map((item) => {
                    const active = gateFilter === item.gate;
                    return (
                      <button
                        key={item.gate}
                        type="button"
                        onClick={() => setGateFilter(item.gate)}
                        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? "bg-[#4f46e5] text-white shadow-2xs"
                            : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        <span>{item.gate}</span>
                        {item.gate === currentGate && (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              active ? "bg-white/80" : "bg-[#4f46e5]"
                            }`}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Body */}
              <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
                {visibleDetails.map((detail) => {
                  const isConfirming = confirmDiscardGate === detail.gate;
                  const updatedTime = formatUpdatedTime(detail.updatedAt);
                  const movedKey = `${detail.gate}:moved`;
                  const syncedKey = `${detail.gate}:synced`;
                  const movedExpanded = expandedSections.has(movedKey);
                  const syncedExpanded = expandedSections.has(syncedKey);
                  const visibleMoved = movedExpanded
                    ? detail.movedItems
                    : detail.movedItems.slice(0, INITIAL_ITEMS_PER_SECTION);
                  const visibleSynced = syncedExpanded
                    ? detail.syncedItems
                    : detail.syncedItems.slice(0, INITIAL_ITEMS_PER_SECTION);

                  return (
                    <div key={detail.gate} className="px-6 py-4">
                      {/* Gate Row Header */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
                          <span className="text-[14px] font-bold text-slate-900">
                            {detail.gate}
                          </span>
                          {detail.gate === currentGate && (
                            <span className="rounded-md bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#4f46e5]">
                              Current
                            </span>
                          )}
                          {(detail.updatedByName || updatedTime) && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 truncate">
                              <Clock size={11} className="shrink-0" />
                              <span className="truncate">
                                {[detail.updatedByName, updatedTime].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDiscardGate(null)}
                                className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-600 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setConfirmDiscardGate(null);
                                  onDiscardGate(detail.gate);
                                }}
                                className="h-7 px-2.5 rounded-md bg-rose-600 hover:bg-rose-700 text-[11px] font-semibold text-white cursor-pointer"
                              >
                                Discard {detail.gate}
                              </button>
                            </div>
                          ) : (
                            <>
                              {detail.gate !== currentGate && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToGate(detail.gate)}
                                  className="inline-flex h-7 items-center gap-0.5 px-2 rounded-md text-[11px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] transition-colors cursor-pointer"
                                >
                                  <span>View</span>
                                  <ChevronRight size={12} />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDiscardGate(detail.gate)}
                                title={`Discard unsaved changes on ${detail.gate}`}
                                className="inline-flex h-7 items-center gap-1 px-2 rounded-md text-[11px] font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              >
                                <Trash2 size={12} />
                                <span>Discard</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Changes Content */}
                      <div className="mt-3 space-y-3">
                        {/* Reset to Required */}
                        {detail.mode === "reset" && (
                          <div className="flex items-center gap-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                            <RotateCcw size={13} className="shrink-0 text-amber-600" />
                            <span className="font-medium">Reset to original plan</span>
                          </div>
                        )}

                        {/* Moved Lots */}
                        {detail.movedItems.length > 0 && (
                          <div>
                            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              Moved ({detail.movedItems.length})
                            </div>
                            <div className="space-y-1">
                              {visibleMoved.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => onJumpToGate(detail.gate, item.toDate, item.id)}
                                  className="w-full flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-50 transition-colors cursor-pointer group"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0 text-xs">
                                    <span className="font-semibold text-slate-800 truncate group-hover:text-[#4f46e5]">
                                      {item.product}
                                    </span>
                                    <span className="text-slate-400 shrink-0 tabular-nums">
                                      {item.label}
                                    </span>
                                  </div>
                                  <div className="inline-flex items-center gap-1 shrink-0 text-xs font-semibold tabular-nums">
                                    <span className="text-slate-400">
                                      {formatCompactDate(item.fromDate)}
                                    </span>
                                    <ArrowRight size={11} className="text-slate-300" />
                                    <span
                                      className={
                                        item.isLate
                                          ? "text-rose-600"
                                          : item.isEarly
                                          ? "text-amber-600"
                                          : "text-[#4f46e5]"
                                      }
                                    >
                                      {formatCompactDate(item.toDate)}
                                    </span>
                                  </div>
                                </button>
                              ))}
                            </div>
                            {detail.movedItems.length > INITIAL_ITEMS_PER_SECTION && (
                              <button
                                type="button"
                                onClick={() => toggleSection(movedKey)}
                                className="mt-1 px-2.5 text-[11px] font-semibold text-[#4f46e5] hover:underline cursor-pointer"
                              >
                                {movedExpanded
                                  ? "Show less"
                                  : `Show all ${detail.movedItems.length} moved lots`}
                              </button>
                            )}
                          </div>
                        )}

                        {/* Reordered Days */}
                        {detail.reorderedDays.length > 0 && (
                          <div>
                            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              Reordered ({detail.reorderedDays.length})
                            </div>
                            <div className="space-y-1">
                              {detail.reorderedDays.map((day) => (
                                <button
                                  key={`${day.gate}-${day.date}`}
                                  type="button"
                                  onClick={() => onJumpToGate(detail.gate, day.date)}
                                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-slate-50 transition-colors cursor-pointer group"
                                >
                                  <span className="font-medium text-slate-700 group-hover:text-[#4f46e5]">
                                    In {detail.gate} {formatShortDate(day.date)}
                                  </span>
                                  <span className="text-slate-400 tabular-nums">
                                    {day.cardCount} {day.cardCount === 1 ? "lot" : "lots"} reordered
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Plan Updates (Sync) */}
                        {detail.mode === "sync" && (
                          <div>
                            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              {detail.isFullSync
                                ? "Plan Updates"
                                : `Plan Updates (${detail.syncedItems.length})`}
                            </div>
                            {detail.isFullSync ? (
                              <div className="rounded-lg bg-[#eef2ff]/60 px-3 py-2 text-xs font-medium text-[#4f46e5]">
                                Refreshed all lots from Summary Gate
                              </div>
                            ) : (
                              <>
                                <div className="space-y-1">
                                  {visibleSynced.map((item) => {
                                    const clickable = Boolean(item.lotId);
                                    const rowContent = (
                                      <>
                                        <div className="flex items-center gap-1.5 min-w-0 text-xs">
                                          {item.isNewOnBoard && (
                                            <span className="inline-flex shrink-0 items-center rounded bg-[#4f46e5] px-1 py-0.5 text-[9px] font-bold uppercase leading-none text-white">
                                              NEW
                                            </span>
                                          )}
                                          {item.product ? (
                                            <>
                                              <span className="font-semibold text-slate-800 truncate group-hover:text-[#4f46e5]">
                                                {item.product}
                                              </span>
                                              <span className="text-slate-400 shrink-0 tabular-nums">
                                                {item.label}
                                              </span>
                                            </>
                                          ) : (
                                            <span className="font-medium text-slate-700 truncate tabular-nums">
                                              {item.label}
                                            </span>
                                          )}
                                        </div>
                                        <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">
                                          {item.plannedDate
                                            ? `In ${detail.gate} ${formatShortDate(item.plannedDate)}`
                                            : "Removed / Updated"}
                                        </span>
                                      </>
                                    );

                                    return clickable ? (
                                      <button
                                        key={item.token}
                                        type="button"
                                        onClick={() =>
                                          onJumpToGate(detail.gate, item.plannedDate, item.lotId)
                                        }
                                        className="w-full flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-50 transition-colors cursor-pointer group"
                                      >
                                        {rowContent}
                                      </button>
                                    ) : (
                                      <div
                                        key={item.token}
                                        className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5"
                                      >
                                        {rowContent}
                                      </div>
                                    );
                                  })}
                                </div>
                                {detail.syncedItems.length > INITIAL_ITEMS_PER_SECTION && (
                                  <button
                                    type="button"
                                    onClick={() => toggleSection(syncedKey)}
                                    className="mt-1 px-2.5 text-[11px] font-semibold text-[#4f46e5] hover:underline cursor-pointer"
                                  >
                                    {syncedExpanded
                                      ? "Show less"
                                      : `Show all ${detail.syncedItems.length} updated items`}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Footer */}
              <div className="shrink-0 flex items-center justify-between gap-3 px-6 py-3.5 border-t border-slate-100 bg-slate-50/70">
                <span className="text-xs text-slate-500">
                  Changes stay unsaved until you click Save
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onOpenChange(false);
                    onOpenSave();
                  }}
                  className="inline-flex h-8 items-center gap-1.5 px-3.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] text-xs font-semibold text-white shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Save size={13} />
                  <span>Save Plan</span>
                </button>
              </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
};
