import dayjs from "dayjs";
import { mergeMoveHistory } from "./moveHistory.ts";
import { mcTypesOf } from "./mcTypes.ts";
import { buildGateGroupMap, isGateNeedWip, matchesGateCategory, summarizeGateQuantities } from "../../Planning_Summary_Gate/utils/gateUnits.ts";
import type {
  ApiCard,
  CapacityDay,
  DayGateLoad,
  GateCell,
  GatePlanCheck,
  GateArrivalRow,
  GateMcTypeCell,
  LevelingData,
  LevelingKpiData,
  LoadStatus,
  LotItem,
  MoveWarning,
  ProcessCategory,
  Shift,
  ShiftConfig,
} from "../types";
import type { MpDay } from "./mpLines.ts";

/** Green up to 80%, yellow up to 90%, red above. */
export const loadStatus = (pct: number): LoadStatus =>
  pct > 90 ? "red" : pct > 80 ? "yellow" : "green";

export const pctPillClass = (pct: number) => {
  const status = loadStatus(pct);
  if (status === "red") return "bg-[#fee2e2] text-[#991b1b] font-bold";
  if (status === "yellow") return "bg-[#fef3c7] text-[#92400e] font-bold";
  return "bg-[#d1fae5] text-[#065f46] font-semibold";
};

export const NEED_WIP_LABEL = "Need WIP";
export const INPUT_WIP_LABEL = "Input WIP";

export const isNeedWipLabel = (value: string | null | undefined): boolean => {
  const normalized = value?.trim().toUpperCase() ?? "";
  return normalized === "NEED WIP" || normalized === "INPUT WIP";
};

export const toLotItem = (card: ApiCard): LotItem => {
  const { prdName, lotNo, moved: _moved, ...rest } = card;
  void _moved;
  return {
    ...rest,
    label: lotNo?.trim() || NEED_WIP_LABEL,
    product: prdName,
    savedDate: card.plannedDate,
    passedGate: Boolean(card.passedGate),
  };
};

/** Convert an ApiCard for the Capacity Leveling UI, displaying Need WIP cards as "Input WIP". */
export const toCapacityLotItem = (card: ApiCard): LotItem => {
  const item = toLotItem(card);
  const trimmedLot = card.lotNo?.trim() ?? "";
  const isNeed =
    card.kind === "need" ||
    card.gateState === "need_wip" ||
    isNeedWipLabel(trimmedLot);
  return {
    ...item,
    label: isNeed ? INPUT_WIP_LABEL : trimmedLot || INPUT_WIP_LABEL,
    ...(isNeed ? { loadMin: 0, loadReason: null, routeRuntimeMin: null } : {}),
  };
};

export const isMoved = (lot: LotItem) => lot.plannedDate !== lot.baseDate;

const siblingKey = (workKey: string, gate: string) => `${workKey}|${gate}`;

/**
 * Match sibling gate allocations of the same work item.
 * Real lots have independent per-gate pri values in Summary Gate (e.g. FVAC vs FADL vs FIN),
 * so only Need WIP / unidentified rows include pri in the sibling key.
 */
const routeKey = (row: GateArrivalRow, gate: string) => {
  const lot = row.lot_no?.trim() ?? "";
  const isRealLot = Boolean(lot) && row.gate_state !== "need_wip" && !isNeedWipLabel(lot);
  return JSON.stringify([row.prd_name, lot, row.due_date, row.status, isRealLot ? null : row.pri, gate]);
};

/** Index each allocation's planned arrival and completion, including sibling gates. */
export const plannedDateIndex = (lots: LotItem[], data?: LevelingData) => {
  const index = new Map<string, string>();
  for (const lot of lots) {
    const end = data ? occupancyWindow(data, lot)?.endDate : null;
    for (const row of lot.allocations || []) {
      index.set(routeKey(row, lot.gate), lot.plannedDate);
      if (end) index.set(`${routeKey(row, lot.gate)}|end`, end);
    }
  }
  return index;
};

export const adjacentGateDates = (lot: LotItem, planned?: Map<string, string>) => {
  const previous = (lot.allocations || []).map((row) => row.prev_gate ? planned?.get(`${routeKey(row, row.prev_gate)}|end`) ?? row.prev_must_out : null).filter((date): date is string => Boolean(date)).sort();
  const next = (lot.allocations || []).map((row) => row.next_gate ? planned?.get(routeKey(row, row.next_gate)) ?? row.next_arrive_by : null).filter((date): date is string => Boolean(date)).sort();
  return { previous: previous[previous.length - 1] ?? lot.prevDate, next: next[0] ?? lot.nextDate };
};

/**
 * Arrival moves must leave time to complete this gate before must-out / next gate.
 * Pulling earlier than the previous gate is "early" (amber) while Coming / Need WIP,
 * and "none" (green) once the lot is already In gate at this gate.
 */
export const moveWarning = (
  lot: LotItem,
  date: string,
  planned?: Map<string, string>,
  data?: LevelingData
): MoveWarning => {
  const end = data ? occupancyWindow(data, lot, date)?.endDate : date;
  const isInGate = lot.gateState === "in_gate";
  let late = Boolean(end && lot.mustOut && end > lot.mustOut);
  let early = false;
  for (const row of lot.allocations || []) {
    const next = row.next_gate ? planned?.get(routeKey(row, row.next_gate)) ?? row.next_arrive_by : null;
    const previous = row.prev_gate ? planned?.get(`${routeKey(row, row.prev_gate)}|end`) ?? row.prev_must_out : null;
    if (next && end && end > next) return "order";
    if (!isInGate) {
      const earliestReady = previous ?? row.arrive_by;
      if (earliestReady && date < earliestReady) early = true;
    }
    if (row.must_out && end && end > row.must_out) late = true;
  }
  if (!isInGate && !lot.allocations?.length) {
    const earliestReady = lot.prevDate ?? lot.arriveBy;
    if (earliestReady && date < earliestReady) early = true;
  }
  if (late) return "late";
  if (early) return "early";
  return "none";
};

/** The cards that would finish after must-out, or after their next gate, on that date. */
export const lateLotsOn = (lots: LotItem[], date: string, planned?: Map<string, string>, data?: LevelingData): LotItem[] =>
  lots.filter((lot) => ["late", "order"].includes(moveWarning(lot, date, planned, data)));

export const WARNING_TEXT: Record<Exclude<MoveWarning, "none">, string> = {
  early: "Coming · Earlier than previous gate (turns green once In gate)",
  late: "Finishes after must-out",
  order: "Finishes after next gate arrival",
};

const round2 = (value: number) => Math.round(value * 100) / 100;

const positiveInt = (value: unknown, max = 10000): number | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 && num <= max ? num : null;
};

const isPassedRow = (row: GateArrivalRow) => row.gate_state === "passed" || row.passed_gate === true;

/**
 * Same rule as the server: pcs_lot / uph * 60 of the gate's own process (minutes/lot),
 * counted once per distinct physical lot_no. Input WIP (Need WIP) rows add no load.
 */
const totalBucketRuntimeMin = (rows: GateArrivalRow[], cards: Map<string, LotItem>): number => {
  const lots = new Map<string, number>();
  for (const row of rows) {
    if (isPassedRow(row) || isGateNeedWip(row) || isNeedWipLabel(row.lot_no)) continue;
    const lotNo = row.lot_no?.trim() ?? "";
    if (!lotNo) continue;
    const card = cards.get(siblingKey(row.workKey, row.gate_name));
    const rowRt = typeof row.route_runtime_min === "number" && Number.isFinite(row.route_runtime_min) && row.route_runtime_min > 0
      ? row.route_runtime_min
      : null;
    const cardRt = typeof card?.loadMin === "number" && Number.isFinite(card.loadMin) && card.loadMin > 0
      ? card.loadMin
      : null;
    const runtimeMin = rowRt ?? cardRt ?? 0;
    const prev = lots.get(lotNo) ?? 0;
    if (runtimeMin > prev || !lots.has(lotNo)) lots.set(lotNo, Math.max(prev, runtimeMin));
  }
  let total = 0;
  for (const mins of lots.values()) total += mins;
  return round2(total);
};

/** Why an actual lot adds no load, or null when its load is counted normally (or for Input WIP). */
export const zeroLoadReason = (lot: Pick<LotItem, "kind" | "label" | "gateState" | "loadReason">) =>
  lotKind(lot as LotItem) === "lot" &&
  (lot.loadReason === "missing_uph" || lot.loadReason === "not_in_routing")
    ? lot.loadReason
    : null;

export const ZERO_LOAD_TEXT: Record<"missing_uph" | "not_in_routing", { short: string; detail: string }> = {
  missing_uph: {
    short: "No UPH / Runtime",
    detail: "The gate's own process has no UPH in prd_routing_master for this product, and no earlier step on the same WC in this gate has one to borrow, so 0 min is counted. The card can still be moved.",
  },
  not_in_routing: {
    short: "Not in product routing",
    detail: "This gate has no processes in the product routing, so 0 min is counted. The card can still be moved.",
  },
};

const emptyMcTypeBreakdown = (
  capacity: CapacityDay | undefined,
  gate?: string
): Record<string, GateMcTypeCell> | undefined => {
  if (!gate) return undefined;
  const types = mcTypesOf(gate);
  if (!types) return undefined;
  const typeCap = capacity?.mcTypeCapacityMin ?? null;
  if (!typeCap) return undefined;
  return Object.fromEntries(
    types.map(({ key }) => {
      const cap = typeof typeCap[key] === "number" && Number.isFinite(typeCap[key]) ? typeCap[key] : null;
      return [key, { loadMin: 0, capacityMin: cap, pct: cap !== null && cap > 0 ? 0 : null, lotCount: 0 }];
    })
  );
};

