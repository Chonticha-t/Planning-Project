import type { GateQuantitySummary, GateUnit, GateUnitValues, PlanningSummaryGateRow, ProcessGroupFilter } from "../types";

export const GATE_UNIT_LABELS: Record<GateUnit, string> = { piece: "pcs", sheet: "sheets", lot: "lots" };
export const GATE_UNIT_TITLES: Record<GateUnit, string> = { piece: "Piece", sheet: "Sheet", lot: "Lot" };

export const FPC_GATES: ReadonlySet<string> = new Set([
  "FFPC", "FVAC", "AT-FVAC", "FADL", "AT-FADL", "NON-FADL", "NON-FBLK", "FIN", "AT-FIN", "NON-FIN", "W/H",
]);
export const SMT_GATES: ReadonlySet<string> = new Set(["MFPC", "MMOT", "MBLK", "MFIN", "MW/H"]);
/** The FPC-AUTO line: Summary Gate names EFPC_AUTO work at these gates instead of FVAC, FADL and FIN. */
export const FPC_AUTO_GATES: ReadonlySet<string> = new Set(["AT-FVAC", "AT-FADL", "AT-FIN"]);
/**
 * The FPC-NON line (NDB/NDN products): smartfactory prd_routing_master names their gates so,
 * with FBLK as a gate of its own between FADL and FIN.
 */
export const FPC_NON_GATES: ReadonlySet<string> = new Set(["NON-FADL", "NON-FBLK", "NON-FIN"]);
/** Gates every FPC group shares (they are not split into lines). */
const FPC_SHARED_GATES: ReadonlySet<string> = new Set(["FFPC", "W/H"]);
export type GateGroupSide = "FPC" | "SMT";
export type FpcLine = "EFPC_GEN" | "EFPC_AUTO" | "EFPC_NON";

/** The FPC line a leveled gate belongs to: AT- gates are FPC-AUTO, NON- gates FPC-NON, the rest FPC-GEN. */
export const fpcLineOf = (gate: string): FpcLine =>
  FPC_AUTO_GATES.has(gate) ? "EFPC_AUTO" : FPC_NON_GATES.has(gate) ? "EFPC_NON" : "EFPC_GEN";

/**
 * Whether a gate belongs on screen for a Process Group filter: SMT shows SMT gates, FPC-AUTO the AT-
 * gates, FPC-NON the NON- gates, FPC-GEN the other FPC gates; FFPC and W/H serve every FPC group.
 */
export const gateInCategory = (
  gate: string,
  side: GateGroupSide | null | undefined,
  category: "ALL" | FpcLine | "SMT",
): boolean => {
  if (category === "ALL") return true;
  if (category === "SMT") return side === "SMT";
  if (side !== "FPC") return false;
  if (FPC_SHARED_GATES.has(gate)) return true;
  return fpcLineOf(gate) === category;
};

const PROCESS_GROUPS: readonly ProcessGroupFilter[] = ["ALL", "EFPC_GEN", "EFPC_AUTO", "EFPC_NON", "SMT"];
/** The Process Group a page's ?cat= asks for; FPC-GEN when it is missing or unknown. */
export const processGroupFromUrl = (params: URLSearchParams): ProcessGroupFilter =>
  PROCESS_GROUPS.find((group) => group === params.get("cat")) ?? "EFPC_GEN";

export const buildGateGroupMap = (
  gates?: readonly { gate: string; group: GateGroupSide }[],
): Map<string, GateGroupSide> | undefined =>
  gates?.length ? new Map(gates.map((item) => [item.gate, item.group])) : undefined;

export const resolveGateSide = (
  gateName: string | null | undefined,
  gateGroupMap?: ReadonlyMap<string, GateGroupSide>,
): GateGroupSide | null => {
  const gate = gateName?.trim() ?? "";
  if (!gate) return null;
  const mapped = gateGroupMap?.get(gate);
  if (mapped) return mapped;
  if (SMT_GATES.has(gate)) return "SMT";
  if (FPC_GATES.has(gate)) return "FPC";
  return null;
};

/**
 * Match a gate row against the Process Group filter (ALL | FPC-GEN | FPC-AUTO | FPC-NON | SMT).
 * FULL products keep their FPC process_group (EFPC_GEN / EFPC_AUTO) on SMT gates too;
 * SMT includes all work visiting SMT gates, while the FPC groups stay on non-SMT gates.
 */
