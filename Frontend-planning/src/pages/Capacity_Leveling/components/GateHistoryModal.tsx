import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Eye, History, MoreHorizontal, RefreshCw, RotateCcw, X } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "@/context/AuthContext";
import { Skeleton } from "@/components/Skeleton";
import { fetchGateHistory, fetchGateRevision, restoreGateRevision, toApiFailure } from "../hooks/api";
import { formatPlanLabel } from "../utils/levelingCalculations";
import { fpcLineOf, SMT_GATES, type FpcLine } from "../../Planning_Summary_Gate/utils/gateUnits";
import type { GateHistoryRevision, GateSaveMode, LevelingData } from "../types";

const MODE_BADGE: Record<GateSaveMode, { label: string; className: string } | null> = {
  normal: null,
  sync: { label: "Update Lots", className: "bg-sky-100 text-sky-800" },
  reset: { label: "Reset", className: "bg-rose-100 text-rose-800" },
  restore: { label: "Restored", className: "bg-violet-100 text-violet-800" },
};

const GATE_SECTIONS: { id: FpcLine | "SMT"; label: string }[] = [
  { id: "EFPC_GEN", label: "FPC-GEN" },
  { id: "EFPC_AUTO", label: "FPC-AUTO" },
  { id: "EFPC_NON", label: "FPC-NON" },
  { id: "SMT", label: "SMT" },
];
const sectionOf = (gate: string): FpcLine | "SMT" => (SMT_GATES.has(gate) ? "SMT" : fpcLineOf(gate));

/** The note as saved. A restore's automatic note was saved as "Restored from AT-FIN r9" before, so it is written again here. */
const noteText = ({ note, saveMode, restoredFrom }: GateHistoryRevision): string => {
  if (saveMode === "restore" && restoredFrom && (!note || /^Restored from \S+ r\d+$/.test(note))) return `Restored from Version ${restoredFrom}`;
  return note || "—";
};

const CELL = "px-3.5 py-2.5 align-middle";
const BTN_SECONDARY =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-base-300 bg-base-100 px-2.5 text-xs font-semibold text-base-content/80 transition-colors hover:bg-base-200 hover:text-base-content disabled:cursor-not-allowed disabled:opacity-50";
const MENU_ITEM =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 px-3 text-left text-[13px] font-medium outline-none transition-colors hover:bg-base-200 focus-visible:bg-base-200";
/** Height of a row menu item (h-9), and the menu's own padding and border, to place the menu above a row near the bottom. */
const MENU_ITEM_PX = 36;
const MENU_FRAME_PX = 10;

interface Props {
  isOpen?: boolean;
  /** Every leveled gate, in board order. */
  gates: readonly string[];
  initialGate: string;
  /** Gates with unsaved changes on the board: restoring one replaces its draft. */
  dirtyGates: ReadonlySet<string>;
  onClose: () => void;
  onPreview: (snapshot: LevelingData) => void;
  /** Called after a restore so the board reloads that gate. */
  onRestored: (gate: string, revision: number) => void;
}