const emptyCell = (capacity: CapacityDay | undefined, gate?: string): GateCell => {
  const mcTypeBreakdown = emptyMcTypeBreakdown(capacity, gate);
  return {
    loadMin: 0,
    capacityMin: capacity ? capacity.capacityMin : null,
    pct: 0,
    configured: Boolean(capacity) && capacity!.capacityMin !== null,
    off: !capacity || capacity.off,
    hasOt: Boolean(capacity?.hasOt),
    // AT-FIN counted by people: a blank max lines means no limit, not a missing setting.
    isDefaultMc: Boolean(capacity?.isDefaultMc) && !countsPeople(gate ?? "", capacity),
    lotCount: 0,
    needCount: 0,
    unidentifiedCount: 0,
    totalPcs: 0,
    totalSheets: 0,
    missingPlanning: 0,
    shiftLoadMin: { day: 0, night: 0 },
    ...(mcTypeBreakdown ? { mcTypeBreakdown } : {}),
    ...(capacity?.machineChanges ? { machineChanges: capacity.machineChanges } : {}),
  };
};

const calendarCache = new WeakMap<LevelingData, { working: string[]; all: string[] }>();

const planningDates = (data: LevelingData) => {
  let cache = calendarCache.get(data);
  if (!cache) {
    cache = {
      working: data.calendarDays.filter((day) => day.isWorking).map((day) => day.date),
      all: data.calendarDays.map((day) => day.date),
    };
    calendarCache.set(data, cache);
  }
  return cache;
};

const upperBound = (dates: string[], value: string) => {
  let low = 0;
  let high = dates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (dates[middle] <= value) low = middle + 1;
    else high = middle;
  }
  return low;
};

/** Summary Gate completion is leadDays working days after arrival; same-day handoff is valid. */
export const occupancyWindow = (data: LevelingData, lot: LotItem, arrival = lot.plannedDate) => {
  if (!lot.leadDays || lot.leadDays < 1 || !Number.isInteger(lot.leadDays)) return null;
  const calendar = planningDates(data);
  const first = upperBound(calendar.all, arrival) - 1;
  if (first < 0 || calendar.all[first] !== arrival) return null;
  const following = upperBound(calendar.working, arrival);
  const endDate = calendar.working[following + lot.leadDays - 1];
  if (!endDate) return null;
  const last = upperBound(calendar.all, endDate);
  return { startDate: arrival, endDate, get dates() { return calendar.all.slice(first, last); } };
};

const checkedDates = new Map<string, boolean>();

/** A real calendar date as YYYY-MM-DD. Thousands of rows share a few hundred dates, so each is parsed once. */
const isCalendarDate = (value: string): boolean => {
  const known = checkedDates.get(value);
  if (known !== undefined) return known;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = dayjs(value);
  const valid = parsed.isValid() && parsed.format("YYYY-MM-DD") === value;
  checkedDates.set(value, valid);
  return valid;
};

/** Planned dates are arrival dates in the arrival-plan version. */
export const plannedArrivalDate = (
  arrival: string | null | undefined,
  lot?: Pick<LotItem, "plannedDate" | "baseDate">,
  useBaseDates = false
): string | null => {
  if (!arrival || !isCalendarDate(arrival)) return null;
  const date = !useBaseDates && lot ? lot.plannedDate : arrival;
  return date && isCalendarDate(date) ? date : null;
};

/** Format a saved plan timestamp as "30 Nov · 08:30" (with clean fallback when timestamp is absent). */
export const formatPlanLabel = (savedAt?: string | null, fallbackVersion?: number): string => {
  if (savedAt) {
    const parsed = dayjs(savedAt);
    if (parsed.isValid()) return parsed.format("DD MMM · HH:mm");
  }
  return fallbackVersion ? `Plan #${fallbackVersion}` : "Not saved";
};

export const lotKind = (lot: LotItem) => lot.kind ?? (lot.gateState === "need_wip" || isNeedWipLabel(lot.label) ? "need" : "lot");

/** MES names some gate processes differently: NON-FADL runs process FADL, MMOT runs MMOT1, MBLK runs MBLK1. */
const gateProcessName = (name: string | null) => (name ?? "").trim().replace(/^(AT|NON)-/, "").replace(/^(MMOT|MBLK)1$/, "$1");
/** The lot sits at the gate's own process; `in_gate` alone also covers the processes leading up to it. */
export const isAtGateProcess = (lot: LotItem) =>
  lot.gateState === "in_gate" && !lot.passedGate && gateProcessName(lot.currentProc) === gateProcessName(lot.gate);

export const boardCounts = (lots: LotItem[]) => ({
  lots: lots.filter((lot) => lotKind(lot) === "lot").length,
  need: lots.filter((lot) => lotKind(lot) === "need").length,
  unidentified: lots.filter((lot) => lotKind(lot) === "unidentified").length,
});
export const boardCountLabel = (lots: LotItem[]) => {
  const counts = boardCounts(lots);
  return `${counts.lots} lots / ${counts.need} Input WIP${counts.unidentified ? ` / ${counts.unidentified} no ID` : ""}`;
};
export const expandBoardLots = (allLots: LotItem[], selected: LotItem[]) => {
  const ids = new Set(selected.flatMap((lot) => lot.sourceIds || [lot.id]));
  return allLots.filter((lot) => ids.has(lot.id));
};

type BoardPriority = readonly [number, number, number | null, number | null];

const priorityFromFields = (
  gateState: string | null | undefined,
  procDisp: string | null | undefined,
  currentGate: string | null | undefined,
  remaining: number | null | undefined,
  pri: number | null | undefined
): BoardPriority => {
  const process = procDisp?.trim().toUpperCase();
  const gate = currentGate?.trim().toUpperCase();
  const stateRank = gateState === "in_gate" ? 0 : gateState === "coming" ? 1 : gateState === "need_wip" ? 2 : 3;
  // WIP already in this gate always comes before coming / Need WIP work.
  return [
    stateRank,
    process && gate && process === gate ? 0 : 1,
    typeof remaining === "number" && Number.isInteger(remaining) && remaining >= 0 ? -remaining : null,
    pri != null && Number.isInteger(pri) && pri >= 0 ? pri : null,
  ];
};

const boardPriority = (row: GateArrivalRow): BoardPriority =>
  priorityFromFields(row.gate_state, row.proc_disp, row.current_gate, row.rem_proc_in_gate, row.pri);

const savedBoardPriority = (row: GateArrivalRow): BoardPriority =>
  priorityFromFields(
    row.saved_gate_state ?? row.gate_state,
    row.saved_proc_disp !== undefined ? row.saved_proc_disp : row.proc_disp,
    row.saved_current_gate !== undefined ? row.saved_current_gate : row.current_gate,
    row.saved_rem_proc_in_gate !== undefined ? row.saved_rem_proc_in_gate : row.rem_proc_in_gate,
    row.saved_pri !== undefined ? row.saved_pri : row.pri
  );

const compareNullableNumber = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;

const compareBoardPriority = (a: BoardPriority, b: BoardPriority) =>
  a[0] - b[0] || a[1] - b[1] || compareNullableNumber(a[2], b[2]) || compareNullableNumber(a[3], b[3]);

type BuiltBoardCard = { rows: GateArrivalRow[]; sources: LotItem[]; lot: LotItem; priority: BoardPriority; groupRank: number };
/** Cards of the last board built from one loaded plan; keep one per plan and Process Group. */
export type BoardCardCache = Map<string, BuiltBoardCard>;

const sameItems = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, index) => item === b[index]);

/**
 * One visible card per physical lot/gate/planned arrival; retain every allocation.
 * With `cache`, a card whose rows and lots did not change since the last call is used again as it is:
 * a move changes a few of thousands of cards.
 */
