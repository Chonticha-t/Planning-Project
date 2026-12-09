/**
 * Gates whose MC is entered per machine type. MC is the sum of the types and is still what the
 * capacity uses. Same gates and keys as MC_TYPE_GATES in the backend capacityLeveling.js.
 */
export const MC_TYPE_GATES: Record<string, readonly { key: string; label: string }[]> = {
  "AT-FVAC": [
    { key: "Q", label: "Q Type" },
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
