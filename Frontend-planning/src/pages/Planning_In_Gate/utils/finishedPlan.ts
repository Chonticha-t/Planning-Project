import type { LotItem } from "../../Capacity_Leveling/types";
import type { FinishedEvidence } from "../hooks/useFinishedToday";

const lotAtGate = (gate: string, lotNo: string) => JSON.stringify([gate, lotNo.trim()]);

/** The day's planned lots still waiting at the gate, in plan order: finished and passed lots are left out. */
export function waitingLots(planOrder: readonly LotItem[], finished: readonly FinishedEvidence[]): LotItem[] {
  const completed = new Set(finished.map((row) => lotAtGate(row.gate, row.lotNo)));
  return planOrder.filter((lot) => !lot.passedGate && !(lot.kind === "lot" && completed.has(lotAtGate(lot.gate, lot.label))));
}
