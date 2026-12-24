import type { GateSaveMode } from "../types";

/** The tag of a version by how it was saved, on Gate History and the Save dialog; a normal save has none. */
export const SAVE_MODE_BADGE: Record<GateSaveMode, { label: string; className: string } | null> = {
  normal: null,
  sync: { label: "Update Lots", className: "bg-sky-100 text-sky-800" },
  reset: { label: "Reset", className: "bg-rose-100 text-rose-800" },
  restore: { label: "Restored", className: "bg-violet-100 text-violet-800" },
};
