import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import dayjs from "dayjs";
import { Check, CircleAlert, Save, X } from "lucide-react";
import { CallyDatePicker } from "@/components/CallyCalendar";
import { GateShortcuts } from "./GateShortcuts";
import type { GatePlanCheck, GateRevisionInfo, ProcessCategory } from "../types";
import type { GateDraftSummary } from "../utils/gateDraft";
import type { MpOverDay } from "../utils/mpLines";
import { SAVE_MODE_BADGE } from "../utils/saveModeBadge";
import { chipClass, DIALOG_LABEL } from "../utils/dialogStyles";
import { saveNoteError } from "../utils/saveNote";

interface SavePlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The chosen gates; each one is saved as its own new revision. */
  onConfirmSave: (reason: string, selectedGates: string[], releasedThroughDate?: string | null) => void;
  isSaving: boolean;
  /** Plan check of each gate; a gate with nothing to report may be missing. */
  checks: ReadonlyMap<string, GatePlanCheck>;
  activeCategory?: ProcessCategory;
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
  /** AT-FIN days where this draft puts more work over its capacity: that gate cannot be saved. */
  overDays?: readonly MpOverDay[];
}

type ReleasePreset = "7d" | "14d" | "all" | "custom";

/** Columns of the gate cards by how many there are. */
const GATE_COLUMNS: Record<number, string> = { 2: "grid-cols-2", 3: "grid-cols-2 sm:grid-cols-3" };

const QUICK_REASONS = [
  { label: "Weekend OT", value: "Open OT on weekend" },
  { label: "Urgent SO", value: "Customer priority / Expedited SO" },
  { label: "Material", value: "Material readiness aligned" },
];

const FieldError = ({ id, children }: { id: string; children: React.ReactNode }) => (
  <p id={id} role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-rose-600">
    <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
    {children}
  </p>
);

