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

/**
 * The list after `mcNo` is clicked: a chosen machine is removed; another is added at the end while
 * fewer machines than MC are chosen, and otherwise nothing changes.
 */
export const toggleMcNo = (
  list: readonly string[] | null | undefined,
  mcNo: string,
  mcLines: number | null | undefined
): string[] | null => {
  const current = fitMcNos(list, mcLines) ?? [];
  const next = current.includes(mcNo)
    ? current.filter((value) => value !== mcNo)
    : current.length < mcSlotCount(mcLines) ? [...current, mcNo] : current;
  return next.length ? next : null;
};

export const machinesOfGate = (machines: readonly CapacityMachine[], gate: string) =>
  machines.filter((machine) => machine.gate === gate);
