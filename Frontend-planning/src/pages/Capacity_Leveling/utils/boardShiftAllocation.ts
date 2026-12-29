import type { BoardShiftAllocation, CapacityResourceGroup, LevelingData, LotItem, Shift, ShiftCapacity } from "../types";
import { applyBoardCardOrder, type BoardCardOrder } from "./boardCardOrder.ts";
import { buildBoardLots, lotKind, ZERO_LOAD_TEXT, zeroLoadReason } from "./levelingCalculations.ts";
import { mcTypesOf } from "./mcTypes.ts";
import { isMpGate, mpCauseText, mpDays, type MpDay } from "./mpLines.ts";

const SMT_GATES = new Set(["MMOT", "MBLK", "MFIN"]);

const lotResourceGroup = (lot: LotItem): CapacityResourceGroup => {
  // FULL products keep EFPC_GEN / EFPC_AUTO even on SMT gates, so SMT gates always use SMT capacity.
  if (SMT_GATES.has(lot.gate) || lot.processGroup === "SMT") return "SMT";
  if (lot.processGroup === "EFPC_AUTO") return "EFPC_AUTO";
  if (lot.processGroup === "EFPC_NON") return "EFPC_NON";
  return "EFPC_GEN";
};

// Use hundredths of a minute so exact capacity boundaries do not leave rounding overflow.
const minuteUnits = (value: number | null | undefined): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const units = Math.round(value * 100);
  return Number.isSafeInteger(units) ? units : null;
};

type Budget = {
  day: number;
  night: number;
  /** What the whole gate has left, shared by its machine types; the same as day / night on a gate without types. */
  gate: { day: number; night: number };
  fullDay: number;
  fullNight: number;
  dayClosed: boolean;
  nightClosed: boolean;
  blocked?: string;
};

const overCapacityReason = (demand: number, budget: Budget): string => {
  if (budget.fullDay === 0 && budget.fullNight === 0) {
    return "No shift capacity is open on this date. Open a shift or move the date.";
  }
  if (demand > budget.fullDay && demand > budget.fullNight) {
    return `Lot requires ${demand / 100} min, which exceeds one full shift (Day ${budget.fullDay / 100} min, Night ${budget.fullNight / 100} min). Open OT, add MC, or move the date.`;
  }
  if (demand > budget.fullNight) {
    return `Day has ${budget.day / 100} min left and Night shift capacity (${budget.fullNight / 100} min) cannot hold ${demand / 100} min. Open OT or move the date.`;
  }
  return `Day has ${budget.day / 100} min and Night has ${budget.night / 100} min left; neither fits the whole lot. Open OT or move the date.`;
};

const manualNightOverReason = (demand: number, budget: Budget): string => {
  if (budget.fullNight === 0) {
    return "Night shift is closed on this date. Move to Day shift, open Night shift, or move the date.";
  }
  if (demand > budget.fullNight) {
    return `Lot requires ${demand / 100} min, which exceeds one full Night shift (${budget.fullNight / 100} min). Open OT, add MC, or move to Day shift.`;
  }
  return `Night shift has ${budget.night / 100} min left and cannot hold ${demand / 100} min. Move to Day shift, open OT, or move the date.`;
};

/** AT-FIN: the lot's shift and line from the day's line plan (mpLines.ts). */
const mpAllocation = (lot: LotItem, day: MpDay): BoardShiftAllocation | null => {
  const place = day.plan.placed.get(lot.id);
  const minutes = Math.round((lot.loadMin ?? 0) * 100) / 100;
  if (place) {
    return { status: place.shift, dayMin: place.shift === "day" ? minutes : 0, nightMin: place.shift === "night" ? minutes : 0,
      overflowMin: 0, mpLine: { mp: place.mp, no: place.no } };
  }
  const over = day.plan.over.find((item) => item.id === lot.id);
  return over ? { status: "over", dayMin: 0, nightMin: 0, overflowMin: minutes,
    reason: mpCauseText(over, day.shifts, day.gate), mpLine: { mp: over.mp, no: null } } : null;
};

/**
 * Allocate already-prioritized board cards within a single shift (Day -> Night -> Over), without
 * splitting a lot across Day and Night. Once normal-sized work skips Day to Night or overflows Night,
 * earlier shifts close so lower-priority lots never jump backward in the queue. Lots larger than any
 * single full shift overflow on their own without locking remaining shift capacity for normal lots.
 * Cards listed in `options.nightCardIds` are placed directly into Night Shift without consuming or
 * closing Day Shift capacity for normal lots.
 * On a gate with machine types (AT-FVAC: Q, P) all of this runs per type: a lot takes only its own type's minutes, and one
 * type moving on to Night leaves Day open for the other. A lot of no type may use what any machine has left.
 * AT-FIN (LINE_MP_GATES) does not share one pool of minutes: its lots are laid on lines per MP group (mpLines.ts).
 */
