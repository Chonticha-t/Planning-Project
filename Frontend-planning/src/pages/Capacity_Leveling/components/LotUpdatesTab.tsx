import React, { useState } from "react";
import { MapPin, TriangleAlert } from "lucide-react";
import type { LotStatus } from "../types";
import { lotPlaceText, notNeededText, type LotUpdates } from "../utils/lotUpdates";
import type { UpdateLotsSelection } from "../utils/updateSelection";
import { PlanUpdatesPanel } from "./UpdateLotsModal";

interface LotUpdatesTabProps {
  /** A real lot has a place on the shop floor; Input WIP has none. */
  isLot: boolean;
  updates: LotUpdates;
  /** Every gate in board order. */
  gates: readonly string[];
  status: LotStatus | null;
  statusFailed: boolean;
  /** The board is loading, so nothing can be applied yet. */
  busy: boolean;
  /** The list of updates is being read again (just after an Apply). */
  checking: boolean;
  onApply: (selection: UpdateLotsSelection) => void;
}

type Scope = "own" | "inputWip";

/** The bell's list (PlanUpdatesPanel) for the open card only, under where its lot is now. */
export const LotUpdatesTab: React.FC<LotUpdatesTabProps> = ({ isLot, updates, gates, status, statusFailed, busy, checking, onApply }) => {
  const [chosenScope, setChosenScope] = useState<Scope>("own");
  const hasInputWip = updates.inputWip.length > 0;
  // Input WIP is a list of its own: its Apply changes the whole product at the gate, not this lot.
  const scope: Scope = hasInputWip ? chosenScope : "own";
  const notNeeded = status ? notNeededText(status) : null;

  return (
    <>
      {isLot && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-slate-200 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <MapPin size={15} className="shrink-0 text-slate-400" />
            <span className="text-slate-500">Where the lot is now</span>
            {status ? (
              <>
                <span className="font-semibold text-slate-900">{lotPlaceText(status)}</span>
                {status.inGate && (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700">In gate</span>
                )}
              </>
            ) : (
              <span className="text-slate-500">{statusFailed ? "Unable to load" : "Loading…"}</span>
            )}
          </div>
          {status?.summaryAt && (
            <p className="text-[12px] leading-snug text-slate-500">
              The lot has just moved. The board still shows {status.summaryAt} and follows in about 5 minutes.
            </p>
          )}
          {notNeeded && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] leading-snug text-amber-800">
              <TriangleAlert size={14} className="mt-px shrink-0" />
              <span>
                <span className="font-semibold">No SO due needs this lot now.</span> {notNeeded}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col [--panel-x:1.25rem]">
        <PlanUpdatesPanel
          key={scope}
          busy={busy}
          updates={updates[scope]}
          draftChangesCount={0}
          gates={gates}
          currentGate=""
          onConfirm={onApply}
          checking={checking}
          onlyFor={!isLot ? "this Input WIP" : scope === "own" ? "this lot" : "Input WIP of this product"}
          headerAside={hasInputWip && (
            <div
              role="group"
              aria-label="Choose which updates to show"
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100/80 p-0.5 text-[11px] tabular-nums"
            >
              {([
                { id: "own", label: "This lot", title: undefined },
                { id: "inputWip", label: "Product's Input WIP", title: "Input WIP of the same product at this gate, not this lot" },
              ] as const).map(({ id, label, title }) => {
                const active = scope === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    title={title}
                    onClick={() => setChosenScope(id)}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors cursor-pointer ${
                      active ? "bg-white text-slate-900 shadow-2xs" : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {label}
                    <span className={active ? "text-slate-500" : "text-slate-400"}>{updates[id].length}</span>
                  </button>
                );
              })}
            </div>
          )}
        />
      </div>
    </>
  );
};
