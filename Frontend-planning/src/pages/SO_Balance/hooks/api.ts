import { getApiBaseUrl } from "@/utils/apiConfig";

export const API_BASE_URL = getApiBaseUrl();

// 📋 ตารางแผนผลิต (รับ filter: status, prd_name, startdate, stopdate)
export const SO_BALANCE_TABLE_API = `${API_BASE_URL}/table`;

// 📊 สรุปจำนวนแถว / ยอดที่ต้องผลิต แยกตาม status
export const SO_BALANCE_SUMMARY_API = `${API_BASE_URL}/summary`;

// 🔽 รายชื่อ product สำหรับ dropdown
export const SO_BALANCE_DISTINCT_PRODUCT_API = `${API_BASE_URL}/distinct_product`;

// 🕒 เช็คเวลาอัปเดตล่าสุดของตาราง so_balance สำหรับ Auto Refresh
export const SO_BALANCE_LAST_UPDATED_API = `${API_BASE_URL}/last_updated`;

// 💱 อัตราแลกเปลี่ยนรายเดือน (GET ดึงข้อมูล, POST บันทึกเข้า DB)
export const SO_BALANCE_EXCHANGE_RATE_API = `${API_BASE_URL}/exchange_rate`;

// ⏭️ Skip Stock (OPR): POST บันทึก Skip, PUT แก้เหตุผล, DELETE ยกเลิก (Undo), GET /check, POST /bulk
export const SO_BALANCE_STOCK_SKIP_API = `${API_BASE_URL}/stock_skip`;
export const SO_BALANCE_STOCK_SKIP_CHECK_API = `${SO_BALANCE_STOCK_SKIP_API}/check`;
export const SO_BALANCE_STOCK_SKIP_BULK_API = `${SO_BALANCE_STOCK_SKIP_API}/bulk`;
export const SO_BALANCE_STOCK_SKIP_BULK_UNDO_API = `${SO_BALANCE_STOCK_SKIP_API}/bulk_undo`;

// 📜 ประวัติรอบการคำนวณ SO Balance (History)
export const SO_BALANCE_HISTORY_API = `${API_BASE_URL}/history`;

// ⚡ Server-Sent Events (SSE) Stream สำหรับรับสัญญาณ Real-time เมื่อ Database อัปเดต
export const SO_BALANCE_STREAM_API = `${API_BASE_URL}/stream`;
