import type { BoardShiftAllocation, CurrentPlanDetail, GateRevisionInfo, LevelingData, LotItem, ProcessCategory } from "../../Capacity_Leveling/types";
import type { CountUnit } from "../types";
import { LINE_MP_GATES, buildBoardLots, toLotItem } from "../../Capacity_Leveling/utils/levelingCalculations.ts";
import { applyBoardCardOrder, readBoardCardOrder } from "../../Capacity_Leveling/utils/boardCardOrder.ts";
import { gateInCategory } from "../../Planning_Summary_Gate/utils/gateUnits.ts";

/** Every gate's current Capacity Leveling plan (its newest revision) on one live board. */
export interface SavedGatePlan {
  revisions: GateRevisionInfo[];
  snapshot: LevelingData;
}

export interface PlanReader {
  current: (signal?: AbortSignal) => Promise<CurrentPlanDetail | null>;
}

/** The current revision of one gate, or null when that gate has never been saved. */
export const gateRevisionOf = (saved: SavedGatePlan | null | undefined, gate: string): GateRevisionInfo | null =>
  saved?.revisions.find(revision => revision.gate === gate) ?? null;

/** "FVAC r3", or "FVAC (not saved)" for a gate that still follows Summary Gate live. */
export const gateRevisionLabel = (saved: SavedGatePlan | null | undefined, gate: string): string => {
  const revision = gateRevisionOf(saved, gate);
  return revision ? `${gate} r${revision.revision}` : `${gate} (not saved)`;
};

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** Reject incomplete historical payloads rather than silently inventing a plan. */
export function validateSnapshot(value: unknown): asserts value is LevelingData {
  if (!object(value) || value.calculationMethod !== "gate_arrival_max_target_v1"
    || value.loadBasis !== "summary_gate_arrivals_v1" || !date(value.today)
    || !Array.isArray(value.cards) || !Array.isArray(value.arrivalRows)
    || !Array.isArray(value.gates) || !Array.isArray(value.boardCardOrder)
    || !object(value.capacity) || !Array.isArray(value.calendarDays)
    || !value.calendarDays.every(day => object(day) && date(day.date) && typeof day.isWorking === "boolean")
    || !Array.isArray(value.orphanMoves) || !Number.isSafeInteger(value.undatedArrivalCount) || Number(value.undatedArrivalCount) < 0
    || !value.cards.every(card => object(card) && typeof card.id === "string" && typeof card.workKey === "string"
      && typeof card.gate === "string" && typeof card.prdName === "string"
      && (card.lotNo === null || typeof card.lotNo === "string") && date(card.plannedDate) && date(card.baseDate)
      && (card.item == null || typeof card.item === "string")
      && (card.currentGate == null || typeof card.currentGate === "string")
      && (card.currentProc == null || typeof card.currentProc === "string")
      && (card.loadMin === null || typeof card.loadMin === "number" && Number.isFinite(card.loadMin) && card.loadMin >= 0)
      && ["lot", "need", "unidentified"].includes(String(card.kind))
      && (card.moveHistory === undefined || Array.isArray(card.moveHistory) && card.moveHistory.every(entry => object(entry)
        && typeof entry.id === "string" && typeof entry.changedAt === "string" && typeof entry.changedBy === "string"
        && typeof entry.fromDate === "string" && typeof entry.toDate === "string" && (entry.note == null || typeof entry.note === "string"))))
    || !value.arrivalRows.every(row => object(row) && typeof row.workKey === "string" && typeof row.gate_name === "string"
      && typeof row.prd_name === "string" && (row.lot_no === null || typeof row.lot_no === "string")
      && (row.must_out == null || typeof row.must_out === "string")
      && (row.proc_disp == null || typeof row.proc_disp === "string")
      && (row.current_gate == null || typeof row.current_gate === "string"))
    || !value.gates.every(gate => object(gate) && typeof gate.gate === "string" && ["FPC", "SMT"].includes(String(gate.group)))
    || !value.boardCardOrder.every(group => object(group) && typeof group.gate === "string" && date(group.date)
      && Array.isArray(group.cardIds) && group.cardIds.every(id => typeof id === "string")
      && (group.nightCardIds === undefined || (Array.isArray(group.nightCardIds) && group.nightCardIds.every(id => typeof id === "string"))))) {
    throw new Error("This saved plan has an unsupported or incomplete snapshot. Save a new plan in Planning Leveling.");
  }
  const keys = new Set(value.cards.map(card => JSON.stringify([card.workKey, card.gate])));
  const gates = new Set(value.gates.map(gate => gate.gate));
  if (keys.size !== value.cards.length || gates.size !== value.gates.length
    || value.cards.some(card => !gates.has(card.gate))) {
    throw new Error("This saved plan has inconsistent card or gate identities. Save a new plan in Planning Leveling.");
  }
  if (value.arrivalRows.some(row => row.gate_state !== "passed" && date(row.arrive_by)
    && !keys.has(JSON.stringify([row.workKey, row.gate_name])))) {
    throw new Error("This saved plan is missing arrival cards. Save a new plan in Planning Leveling.");
  }
}