export const allocateBoardShifts = (
  data: Pick<LevelingData, "capacity" | "capacityByGroup">,
  orderedLots: LotItem[],
  options: { excludePassed?: boolean; nightCardIds?: ReadonlySet<string> } = {}
) => {
  const result = new Map<string, BoardShiftAllocation>();
  const budgets = new Map<string, Budget>();
  const gateLeft = new Map<string, Budget["gate"]>();
  const physicalLots = new Map<string, BoardShiftAllocation>();
  const record = (lot: LotItem, allocation: BoardShiftAllocation) => {
    result.set(lot.id, allocation);
    for (const id of lot.sourceIds ?? []) result.set(id, allocation);
  };

  const mpPlans = mpDays(data.capacity, orderedLots, options);

  for (const lot of orderedLots) {
    if (lotKind(lot) !== "lot" || (options.excludePassed && lot.passedGate)) {
      record(lot, { status: "none", dayMin: 0, nightMin: 0, overflowMin: 0 });
      continue;
    }
    const physicalKey = JSON.stringify([lot.gate, lot.plannedDate, lot.label.trim()]);
    const existing = physicalLots.get(physicalKey);
    if (existing) { record(lot, existing); continue; }
    const mpDay = mpPlans.get(`${lot.gate}|${lot.plannedDate}`);
    const onLine = mpDay ? mpAllocation(lot, mpDay) : null;
    if (onLine) { physicalLots.set(physicalKey, onLine); record(lot, onLine); continue; }

    const hasGroupedCapacity = Boolean(data.capacityByGroup);
    const resourceGroup = hasGroupedCapacity ? lotResourceGroup(lot) : "ALL";
    const capacity = hasGroupedCapacity
      ? data.capacityByGroup?.[resourceGroup as CapacityResourceGroup]?.[lot.gate]?.[lot.plannedDate] ?? data.capacity[lot.gate]?.[lot.plannedDate]
      : data.capacity[lot.gate]?.[lot.plannedDate];
    const day = capacity?.shifts?.day;
    const night = capacity?.shifts?.night;
    const typeMin = (shift: ShiftCapacity | undefined) => (lot.mcType ? shift?.mcTypeCapacityMin?.[lot.mcType] : undefined);
    const mcType = typeMin(day) !== undefined || typeMin(night) !== undefined ? lot.mcType! : null;
    const gateKey = JSON.stringify([resourceGroup, lot.gate, lot.plannedDate]);
    const key = JSON.stringify([gateKey, mcType]);
    let budget = budgets.get(key);
    if (!budget) {
      const units = (shift: ShiftCapacity | undefined, own?: number) =>
        capacity?.off ? 0 : shift ? minuteUnits(shift.open ? own ?? shift.capacityMin : 0) : null;
      const gate = gateLeft.get(gateKey) ?? { day: units(day) ?? 0, night: units(night) ?? 0 };
      gateLeft.set(gateKey, gate);
      const dayUnits = units(day, typeMin(day));
      const nightUnits = units(night, typeMin(night));
      budget = {
        day: dayUnits ?? 0,
        night: nightUnits ?? 0,
        gate,
        fullDay: dayUnits ?? 0,
        fullNight: nightUnits ?? 0,
        dayClosed: false,
        nightClosed: false,
        blocked: dayUnits === null || nightUnits === null ? "Shift capacity is unavailable; check MC settings." : undefined,
      };
      budgets.set(key, budget);
    }

    const demand = minuteUnits(lot.loadMin);
    const left = { day: Math.min(budget.day, budget.gate.day), night: Math.min(budget.night, budget.gate.night) };
    const take = (shift: Shift, amount: number) => { budget[shift] -= amount; budget.gate[shift] -= amount; };
    const typeNote = mcType ? ` Only ${mcTypesOf(lot.gate)?.find((type) => type.key === mcType)?.label ?? mcType} machines can run this lot.` : "";
    const isManualNight = Boolean(
      options.nightCardIds &&
      options.nightCardIds.size > 0 &&
      (options.nightCardIds.has(lot.id) || (lot.sourceIds ?? []).some((id) => options.nightCardIds!.has(id)))
    );
    let allocation: BoardShiftAllocation;
    if (demand === 0) {
      // Zero workload is known, not missing: it takes no shift time and must not block later lots.
      const noLoad = zeroLoadReason(lot);
      allocation = { status: "no_load", dayMin: 0, nightMin: 0, overflowMin: 0,
        reason: noLoad ? ZERO_LOAD_TEXT[noLoad].detail : "No workload is counted for this lot." };
    } else if (budget.blocked || demand === null) {
      const reason = budget.blocked ?? "Lot workload is unavailable; check normal shift minutes.";
      allocation = { status: "unassigned", dayMin: 0, nightMin: 0, overflowMin: 0, reason };
      // An unknown workload must not leave apparently free capacity for lower-priority work.
      budget.blocked = budget.blocked ?? "A higher-priority lot has no valid workload; shift allocation is pending.";
    } else if (isManualNight) {
      // Explicitly placed in Night Shift: use Night capacity directly without closing Day for normal lots.
      if (!budget.nightClosed && demand <= left.night) {
        take("night", demand);
        allocation = { status: "night", dayMin: 0, nightMin: demand / 100, overflowMin: 0 };
      } else {
        if (demand <= budget.fullNight) budget.nightClosed = true;
        allocation = {
          status: "over",
          dayMin: 0,
          nightMin: 0,
          overflowMin: demand / 100,
          reason: manualNightOverReason(demand, { ...budget, ...left }) + typeNote,
        };
      }
    } else if (!budget.dayClosed && demand <= left.day) {
      take("day", demand);
      allocation = { status: "day", dayMin: demand / 100, nightMin: 0, overflowMin: 0 };
    } else if (!budget.nightClosed && demand <= left.night) {
      // Once a lot moves to Night, close Day so smaller lower-priority lots never jump back into Day.
      budget.dayClosed = true;
      take("night", demand);
      allocation = { status: "night", dayMin: 0, nightMin: demand / 100, overflowMin: 0 };
    } else {
      // Only lots that could fit a full shift lock that shift; oversized single lots overflow on their own.
      if (demand <= budget.fullDay) budget.dayClosed = true;
      if (demand <= budget.fullNight) budget.nightClosed = true;
      allocation = {
        status: "over",
        dayMin: 0,
        nightMin: 0,
        overflowMin: demand / 100,
        reason: overCapacityReason(demand, { ...budget, ...left }) + typeNote,
      };
    }
    physicalLots.set(physicalKey, allocation);
    record(lot, allocation);
  }
  return result;
};

