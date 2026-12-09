import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import dayjs from "dayjs";
import { AlertTriangle, Check, CheckCircle2, Info, X } from "lucide-react";
import type { GateRevisionInfo, LevelingKpiData, ProcessCategory } from "../types";
import type { GateDraftSummary } from "../utils/gateDraft";

interface SavePlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The chosen gates; each one is saved as its own new revision. */
  onConfirmSave: (reason: string, selectedGates: string[], releasedThroughDate?: string | null) => void;
  isSaving: boolean;
  kpis: LevelingKpiData;
  activeCategory?: ProcessCategory;
  pendingNewLots?: number;
  /** Gates with unsaved changes, in board order. */
  gateDrafts?: GateDraftSummary[];
  /** Each saved gate's current revision. */
  revisions?: GateRevisionInfo[];
  currentGate?: string;
  /** Every leveled gate, in board order. A gate never saved can be saved without changes (first save). */
  gates?: readonly string[];
  /** Working dates from today onward for the active gate, used for 7d / 14d release presets. */
  workingDates?: readonly string[];
  today?: string;
}

const MODE_LABEL: Record<GateDraftSummary["mode"], string | null> = {
  normal: null,
  sync: "Update Lots",
  reset: "Reset to Required",
};

const describeDraft = ({ movedCards, reorderedDays, mode }: GateDraftSummary) => [
  MODE_LABEL[mode],
  movedCards > 0 ? `${movedCards} moved card${movedCards === 1 ? "" : "s"}` : null,
  reorderedDays > 0 ? `${reorderedDays} reordered day${reorderedDays === 1 ? "" : "s"}` : null,
].filter(Boolean).join(" · ");

const QUICK_REASONS = [
  "Open OT on weekend",
  "Customer priority / Expedited SO",
  "Material readiness aligned",
];

const CATEGORY_LABELS: Record<ProcessCategory, string> = {
  ALL: "ALL",
  EFPC_GEN: "FPC-GEN",
  EFPC_AUTO: "FPC-AUTO",
  EFPC_NON: "FPC-NON",
  SMT: "SMT",
};

