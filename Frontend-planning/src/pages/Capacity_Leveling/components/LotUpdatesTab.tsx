import React from "react";
import { ArrowRight, MapPin, TriangleAlert } from "lucide-react";
import type { LotStatus } from "../types";
import type { PlanUpdateItem } from "../hooks/api";
import { countUpdates, describeUpdate, lotPlaceText, notNeededText, type LotUpdateGroup, type LotUpdates } from "../utils/lotUpdates";

interface LotUpdatesTabProps {
  /** A real lot has a place on the shop floor; Input WIP has none. */
  isLot: boolean;
  updates: LotUpdates;
  status: LotStatus | null;
  statusFailed: boolean;
  /** The board is loading, so nothing can be applied yet. */
  busy: boolean;
  /** The list of updates is being read again (just after an Apply). */
  checking: boolean;
  onApply: (items: readonly PlanUpdateItem[]) => void;
}

const APPLY_BUTTON =
  "inline-flex h-7.5 shrink-0 items-center rounded-lg px-3 text-[12.5px] font-medium transition-colors cursor-pointer disabled:cursor-default disabled:opacity-50";

const UpdateGroup = ({ group, busy, onApply }: { group: LotUpdateGroup; busy: boolean; onApply: LotUpdatesTabProps["onApply"] }) => (
  <div className="flex items-start gap-3 px-3.5 py-3">
    <div className="flex min-w-0 flex-1 flex-col gap-2.5">
      {group.items.map((item, index) => {
        const text = describeUpdate(item);
        return (
          <div key={item.id} className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {index === 0 && (
                <span className="rounded-md bg-[#eef2ff] px-1.5 py-0.5 text-[11px] font-semibold leading-none text-[#4f46e5]">{group.gate}</span>
              )}
              <span className="font-semibold text-slate-900">{text.title}</span>
              {text.to && (
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  {text.from}
                  <ArrowRight size={12} className="shrink-0 text-slate-400" />
                  <span className="font-semibold text-slate-900">{text.to}</span>
                </span>
              )}
            </div>
            {text.detail && <div className="mt-0.5 text-[12px] leading-snug text-slate-500">{text.detail}</div>}
          </div>
        );
      })}
    </div>
    <button
      type="button"
      disabled={busy}
      onClick={() => onApply(group.items)}
      aria-label={`Apply ${group.gate} updates`}
      className={`${APPLY_BUTTON} border border-slate-200 bg-white text-[#4f46e5] hover:bg-[#eef2ff]`}
    >
      Apply
    </button>
  </div>
);

/** The plan updates of the open card only: the same list and the same Apply as the bell, one lot at a time. */
export const LotUpdatesTab: React.FC<LotUpdatesTabProps> = ({ isLot, updates, status, statusFailed, busy, checking, onApply }) => {
  const notNeeded = status ? notNeededText(status) : null;
  const ownCount = countUpdates(updates.own);
  const hasAny = ownCount > 0 || updates.inputWip.length > 0;
  return (
    <>
      {isLot && (
        <section className="flex flex-col gap-2.5">
          <h5 className="text-[13.5px] font-semibold text-slate-900">Where the lot is now</h5>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5">
            <MapPin size={15} className="shrink-0 text-slate-400" />
            {status ? (
              <>
                <span className="font-semibold text-slate-900">{lotPlaceText(status)}</span>
                {status.inGate && (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700">In gate</span>
                )}
              </>
            ) : (
              <span className="text-slate-500">{statusFailed ? "Unable to load where the lot is." : "Loading…"}</span>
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
        </section>
      )}

      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-3">
          <h5 className="text-[13.5px] font-semibold text-slate-900">{isLot ? "Plan updates of this lot" : "Plan updates of this Input WIP"}</h5>
          {updates.own.length > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onApply(updates.own.flatMap((group) => group.items))}
              className={`${APPLY_BUTTON} bg-[#4f46e5] text-white hover:bg-[#4338ca]`}
            >
              Apply all {updates.own.length} gates
            </button>
          )}
        </div>
        {ownCount > 0 ? (
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {updates.own.map((group) => <UpdateGroup key={group.gate} group={group} busy={busy} onApply={onApply} />)}
          </div>
        ) : (
          <div className="text-slate-500">{checking ? "Checking for updates…" : "The plan is up to date."}</div>
        )}
      </section>

      {updates.inputWip.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <h5 className="text-[13.5px] font-semibold text-slate-900">Input WIP of the same product</h5>
            <span className="shrink-0 text-[12px] text-slate-500">Not this lot</span>
          </div>
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {updates.inputWip.map((group) => <UpdateGroup key={group.gate} group={group} busy={busy} onApply={onApply} />)}
          </div>
        </section>
      )}

      {hasAny && (
        <p className="text-[12px] leading-snug text-slate-500">
          Apply changes the board; press Save to keep it. Moves made before it can no longer be undone.
        </p>
      )}
    </>
  );
};
