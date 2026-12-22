import type { Shift, ShiftConfig } from "../types";
import { LINE_MP_GATES, MANPOWER_GATES, MANPOWER_ONLY_GATES, shiftCapacityMin, shiftMinutesPerMachine } from "./levelingCalculations.ts";

/**
 * What a gate's capacity counts, so Capacity Configuration names its fields after the formula it uses:
 * - lines    (MANPOWER_GATES: FADL, AT-FADL): MC is the lines open, manpower the people per line
 *            (IE Man / Line); capacity = lines × people per line × minutes.
 * - lineMp   (LINE_MP_GATES: AT-FIN): capacity = lines × minutes; each product's people (MP) are in its
 *            lot's load. Manpower is everyone at the gate in the shift: when entered, the board also checks
 *            people (people × minutes against each lot's line minutes × MP) and shows the higher %.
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
  lineMp: { mc: "Lines", mcSuffix: "lines", manpower: "Manpower / shift", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per line" },
  people: { mc: "Machines (MC) · info only", mcSuffix: "MC", manpower: "Manpower (total)", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per person" },
  machines: { mc: "Machines (MC)", mcSuffix: "MC", manpower: "Manpower · info only", manpowerSuffix: "PPL", showManpower: true, netTime: "Net time per MC" },
};

/** Machine gates whose manpower field is hidden rather than kept "info only": AT-FVAC counts machines alone. */
const NO_MANPOWER_FIELD_GATES = new Set(["AT-FVAC"]);

export const capacityFieldLabels = (gate: string): CapacityFieldLabels =>
  NO_MANPOWER_FIELD_GATES.has(gate) ? { ...LABELS.machines, showManpower: false } : LABELS[capacityBasis(gate)];

const num = (value: number) => (Math.round(value * 100) / 100).toLocaleString("en-US");

/** Minutes as hours for the small "7.75 hr" next to a capacity, e.g. 465 → "7.75 hr". */
export const formatHours = (minutes: number) => `${num(minutes / 60)} hr`;

/** The minutes a formula line ends with ("… = 4,185 min"), so the page can show its hours; null when it has none. */
export const formulaLineMinutes = (line: string): number | null => {
  const match = /= ([\d,.]+) min$/.exec(line);
  return match ? Number(match[1].replace(/,/g, "")) : null;
};

/**
 * The shift's capacity written out as its formula, e.g. "4 lines × 3 PPL × 465 min = 5,580 min".
 * Uses the same defaults as shiftCapacityMin: no MC counts 1, and no manpower counts 1 where it is used.
 */
export const capacityFormula = (gate: string, shift: ShiftConfig, code: Shift): string => {
  if (!shift.enabled) return "Off";
  const minutes = shiftMinutesPerMachine(shift, code);
  const total = shiftCapacityMin(shift, code, gate) ?? 0;
  const mc = shift.mcLines ?? 1;
  const terms: string[] = [];
  const basis = capacityBasis(gate);
  // AT-FIN: one line per check, "Lines: 2 × 465 = 930 min" and, with people entered, "People: 6 × 465 = 2,790 min".
  if (basis === "lineMp") {
    const eff = shift.efficiency !== 1 ? ` × ${num(shift.efficiency * 100)}%` : "";
    const lines = `Lines: ${num(mc)}${eff} × ${num(minutes)} = ${num(total)} min`;
    if (shift.manpower === null || shift.manpower === undefined) return lines;
    const people = shift.manpower * shift.efficiency * minutes;
    return `${lines}\nPeople: ${num(shift.manpower)}${eff} × ${num(minutes)} = ${num(people)} min`;
  }
  if (basis === "lines") {
    terms.push(`${num(mc)} line${mc === 1 ? "" : "s"}`);
    if (shift.manpower !== null && shift.manpower !== undefined) terms.push(`${num(shift.manpower)} PPL`);
  } else if (basis === "people") {
    terms.push(`${num(shift.manpower ?? 1)} PPL`);
  } else {
    terms.push(`${num(mc)} MC`);
  }
  if (shift.efficiency !== 1) terms.push(`${num(shift.efficiency * 100)}%`);
  terms.push(`${num(minutes)} min`);
  return `${terms.join(" × ")} = ${num(total)} min`;
};
