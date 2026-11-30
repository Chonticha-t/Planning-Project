import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { PackagePlus, Search, X } from "lucide-react";
import type { SourceCheckLot } from "../hooks/api";
import type { ProcessCategory } from "../types";

interface UpdateLotsModalProps {
  isOpen: boolean;
  busy: boolean;
  lots: SourceCheckLot[];
  dateRangeText?: string;
  draftChangesCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}

interface GroupedNewLot {
  lotNo: string;
  prdName: string;
  dueDate: string;
  processGroup: string | null;
  prdCategory: string | null;
  earliestArriveBy: string;
  hasFpcGate: boolean;
  hasSmtGate: boolean;
}

const SMT_GATES = new Set(["MMOT", "MBLK", "MFIN"]);

const GROUP_TABS: { value: ProcessCategory; label: string }[] = [
  { value: "ALL", label: "ALL" },
  { value: "EFPC_GEN", label: "FPC-GEN" },
  { value: "EFPC_AUTO", label: "FPC-AUTO" },
  { value: "SMT", label: "SMT" },
];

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
  if (key === "EFPC_GEN") return "bg-indigo-600 text-white";
  if (key === "EFPC_AUTO") return "bg-violet-600 text-white";
  if (key === "SMT" || key === "FULL") return "bg-teal-600 text-white";
  return "bg-slate-600 text-white";
};

const formatDateFull = (value: string) => {
  if (!value) return "—";
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("DD/MM/YYYY") : value;
};

const matchesGroupTab = (item: GroupedNewLot, tab: ProcessCategory): boolean => {
  if (tab === "ALL") return true;
  if (tab === "SMT") return item.hasSmtGate || item.processGroup === "SMT";
  return item.hasFpcGate && item.processGroup === tab;
};