export const buildBoardLots = (
  data: LevelingData,
  lots: LotItem[],
  category: ProcessCategory = "ALL",
  cache?: BoardCardCache
): LotItem[] => {
  const sources = new Map(lots.map((lot) => [siblingKey(lot.workKey, lot.gate), lot]));
  const gateGroups = buildGateGroupMap(data.gates);
  const buckets = new Map<string, { rows: GateArrivalRow[]; members: Map<string, LotItem>; date: string }>();
  for (const row of data.arrivalRows) {
    // Keep passed_gate rows here so Planning_In_Gate and boardCardOrder still see saved passed cards.
    if (row.gate_state === "passed" || !matchesGateCategory(row.gate_name, row.process_group, category, gateGroups)) continue;
    const source = sources.get(siblingKey(row.workKey, row.gate_name));
    const date = plannedArrivalDate(row.arrive_by, source);
    if (!date || !source) continue;
    const kind = isGateNeedWip(row) ? "need" : row.lot_no?.trim() ? "lot" : "unidentified";
    const key = JSON.stringify([row.gate_name, date, kind, kind === "lot" ? row.lot_no!.trim() : row.workKey]);
    const bucket = buckets.get(key) || { rows: [] as GateArrivalRow[], members: new Map<string, LotItem>(), date };
    bucket.rows.push(row);
    bucket.members.set(source.id, source);
    buckets.set(key, bucket);
  }
  const cards = [...buckets].map(([id, { rows, members, date }]): BuiltBoardCard => {
    const sources = [...members.values()];
    const known = cache?.get(id);
    if (known && sameItems(known.rows, rows) && sameItems(known.sources, sources)) return known;
    const representative = sources.find(isMoved) || sources[0];
    const activeRow = rows.find((row) => row.gate_state === "in_gate") ?? rows[0];
    const summary = summarizeGateQuantities(rows);
    const deadlines = rows.map((row) => row.must_out).filter(Boolean).sort();
    const durations = sources.map((lot) => lot.leadDays);
    const procCounts = rows
      .map((row) => positiveInt(row.total_proc_in_gate))
      .filter((value): value is number => value !== null);
    const totalProcInGate = procCounts.length ? Math.max(...procCounts) : representative.totalProcInGate;
    const hasSavedState = rows.some((row) => row.saved_gate_state !== undefined);
    const savedGateState = rows.some((row) => (row.saved_gate_state ?? row.gate_state) === "in_gate")
      ? "in_gate"
      : (rows[0]?.saved_gate_state ?? representative.savedGateState ?? representative.gateState);
    const liveGateState = rows.some((row) => row.gate_state === "in_gate")
      ? "in_gate"
      : (activeRow?.gate_state ?? representative.gateState);
    const promotedToInGate = hasSavedState && savedGateState !== "in_gate" && liveGateState === "in_gate";
    // Keep one allocation's entire priority; never mix fields or sum duplicate remaining counts.
    const livePriority = rows.map(boardPriority).reduce((best, next) => compareBoardPriority(next, best) < 0 ? next : best);
    const savedPriority = rows.map(savedBoardPriority).reduce((best, next) => compareBoardPriority(next, best) < 0 ? next : best);
    const priority = hasSavedState && savedGateState === liveGateState ? savedPriority : livePriority;
    const groupRank = liveGateState === "in_gate" ? (promotedToInGate ? 1 : 0) : 2;
    const hasRowHold = rows.some((row) => row.is_hold !== undefined);
    const lot: LotItem = {
      ...representative, id, plannedDate: date, product: new Set(rows.map((row) => row.prd_name)).size > 1 ? "Multiple products" : representative.product, qty: summary.total.piece, sheets: summary.total.sheet,
      kind: summary.total.lot ? "lot" : summary.needCount ? "need" : "unidentified",
      loadMin: summary.total.lot ? representative.loadMin : 0,
      ...(summary.total.lot ? {} : { loadReason: null, routeRuntimeMin: null }),
      status: activeRow?.status ?? representative.status,
      gateState: liveGateState,
      savedGateState,
      promotedToInGate,
      currentGate: activeRow?.current_gate !== undefined ? activeRow.current_gate : representative.currentGate,
      currentProc: activeRow?.proc_disp !== undefined ? activeRow.proc_disp : representative.currentProc,
      sourceIds: sources.map((lot) => lot.id), allocations: rows,
      moveHistory: mergeMoveHistory(...sources.map((lot) => lot.moveHistory)),
      isHold: hasRowHold ? rows.some((row) => row.is_hold === true) : sources.some((lot) => lot.isHold),
      passedGate: rows.some((row) => row.passed_gate !== undefined)
        ? rows.every((row) => row.passed_gate === true)
        : sources.every((item) => item.passedGate === true),
      sourceChanged: sources.some((lot) => lot.sourceChanged),
      hasTf2: rows.some((row) => row.route_has_tf2 === true) || sources.some((lot) => lot.hasTf2 === true),
      hasAtTf2: rows.some((row) => row.route_has_at_tf2 === true) || sources.some((lot) => lot.hasAtTf2 === true),
      mcType:
        rows.find((row) => typeof row.route_mc_type === "string" && row.route_mc_type)?.route_mc_type ??
        sources.find((lot) => typeof lot.mcType === "string" && lot.mcType)?.mcType ??
        null,
      fixedMcNos:
        rows.find((row) => Array.isArray(row.fixed_mc_nos) && row.fixed_mc_nos.length)?.fixed_mc_nos ??
        sources.find((lot) => Array.isArray(lot.fixedMcNos) && lot.fixedMcNos.length)?.fixedMcNos ??
        null,
      mustOut: deadlines[0] || "", leadDays: durations.every((value) => value && value > 0) ? Math.max(...durations as number[]) : null,
      ...(totalProcInGate !== undefined ? { totalProcInGate } : {}),
    };
    return { rows, sources, lot, priority, groupRank };
  });
  if (cache) {
    cache.clear();
    for (const card of cards) cache.set(card.lot.id, card);
  }
  return cards.sort((a, b) => a.lot.plannedDate.localeCompare(b.lot.plannedDate)
    || a.groupRank - b.groupRank
    || compareBoardPriority(a.priority, b.priority)
    || Number(lotKind(a.lot) !== "lot") - Number(lotKind(b.lot) !== "lot")
    || a.lot.label.localeCompare(b.lot.label)
    || a.lot.id.localeCompare(b.lot.id))
    .map(({ lot }) => lot);
};

/**
 * The board of one Process Group taken from the board of every group: the same cards as
 * buildBoardLots(data, lots, category), without building them again. A card with only some of its rows
 * in the group has other quantities there, so then the board is built.
 */
export const boardLotsInCategory = (
  data: LevelingData,
  lots: LotItem[],
  board: LotItem[],
  category: ProcessCategory
): LotItem[] => {
  if (category === "ALL") return board;
  const gateGroups = buildGateGroupMap(data.gates);
  const result: LotItem[] = [];
  for (const card of board) {
    const rows = card.allocations ?? [];
    const matching = rows.filter((row) => matchesGateCategory(row.gate_name, row.process_group, category, gateGroups)).length;
    if (matching === rows.length) result.push(card);
    else if (matching > 0) return buildBoardLots(data, lots, category);
  }
  return result;
};

export const resolveCapacityForCategory = (
  data: Pick<LevelingData, "capacity" | "requiredCapacity" | "capacityByGroup" | "requiredCapacityByGroup">,
  category: ProcessCategory = "ALL",
  useBaseDates = false
): Record<string, Record<string, CapacityDay>> => {
  if (category !== "ALL") {
    const byGroup = useBaseDates
      ? (data.requiredCapacityByGroup ?? data.capacityByGroup)
      : data.capacityByGroup;
    if (byGroup?.[category]) return byGroup[category];
  }
  return useBaseDates ? (data.requiredCapacity ?? data.capacity) : data.capacity;
};

/** Same arrival buckets and physical-lot counting helper as Summary Gate. */
export const buildGrid = (
  data: LevelingData,
  lots: LotItem[],
  useBaseDates = false,
  category: ProcessCategory = "ALL"
): DayGateLoad[] => {
  const capacityByGate = resolveCapacityForCategory(data, category, useBaseDates);
  const grid: DayGateLoad[] = data.days.map((day) => {
    const gates: DayGateLoad["gates"] = {};
    for (const { gate } of data.gates) gates[gate] = emptyCell(capacityByGate[gate]?.[day.date], gate);
    const d = dayjs(day.date);
    return {
      date: day.date,
      dayLabel: d.format("ddd"),
      displayDate: d.format("DD/MM"),
      isToday: day.date === data.today,
      isOff: Object.values(gates).every((cell) => cell.off),
      gates,
      gateStatusDots: {},
    };
  });
  const byDate = new Map(grid.map((day) => [day.date, day]));

  const cards = new Map(lots.map((lot) => [siblingKey(lot.workKey, lot.gate), lot]));
  const gateGroups = buildGateGroupMap(data.gates);
  const buckets = new Map<string, GridBucket>();
  for (const row of data.arrivalRows) {
    if (isPassedRow(row) || !matchesGateCategory(row.gate_name, row.process_group, category, gateGroups)) continue;
    const date = plannedArrivalDate(row.arrive_by, cards.get(siblingKey(row.workKey, row.gate_name)), useBaseDates);
    if (!date || !byDate.get(date)?.gates[row.gate_name]) continue;
    const key = cellKey(date, row.gate_name);
    const bucket = buckets.get(key) ?? { date, gate: row.gate_name, rows: [] };
    bucket.rows.push(row);
    buckets.set(key, bucket);
  }
  const standardByGate = standardShiftByGate(data);
  for (const { date, gate, rows } of buckets.values()) {
    fillCellLoad(byDate.get(date)!.gates[gate], rows, cards, standardByGate, capacityByGate[gate]?.[date]);
  }

  for (const day of grid) {
    for (const [gate, cell] of Object.entries(day.gates)) {
      day.gateStatusDots[gate] = finishCell(cell);
    }
  }
  gridSources.set(grid, { data, lots, category, useBaseDates, cards, buckets });
  return grid;
};

/** Arrival rows bucketed into one grid cell. */
type GridBucket = { date: string; gate: string; rows: GateArrivalRow[] };

/** What a grid was built from, so a move preview can rebuild only the cells it changes. */
const gridSources = new WeakMap<DayGateLoad[], {
  data: LevelingData;
  lots: LotItem[];
  category: ProcessCategory;
  useBaseDates: boolean;
  cards: Map<string, LotItem>;
  buckets: Map<string, GridBucket>;
}>();

const cellKey = (date: string, gate: string) => JSON.stringify([date, gate]);

const standardShiftByGate = (data: LevelingData) => new Map(data.gates.map((gate) => [gate.gate, gate.standardShiftMin]));

