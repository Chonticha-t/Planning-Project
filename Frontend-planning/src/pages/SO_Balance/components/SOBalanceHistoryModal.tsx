import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { ArrowLeftRight, Info, Layers, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { SkeletonTable } from "@/components/Skeleton";
import { SO_BALANCE_HISTORY_API } from "../hooks/api";
import {
  computeLatestLinesTotal,
  groupHistoryByLine,
  type SOBalanceHistoryLineGroup,
} from "../utils/historyGrouping";
import type { PlanningRow, SOBalanceHistoryRow, ApiResponse } from "../types";
import { toDMY } from "../utils/soBalanceUtils";

interface SOBalanceHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  row: PlanningRow | null;
}

const num = (value: number | null | undefined, decimals = 0) =>
  value == null
    ? "-"
    : Number(value).toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

const formatDateList = (dates: string[]) => dates.map((d) => toDMY(d)).join(", ");

// Text sizes here are in px: the root font size is 14px on most screens, so text-xs and text-sm come out too small to read.
const MUTED = "text-base-content/70";
const RULE = "border-t border-base-content/15";
/** On a narrow screen the five columns do not fit, so the SO/PO line goes above its four revision columns */
const TR = "max-md:grid max-md:gap-x-2 max-md:grid-cols-[26px_minmax(0,1fr)_auto_minmax(80px,auto)]";
/** PO Bal column: the tint ties the counted lines to their total */
const BAL = "text-right md:px-4";
const TINT = "md:bg-primary/[0.07]";
const TAG = "mt-1 flex w-fit gap-1.5 rounded-md px-2 py-0.5 text-[13px] leading-[18px]";

// Mixed with the text colour, so both stay readable on every theme
const changeColor = (change: number | null) =>
  !change
    ? ""
    : change < 0
      ? "text-[color-mix(in_oklab,var(--color-emerald-600)_75%,var(--color-base-content))]"
      : "text-[color-mix(in_oklab,var(--color-rose-600)_75%,var(--color-base-content))]";

/** One SO/PO line: a row for each revision, the latest (the quantity that counts now) at the bottom */
const LineRows: React.FC<{ group: SOBalanceHistoryLineGroup; counted?: boolean }> = ({ group, counted }) => {
  const moveDates = group.isActive ? group.movedFromDates : group.movedToDates;

  return group.revisions.map((entry, i) => {
    const first = i === 0;
    const latest = i === group.revisions.length - 1;
    const change = entry.changeFromPrev;
    const cell = `pb-2 md:whitespace-nowrap ${first ? "md:pt-2" : ""}`;

    return (
      <tr key={entry.source_rev} className={`align-top ${TR} ${first ? RULE : ""} ${latest ? "" : MUTED}`}>
        {first && (
          <td rowSpan={group.revisions.length} className="w-full text-base-content py-2 pr-4 max-md:col-span-full max-md:pb-1">
            <span className="flex flex-wrap gap-x-3">
              <span className="w-[80px] font-semibold">{group.so_no || "-"}</span>
              <span className="whitespace-nowrap">{group.po_no || "-"}</span>
            </span>
            {group.isSoReturn && <span className={`${TAG} bg-base-content/10`}>PO Return (2Z)</span>}
            {moveDates.length > 0 && (
              <span className={`${TAG} ${group.isActive ? "bg-info/20" : "bg-warning/25"}`}>
                <ArrowLeftRight size={14} className="mt-0.5 shrink-0" />
                <span>
                  {group.isActive ? "Moved from due" : "Moved to due"}{" "}
                  <strong className="font-semibold">{formatDateList(moveDates)}</strong>
                </span>
              </span>
            )}
            {!group.isActive && moveDates.length === 0 && <span className={`${TAG} bg-base-content/10`}>Removed</span>}
          </td>
        )}
        <td className={`${cell} md:pr-5`}>{entry.source_rev}</td>
        <td className={`${cell} md:pr-5`}>
          {toDMY(entry.source_update_at) || "-"}{" "}
          <span className={MUTED}>{entry.source_update_at?.slice(11, 16)}</span>
        </td>
        <td
          className={`${cell} text-right font-semibold md:pr-5 ${changeColor(change)}`}
          title={change == null && !entry.isInitial ? "A balance is missing" : undefined}
        >
          {change != null && change > 0 && "+"}
          {!entry.isInitial && num(change)}
        </td>
        <td
          className={`${cell} ${BAL} ${counted ? TINT : ""} ${
            latest ? `text-[16px] ${counted ? "font-bold" : "font-semibold"}` : ""
          }`}
        >
          {num(entry.po_bal)}
        </td>
      </tr>
    );
  });
};

