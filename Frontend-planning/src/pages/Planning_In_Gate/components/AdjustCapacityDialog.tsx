import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { Minus, SlidersHorizontal, Undo2, X } from "lucide-react";
import type { CapacityDay } from "../../Capacity_Leveling/types";
import { Dropdown } from "../../Capacity_Leveling/components/Dropdown";
import "../../Capacity_Leveling/darkTheme.css";
import { adjustDay, allMachinesText, changeMinutes, dayAdjustment, isFreeFor, lineCounts, lineCountText } from "../../Capacity_Leveling/utils/capacityChanges";
import { DIALOG_LABEL } from "../../Capacity_Leveling/utils/dialogStyles";
import type { GateMachine } from "../utils/lineBoard";
import { dayText, type ChangeEffect } from "../utils/changeEffect";
import {
  changeText, clockText, endOn, nextDay, otOf, SHIFT_END, startChoices, workMinute, type ExtraDraft, type ExtraMachine, type ShiftClockOptions,
} from "../utils/extraLines";

/*
 * The dialogs that add or stop a machine on one date, and undo such a change. Planning In Gate and
 * Capacity Configuration both use them, so the steps, the rules and the numbers are the same on both.
 * The summary under the times says what the change does, and which other page shows it.
 */

const NOTICE = "rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950";
const minutes = (value: number) => Math.round(value).toLocaleString("en-US");

/** The gate and date a change is for. */
export interface DialogDay {
  gate: string;
  date: string;
  /** Today's factory date. */
  today: string;
  /** The date's capacity as set, without its changes. */
  day: CapacityDay | undefined;
  /** When the gate's shifts end on this date (shiftClockOf). */
  clock: ShiftClockOptions;
  /** The changes of this gate and date. */
  changes: readonly ExtraMachine[];
  /** The gate's machines. */
  machines: readonly GateMachine[];
  /** The factory minute now, or null on a later date. */
  now: number | null;
}

/** The frame of the machine dialogs and ConfirmMoveDialog: the same shell, labels and buttons as the Planning Leveling dialogs (Save Plan). */
export function MachineDialog({ title, note, icon: Icon, takesTime, confirmText, busy, disabled = false, onCancel, onConfirm, children }: {
  title: string;
  note: string;
  icon: typeof Minus;
  /** Whether confirming takes machine time away (red button), instead of adding some. */
  takesTime: boolean;
  confirmText: string;
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const dialogRef = useRef<HTMLFormElement>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    // An open dropdown takes Escape for itself (preventDefault). What this dialog handles stays here:
    // Capacity Configuration behind it would otherwise close (Escape) or save (Ctrl+S).
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const save = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
      if (event.key !== "Escape" && !save) return;
      event.preventDefault();
      if (!save && !busy) onCancel();
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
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
        className="relative z-10 m-auto flex w-full max-w-[500px] flex-col rounded-2xl border border-base-300 bg-base-100 text-base-content shadow-2xl tabular-nums outline-none"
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

        <div className="space-y-4 px-5 py-4">
          {children}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-base-300 px-5 py-4">
          <button type="button" disabled={busy} onClick={onCancel}
            className="btn btn-sm h-9 cursor-pointer rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200">
            Cancel
          </button>
          <button type="submit" disabled={busy || disabled}
            className={`btn btn-sm h-9 cursor-pointer rounded-xl border-0 px-5 text-xs font-semibold text-white shadow-xs disabled:bg-base-200 disabled:text-base-content/40 ${
              takesTime ? "bg-rose-600 hover:bg-rose-700" : "bg-[#4f46e5] hover:bg-[#4338ca]"}`}>
            {busy && <span className="loading loading-spinner loading-xs" />}
            {busy ? "Saving…" : confirmText}
          </button>
        </div>
      </motion.form>
    </div>,
    document.body,
  );
}

type Changes = readonly (ExtraDraft & Partial<ExtraMachine>)[];

