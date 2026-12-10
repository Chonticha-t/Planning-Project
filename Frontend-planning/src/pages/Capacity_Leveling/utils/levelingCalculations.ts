import dayjs from "dayjs";
import { mergeMoveHistory } from "./moveHistory.ts";
import { buildGateGroupMap, isGateNeedWip, matchesGateCategory, summarizeGateQuantities } from "../../Planning_Summary_Gate/gateUnits.ts";
import type {
  ApiCard,
  DayGateLoad,
  GateCell,
  GateArrivalRow,
  LevelingData,
  LevelingKpiData,
  LoadStatus,
  LotItem,
  MoveWarning,
  ProcessCategory,
  Shift,
  ShiftConfig,
} from "../types";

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

export const matchesCategory = (
  lot: Pick<LotItem, "gate" | "processGroup">,
  category: ProcessCategory,
  gates?: LevelingData["gates"],
) => matchesGateCategory(lot.gate, lot.processGroup, category, buildGateGroupMap(gates));

export const isMoved = (lot: LotItem) => lot.plannedDate !== lot.baseDate;

/** Reset every allocation to its source arrival while retaining the last saved date for comparison. */
export const requiredLots = (cards: ApiCard[]): LotItem[] => cards.map((card) => ({
  ...toLotItem(card), plannedDate: card.baseDate,
}));

const siblingKey = (workKey: string, gate: string) => `${workKey}|${gate}`;

/**
 * Match sibling gate allocations of the same work item.
 * Real lots have independent per-gate pri values in Summary Gate (e.g. FVAC vs FADL vs FIN),
 * so only Need WIP / unidentified rows include pri in the sibling key.
 */
const routeKey = (row: GateArrivalRow, gate: string) => {
  const lot = row.lot_no?.trim() ?? "";
  const isRealLot = Boolean(lot) && row.gate_state !== "need_wip" && lot.toUpperCase() !== "NEED WIP";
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
 * counted once per distinct physical lot_no, plus Need WIP scaled by (qty / pcs_lot).
 */
const totalBucketRuntimeMin = (rows: GateArrivalRow[], cards: Map<string, LotItem>): number => {
  const lots = new Map<string, number>();
  const needs = new Map<string, number>();
  for (const row of rows) {
    if (isPassedRow(row)) continue;
    const card = cards.get(siblingKey(row.workKey, row.gate_name));
    const rowRt = typeof row.route_runtime_min === "number" && Number.isFinite(row.route_runtime_min) && row.route_runtime_min > 0
      ? row.route_runtime_min
      : null;
    const cardRt = typeof card?.loadMin === "number" && Number.isFinite(card.loadMin) && card.loadMin > 0
      ? card.loadMin
      : null;
    const runtimeMin = rowRt ?? cardRt ?? 0;

    if (isGateNeedWip(row)) {
      const needKey = row.workKey || JSON.stringify([row.prd_name, row.item, row.due_date, row.pri]);
      const prev = needs.get(needKey) ?? 0;
      if (runtimeMin > prev || !needs.has(needKey)) needs.set(needKey, Math.max(prev, runtimeMin));
      continue;
    }

    const lotNo = row.lot_no?.trim() ?? "";
    if (!lotNo) continue;
    const prev = lots.get(lotNo) ?? 0;
    if (runtimeMin > prev || !lots.has(lotNo)) lots.set(lotNo, Math.max(prev, runtimeMin));
  }
  let total = 0;
  for (const mins of lots.values()) total += mins;
  for (const mins of needs.values()) total += mins;
  return round2(total);
};

/** Why a lot or Need WIP card adds no load, or null when its load is counted normally. */
export const zeroLoadReason = (lot: Pick<LotItem, "kind" | "label" | "gateState" | "loadReason">) =>
  (lotKind(lot as LotItem) === "lot" || lotKind(lot as LotItem) === "need") &&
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

const emptyCell = (capacity: LevelingData["capacity"][string][string] | undefined): GateCell => ({
  loadMin: 0,
  capacityMin: capacity ? capacity.capacityMin : null,
  pct: 0,
  configured: Boolean(capacity) && capacity!.capacityMin !== null,
  off: !capacity || capacity.off,
  hasOt: Boolean(capacity?.hasOt),
  isDefaultMc: Boolean(capacity?.isDefaultMc),
  lotCount: 0,
  needCount: 0,
  unidentifiedCount: 0,
  totalPcs: 0,
  totalSheets: 0,
  missingPlanning: 0,
  shiftLoadMin: { day: 0, night: 0 },
});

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

/** Planned dates are arrival dates in the arrival-plan version. */
export const plannedArrivalDate = (
  arrival: string | null | undefined,
  lot?: Pick<LotItem, "plannedDate" | "baseDate">,
  useBaseDates = false
): string | null => {
  if (!arrival || !/^\d{4}-\d{2}-\d{2}$/.test(arrival) || !dayjs(arrival).isValid() || dayjs(arrival).format("YYYY-MM-DD") !== arrival) return null;
  const date = !useBaseDates && lot ? lot.plannedDate : arrival;
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) && dayjs(date).isValid() && dayjs(date).format("YYYY-MM-DD") === date ? date : null;
};

