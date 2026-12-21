import type { SoPriority } from "../utils/lineBoard";

/** The same colours as the Priority column of Planning Summary. */
export const PRIORITY_STYLE: Partial<Record<SoPriority, { badge: string; text: string }>> = {
  Urgent: { badge: "bg-[#dc2626] text-white", text: "text-[#dc2626]" },
  High: { badge: "bg-[#facc15] text-black", text: "text-[#a16207]" },
  Top: { badge: "bg-[#2563eb] text-white", text: "text-[#2563eb]" },
};
