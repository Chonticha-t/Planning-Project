// "so return" = due date ที่มีแต่ SO Return (so_no ขึ้นต้นด้วย 2Z): ไม่ตัดสต็อก ไม่มี net required
// "skipped"   = due date ของสินค้า OPR ที่ planner กด PO Return (Skip Stock): ไม่ตัดสต็อก ไม่มี net required
// หน้าจอแสดงทั้งสองเป็น "PO Return" แท็ก 2Z / OPR (STATUS_LABEL ใน utils.ts)
export type PlanningStatus = "ready" | "production plan" | "so return" | "skipped";

// "po return" = filter เดียวที่รวม "so return", "skipped" และ due date ที่มี SO ปกติปน 2Z (so_return_bal > 0)
// (backend SO Balance.js)
export type PlanningStatusFilter = "" | PlanningStatus | "po return";

export type ItemUnitFilter = "" | "94" | "95";

export const ITEM_UNIT_OPTIONS: { value: ItemUnitFilter; label: "ALL" | "FPC" | "SMT" }[] = [
  { value: "", label: "ALL" },
  { value: "94", label: "FPC" },
  { value: "95", label: "SMT" },
];

export interface PlanningRow {
  prd_name: string;
  item?: string;
  due_date: string;
  po_bal: number;
  unmovement: number;
  f_g: number;

  net_required_pcs: number;
  rem_unmovement: number;
  rem_fg: number;
  // ยอดเงิน (THB) จาก view v_so_amount — null ถ้าสินค้าไม่มีราคาใน so_price
  wh_fg_amount: number | null;
  output_amount: number | null;
  status: PlanningStatus;
  updated_at: string;
  // revision ล่าสุดของ SO (null ถ้าไม่มีประวัติ)
  source_rev?: number | null;
  // ยอด SO Return (so_no ขึ้นต้นด้วย 2Z) — ไม่รวมใน po_bal และไม่ถูกนำไปคำนวณ
  so_return_bal?: number;
  // true เมื่อวันส่งนี้มียอด SO Return
  is_so_return?: boolean;
  // Skip Stock (OPR) — มีเมื่อ backend พบตาราง planning.so_balance_po_return แล้ว
  stock_skip_set?: boolean;
  stock_skip_reason?: string | null;
  stock_skipped_by?: string | null;
  stock_skipped_by_name?: string | null;
  stock_skipped_at?: string | null;
  // so_balance ยังไม่ได้รันหลังกด Skip หรือ Undo (รอคำนวณ)
  stock_skip_pending?: boolean;
}

export const SORT_OPTIONS: { field: keyof PlanningRow; label: string }[] = [
  { field: "prd_name", label: "Product" },
  { field: "due_date", label: "Due Date" },
  { field: "po_bal", label: "SO Bal" },
  { field: "unmovement", label: "Unmovement" },
  { field: "rem_unmovement", label: "Rem Unmove" },
  { field: "f_g", label: "F/G" },
  { field: "rem_fg", label: "Rem F/G" },
  { field: "net_required_pcs", label: "Net Required" },
  { field: "wh_fg_amount", label: "W/H F/G" },
  { field: "output_amount", label: "Output Amt" },
];

export interface PlanningSummaryRow {
  status: PlanningStatus;
  total_rows: number;
  total_products: number;
  po_bal: number;
  so_return_bal?: number;
  // Due dates with any 2Z quantity: "so return" rows and rows that mix regular SO with 2Z
  so_return_rows?: number;
  net_required_pcs: number;
  wh_fg_amount?: number;
  output_amount?: number;
  updated_at: string;
}

export interface PlanningFilter {
  status: PlanningStatusFilter;
  prd_name: string;
  startdate: string;
  stopdate: string;
  item_prefix: ItemUnitFilter;
}

export interface ApiResponse<T> {
  status: "OK" | "ERROR";
  data: T;
  message: string;
}

export interface SOBalanceRecalcApiMeta {
  last_updated_at: string | null;
  elapsed_sec: number | null;
  interval_sec: number;
}

export interface SOBalanceTableResponse extends ApiResponse<PlanningRow[]> {
  recalc?: SOBalanceRecalcApiMeta;
}

export interface SOBalanceHistoryRow {
  source_update_at: string | null;
  source_rev: number;
  prd_name: string;
  due_date: string;
  so_no: string;
  po_no: string;
  po_bal: number | null;
  is_active?: boolean;
  moved_to_dates?: string[];
  moved_from_dates?: string[];
}
