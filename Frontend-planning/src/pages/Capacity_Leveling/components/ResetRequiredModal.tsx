import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { RotateCcw, X } from "lucide-react";
import { GatePicker } from "./GatePicker";
import { DIALOG_LABEL } from "../utils/dialogStyles";

const EFFECTS = [
  { label: "Resets", text: "Arrival dates and card order, with the new lots in Summary Gate." },
  { label: "Stays", text: "Lots that already passed the gate, capacity settings, gate history and the other gates." },
  { label: "After", text: "Click Save to keep it. Each reset gate is saved as a new version." },
];

interface Props {
  busy: boolean;
  error?: string;
  /** Every leveled gate, in board order. */
  gates: readonly string[];
  currentGate: string;
  /** Gates with unsaved changes on the board: resetting one replaces its draft. */
  dirtyGates: ReadonlySet<string>;
  onCancel: () => void;
  onConfirm: (gates: string[]) => void;
}

export const ResetRequiredModal = ({ busy, error, gates, currentGate, dirtyGates, onCancel, onConfirm }: Props) => {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set([currentGate]));
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [busy, onCancel]);
  const chosen = gates.filter((gate) => selected.has(gate));
  const losesDraft = chosen.filter((gate) => dirtyGates.has(gate));

  return createPortal(
    <div className="planning-summary-gate leveling-theme fixed inset-0 z-[120] flex overflow-y-auto p-3 sm:p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16 }}
        onClick={() => {
          if (!busy) onCancel();
        }}
        className="fixed inset-0 bg-slate-900/45"
        aria-hidden="true"
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-required-title"
        aria-describedby="reset-required-description"
        aria-busy={busy}
        initial={{ opacity: 0, scale: 0.96, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className="relative z-10 m-auto flex w-full max-w-[560px] flex-col rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl tabular-nums"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-base-300 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-base-300 bg-base-200/50 text-base-content/70">
              <RotateCcw size={16} />
            </div>
            <div className="min-w-0">
              <h2 id="reset-required-title" className="text-base font-bold leading-tight">Reset to Required</h2>
              <p className="mt-0.5 text-xs text-base-content/65">Put the chosen gates back on their latest Summary Gate schedule.</p>
            </div>
          </div>
          <button type="button" onClick={onCancel} disabled={busy} aria-label="Close"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-base-content/50 transition-colors hover:bg-base-200 hover:text-base-content">
            <X size={17} />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5">
          <GatePicker label="Gates to reset" gates={gates} selected={selected} onChange={setSelected}
            currentGate={currentGate} dirtyGates={dirtyGates} disabled={busy} />

          <div id="reset-required-description" className="space-y-2">
            <h3 className={DIALOG_LABEL}>What happens</h3>
            <dl className="divide-y divide-base-300/70 rounded-lg border border-base-300 text-[13px] leading-relaxed">
              {EFFECTS.map(({ label, text }) => (
                <div key={label} className="flex gap-3 px-3.5 py-2.5">
                  <dt className="w-[68px] shrink-0 text-xs font-semibold leading-[1.75] text-base-content/90">{label}</dt>
                  <dd className="min-w-0 flex-1">{text}</dd>
                </div>
              ))}
            </dl>
          </div>

          {losesDraft.length > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
              {losesDraft.join(", ")} {losesDraft.length === 1 ? "has" : "have"} unsaved changes on the board. Resetting replaces them.
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900">
              {error} Your draft has been kept. Try again.
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-base-300 px-5 py-4">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={onCancel}
            className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || chosen.length === 0}
            onClick={() => onConfirm(chosen)}
            className="btn btn-sm h-9 cursor-pointer rounded-xl border-0 bg-rose-600 px-5 text-xs font-semibold text-white shadow-xs hover:bg-rose-700 disabled:bg-base-200 disabled:text-base-content/40"
          >
            {busy && <span className="loading loading-spinner loading-xs" />}
            {busy ? "Resetting…" : chosen.length === 0 ? "Reset" : chosen.length === 1 ? `Reset ${chosen[0]}` : `Reset ${chosen.length} gates`}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body
  );
};
