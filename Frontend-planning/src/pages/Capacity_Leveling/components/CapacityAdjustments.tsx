import React, { useState } from "react";
import dayjs from "dayjs";
import { ChevronRight, Power, Undo2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { AdjustCapacityDialog, UndoChangeDialog } from "../../Planning_In_Gate/components/AdjustCapacityDialog";
import { boardOutlook, dayText, undoneText, type ChangeEffect } from "../../Planning_In_Gate/utils/changeEffect";
import { CHANGE_DONE, changeHours, type ExtraDraft } from "../../Planning_In_Gate/utils/extraLines";
import type { Adjustments } from "../hooks/useAdjustments";
import { changeMinutes } from "../utils/capacityChanges";
import { BTN_PRIMARY, BTN_SECONDARY } from "../utils/dialogStyles";

const HEAD = "px-4 py-2.5 text-left text-[12px] font-medium text-slate-500";
const minutes = (value: number) => Math.round(value).toLocaleString("en-US");

/** The add and undo dialogs over Capacity Configuration, one at a time. */
export const AdjustmentDialogs: React.FC<{
  model: Adjustments;
  /** Capacity Configuration has edits that are not saved, so the numbers here do not count them. */
  unsaved: boolean;
}> = ({ model, unsaved }) => {
  const { store, target, undoing, infoOf, loadOf } = model;
  const note = unsaved ? "Capacity Configuration has edits that are not saved. These numbers use the saved settings." : null;

  if (undoing) {
    const info = infoOf(undoing.gate, undoing.date);
    return (
      <UndoChangeDialog info={info} change={undoing} note={note} busy={store.busy}
        effect={{
          ...boardOutlook(undoing, true),
          ...loadOf(undoing.gate, undoing.date, info.changes, info.changes.filter((change) => change.id !== undoing.id)),
        }}
        onCancel={model.endUndo}
        onConfirm={async () => { if (await store.undo(undoing)) model.endUndo(); }} />
    );
  }
  if (!target) return null;

  const { gate, date } = target;
  const info = infoOf(gate, date);
  const effectOf = (draft: ExtraDraft): ChangeEffect => ({
    ...boardOutlook(draft, false),
    ...loadOf(gate, date, info.changes, [...info.changes, { ...draft, id: "draft", gate, date, openedBy: "", openedAt: "" }]),
  });
  const closed = info.day && (info.day.off || !(info.day.shifts.day.open || info.day.shifts.night.open));
  const blocked = !info.day ? model.dateError ?? (model.dateLoading ? "Loading this date…" : `${gate} has no capacity on this date.`)
    : closed ? `${gate} is closed on this date. ${unsaved ? "If you just opened it here, save the changes first." : "Open it under Whole shift first."}` : null;
  return (
    <AdjustCapacityDialog info={info} closeReady={store.closeReady} effectOf={effectOf} note={note} busy={store.busy} blocked={blocked}
      onUndo={model.startUndo} onCancel={model.close}
      onConfirm={async (draft) => { if (await store.change(gate, date, draft)) model.close(); }} />
  );
};

/** All Gates, Added / stopped: the machines added or stopped at every gate from today on, and the ones just undone. */
export const AdjustmentList: React.FC<{ model: Adjustments; onAdd: () => void }> = ({ model, onAdd }) => {
  const { store, today, changes, undone, infoOf, clockOf } = model;
  const { requirePlanner } = useAuth();
  const [undoneOpen, setUndoneOpen] = useState(false);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {store.error && (
        <p role="alert" className="mb-3 text-[12.5px] text-amber-800">
          {store.error} <button type="button" className="font-semibold underline cursor-pointer" onClick={store.reload}>Retry</button>
        </p>
      )}

      {changes.length === 0 ? (
        <div className="flex flex-col items-center rounded-lg border border-dashed border-slate-300 px-5 py-10 text-center text-[13px] text-slate-600">
          {store.ready ? "No machine is added or stopped from today on." : store.loading ? "Loading…" : "The list is not available."}
          {store.ready && (
            <button type="button" onClick={onAdd} className={`${BTN_PRIMARY} mt-4`}>
              <Power size={14} />
              Add or stop a machine
            </button>
          )}
        </div>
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
                const { day, changes: onDate, machines, clock } = infoOf(change.gate, change.date);
                const added = changeMinutes(day, onDate, change, machines, clock);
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
                    <td className="px-4 py-2.5 text-slate-700">{changeHours(change, clock)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700"
                      title={added === 0 ? "The capacity setting already has this machine that way or runs every machine, or the date is closed" : undefined}>
                      {added === null ? "—" : added === 0 ? "Not counted" : `${added > 0 ? "+" : "−"}${minutes(Math.abs(added))} min`}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{change.openedBy} · {dayjs(change.openedAt).format("DD/MM HH:mm")}</td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" disabled={store.busy} onClick={() => void requirePlanner(() => model.startUndo(change))}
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

      {undone.length > 0 && <section className="mt-4">
        <h3>
          <button type="button" aria-expanded={undoneOpen} onClick={() => setUndoneOpen((open) => !open)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-indigo-500">
            <ChevronRight size={14} className={`shrink-0 transition-transform ${undoneOpen ? "rotate-90" : ""}`} />
            Recently undone ({undone.length})
          </button>
        </h3>
        {undoneOpen && <ul className="mt-1 space-y-1 pl-[26px] text-[12.5px] text-slate-600">
          {undone.map((change) => <li key={change.id}>{dayText(change.date, today)}, {change.gate}: {undoneText(change, clockOf(change.gate, change.date))}</li>)}
        </ul>}
      </section>}
    </div>
  );
};
