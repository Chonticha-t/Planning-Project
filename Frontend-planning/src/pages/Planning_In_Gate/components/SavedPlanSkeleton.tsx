import { Skeleton, SkeletonRegion, SkeletonTable } from "@/components/Skeleton";

/** First load of the day view: gate tabs, the queue header and the queue table. */
export const SavedPlanSkeleton = () => (
  <SkeletonRegion label="Loading saved plan…" className="rounded-2xl bg-base-100 border border-base-300 shadow-xs overflow-hidden">
    <div className="flex gap-1 px-4 pt-3 bg-[#316be8]">
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="flex flex-col gap-1.5 rounded-t-lg px-5 py-2">
          <Skeleton className="h-3.5 w-14 bg-white/30" />
          <Skeleton className="h-2.5 w-20 bg-white/20" />
        </div>
      ))}
    </div>
    <div className="p-4 sm:p-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-base-200">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-5 w-24 rounded-full" />
          <Skeleton className="h-3 w-40" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-32 rounded-lg" />
          <Skeleton className="h-8 w-20 rounded-lg" />
        </div>
      </div>
      <Skeleton className="h-7 w-72 rounded-lg" />
      <SkeletonTable label="" rows={8} cols={8} rowHeight="h-14" className="rounded-xl border border-base-300" bordered={false} />
    </div>
  </SkeletonRegion>
);