export const GateHistoryModal: React.FC<Props> = ({ isOpen = true, gates, initialGate, dirtyGates, onClose, onPreview, onRestored }) => {
  const { requirePlanner } = useAuth();
  const [gate, setGate] = useState(initialGate);
  const [revisions, setRevisions] = useState<GateHistoryRevision[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<GateHistoryRevision | null>(null);
  const [restoring, setRestoring] = useState(false);
  /** The row whose ··· menu is open, and where the menu goes inside the dialog. */
  const [menu, setMenu] = useState<{ revision: GateHistoryRevision; top: number; right: number } | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const restoreLock = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** The ··· button used last: it takes the focus back when its menu or the restore confirmation closes. */
  const menuTrigger = useRef<HTMLButtonElement | null>(null);

  const loadHistory = useCallback(async (target: string, before?: number) => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchGateHistory(target, before, controller.signal);
      if (controller.signal.aborted) return;
      setRevisions((previous) => (before ? [...previous, ...page.revisions] : page.revisions));
      setNextBefore(page.nextBefore);
    } catch (failure) {
      if (!controller.signal.aborted) setError(toApiFailure(failure).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setGate(initialGate);
  }, [isOpen, initialGate]);

  useEffect(() => {
    if (!isOpen) return;
    setRevisions([]);
    setNextBefore(null);
    setConfirm(null);
    void loadHistory(gate);
  }, [isOpen, gate, loadHistory]);

  useEffect(() => () => { listRequest.current?.abort(); previewRequest.current?.abort(); }, []);

  useEffect(() => {
    if (!isOpen) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (trigger?.isConnected) trigger.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
    else if (menuTrigger.current?.isConnected) menuTrigger.current.focus();
  }, [confirm]);

  useEffect(() => {
    if (menu) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);

  // The menu is placed on the dialog, not in the row: the table scrolls and would cut it off.
  const openMenu = (revision: GateHistoryRevision, trigger: HTMLButtonElement) => {
    const dialog = dialogRef.current?.getBoundingClientRect();
    if (!dialog) return;
    const box = trigger.getBoundingClientRect();
    const height = MENU_FRAME_PX + MENU_ITEM_PX * (Number(revision.hasSnapshot) + Number(!revision.isCurrent));
    const below = box.bottom - dialog.top + 4;
    menuTrigger.current = trigger;
    setMenu({
      revision,
      top: below + height > dialog.height - 8 ? box.top - dialog.top - height - 4 : below,
      right: dialog.right - box.right,
    });
  };

  const closeMenu = () => {
    setMenu(null);
    menuTrigger.current?.focus();
  };

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(items.findIndex((item) => item === document.activeElement) + step + items.length) % items.length]?.focus();
  };

  const close = () => {
    if (!restoreLock.current) onClose();
  };

  const openRevision = async (revision: GateHistoryRevision) => {
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    setOpening(revision.revision);
    try {
      const detail = await fetchGateRevision(gate, revision.revision, controller.signal);
      if (controller.signal.aborted) return;
      if (detail.snapshot) onPreview(detail.snapshot);
      else toast.error(`No saved plan view for ${gate} Version ${revision.revision}`);
    } catch (failure) {
      if (!controller.signal.aborted) toast.error(toApiFailure(failure).message);
    } finally {
      if (!controller.signal.aborted) setOpening(null);
    }
  };

  const handleRestore = async () => {
    const current = revisions.find((item) => item.isCurrent);
    if (!confirm || !current || restoreLock.current) return;
    const target = confirm;
    restoreLock.current = true;
    setRestoring(true);
    try {
      if (!await requirePlanner()) return;
      const result = await restoreGateRevision(gate, target.revision, current.revision, `Restored from Version ${target.revision}`);
      toast.success(`Restored ${gate} plan to Version ${target.revision}`);
      setConfirm(null);
      onRestored(gate, result.revision);
      await loadHistory(gate);
    } catch (failure) {
      const failed = toApiFailure(failure);
      toast.error(failed.message, { duration: 6000 });
      if (failed.code === "GATE_REVISION_CONFLICT" || failed.code === "ALREADY_CURRENT") {
        setConfirm(null);
        await loadHistory(gate);
      }
    } finally {
      restoreLock.current = false;
      setRestoring(false);
    }
  };

  const current = revisions.find((item) => item.isCurrent);
  const sections = GATE_SECTIONS
    .map((section) => ({ ...section, gates: gates.filter((item) => sectionOf(item) === section.id) }))
    .filter((section) => section.gates.length > 0);

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="planning-summary-gate fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-6"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (restoreLock.current) return;
            if (menu) closeMenu();
            else if (confirm) setConfirm(null);
            else onClose();
          }}>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            onClick={close}
            className="fixed inset-0 bg-slate-900/45"
            aria-hidden="true"
          />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="gate-history-title"
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 400, damping: 32, mass: 0.85 }}
            onClick={(event) => event.stopPropagation()}
            className="relative z-10 flex h-[min(760px,92vh)] w-full max-w-[1200px] flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl tabular-nums"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-base-300 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-base-300 bg-base-200/50 text-base-content/70">
                  <History size={16} />
                </div>
                <div className="min-w-0">
                  <h2 id="gate-history-title" className="text-base font-bold leading-tight">Gate History</h2>
                  <p className="mt-0.5 text-xs text-base-content/65">Every save of a gate is kept as a version. The newest one is its current plan.</p>
                </div>
              </div>
              <button ref={closeRef} type="button" onClick={close} disabled={restoring} aria-label="Close gate history"
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-base-content/50 transition-colors hover:bg-base-200 hover:text-base-content">
                <X size={17} />
              </button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {/* Gates by line, as in Capacity Configuration */}
              <nav aria-label="Gates" className="flex shrink-0 gap-4 overflow-x-auto border-b border-base-300 bg-base-200/30 px-2 py-3 md:w-[200px] md:flex-col md:gap-3 md:overflow-y-auto md:border-b-0 md:border-r">
                {sections.map((section) => (
                  <div key={section.id}>
                    <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-base-content/60">{section.label}</div>
                    <ul className="flex gap-1 md:flex-col md:gap-px">
                      {section.gates.map((item) => {
                        const active = item === gate;
                        return (
                          <li key={item}>
                            <button type="button" aria-current={active ? "true" : undefined} disabled={restoring} onClick={() => setGate(item)}
                              className={`flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${
                                active ? "bg-[#4f46e5] font-semibold text-white shadow-sm" : "font-medium hover:bg-base-300/60"}`}>
                              {item}
                              {dirtyGates.has(item) && (
                                <span role="img" aria-label="unsaved changes" title="Unsaved changes"
                                  className={`size-1.5 rounded-full ${active ? "bg-amber-300" : "bg-amber-500"}`} />
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>

              {/* Versions of the chosen gate */}
              <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold leading-tight">{gate}</h3>
                    {current && <span className="text-[13px] text-base-content/65">Version {current.revision} is in use</span>}
                  </div>
                  <button type="button" disabled={loading} onClick={() => void loadHistory(gate)} aria-label="Refresh gate history" className={BTN_SECONDARY}>
                    <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
                  </button>
                </div>

                {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-medium text-rose-900">{error}</div>}

                <div className="overflow-x-auto rounded-lg border border-base-300">
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr className="bg-base-200/50 text-left text-xs text-base-content/65">
                        <th className={`${CELL} py-2 font-medium`}>Version</th>
                        <th className={`${CELL} py-2 font-medium`}>Saved</th>
                        <th className={`${CELL} w-full py-2 font-medium`}>Note</th>
                        <th className={`${CELL} py-2 text-right font-medium`}>Cards</th>
                        <th className={`${CELL} py-2 text-right font-medium`}>Moved</th>
                        <th className={`${CELL} py-2`}><span className="sr-only">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {revisions.map((revision) => {
                        const badge = MODE_BADGE[revision.saveMode];
                        return (
                          <tr key={revision.revision} className={`border-t border-base-300/70 transition-colors ${revision.isCurrent ? "bg-[#4f46e5]/[0.06]" : "hover:bg-base-200/40"}`}>
                            <td className={`${CELL} whitespace-nowrap font-semibold`}>
                              Version {revision.revision}
                              {revision.isCurrent && <span className="ml-2 rounded-md bg-[#4f46e5] px-1.5 py-0.5 text-[11px] font-semibold text-white">Current</span>}
                              {badge && <span className={`ml-2 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${badge.className}`}>{badge.label}</span>}
                            </td>
                            <td className={`${CELL} whitespace-nowrap`}>
                              {formatPlanLabel(revision.savedAt)}
                              <div className="text-xs text-base-content/65">{revision.savedByName}</div>
                            </td>
                            <td className={`${CELL} min-w-52 whitespace-pre-wrap break-words`}>{noteText(revision)}</td>
                            <td className={`${CELL} text-right`}>{revision.cardCount.toLocaleString("en-US")}</td>
                            <td className={`${CELL} text-right ${revision.movedCount > 0 ? "font-semibold" : "text-base-content/45"}`}>{revision.movedCount.toLocaleString("en-US")}</td>
                            <td className={`${CELL} text-right`}>
                              {(revision.hasSnapshot || !revision.isCurrent) && (
                                <button type="button" aria-disabled={opening !== null} aria-haspopup="menu" aria-expanded={menu?.revision.revision === revision.revision}
                                  aria-label={`Actions for ${gate} Version ${revision.revision}`} title="Actions"
                                  onClick={(event) => { if (opening === null) openMenu(revision, event.currentTarget); }}
                                  className={`inline-flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-base-300/60 hover:text-base-content aria-disabled:cursor-not-allowed ${
                                    menu?.revision.revision === revision.revision ? "bg-base-300/60 text-base-content" : "text-base-content/60"}`}>
                                  {opening === revision.revision ? <span className="loading loading-spinner loading-xs" /> : <MoreHorizontal size={16} />}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {!loading && !error && revisions.length === 0 && (
                        <tr className="border-t border-base-300/70">
                          <td colSpan={6} className="px-4 py-12 text-center text-base-content/65">{gate} has not been saved yet. It follows Summary Gate until its first save.</td>
                        </tr>
                      )}
                      {/* First load (no versions yet): skeleton rows in the table's own columns */}
                      {loading && revisions.length === 0 && Array.from({ length: 6 }, (_, i) => (
                        <tr key={`skeleton-${i}`} aria-hidden className="border-t border-base-300/70">
                          <td className={CELL}><Skeleton className="h-4 w-20" /></td>
                          <td className={CELL}><div className="flex flex-col gap-1.5"><Skeleton className="h-3 w-24" /><Skeleton className="h-2.5 w-14" /></div></td>
                          <td className={CELL}><Skeleton className="h-3 w-40" /></td>
                          <td className={CELL}><Skeleton className="ml-auto h-3 w-8" /></td>
                          <td className={CELL}><Skeleton className="ml-auto h-3 w-6" /></td>
                          <td className={CELL}><Skeleton className="ml-auto size-8" /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {loading && (revisions.length === 0
                  ? <p role="status" className="sr-only">Loading history…</p>
                  : <p role="status" className="text-center text-xs text-base-content/65">Loading history…</p>)}
                {nextBefore !== null && (
                  <div className="text-center">
                    <button type="button" disabled={loading} onClick={() => void loadHistory(gate, nextBefore)} className={BTN_SECONDARY}>Load older versions</button>
                  </div>
                )}
              </div>
            </div>

            {/* Row menu; the layer behind it closes it on any click or scroll */}
            {menu && (
              <div className="absolute inset-0 z-10" onClick={closeMenu} onWheel={closeMenu}>
                <div ref={menuRef} role="menu" aria-label={`Version ${menu.revision.revision}`} onKeyDown={onMenuKeyDown}
                  style={{ top: menu.top, right: menu.right }}
                  className="absolute w-36 overflow-hidden rounded-xl border border-base-300 bg-base-100 py-1 shadow-lg">
                  {menu.revision.hasSnapshot && (
                    <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void openRevision(menu.revision)}>
                      <Eye size={14} className="text-base-content/60" /> View
                    </button>
                  )}
                  {!menu.revision.isCurrent && (
                    <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => setConfirm(menu.revision)}>
                      <RotateCcw size={14} className="text-base-content/60" /> Restore
                    </button>
                  )}
                </div>
              </div>
            )}
          </motion.div>

          {/* Restore confirmation, over the whole page: inside the dialog its shade would stop at the dialog's border */}
          {confirm && (
            <div className="fixed inset-0 z-20 flex items-center justify-center bg-slate-900/45 p-4"
              onClick={(event) => { if (event.target === event.currentTarget && !restoreLock.current) setConfirm(null); }}>
              <div role="alertdialog" aria-modal="true" aria-labelledby="gate-restore-title" aria-describedby="gate-restore-text"
                className="w-full max-w-md rounded-2xl border border-base-300 bg-base-100 p-5 shadow-2xl">
                <h3 id="gate-restore-title" className="text-base font-bold leading-tight">Restore {gate} to Version {confirm.revision}?</h3>
                <p className="mt-0.5 text-xs text-base-content/65">
                  Saved {formatPlanLabel(confirm.savedAt)} by {confirm.savedByName}
                </p>
                <div id="gate-restore-text" className="mt-4 space-y-3 text-xs leading-relaxed text-base-content/75">
                  <p>
                    The cards, dates, card order and lot list of Version {confirm.revision} are saved again as a new version,
                    which becomes the current plan. Every other version stays in history, and other gates do not change.
                  </p>
                  {dirtyGates.has(gate) && (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-medium text-amber-900">
                      {gate} has unsaved changes on the board. Restoring replaces them.
                    </p>
                  )}
                </div>
                <div className="mt-5 flex items-center justify-end gap-2">
                  <button ref={cancelRef} type="button" disabled={restoring} onClick={() => setConfirm(null)}
                    className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200">
                    Cancel
                  </button>
                  <button type="button" disabled={restoring} onClick={() => void handleRestore()}
                    className="btn btn-sm h-9 cursor-pointer rounded-xl border-0 bg-[#4f46e5] px-4 text-xs font-semibold text-white shadow-xs hover:bg-[#4338ca]">
                    {restoring && <span className="loading loading-spinner loading-xs" />} {restoring ? "Restoring…" : `Restore Version ${confirm.revision}`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
