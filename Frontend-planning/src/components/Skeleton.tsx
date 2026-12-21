/**
 * Skeleton loaders: grey placeholder shapes with DaisyUI's `skeleton` shimmer, shown while a page's
 * first data is loading (not on background refreshes, which keep the old data on screen).
 *
 * Building blocks: `Skeleton` (one shape), `SkeletonText`, `SkeletonKpiCards`, `SkeletonTable`,
 * `SkeletonChart`, and `PageSkeleton` (filter bar + KPI cards + table) for a whole page.
 * Every composite is wrapped in `SkeletonRegion`, which tells screen readers "Loading…".
 *
 * For an MUI DataGrid, use its own skeleton overlay instead (rows follow the real columns),
 * with DATA_GRID_SKELETON from components/skeletonConfig.ts:
 *   loading={loading && rows.length === 0}
 *   slotProps={{ loadingOverlay: DATA_GRID_SKELETON }}
 */
import type { CSSProperties, ReactNode } from "react";

/** One placeholder shape. Size it with className (h-4 w-24, rounded-full, …). */
export const Skeleton = ({ className = "", style }: { className?: string; style?: CSSProperties }) => (
  <div aria-hidden className={`skeleton rounded-md ${className}`} style={style} />
);

/** Marks a group of skeletons as one loading region for assistive technology. */
export const SkeletonRegion = ({
  label = "Loading…",
  className = "",
  children,
}: {
  label?: string;
  className?: string;
  children: ReactNode;
}) => (
  <div role="status" aria-live="polite" aria-busy="true" className={className}>
    <span className="sr-only">{label}</span>
    {children}
  </div>
);

// Fixed widths, so lines look like text of different lengths but do not jump between renders.
const LINE_WIDTHS = ["w-full", "w-11/12", "w-4/5", "w-2/3", "w-3/4", "w-5/6"];

/** A few lines of text; the last line is shorter. */
export const SkeletonText = ({ lines = 3, className = "" }: { lines?: number; className?: string }) => (
  <div aria-hidden className={`flex flex-col gap-2 ${className}`}>
    {Array.from({ length: lines }, (_, i) => (
      <Skeleton key={i} className={`h-3 ${i === lines - 1 && lines > 1 ? "w-1/2" : LINE_WIDTHS[i % LINE_WIDTHS.length]}`} />
    ))}
  </div>
);

/** A row of KPI cards in the shape of components/KpiCard. */
export const SkeletonKpiCards = ({
  count = 4,
  className = "",
  label,
}: {
  count?: number;
  /** Grid classes; defaults to 2 columns, 4 on wide screens. */
  className?: string;
  label?: string;
}) => (
  <SkeletonRegion label={label} className={className || "grid grid-cols-2 gap-3 lg:grid-cols-4"}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-base-300 bg-base-100 px-3.5 py-3 shadow-xs">
        <div className="flex items-center gap-2">
          <Skeleton className="h-5 w-5 shrink-0" />
          <Skeleton className="h-3 w-24" />
        </div>
        <Skeleton className="h-6 w-20" />
        <Skeleton className="h-2.5 w-32" />
      </div>
    ))}
  </SkeletonRegion>
);

/** A table: a header row and body rows with `cols` cells each. */
export const SkeletonTable = ({
  rows = 8,
  cols = 6,
  className = "",
  label,
  bordered = true,
  rowHeight = "h-10",
}: {
  rows?: number;
  cols?: number;
  className?: string;
  label?: string;
  /** Draw the card border around the table (off when the parent already has one). */
  bordered?: boolean;
  /** Tailwind height class of each body row. */
  rowHeight?: string;
}) => (
  <SkeletonRegion
    label={label}
    className={`overflow-hidden ${bordered ? "rounded-2xl border border-base-300 bg-base-100 shadow-xs" : ""} ${className}`}
  >
    <div className="flex items-center gap-4 border-b border-base-300 bg-base-200/50 px-4 py-2.5">
      {Array.from({ length: cols }, (_, c) => (
        <Skeleton key={c} className={`h-3 ${c === 0 ? "w-28" : "flex-1"}`} />
      ))}
    </div>
    {Array.from({ length: rows }, (_, r) => (
      <div key={r} className={`flex items-center gap-4 border-b border-base-200 px-4 last:border-b-0 ${rowHeight}`}>
        {Array.from({ length: cols }, (_, c) => (
          <Skeleton
            key={c}
            className={`h-3 ${c === 0 ? "w-28" : "flex-1"}`}
            // Vary the cells a little so the rows do not look like one block
            style={c === 0 ? undefined : { maxWidth: `${55 + ((r * 7 + c * 13) % 40)}%` }}
          />
        ))}
      </div>
    ))}
  </SkeletonRegion>
);

/** A chart area: a title and bars of different heights. */
export const SkeletonChart = ({
  height = 280,
  bars = 12,
  className = "",
  label,
  bordered = true,
}: {
  height?: number;
  bars?: number;
  className?: string;
  label?: string;
  bordered?: boolean;
}) => (
  <SkeletonRegion
    label={label}
    className={`flex flex-col gap-4 ${bordered ? "rounded-2xl border border-base-300 bg-base-100 p-4 shadow-xs" : ""} ${className}`}
  >
    <div className="flex items-center justify-between">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-6 w-24 rounded-full" />
    </div>
    <div className="flex items-end gap-2" style={{ height }}>
      {Array.from({ length: bars }, (_, i) => (
        <Skeleton key={i} className="flex-1 rounded-b-none" style={{ height: `${35 + ((i * 37) % 60)}%` }} />
      ))}
    </div>
  </SkeletonRegion>
);

/** A filter bar: a row of input-sized shapes and a button. */
export const SkeletonFilterBar = ({ fields = 4, className = "" }: { fields?: number; className?: string }) => (
  <div aria-hidden className={`flex flex-wrap items-center gap-3 rounded-2xl border border-base-300 bg-base-100 px-4 py-3 shadow-xs ${className}`}>
    {Array.from({ length: fields }, (_, i) => (
      <Skeleton key={i} className="h-9 w-40" />
    ))}
    <Skeleton className="ml-auto h-9 w-24 rounded-full" />
  </div>
);

/** A whole page: filter bar, KPI cards and a table. Used while a page's code is loading. */
export const PageSkeleton = ({ label = "Loading page…" }: { label?: string }) => (
  <SkeletonRegion label={label} className="flex w-full flex-col gap-3">
    <SkeletonFilterBar />
    <SkeletonKpiCards label="" />
    <SkeletonTable rows={10} label="" />
  </SkeletonRegion>
);
