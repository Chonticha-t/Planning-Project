import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { PackagePlus, Search, X } from "lucide-react";
import type { SourceCheckLot } from "../hooks/api";

interface UpdateLotsModalProps {
  isOpen: boolean;
  busy: boolean;
  lots: SourceCheckLot[];
  beyondRangeCount?: number;
  dateRangeText?: string;
  draftChangesCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}

const formatTypeLabel = (processGroup: string | null, prdCategory: string | null): string => {
  if (processGroup === "EFPC_GEN") return "FPC-GEN";
  if (processGroup === "EFPC_AUTO") return "FPC-AUTO";
  if (processGroup === "SMT") return "SMT";
  if (processGroup) return processGroup;
  if (prdCategory) return prdCategory;
  return "—";
};

const typeBadgeClass = (processGroup: string | null, prdCategory: string | null): string => {
  const key = processGroup || prdCategory || "";
  if (key === "EFPC_GEN") return "bg-indigo-50 text-indigo-700 border-indigo-200";
  if (key === "EFPC_AUTO") return "bg-violet-50 text-violet-700 border-violet-200";
  if (key === "SMT" || key === "FULL") return "bg-teal-50 text-teal-700 border-teal-200";
  return "bg-base-200/70 text-base-content/75 border-base-300";
};

const formatDate = (value: string) => {
  if (!value) return "—";
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("DD/MM/YYYY") : value;
};

export const UpdateLotsModal: React.FC<UpdateLotsModalProps> = ({
  isOpen,
  busy,
  lots,
  beyondRangeCount = 0,
  dateRangeText,
  draftChangesCount,
  onCancel,
  onConfirm,
}) => {
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setSearch("");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, busy, onCancel]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return lots;
    return lots.filter((item) =>
      item.prdName.toLowerCase().includes(q) ||
      item.lotNo.toLowerCase().includes(q) ||
      item.gate.toLowerCase().includes(q) ||
      item.dueDate.toLowerCase().includes(q) ||
      formatTypeLabel(item.processGroup, item.prdCategory).toLowerCase().includes(q)
    );
  }, [lots, search]);

  const distinctLots = useMemo(() => new Set(lots.map((item) => item.lotNo)).size, [lots]);

  if (!isOpen || typeof document === "undefined") return null;

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-lots-title"
        aria-busy={busy}
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-base-300 bg-base-200/40 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <PackagePlus size={18} />
            </div>
            <div>
              <h3 id="update-lots-title" className="text-base font-bold leading-tight text-base-content">
                Update New Lots from Summary Gate (+{lots.length})
              </h3>
              <p className="mt-0.5 text-xs text-base-content/60">
                {distinctLots} physical lot(s) · {lots.length} gate arrival(s)
                {dateRangeText ? ` within ${dateRangeText}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close update lots modal"
            className="btn btn-sm btn-ghost btn-square h-8 w-8 rounded-lg text-base-content/60 hover:text-base-content cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-base-content/75">
              {draftChangesCount > 0
                ? `Your ${draftChangesCount} unsaved draft change(s) will be kept. Capacity % Load will recalculate immediately.`
                : "New lots will be placed on their Summary Gate arrival dates and Capacity % Load will recalculate immediately."}
            </p>
            {lots.length > 6 && (
              <label className="relative flex items-center">
                <Search size={13} className="pointer-events-none absolute left-2.5 text-base-content/45" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter prd, lot, due, type..."
                  className="input input-xs h-8 w-52 rounded-lg border-base-300 bg-base-100 pl-8 pr-2.5 text-xs"
                />
              </label>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-base-300">
            <table className="table table-xs table-pin-rows w-full tabular-nums">
              <thead>
                <tr className="bg-base-200/70 text-[11px] font-bold text-base-content/75">
                  <th>Product (PRD)</th>
                  <th>Lot No.</th>
                  <th>SO Due</th>
                  <th>Type</th>
                  <th>Gate</th>
                  <th>Arrive By</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.key} className="hover:bg-base-200/40">
                    <td className="font-semibold text-base-content">{item.prdName || "—"}</td>
                    <td className="font-mono text-xs font-semibold text-primary">{item.lotNo}</td>
                    <td className="whitespace-nowrap">{formatDate(item.dueDate)}</td>
                    <td className="whitespace-nowrap">
                      <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${typeBadgeClass(item.processGroup, item.prdCategory)}`}>
                        {formatTypeLabel(item.processGroup, item.prdCategory)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap font-semibold">{item.gate}</td>
                    <td className="whitespace-nowrap text-base-content/75">{formatDate(item.arriveBy)}</td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-xs text-base-content/55">
                      No matching lots found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-base-300 bg-base-200/30 px-6 py-4">
          <div className="min-w-0 flex-1 text-[11px] text-base-content/60">
            {beyondRangeCount > 0 && (
              <span>
                +{beyondRangeCount.toLocaleString()} arrival(s) outside {dateRangeText || "the 28-day window"} will also be synced in the background.
              </span>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="btn btn-sm h-9 px-4 rounded-xl border border-base-300 bg-base-100 hover:bg-base-200 text-xs font-semibold text-base-content cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || lots.length === 0}
              onClick={onConfirm}
              className="btn btn-sm h-9 px-5 rounded-xl border-0 bg-sky-600 hover:bg-sky-700 text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <PackagePlus size={14} />
              <span>{busy ? "Updating…" : `Confirm & Update Lots (+${lots.length})`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
