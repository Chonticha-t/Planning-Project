import type { GateShiftConfig, Shift, ShiftConfig } from "../types";
import { mcTypesLabel, sumMcTypes } from "./mcTypes.ts";
import { fitMcNos } from "./mcNos.ts";

/**
 * Standard Machines: what "Reset to Standard" in Capacity Configuration puts back on a gate (values
 * from the planning team, 2026-12-09). Day and Night take the same values.
 * - Manpower is 4 on every gate except AT-FADL (3, Man / Line = 3) and FIN, NON-FIN
 *   (default 1; MFIN has no standard; 2026-12-16). FADL and AT-FADL capacity count it with MC (MANPOWER_GATES):
 *   5 MC × 4 man and 4 lines × 3 man (2026-12-18). AT-FIN counts 2 lines (LINE_MP_GATES: each product's MP is in
 *   its load); its manpower is everyone at the gate in the shift, for the people check: 2 lines × the IE sheet's MP 2
 *   = 4 (2026-12-22, was 2 people per line); FIN and NON-FIN count manpower instead of MC (MANPOWER_ONLY_GATES), so at the default
 *   1 man they get one person's minutes; elsewhere manpower is for information only.
 * - AT-FVAC MC is the sum of its machine types (Q 4 + P 9), as it is when typed in by hand.
 * - Since 2026-12-23, FVAC, AT-FVAC and AT-FADL use a 520-minute shift (445 net min after breaks
 *   10 + 10 + lunch 45 + fixed 10) and 165 OT minutes (610 net min with OT open); other gates keep
 *   the 540 / 150 defaults (465 / 615 net min).
 * - SMT gates (MMOT, MBLK, MFIN) have no standard yet, so they cannot be reset.
 */
export const STANDARD_MACHINES: Readonly<Record<string, {
  mc?: number;
  mcTypes?: Record<string, number>;
  manpower?: number;
  minPerShift?: number;
  otMinutes?: number;
}>> = {
  FVAC: { mc: 6, manpower: 4, minPerShift: 520, otMinutes: 165 },
  FADL: { mc: 5, manpower: 4 },
  FIN: { mc: 9 },
  "AT-FVAC": { mcTypes: { Q: 4, P: 9 }, manpower: 4, minPerShift: 520, otMinutes: 165 },
  "AT-FADL": { mc: 4, manpower: 3, minPerShift: 520, otMinutes: 165 },
  "AT-FIN": { mc: 2, manpower: 4 },
  "NON-FADL": { mc: 1, manpower: 4 },
  "NON-FBLK": { mc: 1, manpower: 4 },
  "NON-FIN": { mc: 1 },
};

/**
 * Every other field returns to the default shift: the backend DEFAULT_SHIFT in capacityLeveling.js and
 * the column defaults of planning.capacity_setting (smartfactory capacity_leveling_v2.py).
 */
const DEFAULT_SHIFT_FIELDS = {
  enabled: true,
  minPerShift: 540,
  otEnabled: false,
  // 180 until 2026-12-11: a reset turns a shift still at 180 into 150.
  otMinutes: 150,
  break1: true,
  break1Min: 10,
  break2: true,
  break2Min: 10,
  lunch: true,
  lunchMin: 45,
  efficiency: 1,
} as const;

// Manpower of a gate whose standard gives none (FIN, NON-FIN): one person's minutes.
const DEFAULT_MANPOWER = 1;

const SHIFTS: Shift[] = ["day", "night"];

export const hasStandard = (gate: string) => Object.prototype.hasOwnProperty.call(STANDARD_MACHINES, gate);

/** The shift at its standard, keeping its Special Days and Daily MC; null for a gate without one. */
export const standardShift = (gate: string, current: ShiftConfig): ShiftConfig | null => {
  if (!hasStandard(gate)) return null;
  const std = STANDARD_MACHINES[gate];
  const mcTypes = std.mcTypes ? { ...std.mcTypes } : null;
  const mcLines = mcTypes ? sumMcTypes(mcTypes) : (std.mc ?? null);
  return {
    ...current,
    ...DEFAULT_SHIFT_FIELDS,
    ...(std.minPerShift !== undefined ? { minPerShift: std.minPerShift } : {}),
    ...(std.otMinutes !== undefined ? { otMinutes: std.otMinutes } : {}),
    mcLines,
    mcTypes,
    // Chosen machines stay, but no more than the standard MC.
    mcNos: fitMcNos(current.mcNos, mcLines),
    manpower: std.manpower ?? DEFAULT_MANPOWER,
  };
};

