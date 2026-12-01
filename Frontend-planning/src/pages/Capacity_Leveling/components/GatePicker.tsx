import React from "react";

interface GatePickerProps {
  label: string;
  gates: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** Small text after a gate, for example "3 lots". */
  detail?: (gate: string) => string | null;
  currentGate?: string;
  disabled?: boolean;
}

/** Checkbox list of gates with "All" and "Only <current gate>" shortcuts. */
export const GatePicker: React.FC<GatePickerProps> = ({
  label, gates, selected, onChange, detail, currentGate, disabled = false,
}) => {
  const toggle = (gate: string) => {
    const next = new Set(selected);
    if (next.has(gate)) next.delete(gate);
    else next.add(gate);
    onChange(next);
  };
  return (
    <div className="rounded-xl border border-base-300 p-3 space-y-2" role="group" aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-base-content">{label}</span>
        {gates.length > 1 && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <button type="button" disabled={disabled} className="px-2 py-0.5 rounded-md border border-base-300 hover:bg-base-200 cursor-pointer"
              onClick={() => onChange(new Set(gates))}>All</button>
            {currentGate && gates.includes(currentGate) && (
              <button type="button" disabled={disabled} className="px-2 py-0.5 rounded-md border border-base-300 hover:bg-base-200 cursor-pointer"
                onClick={() => onChange(new Set([currentGate]))}>Only {currentGate}</button>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {gates.map((gate) => {
          const extra = detail?.(gate);
          return (
            <label key={gate}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs cursor-pointer ${
                selected.has(gate) ? "border-primary/60 bg-primary/5" : "border-base-300 hover:bg-base-200/60"
              }`}>
              <input type="checkbox" className="checkbox checkbox-xs" disabled={disabled}
                checked={selected.has(gate)} onChange={() => toggle(gate)} />
              <span className="font-bold">{gate}</span>
              {extra && <span className="text-base-content/55">{extra}</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
};