export const SavePlanModal: React.FC<SavePlanModalProps> = ({
  isOpen,
  onClose,
  onConfirmSave,
  isSaving,
  kpis,
  activeCategory = "ALL",
  pendingNewLots = 0,
  gateDrafts = [],
  revisions = [],
  currentGate,
  gates = [],
  workingDates = [],
  today,
}) => {
  const [reason, setReason] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [selectedGates, setSelectedGates] = useState<ReadonlySet<string>>(new Set());
  const [releaseMode, setReleaseMode] = useState<"all" | "date">("all");
  const [releaseDate, setReleaseDate] = useState<string>("");
  const hasReset = gateDrafts.some((item) => item.mode === "reset");
  const week1Date = workingDates[6] ?? workingDates[workingDates.length - 1] ?? "";
  const week2Date = workingDates[13] ?? "";
  const primaryGateForRelease = currentGate ?? gateDrafts[0]?.gate ?? gates[0];
  const initialReleasedThrough =
    revisions.find((item) => item.gate === primaryGateForRelease)?.releasedThroughDate ?? null;

  useEffect(() => {
    if (isOpen) {
      setReason(hasReset ? "Reset to Required" : "");
      setErrorMsg("");
      if (initialReleasedThrough) {
        setReleaseMode("date");
        setReleaseDate(initialReleasedThrough);
      } else {
        setReleaseMode("all");
        setReleaseDate(week1Date || today || "");
      }
    }
  }, [isOpen, hasReset, initialReleasedThrough, week1Date, today]);
  // Every gate with changes starts selected each time the dialog opens. Without any change, the
  // board gate starts selected so it can be saved as it is (first save or release-date update).
  const draftGateKey = gateDrafts.map((item) => item.gate).join("|");
  useEffect(() => {
    if (!isOpen) return;
    if (draftGateKey) setSelectedGates(new Set(draftGateKey.split("|")));
    else setSelectedGates(new Set(currentGate ? [currentGate] : []));
  }, [isOpen, draftGateKey, currentGate]);

  if (!isOpen || typeof document === "undefined") return null;

  const effectiveReleasedThroughDate: string | null =
    releaseMode === "date" && releaseDate ? releaseDate : null;

  // One row per gate: changed gates, never-saved gates, and gates whose release cutoff changed can be saved.
  const rowGates = [...gates, ...gateDrafts.map((item) => item.gate).filter((gate) => !gates.includes(gate))];
  const rows = rowGates.map((gate) => {
    const draft = gateDrafts.find((item) => item.gate === gate) ?? null;
    const rev = revisions.find((item) => item.gate === gate) ?? null;
    const current = rev?.revision ?? 0;
    const prevRelease = rev?.releasedThroughDate ?? null;
    const releaseChanged = current > 0 && prevRelease !== effectiveReleasedThroughDate;
    return {
      gate, draft, current,
      selectable: Boolean(draft) || current === 0 || releaseChanged || gate === currentGate,
      detail: draft
        ? describeDraft(draft)
        : releaseChanged
        ? `Release → ${effectiveReleasedThroughDate ? dayjs(effectiveReleasedThroughDate).format("DD/MM/YYYY") : "All dates"}`
        : "No changes",
    };
  });
  const chosen = rows.filter((row) => row.selectable && selectedGates.has(row.gate));
  const changedRows = rows.filter((row) => row.draft || (row.current > 0 && row.gate === currentGate && gateDrafts.length === 0));
  const newRows = rows.filter((row) => !row.draft && row.current === 0);
  const upToDateRows = rows.filter((row) => !row.draft && row.current > 0 && !(row.gate === currentGate && gateDrafts.length === 0));
  const unsavedDrafts = gateDrafts.filter((item) => !selectedGates.has(item.gate)).length;
  const toggleGate = (gate: string) => setSelectedGates((previous) => {
    const next = new Set(previous);
    if (next.has(gate)) next.delete(gate);
    else next.add(gate);
    return next;
  });

  const movedCount = kpis.movedCount;
  const hasRedCells = kpis.overloadCells > 0;
  // Only lateness the planner created needs a reason; overdue work that was not moved does not.
  const hasLateLots = kpis.movedLateCards > 0;
  const requiresReason = hasRedCells || hasLateLots;

  const handleSave = () => {
    if (chosen.length === 0) {
      setErrorMsg("Select at least one gate to save.");
      return;
    }
    if (requiresReason && !reason.trim()) {
      setErrorMsg("Please enter or select a reason before saving.");
      return;
    }
    if (releaseMode === "date" && !releaseDate) {
      setErrorMsg("Please choose a date for Planning In Gate visibility.");
      return;
    }
    onConfirmSave(reason, chosen.map((item) => item.gate), effectiveReleasedThroughDate);
  };

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Save gates"
        className="w-full max-w-[580px] max-h-[90vh] flex flex-col rounded-2xl bg-base-100 border border-base-300 shadow-2xl overflow-hidden text-base-content"
      >
        {/* 1. Header */}
        <div className="px-5 py-3 border-b border-base-300 flex items-center justify-between bg-base-200/40 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-base-content leading-tight">
              Save Gates · {dayjs().format("DD MMM · HH:mm")}
            </h3>
            <p className="text-[11px] text-base-content/60 mt-0.5">
              Each chosen gate gets its own new revision; other gates are not touched.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="btn btn-xs btn-ghost btn-square h-7 w-7 rounded-lg text-base-content/60 hover:text-base-content cursor-pointer shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* 2. Scrollable Compact Body */}
        <div className="px-5 py-3.5 flex-1 min-h-0 overflow-y-auto thin-scrollbar flex flex-col gap-3 tabular-nums">
          {pendingNewLots > 0 && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11.5px] text-sky-900 flex items-start gap-2 leading-snug">
              <Info size={14} className="text-sky-600 shrink-0 mt-0.5" />
              <span>
                <strong>+{pendingNewLots} new lot(s)</strong> waiting in Summary Gate. Gates saved without <strong>Update Lots</strong> keep their current lot list.
              </span>
            </div>
          )}

          {/* Gates to save: compact 2-column grid when > 3 gates */}
          <div className="rounded-xl border border-base-300 p-2.5 space-y-2" role="group" aria-label="Gates to save">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-xs font-bold text-base-content">
                Gates to save{" "}
                {changedRows.length > 0 && (
                  <span className="font-semibold text-base-content/50">
                    ({chosen.length}/{changedRows.length + newRows.length})
                  </span>
                )}
              </span>
              {changedRows.length > 1 && (
                <div className="flex items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    className="px-2 py-0.5 rounded-md border border-base-300 hover:bg-base-200 cursor-pointer font-medium"
                    onClick={() => setSelectedGates(new Set(changedRows.map((row) => row.gate)))}
                  >
                    All changed
                  </button>
                  {currentGate && changedRows.some((row) => row.gate === currentGate) && (
                    <button
                      type="button"
                      className="px-2 py-0.5 rounded-md border border-base-300 hover:bg-base-200 cursor-pointer font-medium"
                      onClick={() => setSelectedGates(new Set([currentGate]))}
                    >
                      Only {currentGate}
                    </button>
                  )}
                </div>
              )}
            </div>

            {changedRows.length > 0 && (
              <ul
                className={`grid gap-1.5 max-h-60 overflow-y-auto thin-scrollbar ${
                  changedRows.length > 3 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"
                }`}
              >
                {changedRows.map(({ gate, current, detail }) => {
                  const checked = selectedGates.has(gate);
                  return (
                    <li key={gate}>
                      <label
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 bg-base-100 cursor-pointer transition-colors ${
                          checked
                            ? "border-[#4f46e5]"
                            : "border-base-300 hover:border-base-content/35"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={checked}
                          onChange={() => {
                            toggleGate(gate);
                            if (errorMsg) setErrorMsg("");
                          }}
                        />
                        <span
                          aria-hidden="true"
                          className={`flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                            checked
                              ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                              : "border-slate-300 bg-base-100"
                          }`}
                        >
                          {checked && <Check size={10} strokeWidth={3} />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-bold whitespace-nowrap">{gate}</span>
                            <span
                              className="text-[10.5px] font-semibold text-base-content/50 whitespace-nowrap"
                              title={current ? `${gate} is on r${current}; saving creates r${current + 1}` : `${gate} has never been saved`}
                            >
                              {current ? `r${current} → r${current + 1}` : "first save"}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-base-content/60 leading-tight" title={detail}>
                            {detail}
                          </div>
                        </div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}

            {newRows.length > 0 && (
              <div className="space-y-1 pt-0.5">
                <div className="text-[11px] font-semibold text-base-content/60">
                  Never saved · first save keeps current Summary Gate lots
                </div>
                <div className="flex flex-wrap gap-1">
                  {newRows.map(({ gate }) => {
                    const active = selectedGates.has(gate);
                    return (
                      <button
                        key={gate}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          toggleGate(gate);
                          if (errorMsg) setErrorMsg("");
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                          active
                            ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                            : "border-base-300 bg-base-100 text-base-content/75 hover:border-base-content/30 hover:text-base-content"
                        }`}
                      >
                        {active && <Check size={11} />}
                        {gate}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {upToDateRows.length > 0 && (
              <div className="text-[10.5px] text-base-content/50 px-0.5">
                Up to date:{" "}
                {upToDateRows.map(({ gate, current }) => `${gate} r${current}`).join(" · ")}
              </div>
            )}

            {unsavedDrafts > 0 && chosen.length > 0 && (
              <p className="text-[10.5px] text-base-content/60 px-0.5">
                Unselected gates stay on this board as draft.
              </p>
            )}
            {chosen.length === 0 && errorMsg && (
              <span className="text-xs font-semibold text-rose-600 block px-0.5">{errorMsg}</span>
            )}
          </div>

          {chosen.length === 0 ? (
            <p className="rounded-xl border border-dashed border-base-300 px-4 py-3 text-center text-xs text-base-content/60">
              Pick a gate above to see its totals and save it.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                {activeCategory !== "ALL" && (
                  <p className="text-[10.5px] text-base-content/55">
                    Totals cover the whole board, every group (not only {CATEGORY_LABELS[activeCategory]}).
                  </p>
                )}
                {/* Compact Summary 3-Card Row */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="px-2.5 py-2 rounded-xl bg-base-200/50 border border-base-300 text-center">
                    <div className="text-[11px] font-semibold text-base-content/60 leading-tight">
                      Moved Cards
                    </div>
                    <div className="text-base font-extrabold text-[#4f46e5] leading-tight mt-0.5">
                      {movedCount} <span className="text-[11px] font-semibold">cards</span>
                    </div>
                  </div>

                  <div
                    className={`px-2.5 py-2 rounded-xl border text-center ${
                      hasRedCells
                        ? "bg-rose-50/70 border-rose-200 text-rose-800"
                        : "bg-emerald-50/70 border-emerald-200 text-emerald-800"
                    }`}
                  >
                    <div className="text-[11px] font-semibold opacity-75 leading-tight">
                      Overload Gates
                    </div>
                    <div className="text-base font-extrabold leading-tight mt-0.5">
                      {kpis.overloadCells}{" "}
                      <span className="text-[11px] font-semibold">cells</span>
                    </div>
                  </div>

                  <div
                    className={`px-2.5 py-2 rounded-xl border text-center ${
                      hasLateLots
                        ? "bg-amber-50/80 border-amber-200 text-amber-900"
                        : "bg-emerald-50/70 border-emerald-200 text-emerald-800"
                    }`}
                  >
                    <div className="text-[11px] font-semibold opacity-75 leading-tight">
                      Past Must-out
                    </div>
                    <div className="text-base font-extrabold leading-tight mt-0.5">
                      {kpis.movedLateCards}{" "}
                      <span className="text-[11px] font-semibold">cards</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Compact Warning or Ready Banner */}
              {requiresReason ? (
                <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-950 flex items-start gap-2">
                  <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                  <div className="text-[11.5px] leading-snug">
                    <span className="font-bold text-amber-900">Approval Note Required:</span>{" "}
                    {[
                      hasRedCells ? `${kpis.overloadCells} overloaded/zero-cap cell(s)` : null,
                      hasLateLots
                        ? `${kpis.movedLateCards} moved card(s) past must-out${
                            kpis.orderCards > 0 ? ` (${kpis.orderCards} overlapping next gate)` : ""
                          }`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    .
                  </div>
                </div>
              ) : (
                <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-950 flex items-center gap-2">
                  <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                  <span className="text-[11.5px] font-semibold">
                    No gate-day exceeds capacity and no card was moved past its must-out date.
                  </span>
                </div>
              )}

              {(kpis.missingPlanningCards > 0 || kpis.unsetCapacityGates.length > 0) && (
                <div className="px-3 py-1.5 bg-base-200/60 border border-base-300 rounded-xl text-[11px] text-base-content/70 leading-snug">
                  Load % is incomplete:
                  {kpis.unsetCapacityGates.length > 0 && ` MC is not set for ${kpis.unsetCapacityGates.join(", ")}.`}
                  {kpis.missingPlanningCards > 0 && ` ${kpis.missingPlanningCards.toLocaleString()} card(s) need valid lead time/shift minutes.`}
                </div>
              )}

              {/* Send to Planning In Gate visibility cutoff */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-base-content">
                    Send to Planning In Gate
                  </span>
                  <span className="text-[11px] text-base-content/55">
                    {effectiveReleasedThroughDate
                      ? `Visible through ${dayjs(effectiveReleasedThroughDate).format("DD/MM/YYYY")}`
                      : "All dates visible"}
                  </span>
                </div>
                <div className="rounded-xl border border-base-300 divide-y divide-base-200 overflow-hidden bg-base-100 text-xs">
                  {week1Date && (
                    <label
                      onClick={() => {
                        setReleaseMode("date");
                        setReleaseDate(week1Date);
                        if (errorMsg) setErrorMsg("");
                      }}
                      className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                        releaseMode === "date" && releaseDate === week1Date ? "bg-slate-50" : "hover:bg-slate-50"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${
                            releaseMode === "date" && releaseDate === week1Date ? "border-[#4f46e5]" : "border-slate-300"
                          }`}
                        >
                          {releaseMode === "date" && releaseDate === week1Date && (
                            <span className="size-2 rounded-full bg-[#4f46e5]" />
                          )}
                        </span>
                        <span className="font-semibold text-base-content">
                          Through {dayjs(week1Date).format("DD/MM/YYYY")} (7 working days)
                        </span>
                      </span>
                      {initialReleasedThrough === week1Date && (
                        <span className="text-[10.5px] font-medium text-base-content/55 shrink-0">Current</span>
                      )}
                    </label>
                  )}

                  {week2Date && week2Date !== week1Date && (
                    <label
                      onClick={() => {
                        setReleaseMode("date");
                        setReleaseDate(week2Date);
                        if (errorMsg) setErrorMsg("");
                      }}
                      className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                        releaseMode === "date" && releaseDate === week2Date ? "bg-slate-50" : "hover:bg-slate-50"
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${
                            releaseMode === "date" && releaseDate === week2Date ? "border-[#4f46e5]" : "border-slate-300"
                          }`}
                        >
                          {releaseMode === "date" && releaseDate === week2Date && (
                            <span className="size-2 rounded-full bg-[#4f46e5]" />
                          )}
                        </span>
                        <span className="font-semibold text-base-content">
                          Through {dayjs(week2Date).format("DD/MM/YYYY")} (14 working days)
                        </span>
                      </span>
                      {initialReleasedThrough === week2Date && (
                        <span className="text-[10.5px] font-medium text-base-content/55 shrink-0">Current</span>
                      )}
                    </label>
                  )}

                  <label
                    onClick={() => {
                      setReleaseMode("all");
                      if (errorMsg) setErrorMsg("");
                    }}
                    className={`flex items-center justify-between gap-3 px-3 py-2 cursor-pointer transition-colors ${
                      releaseMode === "all" ? "bg-slate-50" : "hover:bg-slate-50"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${
                          releaseMode === "all" ? "border-[#4f46e5]" : "border-slate-300"
                        }`}
                      >
                        {releaseMode === "all" && <span className="size-2 rounded-full bg-[#4f46e5]" />}
                      </span>
                      <span className="font-semibold text-base-content">All dates</span>
                    </span>
                    {initialReleasedThrough === null && (
                      <span className="text-[10.5px] font-medium text-base-content/55 shrink-0">Current</span>
                    )}
                  </label>

                  <div
                    onClick={() => {
                      setReleaseMode("date");
                      if (!releaseDate) setReleaseDate(week1Date || today || "");
                      if (errorMsg) setErrorMsg("");
                    }}
                    className={`flex items-center justify-between gap-3 px-3 py-1.5 cursor-pointer transition-colors ${
                      releaseMode === "date" && releaseDate !== week1Date && releaseDate !== week2Date
                        ? "bg-slate-50"
                        : "hover:bg-slate-50"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${
                          releaseMode === "date" && releaseDate !== week1Date && releaseDate !== week2Date
                            ? "border-[#4f46e5]"
                            : "border-slate-300"
                        }`}
                      >
                        {releaseMode === "date" && releaseDate !== week1Date && releaseDate !== week2Date && (
                          <span className="size-2 rounded-full bg-[#4f46e5]" />
                        )}
                      </span>
                      <span className="font-semibold text-base-content">Custom date</span>
                    </span>
                    <input
                      type="date"
                      value={releaseDate}
                      min={today}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        setReleaseMode("date");
                        setReleaseDate(e.target.value);
                        if (errorMsg) setErrorMsg("");
                      }}
                      aria-label="Custom release date for Planning In Gate"
                      className="h-7 rounded-md border border-slate-300 bg-base-100 px-2 text-[11.5px] font-semibold text-base-content focus:border-[#4f46e5] focus:outline-none tabular-nums"
                    />
                  </div>
                </div>
              </div>

              {/* Reason: required for overload / late cards, optional otherwise */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-base-content" htmlFor="save-gates-reason">
                    {requiresReason ? "Reason / Justification" : "Note"}{" "}
                    {requiresReason && <span className="text-rose-500">*</span>}
                  </label>
                  <span className="text-[10.5px] text-base-content/50">
                    {requiresReason ? "Required for overload / late cards" : "Optional · shown in gate history"}
                  </span>
                </div>

                {requiresReason && (
                  <div className="flex flex-wrap gap-1">
                    {QUICK_REASONS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setReason(preset);
                          if (errorMsg) setErrorMsg("");
                        }}
                        className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          reason === preset
                            ? "bg-[#eef2ff] border-[#4f46e5] text-[#4f46e5]"
                            : "bg-base-200/60 border-base-300 text-base-content/75 hover:bg-base-200"
                        }`}
                      >
                        + {preset}
                      </button>
                    ))}
                  </div>
                )}

                <textarea
                  id="save-gates-reason"
                  rows={2}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    if (errorMsg) setErrorMsg("");
                  }}
                  placeholder={requiresReason ? "Enter justification or click a quick reason above..." : "Why are you saving these gates?"}
                  className="w-full rounded-xl border border-base-300 bg-base-100 px-3 py-2 text-xs text-base-content placeholder:text-base-content/40 focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/15 resize-none"
                />
                {errorMsg && chosen.length > 0 && (
                  <span className="text-xs font-semibold text-rose-600 block">
                    {errorMsg}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        {/* 3. Pinned Compact Footer */}
        <div className="px-5 py-3 border-t border-base-300 bg-base-200/30 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-sm h-9 px-4 bg-base-100 border border-base-300 hover:bg-base-200 text-base-content text-xs font-semibold rounded-xl cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving || chosen.length === 0}
            className="btn btn-sm h-9 px-5 bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-bold rounded-xl border-0 shadow-xs cursor-pointer"
          >
            {isSaving ? "Saving..." : chosen.length === 0 ? "Select a gate" : chosen.length === 1 ? `Save ${chosen[0].gate}` : `Save ${chosen.length} gates`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
