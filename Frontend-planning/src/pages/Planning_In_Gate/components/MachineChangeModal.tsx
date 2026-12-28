import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { Power, PowerOff, X } from "lucide-react";
import { Dropdown } from "../../Capacity_Leveling/components/Dropdown";
import "../../Capacity_Leveling/darkTheme.css";
import { chipClass, DIALOG_LABEL } from "../../Capacity_Leveling/utils/dialogStyles";
import type { LineBoardData } from "../hooks/useLineBoard";
import { SHIFT_END, startChoices, workMinute, type ExtraDraft, type ExtraMachine } from "../utils/extraLines";

const UNTIL = [
  { value: "day", label: "End of D/S", time: "20:00" },
  { value: "night", label: "End of N/S", time: "08:00" },
] as const;
const NOTICE = "rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950";
const minutes = (value: number) => Math.round(value).toLocaleString("en-US");

interface Stat { label: string; value: string; unit?: string; sub: string; alert?: boolean }
const overStat = (before: number, after: number): Stat => ({
  label: "Over capacity", value: before === after ? String(before) : `${before} → ${after}`,
  sub: before === after ? "lots, no change" : "lots", alert: after > before,
});

/** The frame of the machine dialogs: the same shell, labels and buttons as the Planning Leveling dialogs (Save Plan). */
function MachineDialog({ title, note, closes, confirmText, stats, busy, disabled = false, onCancel, onConfirm, children }: {
  title: string;
  note: string;
  /** Whether confirming takes a machine off the board (red button), instead of adding one. */
  closes: boolean;
  confirmText: string;
  stats: readonly Stat[];
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const dialogRef = useRef<HTMLFormElement>(null);
  const Icon = closes ? PowerOff : Power;

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    // An open dropdown takes Escape for itself (preventDefault).
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !busy) onCancel();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [busy, onCancel]);

  return createPortal(
    <div className="planning-summary-gate leveling-theme fixed inset-0 z-[120] flex overflow-y-auto p-3 sm:p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16 }}
        onClick={() => { if (!busy) onCancel(); }}
        className="fixed inset-0 bg-slate-900/45"
      />
      {/* No overflow-hidden: the dropdown lists open over the dialog's edge. */}
      <motion.form
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="machine-change-title"
        aria-describedby="machine-change-note"
        aria-busy={busy}
        initial={{ opacity: 0, scale: 0.96, y: 14 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        onSubmit={(event) => { event.preventDefault(); if (!disabled && !busy) onConfirm(); }}
        className="relative z-10 m-auto flex w-full max-w-[480px] flex-col rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl tabular-nums outline-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-base-300 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-base-300 bg-base-200/50 text-base-content/70">
              <Icon size={16} />
            </div>
            <div className="min-w-0">
              <h2 id="machine-change-title" className="truncate text-base font-bold leading-tight">{title}</h2>
              <p id="machine-change-note" className="mt-0.5 text-xs text-base-content/65">{note}</p>
            </div>
          </div>
          <button type="button" onClick={onCancel} disabled={busy} aria-label="Close dialog"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-base-content/50 transition-colors hover:bg-base-200 hover:text-base-content">
            <X size={17} />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5">
          {children}
          {stats.length > 0 && <section className="space-y-2">
            <h3 className={DIALOG_LABEL}>Effect on today's board</h3>
            <dl aria-live="polite" className="grid grid-cols-3 divide-x divide-base-300 rounded-lg border border-base-300">
              {stats.map(({ label, value, unit, sub, alert }) => <div key={label} className="min-w-0 px-3.5 py-2.5">
                <dt className="truncate text-xs text-base-content/65" title={label}>{label}</dt>
                <dd className={`mt-0.5 text-lg font-semibold leading-tight ${alert ? "text-rose-600" : ""}`}>
                  {value}{unit && <span className="ml-1 text-xs font-medium text-base-content/65">{unit}</span>}
                </dd>
                <dd className="mt-0.5 text-[11px] leading-tight text-base-content/55">{sub}</dd>
              </div>)}
            </dl>
          </section>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-base-300 px-5 py-4">
          <button type="button" disabled={busy} onClick={onCancel}
            className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200">
            Cancel
          </button>
          <button type="submit" disabled={busy || disabled}
            className={`btn btn-sm h-9 cursor-pointer rounded-xl border-0 px-5 text-xs font-semibold text-white shadow-xs disabled:bg-base-200 disabled:text-base-content/40 ${
              closes ? "bg-rose-600 hover:bg-rose-700" : "bg-[#4f46e5] hover:bg-[#4338ca]"}`}>
            {busy && <span className="loading loading-spinner loading-xs" />}
            {busy ? "Saving…" : confirmText}
          </button>
        </div>
      </motion.form>
    </div>,
    document.body,
  );
}

interface ChangeProps {
  gate: string;
  board: LineBoardData;
  /** The running machine to close; without it the dialog opens one more machine. */
  closing?: string;
  /** The factory minute now. */
  now: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (draft: ExtraDraft) => void;
}

/** Opens one more machine, or closes a running one, on today's board to the end of a shift. Shows the effect before it is stored. */
export function MachineChangeModal({ gate, board, closing, now, busy, onCancel, onConfirm }: ChangeProps) {
  const { choices, runs, preview, named, over } = board;
  const action = closing ? "close" : "open";
  const [picked, setPicked] = useState(choices[0]?.mcNo ?? "");
  const [picksStart, setPicksStart] = useState<string | null>(null);
  const [until, setUntil] = useState<"day" | "night" | null>(null);
  const starts = useMemo(() => startChoices(now, runs), [now, runs]);
  // A choice that is gone (time moved on, someone opened the machine) falls back to the first one.
  const mcNo = closing ?? (choices.some((choice) => choice.mcNo === picked) ? picked : choices[0]?.mcNo ?? "");
  const startTime = starts.some((start) => start.value === picksStart) ? picksStart! : starts[0]?.value ?? "";
  const dayPossible = runs.day && startTime !== "" && workMinute(startTime) < SHIFT_END.day;
  const runUntil = until === "day" && dayPossible ? "day" : until === "night" && runs.night ? "night" : dayPossible ? "day" : "night";
  const draft: ExtraDraft | null = mcNo && startTime ? { mcNo, action, startTime, runUntil } : null;
  const effect = draft ? preview(draft) : null;
  // One machine to open: its name is in the title, so there is nothing to pick.
  const picksMachine = !closing && choices.length > 1;
  // Only what can still be done: a start at the current time cannot be earlier.
  const advice = [startTime !== starts[0]?.value && "start earlier", runUntil === "day" && runs.night && "run it to the end of N/S"].filter(Boolean).join(" or ");
  const noLot = board.placed.length === 0 ? `No lot is waiting at ${gate} today.`
    : `No waiting lot fits in this time.${advice && ` To take one, ${advice}.`}`;

  const stats: Stat[] = effect ? [
    { label: closing ? "Time lost" : "Time added", value: minutes(effect.minutes), unit: "min", sub: `of ${minutes(effect.fullMinutes)} min${closing ? " left" : ""}` },
    { label: closing ? "Lots moved" : `Lots on ${mcNo}`, value: String(effect.lots), sub: closing ? "to another line or shift" : "taken from the queue" },
    overStat(over, effect.over),
  ] : [];

  return <MachineDialog
    title={`${closing ? `Close ${closing}` : picksMachine ? "Open machine" : `Open ${mcNo}`} · ${gate}`}
    note="Today only. The plan and capacity settings stay the same."
    closes={Boolean(closing)} confirmText={closing ? "Close machine" : "Open machine"}
    stats={stats} busy={busy} disabled={!draft} onCancel={onCancel} onConfirm={() => { if (draft) onConfirm(draft); }}
  >
    {picksMachine && <section className="space-y-2">
      <h3 className={DIALOG_LABEL}>Machine</h3>
      <Dropdown ariaLabel="Machine" value={mcNo} onChange={setPicked}
        options={choices.map((choice) => ({ value: choice.mcNo, label: choice.mcNo, hint: choice.mcType ?? undefined }))} />
    </section>}
    {!closing && !named && choices.length > 0 && !/^Line \d+$/.test(mcNo) && (
      <p className={NOTICE}>The running lines have no machine names today. Check that {mcNo} is not already running.</p>
    )}
    <div className="grid gap-x-3 gap-y-5 sm:grid-cols-[172px_1fr]">
      <section className="space-y-2">
        <h3 className={DIALOG_LABEL}>{closing ? "Close from" : "Start time"}</h3>
        <Dropdown ariaLabel={closing ? "Close from" : "Start time"} value={startTime} onChange={setPicksStart}
          options={starts.map((start) => ({ ...start, group: workMinute(start.value) < SHIFT_END.day ? "D/S" : "N/S" }))} />
      </section>
      <section className="space-y-2" role="group" aria-labelledby="machine-change-until">
        <h3 id="machine-change-until" className={DIALOG_LABEL}>{closing ? "Closed until" : "Run until"}</h3>
        <div className="grid grid-cols-2 gap-2">
          {UNTIL.map(({ value, label, time }) => {
            const active = runUntil === value;
            const possible = value === "day" ? dayPossible : runs.night;
            return <button key={value} type="button" aria-pressed={active} disabled={!possible} onClick={() => setUntil(value)}
              title={possible ? undefined : !runs[value] ? `${value === "day" ? "D/S" : "N/S"} is not open today` : "The start time is after D/S ends"}
              className={`${chipClass(active)} h-9 justify-center whitespace-nowrap`}>
              {label} <span className={`font-medium ${active ? "text-white/80" : "text-base-content/55"}`}>{time}</span>
            </button>;
          })}
        </div>
      </section>
    </div>
    {!closing && effect?.lots === 0 && <p className={NOTICE}>{noLot}</p>}
  </MachineDialog>;
}

/**
 * Asks before a change of today is taken back: an opened machine leaves the board, a closed one runs
 * again. Renders nothing once the change is gone, for example when another planner took it back first.
 */
export function MachineUndoModal({ gate, board, id, busy, onCancel, onConfirm }: {
  gate: string;
  board: LineBoardData;
  /** The stored change to take back. */
  id: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (change: Pick<ExtraMachine, "id" | "mcNo" | "action">) => void;
}) {
  const effect = board.previewUndo(id);
  if (!effect) return null;
  const { mcNo, action, startTime, runUntil, openedBy } = effect.change;
  const closes = action === "open";
  const by = openedBy ? ` by ${openedBy}` : "";
  return <MachineDialog
    title={`${closes ? "Close" : "Reopen"} ${mcNo} · ${gate}`}
    note={`${closes ? "Opened" : "Closed"} today ${startTime}–${runUntil === "day" ? "20:00" : "08:00"}${by}`}
    closes={closes} confirmText={closes ? "Close machine" : "Reopen machine"}
    stats={[
      { label: closes ? "Time lost" : "Time added", value: minutes(effect.minutes), unit: "min", sub: `on ${mcNo}` },
      { label: "Lots moved", value: String(effect.lots), sub: "to another line or shift" },
      overStat(board.over, effect.over),
    ]}
    busy={busy} onCancel={onCancel} onConfirm={() => onConfirm({ id, mcNo, action })}
  >
    <p className="text-[13px] leading-relaxed text-base-content/80">
      {closes
        ? `${mcNo} leaves today's board as if it was never opened, and its lots go back to the other lines.`
        : `${mcNo} runs again as set in Capacity Configuration, and today's lots are shared again.`}
    </p>
  </MachineDialog>;
}
