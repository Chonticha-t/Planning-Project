import type { BoardShiftAllocation, CapacityDay, Shift } from "../types";

export type FixedMachineStatusKind = "ok" | "partial" | "shift_closed" | "closed";

export interface FixedMachineShiftDetail {
  open: boolean;
  /** True when the planner explicitly selected mc_nos for this open shift. */
  explicit: boolean;
  matched: string[];
  missing: string[];
}

export interface FixedMachineStatus {
  status: FixedMachineStatusKind;
  fixedMcNos: readonly string[];
  /** Fixed machines open on at least one explicitly configured open shift today (union). */
  openMcNos: string[];
  /** Shifts explicitly configured with mc_nos that contain none of fixedMcNos. */
  closedShifts: Shift[];
  shifts: Record<Shift, FixedMachineShiftDetail>;
  summary: string;
  detail: string;
}

const SHIFTS: readonly Shift[] = ["day", "night"];
const SHIFT_LABEL: Record<Shift, string> = { day: "Day", night: "Night" };

/**
 * Evaluate whether a lot's fixed machines (from planning.prd_process_machine) are open on a given
 * day's capacity settings (capacity_setting.mc_nos).
 *
 * Only shifts with an explicit `mcNos` list can trigger a missing-machine warning; a shift with
 * `mcNos: null` (MC count only, no specific machines picked yet) is treated as unconstrained so it
 * never raises a false alarm.
 */
export const checkFixedMachineStatus = (
  fixedMcNos: readonly string[] | null | undefined,
  dayCap: CapacityDay | undefined,
  assignedShift?: BoardShiftAllocation["status"]
): FixedMachineStatus | null => {
  const fixed = (fixedMcNos ?? []).map((m) => m.trim()).filter(Boolean);
  if (fixed.length === 0) return null;

  const shiftDetails: Record<Shift, FixedMachineShiftDetail> = {
    day: { open: false, explicit: false, matched: [], missing: [] },
    night: { open: false, explicit: false, matched: [], missing: [] },
  };
  const openSet = new Set<string>();
  const closedShifts: Shift[] = [];
  let openShiftCount = 0;
  let explicitOpenShiftCount = 0;

  for (const code of SHIFTS) {
    const sc = dayCap?.shifts?.[code];
    const open = Boolean(!dayCap?.off && sc?.open);
    const chosen = open && Array.isArray(sc?.mcNos) && sc.mcNos.length > 0 ? sc.mcNos : null;
    const explicit = Boolean(chosen);
    if (open) openShiftCount++;
    if (explicit) explicitOpenShiftCount++;
    const matched = chosen ? fixed.filter((m) => chosen.includes(m)) : [];
    const missing = chosen ? fixed.filter((m) => !chosen.includes(m)) : [];
    for (const m of matched) openSet.add(m);
    if (explicit && matched.length === 0) closedShifts.push(code);
    shiftDetails[code] = { open, explicit, matched, missing };
  }

  const fixedText = fixed.join(", ");
  const openMcNos = fixed.filter((m) => openSet.has(m));

  // Entire day closed / off
  if (dayCap && (dayCap.off || openShiftCount === 0)) {
    return {
      status: "closed",
      fixedMcNos: fixed,
      openMcNos: [],
      closedShifts: ["day", "night"],
      shifts: shiftDetails,
      summary: "Fix M/C off",
      detail: `Fixed M/C (${fixedText}) — gate is closed on this date.`,
    };
  }

  // Every open shift has explicit machines chosen, and none of them include any fixed machine
  if (openShiftCount > 0 && explicitOpenShiftCount === openShiftCount && closedShifts.length === openShiftCount) {
    return {
      status: "closed",
      fixedMcNos: fixed,
      openMcNos: [],
      closedShifts,
      shifts: shiftDetails,
      summary: "Fix M/C off",
      detail: `None of the fixed machines (${fixedText}) are open on this date.`,
    };
  }

  // Assigned shift (day or night) has explicit machines chosen and none match
  if ((assignedShift === "day" || assignedShift === "night") && closedShifts.includes(assignedShift)) {
    const label = SHIFT_LABEL[assignedShift];
    return {
      status: "shift_closed",
      fixedMcNos: fixed,
      openMcNos,
      closedShifts,
      shifts: shiftDetails,
      summary: `Fix M/C off (${label})`,
      detail: `Fixed M/C (${fixedText}) is not open on ${label} shift.`,
    };
  }

  // At least one open shift has explicit machines without any fixed machine (partial day availability)
  if (closedShifts.length > 0) {
    const closedLabels = closedShifts.map((s) => SHIFT_LABEL[s]).join(" & ");
    return {
      status: "partial",
      fixedMcNos: fixed,
      openMcNos,
      closedShifts,
      shifts: shiftDetails,
      summary: `Fix M/C (${closedLabels} off)`,
      detail: `Fixed M/C (${fixedText}) is not open on ${closedLabels} shift.`,
    };
  }

  return {
    status: "ok",
    fixedMcNos: fixed,
    openMcNos,
    closedShifts: [],
    shifts: shiftDetails,
    summary: `Fix: ${fixedText}`,
    detail: openMcNos.length
      ? `Fixed M/C: ${fixedText} · Open: ${openMcNos.join(", ")}`
      : `Fixed M/C: ${fixedText}`,
  };
};