export const matchesGateCategory = (
  gateName: string | null | undefined,
  processGroup: string | null | undefined,
  category: ProcessGroupFilter,
  gateGroupMap?: ReadonlyMap<string, GateGroupSide>,
): boolean => {
  if (category === "ALL") return true;
  const side = resolveGateSide(gateName, gateGroupMap);
  if (category === "SMT") {
    return side === "SMT" || (side === null && processGroup === "SMT");
  }
  return side !== "SMT" && processGroup === category;
};

export const formatGateQuantity = (value: number | null, unit: GateUnit): string => {
  if (value === null || !Number.isFinite(value)) return "N/A";
  if (unit === "sheet") return Math.ceil(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (value > 0 && value < 0.01 && unit !== "lot") return "<0.01";
  return value.toLocaleString("en-US", { maximumFractionDigits: unit === "lot" ? 0 : 2 });
};

const nonNegative = (value: unknown): number | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};

export const isGateNeedWip = (row: PlanningSummaryGateRow): boolean =>
  row.gate_state === "need_wip" || row.lot_no?.trim().toUpperCase() === "NEED WIP";

const emptyValues = (): GateUnitValues => ({ piece: 0, sheet: 0, lot: 0 });
const sum = (left: number | null, right: number | null): number | null => {
  if (left === null || right === null) return null;
  const result = left + right;
  return Number.isFinite(result) ? result : null;
};

// Each call defines one reporting scope (a gate/date, period, or filtered details).
// Full-lot WIP is repeated across SO allocations: count it once, never sum it twice.
export const summarizeGateQuantities = (rows: PlanningSummaryGateRow[]): GateQuantitySummary => {
  const result: GateQuantitySummary = {
    total: emptyValues(), in_gate: emptyValues(), coming: emptyValues(),
    need_wip: emptyValues(), other: emptyValues(), needCount: 0, unidentifiedCount: 0,
  };
  type State = "in_gate" | "coming" | "need_wip" | "other";
  type Group = { state: State; piece: number | null; rate: number | null; actualLot: boolean; product: string };
  const groups = new Map<string, Group>();
  const rank: Record<State, number> = { in_gate: 3, coming: 2, other: 1, need_wip: 0 };
  for (const [index, row] of rows.entries()) {
    if (row.gate_state === "passed") continue;
    const need = isGateNeedWip(row);
    const lot = row.lot_no?.trim() ?? "";
    const product = row.prd_name?.trim() ?? "";
    const actualLot = !need && lot !== "";
    const state: State = need ? "need_wip" : row.gate_state === "in_gate" || row.gate_state === "coming" ? row.gate_state : "other";
    const identity = actualLot
      ? ["lot", row.gate_name, lot]
      : [need ? "need" : "unidentified", row.gate_name, row.prd_name, row.item, row.po_no, row.due_date, row.pri, row.arrive_by, need ? null : index];
    const key = JSON.stringify(identity);
    const piece = nonNegative(row.qty);
    const parsedRate = nonNegative(row.pcs_per_sheet);
    const rate = parsedRate !== null && parsedRate > 0 ? parsedRate : null;
    const existing = groups.get(key);
    if (existing) {
      existing.piece = existing.product !== product || existing.piece === null || piece === null ? null : Math.max(existing.piece, piece);
      // Conflicting conversion factors cannot produce a trustworthy sheet total.
      if (existing.rate !== rate) existing.rate = null;
      if (rank[state] > rank[existing.state]) existing.state = state;
    } else {
      groups.set(key, { state, piece, rate, actualLot, product });
    }
  }
  for (const group of groups.values()) {
    const converted = group.piece === 0 ? 0 : group.piece !== null && group.rate !== null ? group.piece / group.rate : null;
    const sheet = converted !== null && Number.isFinite(converted) ? converted : null;
    const values = { piece: group.piece, sheet, lot: group.actualLot ? 1 : 0 };
    for (const target of [result[group.state], result.total]) {
      target.piece = sum(target.piece, values.piece);
      target.sheet = sum(target.sheet, values.sheet);
      target.lot += values.lot;
    }
    if (group.state === "need_wip") result.needCount++;
    else if (!group.actualLot) result.unidentifiedCount++;
  }
  return result;
};