const fillCellLoad = (
  cell: GateCell,
  rows: GateArrivalRow[],
  cards: Map<string, LotItem>,
  standardByGate: ReturnType<typeof standardShiftByGate>,
  capacity?: CapacityDay
) => {
  const summary = summarizeGateQuantities(rows);
  cell.quantities = summary;
  cell.lotCount = summary.total.lot;
  cell.needCount = summary.needCount;
  cell.unidentifiedCount = summary.unidentifiedCount;
  cell.totalPcs = summary.total.piece;
  cell.totalSheets = summary.total.sheet;
  const gateName = rows[0].gate_name;
  const standard = standardByGate.get(gateName);
  const totalMin = totalBucketRuntimeMin(rows, cards);
  const totalShift = standard && Number.isFinite(standard.day) && Number.isFinite(standard.night) && standard.day + standard.night > 0
    ? standard.day + standard.night
    : 0;
  const dayShare = totalShift > 0 ? standard!.day / totalShift : 0.5;
  cell.loadMin = totalMin;
  cell.shiftLoadMin = { day: round2(totalMin * dayShare), night: round2(totalMin * (1 - dayShare)) };

  // Per-machine-type load breakdown for gates with machine types (e.g. AT-FVAC: Q, P).
  const types = mcTypesOf(gateName);
  if (types) {
    const lots = new Map<string, { min: number; mcType: string | null }>();
    for (const row of rows) {
      if (isPassedRow(row) || isGateNeedWip(row) || isNeedWipLabel(row.lot_no)) continue;
      const lotNo = row.lot_no?.trim() ?? "";
      if (!lotNo) continue;
      const card = cards.get(siblingKey(row.workKey, row.gate_name));
      const rowRt = typeof row.route_runtime_min === "number" && Number.isFinite(row.route_runtime_min) && row.route_runtime_min > 0
        ? row.route_runtime_min
        : null;
      const cardRt = typeof card?.loadMin === "number" && Number.isFinite(card.loadMin) && card.loadMin > 0
        ? card.loadMin
        : null;
      const runtimeMin = rowRt ?? cardRt ?? 0;
      const rowType = (typeof row.route_mc_type === "string" && row.route_mc_type)
        ? row.route_mc_type
        : (typeof card?.mcType === "string" && card.mcType ? card.mcType : null);
      const prev = lots.get(lotNo);
      if (!prev) {
        lots.set(lotNo, { min: runtimeMin, mcType: rowType });
      } else {
        lots.set(lotNo, {
          min: Math.max(prev.min, runtimeMin),
          mcType: prev.mcType ?? rowType,
        });
      }
    }
    const typeCap = capacity?.mcTypeCapacityMin ?? null;
    const sums = new Map<string, { loadMin: number; lotCount: number }>(
      types.map(({ key }) => [key, { loadMin: 0, lotCount: 0 }])
    );
    let unassignedMin = 0;
    let unassignedCount = 0;
    for (const entry of lots.values()) {
      const bucket = entry.mcType ? sums.get(entry.mcType) : undefined;
      if (bucket) {
        bucket.loadMin += entry.min;
        bucket.lotCount += 1;
      } else {
        unassignedMin += entry.min;
        unassignedCount += 1;
      }
    }
    if (typeCap || [...sums.values()].some((b) => b.lotCount > 0)) {
      const breakdown: Record<string, GateMcTypeCell> = {};
      for (const { key } of types) {
        const b = sums.get(key)!;
        const loadMin = round2(b.loadMin);
        const cap = typeCap && typeof typeCap[key] === "number" && Number.isFinite(typeCap[key]) ? typeCap[key] : null;
        const pct = cap !== null && cap > 0 ? Math.round((loadMin / cap) * 100) : null;
        breakdown[key] = { loadMin, capacityMin: cap, pct, lotCount: b.lotCount };
      }
      cell.mcTypeBreakdown = breakdown;
    }
    if (unassignedCount > 0) {
      cell.unassignedMcType = { loadMin: round2(unassignedMin), lotCount: unassignedCount };
    }
  }
};

/**
 * Sets the cell % and returns its status dot. On a gate with machine types (AT-FVAC: Q, P) a lot runs only
 * on machines of its own type, so free machines of one type cannot take another type's load: the cell's %
 * is its fullest type's (never below the gate's overall %, which also counts lots of no type), the overall
 * % is kept in totalPct, and a type with load but no machines makes the cell red.
 * AT-FIN's % here is its line time; with its people entered, withMpPlan replaces it.
 */
const finishCell = (cell: GateCell): DayGateLoad["gateStatusDots"][string] => {
  let typeOverNoCap = false;
  if (cell.configured && cell.capacityMin! > 0) {
    cell.pct = Math.round((cell.loadMin / cell.capacityMin!) * 100);
    if (cell.mcTypeBreakdown) {
      cell.totalPct = cell.pct;
      for (const type of Object.values(cell.mcTypeBreakdown)) {
        if (type.pct !== null && type.pct > cell.pct) cell.pct = type.pct;
        if (type.capacityMin === 0 && type.loadMin > 0) typeOverNoCap = true;
      }
    }
  }
  return cell.off ? "off" : !cell.configured || cell.missingPlanning > 0 ? "unset"
    : (cell.capacityMin === 0 && cell.loadMin > 0) || typeOverNoCap ? "red" : loadStatus(cell.pct);
};

const rowIndexCache = new WeakMap<GateArrivalRow[], { index: Map<GateArrivalRow, number>; bySibling: Map<string, GateArrivalRow[]> }>();

const arrivalRowIndex = (rows: GateArrivalRow[]) => {
  let cached = rowIndexCache.get(rows);
  if (!cached) {
    const index = new Map<GateArrivalRow, number>();
    const bySibling = new Map<string, GateArrivalRow[]>();
    rows.forEach((row, position) => {
      index.set(row, position);
      const key = siblingKey(row.workKey, row.gate_name);
      const list = bySibling.get(key);
      if (list) list.push(row);
      else bySibling.set(key, [row]);
    });
    cached = { index, bySibling };
    rowIndexCache.set(rows, cached);
  }
  return cached;
};

/**
 * The planned grid with the moving cards at the target date. Equal to rebuilding the grid from the
 * projected lots, but only the cells that gain or lose rows are recomputed.
 */
const projectGrid = (
  data: LevelingData,
  currentGrid: DayGateLoad[],
  allLots: LotItem[],
  movingIds: Set<string>,
  targetDate: string,
  category: ProcessCategory
): DayGateLoad[] => {
  const source = gridSources.get(currentGrid);
  if (!source || source.data !== data || source.lots !== allLots || source.category !== category || source.useBaseDates) {
    return buildGrid(data, allLots.map((lot) => (movingIds.has(lot.id) ? { ...lot, plannedDate: targetDate } : lot)), false, category);
  }
  const byDate = new Map(currentGrid.map((day) => [day.date, day]));
  const { index, bySibling } = arrivalRowIndex(data.arrivalRows);
  const changes = new Map<string, { date: string; gate: string; removed: Set<GateArrivalRow>; added: GateArrivalRow[] }>();
  const change = (date: string, gate: string) => {
    const key = cellKey(date, gate);
    let entry = changes.get(key);
    if (!entry) changes.set(key, entry = { date, gate, removed: new Set(), added: [] });
    return entry;
  };
  const gateGroups = buildGateGroupMap(data.gates);
  const siblings = new Set<string>();
  for (const lot of allLots) if (movingIds.has(lot.id)) siblings.add(siblingKey(lot.workKey, lot.gate));
  for (const key of siblings) {
    // The grid uses the last card per workKey/gate, so only that card's rows can move.
    const card = source.cards.get(key);
    if (!card || !movingIds.has(card.id)) continue;
    const projected = { ...card, plannedDate: targetDate };
    for (const row of bySibling.get(key) ?? []) {
      if (isPassedRow(row) || !matchesGateCategory(row.gate_name, row.process_group, category, gateGroups)) continue;
      const from = plannedArrivalDate(row.arrive_by, card);
      const to = plannedArrivalDate(row.arrive_by, projected);
      if (from === to) continue;
      if (from && byDate.get(from)?.gates[row.gate_name]) change(from, row.gate_name).removed.add(row);
      if (to && byDate.get(to)?.gates[row.gate_name]) change(to, row.gate_name).added.push(row);
    }
  }
  if (!changes.size) return currentGrid;

  const capacityByGate = resolveCapacityForCategory(data, category, false);
  const standardByGate = standardShiftByGate(data);
  const changedDays = new Map<string, DayGateLoad>();
  for (const [key, { date, gate, removed, added }] of changes) {
    const rows = (source.buckets.get(key)?.rows ?? []).filter((row) => !removed.has(row)).concat(added);
    if (added.length) rows.sort((a, b) => index.get(a)! - index.get(b)!);
    const cell = emptyCell(capacityByGate[gate]?.[date], gate);
    // Lead days are unchanged by a move, so the current cards give the same lot-days.
    if (rows.length) fillCellLoad(cell, rows, source.cards, standardByGate, capacityByGate[gate]?.[date]);
    const base = byDate.get(date)!;
    const day = changedDays.get(date) ?? { ...base, gates: { ...base.gates }, gateStatusDots: { ...base.gateStatusDots } };
    day.gates[gate] = cell;
    day.gateStatusDots[gate] = finishCell(cell);
    changedDays.set(date, day);
  }
  return currentGrid.map((day) => changedDays.get(day.date) ?? day);
};

