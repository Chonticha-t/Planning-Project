import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Eye, History, RefreshCw, RotateCcw, X } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "@/context/AuthContext";
import { Skeleton } from "@/components/Skeleton";
import { fetchGateHistory, fetchGateRevision, restoreGateRevision, toApiFailure } from "../hooks/api";
import { formatPlanLabel } from "../utils/levelingCalculations";
import type { GateHistoryRevision, GateSaveMode, LevelingData } from "../types";

const MODE_BADGE: Record<GateSaveMode, { label: string; className: string } | null> = {
  normal: null,
  sync: { label: "Update Lots", className: "bg-sky-100 text-sky-800" },
  reset: { label: "Reset", className: "bg-rose-100 text-rose-800" },
  restore: { label: "Restore", className: "bg-violet-100 text-violet-800" },
};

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
  const listRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const restoreLock = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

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
  }, [confirm]);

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
      else toast.error(`No saved plan view for ${gate} r${revision.revision}`);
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
      const result = await restoreGateRevision(gate, target.revision, current.revision);
      toast.success(`Restored ${gate} plan to r${target.revision}`);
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

  const button = "btn btn-sm rounded-lg normal-case";

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="planning-summary-gate fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-6">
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
            role="dialog"
            aria-modal="true"
            aria-labelledby="gate-history-title"
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 400, damping: 32, mass: 0.85 }}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              if (restoreLock.current) return;
              if (confirm) setConfirm(null);
              else onClose();
            }}
            className="relative z-10 flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl"
          >
        <div className="flex items-center justify-between gap-3 border-b border-base-300 bg-base-200/40 px-5 py-4">
          <div>
            <h2 id="gate-history-title" className="flex items-center gap-2 text-base font-bold"><History size={16} /> Gate History · {gate}</h2>
            <p className="text-xs text-base-content/60">Each save of a gate is a revision. The newest one is the gate&apos;s current plan.</p>
          </div>
          <button ref={closeRef} type="button" onClick={close} disabled={restoring} className={`${button} btn-ghost btn-square`} aria-label="Close gate history"><X size={18} /></button>
        </div>

        <div className="flex flex-wrap gap-1.5 border-b border-base-300 px-5 py-3" role="tablist" aria-label="Gate">
          {gates.map((item) => (
            <button key={item} type="button" role="tab" aria-selected={item === gate} disabled={restoring}
              onClick={() => setGate(item)}
              className={`h-7 rounded-lg border px-3 text-xs font-bold cursor-pointer ${
                item === gate ? "border-primary bg-primary text-primary-content" : "border-base-300 bg-base-100 hover:bg-base-200"}`}>
              {item}
              {dirtyGates.has(item) && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-amber-500 align-middle" aria-label="unsaved changes" />}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-5">
          {confirm ? (
            <div role="alert" className="mx-auto max-w-lg space-y-4 rounded-xl border border-violet-200 bg-violet-50 p-5 text-violet-950">
              <h3 className="font-bold">Restore {gate} r{confirm.revision}?</h3>
              <p className="text-sm">
                A new revision of {gate} is saved with the cards, dates, card order and lot list of r{confirm.revision}.
                Newer revisions stay in history. Other gates are not changed.
              </p>
              <p className="text-xs">Saved by {confirm.savedByName} · {confirm.savedAt}{confirm.note ? ` · ${confirm.note}` : ""}</p>
              {dirtyGates.has(gate) && (
                <p className="rounded-lg bg-amber-100 p-2 text-xs text-amber-950">
                  {gate} has unsaved changes on the board. Restoring replaces them.
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button ref={cancelRef} type="button" disabled={restoring} onClick={() => setConfirm(null)} className={`${button} bg-base-100`}>Cancel</button>
                <button type="button" disabled={restoring} onClick={() => void handleRestore()} className={`${button} bg-violet-600 text-white hover:bg-violet-700 border-0`}>
                  {restoring ? <span className="loading loading-spinner loading-xs" /> : <RotateCcw size={14} />} Restore as new revision
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-base-content/60">Newest first · Restore saves an older revision again as the newest one.</p>
                <button type="button" disabled={loading} onClick={() => void loadHistory(gate)} className={`${button} btn-ghost`} aria-label="Refresh gate history"><RefreshCw size={15} /> Refresh</button>
              </div>
              {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</div>}
              <div className="overflow-x-auto rounded-xl border border-base-300">
                <table className="table table-sm">
                  <thead><tr><th>Revision</th><th>Saved</th><th>Note</th><th className="text-right">Cards</th><th>Actions</th></tr></thead>
                  <tbody>{revisions.map((revision) => {
                    const badge = MODE_BADGE[revision.saveMode];
                    return (
                      <tr key={revision.revision}>
                        <td className="whitespace-nowrap">
                          <strong>{gate} r{revision.revision}</strong>
                          {revision.isCurrent && <span className="badge badge-primary badge-sm ml-2">Current</span>}
                          {badge && <span className={`ml-2 rounded-md px-1.5 py-0.5 text-[10.5px] font-bold ${badge.className}`}>
                            {badge.label}{revision.restoredFrom ? ` r${revision.restoredFrom}` : ""}</span>}
                        </td>
                        <td className="whitespace-nowrap text-xs">{formatPlanLabel(revision.savedAt)}<br /><span className="text-base-content/60">{revision.savedByName}</span></td>
                        <td className="max-w-64 whitespace-pre-wrap break-words text-xs">{revision.note || "—"}</td>
                        <td className="whitespace-nowrap text-right text-xs tabular-nums">{revision.cardCount}<span className="text-base-content/55"> · {revision.movedCount} moved</span></td>
                        <td><div className="flex gap-1">
                          {revision.hasSnapshot && <button type="button" disabled={opening !== null} onClick={() => void openRevision(revision)} className={`${button} btn-ghost text-primary`}>
                            {opening === revision.revision ? <span className="loading loading-spinner loading-xs" /> : <Eye size={14} />} View
                          </button>}
                          {!revision.isCurrent && <button type="button" onClick={() => setConfirm(revision)} className={`${button} btn-ghost text-violet-700`}
                            aria-label={`Restore ${gate} r${revision.revision}`}><RotateCcw size={14} /> Restore</button>}
                        </div></td>
                      </tr>
                    );
                  })}{!loading && !error && revisions.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-base-content/60">{gate} has not been saved yet.</td></tr>}
                  {/* First load (no revisions yet): skeleton rows in the table's own columns */}
                  {loading && revisions.length === 0 && Array.from({ length: 4 }, (_, i) => (
                    <tr key={`skeleton-${i}`} aria-hidden>
                      <td><Skeleton className="h-5 w-20" /></td>
                      <td><div className="flex flex-col gap-1.5"><Skeleton className="h-3 w-28" /><Skeleton className="h-2.5 w-16" /></div></td>
                      <td><Skeleton className="h-3 w-40" /></td>
                      <td><Skeleton className="ml-auto h-3 w-16" /></td>
                      <td><Skeleton className="h-6 w-24" /></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {loading && (revisions.length === 0
                ? <p role="status" className="sr-only">Loading history…</p>
                : <p role="status" className="py-4 text-center text-sm">Loading history…</p>)}
              {nextBefore !== null && <div className="text-center"><button type="button" disabled={loading} onClick={() => void loadHistory(gate, nextBefore)} className={`${button} btn-outline`}>Load older revisions</button></div>}
            </div>
          )}
        </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