/** AT-FIN's line plan with each lot on the date `dateOf` gives it: before leveling (Required), or with a move being previewed. */
export const mpDaysOn = (
  data: LevelingData,
  lots: LotItem[],
  dateOf: (lot: LotItem) => string,
  options: { capacity?: LevelingData["capacity"]; order?: BoardCardOrder; manualOrderKeys?: ReadonlySet<string>; nightCardIds?: ReadonlySet<string> } = {},
): Map<string, MpDay> => {
  const own = lots.filter((lot) => isMpGate(lot.gate)).map((lot) => ({ ...lot, plannedDate: dateOf(lot) }));
  if (!own.length) return new Map();
  const board = buildBoardLots({ ...data, arrivalRows: data.arrivalRows.filter((row) => isMpGate(row.gate_name)) }, own, "ALL");
  return mpDays(options.capacity ?? data.capacity, options.order ? applyBoardCardOrder(board, options.order, options.manualOrderKeys) : board,
    { excludePassed: true, nightCardIds: options.nightCardIds });
};

/**
 * Recompute shift allocations only for the gates and dates touched by a hovered drag move,
 * merging into the baseline allocations instead of rebuilding all 9 gates across the board.
 */
export const allocatePreviewMoveShifts = (
  data: LevelingData,
  lots: LotItem[],
  movingSourceIds: ReadonlySet<string>,
  targetDate: string,
  boardCardOrder: BoardCardOrder,
  baseShiftAllocations: ReadonlyMap<string, BoardShiftAllocation>,
  nightCardIds?: ReadonlySet<string>,
  manualOrderKeys?: ReadonlySet<string>,
): Map<string, BoardShiftAllocation> => {
  if (!movingSourceIds.size) return new Map(baseShiftAllocations);

  const affectedGates = new Set<string>();
  const affectedDates = new Set<string>([targetDate]);
  for (const lot of lots) {
    if (!movingSourceIds.has(lot.id)) continue;
    affectedGates.add(lot.gate);
    if (lot.plannedDate) affectedDates.add(lot.plannedDate);
  }
  if (!affectedGates.size) return new Map(baseShiftAllocations);

  const affectedLots = lots
    .filter((lot) => affectedGates.has(lot.gate) && (affectedDates.has(lot.plannedDate) || movingSourceIds.has(lot.id)))
    .map((lot) => (movingSourceIds.has(lot.id) ? { ...lot, plannedDate: targetDate } : lot));
  const lotBySibling = new Map(affectedLots.map((lot) => [`${lot.workKey}|${lot.gate}`, lot]));

  const affectedRows = data.arrivalRows.filter((row) => {
    if (row.gate_state === "passed" || !affectedGates.has(row.gate_name)) return false;
    const source = lotBySibling.get(`${row.workKey}|${row.gate_name}`);
    if (!source) return false;
    const date = source.plannedDate ?? row.arrive_by;
    return Boolean(date && affectedDates.has(date));
  });

  const subsetBoard = applyBoardCardOrder(
    buildBoardLots({ ...data, arrivalRows: affectedRows }, affectedLots, "ALL"),
    boardCardOrder,
    manualOrderKeys,
  );
  const updatedShifts = allocateBoardShifts(data, subsetBoard, { excludePassed: true, nightCardIds });
  const merged = new Map(baseShiftAllocations);
  for (const [key, allocation] of updatedShifts) {
    merged.set(key, allocation);
  }
  return merged;
};
