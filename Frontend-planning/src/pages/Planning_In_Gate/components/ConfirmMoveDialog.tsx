import { ArrowRight, ArrowRightLeft } from "lucide-react";
import dayjs from "dayjs";
import { DIALOG_LABEL } from "../../Capacity_Leveling/utils/dialogStyles";
import { loadStatus } from "../../Capacity_Leveling/utils/levelingCalculations";
import { formatGateQuantity } from "../../Planning_Summary_Gate/utils/gateUnits";
import { lotLoad } from "../utils/lineBoard";
import type { LotMove, MoveEnd } from "../utils/lotPins";
import { MachineDialog } from "./AdjustCapacityDialog";

const SHIFT_TEXT = { day: "D/S", night: "N/S", over: "over capacity", other: "no load" } as const;
const minutes = (value: number) => Math.round(value).toLocaleString("en-US");

function Pct({ load }: { load: MoveEnd["was"] }) {
  if (!load || load.pct === null) return <span className="text-base-content/40">—</span>;
  const status = loadStatus(load.pct);
  return <span className={`font-bold ${status === "red" ? "text-rose-600" : status === "yellow" ? "text-amber-700" : "text-emerald-700"}`}>{load.pct}%</span>;
}

/** Asks before a lot dragged on the Lines board is put there: where it was, where it goes, and both lines' load. */
export function ConfirmMoveDialog({ move, gate, day, onCancel, onConfirm }: {
  move: LotMove;
  gate: string;
  /** The board's date: "Today 29/12". */
  day: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { lot, from, to } = move;
  const load = lotLoad(lot);
  const overNow = to.is && to.is.overMin > (to.was?.overMin ?? 0) ? to.is.overMin : 0;
  const row = (title: string, end: MoveEnd) => <tr>
    <th scope="row" className="px-3.5 py-2.5 text-left font-semibold text-base-content/60">{title}</th>
    <td className="px-2 py-2.5"><strong>{end.label}</strong> {SHIFT_TEXT[end.shift]}</td>
    <td className="px-2 py-2.5 text-center">{end.place}</td>
    <td className="px-3.5 py-2.5">
      <span className="flex items-center justify-end gap-1.5">
        <Pct load={end.was} />
        {end.is && <><ArrowRight size={11} aria-label="to" className="shrink-0 text-base-content/40" /><Pct load={end.is} /></>}
      </span>
    </td>
  </tr>;
  return <MachineDialog title={`Move ${lot.label} · ${gate}`} note={`${day}: ${lot.product}`} icon={ArrowRightLeft}
    takesTime={false} confirmText="Confirm move" busy={false} onCancel={onCancel} onConfirm={onConfirm}>
    <p className="text-xs text-base-content/70">
      {[`${formatGateQuantity(lot.qty, "piece")} pcs`, load === null ? "No UPH, so the load does not count this lot" : `${minutes(load)} min`,
        lot.mustOut && `Must out ${dayjs(lot.mustOut).format("DD/MM")}`].filter(Boolean).join(" · ")}
    </p>
    <div className="overflow-hidden rounded-xl border border-base-300">
      <table className="w-full text-xs">
        <thead className="border-b border-base-300 bg-base-200/50">
          <tr className={DIALOG_LABEL}>
            <th scope="col" className="px-3.5 py-2"><span className="sr-only">From or to</span></th>
            <th scope="col" className="px-2 py-2 text-left">Line</th>
            <th scope="col" className="px-2 py-2 text-center">Position</th>
            <th scope="col" className="px-3.5 py-2 text-right">Line load</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-base-200">
          {row("From", from)}
          {row("To", to)}
        </tbody>
      </table>
    </div>
    {overNow > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
      <strong>{to.label} {SHIFT_TEXT[to.shift]} will be over by {minutes(overNow)} min.</strong> You can still move the lot there.
    </p>}
    <p className="text-xs text-base-content/70">No other lot changes line or shift. The move is stored when you click Save order.</p>
  </MachineDialog>;
}
