import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export type DropdownOption = {
  value: string;
  label: string;
  hint?: string;
  group?: string;
  /** What the closed field says, where the label needs its group to make sense; replaces the label and the group tag. */
  chosen?: string;
};

/**
 * A single-choice dropdown in the dialog's style (the native <select> list cannot be styled).
 * Options with a `group` are listed under that group's heading. Keyboard: ↑/↓ to move,
 * Enter or Space to choose, Esc to close the list only, Home/End to jump.
 */
export const Dropdown: React.FC<{
  ariaLabel: string;
  value: string;
  options: DropdownOption[];
  /** Shown while `value` is none of the options; without it the first option shows as chosen. */
  placeholder?: string;
  onChange: (value: string) => void;
}> = ({ ariaLabel, value, options, placeholder, onChange }) => {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(placeholder ? -1 : 0, options.findIndex((o) => o.value === value));
  const selected: DropdownOption | undefined = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  // Keep the highlighted option in view while moving with the keyboard.
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, highlight]);

  const openList = () => {
    setHighlight(Math.max(0, selectedIndex));
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (open) {
        // Closes only the list, not the dialog around it.
        e.preventDefault();
        setOpen(false);
      }
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const keys = ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    if (!open) {
      openList();
      return;
    }
    if (e.key === "ArrowDown") setHighlight((i) => Math.min(options.length - 1, i + 1));
    else if (e.key === "ArrowUp") setHighlight((i) => Math.max(0, i - 1));
    else if (e.key === "Home") setHighlight(0);
    else if (e.key === "End") setHighlight(options.length - 1);
    else choose(highlight);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${ariaLabel}: ${selected?.chosen ?? selected?.label ?? placeholder ?? ""}`}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={`flex h-9 w-full items-center gap-2 rounded-md border bg-white px-3 text-left text-[13px] shadow-xs outline-none transition-colors cursor-pointer ${
          open ? "border-indigo-500 ring-2 ring-indigo-500/20" : "border-slate-300 hover:border-slate-400 focus-visible:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/20"
        }`}
      >
        <span className={`min-w-0 flex-1 truncate ${selected ? "font-medium text-slate-900" : "text-slate-500"}`}>{selected?.chosen ?? selected?.label ?? placeholder}</span>
        {selected?.group && !selected.chosen && <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">{selected.group}</span>}
        <ChevronDown size={15} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 z-40 mt-1 max-h-[min(20rem,38vh)] overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg ring-1 ring-black/5"
        >
          {options.map((option, index) => {
            const isSelected = index === selectedIndex;
            const isHighlighted = index === highlight;
            const showGroup = option.group && option.group !== options[index - 1]?.group;
            return (
              <React.Fragment key={option.value}>
                {showGroup && (
                  <div
                    className={`px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 ${
                      index > 0 ? "mt-1 border-t border-slate-100" : ""
                    }`}
                  >
                    {option.group}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  data-index={index}
                  aria-selected={isSelected}
                  tabIndex={-1}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => choose(index)}
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] cursor-pointer ${
                    isHighlighted ? "bg-slate-100" : ""
                  } ${isSelected ? "font-medium text-indigo-700" : "text-slate-700"}`}
                >
                  <span className="flex w-4 shrink-0 justify-center">{isSelected && <Check size={14} className="text-indigo-600" />}</span>
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="shrink-0 text-[11.5px] font-normal text-slate-400">{option.hint}</span>}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};
