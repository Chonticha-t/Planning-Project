import type { Shift, ShiftConfig } from "../types";
import { LINE_MP_GATES, MANPOWER_GATES, MANPOWER_ONLY_GATES, shiftCapacityMin, shiftMinutesPerMachine } from "./levelingCalculations.ts";
import { mcTypesOf } from "./mcTypes.ts";

/**
 * What a gate's capacity counts, so Capacity Configuration names its fields after the formula it uses:
 * - lines    (MANPOWER_GATES: FADL, AT-FADL): MC is the lines open, manpower the people per line
 *            (IE Man / Line); capacity = lines × people per line × minutes.
 * - lineMp   (LINE_MP_GATES: AT-FIN): manpower is everyone at the gate in the shift; the board opens lines as
 *            long as it has the people for one more, up to the max lines (MC; blank = no max), each product with
 *            its own people per line (MP).
 *            capacity = the people themselves (gatePeople), never people × minutes, which no % uses;
 *            lines × minutes while an open shift has no manpower entered.
 * - people   (MANPOWER_ONLY_GATES: FIN, NON-FIN, MFIN): manpower is everyone in the shift; MC is for
 *            information only; capacity = people × minutes.
 * - machines (every other gate): capacity = MC × minutes; manpower is for information only.
 */
export type CapacityBasis = "lines" | "lineMp" | "people" | "machines";

export const capacityBasis = (gate: string): CapacityBasis =>
  MANPOWER_GATES.has(gate) ? "lines"
    : Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate) ? "lineMp"
      : MANPOWER_ONLY_GATES.has(gate) ? "people" : "machines";

export interface CapacityFieldLabels {
  mc: string;
  mcSuffix: string;
  manpower: string;
  manpowerSuffix: string;
  /** False where the manpower field is hidden: AT-FVAC (machines only). */
  showManpower: boolean;
  /** The Working time note's last row: the minutes one unit of the formula works. */
  netTime: string;
}

