import type { PlanningStatus } from "../types.ts";

// "YYYY-MM-DD" (หรือ "YYYY-MM-DD HH:MI:SS") จาก API -> "DD/MM/YYYY" สำหรับแสดงผล
export const toDMY = (value: string | null | undefined) => {
  if (!value) return "";
  const [y, m, d] = value.slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : value;
};

export const localTodayISO = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

// SO Return = เลข SO ที่ขึ้นต้นด้วย 2Z — ต้องตรงกับกฎใน smartfactory so_balance.py
// (UPPER(TRIM(so_no)) LIKE '2Z%') ซึ่งแยกยอดนี้ไว้ใน so_return_bal; แก้คู่กัน
export const isSoReturn = (soNo: string | null | undefined) =>
  !!soNo && soNo.trim().toUpperCase().startsWith("2Z");

// Skip Stock (หน้าจอเรียก "PO Return" แท็ก OPR) ใช้ได้เฉพาะสินค้าที่ชื่อขึ้นต้นด้วย OPR — ต้องตรงกับ
// backend SO Balance.js และ smartfactory so_balance.py (UPPER(TRIM(prd_name)) LIKE 'OPR%'); แก้คู่กัน
export const isOprProduct = (prdName: string | null | undefined) =>
  !!prdName && prdName.trim().toUpperCase().startsWith("OPR");

// What the page shows for each so_balance status. A due date with only 2Z lines ("so return") and an
// OPR due date a planner marked through the stock_skip routes ("skipped") are both "PO Return"; the
// tag says which. The status filter "po return" covers both, plus due dates that mix regular SO with 2Z
// lines (backend SO Balance.js).
export const STATUS_LABEL: Record<PlanningStatus, { label: string; tag?: string }> = {
  ready: { label: "Ready" },
  "production plan": { label: "Production Plan" },
  "so return": { label: "PO Return", tag: "2Z" },
  skipped: { label: "PO Return", tag: "OPR" },
};

/** One-line status text, e.g. "PO Return (OPR)"; an unknown status is returned as it is. */
export const statusText = (status: string) => {
  if (!Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)) return status;
  const entry = STATUS_LABEL[status as PlanningStatus];
  return entry.tag ? `${entry.label} (${entry.tag})` : entry.label;
};

export type StockSkipState = "none" | "skipped" | "pending_skip" | "pending_undo";

export interface StockSkipRowLike {
  prd_name: string;
  due_date?: string;
  po_bal: number;
  net_required_pcs?: number;
  status: string;
  stock_skip_set?: boolean;
  stock_skip_pending?: boolean;
}

export const getStockSkipState = (row: Pick<StockSkipRowLike, "status" | "stock_skip_set" | "stock_skip_pending">): StockSkipState => {
  if (row.stock_skip_pending) {
    return row.stock_skip_set ? "pending_skip" : "pending_undo";
  }
  if (row.status === "skipped") return "skipped";
  return "none";
};

export const isSkipPastDue = (
  row: StockSkipRowLike,
  today = localTodayISO(),
): boolean => {
  if (!isOprProduct(row.prd_name)) return false;
  if (row.stock_skip_set) return false;
  if (row.status === "so return" || !(Number(row.po_bal) > 0)) return false;
  const due = row.due_date?.slice(0, 10);
  return Boolean(due && due < today);
};

// ปุ่มที่แถวนี้ควรแสดง: "skip" (ยังไม่ Skip, ไม่เลยกำหนด และมียอดให้คำนวณ), "undo" (Skip อยู่) หรือ null
// due date ที่มีแต่ SO Return (so_bal 0) ไม่ได้ถูกคำนวณอยู่แล้ว จึงไม่มีอะไรให้ Skip
export const stockSkipAction = (
  row: StockSkipRowLike,
  today = localTodayISO(),
): "skip" | "undo" | null => {
  if (!isOprProduct(row.prd_name)) return null;
  if (row.stock_skip_set) return "undo";
  if (row.status === "so return" || !(Number(row.po_bal) > 0)) return null;
  const due = row.due_date?.slice(0, 10);
  if (due && due < today) return null;
  return "skip";
};

export interface SkipImpactTarget {
  due_date: string;
  beforeNetReq: number;
  absorbedStock: number;
  afterNetReq: number;
}

export interface SkipWaterfallImpact {
  currentNetReq: number;
  freedStock: number;
  affectedDueDates: SkipImpactTarget[];
  remainingUnabsorbed: number;
}

/**
 * ประมาณการผลกระทบแบบ Waterfall เมื่อ Skip due date หนึ่งของ OPR:
 * สต็อก (Unmovement + F/G) ที่เดิมถูกตัดไปให้ due date นี้ จะไหลไปช่วยลด Net Required ของ due date ถัดไปตามลำดับ
 */
export const estimateSkipWaterfallImpact = <
  T extends Pick<StockSkipRowLike, "prd_name" | "due_date" | "po_bal" | "net_required_pcs" | "status" | "stock_skip_set">