const SOBalanceHistoryModal: React.FC<SOBalanceHistoryModalProps> = ({
  isOpen,
  onClose,
  row,
}) => {
  const [history, setHistory] = useState<SOBalanceHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isOpen || !row) {
      setHistory([]);
      setError(null);
      return;
    }

    const controller = new AbortController();
    const fetchHistory = async () => {
      setHistory([]);
      setLoading(true);
      setError(null);
      try {
        const res = await axios.get<ApiResponse<SOBalanceHistoryRow[]>>(
          SO_BALANCE_HISTORY_API,
          {
            params: {
              prd_name: row.prd_name,
              due_date: row.due_date,
            },
            timeout: 8000,
            signal: controller.signal,
          }
        );

        if (controller.signal.aborted) return;
        if (res.data?.status === "OK" && Array.isArray(res.data.data)) {
          setHistory(res.data.data);
        } else {
          setError(res.data?.message || "Unable to load history.");
        }
      } catch {
        if (controller.signal.aborted) return;
        console.error("Failed to fetch SO balance history.");
        setError("Unable to connect to the server to load history.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchHistory();
    return () => controller.abort();
  }, [isOpen, row, attempt]);

  // Close with Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const lineGroups = useMemo(() => groupHistoryByLine(history), [history]);
  // The main table PO Bal leaves out SO Return (2Z), moved and removed lines
  const countedGroups = lineGroups.filter((g) => g.isActive && !g.isSoReturn);
  const otherGroups = lineGroups.filter((g) => !g.isActive || g.isSoReturn);
  const total = num(computeLatestLinesTotal(lineGroups) ?? 0);
  const tableTotal = num(row?.po_bal ?? 0);

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {isOpen && row && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="fixed inset-0 bg-black/40 backdrop-blur-xs"
            onClick={onClose}
          />

          {/* Modal Container */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="SO Balance History"
            initial={{ scale: 0.95, opacity: 0, y: 10 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0, y: 6 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            className="relative z-10 flex w-full max-w-[740px] max-h-[90vh] flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 text-[14px] leading-[20px] text-base-content shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-3 px-5 pt-4 pb-1">
              <div className="min-w-0">
                <h2 className="text-[16px] font-bold">SO Balance History</h2>
                <div className={`mt-0.5 flex flex-wrap gap-x-4 ${MUTED}`}>
                  <span className="font-semibold text-base-content">{row.prd_name}</span>
                  {row.item && <span>{row.item}</span>}
                  <span>
                    Due <strong className="font-semibold text-base-content">{toDMY(row.due_date)}</strong>
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="btn btn-circle btn-sm btn-ghost shrink-0 text-base-content/70 hover:text-base-content"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-1 pb-5">
              {loading ? (
                // History is cleared before each fetch, so this is always a first load
                <SkeletonTable rows={1} cols={5} bordered={false} rowHeight="h-10" label="Loading SO Balance history…" />
              ) : error ? (
                <div role="alert" className="flex items-center gap-3 rounded-xl border border-error/30 bg-error/10 p-3">
                  <Info size={18} className="shrink-0 text-error" />
                  <span>{error}</span>
                  <button type="button" className="btn btn-sm ml-auto shrink-0 text-[13px]" onClick={() => setAttempt((n) => n + 1)}>
                    Try again
                  </button>
                </div>
              ) : lineGroups.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-8 text-center">
                  <div className="mb-3 rounded-full bg-base-200 p-3 text-base-content/40">
                    <Layers size={24} />
                  </div>
                  <h3 className="mb-1 text-[15px] font-bold">No history available</h3>
                  <p className={`mb-4 max-w-md ${MUTED}`}>
                    No SO/PO revision history has been recorded for this product and due date.
                  </p>
                  <div className="rounded-xl border border-base-300 bg-base-200/70 p-3">
                    <span className={MUTED}>Current PO Bal in the main table:</span>{" "}
                    <strong className="font-bold tabular-nums">{num(row.po_bal)} pcs</strong>
                  </div>
                </div>
              ) : (
                <table className="w-full border-collapse tabular-nums">
                  <thead>
                    <tr className={`text-left text-[13px] whitespace-nowrap *:py-2 *:font-medium ${MUTED} ${TR}`}>
                      <th className="max-md:col-span-full max-md:pb-0">
                        <span className="flex gap-x-3">
                          <span className="w-[80px]">SO</span>
                          <span>PO</span>
                        </span>
                      </th>
                      <th className="md:pr-5">Rev</th>
                      <th className="md:pr-5">Updated</th>
                      <th className="text-right md:pr-5">Change</th>
                      <th className={`rounded-t-xl ${BAL} ${TINT}`}>PO Bal (pcs)</th>
                    </tr>
                  </thead>
                  <tbody className="[&>tr:last-child>td:last-child]:rounded-b-xl">
                    {countedGroups.map((group) => (
                      <LineRows key={group.key} group={group} counted />
                    ))}
                    {(countedGroups.length !== 1 || total !== tableTotal) && (
                      <tr className="border-t-2 border-base-content max-md:flex max-md:justify-between">
                        <td colSpan={4} className="py-2 font-bold">Total</td>
                        <td className={`rounded-b-xl py-2 text-[18px] font-bold ${BAL} ${TINT}`}>{total}</td>
                      </tr>
                    )}
                    {total !== tableTotal && (
                      <tr className="max-md:block">
                        <td colSpan={5} className={`pt-2 text-right text-[13px] max-md:block ${MUTED}`}>
                          The SO Balance table shows <strong className="text-base-content">{tableTotal}</strong> pcs. The two can
                          differ until the next recalculation.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {otherGroups.length > 0 && (
                    <tbody>
                      <tr className="max-md:block">
                        <th colSpan={5} scope="rowgroup" className="pt-5 pb-2 text-left font-semibold max-md:block">
                          Not counted in PO Bal
                        </th>
                      </tr>
                      {otherGroups.map((group) => (
                        <LineRows key={group.key} group={group} />
                      ))}
                    </tbody>
                  )}
                </table>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default SOBalanceHistoryModal;
