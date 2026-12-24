import { fpcLineOf, SMT_GATES, type FpcLine } from "../../Planning_Summary_Gate/utils/gateUnits.ts";

export interface GateSection {
  id: FpcLine | "SMT";
  label: string;
  gates: string[];
}

const SECTIONS: readonly Pick<GateSection, "id" | "label">[] = [
  { id: "EFPC_GEN", label: "FPC-GEN" },
  { id: "EFPC_AUTO", label: "FPC-AUTO" },
  { id: "EFPC_NON", label: "FPC-NON" },
  { id: "SMT", label: "SMT" },
];

/** The gates by production line, each line in the given order; a line without gates is left out. */
export const gateSections = (gates: readonly string[]): GateSection[] =>
  SECTIONS
    .map((section) => ({
      ...section,
      gates: gates.filter((gate) => (SMT_GATES.has(gate) ? "SMT" : fpcLineOf(gate)) === section.id),
    }))
    .filter((section) => section.gates.length > 0);