export const SavePlanModal: React.FC<SavePlanModalProps> = ({
  isOpen,
  onClose,
  onConfirmSave,
  isSaving,
  checks,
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
  /** Save was pressed: from then on a missing field shows its error until it is filled. */
  const [triedToSave, setTriedToSave] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const cutoffRef = useRef<HTMLDivElement>(null);
  const [selectedGates, setSelectedGates] = useState<ReadonlySet<string>>(new Set());
  const [releasePreset, setReleasePreset] = useState<ReleasePreset>("all");
  const [customDate, setCustomDate] = useState<string>("");

  // The note is filled in for the gate the dialog opens with, not for a reset on another gate.
  const hasReset = gateDrafts.some((item) => item.mode === "reset" && (!currentGate || item.gate === currentGate));
  const week1Date = workingDates[6] ?? workingDates[workingDates.length - 1] ?? "";
  const week2Date = workingDates[13] ?? "";
  const primaryGateForRelease = currentGate ?? gateDrafts[0]?.gate ?? gates[0];
  const initialReleasedThrough =
    revisions.find((item) => item.gate === primaryGateForRelease)?.releasedThroughDate ?? null;

  useEffect(() => {
    if (!isOpen) return;
    setReason(hasReset ? "Reset to Required" : "");
    setTriedToSave(false);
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

  // Opens with only the gate on the board: planners share the unsaved changes, so another gate in the
  // list may be a colleague's unfinished work. "All" or a click on a gate adds it.
  const defaultGateKey = currentGate ?? gateDrafts.map((item) => item.gate).join("|");
  useEffect(() => {
    if (!isOpen) return;
    setSelectedGates(new Set(defaultGateKey ? defaultGateKey.split("|") : []));
  }, [isOpen, defaultGateKey]);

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
    return { gate, draft, current, releasedThrough: rev?.releasedThroughDate ?? null };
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

  // Only the chosen gates count, so work on another gate never asks for a reason here.
  const chosenChecks = chosen.flatMap((row) => {
    const check = checks.get(row.gate);
    return check ? [{ gate: row.gate, ...check }] : [];
  });
  const movedLots = chosenChecks.reduce((sum, check) => sum + check.moved, 0);
  const lateLots = chosenChecks.reduce((sum, check) => sum + check.late, 0);
  const overloadedDays = chosenChecks.flatMap((check) => check.overloadedDays.map((day) => `${check.gate} ${day}`));
  const hasRedCells = overloadedDays.length > 0;
  const hasLateLots = lateLots > 0;
  const requiresReason = hasRedCells || hasLateLots;

  const noteProblem = saveNoteError(reason, requiresReason);
  // A note that is too long shows at once: waiting for Save would not help to shorten it.
  const noteError = noteProblem && (triedToSave || noteProblem.kind === "too_long") ? noteProblem.text : null;
  const cutoffMissing = releasePreset === "custom" && !customDate;
  const cutoffError = triedToSave && cutoffMissing;

  const handleSave = () => {
    if (chosen.length === 0 || blockedDays.length > 0) return;
    if (cutoffMissing || noteProblem) {
      setTriedToSave(true);
      if (cutoffMissing) cutoffRef.current?.scrollIntoView({ block: "nearest" });
      else noteRef.current?.focus();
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
    hasRedCells ? `${overloadedDays.length} overloaded` : null,
    hasLateLots ? `${lateLots} late` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const releaseOptions: { id: ReleasePreset; label: string; date: string; title?: string }[] = [
    ...(week1Date ? [{ id: "7d" as const, label: "7 work days", date: week1Date, title: `Show through ${dayjs(week1Date).format("DD/MM/YYYY")} (7 working days)` }] : []),
    ...(week2Date && week2Date !== week1Date ? [{ id: "14d" as const, label: "14 work days", date: week2Date, title: `Show through ${dayjs(week2Date).format("DD/MM/YYYY")} (14 working days)` }] : []),
    { id: "all", label: "All dates", date: "" },
    { id: "custom", label: "Pick date", date: customDate || week1Date || today || "" },
  ];
  const chooseRelease = (id: ReleasePreset, date: string) => {
    setReleasePreset(id);
    if (date) setCustomDate(date);
  };

  const checkCells = [
    { label: "Moved lots", value: movedLots, alert: false, title: "Lots moved from their Summary Gate date, on the chosen gates" },
    { label: "Overloaded days", value: overloadedDays.length, alert: hasRedCells,
      title: hasRedCells
        ? `Days above 100%: ${overloadedDays.slice(0, 8).join(", ")}${overloadedDays.length > 8 ? `, +${overloadedDays.length - 8} more` : ""}`
        : "No day above 100% on the chosen gates" },
    { label: "Late lots", value: lateLots, alert: hasLateLots, title: "Moved lots that would finish late, on the chosen gates" },
  ];

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="planning-summary-gate leveling-theme fixed inset-0 z-[120] flex overflow-y-auto p-3 sm:p-4">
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

          {/* No overflow-hidden: the date picker opens over the dialog's edge. */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-plan-title"
            aria-busy={isSaving}
            initial={{ opacity: 0, scale: 0.96, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 10 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="relative z-10 m-auto flex w-full max-w-[560px] flex-col rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl tabular-nums"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-base-300 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-base-300 bg-base-200/50 text-base-content/70">
                  <Save size={16} />
                </div>
                <div className="min-w-0">
                  <h2 id="save-plan-title" className="text-base font-bold leading-tight">Save Plan</h2>
                  <p className="mt-0.5 text-xs text-base-content/65">Each gate is saved on its own, as a new version.</p>
                </div>
              </div>
              <button type="button" onClick={onClose} disabled={isSaving} aria-label="Close"
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-base-content/50 transition-colors hover:bg-base-200 hover:text-base-content">
                <X size={17} />
              </button>
            </div>

            <div className="space-y-5 px-5 py-5">
              {/* 1. Gates */}
              <section className="space-y-2" role="group" aria-label="Gates to save">
                <div className="flex min-h-6 items-center justify-between gap-2">
                  <h3 className={DIALOG_LABEL}>Gates to save</h3>
                  <GateShortcuts gates={primaryRows.map((row) => row.gate)} selected={selectedGates} currentGate={currentGate}
                    onChange={setSelectedGates} />
                </div>

                <ul className={`-m-1 grid max-h-[272px] gap-2 overflow-y-auto p-1 ${GATE_COLUMNS[Math.min(primaryRows.length, 3)] ?? ""}`}>
                  {primaryRows.map(({ gate, current, releasedThrough, draft }) => {
                    const active = selectedGates.has(gate);
                    // A gate without changes keeps its version, unless its last date on Planning In Gate changes.
                    const makesVersion = Boolean(draft) || current === 0 || releasedThrough !== effectiveReleasedThroughDate;
                    const change = [
                      draft ? SAVE_MODE_BADGE[draft.mode]?.label : null,
                      draft?.movedCards ? `${draft.movedCards} moved` : null,
                      draft?.reorderedDays ? `${draft.reorderedDays} reordered` : null,
                    ].filter(Boolean).join(" · ") || (draft ? "Changed" : makesVersion ? (current === 0 ? "No plan yet" : "In Gate dates only") : "No changes");
                    return (
                      <li key={gate} className="min-w-0">
                        <label className={`relative flex h-full cursor-pointer flex-col rounded-xl border bg-base-100 px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-[#4f46e5]/30 ${
                          active ? "border-[#4f46e5]" : "border-base-300 hover:border-base-content/30"}`}>
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => toggleGate(gate)}
                            className="sr-only"
                          />
                          <span className="flex items-center justify-between gap-2">
                            <span className={`truncate text-sm font-bold ${active ? "" : "text-base-content/60"}`}>{gate}</span>
                            <span aria-hidden="true" className={`flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors ${
                              active ? "border-[#4f46e5] bg-[#4f46e5] text-white" : "border-base-content/25"}`}>
                              {active && <Check size={11} strokeWidth={3.5} />}
                            </span>
                          </span>
                          <span className={`mt-1 flex text-xs text-base-content/70 ${primaryRows.length === 1 ? "justify-between gap-3" : "flex-1 flex-col justify-between gap-0.5"}`}>
                            <span>{change}</span>
                            <span className="shrink-0">
                              {current === 0 ? "First save" : active && makesVersion ? <span className="font-semibold text-base-content">New version {current + 1}</span> : `Version ${current}`}
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>

                {firstSaveRows.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
                    <span className="mr-0.5 text-xs text-base-content/65">Not saved yet</span>
                    {firstSaveRows.map(({ gate }) => {
                      const active = selectedGates.has(gate);
                      return (
                        <button
                          key={gate}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleGate(gate)}
                          className={`${chipClass(active)} h-7`}
                        >
                          {active && <Check size={11} strokeWidth={3} />}
                          {gate}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {blockedDays.length > 0 && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-950">
                  <p className="font-bold">
                    {blockedGates.join(", ")} cannot be saved: your changes put more work over its capacity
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

              {/* 2. Plan check: counted over the gates chosen above */}
              <section className="space-y-2">
                <h3 className={DIALOG_LABEL}>Plan check <span className="font-normal text-base-content/65">· chosen gates</span></h3>
                <dl className="flex divide-x divide-base-300 rounded-lg border border-base-300">
                  {checkCells.map(({ label, value, alert, title }) => (
                    <div key={label} title={title} className="min-w-0 flex-1 px-3.5 py-2.5">
                      <dt className="truncate text-xs text-base-content/65">{label}</dt>
                      <dd className={`mt-0.5 text-lg font-semibold leading-tight ${alert ? "text-rose-600" : ""}`}>{chosen.length ? value.toLocaleString("en-US") : "–"}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              {/* 3. Planning In Gate visibility */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className={DIALOG_LABEL}>Show on Planning In Gate</h3>
                  <span className="text-xs text-base-content/65">{releaseDetail}</span>
                </div>
                <div role="group" aria-label="Show on Planning In Gate" className="flex h-9 gap-0.5 rounded-lg border border-base-300 bg-base-200/60 p-0.5">
                  {releaseOptions.map(({ id, label, date, title }) => (
                    <button key={id} type="button" aria-pressed={releasePreset === id} title={title} onClick={() => chooseRelease(id, date)}
                      className={`flex-1 cursor-pointer whitespace-nowrap rounded-md px-1 text-xs font-semibold transition-colors ${
                        releasePreset === id ? "bg-[#4f46e5] text-white shadow-xs" : "text-base-content/70 hover:bg-base-300/50 hover:text-base-content"}`}>
                      {label}
                    </button>
                  ))}
                </div>

                {releasePreset === "custom" && (
                  <div ref={cutoffRef} className="space-y-2">
                    <CallyDatePicker
                      value={customDate}
                      min={today}
                      onChange={setCustomDate}
                      placeholder="Select cutoff date"
                      className={`w-full ${cutoffError ? "rounded-lg ring-1 ring-rose-600" : ""}`}
                    />
                    {cutoffError && <FieldError id="save-gates-cutoff-error">Pick the last date to show.</FieldError>}
                  </div>
                )}

                {effectiveReleasedThroughDate && (
                  <p className="text-xs text-base-content/65">
                    Dates after {dayjs(effectiveReleasedThroughDate).format("DD/MM/YYYY")} are still saved here, just hidden on Planning In Gate.
                  </p>
                )}
              </section>

              {/* 4. Note / Reason */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className={DIALOG_LABEL} htmlFor="save-gates-reason">
                    {requiresReason ? "Approval note" : "Note"}{" "}
                    {requiresReason && <span className="text-rose-600">*</span>}
                  </label>
                  <span className="text-xs text-base-content/65">
                    {requiresReason ? `Required: ${requiredHint}` : "Optional"}
                  </span>
                </div>

                {requiresReason && (
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_REASONS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        aria-pressed={reason === preset.value}
                        onClick={() => setReason(preset.value)}
                        className={`${chipClass(reason === preset.value)} h-7`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}

                <textarea
                  ref={noteRef}
                  id="save-gates-reason"
                  rows={3}
                  value={reason}
                  aria-required={requiresReason}
                  aria-invalid={noteError ? true : undefined}
                  aria-describedby={noteError ? "save-gates-reason-error" : undefined}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={requiresReason ? "Enter a reason or pick one above" : "Optional note"}
                  className={`block w-full resize-y rounded-lg border bg-base-100 px-3.5 py-2.5 text-[13px] placeholder:text-base-content/45 focus:outline-none ${
                    noteError ? "border-rose-600 ring-2 ring-rose-600/15" : "border-base-300 focus:border-[#4f46e5]"}`}
                />

                {noteError && <FieldError id="save-gates-reason-error">{noteError}</FieldError>}
              </section>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-base-300 px-5 py-4">
              <button type="button" onClick={onClose} disabled={isSaving}
                className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200">
                Cancel
              </button>
              <button type="button" onClick={handleSave} disabled={isSaving || chosen.length === 0 || blockedDays.length > 0}
                className="btn btn-sm h-9 cursor-pointer rounded-xl border-0 bg-[#4f46e5] px-5 text-xs font-semibold text-white shadow-xs hover:bg-[#4338ca] disabled:bg-base-200 disabled:text-base-content/40">
                {isSaving && <span className="loading loading-spinner loading-xs" />}
                {isSaving
                  ? "Saving…"
                  : chosen.length === 0
                    ? "Save"
                    : chosen.length === 1
                      ? `Save ${chosen[0].gate}`
                      : `Save ${chosen.length} gates`}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
