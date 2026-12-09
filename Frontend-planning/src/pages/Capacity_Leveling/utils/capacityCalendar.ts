import type { Shift, SpecialDay } from "../types";

/** tbl_date's result per shift for one date: true = Working day, false = Holiday. */
export type ShiftOpen = Record<Shift, boolean>;
/** The factory calendar of the dates loaded, keyed by YYYY-MM-DD. */
export type FactoryCalendar = Record<string, ShiftOpen>;

const isDateKey = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * The rows of GET /planning_summary_gate/calendar as a calendar per shift. A row without `shifts`
 * (an older backend) uses its day result for both shifts; rows that are not valid are skipped.
 */
export const parseFactoryCalendar = (rows: unknown): FactoryCalendar => {
  const calendar: FactoryCalendar = {};
  if (!Array.isArray(rows)) return calendar;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const { date, is_working: isWorking, shifts } = row as { date?: unknown; is_working?: unknown; shifts?: unknown };
    if (!isDateKey(date)) continue;
    const own = shifts && typeof shifts === "object" ? (shifts as Partial<Record<Shift, unknown>>) : null;
    if (own && typeof own.day === "boolean" && typeof own.night === "boolean") {
      calendar[date] = { day: own.day, night: own.night };
    } else if (typeof isWorking === "boolean") {
      calendar[date] = { day: isWorking, night: isWorking };
    }
  }
  return calendar;
};

/**
 * Whether the factory calendar opens a shift on a date. Without the calendar (not loaded or the
 * date missing) the page falls back to its earlier rule: Sunday is off, every other day works.
 */
export const calendarShiftOpen = (calendar: FactoryCalendar | null, date: string, shift: Shift): boolean => {
  const known = calendar?.[date];
  if (known) return known[shift];
  return new Date(`${date}T00:00:00Z`).getUTCDay() !== 0;
};

/**
 * Whether a shift takes work on a date, by the same rule as the backend (effectiveShift in
 * capacityLeveling.js): a Special Day of off closes it, work or ot opens it even on a holiday or
 * with the shift turned off, and otherwise it needs both the shift switch and the calendar.
 * A machine count alone never opens a holiday.
 */
export const shiftRuns = (shiftEnabled: boolean, calendarOpen: boolean, special?: SpecialDay): boolean => {
  if (special === "off") return false;
  if (special === "work" || special === "ot") return true;
  return shiftEnabled && calendarOpen;
};

/** The first and last date of the month of `monthStart` (YYYY-MM-DD), for the calendar request. */
export const monthRange = (monthStart: string): { start: string; end: string } => {
  const [year, month] = monthStart.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (value: number) => String(value).padStart(2, "0");
  return { start: `${year}-${pad(month)}-01`, end: `${year}-${pad(month)}-${pad(last)}` };
};
