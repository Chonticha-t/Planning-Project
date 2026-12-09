export interface GateRouteStepNode {
  gateRaw: string;
  gateLabel: string;
  dateFull: string;
  leadDays: number | null;
  isCurrentGate: boolean;
  isSelectedGate: boolean;
}

export interface PlanningSummaryGateRow {
  pri: number;
  prd_name: string;
  item?: string | null;
  po_no?: string | null;
  due_date: string;
  status: string;
  lot_no?: string | null;
  qty?: number | null;
  sheet_per_lot?: number | null;
  pcs_per_lot?: number | null;
  pcs_per_sheet?: number | null;
  allocated_qty?: number | null;
  net_required_pcs?: number | null;
  cal_net_required?: number | null;
  net_wip_qty?: number | null;
  rem_wip_qty?: number | null;
  prd_category?: string | null;
  process_group?: string | null;
  routing_case?: string | null;
  first_gate?: string | null;
  current_gate?: string | null;
  proc_disp?: string | null;
  seq?: number | null;
  step_in_gate?: number | null;
  total_proc_in_gate?: number | null;
  rem_proc_in_gate?: number | null;
  scan_in?: string | null;
  lot_status?: string | null;
  lot_problem?: string | null;
  pending_reason?: string | null;
  gate_name: string;
  gate_order: number;
  next_gate: string;
  lead_days: number;
  gate_state: "in_gate" | "coming" | "need_wip" | string;
  start_by?: string | null;
  arrive_by?: string | null;
  must_out: string;
  start_by_no_skip?: string | null;
  arrive_by_no_skip?: string | null;
  must_out_no_skip?: string | null;
  skipped_holidays?: string[] | null;
  is_coming_3d?: boolean | null;
  must_out_today?: boolean | null;
  is_hold?: boolean | null;
  is_late?: boolean | null;
  on_time?: boolean | null;
  today_action?: string | null;
  updated_at?: string | null;
  route_steps?: GateRouteStepNode[];
}

export interface GateKpiSummary {
  gate_name: string;
  gate_order: number;
  in_gate_count: number;
  in_gate_qty: number;
  coming_3d_count: number;
  need_wip_count: number;
  must_out_today_count: number;
  on_schedule_today_count?: number;
  hold_count: number;
  late_count: number;
}

export interface GateFlowSummary extends Omit<GateKpiSummary, "coming_3d_count"> {
  coming_count: number;
  quantities: GateQuantitySummary;
}

export type GateUnit = "piece" | "sheet" | "lot";
export type GateUnitMode = "all" | GateUnit;
export interface GateUnitValues {
  piece: number | null;
  sheet: number | null;
  lot: number;
}
export interface GateQuantitySummary {
  total: GateUnitValues;
  in_gate: GateUnitValues;
  coming: GateUnitValues;
  need_wip: GateUnitValues;
  other: GateUnitValues;
  needCount: number;
  unidentifiedCount: number;
}

export type ProcessGroupFilter = "ALL" | "EFPC_GEN" | "EFPC_AUTO" | "EFPC_NON" | "SMT";
export type PlanWindow = "2w" | "1m";
export type GateStatusFilter = "all" | "in_gate" | "coming" | "need_wip";
export type LotStatusFilter = "ALL" | "WIP" | "PENDING";

export interface GateFilterState {
  category: ProcessGroupFilter;
  planWindow: PlanWindow;
  skipHolidays: boolean;
  selectedProduct?: string;
  search: string;
  selectedGate: string;
  selectedDate: string | null;
  actionTab: "all" | "today" | "in_gate" | "need_wip";
}

export interface MatrixDayCell {
  dateStr: string;
  dayName: string;
  dateDisplay: string;
  isToday: boolean;
  isHoliday: boolean;
  isLate: boolean;
  lotsCount: number;
  needCount: number;
  inGateCount: number;
  comingCount: number;
  quantities: GateQuantitySummary;
}

export interface MatrixGateRow {
  gate_name: string;
  gate_order: number;
  lateCell: MatrixDayCell;
  todayCell: MatrixDayCell;
  days: MatrixDayCell[];
}

export interface GateDailyChartData {
  dateLabel: string;
  fullDate: string;
  in_gate: number | null;
  coming: number | null;
  need_wip: number | null;
  other: number | null;
  total: number | null;
  needCount: number;
  isHoliday: boolean;
  isLate?: boolean;
  isToday?: boolean;
}

export interface GateViewPayload {
  hasData: boolean;
  todayStr: string;
  availableGates: string[];
  selectedGate: string;
  availableProducts: string[];
  availableCurrentProcesses: string[];
  calendarDays: {
    dateStr: string;
    dayName: string;
    dateDisplay: string;
    isToday: boolean;
    isHoliday: boolean;
  }[];
  gateFlowList: GateFlowSummary[];
  matrixRows: MatrixGateRow[];
  chartDataByUnit: Record<GateUnit, GateDailyChartData[]>;
  tableStats: {
    quantities: GateQuantitySummary;
    inGateLots: number;
    comingLots: number;
    needWipLots: number;
    totalLots: number;
    totalPcs: number | null;
  };
  rows: PlanningSummaryGateRow[];
  totalRows: number;
  totalPages: number;
  page: number;
  pageSize: number;
}

