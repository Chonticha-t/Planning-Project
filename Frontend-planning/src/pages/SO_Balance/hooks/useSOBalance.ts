import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import toast from "react-hot-toast";

import {
  SO_BALANCE_DISTINCT_PRODUCT_API,
  SO_BALANCE_STREAM_API,
  SO_BALANCE_TABLE_API,
} from "./api";
import type {
  ApiResponse,
  ItemUnitFilter,
  PlanningFilter,
  PlanningRow,
  PlanningStatus,
  PlanningSummaryRow,
  SOBalanceTableResponse,
} from "../types";
import {
  DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC,
  parseLocalTimestampMs,
  type RecalcMeta,
  createLatestRequestGate,
} from "../utils/soBalanceUtils";

export const EMPTY_FILTER: PlanningFilter = {
  status: "",
  prd_name: "",
  startdate: "",
  stopdate: "",
  item_prefix: "",
};

// กำหนด Timeout ของแต่ละ Request เพื่อความเสถียร
const AJAX_TIMEOUT_MS = 10_000;

// คำนวณ summary จากแถวข้อมูลที่ถูก filter
export const computeSummaryFromRows = (rows: PlanningRow[]): PlanningSummaryRow[] => {
  const byStatus: Record<
    string,
    {
      total_rows: number;
      products: Set<string>;
      po_bal: number;
      so_return_bal: number;
      so_return_rows: number;
      net_required_pcs: number;
      wh_fg_amount: number;
      output_amount: number;
      updated_at: string;
    }
  > = {};

  for (const r of rows) {
    if (!byStatus[r.status]) {
      byStatus[r.status] = {
        total_rows: 0,
        products: new Set(),
        po_bal: 0,
        so_return_bal: 0,
        so_return_rows: 0,
        net_required_pcs: 0,
        wh_fg_amount: 0,
        output_amount: 0,
        updated_at: r.updated_at || "",
      };
    }
    const s = byStatus[r.status];
    s.total_rows += 1;
    s.products.add(r.prd_name);
    s.po_bal += Number(r.po_bal) || 0;
    s.so_return_bal += Number(r.so_return_bal) || 0;
    if (Number(r.so_return_bal) > 0) s.so_return_rows += 1;
    s.net_required_pcs += Number(r.net_required_pcs) || 0;
    s.wh_fg_amount += Number(r.wh_fg_amount) || 0;
    s.output_amount += Number(r.output_amount) || 0;
    if (r.updated_at && (!s.updated_at || r.updated_at > s.updated_at)) {
      s.updated_at = r.updated_at;
    }
  }

  return Object.entries(byStatus).map(([status, s]) => ({
    status: status as PlanningStatus,
    total_rows: s.total_rows,
    total_products: s.products.size,
    po_bal: s.po_bal,
    so_return_bal: s.so_return_bal,
    so_return_rows: s.so_return_rows,
    net_required_pcs: s.net_required_pcs,
    wh_fg_amount: s.wh_fg_amount,
    output_amount: s.output_amount,
    updated_at: s.updated_at,
  }));
};

