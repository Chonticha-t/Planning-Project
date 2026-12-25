import type { Shift, ShiftConfig, SpecialDay } from "../types.ts";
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

/** What a shift is set to on a date ("Off", "3 MC", "3 MC · OT", "OT", "Normal"); undefined on the standard. */
export const specialDayText = (gate: string, shift: ShiftConfig, date: string): string | undefined => {
  const day = shift.specialDays[date];
  if (day === "off") return SPECIAL_LABEL.off;
  const mc = dailyMcText(gate, shift, date);
  if (mc !== undefined) return `${mc}${day === "ot" ? " · OT" : ""}`;
  return day && SPECIAL_LABEL[day];
};

/**
 * How a calendar date is shown, from the day type and Daily MC of the chosen gates and shifts ("mix"
 * where they differ). A difference in either one is "mix"; null = the standard.
 */
export const dateStatus = (day: SpecialDay | "mix" | undefined, mc: string | undefined): DateStatus | null => {
  if (day === "off") return "off";
  if (day === "mix" || mc === "mix") return "mix";
  return mc !== undefined ? "mc" : day ?? null;
};

/** What one gate has set on a date. Shifts with the same value share an entry; a shift on its standard has none. */
export interface GateOnDate {
  gate: string;
  values: { shifts: Shift[]; text: string; status: DateStatus | null }[];
}
/** A date the chosen gates do not share: the gates that have it set, and how many keep their standard. */
export interface GatesOnDate {
  /** "2 of 3 gates" have it set. */
  text: string;
  set: GateOnDate[];
  standardCount: number;
}

export const gatesOnDate = (
  gates: readonly { gate: string; shifts: Record<Shift, ShiftConfig> }[],
  shifts: readonly Shift[],
  date: string
): GatesOnDate => {
  const set = gates.flatMap(({ gate, shifts: configs }): GateOnDate[] => {
    const values: GateOnDate["values"] = [];
    for (const shift of shifts) {
      const text = specialDayText(gate, configs[shift], date);
      if (text === undefined) continue;
      const same = values.find((value) => value.text === text);
      if (same) same.shifts.push(shift);
      else values.push({ shifts: [shift], text, status: dateStatus(configs[shift].specialDays[date], dailyMcText(gate, configs[shift], date)) });
    }
    return values.length ? [{ gate, values }] : [];
  });
  return { text: `${set.length} of ${gates.length} gates`, set, standardCount: gates.length - set.length };
};

/** The same as one sentence, for screen readers. */
export const gatesOnDateText = ({ set, standardCount }: GatesOnDate): string =>
  [
    ...set.map(({ gate, values }) => `${gate}: ${values.map(({ shifts, text }) => `${shifts.map((s) => (s === "day" ? "Day" : "Night")).join(" and ")} ${text}`).join(", ")}`),
    ...(standardCount ? [`Other gates (${standardCount}): standard`] : []),
  ].join("; ");
