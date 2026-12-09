import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { Search, X } from "lucide-react";
import type { DateShiftDirection, PendingLotChangeType, PendingSourceLot } from "../hooks/api";
import type { ProcessCategory } from "../types";
import { fpcLineOf, SMT_GATES } from "../../Planning_Summary_Gate/gateUnits";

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
  /** The leveled gates it changed at: FVAC/FADL/FIN (FPC-GEN), AT- gates (FPC-AUTO), NON- gates (FPC-NON), SMT gates. */
  hasGenGate: boolean;
  hasAutoGate: boolean;
  hasNonGate: boolean;
  hasSmtGate: boolean;
  gates: string[];
  changeType: PendingLotChangeType;
  shiftDirection: DateShiftDirection | null;
  oldArriveBy: string | null;
  newArriveBy: string | null;
}


const GROUP_OPTIONS: { value: ProcessCategory; label: string }[] = [
  { value: "ALL", label: "All groups" },
  { value: "EFPC_GEN", label: "FPC-GEN" },
  { value: "EFPC_AUTO", label: "FPC-AUTO" },
  { value: "EFPC_NON", label: "FPC-NON" },
  { value: "SMT", label: "SMT" },
];

const formatTypeLabel = (processGroup: string | null, prdCategory: string | null): string => {
  if (processGroup === "EFPC_GEN") return "FPC-GEN";
  if (processGroup === "EFPC_AUTO") return "FPC-AUTO";
  if (processGroup === "EFPC_NON") return "FPC-NON";
  if (processGroup === "SMT") return "SMT";
  if (processGroup) return processGroup;
  if (prdCategory) return prdCategory;
  return "—";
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
  if (item.changeType !== "new_lot" && item.shiftDirection === "later") return 0;
  if (item.changeType === "new_lot") return 1;
  if (item.shiftDirection === "earlier") return 2;
  return 3;
};

type ChangeBand = "delay" | "new" | "earlier" | "changed";

const BAND_META: Record<ChangeBand, { label: string; rowClass: string; textClass: string }> = {
  delay: { label: "Delay", rowClass: "bg-amber-50", textClass: "text-amber-800" },
  new: { label: "New", rowClass: "bg-sky-50", textClass: "text-sky-800" },
  earlier: { label: "Earlier", rowClass: "bg-rose-50", textClass: "text-rose-800" },
  changed: { label: "Date changed", rowClass: "bg-slate-100", textClass: "text-slate-700" },
};

const BAND_ORDER: ChangeBand[] = ["delay", "new", "earlier", "changed"];

const bandOf = (item: GroupedPendingLot): ChangeBand => {
  if (item.changeType === "new_lot") return "new";
  if (item.shiftDirection === "later") return "delay";
  if (item.shiftDirection === "earlier") return "earlier";
  return "changed";
};

type GroupFlags = Pick<
  GroupedPendingLot,
  "processGroup" | "prdCategory" | "hasGenGate" | "hasAutoGate" | "hasNonGate" | "hasSmtGate"
>;

