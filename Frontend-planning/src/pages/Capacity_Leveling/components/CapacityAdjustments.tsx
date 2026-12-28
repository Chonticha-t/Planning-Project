import React, { useMemo, useState } from "react";
import dayjs from "dayjs";
import { SlidersHorizontal, Undo2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { AdjustCapacityDialog, UndoChangeDialog, type DialogDay } from "../../Planning_In_Gate/components/AdjustCapacityDialog";
import type { useExtraMachines } from "../../Planning_In_Gate/hooks/useExtraMachines";
import { useInGateRead } from "../../Planning_In_Gate/hooks/useInGateRead";
import { boardOutlook, dayText, undoneText, type ChangeEffect } from "../../Planning_In_Gate/utils/changeEffect";
import { CHANGE_DONE, changeHours, factoryMinute, startChoices, type ExtraDraft, type ExtraMachine } from "../../Planning_In_Gate/utils/extraLines";
import { factoryWorkDate } from "../../Planning_In_Gate/utils/todayRollover";
import { fpcLineOf } from "../../Planning_Summary_Gate/utils/gateUnits";
import { fetchLevelingData } from "../hooks/api";
import type { GateCell, LevelingData, LotItem } from "../types";
import { cellWithChanges, changeMinutes, dayAdjustment, peopleGateReason } from "../utils/capacityChanges";
import { BTN_PRIMARY, BTN_SECONDARY, DIALOG_LABEL } from "../utils/dialogStyles";
import type { CapacityMachine } from "../utils/mcNos";
import { Dropdown } from "./Dropdown";

export interface AdjustmentsSource {
  store: ReturnType<typeof useExtraMachines>;
  machines: readonly CapacityMachine[];
  /** The board as loaded, its capacity without the changes; null when it could not be loaded. */
  data: LevelingData | null;
  lots: LotItem[];
}

const LINES = [
  { id: "EFPC_GEN", label: "FPC-GEN" }, { id: "EFPC_AUTO", label: "FPC-AUTO" }, { id: "EFPC_NON", label: "FPC-NON" }, { id: "SMT", label: "SMT" },
] as const;
const HEAD = "px-4 py-2.5 text-left text-[12px] font-medium text-slate-500";
const UNDONE_SHOWN = 5;
const minutes = (value: number) => Math.round(value).toLocaleString("en-US");
const pctText = (cell: GateCell) => (cell.configured && cell.capacityMin ? `${cell.pct}%` : "no capacity");
const loadText = (before: GateCell | null, after: GateCell | null): Pick<ChangeEffect, "load" | "loadAlert"> => {
  if (!before || !after) return {};
  const [was, will] = [pctText(before), pctText(after)];
  return { load: was === will ? `stays ${was}` : `${was} to ${will}`, loadAlert: was !== will && after.pct > 100 && after.pct > before.pct };
};
const nightError = () => "The night shift running now could not be loaded. Change it in Planning In Gate.";

/**
 * Capacity Configuration's Adjustments tab: the machines added or stopped on one date, from today on.
 * It is the same list Planning In Gate uses, so a change made on either page shows on both. Each
 * change is stored at once; the dialog's Save changes button has nothing to do with it.
 */
export const CapacityAdjustments: React.FC<{
  source: AdjustmentsSource;
  gate: string;
  /** Capacity Configuration has edits that are not saved, so the numbers here do not count them. */
  unsaved: boolean;
}> = ({ source, gate: shownGate, unsaved }) => {
  const { store, machines, data, lots } = source;
  const { requirePlanner } = useAuth();
  const today = factoryWorkDate();
  const [target, setTarget] = useState<{ gate: string; date: string } | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);

  // From 00:00 to 08:00 the board already starts on the next date, but the running night belongs to this one.
  const readNight = useMemo(() => (signal: AbortSignal) => fetchLevelingData(today, today, signal), [today]);
  const night = useInGateRead(`night|${today}`, Boolean(data?.days.length && data.days[0].date > today), readNight, nightError);

  const changes = store.machines.filter((change) => change.date >= today);
  const undone = store.undone.filter((change) => change.date >= today).slice(0, UNDONE_SHOWN);
  const undoing = changes.find((change) => change.id === undoId);
  const gates = useMemo(
    () => LINES.flatMap((line) => (data?.gates ?? [])
      .filter((info) => (info.group === "SMT" ? "SMT" : fpcLineOf(info.gate)) === line.id && !peopleGateReason(info.gate))
      .map((info) => ({ value: info.gate, label: info.gate, group: line.label }))),
    [data]
  );
  const days = [...(night.data?.days ?? []), ...(data?.days ?? [])].filter((day) => day.date >= today);
  const dayOf = (gate: string, date: string) => data?.capacity[gate]?.[date] ?? night.data?.capacity[gate]?.[date];
  const machinesOf = (gate: string) => machines.filter((machine) => machine.gate === gate);
  const infoOf = (gate: string, date: string): DialogDay => ({
    gate, date, today, day: dayOf(gate, date), machines: machinesOf(gate), now: date === today ? factoryMinute() : null,
    changes: store.machines.filter((change) => change.gate === gate && change.date === date),
  });
  const isClosed = (gate: string, date: string) => {
    const day = dayOf(gate, date);
    return !day || day.off || !(day.shifts.day.open || day.shifts.night.open);
  };
  const hasTime = (gate: string, date: string) => !isClosed(gate, date) &&
    startChoices(date === today ? factoryMinute() : null, dayAdjustment(dayOf(gate, date), [], machinesOf(gate)).runs).length > 0;
  /** The load % before and after, on a date the board shows. */
  const loadOf = (gate: string, date: string, before: readonly ExtraMachine[], after: readonly ExtraMachine[]) => {
    if (!data?.days.some((day) => day.date === date)) return {};
    const cell = (list: readonly ExtraMachine[]) => cellWithChanges(data, lots, gate, date, list, machines);
    return loadText(cell(before), cell(after));
  };

  const blocked = store.schemaMissing ? "Not set up yet: database table missing"
    : !store.ready ? (store.error ? null : "Loading…")
    : !data || !gates.length ? "Load the board first to see each gate's machines"
    // Otherwise the dialog would open on the next date instead of the night running now.
    : night.loading ? "Loading the night shift running now…" : null;
  const openDialog = () => {
    const gate = gates.some((option) => option.value === shownGate) ? shownGate : gates[0].value;
    setTarget({ gate, date: days.find((day) => hasTime(gate, day.date))?.date ?? days[0]?.date ?? today });
  };
  const info = target && infoOf(target.gate, target.date);
  const undoInfo = undoing && infoOf(undoing.gate, undoing.date);
  const effectOf = (draft: ExtraDraft): ChangeEffect | null => info && {
    ...boardOutlook(draft, false),
    ...loadOf(info.gate, info.date, info.changes, [...info.changes, { ...draft, id: "draft", gate: info.gate, date: info.date, openedBy: "", openedAt: "" }]),
  };
  const note = unsaved ? "Capacity Configuration has edits that are not saved. These numbers use the saved settings." : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white px-6 py-5 tabular-nums">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[620px] text-[13px] text-slate-600">
          Add or stop a machine for some hours of one date. It is the same list as Adjust capacity in Planning In Gate, and each change is saved at once.
        </p>
        <div className="flex items-center gap-2.5">
          {blocked && <span id="adjustments-blocked" className="text-[12.5px] font-medium text-slate-600">{blocked}</span>}
          <button type="button" disabled={Boolean(blocked) || !store.ready} aria-describedby={blocked ? "adjustments-blocked" : undefined}
            onClick={() => void requirePlanner(openDialog)} className={BTN_PRIMARY}>
            <SlidersHorizontal size={14} />
            Adjust capacity
          </button>
        </div>
      </div>

      {store.error && (
        <p role="alert" className="mb-3 text-[12.5px] text-amber-800">
          {store.error} <button type="button" className="font-semibold underline cursor-pointer" onClick={store.reload}>Retry</button>
        </p>
      )}
      {night.error && <p role="alert" className="mb-3 text-[12.5px] text-amber-800">{night.error}</p>}

      {changes.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 px-5 py-10 text-center text-[13px] text-slate-500">
          {store.ready ? "No machine is added or stopped from today on." : store.loading ? "Loading…" : "The list is not available."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead className="bg-slate-50/70">
              <tr>
                <th scope="col" className={HEAD}>Date</th>
                <th scope="col" className={HEAD}>Gate</th>
                <th scope="col" className={HEAD}>Machine</th>
                <th scope="col" className={HEAD}>Hours</th>
                <th scope="col" className={`${HEAD} text-right`}>Capacity</th>
                <th scope="col" className={HEAD}>By</th>
                <th scope="col" className={HEAD}><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => {
                const { day, changes: onDate, machines: gateMachines } = infoOf(change.gate, change.date);
                const added = changeMinutes(day, onDate, change, gateMachines);
                return (
                  <tr key={change.id} className="border-t border-slate-100">
                    <td className="px-4 py-2.5 font-medium text-slate-900">{dayText(change.date, today)}</td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{change.gate}</td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{change.mcNo}</span>
                      <span className={`ml-2 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium ring-1 ring-inset ${change.action === "close" ? "bg-slate-100 text-slate-700 ring-slate-200" : "bg-blue-50 text-blue-700 ring-blue-200"}`}>
                        {CHANGE_DONE[change.action]}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{changeHours(change)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700"
                      title={added === 0 ? "The capacity setting already has this machine that way, or the date is closed" : undefined}>
                      {added === null ? "—" : added === 0 ? "Not counted" : `${added > 0 ? "+" : "−"}${minutes(Math.abs(added))} min`}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{change.openedBy} · {dayjs(change.openedAt).format("DD/MM HH:mm")}</td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" disabled={store.busy} onClick={() => void requirePlanner(() => setUndoId(change.id))}
                        aria-label={`Undo ${change.mcNo} at ${change.gate}, ${dayText(change.date, today)}`} className={BTN_SECONDARY}>
                        <Undo2 size={13} />
                        Undo
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {undone.length > 0 && <section className="mt-5">
        <h3 className="text-[12.5px] font-semibold text-slate-700">Recently undone</h3>
        <ul className="mt-1.5 space-y-1 text-[12.5px] text-slate-500">
          {undone.map((change) => <li key={change.id}>{dayText(change.date, today)}, {change.gate}: {undoneText(change)}</li>)}
        </ul>
      </section>}

      {info && target && (
        <AdjustCapacityDialog
          info={info} closeReady={store.closeReady} effectOf={effectOf} note={note} busy={store.busy}
          blocked={isClosed(target.gate, target.date) ? `${target.gate} is closed on this date. Open the date in Special Days & Daily MC first.` : null}
          picker={
            <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
              <section className="space-y-2">
                <h3 className={DIALOG_LABEL}>Gate</h3>
                <Dropdown ariaLabel="Gate" value={target.gate} options={gates} onChange={(gate) => setTarget({ ...target, gate })} />
              </section>
              <section className="space-y-2">
                <h3 className={DIALOG_LABEL}>Date</h3>
                <Dropdown ariaLabel="Date" value={target.date} onChange={(date) => setTarget({ ...target, date })}
                  options={days.map((day) => ({
                    value: day.date, label: dayText(day.date, today), hint: isClosed(target.gate, day.date) ? "closed" : undefined,
                  }))} />
              </section>
            </div>
          }
          onCancel={() => setTarget(null)}
          onConfirm={async (draft) => { if (await store.change(target.gate, target.date, draft)) setTarget(null); }}
        />
      )}
      {undoing && undoInfo && (
        <UndoChangeDialog info={undoInfo} change={undoing} note={note} busy={store.busy}
          effect={{
            ...boardOutlook(undoing, true),
            ...loadOf(undoing.gate, undoing.date, undoInfo.changes, undoInfo.changes.filter((change) => change.id !== undoing.id)),
          }}
          onCancel={() => setUndoId(null)}
          onConfirm={async () => { if (await store.undo(undoing)) setUndoId(null); }} />
      )}
    </div>
  );
};
