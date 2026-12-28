import { useEffect, useState } from "react";
import type { LotStatus } from "../types";
import { fetchLotStatus } from "./api";

/** Short wait before asking, so clicking from card to card does not send a request for each one. */
const OPEN_DELAY_MS = 200;

/**
 * Where the open lot is now and whether an SO due needs it. Asked again whenever `refreshKey` changes (the
 * board's own 60-second check); the last answer for the same lot stays on screen meanwhile. Pass lotNo null to stop.
 */
export const useLotStatus = (lotNo: string | null, product: string, dueDate: string, refreshKey: unknown) => {
  const [answer, setAnswer] = useState<{ key: string; status: LotStatus | null } | null>(null);
  const key = lotNo ? `${lotNo}|${product}|${dueDate}` : "";

  useEffect(() => {
    if (!lotNo) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchLotStatus({ lotNo, product, dueDate }, controller.signal)
        .then((status) => {
          if (!controller.signal.aborted) setAnswer({ key, status });
        })
        .catch(() => {
          // Keep an earlier answer for this lot; without one the tab says it could not be loaded.
          if (!controller.signal.aborted) setAnswer((prev) => (prev?.key === key && prev.status ? prev : { key, status: null }));
        });
    }, OPEN_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [lotNo, product, dueDate, key, refreshKey]);

  const current = answer && answer.key === key ? answer : null;
  return { status: current?.status ?? null, failed: Boolean(current && !current.status) };
};
