import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";

import { PLANNING_SUMMARY_TABLE_API } from "./api";
import type { ApiResponse, PlanningSummaryRow } from "../types";
import { dueDatesOfProduct, type ProductDueDate } from "../utils/assignDueDates";

const TIMEOUT_MS = 10_000;

/**
 * Every due date of one product, whatever the page is filtered to.
 *
 * `pageRows` holds only the rows that match the page's search and filters, so a search for one lot
 * hides the product's other due dates. They are asked for again whenever `pageRows` changes (the
 * page refreshed), and are used as they are only when the product's own rows cannot be loaded.
 */
export const useProductDueDates = (
  prdName: string | null,
  pageRows: PlanningSummaryRow[],
) => {
  const [loaded, setLoaded] = useState<{ prdName: string; dueDates: ProductDueDate[] } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!prdName) {
      setLoaded(null);
      setFailedFor(null);
      return;
    }
    const controller = new AbortController();
    axios
      .get<ApiResponse<PlanningSummaryRow[]>>(PLANNING_SUMMARY_TABLE_API, {
        params: { prd_name: prdName, _t: Date.now() },
        signal: controller.signal,
        timeout: TIMEOUT_MS,
      })
      .then((res) => {
        if (res.data?.status !== "OK") throw new Error(res.data?.message || "Unexpected response");
        setLoaded({ prdName, dueDates: dueDatesOfProduct(res.data.data ?? [], prdName) });
        setFailedFor(null);
      })
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        console.error("Failed to load the product's due dates:", err);
        setFailedFor(prdName);
      });
    return () => controller.abort();
  }, [prdName, pageRows, attempt]);

  const retry = useCallback(() => {
    setFailedFor(null);
    setAttempt((n) => n + 1);
  }, []);

  const complete = loaded !== null && loaded.prdName === prdName;
  const failed = !complete && prdName !== null && failedFor === prdName;
  const dueDates = useMemo(() => {
    if (complete) return loaded.dueDates;
    return failed && prdName ? dueDatesOfProduct(pageRows, prdName) : [];
  }, [complete, loaded, failed, prdName, pageRows]);

  return { dueDates, loading: prdName !== null && !complete && !failed, failed, retry };
};
