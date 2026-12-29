import type { ShiftCapacity } from "../types";

/**
 * Gates whose MC is entered per machine type. MC is the sum of the types and is still what the
 * capacity uses. Same gates and keys as MC_TYPE_GATES in the backend capacityLeveling.js.
 */
export const MC_TYPE_GATES: Record<string, readonly { key: string; label: string }[]> = {
  "AT-FVAC": [
    { key: "Q", label: "Q-Cure" },
    { key: "P", label: "P Type" },
  ],
};

export type McTypes = Record<string, number | null>;

export const mcTypesOf = (gate: string) => MC_TYPE_GATES[gate] ?? null;

/** Sum of the entered type counts, or null when none is entered. */
export const sumMcTypes = (types: McTypes | null | undefined): number | null => {
  const counts = Object.values(types ?? {}).filter((count): count is number => typeof count === "number");
  return counts.length ? counts.reduce((sum, count) => sum + count, 0) : null;
};

export const sameMcTypes = (a: McTypes | null | undefined, b: McTypes | null | undefined) =>
  [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])]
    .every((key) => (a?.[key] ?? null) === (b?.[key] ?? null));

/** The shift change after one type's count is edited: the types, and MC as their sum. */
export const withMcType = (gate: string, current: McTypes | null | undefined, key: string, count: number | null) => {
  const types = mcTypesOf(gate) ?? [];
  const next: McTypes = Object.fromEntries(types.map((type) => [
    type.key, type.key === key ? count : (current?.[type.key] ?? null),
  ]));
  const mcLines = sumMcTypes(next);
  return { mcTypes: mcLines === null ? null : next, mcLines };
};

/** "Q 4 · P 9" for a gate with machine types, or null. */
export const mcTypesLabel = (gate: string, types: McTypes | null | undefined) => {
  const list = mcTypesOf(gate);
  if (!list || !types || sumMcTypes(types) === null) return null;
  return list.map((type) => `${type.key} ${types[type.key] ?? 0}`).join(" · ");
};

interface TypedMinutes { mcType?: string | null; min: number }

/**
 * How full a shift is with the lots `placed` in it and those `adding` (being dropped on it). A lot of a machine type has only
 * that type's machines, so the % is the fullest type's, never below the whole shift's, as in the day's cell. `leftMin`
 * is what is free for the lots being added, `overMin` what of them does not fit. `pools` starts with the whole shift.
 */
export const shiftUse = (shift: ShiftCapacity | undefined, placed: readonly TypedMinutes[], adding: readonly TypedMinutes[] = []) => {
  const sum = (lots: readonly TypedMinutes[], type: string | null) =>
    lots.reduce((total, lot) => total + (type === null || lot.mcType === type ? lot.min : 0), 0);
  const pools = [[null, shift?.capacityMin ?? 0] as const, ...Object.entries(shift?.mcTypeCapacityMin ?? {})]
    .map(([type, capMin]) => {
      const usedMin = sum(placed, type);
      return { type, capMin, usedMin, addMin: sum(adding, type), leftMin: Math.max(0, capMin - usedMin) };
    });
  const limits = pools.filter((pool) => pool.type === null || pool.addMin > 0);
  const filled = pools.filter((pool) => pool.capMin > 0);
  return {
    pools,
    pct: filled.length ? Math.max(...filled.map((pool) => Math.round(((pool.usedMin + pool.addMin) / pool.capMin) * 100))) : null,
    leftMin: Math.min(...limits.map((pool) => pool.leftMin)),
    overMin: Math.max(0, ...limits.map((pool) => pool.addMin - pool.leftMin)),
  };
};
