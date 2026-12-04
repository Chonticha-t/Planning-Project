// "YYYY-MM-DD" (หรือ "YYYY-MM-DD HH:MI:SS") จาก API -> "DD/MM/YYYY" สำหรับแสดงผล
export const toDMY = (value: string | null | undefined) => {
  if (!value) return "";
  const [y, m, d] = value.slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : value;
};

// SO Return = เลข SO ที่ขึ้นต้นด้วย 2Z — ต้องตรงกับกฎใน smartfactory so_balance.py
// (UPPER(TRIM(so_no)) LIKE '2Z%') ซึ่งแยกยอดนี้ไว้ใน so_return_bal; แก้คู่กัน
export const isSoReturn = (soNo: string | null | undefined) =>
  !!soNo && soNo.trim().toUpperCase().startsWith("2Z");

// Skip Stock ใช้ได้เฉพาะสินค้าที่ชื่อขึ้นต้นด้วย OPR — ต้องตรงกับ backend SO Balance.js และ
// smartfactory so_balance.py (UPPER(TRIM(prd_name)) LIKE 'OPR%'); แก้คู่กัน
export const isOprProduct = (prdName: string | null | undefined) =>
  !!prdName && prdName.trim().toUpperCase().startsWith("OPR");

interface StockSkipRowLike {
  prd_name: string;
  po_bal: number;
  status: string;
  stock_skip_set?: boolean;
}

// ปุ่มที่แถวนี้ควรแสดง: "skip" (ยังไม่ Skip และมียอดให้คำนวณ), "undo" (Skip อยู่) หรือ null
// due date ที่มีแต่ SO Return (so_bal 0) ไม่ได้ถูกคำนวณอยู่แล้ว จึงไม่มีอะไรให้ Skip
export const stockSkipAction = (row: StockSkipRowLike): "skip" | "undo" | null => {
  if (!isOprProduct(row.prd_name)) return null;
  if (row.stock_skip_set) return "undo";
  if (row.status === "so return" || !(Number(row.po_bal) > 0)) return null;
  return "skip";
};