// The group follows the gates the lot changed at, so a FULL product (FPC-GEN or FPC-AUTO, then SMT)
// shows as SMT once its change is at an SMT gate, and lists every group when it changed at several.
const groupLabel = (item: GroupFlags): string => {
  const parts = [
    item.hasGenGate && "FPC-GEN",
    item.hasAutoGate && "FPC-AUTO",
    item.hasNonGate && "FPC-NON",
    item.hasSmtGate && "SMT",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : formatTypeLabel(item.processGroup, item.prdCategory);
};

// The FPC line an SMT-only change came from, when the product started on FPC.
const smtOrigin = (item: GroupFlags): string | null =>
  item.hasSmtGate && !item.hasGenGate && !item.hasAutoGate && !item.hasNonGate
    && (item.processGroup === "EFPC_GEN" || item.processGroup === "EFPC_AUTO" || item.processGroup === "EFPC_NON")
    ? formatTypeLabel(item.processGroup, item.prdCategory) : null;

const matchesGroupTab = (item: GroupedPendingLot, tab: ProcessCategory): boolean => {
  if (tab === "ALL") return true;
  if (tab === "SMT") return item.hasSmtGate || item.processGroup === "SMT";
  if (tab === "EFPC_AUTO") return item.hasAutoGate;
  if (tab === "EFPC_NON") return item.hasNonGate;
  return item.hasGenGate;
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

  const toggleGate = (gate: string) => {
    setSelectedGates((prev) => {
      const next = new Set(prev);
      if (next.has(gate)) next.delete(gate);
      else next.add(gate);
      return next;
    });
  };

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
          hasGenGate: false,
          hasAutoGate: false,
          hasNonGate: false,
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
      else {
        const line = fpcLineOf(item.gate);
        if (line === "EFPC_AUTO") entry.hasAutoGate = true;
        else if (line === "EFPC_NON") entry.hasNonGate = true;
        else entry.hasGenGate = true;
      }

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
        GROUP_OPTIONS.map(({ value }) => [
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
              ? "delay later date changed"
              : "date changed";
      return (
        item.prdName.toLowerCase().includes(q) ||
        item.lotNo.toLowerCase().includes(q) ||
        item.dueDate.toLowerCase().includes(q) ||
        `${groupLabel(item)} ${smtOrigin(item) ?? ""}`.toLowerCase().includes(q) ||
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

  // The visible lots split into one band per change type, in a fixed order (Delay first).
  const bands = useMemo(
    () =>
      BAND_ORDER.map((band) => ({
        band,
        items: filtered.filter((item) => bandOf(item) === band),
      })).filter((entry) => entry.items.length > 0),
    [filtered]
  );

  const toggleBand = (items: GroupedPendingLot[], select: boolean) => {
    setSelectedLotNos((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (select) next.add(item.lotNo);
        else next.delete(item.lotNo);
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

  const unselectedCount = Math.max(0, groupedLots.length - selection.selectedLotCount);
  const confirmLabel = busy
    ? "Updating…"
    : selection.selectedLotCount > 0
      ? `Update ${selection.selectedLotCount} ${selection.selectedLotCount === 1 ? "Lot" : "Lots"}`
      : selection.gates.length === 1
        ? `Refresh ${selection.gates[0]}`
        : `Refresh ${selection.gates.length} Gates`;

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-lots-title"
        aria-busy={busy}
        className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-base-100 text-slate-900 shadow-2xl"
      >
        {/* 1. Clean Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-base-100 px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h3 id="update-lots-title" className="text-[15px] font-bold tracking-tight text-slate-900">
                Update Lots from Summary Gate
              </h3>
              {groupedLots.length > 0 && (
                <span className="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 tabular-nums">
                  +{groupedLots.length}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              {changeCounts.new_lot} new · {changeCounts.date_changed} date changed
              {dateRangeText ? ` · ${dateRangeText}` : ""}
              {draftChangesCount > 0 ? ` · ${draftChangesCount} draft change(s) kept` : ""}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close update lots modal"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* 2. Compact Monochrome Gate Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-6 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Gates to update">
            <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Gates
            </span>
            {gates.map((gate) => {
              const active = selectedGates.has(gate);
              const count = lotsByGate.get(gate)?.size ?? 0;
              return (
                <button
                  key={gate}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => toggleGate(gate)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                    active
                      ? "border-sky-600 bg-sky-600 text-white"
                      : "border-slate-200 bg-base-100 text-slate-600 hover:border-slate-300 hover:text-slate-900"
                  }`}
                >
                  <span>{gate}</span>
                  {count > 0 && (
                    <span className={`text-[10.5px] font-medium ${active ? "text-white/75" : "text-slate-400"}`}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {gates.length > 1 && (
            <div className="flex items-center gap-2.5 text-[11.5px] font-medium text-slate-500">
              <button
                type="button"
                disabled={busy}
                onClick={() => setSelectedGates(new Set(gates))}
                className="hover:text-slate-900 transition-colors cursor-pointer"
              >
                All gates
              </button>
              {currentGate && gates.includes(currentGate) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedGates(new Set([currentGate]))}
                  className="hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Only {currentGate}
                </button>
              )}
            </div>
          )}
        </div>

        {/* 3. Body: Unified Filter Row + Table */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 py-4">
          {/* Unified Filter & Search Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {/* Calm monochrome segmented control for Change Type */}
              <div
                role="group"
                aria-label="Filter by change type"
                className="inline-flex h-8 items-center rounded-lg bg-slate-100 p-0.5 tabular-nums"
              >
                {(
                  [
                    { value: "all" as ChangeFilter, label: "All", count: changeCounts.all },
                    { value: "new_lot" as ChangeFilter, label: "New", count: changeCounts.new_lot },
                    { value: "date_changed" as ChangeFilter, label: "Date changed", count: changeCounts.date_changed },
                  ]
                ).map(({ value, label, count }) => {
                  const active = changeTab === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setChangeTab(value)}
                      className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-all cursor-pointer ${
                        active
                          ? "bg-base-100 text-slate-900 shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <span>{label}</span>
                      <span className={`text-[11px] font-medium ${active ? "text-slate-500" : "text-slate-400"}`}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Compact Process Group selector */}
              <select
                aria-label="Filter by process group"
                value={groupTab}
                onChange={(e) => setGroupTab(e.target.value as ProcessCategory)}
                className="h-8 rounded-lg border border-slate-200 bg-base-100 px-2.5 text-xs font-medium text-slate-700 focus:border-slate-400 focus:outline-none cursor-pointer tabular-nums"
              >
                {GROUP_OPTIONS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label} ({tabCounts[value]})
                  </option>
                ))}
              </select>
            </div>

            {groupedLots.length > 5 && (
              <label className="relative flex items-center">
                <Search size={13} className="pointer-events-none absolute left-2.5 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search PRD, lot, due…"
                  className="h-8 w-48 rounded-lg border border-slate-200 bg-base-100 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                />
              </label>
            )}
          </div>

          {/* Selection summary & quiet quick actions */}
          {groupedLots.length > 0 && (
            <div className="flex items-center justify-between text-xs tabular-nums">
              <span className="font-medium text-slate-600">
                <span className="font-semibold text-slate-900">{selection.selectedLotCount}</span> of {groupedLots.length} lots selected
              </span>
              <div className="flex items-center gap-3 font-medium text-slate-500">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedLotNos(new Set(groupedLots.map((item) => item.lotNo)))}
                  className="hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Select all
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
                    className="hover:text-slate-900 transition-colors cursor-pointer"
                  >
                    New only ({changeCounts.new_lot})
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || selection.selectedLotCount === 0}
                  onClick={() => setSelectedLotNos(new Set())}
                  className="hover:text-slate-900 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Clean Bordered Table */}
          <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-200 bg-base-100">
            <table className="w-full border-collapse text-left tabular-nums">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="w-10 px-3 py-2.5 text-center">
                    <input
                      ref={headerCheckboxRef}
                      type="checkbox"
                      aria-label="Select all visible lots"
                      disabled={busy || filtered.length === 0}
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-600 cursor-pointer align-middle"
                    />
                  </th>
                  <th className="px-3 py-2.5">Product</th>
                  <th className="px-3 py-2.5">Lot No.</th>
                  <th className="px-3 py-2.5">SO Due</th>
                  <th className="px-3 py-2.5">Group</th>
                  <th className="px-3 py-2.5">Current plan</th>
                  <th className="px-3 py-2.5">New plan</th>
                </tr>
              </thead>
              <tbody className="text-[12.5px]">
                {bands.map(({ band, items }) => {
                  const meta = BAND_META[band];
                  const selectedInBand = items.filter((item) => selectedLotNos.has(item.lotNo)).length;
                  const allInBand = selectedInBand === items.length;
                  return (
                    <React.Fragment key={band}>
                      <tr className={`${meta.rowClass} border-y border-slate-200`}>
                        <td className="w-10 px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={`Select all ${meta.label} lots`}
                            disabled={busy}
                            checked={allInBand}
                            ref={(el) => {
                              if (el) el.indeterminate = selectedInBand > 0 && !allInBand;
                            }}
                            onChange={() => toggleBand(items, !allInBand)}
                            className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-600 cursor-pointer align-middle"
                          />
                        </td>
                        <td colSpan={6} className={`px-3 py-2 text-xs font-bold ${meta.textClass}`}>
                          {meta.label} · {items.length} {items.length === 1 ? "lot" : "lots"}
                        </td>
                      </tr>
                      {items.map((item) => {
                        const checked = selectedLotNos.has(item.lotNo);
                        const currentPlan = band === "new" ? null : item.oldArriveBy;
                        const newPlan = band === "new" ? item.earliestArriveBy : item.newArriveBy;
                        return (
                          <tr
                            key={item.lotNo}
                            onClick={() => {
                              if (!busy) toggleLot(item.lotNo);
                            }}
                            className={`cursor-pointer border-b border-slate-100 transition-colors ${
                              checked ? "bg-slate-50/90 hover:bg-slate-100/70" : "bg-base-100 hover:bg-slate-50/60"
                            }`}
                          >
                            <td className="px-3 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                aria-label={`Select lot ${item.lotNo}`}
                                disabled={busy}
                                checked={checked}
                                onChange={() => toggleLot(item.lotNo)}
                                className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-600 cursor-pointer align-middle"
                              />
                            </td>
                            <td className="px-3 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                              {item.prdName || "—"}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[12.5px] font-semibold text-slate-800 whitespace-nowrap">
                              {item.lotNo}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                              {formatDateFull(item.dueDate)}
                            </td>
                            <td className="px-3 py-2.5 text-[11.5px] font-medium text-slate-500 whitespace-nowrap">
                              {groupLabel(item)}
                              {smtOrigin(item) && (
                                <span className="ml-1 text-[10.5px] text-slate-400" title={`${item.prdName} starts on ${smtOrigin(item)}`}>
                                  from {smtOrigin(item)}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[12px] text-slate-500 whitespace-nowrap">
                              {formatDateShort(currentPlan)}
                            </td>
                            <td className={`px-3 py-2.5 font-mono text-[12px] font-bold whitespace-nowrap ${meta.textClass}`}>
                              {formatDateShort(newPlan)}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-xs text-slate-500">
                      No matching lots found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* 4. Clean Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-base-100 px-6 py-3.5">
          <span className="text-xs text-slate-500">
            {unselectedCount > 0
              ? `${unselectedCount} unselected lot(s) will stay pending.`
              : selection.gates.length > 0
                ? `Applying to ${selection.gates.join(", ")}`
                : "Select at least one lot or gate to update."}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="h-9 rounded-lg border border-slate-300 bg-base-100 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || selection.gates.length === 0}
              onClick={() => onConfirm(selection)}
              className="h-9 rounded-lg bg-sky-600 px-4 text-xs font-semibold text-white hover:bg-sky-700 disabled:bg-slate-200 disabled:text-slate-400 transition-colors cursor-pointer"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
