import type { OverviewProduct, UnitFilter } from "../types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const parts = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d };
};

// "|| 0" turns -0 into 0 so an empty PO balance never shows as "-0".
export const formatQty = (value: number) =>
  (Math.round(value) || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });

/** "2026-11-23" -> "23-Nov" (column headers). */
export const dayLabel = (iso: string) => {
  const { m, d } = parts(iso);
  return `${String(d).padStart(2, "0")}-${MONTHS[m - 1]}`;
};

/** "2026-12-06" -> "6 Dec". */
export const shortDate = (iso: string) => {
  const { m, d } = parts(iso);
  return `${d} ${MONTHS[m - 1]}`;
};

/** "2026-11-23 08:30:12" -> "08:30" when it is today, else "22/11 08:30". */
export const updatedLabel = (updatedAt: string | null | undefined, today: string | undefined) => {
  if (!updatedAt) return "--:--";
  const date = updatedAt.slice(0, 10);
  const time = updatedAt.slice(11, 16);
  if (date === today) return time;
  const { m, d } = parts(date);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")} ${time}`;
};

/** "2026-11-23", "2026-12-06" -> "23 Nov – 6 Dec 2026". */
export const rangeLabel = (start: string, end: string) => {
  const a = parts(start);
  const b = parts(end);
  const left = a.y === b.y ? `${a.d} ${MONTHS[a.m - 1]}` : `${a.d} ${MONTHS[a.m - 1]} ${a.y}`;
  return `${left} – ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
};

export const addDays = (iso: string, days: number) => {
  const { y, m, d } = parts(iso);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export const localToday = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

export const isShort = (p: OverviewProduct) => p.first_short >= 0;

export const filterByUnit = (products: OverviewProduct[], unit: UnitFilter) =>
  unit === "ALL" ? products : products.filter((p) => p.type === unit);

export const filterProducts = (products: OverviewProduct[], search: string) => {
  const q = search.trim().toLowerCase();
  return q ? products.filter((p) => p.prd_name.toLowerCase().includes(q)) : products;
};

export interface OverviewKpi {
  products: number;
  po: number;
  fgStock: number;
  enough: number;
  short: number;
  shortPcs: number;
}

export const computeKpi = (products: OverviewProduct[]): OverviewKpi => {
  const kpi: OverviewKpi = {
    products: products.length, po: 0, fgStock: 0, enough: 0, short: 0, shortPcs: 0,
  };
  for (const p of products) {
    kpi.po += p.po_cum[p.po_cum.length - 1] ?? 0;
    kpi.fgStock += p.fg_stock;
    if (isShort(p)) {
      kpi.short += 1;
      kpi.shortPcs += Math.max(0, -p.end_bl);
    } else {
      kpi.enough += 1;
    }
  }
  return kpi;
};