/** Required dates ignore moves; a required grid changes only when one of these card fields changes. */
export const requiredGridSignature = (lots: LotItem[]) =>
  lots.map((lot) => `${lot.workKey}\u0000${lot.gate}\u0000${lot.leadDays}\u0000${lot.totalProcInGate}`).join("\u0001");

/**
 * AT-FIN's cells with the % of the day's line plan: the people its lines need ÷ the people there (mpLines.ts).
 * The copy keeps what the grid was built from, so a move preview still rebuilds only the cells it changes.
 */
export const withMpPlan = (grid: DayGateLoad[], days: ReadonlyMap<string, Pick<MpDay, "people">>): DayGateLoad[] => {
  const next = grid.map((day) => {
    const gates = { ...day.gates };
    for (const [gate, cell] of Object.entries(day.gates)) {
      const people = days.get(`${gate}|${day.date}`)?.people;
      if (people) gates[gate] = { ...cell, pct: people.pct, byPeople: true, capacityMin: people.available ? cell.capacityMin : 0 };
    }
    return { ...day, gates };
  });
  const source = gridSources.get(grid);
  if (source) gridSources.set(next, source);
  return next;
};

/** Load % of a cell, or null when it is off or MC is not configured. */
export const cellPct = (cell: GateCell | undefined, preview = false): number | null => {
  if (!cell || cell.off || !cell.configured || cell.capacityMin === 0 || cell.missingPlanning > 0) return null;
  return preview && cell.previewPct !== undefined ? cell.previewPct : cell.pct;
};

/** Marks the cells whose % would change if the given cards moved to the target date. `mpPlan` is AT-FIN's line plan after the move. */
export const computeMovePreview = (
  data: LevelingData,
  currentGrid: DayGateLoad[],
  allLots: LotItem[],
  movingLots: LotItem[],
  targetDate: string,
  category: ProcessCategory = "ALL",
  mpPlan: ReadonlyMap<string, Pick<MpDay, "people">> = new Map()
) => {
  const movingIds = new Set(movingLots.flatMap((lot) => lot.sourceIds || [lot.id]));
  const projected = withMpPlan(projectGrid(data, currentGrid, allLots, movingIds, targetDate, category), mpPlan);
  const projectedByDate = new Map(projected.map((day) => [day.date, day]));
  const previewGrid = currentGrid.map((day) => ({
    ...day,
    gates: Object.fromEntries(
      Object.entries(day.gates).map(([gate, cell]) => {
        const next = projectedByDate.get(day.date)?.gates[gate] ?? cell;
        const previewMcTypeBreakdown =
          next.mcTypeBreakdown &&
          JSON.stringify(next.mcTypeBreakdown) !== JSON.stringify(cell.mcTypeBreakdown)
            ? next.mcTypeBreakdown
            : undefined;
        return [
          gate,
          {
            ...next,
            pct: cell.pct,
            previewPct: next.pct !== cell.pct ? next.pct : undefined,
            ...(cell.mcTypeBreakdown ? { mcTypeBreakdown: cell.mcTypeBreakdown } : {}),
            ...(previewMcTypeBreakdown ? { previewMcTypeBreakdown } : {}),
          },
        ];
      })
    ),
  }));

  // Show changed arrival dates, which can differ from the target release date.
  const gate = movingLots[0]?.gate;
  const dates = currentGrid.filter((day) => {
    const before = day.gates[gate];
    const after = projectedByDate.get(day.date)?.gates[gate];
    return before && after && (before.loadMin !== after.loadMin || before.lotCount !== after.lotCount ||
      before.needCount !== after.needCount || before.totalPcs !== after.totalPcs || before.totalSheets !== after.totalSheets);
  }).map((day) => day.date);
  const impactRows = gate
    ? dates.flatMap((date) => {
        const before = currentGrid.find((day) => day.date === date)?.gates[gate];
        const after = projectedByDate.get(date)?.gates[gate];
        if (!before || !after) return [];
        return [{
          gate,
          date,
          isTarget: date === targetDate,
          beforePct: cellPct(before),
          afterPct: cellPct(after),
          capacityMin: after.capacityMin,
          hasOt: after.hasOt,
        }];
      })
    : [];
  return { previewGrid, impactRows };
};

const isOverloadedCell = (cell: GateCell) =>
  cell.configured && (cell.pct > 100 || (cell.capacityMin === 0 && cell.loadMin > 0));

export const calculateKpis = (
  grid: DayGateLoad[],
  requiredGrid: DayGateLoad[],
  lots: LotItem[],
  data?: LevelingData,
  options?: {
    category?: ProcessCategory;
    visibleGates?: readonly Pick<LevelingData["gates"][number], "gate">[];
    /** plannedDateIndex(lots, data), when the caller has it already. */
    planned?: Map<string, string>;
  }
): LevelingKpiData => {
  const allowedGates = options?.visibleGates
    ? new Set(options.visibleGates.map((item) => item.gate))
    : null;
  const category = options?.category ?? "ALL";
  const gateGroups = buildGateGroupMap(data?.gates);
  const overloaded = (rows: DayGateLoad[]) =>
    rows.flatMap((day) =>
      Object.entries(day.gates)
        .filter(([gate, cell]) =>
          (!allowedGates || allowedGates.has(gate)) && isOverloadedCell(cell)
        )
        .map(([gate]) => `${gate} · ${day.displayDate}`)
    );
  const red = overloaded(grid);
  const planned = options?.planned ?? plannedDateIndex(lots, data);
  const activeLots = lots.filter(
    (lot) =>
      !lot.passedGate &&
      (!allowedGates || allowedGates.has(lot.gate)) &&
      matchesGateCategory(lot.gate, lot.processGroup, category, gateGroups)
  );
  const warnings = activeLots.map((lot) => moveWarning(lot, lot.plannedDate, planned, data));
  const late = activeLots.filter((_, index) => warnings[index] === "late" || warnings[index] === "order");
  const moved = activeLots.filter(isMoved);
  const unset = new Set<string>();
  for (const day of grid) {
    for (const [gate, cell] of Object.entries(day.gates)) {
      if (allowedGates && !allowedGates.has(gate)) continue;
      if (!cell.off && (!cell.configured || cell.isDefaultMc)) unset.add(gate);
    }
  }
  return {
    overloadCells: red.length,
    overloadCellsRequired: overloaded(requiredGrid).length,
    overloadDetail: red.length ? red.slice(0, 6).join(", ") : "No gate-day above 100%",
    lateCards: late.length,
    movedLateCards: late.filter(isMoved).length,
    orderCards: warnings.filter((warning) => warning === "order").length,
    lateDetail: late.length
      ? `${late[0].label} · ${late[0].product} @ ${late[0].gate}`
      : "Projected completions are on or before must-out",
    movedCount: moved.length,
    totalCount: activeLots.length,
    movedEarlier: moved.filter((lot) => lot.plannedDate < lot.baseDate).length,
    movedLater: moved.filter((lot) => lot.plannedDate > lot.baseDate).length,
    missingPlanningCards: activeLots.filter((lot) => isMoved(lot) && (!data || lot.plannedDate >= data.today) && (lot.loadMin === null || (data && !occupancyWindow(data, lot)))).length,
    unsetCapacityGates: [...unset],
  };
};

/** The Save dialog's plan check of each gate, by the rules of calculateKpis, so the chosen gates can be added up. */
export const planCheckByGate = (grid: DayGateLoad[], lots: LotItem[], data?: LevelingData): Map<string, GatePlanCheck> => {
  const checks = new Map<string, GatePlanCheck>();
  const checkOf = (gate: string) => {
    let check = checks.get(gate);
    if (!check) checks.set(gate, check = { moved: 0, late: 0, overloadedDays: [] });
    return check;
  };
  for (const day of grid) {
    for (const [gate, cell] of Object.entries(day.gates)) {
      if (isOverloadedCell(cell)) checkOf(gate).overloadedDays.push(day.displayDate);
    }
  }
  const planned = plannedDateIndex(lots, data);
  for (const lot of lots) {
    if (lot.passedGate || !isMoved(lot)) continue;
    const check = checkOf(lot.gate);
    check.moved += 1;
    const warning = moveWarning(lot, lot.plannedDate, planned, data);
    if (warning === "late" || warning === "order") check.late += 1;
  }
  return checks;
};

/** A fixed 10 minutes off every shift, Day and Night, on top of its breaks. Not a setting.
 *  Backend capacityLeveling.js has the same rule. */
export const SHIFT_FIXED_MIN: Readonly<Record<Shift, number>> = Object.freeze({ day: 10, night: 10 });

/** Gates whose minutes per line are set by the planners, not worked out from the shift length, breaks and OT minutes
 *  (AT-FIN, 2026-12-24). Backend capacityLeveling.js has the same list. */
export const GATE_SHIFT_MIN: Readonly<Record<string, { normal: number; ot: number }>> = Object.freeze({
  "AT-FIN": Object.freeze({ normal: 445, ot: 610 }),
});

/** Minutes one machine can run in the shift: regular - enabled breaks - fixed minutes (+ OT when open), or the gate's
 *  own minutes (GATE_SHIFT_MIN). */