>(
  allRows: readonly T[],
  targetRow: T,
): SkipWaterfallImpact => {
  const poBal = Math.max(0, Number(targetRow.po_bal) || 0);
  const currentNetReq = Math.abs(Number(targetRow.net_required_pcs) || 0);
  const freedStock = Math.max(0, poBal - currentNetReq);
  const targetDue = targetRow.due_date?.slice(0, 10) ?? "";

  if (freedStock <= 0 || !targetDue) {
    return { currentNetReq, freedStock: 0, affectedDueDates: [], remainingUnabsorbed: 0 };
  }

  const nextRows = allRows
    .filter(
      (r) =>
        r.prd_name === targetRow.prd_name &&
        (r.due_date?.slice(0, 10) ?? "") > targetDue &&
        r.status !== "skipped" &&
        r.status !== "so return" &&
        !r.stock_skip_set &&
        Math.abs(Number(r.net_required_pcs) || 0) > 0,
    )
    .sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? ""));

  let remaining = freedStock;
  const affectedDueDates: SkipImpactTarget[] = [];
  for (const r of nextRows) {
    if (remaining <= 0) break;
    const beforeNetReq = Math.abs(Number(r.net_required_pcs) || 0);
    const absorbed = Math.min(remaining, beforeNetReq);
    affectedDueDates.push({
      due_date: r.due_date?.slice(0, 10) ?? "",
      beforeNetReq,
      absorbedStock: absorbed,
      afterNetReq: beforeNetReq - absorbed,
    });
    remaining -= absorbed;
  }

  return {
    currentNetReq,
    freedStock,
    affectedDueDates,
    remainingUnabsorbed: remaining,
  };
};

// Matches smartfactory so_balance.py scheduler.every(2).minutes.do(self.run)
// smartfactory so_balance.py rebuilds planning.so_balance every 5 minutes; the backend sends the real value.
export const DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC = 300;

/**
 * Lets only the newest request apply its response. A response that answers after a newer request
 * started (an older filter, or a refresh overtaken by a new search) is dropped, so it cannot
 * overwrite the rows of the filter on screen.
 */
export const createLatestRequestGate = () => {
  let latest = 0;
  return {
    begin: () => ++latest,
    isLatest: (token: number) => token === latest,
  };
};
// Short grace period past the nominal interval while so_balance.py runs on primary/mirror and SSE polls
export const RECALC_RUNNING_GRACE_SEC = 60;

export interface RecalcMeta {
  lastUpdatedAt: string | null;
  elapsedSec: number | null;
  intervalSec: number;
  /** Client epoch ms when elapsedSec was received from the server */
  syncedAtMs: number;
}

export type RecalcCountdownPhase = "counting" | "recalculating" | "delayed" | "unknown";

export interface RecalcCountdownState {
  phase: RecalcCountdownPhase;
  remainingSec: number;
  intervalSec: number;
  lastUpdatedAt: string | null;
}

export const parseLocalTimestampMs = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const ms = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ).getTime();
  return Number.isFinite(ms) ? ms : null;
};

export const getRecalcCountdown = (
  meta: RecalcMeta | null | undefined,
  nowMs = Date.now(),
): RecalcCountdownState => {
  const intervalSec =
    meta && Number.isFinite(meta.intervalSec) && meta.intervalSec > 0
      ? Math.round(meta.intervalSec)
      : DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC;

  if (!meta || meta.elapsedSec == null || !Number.isFinite(meta.elapsedSec)) {
    return {
      phase: "unknown",
      remainingSec: 0,
      intervalSec,
      lastUpdatedAt: meta?.lastUpdatedAt ?? null,
    };
  }

  const deltaSec = Math.max(0, (nowMs - meta.syncedAtMs) / 1000);
  const elapsedNow = Math.max(0, meta.elapsedSec) + deltaSec;
  const remainingExact = intervalSec - elapsedNow;

  if (remainingExact > 0) {
    return {
      phase: "counting",
      remainingSec: Math.min(intervalSec, Math.ceil(remainingExact)),
      intervalSec,
      lastUpdatedAt: meta.lastUpdatedAt,
    };
  }

  if (elapsedNow <= intervalSec + RECALC_RUNNING_GRACE_SEC) {
    return {
      phase: "recalculating",
      remainingSec: 0,
      intervalSec,
      lastUpdatedAt: meta.lastUpdatedAt,
    };
  }

  return {
    phase: "delayed",
    remainingSec: 0,
    intervalSec,
    lastUpdatedAt: meta.lastUpdatedAt,
  };
};

export const formatWaitDuration = (totalSeconds: number): string => {
  const sec = Math.max(0, Math.ceil(totalSeconds));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
};

export const formatIntervalLabel = (intervalSec: number): string => {
  const sec = Math.max(1, Math.round(intervalSec));
  if (sec % 60 === 0) {
    const mins = sec / 60;
    return `${mins} min`;
  }
  return `${sec}s`;
};
