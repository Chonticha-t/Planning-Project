import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { GatePicker } from "./GatePicker";

interface Props {
  busy: boolean;
  error?: string;
  /** Every leveled gate, in board order. */
  gates: readonly string[];
  currentGate: string;
  onCancel: () => void;
  onConfirm: (gates: string[]) => void;
}

export const ResetRequiredModal = ({ busy, error, gates, currentGate, onCancel, onConfirm }: Props) => {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set([currentGate]));
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [busy, onCancel]);
  const chosen = gates.filter((gate) => selected.has(gate));

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-required-title"
        aria-describedby="reset-required-description"
        aria-busy={busy}
        className="w-full max-w-md rounded-2xl border border-base-300 bg-base-100 p-5 shadow-2xl text-base-content"
      >
        <div>
          <h2 id="reset-required-title" className="text-base font-bold text-base-content leading-tight">
            Reset to Required?
          </h2>
          <p className="text-xs text-base-content/55 mt-0.5">
            Restore the chosen gates to source arrivals
          </p>
        </div>

        <div id="reset-required-description" className="mt-4 space-y-3 text-xs leading-relaxed text-base-content/75">
          <p>
            Arrival dates and card ordering of the chosen gates go back to the latest{" "}
            <strong className="text-base-content">Summary Gate</strong> schedule, including new lots.
            Lots that already passed the gate stay on their planned date. Other gates keep their plan and draft.
          </p>
          <GatePicker label="Gates to reset" gates={gates} selected={selected} onChange={setSelected}
            currentGate={currentGate} disabled={busy} />
          <p className="text-base-content/60">
            Capacity settings and gate history are kept. Use <strong className="text-base-content">Save</strong> afterwards
            to save each reset gate as a new revision.
          </p>
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {error} Your draft has been kept. Try again.
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={onCancel}
            className="btn btn-sm h-9 px-4 rounded-xl border border-base-300 bg-base-100 hover:bg-base-200 text-xs font-semibold text-base-content cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || chosen.length === 0}
            onClick={() => onConfirm(chosen)}
            className="btn btn-sm h-9 px-4 rounded-xl border-0 bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white shadow-xs cursor-pointer"
          >
            {busy ? "Resetting…" : chosen.length === 1 ? `Reset ${chosen[0]}` : `Reset ${chosen.length} gates`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