/** What a change does, in two lines: the lines and the minutes, then the lots and the other page that shows it. */
function WhatChanges({ info, hours, before, after, effect, note }: {
  info: DialogDay;
  hours: Pick<ExtraDraft, "startTime" | "runUntil">;
  before: Changes;
  after: Changes;
  effect: ChangeEffect | null;
  note?: string | null;
}) {
  const { gate, day, machines, clock } = info;
  const counts = lineCounts(day, hours, before, after, machines, clock);
  const capacity = (changes: Changes) => (day ? adjustDay(day, changes, machines, clock).capacityMin : null);
  const [was, will] = [capacity(before), capacity(after)];
  const daily = (["day", "night"] as const).map((shift) => day?.shifts[shift]).find((shift) => shift?.open && shift.dailyMc);
  // From the rounded numbers, so an undo takes off exactly what adding showed.
  const gain = was === null || will === null ? null : Math.round(will) - Math.round(was);
  return <>
    <section aria-label="What changes" className="not-first:border-t not-first:border-base-300 not-first:pt-4">
      <div aria-live="polite" className="flex items-baseline justify-between gap-5">
        <div className="min-w-0 space-y-1">
          {counts.length > 0 && <p className="text-sm font-bold leading-tight">{lineCountText(counts)}</p>}
          <p className="text-xs text-base-content/70">
            {effect && <><span className={effect.lotsAlert ? "font-semibold text-rose-600" : ""}>{effect.lots}</span> {effect.otherPage} is updated too.</>}
            {daily && ` Daily MC stays ${daily.mc}.`}
          </p>
        </div>
        <div className="shrink-0 space-y-1 whitespace-nowrap text-right">
          {gain !== null && <p className="text-sm font-bold leading-tight">{gain ? `${gain > 0 ? "+" : "−"}${minutes(Math.abs(gain))} min` : "Same capacity"}</p>}
          <p className={`text-xs ${effect?.loadAlert ? "font-semibold text-rose-600" : "text-base-content/70"}`}>
            {will === null ? (day ? "No capacity set" : "Capacity not loaded") : effect?.load ? `Load ${effect.load}` : `Capacity ${minutes(will)} min`}
          </p>
        </div>
      </div>
    </section>
    {counts.some((item) => item.before > 0 && item.after === 0) && (
      <p role="alert" className={NOTICE}>No line is left running at {gate} in these hours. Its lots wait for another shift or go over capacity.</p>
    )}
    {effect?.notice && <p className={NOTICE}>{effect.notice}</p>}
    {note && <p className={NOTICE}>{note}</p>}
  </>;
}

interface AdjustProps {
  info: DialogDay;
  /** The running machine to stop; without it the dialog offers both adding and stopping. */
  stopping?: string;
  /** False until the database can store a stop. */
  closeReady: boolean;
  /** Asks to undo a change already on this date, where the page has no other Undo beside it. */
  onUndo?: (change: ExtraMachine) => void;
  /** Why nothing can be changed at this gate on this date. */
  blocked?: string | null;
  /** Something about the page that the numbers leave out. */
  note?: string | null;
  effectOf: (draft: ExtraDraft) => ChangeEffect | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (draft: ExtraDraft) => void;
}

interface Form {
  scope: string;
  /** "open|Line 7" or "close|Line 2". */
  picked: string;
  start: string | null;
  until: ExtraDraft["runUntil"] | null;
}

/**
 * Adds one more machine, or stops a running one, on one date to the end of a shift. One list holds both,
 * under their own headings; the times and what changes follow once something is chosen.
 */
