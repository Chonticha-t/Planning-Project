import React from "react";
import { GateShortcuts } from "./GateShortcuts";
import { gateSections } from "../utils/gateSections";
import { chipClass, DIALOG_LABEL } from "../utils/dialogStyles";

interface GatePickerProps {
  label: string;
  gates: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  currentGate?: string;
  /** Gates with unsaved changes, marked with a dot. */
  dirtyGates?: ReadonlySet<string>;
  disabled?: boolean;
}

/** Choice of gates, one row per production line, with "All" and "Only <current gate>" shortcuts. */
export const GatePicker: React.FC<GatePickerProps> = ({
  label, gates, selected, onChange, currentGate, dirtyGates, disabled = false,
}) => {
  const toggle = (gate: string) => {
    const next = new Set(selected);
    if (next.has(gate)) next.delete(gate);
    else next.add(gate);
    onChange(next);
  };
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className={DIALOG_LABEL}>{label}</span>
        <GateShortcuts gates={gates} selected={selected} onChange={onChange} currentGate={currentGate} disabled={disabled} />
      </div>
      <div className="divide-y divide-base-300/70 rounded-lg border border-base-300">
        {gateSections(gates).map((section) => (
          <div key={section.id} className="flex items-center gap-3 px-3.5 py-2">
            <span className="w-[68px] shrink-0 text-xs font-semibold text-base-content/90">{section.label}</span>
            <div className="grid flex-1 grid-cols-3 gap-1.5">
              {section.gates.map((gate) => {
                const active = selected.has(gate);
                return (
                  <button key={gate} type="button" aria-pressed={active} disabled={disabled} onClick={() => toggle(gate)}
                    className={`${chipClass(active)} h-8 justify-center whitespace-nowrap`}>
                    {gate}
                    {dirtyGates?.has(gate) && (
                      <span role="img" aria-label="unsaved changes" title="Unsaved changes"
                        className={`ml-0.5 size-1.5 rounded-full ${active ? "bg-amber-300" : "bg-amber-500"}`} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
