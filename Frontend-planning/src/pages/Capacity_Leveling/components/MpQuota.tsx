import React from "react";

/** "Line 2/3" with a small bar: what the shift uses of the gate's lines or people. `total` null = no limit: people not
 *  entered, or no max lines. */
export const MpQuota: React.FC<{ label: "Line" | "People"; used: number; total: number | null }> = ({ label, used, total }) => (
  <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap tabular-nums"
    title={total === null ? `${label}: ${used} used. Not entered in Capacity Configuration, so there is no limit.` : `${label}: ${used} of ${total} used, ${Math.max(0, total - used)} left`}>
    <span className="text-base-content/60">{label}</span>
    <span className="font-bold text-base-content">{used}/{total ?? "–"}</span>
    <span aria-hidden className="h-1 w-7 shrink-0 overflow-hidden rounded-full bg-slate-200">
      <span className="block h-full rounded-full bg-[#4f46e5]" style={{ width: `${total ? Math.min(100, (used / total) * 100) : 0}%` }} />
    </span>
    {total !== null && <span className="text-base-content/50">{Math.max(0, total - used)} left</span>}
  </span>
);
