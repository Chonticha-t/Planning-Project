import { memo, type ReactNode } from "react";
import { Skeleton } from "@/components/Skeleton";
import { formatQty, type OverviewKpi } from "../utils/overviewView";

const Card = ({
  label,
  value,
  sub,
  valueClass = "text-[#2563eb]",
  dot,
  loading = false,
}: {
  label: string;
  value: string;
  sub: ReactNode;
  valueClass?: string;
  dot?: string;
  /** First load: skeleton bars in place of the number and the sub line */
  loading?: boolean;
}) => (
  <div className="flex min-w-0 flex-col gap-1 rounded-2xl bg-base-100 border border-base-content/9 shadow-xs px-4 py-3">
    <span className="flex items-center gap-1.5 text-[13px] font-semibold text-base-content/70">
      {dot && <span className={`size-2 rounded-full ${dot}`} aria-hidden="true" />}
      {label}
    </span>
    {loading ? (
      <>
        <Skeleton className="my-1 h-6 w-20" />
        <Skeleton className="h-3 w-32" />
      </>
    ) : (
      <>
        <span className={`text-2xl font-extrabold tabular-nums leading-tight ${valueClass}`}>{value}</span>
        <span className="truncate text-xs text-base-content/60">{sub}</span>
      </>
    )}
  </div>
);

interface OverviewKpiCardsProps {
  kpi: OverviewKpi;
  horizon: number;
  rangeText: string;
  endText: string;
  /** No data yet (first load): show skeleton values, not zeros */
  loading?: boolean;
}

const OverviewKpiCards = ({ kpi, horizon, rangeText, endText, loading = false }: OverviewKpiCardsProps) => (
  <div aria-busy={loading || undefined} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
    {loading && (
      <span role="status" className="sr-only">
        Loading summary…
      </span>
    )}
    <Card
      loading={loading}
      label="Products"
      value={formatQty(kpi.products)}
      sub="products with open SO"
    />
    <Card
      loading={loading}
      label={`SO Balance · ${horizon} days`}
      value={formatQty(kpi.po)}
      sub={`pcs due ${rangeText}`}
    />
    <Card
      loading={loading}
      label="Inventory (FG)"
      value={formatQty(kpi.fgStock)}
      sub="F/G + Unmovement"
    />
    <Card
      loading={loading}
      label="Ready"
      dot="bg-success"
      value={formatQty(kpi.enough)}
      valueClass="text-enough"
      sub={`products covered to ${endText}`}
    />
    <Card
      loading={loading}
      label="Net Req"
      dot="bg-error"
      value={formatQty(kpi.short)}
      valueClass="text-short"
      sub={`${formatQty(kpi.shortPcs)} pcs net req in total`}
    />
  </div>
);

export default memo(OverviewKpiCards);