const validRevision = (value: unknown): value is GateRevisionInfo => object(value)
  && typeof value.gate === "string" && Number.isSafeInteger(value.revision) && Number(value.revision) >= 1
  && typeof value.savedAt === "string" && typeof value.savedBy === "string" && typeof value.savedByName === "string"
  && (value.note === null || typeof value.note === "string");

/** Read every gate's current plan in one request; null when no gate has been saved yet. */
export async function readLatestSavedPlan(reader: PlanReader, signal?: AbortSignal): Promise<SavedGatePlan | null> {
  signal?.throwIfAborted();
  const detail = await reader.current(signal);
  signal?.throwIfAborted();
  if (detail === null) return null;
  if (!object(detail) || !Array.isArray(detail.revisions) || detail.revisions.length === 0
    || !detail.revisions.every(validRevision)
    || new Set(detail.revisions.map(revision => revision.gate)).size !== detail.revisions.length) {
    throw new Error("The current Planning Leveling plan is unavailable. Please reload.");
  }
  if (!detail.snapshot) throw new Error("The current Planning Leveling plan has no board. Please reload.");
  validateSnapshot(detail.snapshot);
  return { revisions: detail.revisions, snapshot: detail.snapshot };
}

/** Reuse the board's allocation grouping, quantities, source priority and explicit order. */
export function savedPlanRows(snapshot: LevelingData, category: ProcessCategory) {
  return applyBoardCardOrder(
    buildBoardLots(snapshot, snapshot.cards.map(toLotItem), category),
    readBoardCardOrder(snapshot.boardCardOrder),
  );
}

/**
 * Gates of the category that have been saved in Capacity Leveling. A gate that was never saved follows
 * Summary Gate live, and gate_output_log only collects lots of saved revisions, so it is not shown.
 */
export function savedPlanGates(saved: SavedGatePlan, category: ProcessCategory) {
  const savedGates = new Set(saved.revisions.map(revision => revision.gate));
  return saved.snapshot.gates.filter(gate => savedGates.has(gate.gate) && gateInCategory(gate.gate, gate.group, category));
}

/** Day work lists exclude lots that have already passed the gate; monthly summaries keep the full plan baseline. */
export function savedViewRows(rows: readonly LotItem[], view: "day" | "month", target: string): LotItem[] {
  if (view === "month") return rows.filter(row => row.plannedDate.startsWith(`${target}-`));
  return rows.filter(row => row.plannedDate === target && !row.passedGate);
}

/** Summarize active (not-yet-passed) lots for the day's saved plan metrics and capacity bar. */
export function summarizeActivePlan(lots: readonly LotItem[], capacityMin?: number | null, peopleCapacityMin?: number | null) {
  const active = lots.filter(lot => !lot.passedGate);
  const totalLoad = active.reduce<number | null>((sum, lot) => lot.kind !== "lot" ? sum
    : sum === null || lot.loadMin === null ? null : sum + lot.loadMin, 0);
  const pct = totalLoad !== null && typeof capacityMin === "number" && capacityMin > 0
    ? Math.round(totalLoad / capacityMin * 100) : null;
  // AT-FIN only: the same people check as the Capacity Leveling board (its cell shows the higher of the two).
  const peopleLoad = totalLoad === null ? null
    : active.reduce((sum, lot) => sum + (lot.kind === "lot" ? peopleMinOf(lot) : 0), 0);
  const people = peopleLoad !== null && typeof peopleCapacityMin === "number" && peopleCapacityMin > 0
    ? { loadMin: peopleLoad, capacityMin: peopleCapacityMin, pct: Math.round(peopleLoad / peopleCapacityMin * 100) } : null;
  return {
    people,
    active,
    lotCount: planQuantity(active, "lots"),
    sheets: planQuantity(active, "sheets"),
    pcs: planQuantity(active, "pcs"),
    needs: active.filter(lot => lot.kind !== "lot").length,
    totalLoad,
    pct,
  };
}

/** A lot's people minutes at a LINE_MP_GATES gate: line minutes × the people its product needs (gate default when blank). */
const peopleMinOf = (lot: LotItem): number => {
  const mps = (lot.allocations ?? []).map(row => row.route_mp)
    .filter((mp): mp is number => typeof mp === "number" && Number.isFinite(mp) && mp > 0);
  return (lot.loadMin ?? 0) * (mps.length ? Math.max(...mps) : LINE_MP_GATES[lot.gate] ?? 1);
};

/** Unknown quantities stay unknown; requirements never become physical lots. */
export function planQuantity(rows: LotItem[], unit: CountUnit): number | null {
  if (unit === "lots") return rows.filter(row => row.kind === "lot").length;
  return rows.reduce<number | null>((total, row) => {
    const value = unit === "pcs" ? row.qty : row.sheets;
    return total === null || value === null || !Number.isFinite(value) ? null : total + value;
  }, 0);
}