export const shiftMinutesPerMachine = (cfg: ShiftConfig, code: Shift, otOn = cfg.otEnabled, gate?: string) => {
  const own = gate !== undefined && Object.prototype.hasOwnProperty.call(GATE_SHIFT_MIN, gate) ? GATE_SHIFT_MIN[gate] : null;
  if (own) return otOn ? own.ot : own.normal;
  const breaks =
    (cfg.break1 ? cfg.break1Min : 0) +
    (cfg.break2 ? cfg.break2Min : 0) +
    (cfg.lunch ? cfg.lunchMin : 0);
  return Math.max(0, cfg.minPerShift - breaks - SHIFT_FIXED_MIN[code] + (otOn ? cfg.otMinutes : 0));
};

/** Gates whose capacity also counts manpower: MC (lines) × manpower (people per line) × minutes × efficiency
 *  (FPC-GEN FADL and AT-FADL). A shift with no manpower entered uses MC alone. Backend capacityLeveling.js has the same list. */
export const MANPOWER_GATES: ReadonlySet<string> = new Set(["FADL", "AT-FADL"]);

/** Gates whose people per line differ by product (AT-FIN): capacity is lines (MC) × minutes; the backend counts each
 *  product's own people (prd_process_resource.mp, this default when blank) in the lot's load: pcs_lot / (uph × mp) × 60.
 *  Manpower there is everyone at the gate in the shift. Entered on every open shift, it alone limits the lines the
 *  shift opens and is what the cell's % counts (mpLines.ts, withMpPlan). Backend capacityLeveling.js has the same list. */
export const LINE_MP_GATES: Readonly<Record<string, number>> = Object.freeze({ "AT-FIN": 4 });

/** AT-FIN with its people entered on every open shift: its % counts them, and a blank max lines is no limit. */
export const countsPeople = (gate: string, day: CapacityDay | undefined): boolean => {
  const open = Object.values(day?.shifts ?? {}).filter((shift) => shift?.open);
  return Object.prototype.hasOwnProperty.call(LINE_MP_GATES, gate) && !day?.off && open.length > 0 &&
    open.every((shift) => typeof shift.manpower === "number");
};

/** Gates whose capacity counts manpower instead of MC (FIN, NON-FIN, MFIN): manpower × minutes × efficiency. MC and Daily
 *  MC are for information only there; no manpower entered counts 1. Backend has the same list. */
export const MANPOWER_ONLY_GATES: ReadonlySet<string> = new Set(["FIN", "NON-FIN", "MFIN"]);

/** What a shift's MC is multiplied by: its manpower on a gate in MANPOWER_GATES, else 1. */
export const manpowerFactor = (gate: string, cfg: ShiftConfig) =>
  MANPOWER_GATES.has(gate) && cfg.manpower !== null && cfg.manpower !== undefined ? cfg.manpower : 1;

/** Shift capacity in minutes for Capacity Configuration; defaults to 1 MC while MC is not entered, 0 when the shift is off.
 *  On AT-FIN these are its line minutes, the limit only while its people are not entered (gatePeople). */
export const shiftCapacityMin = (
  cfg: ShiftConfig,
  code: Shift,
  gate: string,
  otOn = cfg.otEnabled,
  mcOverride?: number | null
): number | null => {
  if (!cfg.enabled) return 0;
  const mc = mcOverride !== undefined && mcOverride !== null ? mcOverride : (cfg.mcLines ?? 1);
  const units = MANPOWER_ONLY_GATES.has(gate) ? (cfg.manpower ?? 1) : mc * manpowerFactor(gate, cfg);
  return round2(units * cfg.efficiency * shiftMinutesPerMachine(cfg, code, otOn, gate));
};

export const formatMinutes = (value: number | null) =>
  value === null ? "Set MC" : `${Math.round(value).toLocaleString()} min`;

export type DateShiftDirection = "earlier" | "later" | "changed";

export interface SourceLotInput {
  key: string;
  gate: string;
  lotNo: string;
  prdName: string;
  dueDate: string;
  mustOut?: string;
  processGroup: string | null;
  prdCategory: string | null;
  arriveBy: string;
  gateState: string | null;
}

export interface SourceNeedWipInput {
  gate: string;
  prdName: string;
  dueDate: string;
  arriveBy: string;
  mustOut?: string;
  qty: number;
  rowCount?: number;
  processGroup: string | null;
  prdCategory: string | null;
}

export interface SourceCheckInput {
  lots: ReadonlyArray<SourceLotInput>;
  needWips?: ReadonlyArray<SourceNeedWipInput>;
  wipLots?: ReadonlyArray<string>;
  routedGatesByPrd?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Live "gate|lotNo" pairs already marked gate_state='passed' in Summary Gate (never flag as removed). */
  passedGateLotKeys?: ReadonlyArray<string>;
  /** "gate|prdName|dueDate" keys of Need WIP items explicitly excluded from the board by planners. */
  excludedNeedWipKeys?: ReadonlyArray<string>;
}

export type PlanUpdateCategory =
  | "removed_wip"
  | "not_in_routing"
  | "need_to_lot"
  | "need_changed"
  | "new_lot"
  | "date_changed"
  | "due_changed";

export type PlanUpdateAction = "Remove" | "Replace" | "Add" | "Update";
export type PlanUpdateBadgeTone = "red" | "slate" | "emerald" | "indigo" | "amber";
export type NeedWipChangeKind = "removed" | "date" | "qty" | "new";

export interface PlanUpdateItem {
  id: string;
  category: PlanUpdateCategory;
  gate: string;
  prdName: string;
  lotNo: string;
  /** All replacement real lot numbers when multiple lots replace a single Need WIP (need_to_lot). */
  lotNos?: string[];
  /** Exact tokens for syncLotsByGate[gate] (lotNo or "NEED:<prdName>"). */
  syncTokens: string[];
  /** Newly pulled real lot keys ("gate|lotNo|arriveBy") for board highlight. */
  addedLotKeys: string[];
  oldText: string;
  newText: string;
  badge: string;
  badgeTone: PlanUpdateBadgeTone;
  actionLabel: PlanUpdateAction;
  /** Applying this item puts a card on its own date, which is before the board's first day. */
  pastDate?: boolean;
  arriveBy: string;
  dueDate: string;
  processGroup: string | null;
  prdCategory: string | null;
  sortDate: string;
  /** Structured dates & shift direction for date_changed / need_changed views. */
  currentPlanDate?: string;
  newPlanDate?: string;
  shiftDirection?: DateShiftDirection;
  shiftDays?: number;
  /** Structured fields for need_changed banded view. */
  needChangeKind?: NeedWipChangeKind;
  oldQty?: number;
  newQty?: number;
  /** Previous SO due date for due_changed display. */
  oldDueDate?: string;
}

export const PLAN_UPDATE_CATEGORY_ORDER: readonly PlanUpdateCategory[] = [
  "removed_wip",
  "not_in_routing",
  "need_to_lot",
  "need_changed",
  "new_lot",
  "date_changed",
  "due_changed",
];

const formatShortPlanDate = (iso: string | null | undefined): string => {
  if (!iso) return "—";
  const parsed = dayjs(iso);
  return parsed.isValid() ? parsed.format("DD/MM/YY") : iso;
};

const formatWholeQty = (value: number | null | undefined): string =>
  Math.round(Number(value) || 0).toLocaleString("en-US");

type PlanCardInput = Pick<
  ApiCard,
  | "kind"
  | "passedGate"
  | "gate"
  | "lotNo"
  | "prdName"
  | "dueDate"
  | "mustOut"
  | "baseDate"
  | "plannedDate"
  | "qty"
  | "currentProc"
  | "processGroup"
  | "prdCategory"
  | "gateState"
>;

/**
 * Compares currently loaded plan cards against live Summary Gate, WIP, and Routing,
 * classifying every actionable drift into 7 mutually exclusive categories.
 * Qty/Sheets changes on existing lots auto-sync on load and are intentionally excluded here.
 */
