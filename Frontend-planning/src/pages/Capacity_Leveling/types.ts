import type { GateQuantitySummary, PlanningSummaryGateRow } from "../Planning_Summary_Gate/types";
import type { ExtraMachine } from "../Planning_In_Gate/utils/extraLines";

export type ProcessCategory = "ALL" | "EFPC_GEN" | "EFPC_AUTO" | "EFPC_NON" | "SMT";
/** Where one lot is now (GET /lot-status). */
export interface LotStatus {
  inWip: boolean;
  procDisp: string | null;
  /** Null while Summary Gate has no row for the lot, or still shows an earlier process. */
  gate: string | null;
  inGate: boolean;
  /** The gate Summary Gate still shows after the lot moved on in WIP. */
  summaryAt: string | null;
  /** Set while the lot is in WIP but no SO due uses it. */
  notNeeded: { reason: "no_so" | "stock" | "other_lots" | "unknown"; soBal: number | null; stock: number | null } | null;
}
export type CapacityResourceGroup = "EFPC_GEN" | "EFPC_AUTO" | "EFPC_NON" | "SMT";

export type PlanMode = "required" | "planned";
export type BoardGateStateFilter = "ALL" | "in_gate" | "at_process" | "coming" | "need_wip" | "passed";
export type Shift = "day" | "night";
export type SpecialDay = "ot" | "work" | "off";
export type LoadStatus = "green" | "yellow" | "red";
export interface BoardShiftAllocation {
  /** no_load = an actual lot with zero workload: it needs no shift time and never blocks later lots. */
  status: "day" | "night" | "over" | "unassigned" | "no_load" | "none";
  dayMin: number;
  nightMin: number;
  overflowMin: number;
  reason?: string;
  /** LINE_MP_GATES (AT-FIN): the lot's MP group and its line in that group (none when over capacity). */
  mpLine?: { mp: number; no: number | null };
}
/** early = before arrive-by, late = after must-out, order = on or after the next gate's date */
export type MoveWarning = "none" | "early" | "late" | "order";

export interface MoveHistoryEntry {
  id: string;
  kind?: "date" | "reorder";
  fromPosition?: number;
  toPosition?: number;
  /** The gate revision that saved this change (FVAC r3 -> 3); absent on unsaved draft entries. */
  revision?: number;
  fromDate: string; // YYYY-MM-DD
  toDate: string; // YYYY-MM-DD
  changedAt: string;
  changedBy: string;
  note?: string;
}

/** The planner's current note for one lot, shared by all of its gate cards and not tied to a plan version. */
export interface LotNoteEntry {
  note: string;
  /** Sent back on save so the server can reject an edit made over someone else's newer note. */
  revision: number;
  updatedBy: string;
  updatedAt: string;
}

/** A planner note attached to one gate, day, and shift (day / night), saved immediately. */
export interface ShiftNoteEntry {
  note: string;
  /** Sent back on save so the server can reject an edit made over someone else's newer note. */
  revision: number;
  updatedBy: string;
  updatedAt: string;
}

/**
 * How an actual lot's load was derived.
 * runtime = pcs_lot / uph * 60 of the gate's own process (prd_routing_master), other steps add none;
 * a gate process without uph uses uph_wc, borrowed from the nearest earlier step with uph in the same gate and wc.
 * missing_uph / not_in_routing = 0 min counted (alert shown in UI).
 */
export type LoadReason = "runtime" | "missing_uph" | "not_in_routing";

