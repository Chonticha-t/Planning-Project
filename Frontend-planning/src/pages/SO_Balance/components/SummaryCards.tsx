import { memo } from "react";
import { CheckCircle2, Clock, CornerUpLeft, Factory, Package } from "lucide-react";
import dayjs from "dayjs";
import { KpiCard, KpiFooter, KpiHeader, KpiMetric, KpiRatioBar, KpiValue } from "@/components/KpiCard";
import type { PlanningSummaryRow } from "../types";
import { toDMY } from "../utils";

interface SummaryCardsProps {
  summary: PlanningSummaryRow[];
  lastUpdatedAt?: string;
  /** Distinct products in the current rows */
  productCount?: number;
  pendingSkipCount?: number;
  pendingUndoCount?: number;
}

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

const fmtMoney = (n: number) =>
  Number(n || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0);

const PctPill = ({ value, className }: { value: number; className: string }) => (
  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold leading-none tabular-nums ${className}`}>
    {value}%
  </span>
);

const SummaryCards = ({
  summary,
  lastUpdatedAt,
  productCount,
  pendingSkipCount = 0,
  pendingUndoCount = 0,
}: SummaryCardsProps) => {
  const ready = summary.find((s) => s.status === "ready");
  const plan = summary.find((s) => s.status === "production plan");
  const soReturn = summary.find((s) => s.status === "so return");
  const skipped = summary.find((s) => s.status === "skipped");
  const totalRows = summary.reduce((sum, s) => sum + s.total_rows, 0);
  const totalPo = summary.reduce((sum, s) => sum + s.po_bal, 0);
  const totalProducts = productCount ?? Math.max(0, ...summary.map((s) => s.total_products));
  const readyRows = ready?.total_rows ?? 0;
  const planRows = plan?.total_rows ?? 0;
  const readyPct = pct(readyRows, totalRows);
  const planPct = pct(planRows, totalRows);
  // ยอด SO Return (2Z) ทุกแถว รวมแถวที่มี SO ปกติปนอยู่ — ไม่รวมใน SO Balance และไม่ถูกคำนวณ
  const totalReturn = summary.reduce((sum, s) => sum + (s.so_return_bal ?? 0), 0);
  const returnOnlyRows = soReturn?.total_rows ?? 0;
  const skippedRows = skipped?.total_rows ?? 0;
  const skippedPo = skipped?.po_bal ?? 0;
  const pendingTotal = pendingSkipCount + pendingUndoCount;
  const excludedRows = skippedRows + returnOnlyRows;
  const updatedAt =
    summary
      .map((s) => s.updated_at)
      .filter(Boolean)
      .sort()
      .pop() ||
    lastUpdatedAt ||
    "-";
  const hasUpdated = updatedAt !== "-";

  const cardBorder = "border-base-content/9! [&_.border-t]:border-base-content/8 px-3!";
  const metricSize = "text-[11.5px]! xl:text-[12.5px]!";

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.15fr)_minmax(0,1.28fr)_minmax(0,0.92fr)_minmax(0,0.75fr)] 2xl:grid-cols-5 gap-2.5">
      {/* ── Total SO ── */}
      <KpiCard className={cardBorder}>
        <KpiHeader icon={Package} tone="blue" title="Total SO" />
        <KpiValue value={fmt(totalRows)} unit="SO lines" tone="blue" />
        <KpiFooter layout="flex">
          <KpiMetric label="SO Balance" value={`${fmt(totalPo)} pcs`} valueClass={`text-base-content ${metricSize}`} />
          <KpiMetric label="Products" value={fmt(totalProducts)} align="right" valueClass={`text-base-content ${metricSize}`} />
        </KpiFooter>
      </KpiCard>

      {/* ── Ready ── */}
      <KpiCard className={cardBorder}>
        <KpiHeader
          icon={CheckCircle2}
          tone="green"
          title="Ready"
          right={<PctPill value={readyPct} className="bg-emerald-100 text-emerald-700" />}
        />
        <KpiValue value={fmt(readyRows)} unit="SO lines" tone="green" />
        <KpiRatioBar
          segments={[
            { value: readyRows, tone: "green", label: "Ready" },
            { value: totalRows - readyRows, tone: "neutral" },
          ]}
          className="[&>div:last-child]:bg-transparent"
        />
        <KpiFooter layout="flex">
          <KpiMetric label="Ready" value={`${fmt(ready?.po_bal ?? 0)} pcs`} valueClass={`text-emerald-600 ${metricSize}`} />
          <KpiMetric
            label="W/H F/G"
            value={`${fmtMoney(ready?.wh_fg_amount ?? 0)} THB`}
            align="right"
            valueClass={`text-emerald-600 ${metricSize}`}
          />
        </KpiFooter>
      </KpiCard>

      {/* ── Production Plan ── */}
      <KpiCard className={cardBorder}>
        <KpiHeader
          icon={Factory}
          tone="red"
          title="Production Plan"
          right={<PctPill value={planPct} className="bg-rose-100 text-rose-700" />}
        />
        <KpiValue value={fmt(planRows)} unit="SO lines" tone="red" />
        <KpiRatioBar
          segments={[
            { value: planRows, tone: "red", label: "Production Plan" },
            { value: totalRows - planRows, tone: "neutral" },
          ]}
          className="[&>div:last-child]:bg-transparent"
        />
        <KpiFooter layout="flex">
          <KpiMetric
            label="Net Req"
            value={`${fmt(plan?.net_required_pcs ?? 0)} pcs`}
            valueClass={`text-rose-600 ${metricSize}`}
          />
          <KpiMetric
            label="Output"
            value={`${fmtMoney(plan?.output_amount ?? 0)} THB`}
            align="right"
            valueClass={`text-rose-600 ${metricSize}`}
          />
        </KpiFooter>
      </KpiCard>

      {/* ── PO Return: 2Z (so return) + OPR marked by a planner (skipped); neither is calculated ── */}
      <KpiCard className={cardBorder}>
        <KpiHeader
          icon={CornerUpLeft}
          tone="violet"
          title="PO Return"
          right={
            pendingTotal > 0 ? (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold leading-none text-amber-800 border border-amber-200 tabular-nums shrink-0">
                {pendingTotal} pending
              </span>
            ) : undefined
          }
        />
        <KpiValue value={fmt(excludedRows)} unit="SO lines" tone="violet" />
        <KpiFooter layout="flex">
          <KpiMetric
            label={`2Z (${fmt(returnOnlyRows)})`}
            value={`${fmt(totalReturn)} pcs`}
            valueClass={`text-violet-600 ${metricSize}`}
          />
          <KpiMetric
            label={`OPR (${fmt(skippedRows)})`}
            value={`${fmt(skippedPo)} pcs`}
            valueClass={`text-violet-600 ${metricSize}`}
            align="right"
          />
        </KpiFooter>
      </KpiCard>

      {/* ── Last Calculated ── */}
      <KpiCard className={cardBorder}>
        <KpiHeader icon={Clock} tone="blue" title="Last Calculated" />
        <KpiValue value={hasUpdated ? updatedAt.slice(11, 16) : "-"} />
        <KpiFooter layout="flex">
          <KpiMetric label="Date" value={hasUpdated ? toDMY(updatedAt) : "No data yet"} valueClass={`text-base-content ${metricSize}`} />
          <KpiMetric
            label="Day"
            value={hasUpdated ? dayjs(updatedAt.slice(0, 10)).format("dddd") : "-"}
            align="right"
            valueClass={`text-base-content ${metricSize}`}
          />
        </KpiFooter>
      </KpiCard>
    </div>
  );
};

export default memo(SummaryCards);