export function planStatus(lot: LotItem): string {
  if (lot.kind === "need") return "Need WIP";
  if (lot.kind === "unidentified") return "No lot ID";
  if (lot.isHold) return "HOLD";
  switch (lot.gateState) {
    case "in_gate": return "In gate";
    case "coming": return "Coming";
    default: return "Unknown";
  }
}

export interface PlanShiftSummary {
  total: number | null;
  ds: number | null;
  ns: number | null;
  over: number | null;
  noLoad: number | null;
  unassigned: number | null;
  need: number | null;
  hasDs: boolean;
  hasNs: boolean;
  hasOver: boolean;
  hasNoLoad: boolean;
  hasUnassigned: boolean;
  hasNeed: boolean;
}

export function planShiftTotals(
  items: LotItem[],
  unit: CountUnit,
  allocations?: ReadonlyMap<string, BoardShiftAllocation>,
): PlanShiftSummary {
  const dsItems: LotItem[] = [];
  const nsItems: LotItem[] = [];
  const overItems: LotItem[] = [];
  const noLoadItems: LotItem[] = [];
  const unassignedItems: LotItem[] = [];
  const needItems: LotItem[] = [];

  for (const lot of items) {
    if (lot.kind !== "lot") {
      if (unit !== "lots") needItems.push(lot);
      continue;
    }
    switch (allocations?.get(lot.id)?.status) {
      case "day":
        dsItems.push(lot);
        break;
      case "night":
        nsItems.push(lot);
        break;
      case "over":
        overItems.push(lot);
        break;
      case "no_load":
        noLoadItems.push(lot);
        break;
      default:
        unassignedItems.push(lot);
        break;
    }
  }

  const bucket = (group: LotItem[]) => (group.length > 0 ? planQuantity(group, unit) : null);
  return {
    // Need WIP is shown on its own: the total counts physical lots only.
    total: planQuantity(items.filter(row => row.kind === "lot"), unit),
    ds: bucket(dsItems),
    ns: bucket(nsItems),
    over: bucket(overItems),
    noLoad: bucket(noLoadItems),
    unassigned: bucket(unassignedItems),
    need: bucket(needItems),
    hasDs: dsItems.length > 0,
    hasNs: nsItems.length > 0,
    hasOver: overItems.length > 0,
    hasNoLoad: noLoadItems.length > 0,
    hasUnassigned: unassignedItems.length > 0,
    hasNeed: needItems.length > 0,
  };
}

export function planShiftBadge(
  lot: LotItem,
  allocation?: BoardShiftAllocation,
): { label: "D/S" | "N/S" | "Over" | "No load" | "Unassigned" | "—"; tone: "ds" | "ns" | "over" | "muted"; reason?: string } {
  if (lot.kind !== "lot") return { label: "—", tone: "muted" };
  switch (allocation?.status) {
    case "day":
      return { label: "D/S", tone: "ds" };
    case "night":
      return { label: "N/S", tone: "ns" };
    case "over":
      return { label: "Over", tone: "over", reason: allocation.reason };
    case "no_load":
      return { label: "No load", tone: "muted", reason: allocation.reason };
    default:
      return { label: "Unassigned", tone: "muted", reason: allocation?.reason };
  }
}

/** Aggregate saved arrivals, without generating output, shift splits or weekend rules. */
export function savedMonth(
  rows: LotItem[],
  snapshot: Pick<LevelingData, "calendarDays">,
  month: string,
  unit: CountUnit,
  allocations?: ReadonlyMap<string, BoardShiftAllocation>,
) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Invalid month.");
  const first = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const monthRows = rows.filter(row => row.plannedDate.startsWith(`${month}-`));
  const calendar = new Map((snapshot.calendarDays ?? []).map(day => [day.date, day.isWorking]));
  const days = Array.from({ length: last.getUTCDate() }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`;
    const lots = monthRows.filter(row => row.plannedDate === date);
    return {
      date,
      day: i + 1,
      off: calendar.get(date) === false,
      lots,
      plan: planQuantity(lots.filter(row => row.kind === "lot"), unit),
      shifts: planShiftTotals(lots, unit, allocations),
    };
  });
  const products = [...new Set(monthRows.map(row => row.product))].sort().map(product => {
    const productLots = monthRows.filter(row => row.product === product);
    return {
      product,
      total: planQuantity(productLots.filter(row => row.kind === "lot"), unit),
      shifts: planShiftTotals(productLots, unit, allocations),
      cells: Object.fromEntries(days.map(day => [
        day.date, planQuantity(productLots.filter(row => row.plannedDate === day.date && row.kind === "lot"), unit),
      ])),
      shiftCells: Object.fromEntries(days.map(day => {
        const cellLots = productLots.filter(row => row.plannedDate === day.date);
        return [day.date, cellLots.length > 0 ? planShiftTotals(cellLots, unit, allocations) : undefined];
      })),
    };
  });
  return {
    days,
    products,
    total: planQuantity(monthRows.filter(row => row.kind === "lot"), unit),
    shifts: planShiftTotals(monthRows, unit, allocations),
  };
}
