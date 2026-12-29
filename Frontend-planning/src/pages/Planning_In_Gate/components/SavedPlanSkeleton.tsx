import { Skeleton, SkeletonRegion, SkeletonTable } from "@/components/Skeleton";

/** First load of the day view: the summary cards, then the gate bar, its controls and the queue table. */
export const SavedPlanSkeleton = () => (
  <SkeletonRegion label="Loading saved plan…" className="flex flex-col gap-2.5">
    {/* Summary cards: lines, day shift, night shift, queue, output */}
    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
      {Array.from({ length: 5 }, (_, i) => <div key={i} className="flex items-start gap-3 rounded-2xl border border-base-300 bg-base-100 p-4 shadow-xs">
        <Skeleton className="size-10 rounded-xl" />
        <div className="flex flex-col gap-3 pt-1.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-5 w-32" />
        </div>
      </div>)}
    </div>

    <div className="rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-hidden">
      {/* Gate bar on the left, date and history on the right */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className="inline-flex h-8 items-center gap-1 rounded-lg border border-base-300 p-1">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className={`h-full rounded-md ${i === 0 ? "w-14 bg-[#316be8]/25" : "w-12"}`} />)}
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-32 rounded-lg" />
          <Skeleton className="h-8 w-20 rounded-lg" />
        </div>
      </div>
      <div className="p-4 sm:p-5">
        <SkeletonTable label="" rows={8} cols={8} rowHeight="h-14" className="rounded-xl border border-base-300" bordered={false} />
      </div>
    </div>
  </SkeletonRegion>
);
