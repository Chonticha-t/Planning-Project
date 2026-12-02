import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { ArrowRight, PackagePlus, Search, X } from "lucide-react";
import type { DateShiftDirection, PendingLotChangeType, PendingSourceLot } from "../hooks/api";
import type { ProcessCategory } from "../types";
import { GatePicker } from "./GatePicker";

export interface UpdateLotsSelection {
  gates: string[];
  /** Per-gate selected lot numbers; omitted for gates with 0 pending lots (full gate refresh). */
  syncLotsByGate: Record<string, string[]>;
  /** Total unique physical lots selected across the chosen gates. */
  selectedLotCount: number;
}

interface UpdateLotsModalProps {
  isOpen: boolean;
  busy: boolean;
  lots: PendingSourceLot[];
  dateRangeText?: string;
  draftChangesCount: number;
  /** Every leveled gate, in board order. */
  gates: readonly string[];
  currentGate: string;
  onCancel: () => void;
  /** The chosen gates and per-gate lot numbers to pull from Summary Gate. */
  onConfirm: (selection: UpdateLotsSelection) => void;
}

type ChangeFilter = "all" | PendingLotChangeType;

interface GroupedPendingLot {
  lotNo: string;
  prdName: string;
  dueDate: string;
  processGroup: string | null;
  prdCategory: string | null;
  earliestArriveBy: string;
  hasFpcGate: boolean;
  hasSmtGate: boolean;
  gates: string[];
  changeType: PendingLotChangeType;
  shiftDirection: DateShiftDirection | null;
  oldArriveBy: string | null;
  newArriveBy: string | null;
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

const formatDateShort = (value: string | null) => {
  if (!value) return "—";
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("DD/MM") : value;
};

const shiftPriority = (dir: DateShiftDirection | null): number => {
  if (dir === "earlier") return 0;
  if (dir === "later") return 1;
  return 2;
};

const sortPriority = (item: GroupedPendingLot): number => {
  if (item.changeType === "new_lot") return 0;
  if (item.shiftDirection === "earlier") return 1;
  if (item.shiftDirection === "later") return 2;
  return 3;
};

const matchesGroupTab = (item: GroupedPendingLot, tab: ProcessCategory): boolean => {
  if (tab === "ALL") return true;
  if (tab === "SMT") return item.hasSmtGate || item.processGroup === "SMT";
  return item.hasFpcGate && item.processGroup === tab;
};

const matchesChangeTab = (item: GroupedPendingLot, tab: ChangeFilter): boolean => {
  if (tab === "all") return true;
  return item.changeType === tab;
};

export const UpdateLotsModal: React.FC<UpdateLotsModalProps> = ({
  isOpen,
  busy,
  lots,
  dateRangeText,
  draftChangesCount,
  gates,
  currentGate,
  onCancel,
  onConfirm,
}) => {
  const [search, setSearch] = useState("");
  // Gates with waiting lots start selected; any gate can be updated (for example to drop finished lots).
  const lotsByGate = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const item of lots) {
      const lotNo = item.lotNo.trim();
      if (!lotNo) continue;
      counts.set(item.gate, (counts.get(item.gate) ?? new Set()).add(lotNo));
    }
    return counts;
  }, [lots]);
  const [selectedGates, setSelectedGates] = useState<ReadonlySet<string>>(new Set());
  const [selectedLotNos, setSelectedLotNos] = useState<ReadonlySet<string>>(new Set());
  const pendingGateKey = gates.filter((gate) => lotsByGate.has(gate)).join("|");
  const allPendingLotNos = useMemo(() => {
    const set = new Set<string>();
    for (const item of lots) {
      const lotNo = item.lotNo.trim();
      if (lotNo) set.add(lotNo);
    }
    return set;
  }, [lots]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedGates(new Set(pendingGateKey ? pendingGateKey.split("|") : [currentGate]));
    setSelectedLotNos(new Set(allPendingLotNos));
    setSearch("");
    setGroupTab("ALL");
    setChangeTab("all");
    // Only reset selection & filters when the modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const chosenGates = gates.filter((gate) => selectedGates.has(gate));
  const [groupTab, setGroupTab] = useState<ProcessCategory>("ALL");
  const [changeTab, setChangeTab] = useState<ChangeFilter>("all");
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, busy, onCancel]);

  // Collapse per-gate arrivals on the currently chosen gates into 1 row per physical Lot.
  const groupedLots = useMemo<GroupedPendingLot[]>(() => {
    const map = new Map<string, GroupedPendingLot>();
    for (const item of lots) {
      if (!selectedGates.has(item.gate)) continue;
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
          gates: [],
          changeType: item.changeType,
          shiftDirection: item.shiftDirection,
          oldArriveBy: item.oldArriveBy,
          newArriveBy: item.changeType === "date_changed" ? item.arriveBy : null,
        };
        map.set(lotNo, entry);
      }
      if (!entry.gates.includes(item.gate)) entry.gates.push(item.gate);
      if (!entry.prdName && item.prdName) entry.prdName = item.prdName;
      if (item.dueDate && (!entry.dueDate || item.dueDate < entry.dueDate)) {
        entry.dueDate = item.dueDate;
      }
      if (item.arriveBy && (!entry.earliestArriveBy || item.arriveBy < entry.earliestArriveBy)) {
        entry.earliestArriveBy = item.arriveBy;
      }
      if (SMT_GATES.has(item.gate)) entry.hasSmtGate = true;
      else entry.hasFpcGate = true;

      // For date_changed lots, keep the highest-priority representative shift (earlier > later > changed, then earliest new date).
      if (item.changeType === "date_changed") {
        entry.changeType = "date_changed";
        const curPrio = shiftPriority(entry.shiftDirection);
        const nextPrio = shiftPriority(item.shiftDirection);
        if (
          nextPrio < curPrio ||
          (nextPrio === curPrio && item.arriveBy && (!entry.newArriveBy || item.arriveBy < entry.newArriveBy))
        ) {
          entry.shiftDirection = item.shiftDirection;
          entry.oldArriveBy = item.oldArriveBy;
          entry.newArriveBy = item.arriveBy;
        }
      }
    }
    return [...map.values()].sort(
      (a, b) =>
        sortPriority(a) - sortPriority(b) ||
        a.earliestArriveBy.localeCompare(b.earliestArriveBy) ||
        a.lotNo.localeCompare(b.lotNo)
    );
  }, [lots, selectedGates]);

  const changeCounts = useMemo(() => {
    let newLot = 0;
    let dateChanged = 0;
    for (const item of groupedLots) {
      if (item.changeType === "new_lot") newLot += 1;
      else dateChanged += 1;
    }
    return { all: groupedLots.length, new_lot: newLot, date_changed: dateChanged };
  }, [groupedLots]);

  const changeFiltered = useMemo(
    () => groupedLots.filter((item) => matchesChangeTab(item, changeTab)),
    [groupedLots, changeTab]
  );

  const tabCounts = useMemo(
    () =>
      Object.fromEntries(
        GROUP_TABS.map(({ value }) => [
          value,
          changeFiltered.filter((item) => matchesGroupTab(item, value)).length,
        ])
      ) as Record<ProcessCategory, number>,
    [changeFiltered]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return changeFiltered.filter((item) => {
      if (!matchesGroupTab(item, groupTab)) return false;
      if (!q) return true;
      const changeText =
        item.changeType === "new_lot"
          ? "new"
          : item.shiftDirection === "earlier"
            ? "earlier date changed"
            : item.shiftDirection === "later"
              ? "later date changed"
              : "date changed";
      return (
        item.prdName.toLowerCase().includes(q) ||
        item.lotNo.toLowerCase().includes(q) ||
        item.dueDate.toLowerCase().includes(q) ||
        formatTypeLabel(item.processGroup, item.prdCategory).toLowerCase().includes(q) ||
        changeText.includes(q)
      );
    });
  }, [changeFiltered, groupTab, search]);

  const visibleSelectedCount = useMemo(
    () => filtered.filter((item) => selectedLotNos.has(item.lotNo)).length,
    [filtered, selectedLotNos]
  );
  const allVisibleSelected = filtered.length > 0 && visibleSelectedCount === filtered.length;
  const someVisibleSelected = visibleSelectedCount > 0 && visibleSelectedCount < filtered.length;

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleLot = (lotNo: string) => {
    setSelectedLotNos((prev) => {
      const next = new Set(prev);
      if (next.has(lotNo)) next.delete(lotNo);
      else next.add(lotNo);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedLotNos((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const item of filtered) next.delete(item.lotNo);
      } else {
        for (const item of filtered) next.add(item.lotNo);
      }
      return next;
    });
  };

  // Compute the exact gates + per-gate lot lists that will be sent on Confirm.
  const selection = useMemo<UpdateLotsSelection>(() => {
    const syncLotsByGate: Record<string, string[]> = {};
    const effectiveGates: string[] = [];
    const uniqueLots = new Set<string>();

    for (const gate of chosenGates) {
      const pendingOnGate = lotsByGate.get(gate);
      if (!pendingOnGate || pendingOnGate.size === 0) {
        // Gate with 0 pending lots was chosen explicitly (e.g. to refresh finished lots): run full sync.
        effectiveGates.push(gate);
        continue;
      }
      const checkedOnGate = [...pendingOnGate].filter((lotNo) => selectedLotNos.has(lotNo)).sort();
      if (checkedOnGate.length > 0) {
        effectiveGates.push(gate);
        syncLotsByGate[gate] = checkedOnGate;
        for (const lotNo of checkedOnGate) uniqueLots.add(lotNo);
      }
    }

    return {
      gates: effectiveGates,
      syncLotsByGate,
      selectedLotCount: uniqueLots.size,
    };
  }, [chosenGates, lotsByGate, selectedLotNos]);

  if (!isOpen || typeof document === "undefined") return null;

  const confirmLabel = busy
    ? "Updating…"
    : selection.selectedLotCount > 0
      ? `Update ${selection.selectedLotCount} ${selection.selectedLotCount === 1 ? "Lot" : "Lots"} · ${
          selection.gates.length === 1 ? selection.gates[0] : `${selection.gates.length} gates`
        }`
      : selection.gates.length === 1
        ? `Update Lots · ${selection.gates[0]}`
        : `Update Lots · ${selection.gates.length} gates`;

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
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-xs">
              <PackagePlus size={18} />
            </div>
            <div>
              <h3 id="update-lots-title" className="text-base font-bold leading-tight text-base-content">
                Update Lots from Summary Gate (+{groupedLots.length})
              </h3>
              <p className="mt-0.5 text-xs text-base-content/65">
                <span className="font-semibold text-sky-700">{changeCounts.new_lot} new lot(s)</span>
                {" · "}
                <span className="font-semibold text-amber-700">{changeCounts.date_changed} date changed</span>
                {dateRangeText ? ` (${dateRangeText})` : ""}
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
          <GatePicker label="Gates to update" gates={gates} selected={selectedGates} onChange={setSelectedGates}
            currentGate={currentGate} disabled={busy}
            detail={(gate) => (lotsByGate.get(gate)?.size ? `+${lotsByGate.get(gate)!.size}` : null)} />

          {/* Change Type Tabs (New Lot vs Date Changed) + Search */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Filter by change type"
              className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-base-content/9 bg-base-200/80 p-0.5 tabular-nums"
            >
              {(
                [
                  { value: "all" as ChangeFilter, label: "All", count: changeCounts.all, activeClass: "bg-slate-800 text-white" },
                  { value: "new_lot" as ChangeFilter, label: "New Lot", count: changeCounts.new_lot, activeClass: "bg-sky-600 text-white" },
                  { value: "date_changed" as ChangeFilter, label: "Date Changed", count: changeCounts.date_changed, activeClass: "bg-amber-600 text-white" },
                ]
              ).map(({ value, label, count, activeClass }) => {
                const active = changeTab === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setChangeTab(value)}
                    className={`inline-flex h-full items-center gap-1 rounded-md px-2.5 text-xs font-bold transition-colors cursor-pointer ${
                      active ? `${activeClass} shadow-xs` : "text-base-content/75 hover:bg-base-300/60"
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
                  className="input input-xs h-8 w-52 rounded-lg border-base-300 bg-base-100 pl-8 pr-2.5 text-xs"
                />
              </label>
            )}
          </div>

          {/* Process Group Filter Tabs + Quick Selection Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label="Filter lots by process group"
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

            {groupedLots.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs tabular-nums">
                <span className="font-semibold text-slate-700 mr-1">
                  Selected {selection.selectedLotCount} / {groupedLots.length}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedLotNos(new Set(groupedLots.map((item) => item.lotNo)))}
                  className="rounded-md border border-slate-300 bg-base-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  All
                </button>
                {changeCounts.new_lot > 0 && changeCounts.date_changed > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setSelectedLotNos(
                        new Set(groupedLots.filter((item) => item.changeType === "new_lot").map((item) => item.lotNo))
                      )
                    }
                    className="rounded-md border border-sky-600/40 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 transition-colors cursor-pointer"
                  >
                    New Only ({changeCounts.new_lot})
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || selection.selectedLotCount === 0}
                  onClick={() => setSelectedLotNos(new Set())}
                  className="rounded-md border border-slate-300 bg-base-100 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {/* 1 Row = 1 Physical Lot */}
          <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-base-300">
            <table className="table table-xs table-pin-rows w-full tabular-nums">
              <thead>
                <tr className="bg-base-200/70 text-[11px] font-bold text-base-content/75">
                  <th className="w-9 text-center">
                    <input
                      ref={headerCheckboxRef}
                      type="checkbox"
                      aria-label="Select all visible lots"
                      disabled={busy || filtered.length === 0}
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      className="checkbox checkbox-xs border-slate-400 checked:bg-sky-600 checked:border-sky-600 checked:text-white cursor-pointer"
                    />
                  </th>
                  <th>Product (PRD)</th>
                  <th>Lot No.</th>
                  <th>SO Due</th>
                  <th>Type</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => {
                  const checked = selectedLotNos.has(item.lotNo);
                  return (
                    <tr
                      key={item.lotNo}
                      onClick={() => {
                        if (!busy) toggleLot(item.lotNo);
                      }}
                      className={`cursor-pointer transition-colors ${
                        checked ? "bg-sky-50/70 hover:bg-sky-50" : "hover:bg-base-200/40"
                      }`}
                    >
                      <td className="text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select lot ${item.lotNo}`}
                          disabled={busy}
                          checked={checked}
                          onChange={() => toggleLot(item.lotNo)}
                          className="checkbox checkbox-xs border-slate-400 checked:bg-sky-600 checked:border-sky-600 checked:text-white cursor-pointer"
                        />
                      </td>
                      <td className="font-semibold text-base-content whitespace-nowrap">{item.prdName || "—"}</td>
                      <td className="font-mono text-xs font-bold text-primary whitespace-nowrap">{item.lotNo}</td>
                      <td className="whitespace-nowrap">{formatDateFull(item.dueDate)}</td>
                      <td className="whitespace-nowrap">
                        <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-bold ${typeBadgeClass(item.processGroup, item.prdCategory)}`}>
                          {formatTypeLabel(item.processGroup, item.prdCategory)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">
                        {item.changeType === "new_lot" ? (
                          <span className="inline-flex items-center rounded-md bg-sky-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                            NEW
                          </span>
                        ) : item.shiftDirection === "earlier" ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="inline-flex items-center rounded-md bg-rose-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                              Earlier
                            </span>
                            {item.oldArriveBy && item.newArriveBy && (
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-rose-700">
                                <span>{formatDateShort(item.oldArriveBy)}</span>
                                <ArrowRight size={11} />
                                <span>{formatDateShort(item.newArriveBy)}</span>
                              </span>
                            )}
                          </div>
                        ) : item.shiftDirection === "later" ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="inline-flex items-center rounded-md bg-amber-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                              Later
                            </span>
                            {item.oldArriveBy && item.newArriveBy && (
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-base-content/75">
                                <span>{formatDateShort(item.oldArriveBy)}</span>
                                <ArrowRight size={11} />
                                <span>{formatDateShort(item.newArriveBy)}</span>
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="inline-flex items-center rounded-md bg-amber-600 px-2 py-0.5 text-[10.5px] font-bold text-white">
                            Changed
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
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
        <div className="flex items-center justify-between gap-2.5 border-t border-base-300 bg-base-200/30 px-6 py-4">
          <span className="text-xs text-slate-600">
            {groupedLots.length > 0 && selection.selectedLotCount < groupedLots.length
              ? `${groupedLots.length - selection.selectedLotCount} unselected lot(s) will stay pending.`
              : "\u00A0"}
          </span>
          <div className="flex items-center gap-2.5">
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
              disabled={busy || selection.gates.length === 0}
              onClick={() => onConfirm(selection)}
              className="btn btn-sm h-9 px-5 rounded-xl border-0 bg-sky-600 hover:bg-sky-700 disabled:bg-base-300 disabled:text-base-content/40 text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <PackagePlus size={14} />
              <span>{confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