export const classifyPlanUpdates = (
  cards: ReadonlyArray<PlanCardInput>,
  source: SourceCheckInput,
  firstDay: string,
  lastDay: string,
  savedGates?: ReadonlySet<string>
): PlanUpdateItem[] => {
  const isSavedGate = (gate: string) => !savedGates || savedGates.has(gate);
  const hasLiveLots = source.lots.length > 0;
  const wipSet =
    Array.isArray(source.wipLots) && source.wipLots.length > 0
      ? new Set(source.wipLots.map((s) => s.trim()).filter(Boolean))
      : null;
  const routedMap = source.routedGatesByPrd ?? null;
  const hasRoutedMap = Boolean(routedMap && Object.keys(routedMap).length > 0);
  const passedGateLotSet = new Set(source.passedGateLotKeys ?? []);
  const excludedNeedSet = new Set(source.excludedNeedWipKeys ?? []);
  const checkNeedWips =
    Array.isArray(source.needWips) && (source.needWips.length > 0 || hasLiveLots);

  const liveLotsByGateLot = new Map<string, SourceLotInput>();
  const liveLotsByGatePrdDue = new Map<string, SourceLotInput[]>();
  for (const item of source.lots) {
    const lotNo = item.lotNo.trim();
    if (!lotNo || !item.gate) continue;
    const normalized: SourceLotInput = { ...item, lotNo };
    const lgKey = `${item.gate}|${lotNo}`;
    const existing = liveLotsByGateLot.get(lgKey);
    if (!existing || (item.arriveBy && (!existing.arriveBy || item.arriveBy < existing.arriveBy))) {
      liveLotsByGateLot.set(lgKey, normalized);
    }
    const prd = item.prdName.trim();
    if (prd && item.dueDate) {
      const gpdKey = `${item.gate}|${prd}|${item.dueDate}`;
      const list = liveLotsByGatePrdDue.get(gpdKey);
      if (list) list.push(normalized);
      else liveLotsByGatePrdDue.set(gpdKey, [normalized]);
    }
  }

  const liveNeedsByKey = new Map<string, SourceNeedWipInput>();
  if (checkNeedWips && source.needWips) {
    for (const item of source.needWips) {
      const prd = item.prdName.trim();
      if (!item.gate || !prd || !item.dueDate) continue;
      const key = `${item.gate}|${prd}|${item.dueDate}`;
      if (excludedNeedSet.has(key)) continue;
      const existing = liveNeedsByKey.get(key);
      if (!existing) {
        liveNeedsByKey.set(key, { ...item, prdName: prd });
      } else {
        existing.qty = (Number(existing.qty) || 0) + (Number(item.qty) || 0);
        if (item.arriveBy && (!existing.arriveBy || item.arriveBy < existing.arriveBy)) {
          existing.arriveBy = item.arriveBy;
        }
      }
    }
  }

  const anySavedGateLot = new Set<string>();
  const savedActiveLots = new Map<string, PlanCardInput>();
  const savedActiveNeeds = new Map<
    string,
    {
      gate: string;
      prdName: string;
      dueDate: string;
      arriveBy: string;
      plannedDate: string;
      qty: number;
      processGroup: string | null;
      prdCategory: string | null;
    }
  >();

  for (const card of cards) {
    const isNeed =
      card.kind === "need" ||
      card.gateState === "need_wip" ||
      isNeedWipLabel(card.lotNo);
    if (isNeed) {
      if (card.passedGate) continue;
      const prd = card.prdName?.trim();
      if (!card.gate || !prd || !card.dueDate) continue;
      const key = `${card.gate}|${prd}|${card.dueDate}`;
      const existing = savedActiveNeeds.get(key);
      if (!existing) {
        savedActiveNeeds.set(key, {
          gate: card.gate,
          prdName: prd,
          dueDate: card.dueDate,
          arriveBy: card.baseDate || "",
          plannedDate: card.plannedDate || card.baseDate || "",
          qty: Number(card.qty) || 0,
          processGroup: card.processGroup ?? null,
          prdCategory: card.prdCategory ?? null,
        });
      } else {
        existing.qty += Number(card.qty) || 0;
        if (card.baseDate && (!existing.arriveBy || card.baseDate < existing.arriveBy)) {
          existing.arriveBy = card.baseDate;
        }
        if (card.plannedDate && (!existing.plannedDate || card.plannedDate < existing.plannedDate)) {
          existing.plannedDate = card.plannedDate;
        }
      }
      continue;
    }

    if (card.kind && card.kind !== "lot") continue;
    const lotNo = card.lotNo?.trim();
    if (!lotNo || !card.gate) continue;
    const lgKey = `${card.gate}|${lotNo}`;
    anySavedGateLot.add(lgKey);
    if (card.passedGate) continue;
    const existing = savedActiveLots.get(lgKey);
    if (!existing || (card.baseDate && (!existing.baseDate || card.baseDate < existing.baseDate))) {
      savedActiveLots.set(lgKey, card);
    }
  }

  const updates: PlanUpdateItem[] = [];

  // 1. Saved active real lots: Removed from WIP / Not in Routing / SO Ready / Date Changed / Due Changed
  for (const [lgKey, card] of savedActiveLots) {
    const lotNo = card.lotNo.trim();
    const prdName = card.prdName?.trim() || "";
    const live = liveLotsByGateLot.get(lgKey);
    const inSavedWindow =
      (!card.plannedDate || card.plannedDate <= lastDay) ||
      (!card.baseDate || card.baseDate <= lastDay);

    if (!live) {
      if (!hasLiveLots || !isSavedGate(card.gate) || !inSavedWindow) continue;
      // A lot that just passed this gate since the board loaded auto-updates to Passed on reload; never flag as No SO.
      if (passedGateLotSet.has(lgKey)) continue;
      if (wipSet && !wipSet.has(lotNo)) {
        updates.push({
          id: `removed_wip|${lgKey}`,
          category: "removed_wip",
          gate: card.gate,
          prdName,
          lotNo,
          syncTokens: [lotNo],
          addedLotKeys: [],
          oldText: "",
          newText: `Plan ${formatShortPlanDate(card.plannedDate)}${card.currentProc ? ` · Process: ${card.currentProc}` : ""}`,
          badge: "Removed",
          badgeTone: "red",
          actionLabel: "Remove",
          arriveBy: card.baseDate || "",
          dueDate: card.dueDate || "",
          processGroup: card.processGroup ?? null,
          prdCategory: card.prdCategory ?? null,
          sortDate: card.plannedDate || card.baseDate || "",
        });
      } else if (
        hasRoutedMap &&
        prdName &&
        Array.isArray(routedMap![prdName]) &&
        !routedMap![prdName].includes(card.gate)
      ) {
        const routedGates = routedMap![prdName];
        const routeSummary =
          routedGates.length > 0
            ? routedGates.slice(0, 4).join(" → ") + (routedGates.length > 4 ? ` +${routedGates.length - 4}` : "")
            : "No leveled gates";
        updates.push({
          id: `not_in_routing|${lgKey}`,
          category: "not_in_routing",
          gate: card.gate,
          prdName,
          lotNo,
          syncTokens: [lotNo],
          addedLotKeys: [],
          oldText: `Plan ${formatShortPlanDate(card.plannedDate)}`,
          newText: `Routing: ${routeSummary}`,
          badge: "Unrouted",
          badgeTone: "slate",
          actionLabel: "Remove",
          arriveBy: card.baseDate || "",
          dueDate: card.dueDate || "",
          processGroup: card.processGroup ?? null,
          prdCategory: card.prdCategory ?? null,
          sortDate: card.plannedDate || card.baseDate || "",
        });
      }
      continue;
    }

    // Live lot still exists in Summary Gate: check arrival date change, then SO due date change.
    if (live.arriveBy && card.baseDate && live.arriveBy !== card.baseDate) {
      if (!inSavedWindow && live.arriveBy > lastDay) continue;
      const diff = dayjs(live.arriveBy).diff(dayjs(card.baseDate), "day");
      const shiftDirection: DateShiftDirection =
        diff > 0 ? "later" : diff < 0 ? "earlier" : "changed";
      const badge =
        diff > 0 ? `${diff}d later` : diff < 0 ? `${Math.abs(diff)}d earlier` : "Updated";
      const dueAlsoChanged = Boolean(live.dueDate && card.dueDate && live.dueDate !== card.dueDate);
      updates.push({
        id: `date_changed|${lgKey}|${live.arriveBy}`,
        category: "date_changed",
        gate: card.gate,
        prdName: live.prdName || prdName,
        lotNo,
        syncTokens: [lotNo],
        addedLotKeys: [],
        oldText: `Plan ${formatShortPlanDate(card.baseDate)}`,
        newText: `${formatShortPlanDate(live.arriveBy)}${dueAlsoChanged ? ` · Due ${formatShortPlanDate(live.dueDate)}` : ""}`,
        badge,
        badgeTone: diff > 0 ? "amber" : "indigo",
        actionLabel: "Update",
        // A card the planner moved keeps the planner's date.
        pastDate: live.arriveBy < firstDay && card.plannedDate === card.baseDate,
        arriveBy: live.arriveBy,
        dueDate: live.dueDate || card.dueDate || "",
        processGroup: live.processGroup ?? card.processGroup ?? null,
        prdCategory: live.prdCategory ?? card.prdCategory ?? null,
        sortDate: live.arriveBy,
        currentPlanDate: card.baseDate,
        newPlanDate: live.arriveBy,
        shiftDirection,
        shiftDays: Math.abs(diff),
      });
    } else if (live.dueDate && card.dueDate && live.dueDate !== card.dueDate) {
      if (!inSavedWindow) continue;
      const earlier = live.dueDate < card.dueDate;
      updates.push({
        id: `due_changed|${lgKey}|${live.dueDate}`,
        category: "due_changed",
        gate: card.gate,
        prdName: live.prdName || prdName,
        lotNo,
        syncTokens: [lotNo],
        addedLotKeys: [],
        oldText: "",
        newText: `Due updated from ${formatShortPlanDate(card.dueDate)} to ${formatShortPlanDate(live.dueDate)}`,
        badge: earlier ? "Earlier" : "Later",
        badgeTone: earlier ? "amber" : "slate",
        actionLabel: "Update",
        arriveBy: live.arriveBy || card.baseDate || "",
        dueDate: live.dueDate,
        oldDueDate: card.dueDate,
        processGroup: live.processGroup ?? card.processGroup ?? null,
        prdCategory: live.prdCategory ?? card.prdCategory ?? null,
        sortDate: live.dueDate,
      });
    }
  }

  // 2. Need WIP -> Real Lot & Need WIP Changed
  const claimedNewLots = new Set<string>();
  const handledNeedKeys = new Set<string>();

  if (checkNeedWips) {
    for (const [key, saved] of savedActiveNeeds) {
      if (excludedNeedSet.has(key)) continue;
      if (!isSavedGate(saved.gate)) continue;
      if (saved.plannedDate > lastDay && saved.arriveBy > lastDay) continue;
      const liveNeed = liveNeedsByKey.get(key);
      if (!liveNeed) {
        const candidates = (liveLotsByGatePrdDue.get(key) ?? []).filter(
          (l) => !anySavedGateLot.has(`${l.gate}|${l.lotNo}`)
        );
        handledNeedKeys.add(key);
        if (candidates.length > 0) {
          for (const lot of candidates) claimedNewLots.add(`${lot.gate}|${lot.lotNo}`);
          const primary = candidates[0];
          const candidateLotNos = candidates.map((l) => l.lotNo);
          const extraLots = candidateLotNos.length - 4;
          const lotLabel =
            candidateLotNos.length <= 4
              ? candidateLotNos.join(", ")
              : `${candidateLotNos.slice(0, 4).join(", ")} (+${extraLots} more ${extraLots === 1 ? "lot" : "lots"})`;
          updates.push({
            id: `need_to_lot|${key}`,
            category: "need_to_lot",
            gate: saved.gate,
            prdName: saved.prdName,
            lotNo: lotLabel,
            lotNos: candidateLotNos,
            syncTokens: [`NEED:${saved.prdName}`, ...candidateLotNos],
            addedLotKeys: candidates.map((l) => `${l.gate}|${l.lotNo}|${l.arriveBy}`),
            oldText: "",
            newText: `Plan ${formatShortPlanDate(primary.arriveBy)}${saved.dueDate ? ` · Due ${formatShortPlanDate(saved.dueDate)}` : ""}`,
            badge: "Input WIP",
            badgeTone: "emerald",
            actionLabel: "Replace",
            pastDate: candidates.some((lot) => Boolean(lot.arriveBy) && lot.arriveBy < firstDay),
            arriveBy: primary.arriveBy || saved.arriveBy,
            dueDate: saved.dueDate,
            processGroup: primary.processGroup ?? saved.processGroup,
            prdCategory: primary.prdCategory ?? saved.prdCategory,
            sortDate: primary.arriveBy || saved.arriveBy,
          });
        } else {
          updates.push({
            id: `need_changed|removed|${key}`,
            category: "need_changed",
            gate: saved.gate,
            prdName: saved.prdName,
            lotNo: INPUT_WIP_LABEL,
            syncTokens: [`NEED:${saved.prdName}`],
            addedLotKeys: [],
            oldText: "",
            newText: `Plan ${formatShortPlanDate(saved.arriveBy)} · Due ${formatShortPlanDate(saved.dueDate)} (${formatWholeQty(saved.qty)} pcs)`,
            badge: "Removed",
            badgeTone: "red",
            actionLabel: "Update",
            arriveBy: saved.arriveBy,
            dueDate: saved.dueDate,
            processGroup: saved.processGroup,
            prdCategory: saved.prdCategory,
            sortDate: saved.arriveBy || saved.dueDate,
            currentPlanDate: saved.arriveBy,
            needChangeKind: "removed",
            oldQty: Math.round(saved.qty),
            newQty: 0,
          });
        }
      } else {
        const arriveChanged = Boolean(liveNeed.arriveBy && saved.arriveBy && liveNeed.arriveBy !== saved.arriveBy);
        const qtyChanged = Math.abs((Number(liveNeed.qty) || 0) - saved.qty) >= 1;
        if (arriveChanged || qtyChanged) {
          handledNeedKeys.add(key);
          const oldQty = Math.round(saved.qty);
          const newQty = Math.round(Number(liveNeed.qty) || 0);
          const delta = newQty - oldQty;
          const dateDiff = arriveChanged ? dayjs(liveNeed.arriveBy).diff(dayjs(saved.arriveBy), "day") : 0;
          const shiftDirection: DateShiftDirection | undefined = arriveChanged
            ? dateDiff > 0
              ? "later"
              : dateDiff < 0
                ? "earlier"
                : "changed"
            : undefined;
          updates.push({
            id: `need_changed|mod|${key}|${liveNeed.arriveBy}|${newQty}`,
            category: "need_changed",
            gate: saved.gate,
            prdName: saved.prdName,
            lotNo: INPUT_WIP_LABEL,
            syncTokens: [`NEED:${saved.prdName}`],
            addedLotKeys: [],
            oldText: arriveChanged
              ? `Plan ${formatShortPlanDate(saved.arriveBy)}`
              : `${formatWholeQty(oldQty)} pcs`,
            newText: arriveChanged
              ? `${formatShortPlanDate(liveNeed.arriveBy)} · Due ${formatShortPlanDate(saved.dueDate)}${qtyChanged ? ` (${delta > 0 ? `+${formatWholeQty(delta)}` : formatWholeQty(delta)} pcs)` : ""}`
              : `${formatWholeQty(newQty)} pcs · Plan ${formatShortPlanDate(saved.arriveBy)} · Due ${formatShortPlanDate(saved.dueDate)}`,
            badge: arriveChanged
              ? "Date updated"
              : `${delta > 0 ? `+${formatWholeQty(delta)}` : formatWholeQty(delta)} pcs`,
            badgeTone: "amber",
            actionLabel: "Update",
            // A card the planner moved keeps the planner's date.
            pastDate: arriveChanged && liveNeed.arriveBy < firstDay && saved.plannedDate === saved.arriveBy,
            arriveBy: liveNeed.arriveBy || saved.arriveBy,
            dueDate: saved.dueDate,
            processGroup: liveNeed.processGroup ?? saved.processGroup,
            prdCategory: liveNeed.prdCategory ?? saved.prdCategory,
            sortDate: liveNeed.arriveBy || saved.arriveBy,
            currentPlanDate: saved.arriveBy,
            newPlanDate: liveNeed.arriveBy || saved.arriveBy,
            shiftDirection,
            shiftDays: arriveChanged ? Math.abs(dateDiff) : undefined,
            needChangeKind: arriveChanged ? "date" : "qty",
            oldQty,
            newQty,
          });
        }
      }
    }

    // Newly added Need WIP rows up to lastDay; one whose date has passed is offered on that date, like a new lot.
    for (const [key, liveNeed] of liveNeedsByKey) {
      if (savedActiveNeeds.has(key) || handledNeedKeys.has(key)) continue;
      if (!liveNeed.arriveBy || liveNeed.arriveBy > lastDay) continue;
      updates.push({
        id: `need_changed|new|${key}|${liveNeed.arriveBy}`,
        category: "need_changed",
        gate: liveNeed.gate,
        prdName: liveNeed.prdName,
        lotNo: INPUT_WIP_LABEL,
        syncTokens: [`NEED:${liveNeed.prdName}`],
        addedLotKeys: [],
        oldText: "",
        newText: `Plan ${formatShortPlanDate(liveNeed.arriveBy)} · Due ${formatShortPlanDate(liveNeed.dueDate)} (${formatWholeQty(liveNeed.qty)} pcs)`,
        badge: "New Need",
        badgeTone: "indigo",
        actionLabel: "Update",
        pastDate: liveNeed.arriveBy < firstDay,
        arriveBy: liveNeed.arriveBy,
        dueDate: liveNeed.dueDate,
        processGroup: liveNeed.processGroup ?? null,
        prdCategory: liveNeed.prdCategory ?? null,
        sortDate: liveNeed.arriveBy,
        newPlanDate: liveNeed.arriveBy,
        needChangeKind: "new",
        oldQty: 0,
        newQty: Math.round(Number(liveNeed.qty) || 0),
      });
    }
  }

  // 3. New real lots up to lastDay not already in saved cards or claimed by need_to_lot. A lot whose arrival
  // date has passed is still offered (pastDate): it is added on that date, never moved to today.
  for (const [lgKey, live] of liveLotsByGateLot) {
    if (!live.arriveBy || live.arriveBy > lastDay) continue;
    if (anySavedGateLot.has(lgKey) || claimedNewLots.has(lgKey)) continue;
    updates.push({
      id: `new_lot|${lgKey}|${live.arriveBy}`,
      category: "new_lot",
      gate: live.gate,
      prdName: live.prdName.trim(),
      lotNo: live.lotNo,
      syncTokens: [live.lotNo],
      addedLotKeys: [`${live.gate}|${live.lotNo}|${live.arriveBy}`],
      oldText: "",
      newText: `Plan ${formatShortPlanDate(live.arriveBy)}${live.dueDate ? ` · Due ${formatShortPlanDate(live.dueDate)}` : ""}`,
      badge: "New lot",
      badgeTone: "indigo",
      actionLabel: "Add",
      pastDate: live.arriveBy < firstDay,
      arriveBy: live.arriveBy,
      dueDate: live.dueDate || "",
      processGroup: live.processGroup ?? null,
      prdCategory: live.prdCategory ?? null,
      sortDate: live.arriveBy,
    });
  }

  const catRank = new Map(PLAN_UPDATE_CATEGORY_ORDER.map((cat, idx) => [cat, idx]));
  const shiftRank = (item: PlanUpdateItem): number => {
    if (item.category !== "date_changed") return 0;
    if (item.shiftDirection === "later") return 0;
    if (item.shiftDirection === "earlier") return 1;
    return 2;
  };
  return updates.sort(
    (a, b) =>
      (catRank.get(a.category) ?? 99) - (catRank.get(b.category) ?? 99) ||
      shiftRank(a) - shiftRank(b) ||
      a.sortDate.localeCompare(b.sortDate) ||
      a.gate.localeCompare(b.gate) ||
      a.prdName.localeCompare(b.prdName) ||
      a.lotNo.localeCompare(b.lotNo)
  );
};