/** Format a saved plan timestamp as "30 Nov · 08:30" (with clean fallback when timestamp is absent). */
export const formatPlanLabel = (savedAt?: string | null, fallbackVersion?: number): string => {
  if (savedAt) {
    const parsed = dayjs(savedAt);
    if (parsed.isValid()) return parsed.format("DD MMM · HH:mm");
  }
  return fallbackVersion ? `Plan #${fallbackVersion}` : "Not saved";
};

export const lotKind = (lot: LotItem) => lot.kind ?? (lot.gateState === "need_wip" || lot.label.trim().toUpperCase() === "NEED WIP" ? "need" : "lot");
export const boardCounts = (lots: LotItem[]) => ({
  lots: lots.filter((lot) => lotKind(lot) === "lot").length,
  need: lots.filter((lot) => lotKind(lot) === "need").length,
  unidentified: lots.filter((lot) => lotKind(lot) === "unidentified").length,
});
export const boardCountLabel = (lots: LotItem[]) => {
  const counts = boardCounts(lots);
  return `${counts.lots} lots / ${counts.need} need${counts.unidentified ? ` / ${counts.unidentified} no ID` : ""}`;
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

/** One visible card per physical lot/gate/planned arrival; retain every allocation. */
export const buildBoardLots = (data: LevelingData, lots: LotItem[], category: ProcessCategory = "ALL"): LotItem[] => {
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
  return [...buckets].map(([id, { rows, members, date }]) => {
    const sources = [...members.values()];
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
      loadMin: summary.total.lot || summary.needCount ? representative.loadMin : 0,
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
      mustOut: deadlines[0] || "", leadDays: durations.every((value) => value && value > 0) ? Math.max(...durations as number[]) : null,
      ...(totalProcInGate !== undefined ? { totalProcInGate } : {}),
    };
    return { lot, priority, groupRank };
  }).sort((a, b) => a.lot.plannedDate.localeCompare(b.lot.plannedDate)
    || a.groupRank - b.groupRank
    || compareBoardPriority(a.priority, b.priority)
    || Number(lotKind(a.lot) !== "lot") - Number(lotKind(b.lot) !== "lot")
    || a.lot.label.localeCompare(b.lot.label)
    || a.lot.id.localeCompare(b.lot.id))
    .map(({ lot }) => lot);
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
    for (const { gate } of data.gates) gates[gate] = emptyCell(capacityByGate[gate]?.[day.date]);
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
    fillCellLoad(byDate.get(date)!.gates[gate], rows, cards, standardByGate);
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
  standardByGate: ReturnType<typeof standardShiftByGate>
) => {
  const summary = summarizeGateQuantities(rows);
  cell.quantities = summary;
  cell.lotCount = summary.total.lot;
  cell.needCount = summary.needCount;
  cell.unidentifiedCount = summary.unidentifiedCount;
  cell.totalPcs = summary.total.piece;
  cell.totalSheets = summary.total.sheet;
  const standard = standardByGate.get(rows[0].gate_name);
  const totalMin = totalBucketRuntimeMin(rows, cards);
  const totalShift = standard && Number.isFinite(standard.day) && Number.isFinite(standard.night) && standard.day + standard.night > 0
    ? standard.day + standard.night
    : 0;
  const dayShare = totalShift > 0 ? standard!.day / totalShift : 0.5;
  cell.loadMin = totalMin;
  cell.shiftLoadMin = { day: round2(totalMin * dayShare), night: round2(totalMin * (1 - dayShare)) };
};

