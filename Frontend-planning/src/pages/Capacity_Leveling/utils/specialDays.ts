import type { ShiftConfig, SpecialDay } from "../types.ts";
import { mcTypesLabel, sumMcTypes, type McTypes } from "./mcTypes.ts";

/**
 * The shift after one date is set to a day type, or cleared (null). `mc` is that date's Daily MC: a
 * count, or the count per machine type (AT-FVAC), whose sum becomes the date's MC. Without `mc` the date
 * keeps its Daily MC, except on a day off or a clear.
 */
export const withSpecialDay = (shift: ShiftConfig, date: string, day: SpecialDay | null, mc?: number | McTypes): ShiftConfig => {
  const specialDays = { ...shift.specialDays };
  const specialMc = { ...shift.specialMc };
  const specialMcTypes = { ...shift.specialMcTypes };
  if (day) specialDays[date] = day;
  else delete specialDays[date];
  if (mc !== undefined || day === null || day === "off") {
    delete specialMc[date];
    delete specialMcTypes[date];
  }
  if (typeof mc === "number") specialMc[date] = mc;
  else if (mc) {
    specialMc[date] = sumMcTypes(mc) ?? 0;
    specialMcTypes[date] = mc;
  }
  return { ...shift, specialDays, specialMc, specialMcTypes };
};

/** A date's Daily MC as text: "Q 3 · P 9" where it is set per machine type, else "12 MC"; undefined without one. */
export const dailyMcText = (gate: string, shift: ShiftConfig, date: string): string | undefined => {
  const mc = shift.specialMc?.[date];
  return mc === undefined ? undefined : mcTypesLabel(gate, shift.specialMcTypes?.[date]) ?? `${mc} MC`;
};

export const SPECIAL_LABEL: Record<SpecialDay, string> = { ot: "OT", work: "Normal", off: "Off" };

export type DateStatus = SpecialDay | "mc" | "mix";

/**
 * How a calendar date is shown, from the day type and Daily MC of the chosen shifts ("mix" where Day
 * and Night differ). A difference in either one is "mix"; null = the standard.
 */
export const dateStatus = (day: SpecialDay | "mix" | undefined, mc: string | undefined): DateStatus | null => {
  if (day === "off") return "off";
  if (day === "mix" || mc === "mix") return "mix";
  return mc !== undefined ? "mc" : day ?? null;
};
