import { Skeleton, SkeletonRegion, SkeletonTable } from "@/components/Skeleton";

/** First load of the day view: the summary card, then the gate bar, its controls and the queue table. */
export const SavedPlanSkeleton = () => (
  <SkeletonRegion label="Loading saved plan…" className="flex flex-col gap-2.5">
    {/* Summary card: plan, lines, shifts | lots and priorities */}
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-2xl border border-base-300 bg-base-100 px-4 py-3 shadow-xs sm:px-5">
      <div className="flex items-center gap-5">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-3 w-28" />
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="h-3 w-12" />
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-6 w-16 rounded-md" />)}
      </div>
    </div>

    <div className="rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-hidden">
      {/* Gate bar on the left, layout, date and history on the right */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className="inline-flex h-8 items-center gap-1 rounded-lg border border-base-300 p-1">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className={`h-full rounded-md ${i === 0 ? "w-14 bg-[#316be8]/25" : "w-12"}`} />)}
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-28 rounded-lg" />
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
