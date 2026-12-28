import { changeText, type ExtraMachine } from "../../Planning_In_Gate/utils/extraLines";

/** One line per machine added (blue) or stopped (grey) on a date, for the load grid's tooltip and the board's day header. */
export const MachineChangeLines = ({ changes }: { changes: readonly ExtraMachine[] }) => (
  <ul className="space-y-0.5 leading-snug tabular-nums">
    {changes.map((change) => (
      <li key={change.id} title={change.openedBy ? `by ${change.openedBy}` : undefined}
        className={`truncate font-semibold ${change.action === "close" ? "text-slate-600" : "text-blue-700"}`}>
        {changeText(change)}
      </li>
    ))}
  </ul>
);
