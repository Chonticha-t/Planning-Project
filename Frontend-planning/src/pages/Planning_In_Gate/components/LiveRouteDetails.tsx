import { createPortal } from "react-dom";
import { ArrowRight, X } from "lucide-react";
import type { LotItem } from "../../Capacity_Leveling/types";
import { ROUTING_MESSAGES, type LotRouting } from "../hooks/useLotRouting";
import { gateTransitions } from "../utils/routingWindow";
import { Skeleton, SkeletonRegion } from "@/components/Skeleton";

interface Props {
  lot: LotItem; route?: LotRouting; loading: boolean; error?: string;
  retry: () => void; onClose: () => void;
}

export function LiveRouteDetails({ lot, route, loading, error, retry, onClose }: Props) {
  const current = route?.status === "matched" ? route.current : null;
  const transitions = gateTransitions(route?.steps ?? [], lot.gate);
  return createPortal(<div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center p-4" onKeyDown={event => event.key === "Escape" && onClose()}>
    <button type="button" aria-label="Close route backdrop" className="absolute inset-0 bg-slate-900/20" onClick={onClose} />
    <div role="dialog" aria-modal="true" aria-label="Lot routing and current process" className="relative w-[420px] max-w-full max-h-[85vh] overflow-y-auto rounded-2xl border border-base-300 bg-base-100 p-4 text-base-content shadow-2xl">
      <div className="flex justify-between items-center gap-2 text-xs font-bold"><span>{lot.product} · {lot.label}</span><button autoFocus type="button" aria-label="Close gate route" onClick={onClose}><X size={16} /></button></div>
      {loading ? <SkeletonRegion label="Loading routing and current WIP…">
          <div className="mt-3 flex justify-around gap-3 rounded-xl bg-base-200/40 p-3">
            {Array.from({ length: 2 }, (_, i) => <div key={i} className="flex flex-col items-center gap-1.5"><Skeleton className="h-3 w-3 rounded-full" /><Skeleton className="h-3 w-12" /></div>)}
          </div>
          <Skeleton className="mt-3 h-12 w-full rounded-xl" />
          <Skeleton className="mt-3 h-2.5 w-48" />
          <div className="mt-2 space-y-1.5">
            {Array.from({ length: 4 }, (_, i) => <div key={i} className="rounded-xl border border-base-200 bg-base-200/25 px-3 py-2"><Skeleton className="h-3 w-32" /><Skeleton className="mt-1.5 h-2.5 w-24" /></div>)}
          </div>
        </SkeletonRegion>
        : error ? <div role="alert" className="mt-4 text-sm"><p>{error}</p><button type="button" className="btn btn-sm mt-2" onClick={retry}>Retry</button></div>
        : <>
          <div className="mt-3 flex flex-wrap justify-around gap-3 rounded-xl bg-base-200/40 p-3 text-xs font-bold">
            {transitions.length ? transitions.map(transition => <div key={transition.steps[0].seq} className="flex items-center gap-4">
              <span className={current?.gate === transition.from ? "text-[#316be8]" : "text-base-content"}>
                <span className={`block mx-auto mb-1 h-3 w-3 rounded-full ${current?.gate === transition.from ? "bg-[#316be8] ring-4 ring-blue-200" : "bg-base-300"}`} />{transition.from}
              </span><ArrowRight size={14} className="text-base-content/40" />
              <span className={current?.gate === transition.to ? "text-[#316be8]" : "text-base-content/50"}>
                <span className={`block mx-auto mb-1 h-3 w-3 rounded-full ${current?.gate && current.gate === transition.to ? "bg-[#316be8] ring-4 ring-blue-200" : "bg-base-300"}`} />{transition.to || "Route end / unmapped"}
              </span>
            </div>) : <span>{lot.gate}</span>}
          </div>
          {current ? <div className="mt-3 rounded-xl border border-[#316be8]/40 bg-[#e6f0fd]/60 p-3 text-xs">
            <strong>Current: {current.process || "—"}</strong><div>Gate: {current.gate || "—"}{current.stepInGate && current.totalInGate ? ` · Step ${current.stepInGate}/${current.totalInGate}` : ""}</div>
            {current.gate !== lot.gate && <p className="mt-1">The lot is currently outside the selected gate ({lot.gate}).</p>}
          </div> : <div role="status" className="mt-3 text-xs text-amber-700">
            {route?.observed?.process && <p className="font-bold mb-1">WIP process: {route.observed.factory ? `${route.observed.factory} · ` : ""}{route.observed.process}</p>}
            {ROUTING_MESSAGES[route?.status ?? ""] ?? "The saved card represents multiple or unsupported identities. Current position cannot be confirmed."}
          </div>}
          <div className="mt-3 text-[11px] font-bold uppercase text-base-content/55">Processes before entering the next gate</div>
          {!transitions.length && <p className="mt-2 text-xs text-base-content/60">No routing processes found for the selected gate ({lot.gate}).</p>}
          {transitions.map(transition => {
            const index = current ? transition.steps.findIndex(step => step.seq === current.seq) : -1;
            const start = Math.max(0, index - 30);
            return <section key={transition.steps[0].seq} aria-label={`${transition.from} to ${transition.to || "route end"}`}>
              <h4 className="mt-3 text-xs font-bold">{transition.from} → {transition.to || "Route end / unmapped"}</h4>
          <ol className="mt-2 space-y-1.5">{transition.steps.slice(start, start + 100).map(step => <li key={step.seq} data-routing-process data-current-process={current?.seq === step.seq ? "true" : undefined} className={`rounded-xl px-3 py-2 text-xs ${current?.seq === step.seq ? "border border-[#316be8]/40 bg-[#e6f0fd]/80" : "border border-base-200 bg-base-200/25"}`}>
            <div className="flex items-center gap-2"><span className={`h-2 w-2 shrink-0 rounded-full ${current?.seq === step.seq ? "bg-[#316be8] ring-2 ring-blue-200" : "bg-base-300"}`} /><strong>{step.process || step.processId || "Unnamed process"}</strong>{current?.seq === step.seq && <span className="ml-auto font-bold text-[#316be8]">Current</span>}</div>
            <div className="mt-1 text-base-content/55">Seq {step.seq} · {step.gate || "Unmapped gate"}{step.stepInGate && step.totalInGate ? ` · ${step.stepInGate}/${step.totalInGate}` : ""}</div>
          </li>)}</ol>
          {transition.steps.length > 100 && <p className="mt-2 text-xs text-base-content/55">Showing positions {start + 1}–{Math.min(start + 100, transition.steps.length)} of {transition.steps.length} within this gate.</p>}
            </section>;
          })}
          <dl className="grid grid-cols-2 gap-2 mt-4 text-xs"><dt>Entered current process</dt><dd>{current?.enteredAt || route?.observed?.enteredAt || "Unavailable"}</dd><dt>Saved planned arrival</dt><dd>{lot.plannedDate}</dd></dl>        </>}
    </div>
  </div>, document.body);
}
