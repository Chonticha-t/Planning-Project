import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import {
  History,
  X,
  Calendar,
  Layers,
  ArrowDownRight,
  ArrowUpRight,
  ArrowRight,
  Info,
  Package,
  FileText,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Skeleton, SkeletonRegion, SkeletonTable } from "@/components/Skeleton";
import { SO_BALANCE_HISTORY_API } from "../hooks/api";
import {
  computeLatestLinesTotal,
  computeSoReturnTotal,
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

/** "YYYY-MM-DD HH:mm:ss" → { date: "DD/MM/YYYY", time: "HH:mm" } */
const splitDateTime = (value?: string | null) => {
  if (!value) return { date: "-", time: "" };
  return { date: toDMY(value.slice(0, 10)), time: value.slice(11, 16) };
};

const formatDateList = (dates: string[]) => dates.map((d) => toDMY(d)).join(", ");

const TH = "px-4 pt-2.5 pb-1.5 text-[12px] font-medium text-base-content/60 whitespace-nowrap";
const TAG = "inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold whitespace-nowrap tabular-nums";
// Mixed with the theme's text colour so they stay readable on light and dark themes
const PRIMARY_INK = "text-[color-mix(in_oklab,var(--color-primary)_60%,var(--color-base-content))]";
const RETURN_INK = "text-[color-mix(in_oklab,var(--color-violet-600)_65%,var(--color-base-content))]";
const MOVED_INK = "text-[color-mix(in_oklab,var(--color-amber-600)_55%,var(--color-base-content))]";

const LineHistoryCard: React.FC<{ group: SOBalanceHistoryLineGroup }> = ({ group }) => {
  const isMoved = !group.isActive && group.movedToDates.length > 0;
  const isRemoved = !group.isActive && group.movedToDates.length === 0;

  return (
    <div
      className={`shrink-0 overflow-hidden rounded-xl border bg-base-100 ${
        isMoved ? "border-amber-500/40" : "border-base-300"
      }`}
    >
      {/* SO/PO line header */}
      <div
        className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-2.5 ${
          isMoved ? "bg-amber-500/10" : group.isSoReturn && group.isActive ? "bg-violet-500/8" : "bg-base-200/60"
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[14px]">
          <span className="inline-flex items-center gap-1.5">
            <FileText
              size={15}
              className={`shrink-0 ${group.isActive ? (group.isSoReturn ? RETURN_INK : PRIMARY_INK) : "text-base-content/50"}`}
            />
            <span className="text-base-content/60">SO</span>
            <span className="font-semibold tabular-nums text-base-content">{group.so_no || "-"}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-base-content/60">PO</span>
            <span className="font-semibold tabular-nums text-base-content">{group.po_no || "-"}</span>
          </span>
          {group.isSoReturn && (
            <span className={`${TAG} bg-violet-500/15 ${RETURN_INK}`} title="SO No. ขึ้นต้นด้วย 2Z">
              PO Return
            </span>
          )}
          <span className="text-[12px] tabular-nums text-base-content/60">
            {group.revisions.length} {group.revisions.length === 1 ? "rev" : "revs"}
          </span>

          {/* Active line that moved in from another due date */}
          {group.isActive && group.movedFromDates.length > 0 && (
            <span
              className={`${TAG} bg-base-300/60 text-base-content/75`}
              title={`Previously scheduled on ${formatDateList(group.movedFromDates)}`}
            >
              Moved from {formatDateList(group.movedFromDates)}
            </span>
          )}

          {/* Inactive line that moved to another due date */}
          {isMoved && (
            <span
              className={`${TAG} bg-amber-500/20 ${MOVED_INK}`}
              title={`Moved to ${formatDateList(group.movedToDates)}`}
            >
              <span>Moved</span>
              <ArrowRight size={12} className="shrink-0" />
              <span>{formatDateList(group.movedToDates)}</span>
            </span>
          )}

          {/* Inactive line removed completely */}
          {isRemoved && (
            <span className={`${TAG} bg-base-300/60 text-base-content/75`}>Removed</span>
          )}
        </div>

        <div className="text-[12px] text-base-content/60 tabular-nums">
          {group.isActive ? "Current" : "Last saved"}{" "}
          <strong
            className={`mx-0.5 text-[16px] font-bold ${
              !group.isActive ? "text-base-content/70" : group.isSoReturn ? RETURN_INK : PRIMARY_INK
            }`}
          >
            {num(group.latestPoBal)}
          </strong>{" "}
          pcs
        </div>
      </div>

      {/* Line revisions table */}
      <div className="overflow-x-auto">
        {/* Fixed widths, so the columns line up from card to card */}
        <table className="w-full min-w-[500px] table-fixed border-collapse text-[14px]">
          <colgroup>
            <col className="w-[34%]" />
            <col className="w-[28%]" />
            <col className="w-[19%]" />
            <col className="w-[19%]" />
          </colgroup>
          <thead>
            <tr>
              <th className={`${TH} text-left`}>Revision</th>
              <th className={`${TH} text-left`}>Updated at</th>
              <th className={`${TH} text-right`}>PO Bal</th>
              <th className={`${TH} text-right`}>Change</th>
            </tr>
          </thead>
          <tbody>
            {group.revisions.map((item) => {
              const updated = splitDateTime(item.source_update_at);

              return (
                <tr
                  key={JSON.stringify([
                    item.prd_name,
                    item.due_date,
                    item.so_no,
                    item.po_no,
                    item.source_rev,
                  ])}
                  className={`border-t border-base-300/60 first:border-t-0 transition-colors ${
                    !(item.isCurrent && group.isActive)
                      ? "hover:bg-base-200/50"
                      : group.isSoReturn
                        ? "bg-violet-500/8 hover:bg-violet-500/12"
                        : "bg-primary/8 hover:bg-primary/12"
                  }`}
                >
                  {/* Revision */}
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span className="inline-flex items-center gap-2.5 tabular-nums">
                      <span className={item.isCurrent ? "font-semibold text-base-content" : "text-base-content/70"}>
                        Rev {item.source_rev}
                      </span>
                      {item.isCurrent && group.isActive && (
                        <span
                          className={`${TAG} ${
                            group.isSoReturn ? "bg-violet-600 text-white" : "bg-primary text-primary-content"
                          }`}
                        >
                          Current
                        </span>
                      )}
                      {item.isCurrent && !group.isActive && (
                        <span className={`${TAG} bg-base-300/60 text-base-content/75`}>Last saved</span>
                      )}
                    </span>
                  </td>

                  {/* Updated At */}
                  <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">
                    <span className="text-base-content">{updated.date}</span>
                    {updated.time && (
                      <span className="ml-2 text-base-content/60">{updated.time}</span>
                    )}
                  </td>

                  {/* PO Bal */}
                  <td
                    className={`px-4 py-2.5 text-right whitespace-nowrap tabular-nums ${
                      item.isCurrent ? "font-bold" : "font-medium"
                    } ${group.isActive ? "text-base-content" : "text-base-content/70"}`}
                  >
                    {num(item.po_bal)}
                  </td>

                  {/* Change */}
                  <td className="px-4 py-2.5 text-right whitespace-nowrap text-[13px]">
                    {item.isInitial ? (
                      <span className="text-base-content/60">Initial</span>
                    ) : item.changeFromPrev == null ? (
                      <span className="text-base-content/60" title="A balance is missing">
                        -
                      </span>
                    ) : item.changeFromPrev < 0 ? (
                      <span className="inline-flex items-center gap-0.5 font-semibold tabular-nums text-emerald-600">
                        <ArrowDownRight size={13} />
                        {num(item.changeFromPrev)}
                      </span>
                    ) : item.changeFromPrev > 0 ? (
                      <span className="inline-flex items-center gap-0.5 font-semibold tabular-nums text-rose-500">
                        <ArrowUpRight size={13} />+{num(item.changeFromPrev)}
                      </span>
                    ) : (
                      <span className="text-base-content/40">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const SOBalanceHistoryModal: React.FC<SOBalanceHistoryModalProps> = ({
  isOpen,
  onClose,
  row,
}) => {
  const [history, setHistory] = useState<SOBalanceHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
  }, [isOpen, row]);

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
  const activeGroups = useMemo(() => lineGroups.filter((g) => g.isActive), [lineGroups]);
  // SO Return (2Z) lines are not part of the main table PO Bal, so they get their own section.
  const calculatedGroups = useMemo(() => activeGroups.filter((g) => !g.isSoReturn), [activeGroups]);
  const soReturnGroups = useMemo(() => activeGroups.filter((g) => g.isSoReturn), [activeGroups]);
  const inactiveGroups = useMemo(() => lineGroups.filter((g) => !g.isActive), [lineGroups]);
  const activeTotal = useMemo(() => computeLatestLinesTotal(lineGroups), [lineGroups]);
  const soReturnTotal = useMemo(() => computeSoReturnTotal(lineGroups), [lineGroups]);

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
            className="relative z-10 flex w-full max-w-3xl max-h-[90vh] flex-col overflow-hidden rounded-2xl border border-base-300 bg-base-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-3 px-5 py-4 border-b border-base-300">
              <div className="flex min-w-0 items-center gap-3">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
                  <History size={18} />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="mr-1 text-[18px] font-bold tracking-tight text-base-content">SO Balance History</h2>
                    {activeGroups.length > 0 && (
                      <span className={`${TAG} bg-primary/12 ${PRIMARY_INK}`}>
                        {activeGroups.length} {activeGroups.length === 1 ? "active line" : "active lines"}
                      </span>
                    )}
                    {inactiveGroups.length > 0 && (
                      <span className={`${TAG} bg-amber-500/20 ${MOVED_INK}`}>
                        {inactiveGroups.length} moved / removed
                      </span>
                    )}
                    <span className={`${TAG} bg-base-200 text-base-content/70`}>
                      {history.length} {history.length === 1 ? "revision" : "revisions"}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px] text-base-content/60">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-base-content">
                      <Package size={14} className={PRIMARY_INK} />
                      {row.prd_name}
                    </span>
                    {row.item && <span>{row.item}</span>}
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar size={14} />
                      Due <strong className="font-semibold text-base-content">{toDMY(row.due_date)}</strong>
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="btn btn-circle btn-sm btn-ghost shrink-0 text-base-content/60 hover:text-base-content"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div className="flex flex-1 min-h-0 flex-col gap-3.5 overflow-y-auto p-5">
              {loading ? (
                // History is cleared before each fetch, so this is always a first load
                <SkeletonRegion label="Loading SO Balance history…" className="flex flex-col gap-3.5">
                  {/* Summary strip */}
                  <div className="flex items-center gap-4 rounded-xl border border-base-300 bg-base-200/50 px-4 py-3">
                    <Skeleton className="h-3 w-40" />
                    <Skeleton className="h-3 w-44" />
                  </div>
                  {/* Line cards: header + a few revision rows */}
                  {[0, 1].map((card) => (
                    <div key={card} className="overflow-hidden rounded-xl border border-base-300 bg-base-100">
                      <div className="flex items-center justify-between gap-2 border-b border-base-300 bg-base-200/40 px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <Skeleton className="h-4 w-4" />
                          <Skeleton className="h-3 w-28" />
                          <Skeleton className="h-3 w-24" />
                        </div>
                        <Skeleton className="h-3 w-24" />
                      </div>
                      <SkeletonTable rows={3} cols={4}bordered={false} rowHeight="h-9" label="" />
                    </div>
                  ))}
                </SkeletonRegion>
              ) : error ? (
                <div className="flex items-center gap-3 rounded-xl border border-error/20 bg-error/10 p-4 text-sm text-error">
                  <Info size={18} />
                  <span>{error}</span>
                </div>
              ) : lineGroups.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-4 py-14 text-center">
                  <div className="mb-3 rounded-full bg-base-200 p-3 text-base-content/40">
                    <Layers size={28} />
                  </div>
                  <h3 className="mb-1 text-base font-bold text-base-content">No history available</h3>
                  <p className="mb-4 max-w-sm text-xs text-base-content/60">
                    No SO/PO revision history has been recorded for this product and due date.
                  </p>
                  <div className="inline-flex items-center gap-2 rounded-xl border border-base-300 bg-base-200/70 p-3 text-xs">
                    <span className="text-base-content/60">Current SO balance in the main table:</span>
                    <strong className="text-sm font-bold tabular-nums text-primary">{num(row.po_bal)} pcs</strong>
                  </div>
                </div>
              ) : (
                <>
                  {/* Summary strip */}
                  <dl className="flex shrink-0 flex-wrap gap-px overflow-hidden rounded-xl border border-base-content/20 bg-base-content/20 text-[13px] text-base-content/80">
                    {[
                      { label: "Total PO Bal", value: row.po_bal, ink: "text-base-content", bg: "bg-base-100" },
                      {
                        label: "Sum of SO Lines",
                        value: activeTotal,
                        ink: "text-[color-mix(in_oklab,var(--color-primary)_70%,var(--color-base-content))]",
                        bg: "bg-[color-mix(in_oklab,var(--color-primary)_14%,var(--color-base-100))]",
                      },
                      ...(soReturnTotal != null
                        ? [
                            {
                              label: "PO Return (not calculated)",
                              value: soReturnTotal,
                              ink: RETURN_INK,
                              bg: "bg-[color-mix(in_oklab,var(--color-violet-500)_14%,var(--color-base-100))]",
                            },
                          ]
                        : []),
                    ].map(({ label, value, ink, bg }) => (
                      <div key={label} className={`min-w-[170px] flex-1 px-4 py-3 ${bg}`}>
                        <dt className="font-medium">{label}</dt>
                        <dd className="mt-0.5 tabular-nums">
                          <strong className={`text-[22px] leading-tight font-bold ${ink}`}>{num(value)}</strong> pcs
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {/* Active SO/PO line cards */}
                  {calculatedGroups.map((group) => (
                    <LineHistoryCard key={group.key} group={group} />
                  ))}

                  {/* Active PO Return (2Z) line cards */}
                  {soReturnGroups.length > 0 && (
                    <div className="mt-2.5 flex shrink-0 flex-col gap-2.5">
                      <div className="flex flex-wrap items-baseline gap-x-2.5">
                        <h3 className={`text-[14px] font-semibold ${RETURN_INK}`}>PO Return (2Z)</h3>
                        <span className="text-[12px] text-base-content/60">
                          Not included in PO Bal; no stock cut or net required
                        </span>
                      </div>
                      {soReturnGroups.map((group) => (
                        <LineHistoryCard key={group.key} group={group} />
                      ))}
                    </div>
                  )}

                  {/* Moved / Removed SO/PO line cards */}
                  {inactiveGroups.length > 0 && (
                    <div className="mt-2.5 flex shrink-0 flex-col gap-2.5">
                      <div className="flex flex-wrap items-baseline gap-x-2.5">
                        <h3 className="text-[14px] font-semibold text-base-content">Moved / removed from this due date</h3>
                        <span className="text-[12px] text-base-content/60">
                          Not included in current total
                        </span>
                      </div>
                      {inactiveGroups.map((group) => (
                        <LineHistoryCard key={group.key} group={group} />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-base-300 px-5 py-3 text-[12px] leading-relaxed text-base-content/60">
              <span className="flex items-start gap-2">
                <Info size={14} className="mt-[3px] shrink-0" />
                Grouped by SO / PO line. Active lines except PO Return (2Z) match the main table total; moved or removed lines are kept for reference.
              </span>
              <button
                type="button"
                onClick={onClose}
                className="btn btn-sm btn-primary rounded-lg px-5 font-semibold"
              >
                Close
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default SOBalanceHistoryModal;