/** The gate with both shifts at their standard; the same object when the gate has none. */
export const resetGateToStandard = (cfg: GateShiftConfig): GateShiftConfig => {
  if (!hasStandard(cfg.gate)) return cfg;
  const shifts = Object.fromEntries(
    SHIFTS.map((code) => [code, standardShift(cfg.gate, cfg.shifts[code]) as ShiftConfig])
  ) as Record<Shift, ShiftConfig>;
  return { ...cfg, shifts };
};

const minutes = (on: boolean, value: number) => (on ? `${value} min` : `Off (${value} min)`);

/** The fields the reset can change, each shown as text: two settings differ when their text does. */
const FIELDS: { label: string; show: (gate: string, s: ShiftConfig) => string }[] = [
  { label: "Shift", show: (_gate, s) => (s.enabled ? "Active" : "Off") },
  {
    label: "MC",
    show: (gate, s) => {
      const types = mcTypesLabel(gate, s.mcTypes);
      return s.mcLines === null ? "Not set (1)" : `${s.mcLines}${types ? ` (${types})` : ""}`;
    },
  },
  { label: "Manpower", show: (_gate, s) => (s.manpower === null ? "-" : String(s.manpower)) },
  { label: "Shift time", show: (_gate, s) => `${s.minPerShift} min` },
  { label: "OT", show: (_gate, s) => (s.otEnabled ? `Open (${s.otMinutes} min)` : `Closed (${s.otMinutes} min)`) },
  { label: "Break 1", show: (_gate, s) => minutes(s.break1, s.break1Min) },
  { label: "Break 2", show: (_gate, s) => minutes(s.break2, s.break2Min) },
  { label: "Lunch", show: (_gate, s) => minutes(s.lunch, s.lunchMin) },
  { label: "Efficiency", show: (_gate, s) => `${Number((s.efficiency * 100).toFixed(2))}%` },
];

export interface StandardChange {
  shift: Shift;
  label: string;
  from: string;
  to: string;
}

/** What a reset would change on the gate, Day first; empty when it is at its standard or has none. */
export const standardChanges = (cfg: GateShiftConfig): StandardChange[] =>
  SHIFTS.flatMap((code) => {
    const current = cfg.shifts[code];
    const next = standardShift(cfg.gate, current);
    if (!next) return [];
    return FIELDS.map((field) => ({
      shift: code,
      label: field.label,
      from: field.show(cfg.gate, current),
      to: field.show(cfg.gate, next),
    })).filter((change) => change.from !== change.to);
  });

/** "5 MC × 4 man" style summary of a gate's standard, or null when it has none. */
export const standardLabel = (gate: string): string | null => {
  if (!hasStandard(gate)) return null;
  const std = STANDARD_MACHINES[gate];
  const types = mcTypesLabel(gate, std.mcTypes ?? null);
  const mc = std.mcTypes ? sumMcTypes(std.mcTypes) : std.mc;
  return `${mc} MC${types ? ` (${types})` : ""}${std.manpower !== undefined ? ` × ${std.manpower} man` : ""}`;
};

/** Shift length, breaks and OT summary for a gate's standard, or null when it has none. */
export const standardShiftSummary = (gate: string): string | null => {
  if (!hasStandard(gate)) return null;
  const std = STANDARD_MACHINES[gate];
  const minPerShift = std.minPerShift ?? DEFAULT_SHIFT_FIELDS.minPerShift;
  const otMinutes = std.otMinutes ?? DEFAULT_SHIFT_FIELDS.otMinutes;
  return `${minPerShift} min shift, breaks ${DEFAULT_SHIFT_FIELDS.break1Min} + ${DEFAULT_SHIFT_FIELDS.break2Min} + lunch ${DEFAULT_SHIFT_FIELDS.lunchMin} min, OT closed (${otMinutes} min)`;
};
