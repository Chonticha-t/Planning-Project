import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Search, X } from "lucide-react";
import { SkeletonTable } from "@/components/Skeleton";
import {
  fetchProductWipRouting,
  getCachedProductWipRouting,
  toApiFailure,
  type ProductWipRoutingData,
} from "../hooks/api";
import "../darkTheme.css";

interface ProductWipRoutingModalProps {
  isOpen: boolean;
  prdName: string;
  lotNo?: string | null;
  /** Optional gate name to highlight matching routing steps (e.g. from Planning In Gate). */
  highlightGate?: string | null;
  onClose: () => void;
}

const canonicalGateName = (name?: string | null): string => {
  const normalized = (name ?? "").trim().toUpperCase();
  if (normalized === "MMOT1") return "MMOT";
  if (normalized === "MBLK1") return "MBLK";
  return normalized;
};

export const ProductWipRoutingModal: React.FC<ProductWipRoutingModalProps> = ({
  isOpen,
  prdName,
  lotNo,
  highlightGate,
  onClose,
}) => {
  const [data, setData] = useState<ProductWipRoutingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyWithWip, setOnlyWithWip] = useState(false);
  const [query, setQuery] = useState("");
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);
  const currentRowRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    if (!isOpen || !prdName) return;
    setError(null);
    setOnlyWithWip(false);
    setQuery("");
    setExpandedSeq(null);

    const cached = getCachedProductWipRouting(prdName, lotNo);
    if (cached) {
      setData(cached);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setData(null);
    setLoading(true);
    fetchProductWipRouting(prdName, lotNo, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(toApiFailure(err).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [isOpen, prdName, lotNo]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (data && currentRowRef.current && !query) {
      currentRowRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [data, onlyWithWip, query]);

  const allRows = useMemo(() => data?.rows ?? [], [data]);
  const targetGate = canonicalGateName(highlightGate);
  const activeStepCount = useMemo(() => allRows.filter((r) => r.lotCount > 0).length, [allRows]);
  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((r) => {
      if (onlyWithWip && r.lotCount === 0 && !r.isCurrentLot) return false;
      if (!q) return true;
      return (
        r.procDisp.toLowerCase().includes(q) ||
        r.factoryDesc.toLowerCase().includes(q) ||
        r.gateName.toLowerCase().includes(q) ||
        String(r.seq).includes(q)
      );
    });
  }, [allRows, onlyWithWip, query]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="planning-summary-gate leveling-theme fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Routing WIP for ${prdName}`}
        className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-[560px] max-h-[84vh] flex flex-col overflow-hidden text-slate-900 tabular-nums"
      >
        {/* Formal Header */}
        <div className="px-6 pt-5 pb-4 border-b border-slate-200 bg-white space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[15px] font-bold text-slate-900 truncate">{prdName}</h3>
                <span className="shrink-0 rounded bg-[#4f46e5] px-2 py-0.5 text-[10px] font-bold text-white">
                  {data?.totalLots ?? 0} Lots
                </span>
              </div>
              {lotNo && (
                <div className="mt-1 font-mono text-[11.5px] font-semibold text-slate-600">{lotNo}</div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          {/* Filter + Search row */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setOnlyWithWip(false)}
                className={`rounded-md px-3 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer ${
                  !onlyWithWip ? "bg-[#4f46e5] text-white" : "text-slate-700 hover:text-slate-900"
                }`}
              >
                All ({allRows.length})
              </button>
              <button
                type="button"
                onClick={() => setOnlyWithWip(true)}
                className={`rounded-md px-3 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer ${
                  onlyWithWip ? "bg-[#4f46e5] text-white" : "text-slate-700 hover:text-slate-900"
                }`}
              >
                Has WIP ({activeStepCount})
              </button>
            </div>

            <div className="relative flex-1 max-w-[210px]">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search process..."
                className="w-full h-7.5 rounded-lg border border-slate-200 bg-white pl-7.5 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#4f46e5]"
              />
            </div>
          </div>
        </div>

        {/* Clean Formal Table with comfortable left/right breathing room */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-white px-6 py-4">
          {loading ? (
            // Only while there is no routing yet (a cached routing opens without loading)
            <SkeletonTable rows={10} cols={4} bordered={false} rowHeight="h-9"
              label="Loading routing…" className="rounded-lg border border-slate-200" />
          ) : error ? (
            <div className="py-10 text-center text-xs font-medium text-rose-700">{error}</div>
          ) : visibleRows.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              {query ? "No matching process." : onlyWithWip ? "No active WIP lots." : "No routing found."}
            </div>
          ) : (
            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <table className="w-full text-xs border-collapse text-slate-900">
                <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wide text-slate-800">
                  <tr>
                    <th className="py-2.5 pl-4 pr-2 text-center w-16">No</th>
                    <th className="py-2.5 px-3 text-left">Process</th>
                    <th className="py-2.5 px-3 text-center w-20">Factory</th>
                    <th className="py-2.5 pl-2 pr-4 text-right w-24">Lots</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleRows.map((row) => {
                    const isExpanded = expandedSeq === row.seq && row.lotCount > 0;
                    const rowGate = canonicalGateName(row.gateName);
                    const isTargetGate = Boolean(targetGate && rowGate === targetGate);
                    return (
                      <React.Fragment key={row.seq}>
                        <tr
                          ref={row.isCurrentLot ? currentRowRef : undefined}
                          aria-current={row.isCurrentLot ? "step" : undefined}
                          className={`transition-colors ${
                            row.isCurrentLot
                              ? "bg-[#eef2ff] hover:bg-[#e0e7ff]"
                              : "bg-white hover:bg-slate-50"
                          }`}
                        >
                          <td
                            className={`py-2 pl-4 pr-2 text-center font-mono text-xs font-medium text-slate-900 ${
                              row.isCurrentLot ? "shadow-[inset_3px_0_0_#4f46e5]" : ""
                            }`}
                          >
                            {row.seq}
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-slate-900">{row.procDisp}</span>
                              {isTargetGate && (
                                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9.5px] font-bold text-sky-800 leading-none">
                                  {highlightGate}
                                </span>
                              )}
                              {row.isCurrentLot && (
                                <span className="rounded bg-[#4f46e5] px-1.5 py-0.5 text-[9.5px] font-bold text-white leading-none">
                                  Current
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center text-xs font-medium text-slate-900">
                            {row.factoryDesc || "-"}
                          </td>
                          <td className="py-2 pl-2 pr-4 text-right">
                            {row.lotCount > 0 ? (
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() => setExpandedSeq(isExpanded ? null : row.seq)}
                                title="Click to view lot numbers"
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-xs font-bold transition-colors cursor-pointer ${
                                  isExpanded
                                    ? "bg-[#3730a3] text-white"
                                    : "bg-[#4f46e5] text-white hover:bg-[#4338ca]"
                                }`}
                              >
                                <span>{row.lotCount}</span>
                                <ChevronDown
                                  size={11}
                                  className={`transition-transform ${isExpanded ? "rotate-180" : ""}`}
                                />
                              </button>
                            ) : (
                              <span className="text-xs font-medium text-slate-900 pr-2">0</span>
                            )}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-100">
                            <td colSpan={4} className="px-4 py-3">
                              {(row.lots ?? []).length === 0 ? (
                                <div className="text-xs text-slate-600">
                                  Restart Backend to load lot numbers.
                                </div>
                              ) : (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {(row.lots ?? []).map((item) => {
                                    const isThis = Boolean(lotNo && item.lot === lotNo.trim());
                                    const isHold = item.status?.trim().toUpperCase() === "HOLD";
                                    return (
                                      <div
                                        key={item.lot}
                                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                                          isThis
                                            ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                                            : "border-slate-300 bg-white text-slate-900"
                                        }`}
                                      >
                                        <span className="font-mono font-bold select-all truncate">{item.lot}</span>
                                        {isHold && (
                                          <span className="shrink-0 rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-bold text-white leading-none">
                                            HOLD
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
