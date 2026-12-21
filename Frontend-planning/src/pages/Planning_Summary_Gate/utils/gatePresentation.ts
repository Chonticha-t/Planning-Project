const GATE_LABELS: Record<string, string> = {
  FVAC: "VAC",
  // AT- gates are the FPC-AUTO line, shown next to the GEN gates of the same name.
  "AT-FVAC": "VAC (AUTO)",
  FADL: "LAM",
  "AT-FADL": "LAM (AUTO)",
  "AT-FIN": "FIN (AUTO)",
  // NON- gates are the FPC-NON line (NDB/NDN products).
  "NON-FADL": "LAM (NON)",
  "NON-FBLK": "FBLK (NON)",
  "NON-FIN": "FIN (NON)",
  MMOT: "MOT",
  MMOT1: "MOT",
  MBLK1: "MBLK",
};

// Keep API gate values unchanged; normalize labels only for presentation.
export const formatGateName = (gate?: string | null): string => {
  const name = gate?.replace(/\u00a0/g, " ").trim() ?? "";
  return GATE_LABELS[name.toUpperCase()] ?? name;
};

