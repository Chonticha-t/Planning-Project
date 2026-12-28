import { mcTypesOf } from "./mcTypes.ts";

/**
 * The machines chosen for a gate and shift (capacity_setting.mc_nos): at most one per MC, from the
 * gate's machines in planning.machines_classify. For information only; capacity still counts MC.
 * A gate with no machine in machines_classify shows only its MC count. The backend
 * (capacityLeveling.js parseMcNos / fitMcNos) applies the same rules.
 */
export interface CapacityMachine {
  mcNo: string;
  mcType: string | null;
  gate: string;
}

/** The number of machine slots a shift shows: its MC, or none when MC is empty. */
export const mcSlotCount = (mcLines: number | null | undefined) => Math.max(0, mcLines ?? 0);

/** A list cut to the MC count; null when nothing is left. */
export const fitMcNos = (list: readonly string[] | null | undefined, mcLines: number | null | undefined): string[] | null => {
  const kept = (list ?? []).slice(0, mcSlotCount(mcLines));
  return kept.length ? kept : null;
};

export const sameMcNos = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((value, index) => value === right[index]);
};

export const machinesOfGate = (machines: readonly CapacityMachine[], gate: string) =>
  machines.filter((machine) => machine.gate === gate);

/** The machines a gate really has (one MC type's when `type` is set): the most a Custom MC may ask for. */
export interface McLimit {
  gate: string;
  count: number;
  type?: string;
}

/**
 * The lowest limit among the gates a Custom MC is written to, or null when none of them has machines
 * in machines_classify (their count cannot be checked). With `type`, only that type's machines count,
 * plus those whose mc_type names no type of the gate. The backend (capacityLeveling.js
 * dailyMcOverMachines) applies the same rule on save.
 */
export const mcLimit = (
  machines: readonly CapacityMachine[],
  gates: readonly string[],
  type?: { key: string; label: string }
): McLimit | null => {
  let lowest: McLimit | null = null;
  for (const gate of gates) {
    const own = machinesOfGate(machines, gate);
    if (!own.length) continue;
    const keys = mcTypesOf(gate)?.map((item) => item.key) ?? [];
    const count = type ? own.filter((machine) => [type.key, null].includes(machineTypeKey(machine.mcType, keys))).length : own.length;
    if (!lowest || count < lowest.count) lowest = { gate, count, ...(type ? { type: type.label } : {}) };
  }
  return lowest;
};

/** "AT-FVAC has only 4 Q-Cure machines." */
export const mcLimitText = ({ gate, count, type }: McLimit) =>
  `${gate} has only ${count} ${type ? `${type} ` : ""}${count === 1 ? "machine" : "machines"}.`;

/*
 * Gates with machine types (mcTypes.ts, e.g. AT-FVAC Q / P) choose machines per type: a type's
 * machines are at most its count, and all chosen machines together at most MC. Machines whose
 * mc_type names no type of the gate (or that are no longer listed) share what is left of MC.
 */

/**
 * The type key a machine's mc_type belongs to, ignoring case: equal to the key or starting with it
 * (Q, Q-Cure and Q TYPE are all Q). Longer keys are tried first. Null when no key matches.
 */
export const machineTypeKey = (mcType: string | null | undefined, keys: readonly string[]): string | null => {
  const value = (mcType ?? "").trim().toUpperCase();
  if (!value) return null;
  const sorted = [...keys].sort((a, b) => b.length - a.length);
  return sorted.find((key) => value.startsWith(key.trim().toUpperCase())) ?? null;
};

/** The type key of a chosen machine number, through the gate's machine list. */
const keyOfMcNo = (mcNo: string, machines: readonly CapacityMachine[], keys: readonly string[]) =>
  machineTypeKey(machines.find((machine) => machine.mcNo === mcNo)?.mcType, keys);

/**
 * A list cut to the type counts and to MC, in its order: a type keeps its first `counts[key]`
 * machines; machines of no type are kept while MC has room. Null when nothing is left.
 */
export const fitMcNosByType = (
  list: readonly string[] | null | undefined,
  mcLines: number | null | undefined,
  machines: readonly CapacityMachine[],
  counts: Readonly<Record<string, number | null>> | null | undefined
): string[] | null => {
  const keys = Object.keys(counts ?? {});
  const used: Record<string, number> = {};
  const kept: string[] = [];
  for (const mcNo of list ?? []) {
    if (kept.length >= mcSlotCount(mcLines)) break;
    const key = keyOfMcNo(mcNo, machines, keys);
    if (key !== null) {
      if ((used[key] ?? 0) >= Math.max(0, counts?.[key] ?? 0)) continue;
      used[key] = (used[key] ?? 0) + 1;
    }
    kept.push(mcNo);
  }
  return kept.length ? kept : null;
};

/**
 * The list after `mcNo` is clicked in one group's picker: a chosen machine is removed; another is
 * added while the group has fewer than `groupLimit` machines and MC has room.
 */
export const toggleMcNoInGroup = (
  list: readonly string[] | null | undefined,
  mcNo: string,
  mcLines: number | null | undefined,
  group: readonly string[],
  groupLimit: number
): string[] | null => {
  const current = [...(list ?? [])];
  if (current.includes(mcNo)) {
    const next = current.filter((value) => value !== mcNo);
    return next.length ? next : null;
  }
  const inGroup = current.filter((value) => group.includes(value)).length;
  if (inGroup >= groupLimit || current.length >= mcSlotCount(mcLines)) return current.length ? current : null;
  return [...current, mcNo];
};

/*
 * A gate with machines in machines_classify takes its MC from the machines chosen: clicking a machine
 * sets MC (or the machine type's count) to the number chosen. A shift saved with an MC but without
 * machines (older settings, Reset to Standard) keeps that MC until a machine is clicked.
 */

/** The list after `mcNo` is clicked where the choice sets MC: added or removed, with no limit. */
export const pickMcNo = (list: readonly string[] | null | undefined, mcNo: string): string[] | null => {
  const current = list ?? [];
  const next = current.includes(mcNo) ? current.filter((value) => value !== mcNo) : [...current, mcNo];
  return next.length ? next : null;
};

/** The machine field's text: "4 machines"; with the MC when it differs from the machines chosen. */
export const machineFieldLabel = (chosen: number, mc: number | null | undefined): string => {
  const machines = `${chosen} machine${chosen === 1 ? "" : "s"}`;
  if (mc === null || mc === undefined || mc === chosen) return chosen === 0 ? "Choose machines…" : machines;
  return chosen === 0 ? `${mc} MC · no machines chosen` : `${machines} · ${mc} MC`;
};