/** One card on the board: a work item at ONE gate. */
export interface LotItem {
  id: string;
  workKey: string;
  gate: string;
  /** Lot number, or "Input WIP" (in Capacity Leveling) for work that has no lot yet */
  label: string;
  product: string;
  item: string | null;
  qty: number | null;
  kind?: "lot" | "need" | "unidentified";
  /** All source allocations represented by this visible card. */
  allocations?: GateArrivalRow[];
  /** Source cards moved together when duplicate arrivals merge on the board. */
  sourceIds?: string[];
  sheets: number | null;
  status: string;
  gateState: string;
  savedGateState?: string | null;
  promotedToInGate?: boolean;
  processGroup: string | null;
  currentGate: string | null;
  currentProc: string | null;
  isHold: boolean;
  passedGate?: boolean;
  dueDate: string;
  arriveBy: string | null;
  mustOut: string;
  /** Original arrival date at this gate; overdue arrivals are never clamped to today. */
  baseDate: string;
  /** Date in the current draft */
  plannedDate: string;
  /** Date in the last saved plan (equals baseDate when the card was never moved) */
  savedDate: string;
  overdue: boolean;
  /** The source arrival changed after the move was saved */
  sourceChanged: boolean;
  prevGate: string | null;
  prevDate: string | null;
  nextGate: string | null;
  nextDate: string | null;
  /** Runtime (minutes/lot) of this gate's own process = pcs_lot / uph * 60. */
  loadMin: number | null;
  leadDays: number | null;
  totalProcInGate?: number | null;
  loadReason?: LoadReason | null;
  /** Gate process runtime in minutes per lot (null when UPH/routing is missing). */
  routeRuntimeMin?: number | null;
  /** True when the product's routing in prd_routing_master includes process TF-2. */
  hasTf2?: boolean;
  /** True when the product's routing in prd_routing_master includes process AT-TF-2. */
  hasAtTf2?: boolean;
  /** Normalized machine type key (e.g. "Q" or "P" on AT-FVAC) from planning.prd_process_resource. */
  mcType?: string | null;
  /** Fixed machine numbers for this product & gate from planning.prd_process_machine. */
  fixedMcNos?: string[] | null;
  standardShiftMin: Record<Shift, number>;
  moveHistory?: MoveHistoryEntry[];
}

export interface ShiftCapacity {
  open: boolean;
  otOn: boolean;
  capacityMin: number | null;
  /** Normal-shift capacity in minutes (excluding OT), when returned by the server. */
  normalCapacityMin?: number | null;
  /** OT capacity in minutes when otOn is true (0 otherwise), when returned by the server. */
  otCapacityMin?: number | null;
  isDefaultMc?: boolean;
  /** Lines/machines (MC, or the Daily MC) this open shift runs with. Absent on a closed shift or an older API. */
  mc?: number;
  /** True when that count is the date's own Daily MC. */
  dailyMc?: boolean;
  /** People per line entered for this shift, when any. */
  manpower?: number | null;
  /** Per-machine-type shift capacity in minutes (e.g. AT-FVAC: { Q, P }) when mc_types is set, for the gate or for a Daily MC. */
  mcTypeCapacityMin?: Record<string, number> | null;
  /** Explicitly chosen machines for this shift (machines_classify.mc_no), when configured without Daily MC override. */
  mcNos?: string[] | null;
  /** Planning In Gate, today only: the share of the shift still to come (capacityMin is already cut to it). */
  timeLeft?: number;
}

export interface CapacityDay {
  off: boolean;
  hasOt: boolean;
  isDefaultMc?: boolean;
  /** null = MC is not configured for an open shift */
  capacityMin: number | null;
  /** Summed per-machine-type day capacity (e.g. AT-FVAC: { Q, P }) across open shifts. */
  mcTypeCapacityMin?: Record<string, number> | null;
  shifts: Record<Shift, ShiftCapacity>;
  /** Machines added or stopped on this date, already counted in the minutes above (capacityChanges.ts). */
  machineChanges?: readonly (ExtraMachine & { text: string })[];
}

export interface GateInfo {
  gate: string;
  group: "FPC" | "SMT";
  standardShiftMin: Record<Shift, number>;
}

export interface GateArrivalRow extends PlanningSummaryGateRow {
  workKey: string;
  /** Original per-SO Summary Gate arrive_by date before consolidating a multi-due physical lot to MIN(arrive_by). */
  original_arrive_by?: string | null;
  saved_gate_state?: string | null;
  saved_current_gate?: string | null;
  saved_proc_disp?: string | null;
  saved_rem_proc_in_gate?: number | null;
  saved_pri?: number | null;
  prev_gate?: string | null;
  prev_arrive_by?: string | null;
  prev_must_out?: string | null;
  next_arrive_by?: string | null;
  next_must_out?: string | null;
  passed_gate?: boolean;
  /** Gate process runtime (minutes/lot) from prd_routing_master; null when UPH or routing is missing. */
  route_runtime_min?: number | null;
  route_pcs_lot?: number | null;
  route_load_reason?: LoadReason | null;
  route_has_tf2?: boolean;
  /** LINE_MP_GATES (AT-FIN): people working the lot at once (prd_process_resource.mp, default 4). */
  route_mp?: number | null;
  route_has_at_tf2?: boolean;
  /** Normalized machine type key (e.g. "Q" or "P" on AT-FVAC) from planning.prd_process_resource. */
  route_mc_type?: string | null;
  /** Fixed machine numbers for this product & gate from planning.prd_process_machine. */
  fixed_mc_nos?: string[] | null;
}

