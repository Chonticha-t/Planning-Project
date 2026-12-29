import React from "react";
import { ArrowRight, AlertTriangle, CheckCircle2, Hand } from "lucide-react";
import type { OrderDiff, OrderMove } from "../types";
import { pinChangeText, type PinChange } from "../utils/lotPins";

/** One lot put on a line by hand, or given back to the board */
export const PinLine: React.FC<{ change: PinChange }> = ({ change }) => (
  <li className="flex items-center justify-between gap-3 rounded px-1 py-1.5 text-xs tabular-nums transition-colors hover:bg-base-200/40">
    <div className="flex min-w-0 items-center gap-2">
      <Hand size={12} aria-hidden className="shrink-0 text-teal-700" />
      <span className="shrink-0 font-semibold text-base-content">{change.lotId}</span>
      {change.product && <span className="truncate text-[11px] text-base-content/50">· {change.product}</span>}
    </div>
    <span className="shrink-0 font-semibold text-base-content/75">{pinChangeText(change)}</span>
  </li>
);

/** One moved lot: ↑ / ↓  from → to */
export const MoveLine: React.FC<{ move: OrderMove }> = ({ move }) => {
  const up = move.to < move.from;
  return (
    <li className="flex items-center justify-between py-1.5 px-1 text-xs tabular-nums hover:bg-base-200/40 rounded transition-colors">
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`text-xs font-bold shrink-0 ${up ? "text-[#316be8]" : "text-base-content/40"}`}
          title={up ? "Moved up" : "Moved down"}
        >
          {up ? "↑" : "↓"}
        </span>
        <span className="font-semibold text-base-content shrink-0 tabular-nums">
          {move.lotId}
        </span>
        {move.product && (
          <span className="text-base-content/50 text-[11px] truncate">
            · {move.product}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5 shrink-0 text-xs">
        <span className="text-base-content/50 font-medium">{move.from}</span>
        <ArrowRight size={11} className="text-base-content/30" />
        <span className={`font-bold ${up ? "text-[#316be8]" : "text-base-content"}`}>{move.to}</span>
      </div>
    </li>
  );
};

/** Capacity effect badges (red line) */
export const CapacityEffect: React.FC<{ diff: Pick<OrderDiff, "pushedOut" | "nowFit"> }> = ({ diff }) => (
  <>
    {diff.pushedOut.length > 0 && (
      <div className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
        <AlertTriangle size={13} className="mt-px shrink-0" />
        <span>
          <b>{diff.pushedOut.join(", ")}</b> {diff.pushedOut.length === 1 ? "no longer fits" : "no longer fit"} today →
          next day / OT
        </span>
      </div>
    )}
    {diff.nowFit.length > 0 && (
      <div className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800">
        <CheckCircle2 size={13} className="mt-px shrink-0" />
        <span>
          <b>{diff.nowFit.join(", ")}</b> {diff.nowFit.length === 1 ? "now fits" : "now fit"} today
        </span>
      </div>
    )}
  </>
);
