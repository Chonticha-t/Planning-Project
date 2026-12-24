import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { Check, X } from "lucide-react";
import { CallyDatePicker } from "@/components/CallyCalendar";
import type { GateRevisionInfo, LevelingKpiData, ProcessCategory } from "../types";
import type { GateDraftSummary } from "../utils/gateDraft";
import type { MpOverDay } from "../utils/mpLines";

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
  /** Last date in the loaded planning window, shown next to "All dates". */
  lastDate?: string;
  today?: string;
  /** AT-FIN days where this draft puts more work over its lines and people: that gate cannot be saved. */
  overDays?: readonly MpOverDay[];
}

type ReleasePreset = "7d" | "14d" | "all" | "custom";

const QUICK_REASONS = [
  { label: "Weekend OT", value: "Open OT on weekend" },
  { label: "Urgent SO", value: "Customer priority / Expedited SO" },
  { label: "Material", value: "Material readiness aligned" },
];

export const SavePlanModal: React.FC<SavePlanModalProps> = ({
  isOpen,
  onClose,
  onConfirmSave,
  isSaving,
  kpis,
  pendingNewLots = 0,
  gateDrafts = [],
  revisions = [],
  currentGate,
  gates = [],
  workingDates = [],
  lastDate,
  today,
  overDays = [],
}) => {
  const [reason, setReason] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [selectedGates, setSelectedGates] = useState<ReadonlySet<string>>(new Set());
  const [releasePreset, setReleasePreset] = useState<ReleasePreset>("all");
  const [customDate, setCustomDate] = useState<string>("");

  const hasReset = gateDrafts.some((item) => item.mode === "reset");
  const week1Date = workingDates[6] ?? workingDates[workingDates.length - 1] ?? "";
  const week2Date = workingDates[13] ?? "";
  const primaryGateForRelease = currentGate ?? gateDrafts[0]?.gate ?? gates[0];
  const initialReleasedThrough =
    revisions.find((item) => item.gate === primaryGateForRelease)?.releasedThroughDate ?? null;

  useEffect(() => {
    if (!isOpen) return;
    setReason(hasReset ? "Reset to Required" : "");
    setErrorMsg("");
    if (!initialReleasedThrough) {
      setReleasePreset("all");
      setCustomDate(week1Date || today || "");
    } else if (week1Date && initialReleasedThrough === week1Date) {
      setReleasePreset("7d");
      setCustomDate(initialReleasedThrough);
    } else if (week2Date && initialReleasedThrough === week2Date) {
      setReleasePreset("14d");
      setCustomDate(initialReleasedThrough);
    } else {
      setReleasePreset("custom");
      setCustomDate(initialReleasedThrough);
    }
  }, [isOpen, hasReset, initialReleasedThrough, week1Date, week2Date, today]);

  const draftGateKey = gateDrafts.map((item) => item.gate).join("|");
  useEffect(() => {
    if (!isOpen) return;
    if (draftGateKey) setSelectedGates(new Set(draftGateKey.split("|")));
    else setSelectedGates(new Set(currentGate ? [currentGate] : []));
  }, [isOpen, draftGateKey, currentGate]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isSaving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isSaving, onClose]);

  if (typeof document === "undefined") return null;

  const effectiveReleasedThroughDate: string | null =
    releasePreset === "all"
      ? null
      : releasePreset === "7d"
        ? week1Date || null
        : releasePreset === "14d"
          ? week2Date || null
          : customDate || null;

  const rowGates = [...gates, ...gateDrafts.map((item) => item.gate).filter((gate) => !gates.includes(gate))];
  const allRows = rowGates.map((gate) => {
    const draft = gateDrafts.find((item) => item.gate === gate) ?? null;
    const rev = revisions.find((item) => item.gate === gate) ?? null;
    const current = rev?.revision ?? 0;
    return { gate, draft, current };
  });

  // Primary gates: changed gates + active board gate (so release date can be updated cleanly without flooding all 11 gates).
  const primaryRows = allRows.filter((row) => Boolean(row.draft) || row.gate === currentGate);
  const firstSaveRows = allRows.filter((row) => !row.draft && row.current === 0 && row.gate !== currentGate);
  const selectableSet = new Set([...primaryRows, ...firstSaveRows].map((row) => row.gate));
  const chosen = [...primaryRows, ...firstSaveRows].filter(
    (row) => selectableSet.has(row.gate) && selectedGates.has(row.gate)
  );

  const blockedDays = overDays.filter((day) => chosen.some((row) => row.gate === day.gate));
  const blockedGates = [...new Set(blockedDays.map((day) => day.gate))];

  const toggleGate = (gate: string) =>
    setSelectedGates((previous) => {
      const next = new Set(previous);
      if (next.has(gate)) next.delete(gate);
      else next.add(gate);
      return next;
    });

  const hasRedCells = kpis.overloadCells > 0;
  const hasLateLots = kpis.movedLateCards > 0;
  const requiresReason = hasRedCells || hasLateLots;

  const handleSave = () => {
    if (chosen.length === 0) {
      setErrorMsg("Select at least one gate.");
      return;
    }
    if (blockedDays.length > 0) return;
    if (requiresReason && !reason.trim()) {
      setErrorMsg("Please enter or select a reason.");
      return;
    }
    if (releasePreset === "custom" && !customDate) {
      setErrorMsg("Please choose a cutoff date.");
      return;
    }
    onConfirmSave(reason, chosen.map((item) => item.gate), effectiveReleasedThroughDate);
  };

  const allEndDate = lastDate || workingDates[workingDates.length - 1] || "";
  const releaseDetail =
    releasePreset === "all"
      ? allEndDate
        ? `All dates (until ${dayjs(allEndDate).format("DD/MM/YYYY")})`
        : "All dates"
      : effectiveReleasedThroughDate
        ? `Until ${dayjs(effectiveReleasedThroughDate).format("DD/MM/YYYY")}`
        : "All dates";

  const requiredHint = [
    hasRedCells ? `${kpis.overloadCells} overloaded` : null,
    hasLateLots ? `${kpis.movedLateCards} late` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              if (!isSaving) onClose();
            }}
            className="fixed inset-0 bg-slate-900/45"
          />

          {/* Modal Dialog */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Save Plan"
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="relative z-10 w-full max-w-[520px] flex flex-col rounded-2xl bg-white border border-slate-300 shadow-2xl overflow-visible text-slate-900 tabular-nums"
          >
            {/* Header */}
            <div className="px-7 py-4 border-b border-slate-200 rounded-t-2xl flex items-center justify-between gap-2 bg-white">
              <div>
                <h3 className="font-bold text-base text-slate-900 leading-snug">Save Plan</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {dayjs().format("DD MMM YYYY · HH:mm")}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="inline-flex size-8 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
              >
                <X size={18} />
              </button>
            </div>

        {/* Body */}
        <div className="px-7 py-5 space-y-5">
          {/* 1. Gates */}
          <div className="space-y-2" role="group" aria-label="Gates to save">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">Gates to save</span>
              {primaryRows.length > 1 && (
                <div className="flex items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSelectedGates(new Set(primaryRows.map((r) => r.gate)))}
                    className="px-2 py-0.5 rounded-md border border-slate-300 text-slate-800 hover:bg-slate-100 font-semibold cursor-pointer"
                  >
                    All
                  </button>
                  {currentGate && (
                    <button
                      type="button"
                      onClick={() => setSelectedGates(new Set([currentGate]))}
                      className="px-2 py-0.5 rounded-md border border-slate-300 text-slate-800 hover:bg-slate-100 font-semibold cursor-pointer"
                    >
                      Only {currentGate}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {primaryRows.map(({ gate, current, draft }) => {
                const active = selectedGates.has(gate);
                const summary = [
                  draft?.movedCards ? `${draft.movedCards} moved` : null,
                  draft?.reorderedDays ? `${draft.reorderedDays} reordered` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <button
                    key={gate}
                    type="button"
                    aria-pressed={active}
                    title={summary || (current ? `r${current} → r${current + 1}` : "First save")}
                    onClick={() => {
                      toggleGate(gate);
                      if (errorMsg) setErrorMsg("");
                    }}
                    className={`inline-flex items-center gap-1.5 h-8 rounded-lg border px-3 text-xs font-bold transition-colors cursor-pointer ${
                      active
                        ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                        : "border-slate-300 bg-white text-slate-800 hover:border-slate-400"
                    }`}
                  >
                    {active && <Check size={12} strokeWidth={3} />}
                    <span>{gate}</span>
                  </button>
                );
              })}
            </div>

            {firstSaveRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] font-semibold text-slate-600">Not saved yet:</span>
                {firstSaveRows.map(({ gate }) => {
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
                      className={`inline-flex items-center gap-1 h-6 rounded-md border px-2 text-[11px] font-semibold transition-colors cursor-pointer ${
                        active
                          ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                          : "border-slate-300 bg-white text-slate-800 hover:border-slate-400"
                      }`}
                    >
                      {active && <Check size={10} strokeWidth={3} />}
                      {gate}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {blockedDays.length > 0 && (
            <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-950">
              <p className="font-bold">
                {blockedGates.join(", ")} cannot be saved: your changes put more work over its lines or people
              </p>
              <ul className="mt-1.5 max-h-40 space-y-1.5 overflow-y-auto">
                {blockedDays.map((day) => (
                  <li key={`${day.gate}|${day.date}`}>
                    <span className="font-bold">{dayjs(day.date).format("ddd DD/MM")}</span>: {day.overLots} lot{day.overLots === 1 ? "" : "s"} over capacity ({day.overLotsBefore} before your changes)
                    <span className="block text-rose-900/80">{day.advice.join(", or ")}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5">Undoing the moves that caused this is enough to save.</p>
              {chosen.length > blockedGates.length && (
                <p className="mt-1.5">Unselect {blockedGates.join(", ")} to save the other gates now.</p>
              )}
            </div>
          )}

          {/* 2. Planning In Gate visibility */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">Show on Planning In Gate</span>
              <span className="text-xs font-bold text-[#4f46e5]">{releaseDetail}</span>
            </div>
            <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-200/75 p-1 text-[11.5px] font-semibold">
              {week1Date && (
                <button
                  type="button"
                  onClick={() => {
                    setReleasePreset("7d");
                    setCustomDate(week1Date);
                    if (errorMsg) setErrorMsg("");
                  }}
                  title={`Show through ${dayjs(week1Date).format("DD/MM/YYYY")} (7 working days)`}
                  className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                    releasePreset === "7d"
                      ? "bg-[#4f46e5] text-white"
                      : "text-slate-800 hover:text-slate-950"
                  }`}
                >
                  7 work days
                </button>
              )}
              {week2Date && week2Date !== week1Date && (
                <button
                  type="button"
                  onClick={() => {
                    setReleasePreset("14d");
                    setCustomDate(week2Date);
                    if (errorMsg) setErrorMsg("");
                  }}
                  title={`Show through ${dayjs(week2Date).format("DD/MM/YYYY")} (14 working days)`}
                  className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                    releasePreset === "14d"
                      ? "bg-[#4f46e5] text-white"
                      : "text-slate-800 hover:text-slate-950"
                  }`}
                >
                  14 work days
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setReleasePreset("all");
                  if (errorMsg) setErrorMsg("");
                }}
                className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                  releasePreset === "all"
                    ? "bg-[#4f46e5] text-white"
                    : "text-slate-800 hover:text-slate-950"
                }`}
              >
                All dates
              </button>
              <button
                type="button"
                onClick={() => {
                  setReleasePreset("custom");
                  if (!customDate) setCustomDate(week1Date || today || "");
                  if (errorMsg) setErrorMsg("");
                }}
                className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                  releasePreset === "custom"
                    ? "bg-[#4f46e5] text-white"
                    : "text-slate-800 hover:text-slate-950"
                }`}
              >
                Pick date
              </button>
            </div>

            {releasePreset === "custom" && (
              <CallyDatePicker
                value={customDate}
                min={today}
                onChange={(val) => {
                  setCustomDate(val);
                  if (errorMsg) setErrorMsg("");
                }}
                placeholder="Select cutoff date"
                className="w-full"
              />
            )}

            {effectiveReleasedThroughDate && (
              <p className="text-[11px] font-medium text-slate-700">
                Dates after {dayjs(effectiveReleasedThroughDate).format("DD/MM/YYYY")} are still saved here, just hidden on Planning In Gate.
              </p>
            )}
          </div>

          {/* 3. Compact Board Summary Strip */}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs">
            <div className="flex items-center gap-3.5 flex-wrap">
              <span className="text-slate-700">
                <strong className="text-slate-900">{kpis.movedCount}</strong> moved
              </span>
              <span className="text-slate-700">
                <strong className={hasRedCells ? "text-rose-600" : "text-slate-900"}>
                  {kpis.overloadCells}
                </strong>{" "}
                overloaded
              </span>
              <span className="text-slate-700">
                <strong className={hasLateLots ? "text-rose-600" : "text-slate-900"}>
                  {kpis.movedLateCards}
                </strong>{" "}
                late
              </span>
            </div>
            {pendingNewLots > 0 && (
              <span
                title="Pending updates against live Summary Gate & WIP (use Plan Updates to review)"
                className="text-[11px] font-semibold text-slate-700 shrink-0"
              >
                {pendingNewLots} plan update{pendingNewLots === 1 ? "" : "s"}
              </span>
            )}
          </div>

          {/* 4. Note / Reason */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-900" htmlFor="save-gates-reason">
                {requiresReason ? "Approval note" : "Note"}{" "}
                {requiresReason && <span className="text-rose-600">*</span>}
              </label>
              <span className="text-[11px] font-medium text-slate-700">
                {requiresReason ? `Required (${requiredHint})` : "Optional"}
              </span>
            </div>

            {requiresReason && (
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REASONS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => {
                      setReason(preset.value);
                      if (errorMsg) setErrorMsg("");
                    }}
                    className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer ${
                      reason === preset.value
                        ? "border-[#4f46e5] bg-[#4f46e5] text-white"
                        : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <textarea
              id="save-gates-reason"
              rows={4}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (errorMsg) setErrorMsg("");
              }}
              placeholder={requiresReason ? "Enter reason or pick above..." : "Optional note..."}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs text-slate-900 placeholder:text-slate-500 focus:border-[#4f46e5] focus:outline-none resize-y"
            />

            {errorMsg && (
              <span className="text-xs font-semibold text-rose-600 block">
                {errorMsg}
              </span>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-7 py-4 border-t border-slate-200 rounded-b-2xl flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-slate-700 truncate">
            {chosen.length > 0
              ? `${chosen.length === 1 ? chosen[0].gate : `${chosen.length} gates`} · ${releaseDetail}`
              : ""}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || chosen.length === 0 || blockedDays.length > 0}
              className="h-9 px-5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              {isSaving
                ? "Saving..."
                : chosen.length === 0
                  ? "Save"
                  : chosen.length === 1
                    ? `Save ${chosen[0].gate}`
                    : `Save (${chosen.length})`}
            </button>
          </div>
        </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