export function AdjustCapacityDialog({ info, stopping, closeReady, onUndo, blocked: blockedBy, note, effectOf, busy, onCancel, onConfirm }: AdjustProps) {
  const { gate, date, day, changes, machines, now, clock } = info;
  const { open, close, runs, named, full } = useMemo(() => dayAdjustment(day, changes, machines, clock, now), [day, changes, machines, clock, now]);
  // Another gate or date starts afresh: a machine or time chosen for the last one never comes along.
  const scope = `${gate}|${date}`;
  const fresh: Form = { scope, picked: "", start: null, until: null };
  const [stored, setForm] = useState<Form>(fresh);
  const form = stored.scope === scope ? stored : fresh;
  const update = (value: Partial<Form>) => setForm({ ...form, ...value });

  // Nothing is chosen for the planner, so "Line 8" is never added by someone who meant a "Line 7" just added by another.
  const choices = [
    ...open.map((choice) => ({ ...choice, action: "open" as const })),
    ...(closeReady ? close.map((choice) => ({ ...choice, action: "close" as const })) : []),
  ].map((choice) => ({ ...choice, value: `${choice.action}|${choice.mcNo}` }));
  const chosen = stopping ? { mcNo: stopping, action: "close" as const, mcType: null } : choices.find((choice) => choice.value === form.picked);
  const gone = Boolean(form.picked) && !chosen;
  const stops = chosen?.action === "close";

  const allStarts = useMemo(() => startChoices(now, runs, { date, schedule: clock.schedule, otOn: otOf(clock) }), [now, runs, date, clock]);
  // An added machine gets only the hours when one is free: with a Custom MC in D/S every machine may already run there.
  const adding = chosen?.action === "open" ? chosen.mcNo : null;
  const { starts, endsOf, cut } = useMemo(() => {
    const isFree = (startTime: string, runUntil: ExtraDraft["runUntil"]) => !adding || isFreeFor({ mcNo: adding, action: "open", startTime, runUntil }, day, changes, machines, clock);
    const everyEnd = (start: string) => [
      ...(runs.day && workMinute(start) < endOn("day", clock) ? ["day" as const] : []),
      ...(runs.night ? ["night" as const] : []),
    ];
    const free = new Map(allStarts.map(({ value }) => [value, everyEnd(value).filter((end) => isFree(value, end))]));
    return {
      starts: allStarts.filter(({ value }) => free.get(value)!.length > 0),
      endsOf: (start: string) => free.get(start) ?? [],
      cut: allStarts.some(({ value }) => free.get(value)!.length < everyEnd(value).length),
    };
  }, [allStarts, adding, day, changes, machines, clock, runs]);
  const startTime = starts.some((item) => item.value === form.start) ? form.start! : starts[0]?.value ?? "";
  const ends = endsOf(startTime).map((end) => ({
    value: end,
    label: end === "day" ? `${clockText(endOn("day", clock))}, end of D/S` : `${clockText(endOn("night", clock))} (${nextDay(date)}), end of N/S`,
  }));
  const runUntil = ends.find((end) => end.value === form.until)?.value ?? ends[0]?.value;

  const blocked = blockedBy ?? (!allStarts.length ? "No time is left on this date."
    : !stopping && !choices.length ? full ?? "No machine can be added or stopped on this date." : null);
  const draft: ExtraDraft | null = !blocked && chosen && startTime && runUntil ? { mcNo: chosen.mcNo, action: chosen.action, startTime, runUntil } : null;

  return <MachineDialog
    title={`${stopping ? `Stop ${stopping}` : "Adjust capacity"} · ${gate}`}
    note={`${dayText(date, info.today)} only. Saved at once, and every planner sees it.`}
    icon={stopping ? Minus : SlidersHorizontal} takesTime={stops}
    confirmText={draft ? `${stops ? "Stop" : "Add"} ${draft.mcNo}` : "Save"}
    busy={busy} disabled={!draft} onCancel={onCancel} onConfirm={() => { if (draft) onConfirm(draft); }}
  >
    {changes.length > 0 && <section className="space-y-1.5">
      <h3 className={DIALOG_LABEL}>Already on this date</h3>
      <ul className="max-h-24 space-y-1 overflow-y-auto text-xs text-base-content/75">
        {changes.map((change) => <li key={change.id} className="flex items-baseline justify-between gap-3">
          <span><span className="font-semibold text-base-content">{changeText(change, clock)}</span> by {change.openedBy}
            {changeMinutes(day, changes, change, machines, clock) === 0 && ", not counted"}</span>
          {onUndo && <button type="button" disabled={busy} onClick={() => onUndo(change)} aria-label={`Undo ${change.mcNo}`}
            className="shrink-0 cursor-pointer rounded px-1.5 font-semibold text-indigo-700 hover:underline">Undo</button>}
        </li>)}
      </ul>
    </section>}
    {blocked ? <p className={NOTICE}>{blocked}</p> : <>
      {!stopping && <section className="space-y-2">
        <h3 className={DIALOG_LABEL}>Machine</h3>
        <Dropdown ariaLabel="Machine" value={form.picked} placeholder="Add or stop a machine" onChange={(value) => update({ picked: value })}
          options={choices.map(({ value, action, mcNo, mcType }) => ({
            value, label: mcNo, hint: mcType ?? undefined, group: action === "open" ? "Add a machine" : "Stop a machine",
            chosen: `${action === "open" ? "Add" : "Stop"} ${mcNo}${mcType ? ` · ${mcType}` : ""}`,
          }))} />
        {full && <p className="text-xs text-base-content/70">{full}</p>}
      </section>}
      {gone && <p role="alert" className={NOTICE}>{form.picked.split("|")[1]} can no longer be chosen: it was just added or stopped. Choose again.</p>}
      {draft && <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
        <section className="space-y-2">
          <h3 className={DIALOG_LABEL}>From</h3>
          <Dropdown ariaLabel="From" value={draft.startTime} onChange={(value) => update({ start: value })}
            options={starts.map((start) => ({ ...start, group: workMinute(start.value) < SHIFT_END.day ? "D/S" : "N/S" }))} />
        </section>
        <section className="space-y-2">
          <h3 className={DIALOG_LABEL}>Until</h3>
          <Dropdown ariaLabel="Until" value={draft.runUntil} onChange={(value) => update({ until: value as ExtraDraft["runUntil"] })} options={ends} />
        </section>
      </div>}
      {draft && cut && <p className={NOTICE}>{allMachinesText(day, machines, chosen?.mcType ?? null)} already run for part of this date, so only the free hours are listed.</p>}
      {draft && !stops && !named && !/^Line \d+$/.test(draft.mcNo) && (
        <p className={NOTICE}>The running lines have no machine names on this date. Check that {draft.mcNo} is not already running.</p>
      )}
      {draft && <WhatChanges info={info} hours={draft} before={changes} after={[...changes, draft]} effect={effectOf(draft)} note={note} />}
    </>}
  </MachineDialog>;
}

/** Asks before a change is undone: an added machine leaves that date, a stopped one runs again. */
export function UndoChangeDialog({ info, change, effect, note, busy, onCancel, onConfirm }: {
  info: DialogDay;
  change: ExtraMachine;
  effect: ChangeEffect | null;
  note?: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { gate, changes, now, clock } = info;
  const { mcNo, startTime } = change;
  const added = change.action === "open";
  return <MachineDialog
    title={`Undo ${mcNo} · ${gate}`} note={`${dayText(info.date, info.today)}: ${changeText(change, clock)} by ${change.openedBy}`}
    icon={Undo2} takesTime={added} confirmText={`Undo ${mcNo}`} busy={busy} onCancel={onCancel} onConfirm={onConfirm}
  >
    <WhatChanges info={info} hours={change} before={changes} after={changes.filter((item) => item.id !== change.id)} effect={effect} note={note} />
    {now !== null && now > workMinute(startTime) && <p role="alert" className={NOTICE}>
      {added ? `${mcNo} has run since ${startTime}. Undo takes those hours off too, as if it never ran.`
        : `${mcNo} has been stopped since ${startTime}. Undo counts those hours as worked.`} A change cannot be ended partway yet.
    </p>}
  </MachineDialog>;
}
