/** Class names the Planning Leveling dialogs share (Save, Reset to Required). */
export const DIALOG_LABEL = "text-[13px] font-semibold";

const TOGGLE_ON = "border-[#4f46e5] bg-[#4f46e5] text-white";
const TOGGLE_OFF = "border-base-300 bg-base-100 text-base-content/80 hover:bg-base-200 hover:text-base-content";

/** Small on/off shortcut next to a label, such as "All". */
export const smallToggleClass = (active: boolean) =>
  `inline-flex h-6 cursor-pointer items-center rounded-md border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
    active ? TOGGLE_ON : TOGGLE_OFF
  }`;

/** A choice that is on or off. */
export const chipClass = (active: boolean) =>
  `inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
    active ? TOGGLE_ON : TOGGLE_OFF
  }`;