export const UpdateLotsModal: React.FC<UpdateLotsModalProps> = ({
  isOpen,
  busy,
  lots,
  dateRangeText,
  draftChangesCount,
  onCancel,
  onConfirm,
}) => {
  const [search, setSearch] = useState("");
  const [groupTab, setGroupTab] = useState<ProcessCategory>("ALL");

  useEffect(() => {
    if (!isOpen) return;
    setSearch("");
    setGroupTab("ALL");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, busy, onCancel]);

  // Collapse per-gate arrivals into 1 row per physical Lot.
  const groupedLots = useMemo<GroupedNewLot[]>(() => {
    const map = new Map<string, GroupedNewLot>();
    for (const item of lots) {
      const lotNo = item.lotNo.trim();
      if (!lotNo) continue;
      let entry = map.get(lotNo);
      if (!entry) {
        entry = {
          lotNo,
          prdName: item.prdName || "",
          dueDate: item.dueDate || "",
          processGroup: item.processGroup,
          prdCategory: item.prdCategory,
          earliestArriveBy: item.arriveBy || "",
          hasFpcGate: false,
          hasSmtGate: false,
        };
        map.set(lotNo, entry);
      }
      if (!entry.prdName && item.prdName) entry.prdName = item.prdName;
      if (item.dueDate && (!entry.dueDate || item.dueDate < entry.dueDate)) {
        entry.dueDate = item.dueDate;
      }
      if (item.arriveBy && (!entry.earliestArriveBy || item.arriveBy < entry.earliestArriveBy)) {
        entry.earliestArriveBy = item.arriveBy;
      }
      if (SMT_GATES.has(item.gate)) entry.hasSmtGate = true;
      else entry.hasFpcGate = true;
    }
    return [...map.values()].sort(
      (a, b) =>
        a.earliestArriveBy.localeCompare(b.earliestArriveBy) ||
        a.lotNo.localeCompare(b.lotNo)
    );
  }, [lots]);

  const tabCounts = useMemo(
    () =>
      Object.fromEntries(
        GROUP_TABS.map(({ value }) => [
          value,
          groupedLots.filter((item) => matchesGroupTab(item, value)).length,
        ])
      ) as Record<ProcessCategory, number>,
    [groupedLots]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groupedLots.filter((item) => {
      if (!matchesGroupTab(item, groupTab)) return false;
      if (!q) return true;
      return (
        item.prdName.toLowerCase().includes(q) ||
        item.lotNo.toLowerCase().includes(q) ||
        item.dueDate.toLowerCase().includes(q) ||
        formatTypeLabel(item.processGroup, item.prdCategory).toLowerCase().includes(q)
      );
    });
  }, [groupedLots, groupTab, search]);

  if (!isOpen || typeof document === "undefined") return null;

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-lots-title"
        aria-busy={busy}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-base-300 bg-base-200/40 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-xs">
              <PackagePlus size={18} />
            </div>
            <div>
              <h3 id="update-lots-title" className="text-base font-bold leading-tight text-base-content">
                Update New Lots from Summary Gate (+{groupedLots.length})
              </h3>
              <p className="mt-0.5 text-xs text-base-content/60">
                {groupedLots.length} new lot(s)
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
          {draftChangesCount > 0 && (
            <p className="text-xs text-base-content/75">
              Your {draftChangesCount} unsaved draft change(s) will be kept.
            </p>
          )}

          {/* Group Filter Tabs & Search */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Filter new lots by process group"
              className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-200/80 p-0.5 tabular-nums"
            >
              {GROUP_TABS.map(({ value, label }) => {
                const count = tabCounts[value];
                const active = groupTab === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setGroupTab(value)}
                    className={`inline-flex h-full items-center gap-1 rounded-md px-2.5 text-xs font-bold transition-colors cursor-pointer ${
                      active
                        ? "bg-sky-600 text-white shadow-xs"
                        : "text-base-content/70 hover:bg-base-300/60"
                    }`}
                  >
                    <span>{label}</span>
                    <span className={`text-[10.5px] ${active ? "text-white/90" : "text-base-content/50"}`}>
                      ({count})
                    </span>
                  </button>
                );
              })}
            </div>

            {groupedLots.length > 5 && (
              <label className="relative flex items-center">
                <Search size={13} className="pointer-events-none absolute left-2.5 text-base-content/45" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter prd, lot, due, type..."
                  className="input input-xs h-8 w-48 rounded-lg border-base-300 bg-base-100 pl-8 pr-2.5 text-xs"
                />
              </label>
            )}
          </div>

          {/* 1 Row = 1 Physical Lot */}
          <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-base-300">
            <table className="table table-xs table-pin-rows w-full tabular-nums">
              <thead>
                <tr className="bg-base-200/70 text-[11px] font-bold text-base-content/75">
                  <th>Product (PRD)</th>
                  <th>Lot No.</th>
                  <th>SO Due</th>
                  <th>Type</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.lotNo} className="hover:bg-base-200/40">
                    <td className="font-semibold text-base-content whitespace-nowrap">{item.prdName || "—"}</td>
                    <td className="font-mono text-xs font-bold text-primary whitespace-nowrap">{item.lotNo}</td>
                    <td className="whitespace-nowrap">{formatDateFull(item.dueDate)}</td>
                    <td className="whitespace-nowrap">
                      <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-bold ${typeBadgeClass(item.processGroup, item.prdCategory)}`}>
                        {formatTypeLabel(item.processGroup, item.prdCategory)}
                      </span>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-xs text-base-content/55">
                      No matching lots found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-base-300 bg-base-200/30 px-6 py-4">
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
            disabled={busy || groupedLots.length === 0}
            onClick={onConfirm}
            className="btn btn-sm h-9 px-5 rounded-xl border-0 bg-sky-600 hover:bg-sky-700 text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
          >
            <PackagePlus size={14} />
            <span>{busy ? "Updating…" : `Confirm & Update Lots (+${groupedLots.length})`}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