/** How a gate revision was saved. */
export type GateSaveMode = "normal" | "sync" | "reset" | "restore";

/** One save of one gate (FVAC r3): each gate is saved on its own; its newest revision is its plan. */
export interface GateRevisionInfo {
  gate: string;
  revision: number;
  saveMode: GateSaveMode;
  /** For saveMode "restore": the older revision that was copied. */
  restoredFrom: number | null;
  /** The revision whose baseline rows (Summary Gate rows) this revision uses; equals revision after a first save, Update Lots or Reset. */
  baselineRevision: number;
  note: string | null;
  savedBy: string;
  savedByName: string;
  savedAt: string;
  cardCount: number;
  movedCount: number;
  hasSnapshot: boolean;
  /** Last date visible in Planning In Gate for this gate (YYYY-MM-DD), or null for all dates. */
  releasedThroughDate?: string | null;
}

export interface BoardCardOrderGroup {
  gate: string;
  date: string;
  cardIds: string[];
  /** Cards explicitly placed in Night Shift on this gate/date (subset of cardIds). */
  nightCardIds?: string[];
}

export interface GateHistoryRevision extends GateRevisionInfo {
  isCurrent: boolean;
}

export interface GateHistoryPage {
  gate: string;
  revisions: GateHistoryRevision[];
  nextBefore: number | null;
}

/** One revision of one gate with that gate's board as it was saved. */
export interface GateRevisionDetail {
  revision: GateHistoryRevision;
  snapshot: LevelingData | null;
  moves: OrphanMove[];
  boardCardOrder: BoardCardOrderGroup[];
}

/** Every gate's current plan on one live board (Planning In Gate). */
export interface CurrentPlanDetail {
  /** Names this plan and its capacity (GET /current/version); missing from an older backend. */
  version?: string;
  revisions: GateRevisionInfo[];
  snapshot: LevelingData;
  moves: OrphanMove[];
  boardCardOrder: BoardCardOrderGroup[];
}

export interface OrphanMove {
  workKey: string;
  gate: string;
  prdName: string | null;
  lotNo: string | null;
  dueDate: string | null;
  originalDate: string;
  plannedDate: string;
}

export interface ExcludedNeedWipItem {
  gate: string;
  prdName: string;
  dueDate: string;
  arriveBy: string | null;
  qty: number | null;
  excludedBy: string;
  excludedByName: string;
  excludedAt: string;
}

export interface LevelingData {
  today: string;
  /** `shifts` is tbl_date's own result per shift (absent in revisions saved before it was sent). */
  days: { date: string; isWorking: boolean; shifts?: Record<Shift, boolean> }[];
  calendarDays: { date: string; isWorking: boolean }[];
  gates: GateInfo[];
  capacity: Record<string, Record<string, CapacityDay>>;
  /** Daily capacity before OT (excludes default OT and Special-Day OT overrides). */
  requiredCapacity?: Record<string, Record<string, CapacityDay>>;
  /** Per-machine-group daily capacity (FPC-GEN, FPC-AUTO, SMT). */
  capacityByGroup?: Record<CapacityResourceGroup, Record<string, Record<string, CapacityDay>>>;
  /** Per-machine-group daily capacity before OT. */
  requiredCapacityByGroup?: Record<CapacityResourceGroup, Record<string, Record<string, CapacityDay>>>;
  cards: ApiCard[];
  arrivalRows: GateArrivalRow[];
  undatedArrivalCount: number;
  loadBasis: "summary_gate_arrivals_v1";
  orphanMoves: OrphanMove[];
  undatedCount: number;
  duplicateWorkCount: number;
  calculationMethod: string;
  legacyPlanAvailable: boolean;
  /** The newest revision of every saved gate; a gate without one follows Summary Gate live. */
  revisions: GateRevisionInfo[];
  boardCardOrder?: BoardCardOrderGroup[];
  /** Need WIP (Input WIP) items explicitly excluded from gate boards by planners. */
  excludedNeedWips?: ExcludedNeedWipItem[];
  /** Live PENDING lots from planning.wip_in_process keyed by lotNo -> pending_reason (or null). */
  pendingLots?: Readonly<Record<string, string | null>>;
}

