/**
 * Field errors for Capacity Configuration, checked while the planner types. The rules copy the
 * backend's `parseShift` in capacityLeveling.js, so a shift without errors here is not refused on Save:
 *  - every minutes field is 0–1440;
 *  - MC, MC per type and manpower are blank or a whole number of zero or more;
 *  - the breaks that are on plus the fixed minutes may not exceed the shift length;
 *  - shift length plus OT minutes may not exceed one day (checked whether OT is on or not, as the backend does).
 */
import { SHIFT_FIXED_MIN } from "./levelingCalculations.ts";
import type { Shift, ShiftConfig } from "../types.ts";

export type MinutesField = "minPerShift" | "break1Min" | "break2Min" | "lunchMin" | "otMinutes";
export type CountField = "mcLines" | "manpower";
/** A field of one shift; an MC type is written `mcType:<key>` (e.g. `mcType:Q`). */
export type ShiftField = MinutesField | CountField | `mcType:${string}`;
export type ShiftErrors = Partial<Record<ShiftField, string>>;

const MAX_MINUTES = 1440;

export const minutesError = (value: number): string | null =>
  Number.isFinite(value) && value >= 0 && value <= MAX_MINUTES ? null : `Enter 0–${MAX_MINUTES} min.`;

export const countError = (value: number | null | undefined): string | null =>
  value === null || value === undefined || (Number.isInteger(value) && value >= 0) ? null : "Enter a whole number, 0 or more.";

const MINUTES_FIELDS: readonly MinutesField[] = ["minPerShift", "break1Min", "break2Min", "lunchMin", "otMinutes"];

/** The errors of one shift, keyed by field; empty when the shift can be saved. */
export const shiftErrors = (shift: ShiftConfig, code: Shift): ShiftErrors => {
  const errors: ShiftErrors = {};
  for (const field of MINUTES_FIELDS) {
    const message = minutesError(shift[field]);
    if (message) errors[field] = message;
  }
  for (const field of ["mcLines", "manpower"] as const) {
    const message = countError(shift[field]);
    if (message) errors[field] = message;
  }
  for (const [key, value] of Object.entries(shift.mcTypes ?? {})) {
    const message = countError(value);
    if (message) errors[`mcType:${key}`] = message;
  }

  const breaks = (shift.break1 ? shift.break1Min : 0) + (shift.break2 ? shift.break2Min : 0) + (shift.lunch ? shift.lunchMin : 0);
  if (!errors.minPerShift && breaks + SHIFT_FIXED_MIN[code] > shift.minPerShift) {
    errors.minPerShift = `Breaks + fixed ${SHIFT_FIXED_MIN[code]} min exceed the shift length.`;
  }
  if (!errors.minPerShift && !errors.otMinutes && shift.minPerShift + shift.otMinutes > MAX_MINUTES) {
    errors.otMinutes = `Shift length + OT exceed ${MAX_MINUTES} min.`;
  }
  return errors;
};

export const hasShiftErrors = (errors: ShiftErrors) => Object.keys(errors).length > 0;

/** Error of the number of lines that work OT on the Special Days & Daily MC tab (AT-FIN). */
export const otLinesError = (value: number, lines: number): string | null =>
  Number.isInteger(value) && value >= 1 && value <= lines ? null : lines > 0 ? `Enter 1–${lines}.` : "No lines on these dates.";

/** Error of the OT lines given to MP groups (lines per mp), or null: whole numbers adding up to 1..lines. */
export const otMpError = (groups: Record<string, number>, lines: number): string | null => {
  const counts = Object.values(groups);
  const total = counts.reduce((sum, count) => sum + count, 0);
  return counts.every((count) => Number.isInteger(count) && count >= 0) && total >= 1 && total <= lines
    ? null : `Enter 1–${lines} lines in total.`;
};

/** Error of the Custom MC count on the Special Days & Daily MC tab. */
export const customMcError = (value: number): string | null =>
  Number.isInteger(value) && value >= 0 ? null : "Enter a whole number, 0 or more.";
