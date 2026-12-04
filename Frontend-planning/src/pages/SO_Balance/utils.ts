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
