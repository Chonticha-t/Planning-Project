import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { LineBoardData } from "../hooks/useLineBoard";
import { isShiftEnded, shiftEndMinute, shiftEndText, startChoices, workMinute, type ExtraDraft } from "../utils/extraLines";

interface Props {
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

const FIELD = "h-10 w-full rounded-lg border border-base-300 bg-base-100 px-3 text-sm font-semibold text-base-content cursor-pointer";
const LABEL = "flex flex-col gap-1 text-xs font-semibold text-base-content/70";
const minutes = (value: number) => Math.round(value).toLocaleString();
const lotText = (count: number) => `${count} lot${count === 1 ? "" : "s"}`;

/** Opens one more machine, or closes a running one, on today's board to the end of a shift. Shows the effect before it is stored. */
export function MachineChangeModal({ gate, board, closing, now, busy, onCancel, onConfirm }: Props) {
  const { choices, runs, preview, named, over, schedule, otOn } = board;
  const action = closing ? "close" : "open";
  const [picked, setPicked] = useState(choices[0]?.mcNo ?? "");
  const [picksStart, setPicksStart] = useState<string | null>(null);
  const [until, setUntil] = useState<"day" | "night" | null>(null);
  const starts = useMemo(() => startChoices(now, runs, { schedule, otOn }), [now, runs, schedule, otOn]);
  // A choice that is gone (time moved on, someone opened the machine) falls back to the first one.
  const mcNo = closing ?? (choices.some((choice) => choice.mcNo === picked) ? picked : choices[0]?.mcNo ?? "");
  const startTime = starts.some((start) => start.value === picksStart) ? picksStart! : starts[0]?.value ?? "";
  const dayEnd = shiftEndMinute("day", otOn.day, schedule);
  const dayPossible = runs.day && startTime !== "" && workMinute(startTime) < dayEnd;
  const nightPossible = runs.night && !isShiftEnded("night", now, otOn.night, schedule);
  const runUntil = until === "day" && dayPossible ? "day" : until === "night" && nightPossible ? "night" : dayPossible ? "day" : "night";
  const draft: ExtraDraft | null = mcNo && startTime ? { mcNo, action, startTime, runUntil } : null;
  const effect = draft ? preview(draft) : null;
  const verb = closing ? "Close" : "Open";

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [busy, onCancel]);

  return createPortal(
    <div className="planning-summary-gate fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/45 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="machine-change-title"
        aria-busy={busy}
        onSubmit={(event) => { event.preventDefault(); if (draft && !busy) onConfirm(draft); }}
        className="flex w-full max-w-md flex-col gap-3.5 rounded-2xl border border-base-300 bg-base-100 p-5 text-base-content shadow-2xl"
      >
        <h2 id="machine-change-title" className="text-base font-bold leading-tight">
          {closing ? `Close ${closing} · ${gate} today` : `Open machine · ${gate} today`}
        </h2>
        {!closing && <label className={LABEL}>
          Machine
          <select autoFocus className={FIELD} value={mcNo} onChange={(event) => setPicked(event.target.value)}>
            {choices.map((choice) => <option key={choice.mcNo} value={choice.mcNo}>{choice.mcNo}{choice.mcType ? ` · ${choice.mcType}` : ""}</option>)}
          </select>
          {!named && choices.length > 0 && !/^Line \d+$/.test(mcNo) && (
            <span className="font-medium text-amber-700">The running lines have no machine names today. Check that {mcNo} is not already running.</span>
          )}
        </label>}
        <div className="grid grid-cols-[2fr_3fr] gap-3">
          <label className={LABEL}>
            {closing ? "Close from" : "Start time"}
            <select autoFocus={Boolean(closing)} className={`${FIELD} tabular-nums`} value={startTime} onChange={(event) => setPicksStart(event.target.value)}>
              {starts.map((start) => <option key={start.value} value={start.value}>{start.label}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            {closing ? "Closed until" : "Run until"}
            <select className={FIELD} value={runUntil} onChange={(event) => setUntil(event.target.value as "day" | "night")}>
              <option value="day" disabled={!dayPossible}>End of D/S ({shiftEndText("day", otOn.day, schedule)})</option>
              <option value="night" disabled={!nightPossible}>End of N/S ({shiftEndText("night", otOn.night, schedule)})</option>
            </select>
          </label>
        </div>
        {effect && <dl aria-live="polite" className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 rounded-xl bg-blue-50 px-3.5 py-3 text-sm tabular-nums text-slate-900">
          <dt>{closing ? "Time lost" : "Time counted"}</dt>
          <dd className="text-right font-bold">{minutes(effect.minutes)} min <span className="font-medium text-slate-600">of {minutes(effect.fullMinutes)}{closing ? " left" : ""}</span></dd>
          <dt>{closing ? "Lots that change line or shift" : `Lots on ${mcNo}`}</dt>
          <dd className="text-right font-bold">{effect.lots}</dd>
          <dt>Over capacity</dt>
          <dd className="text-right font-bold">{over === effect.over ? lotText(over) : `${over} → ${lotText(effect.over)}`}</dd>
          {!closing && effect.lots === 0 && <dd className="col-span-2 text-xs font-medium text-amber-800">No waiting lot fits in the time counted. Start earlier or run it into N/S.</dd>}
        </dl>}
        <p className="text-xs text-base-content/60">Today only. Capacity settings, other days and the saved plan stay the same.</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onCancel}
            className="btn btn-sm h-9 rounded-xl border border-base-300 bg-base-100 px-4 text-xs font-semibold text-base-content hover:bg-base-200">
            Cancel
          </button>
          <button type="submit" disabled={busy || !draft}
            className={`btn btn-sm h-9 rounded-xl px-4 text-xs font-bold ${closing ? "border-0 bg-rose-600 text-white hover:bg-rose-700" : "btn-primary"}`}>
            {busy ? "Saving…" : `${verb} machine`}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
