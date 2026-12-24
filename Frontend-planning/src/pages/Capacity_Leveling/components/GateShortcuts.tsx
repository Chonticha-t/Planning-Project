import React from "react";
import { smallToggleClass } from "../utils/dialogStyles";

interface GateShortcutsProps {
  /** The gates "All" chooses. */
  gates: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  currentGate?: string;
  disabled?: boolean;
}

/** "All" and "Only <current gate>": each is lit while it is what is chosen, and a second click clears the choice. */
export const GateShortcuts: React.FC<GateShortcutsProps> = ({ gates, selected, onChange, currentGate, disabled = false }) => {
  if (gates.length < 2) return null;
  const all = gates.every((gate) => selected.has(gate));
  const only = currentGate !== undefined && selected.size === 1 && selected.has(currentGate);
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" aria-pressed={all} disabled={disabled} className={smallToggleClass(all)}
        onClick={() => onChange(new Set(all ? [] : gates))}>All</button>
      {currentGate && gates.includes(currentGate) && (
        <button type="button" aria-pressed={only} disabled={disabled} className={smallToggleClass(only)}
          onClick={() => onChange(new Set(only ? [] : [currentGate]))}>Only {currentGate}</button>
      )}
    </div>
  );
};