const LABELS: Record<CapacityBasis, CapacityFieldLabels> = {
  lines: { mc: "Lines (MC)", mcSuffix: "lines", manpower: "Man / Line", manpowerSuffix: "PPL/line", showManpower: true, netTime: "Net time per person" },
  lineMp: { mc: "Max lines", mcSuffix: "lines", manpower: "Manpower / shift", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per person" },
  people: { mc: "Machines (MC) · info only", mcSuffix: "MC", manpower: "Manpower (total)", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per person" },
  machines: { mc: "Machines (MC)", mcSuffix: "MC", manpower: "Manpower · info only", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per MC" },
};

/** Machine gates whose manpower field is hidden rather than kept "info only": AT-FVAC counts machines alone. */
const NO_MANPOWER_FIELD_GATES = new Set(["AT-FVAC"]);

export const capacityFieldLabels = (gate: string): CapacityFieldLabels =>
  NO_MANPOWER_FIELD_GATES.has(gate) ? { ...LABELS.machines, showManpower: false } : LABELS[capacityBasis(gate)];

/** MC as text: blank counts 1, or no max where the shift's people limit its lines (AT-FIN). */
export const mcText = (gate: string, { mcLines, manpower }: Pick<ShiftConfig, "mcLines" | "manpower">): string =>
  `${mcLines ?? (capacityBasis(gate) === "lineMp" && typeof manpower === "number" ? "No max" : 1)}`;

/**
 * The people of a gate's open shifts where its % counts them (AT-FIN, the same rule as countsPeople): what Capacity
 * Configuration shows instead of minutes. null where minutes are the capacity: every other gate, and AT-FIN while an
 * open shift has no manpower entered. A shift with 0 lines runs nothing.
 */
export const gatePeople = (gate: string, shifts: readonly ShiftConfig[]): number | null => {
  const open = shifts.filter((shift) => shift.enabled);
  if (capacityBasis(gate) !== "lineMp" || !open.length || open.some((shift) => typeof shift.manpower !== "number")) return null;
  return open.reduce((sum, shift) => sum + (shift.mcLines === 0 ? 0 : shift.manpower ?? 0), 0);
};

/** AT-FIN's limits a date can change, for Special Days: "max 4 lines · 445 min/line". A Daily MC replaces the max lines. */
export const lineLimitText = (gate: string, shifts: readonly ShiftConfig[], otOn: boolean, dailyMc?: number): string => {
  const counts = [...new Set(shifts.map((shift) => mcText(gate, { ...shift, mcLines: dailyMc ?? shift.mcLines })))].join(" / ");
  const lines = `${counts.startsWith("No max") ? "" : "max "}${counts} line${counts === "1" ? "" : "s"}`;
  return `${lines} · ${shiftMinutesPerMachine(shifts[0], "day", otOn, gate)} min/line`;
};

const num = (value: number) => (Math.round(value * 100) / 100).toLocaleString("en-US");

/** Minutes as hours for the small "7.75 hr" next to a capacity, e.g. 465 → "7.75 hr". */
export const formatHours = (minutes: number) => `${num(minutes / 60)} hr`;

/** The minutes a formula line ends with ("… = 4,185 min"), so the page can show its hours; null when it has none. */
export const formulaLineMinutes = (line: string): number | null => {
  const match = /= ([\d,.]+) min$/.exec(line);
  return match ? Number(match[1].replace(/,/g, "")) : null;
};

/** The shift with only one machine type's machines (AT-FVAC: Q, P), for that type's own capacity. */
export const shiftOfType = (shift: ShiftConfig, key: string): ShiftConfig => ({ ...shift, mcLines: shift.mcTypes?.[key] ?? 0 });

/**
 * The capacity minutes of each machine type over the shifts that are open. null on a gate without types, and when an
 * open shift has only a total (an MC or Daily MC stored without its types).
 */
export const typeMinutes = (gate: string, shifts: readonly (readonly [Shift, ShiftConfig])[]) => {
  const types = mcTypesOf(gate);
  const open = shifts.filter(([, shift]) => shift.enabled);
  if (!types || !open.length || open.some(([, shift]) => !shift.mcTypes)) return null;
  return types.map((type) => ({
    ...type,
    min: open.reduce((sum, [code, shift]) => sum + (shiftCapacityMin(shiftOfType(shift, type.key), code, gate) ?? 0), 0),
  }));
};

/** The same, short, to go under a total: "Q 3,560 · P 8,010". */
export const typeMinutesText = (gate: string, shifts: readonly (readonly [Shift, ShiftConfig])[]): string | null =>
  typeMinutes(gate, shifts)?.map(({ key, min }) => `${key} ${num(min)}`).join(" · ") ?? null;

/**
 * The shift's capacity written out as its formula, e.g. "4 lines × 3 PPL × 465 min = 5,580 min".
 * Uses the same defaults as shiftCapacityMin: no MC counts 1, and no manpower counts 1 where it is used.
 */
export const capacityFormula = (gate: string, shift: ShiftConfig, code: Shift): string => {
  if (!shift.enabled) return "Off";
  const minutes = shiftMinutesPerMachine(shift, code, shift.otEnabled, gate);
  const total = shiftCapacityMin(shift, code, gate) ?? 0;
  const mc = shift.mcLines ?? 1;
  const terms: string[] = [];
  const basis = capacityBasis(gate);
  if (basis === "lines") {
    terms.push(`${num(mc)} line${mc === 1 ? "" : "s"}`);
    if (shift.manpower !== null && shift.manpower !== undefined) terms.push(`${num(shift.manpower)} PPL`);
  } else if (basis === "lineMp") {
    terms.push(`${num(mc)} line${mc === 1 ? "" : "s"}`);
  } else if (basis === "people") {
    terms.push(`${num(shift.manpower ?? 1)} PPL`);
  } else {
    terms.push(`${num(mc)} MC`);
  }
  if (shift.efficiency !== 1) terms.push(`${num(shift.efficiency * 100)}%`);
  terms.push(`${num(minutes)} min`);
  return `${terms.join(" × ")} = ${num(total)} min`;
};