/** Card as returned by the API before it is adapted for the board. */
export interface ApiCard extends Omit<LotItem, "label" | "product" | "savedDate"> {
  prdName: string;
  lotNo: string | null;
  moved: boolean;
}

export interface GateMcTypeCell {
  loadMin: number;
  capacityMin: number | null;
  pct: number | null;
  lotCount: number;
}

export interface GateCell {
  loadMin: number;
  capacityMin: number | null;
  /** 0 when capacity is not configured; check `configured` before reading. On a gate with machine
   *  types (AT-FVAC) it is the fullest type's %, never below the gate's overall % (totalPct). */
  pct: number;
  /** AT-FIN with its people entered: `pct` is the people its lines need ÷ the people there (withMpPlan). */
  byPeople?: true;
  /** A gate with machine types only: load ÷ the capacity of every machine, all types together. */
  totalPct?: number;
  configured: boolean;
  off: boolean;
  hasOt: boolean;
  isDefaultMc?: boolean;
  previewPct?: number; // while dragging
  lotCount: number;
  needCount: number;
  unidentifiedCount: number;
  totalPcs: number | null;
  totalSheets: number | null;
  quantities?: GateQuantitySummary;
  /** Actual arrivals with missing normal shift minutes. */
  missingPlanning: number;
  shiftLoadMin: Record<Shift, number>;
  /** Per-machine-type load & capacity breakdown for gates in MC_TYPE_GATES (e.g. AT-FVAC: Q, P). */
  mcTypeBreakdown?: Record<string, GateMcTypeCell>;
  /** Preview per-machine-type breakdown while dragging cards. */
  previewMcTypeBreakdown?: Record<string, GateMcTypeCell>;
  /** Actual lots on a typed gate whose product has no mc_type in prd_process_resource. */
  unassignedMcType?: { loadMin: number; lotCount: number };
  /** Machines added or stopped on this date (CapacityDay.machineChanges). */
  machineChanges?: readonly (ExtraMachine & { text: string })[];
}

export interface DayGateLoad {
  date: string; // YYYY-MM-DD
  dayLabel: string; // "Mon", "Tue", etc.
  displayDate: string; // "03/11"
  isToday: boolean;
  /** Every leveled gate is closed on this date */
  isOff: boolean;
  gates: Record<string, GateCell>;
  gateStatusDots: Record<string, LoadStatus | "off" | "unset">;
}

/** What the Save dialog checks on one gate. */
export interface GatePlanCheck {
  /** Lots moved from their Summary Gate date */
  moved: number;
  /** Moved lots that would finish late or after the next gate's date */
  late: number;
  /** Days above 100%, or with work and no capacity ("03/11") */
  overloadedDays: string[];
}

export interface LevelingKpiData {
  overloadCells: number;
  overloadCellsRequired: number;
  overloadDetail: string;
  lateCards: number;
  /** Late cards that the planner moved; cards that were already overdue are not included */
  movedLateCards: number;
  orderCards: number;
  lateDetail: string;
  movedCount: number;
  totalCount: number;
  movedEarlier: number;
  movedLater: number;
  missingPlanningCards: number;
  unsetCapacityGates: string[];
}

export interface ShiftConfig {
  enabled: boolean;
  mcLines: number | null;
  /** MC per machine type for a gate in utils/mcTypes.ts (AT-FVAC: Q, P); mcLines is their sum. */
  mcTypes?: Record<string, number | null> | null;
  /** Machines chosen for this shift (machines_classify.mc_no), at most mcLines; see utils/mcNos.ts. */
  mcNos?: string[] | null;
  manpower: number | null;
  minPerShift: number;
  otEnabled: boolean;
  otMinutes: number;
  break1: boolean;
  break1Min: number;
  break2: boolean;
  break2Min: number;
  lunch: boolean;
  lunchMin: number;
  efficiency: number;
  specialDays: Record<string, SpecialDay>;
  /** Optional per-date MC overrides (whole number >= 0); absent dates inherit mcLines. */
  specialMc?: Record<string, number>;
  /** The per-date MC per machine type on a gate in utils/mcTypes.ts; specialMc is their sum. */
  specialMcTypes?: Record<string, Record<string, number | null>>;
}

export interface GateShiftConfig {
  gate: string;
  group: "FPC" | "SMT";
  shifts: Record<Shift, ShiftConfig>;
}