/** Sets the cell % and returns its status dot. */
const finishCell = (cell: GateCell): DayGateLoad["gateStatusDots"][string] => {
  if (cell.configured && cell.capacityMin! > 0) {
    cell.pct = Math.round((cell.loadMin / cell.capacityMin!) * 100);
  }
  return cell.off ? "off" : !cell.configured || cell.missingPlanning > 0 ? "unset"
    : cell.capacityMin === 0 && cell.loadMin > 0 ? "red" : loadStatus(cell.pct);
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
    const cell = emptyCell(capacityByGate[gate]?.[date]);
    // Lead days are unchanged by a move, so the current cards give the same lot-days.
    if (rows.length) fillCellLoad(cell, rows, source.cards, standardByGate);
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

/** Load % of a cell, or null when it is off or MC is not configured. */
export const cellPct = (cell: GateCell | undefined, preview = false): number | null => {
  if (!cell || cell.off || !cell.configured || cell.capacityMin === 0 || cell.missingPlanning > 0) return null;
  return preview && cell.previewPct !== undefined ? cell.previewPct : cell.pct;
};

/** Marks the cells whose % would change if the given cards moved to the target date. */
export const computeMovePreview = (
  data: LevelingData,
  currentGrid: DayGateLoad[],
  allLots: LotItem[],
  movingLots: LotItem[],
  targetDate: string,
  category: ProcessCategory = "ALL"
) => {
  const movingIds = new Set(movingLots.flatMap((lot) => lot.sourceIds || [lot.id]));
  const projected = projectGrid(data, currentGrid, allLots, movingIds, targetDate, category);
  const projectedByDate = new Map(projected.map((day) => [day.date, day]));
  const previewGrid = currentGrid.map((day) => ({
    ...day,
    gates: Object.fromEntries(
      Object.entries(day.gates).map(([gate, cell]) => {
        const next = projectedByDate.get(day.date)?.gates[gate] ?? cell;
        return [gate, { ...next, pct: cell.pct, previewPct: next.pct !== cell.pct ? next.pct : undefined }];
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

export const calculateKpis = (
  grid: DayGateLoad[],
  requiredGrid: DayGateLoad[],
  lots: LotItem[],
  data?: LevelingData,
  options?: {
    category?: ProcessCategory;
    visibleGates?: readonly Pick<LevelingData["gates"][number], "gate">[];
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
          (!allowedGates || allowedGates.has(gate)) &&
          cell.configured &&
          (cell.pct > 100 || (cell.capacityMin === 0 && cell.loadMin > 0))
        )
        .map(([gate]) => `${gate} · ${day.displayDate}`)
    );
  const red = overloaded(grid);
  const planned = plannedDateIndex(lots, data);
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

/** A fixed 10 minutes off every shift, Day and Night, on top of its breaks. Not a setting.
 *  Backend capacityLeveling.js has the same rule. */
export const SHIFT_FIXED_MIN: Readonly<Record<Shift, number>> = Object.freeze({ day: 10, night: 10 });

/** Minutes one machine can run in the shift: regular - enabled breaks - fixed minutes (+ OT when open). */
export const shiftMinutesPerMachine = (cfg: ShiftConfig, code: Shift, otOn = cfg.otEnabled) => {
  const breaks =
    (cfg.break1 ? cfg.break1Min : 0) +
    (cfg.break2 ? cfg.break2Min : 0) +
    (cfg.lunch ? cfg.lunchMin : 0);
  return Math.max(0, cfg.minPerShift - breaks - SHIFT_FIXED_MIN[code] + (otOn ? cfg.otMinutes : 0));
};

/** Gates whose capacity also counts manpower: MC × manpower × minutes × efficiency (FPC-GEN FADL).
 *  A shift with no manpower entered uses MC alone. Backend capacityLeveling.js has the same list. */
export const MANPOWER_GATES: ReadonlySet<string> = new Set(["FADL"]);

/** What a shift's MC is multiplied by: its manpower on a gate in MANPOWER_GATES, else 1. */
export const manpowerFactor = (gate: string, cfg: ShiftConfig) =>
  MANPOWER_GATES.has(gate) && cfg.manpower !== null && cfg.manpower !== undefined ? cfg.manpower : 1;

/** Shift capacity in minutes; defaults to 1 MC while MC is not entered, 0 when the shift is off. */
export const shiftCapacityMin = (
  cfg: ShiftConfig,
  code: Shift,
  gate: string,
  otOn = cfg.otEnabled,
  mcOverride?: number | null
): number | null => {
  if (!cfg.enabled) return 0;
  const mc = mcOverride !== undefined && mcOverride !== null ? mcOverride : (cfg.mcLines ?? 1);
  return round2(mc * manpowerFactor(gate, cfg) * cfg.efficiency * shiftMinutesPerMachine(cfg, code, otOn));
};

export const formatMinutes = (value: number | null) =>
  value === null ? "Set MC" : `${Math.round(value).toLocaleString()} min`;

export type PendingLotChangeType = "new_lot" | "date_changed";
export type DateShiftDirection = "earlier" | "later" | "changed";

export interface SourceLotInput {
  key: string;
  gate: string;
  lotNo: string;
  prdName: string;
  dueDate: string;
  processGroup: string | null;
  prdCategory: string | null;
  arriveBy: string;
  gateState: string | null;
}

export interface ClassifiedPendingLot extends SourceLotInput {
  changeType: PendingLotChangeType;
  oldArriveBy: string | null;
  shiftDirection: DateShiftDirection | null;
}

/**
 * Compares live Summary Gate arrivals against currently loaded plan cards inside [firstDay, lastDay]
 * and classifies each missing arrival per gate: a lot with no card at that gate is new there
 * ("new_lot"), even when other gates show it (a gate that was never saved follows Summary Gate, so
 * it always shows new lots); a lot whose card at that gate has another date shifted ("date_changed"
 * with earlier/later direction).
 */
export const classifyPendingSourceLots = (
  cards: ReadonlyArray<Pick<ApiCard, "kind" | "passedGate" | "gate" | "lotNo" | "baseDate">>,
  sourceLots: ReadonlyArray<SourceLotInput>,
  firstDay: string,
  lastDay: string
): ClassifiedPendingLot[] => {
  const exactKeys = new Set<string>();
  const oldDatesByLotGate = new Map<string, string[]>();

  for (const card of cards) {
    if (card.kind !== "lot" || card.passedGate) continue;
    const lotNo = card.lotNo?.trim();
    if (!lotNo) continue;
    exactKeys.add(`${card.gate}|${lotNo}|${card.baseDate}`);
    const lgKey = `${card.gate}|${lotNo}`;
    const list = oldDatesByLotGate.get(lgKey);
    if (list) {
      if (!list.includes(card.baseDate)) list.push(card.baseDate);
    } else {
      oldDatesByLotGate.set(lgKey, [card.baseDate]);
    }
  }
  for (const dates of oldDatesByLotGate.values()) dates.sort();

  const result: ClassifiedPendingLot[] = [];
  for (const item of sourceLots) {
    const lotNo = item.lotNo.trim();
    if (!lotNo) continue;
    if (item.arriveBy < firstDay || item.arriveBy > lastDay) continue;
    const normalizedKey = `${item.gate}|${lotNo}|${item.arriveBy}`;
    if (exactKeys.has(normalizedKey)) continue;

    const oldDates = oldDatesByLotGate.get(`${item.gate}|${lotNo}`);
    if (!oldDates || oldDates.length === 0) {
      result.push({
        ...item,
        lotNo,
        key: normalizedKey,
        changeType: "new_lot",
        oldArriveBy: null,
        shiftDirection: null,
      });
    } else {
      const oldArriveBy = oldDates[0];
      const shiftDirection: DateShiftDirection =
        oldArriveBy && item.arriveBy < oldArriveBy
          ? "earlier"
          : oldArriveBy && item.arriveBy > oldArriveBy
            ? "later"
            : "changed";
      result.push({
        ...item,
        lotNo,
        key: normalizedKey,
        changeType: "date_changed",
        oldArriveBy,
        shiftDirection,
      });
    }
  }
  return result;
};