// ดึงข้อมูลตาราง + summary ของหน้า SO Balance ด้วย SSE (Server-Sent Events) แบบ Real-time โดยไม่ยิง API รัวๆ
const useSOBalance = (enabled: boolean, itemPrefix: ItemUnitFilter) => {
  const [rows, setRows] = useState<PlanningRow[]>([]);
  const [summary, setSummary] = useState<PlanningSummaryRow[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>("-");
  const [recalcMeta, setRecalcMeta] = useState<RecalcMeta | null>(null);
  const [loading, setLoading] = useState(false);
  // False until the first table response arrives: before that summary is empty, not zero
  const [hasLoaded, setHasLoaded] = useState(false);
  // True when the newest table request failed; the summary cards then stop their loading skeleton
  const [loadFailed, setLoadFailed] = useState(false);
  const [dbVersion, setDbVersion] = useState(0);

  const activeFilterRef = useRef<PlanningFilter>({ ...EMPTY_FILTER, item_prefix: itemPrefix });
  const hasLoadedRef = useRef(false);
  const lastRowsJsonRef = useRef<string>("");
  // Only the newest table request may set rows: an older filter's late answer is dropped
  const tableRequestGateRef = useRef(createLatestRequestGate());
  const lastProductPrefixRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const productsAbortRef = useRef<AbortController | null>(null);

  const fetchProducts = useCallback(async (item_prefix = "") => {
    productsAbortRef.current?.abort();
    const controller = new AbortController();
    productsAbortRef.current = controller;

    try {
      const res = await axios.get<ApiResponse<{ prd_name: string }[]>>(SO_BALANCE_DISTINCT_PRODUCT_API, {
        params: { ...(item_prefix ? { item_prefix } : {}), _t: Date.now() },
        timeout: AJAX_TIMEOUT_MS,
        signal: controller.signal,
      });
      lastProductPrefixRef.current = item_prefix;
      const nextProducts = (res.data.data ?? []).map((r) => r.prd_name).filter(Boolean);
      setProducts((prev) =>
        prev.length === nextProducts.length && prev.every((p, i) => p === nextProducts[i])
          ? prev
          : nextProducts,
      );
    } catch (err) {
      if (!axios.isCancel(err)) {
        console.error(err);
      }
    }
  }, []);

  const fetchData = useCallback(
    async (f: PlanningFilter, options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      activeFilterRef.current = f;

      // ถ้ายิงค้นหาใหม่ด้วยตัวเอง ให้ยกเลิก Request เก่าที่อาจค้างอยู่ทันที
      if (!silent && abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      const requestToken = tableRequestGateRef.current.begin();

      if (!silent) {
        setLoading(true);
      }

      if (lastProductPrefixRef.current !== f.item_prefix) {
        fetchProducts(f.item_prefix);
      }

      try {
        // ส่งเฉพาะ filter ที่มีค่า พร้อม _t ป้องกัน Browser/Proxy จำค่าเก่า (Cache)
        const filterParams = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ""));
        const params = { ...filterParams, _t: Date.now() };

        const table = await axios.get<SOBalanceTableResponse>(SO_BALANCE_TABLE_API, {
          params,
          timeout: AJAX_TIMEOUT_MS,
          signal: controller.signal,
        });

        // A newer request (another filter or a later refresh) has started: its answer decides the rows
        if (!tableRequestGateRef.current.isLatest(requestToken)) return;

        const receivedAtMs = Date.now();
        const rawData = table.data.data ?? [];
        const tableData = f.item_prefix
          ? rawData.filter((r) => !r.item || r.item.trim().startsWith(f.item_prefix))
          : rawData;

        // Always sync recalculation timing even when filtered rows are unchanged or empty
        const apiRecalc = table.data.recalc;
        if (apiRecalc) {
          setRecalcMeta({
            lastUpdatedAt: apiRecalc.last_updated_at ?? null,
            elapsedSec: apiRecalc.elapsed_sec ?? null,
            intervalSec: apiRecalc.interval_sec || DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC,
            syncedAtMs: receivedAtMs,
          });
          if (apiRecalc.last_updated_at) {
            setLastUpdatedAt(apiRecalc.last_updated_at);
          }
        } else {
          const maxRowUpdated = tableData
            .map((r) => r.updated_at)
            .filter(Boolean)
            .sort()
            .pop();
          if (maxRowUpdated) {
            const parsedMs = parseLocalTimestampMs(maxRowUpdated);
            setRecalcMeta({
              lastUpdatedAt: maxRowUpdated,
              elapsedSec: parsedMs == null ? null : Math.max(0, (receivedAtMs - parsedMs) / 1000),
              intervalSec: DEFAULT_SO_BALANCE_RECALC_INTERVAL_SEC,
              syncedAtMs: receivedAtMs,
            });
          }
        }

        const nextJson = JSON.stringify(tableData);

        // อัปเดต State เฉพาะเมื่อข้อมูลในตารางมีการเปลี่ยนแปลงจริง หรือเป็นการกดค้นหาใหม่
        if (!silent || nextJson !== lastRowsJsonRef.current) {
          lastRowsJsonRef.current = nextJson;
          setRows(tableData);
          const nextSummary = computeSummaryFromRows(tableData);
          setSummary(nextSummary);
          setHasLoaded(true);
          hasLoadedRef.current = true;
          setLoadFailed(false);
          const maxUpdated = nextSummary
            .map((s) => s.updated_at)
            .filter(Boolean)
            .sort()
            .pop();
          if (maxUpdated) {
            setLastUpdatedAt(maxUpdated);
          }
          if (silent) {
            fetchProducts(f.item_prefix);
          }
        }
      } catch (err) {
        if (axios.isCancel(err)) return;
        if (!silent) setLoadFailed(true);
        console.error(err);
        if (!silent) {
          toast.error("Failed to fetch data. Please check that the backend is running.");
        }
      } finally {
        if (!silent && abortControllerRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [fetchProducts],
  );

  // โหลดข้อมูลครั้งแรก (และรีเฟรชเมื่อสลับกลับมาแท็บ SO Balance)
  useEffect(() => {
    if (!enabled) return;
    void fetchData(activeFilterRef.current, { silent: hasLoadedRef.current });
    return () => {
      abortControllerRef.current?.abort();
      productsAbortRef.current?.abort();
    };
  }, [enabled, fetchData]);

  // ?cat= เปลี่ยนโดยไม่ผ่านแถบกรอง (กดเมนูหน้านี้ซ้ำ หรือเปลี่ยนจากแท็บ Overview) ต้องโหลดตารางให้ตรงกับ Type ที่แสดง
  useEffect(() => {
    if (enabled && activeFilterRef.current.item_prefix !== itemPrefix) {
      void fetchData({ ...activeFilterRef.current, item_prefix: itemPrefix });
    }
  }, [enabled, itemPrefix, fetchData]);

  // เชื่อมต่อ SSE Stream: รับการแจ้งเตือนจาก Backend เมื่อ Database เปลี่ยนจริง (เฉพาะตอนอยู่แท็บ SO Balance)
  useEffect(() => {
    if (!enabled) return;
    let eventSource: EventSource | null = null;
    let isSubscribed = true;

    const connectSSE = () => {
      try {
        eventSource = new EventSource(SO_BALANCE_STREAM_API);

        eventSource.onmessage = (event) => {
          if (!isSubscribed) return;
          try {
            const data = JSON.parse(event.data);
            if (data.type === "PO_BALANCE_UPDATED" || data.type === "SO_BALANCE_UPDATED") {
              // ดึงข้อมูลใหม่แบบเงียบๆ ทันทีที่ Backend ส่งสัญญาณ พร้อมอัปเดตเวอร์ชันให้เคลียร์แคช
              setDbVersion((v) => v + 1);
              fetchData(activeFilterRef.current, { silent: true });
            }
          } catch {
            // ignore non-json messages (heartbeats)
          }
        };

        eventSource.onerror = () => {
          // Browser จะพยายามต่อ SSE ใหม่อัตโนมัติเมื่อเกิดข้อผิดพลาด
        };
      } catch (err) {
        console.error("SSE Connection Error:", err);
      }
    };

    connectSSE();

    // ดึงข้อมูลใหม่เฉพาะเมื่อสลับแท็บกลับมาที่หน้าเว็บ (Visibility Change) — ไม่ใช้ window focus เพื่อป้องกัน Card กระพริบเวลาเปิด/ปิด Modal
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setDbVersion((v) => v + 1);
        fetchData(activeFilterRef.current, { silent: true });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", handleVisibilityChange);

    return () => {
      isSubscribed = false;
      eventSource?.close();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", handleVisibilityChange);
    };
  }, [enabled, fetchData]);

  return { rows, summary, products, lastUpdatedAt, recalcMeta, loading, hasLoaded, loadFailed, fetchData, dbVersion };
};

export default useSOBalance;
