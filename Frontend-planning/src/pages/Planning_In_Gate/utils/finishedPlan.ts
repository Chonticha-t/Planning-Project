import type { LotItem, Shift } from "../../Capacity_Leveling/types";
import type { FinishedEvidence } from "../hooks/useFinishedToday";
import { clockText, SHIFT_END, SHIFT_START, workMinute } from "./extraLines.ts";

const lotAtGate = (gate: string, lotNo: string) => JSON.stringify([gate, lotNo.trim()]);

/** The day's planned lots still waiting at the gate, in plan order: finished and passed lots are left out. */
export function waitingLots(planOrder: readonly LotItem[], finished: readonly FinishedEvidence[]): LotItem[] {
  const completed = new Set(finished.map((row) => lotAtGate(row.gate, row.lotNo)));
  return planOrder.filter((lot) => !lot.passedGate && !(lot.kind === "lot" && completed.has(lotAtGate(lot.gate, lot.label))));
}

export interface OutputRow {
  key: string;
  product: string;
  lotNo: string;
  sheets: number | null;
  nextGate: string;
  /** The shift it finished in, "D/S" or "N/S". */
  shift?: string;
  /** When the next gate scanned the lot in: "10:42". */
  time: string;
  /** The day it finished against its planned date in the current plan. */
  timing: "On plan" | "Late" | "Early" | "Not in plan";
  /** That date, "15/11"; every one of them when the lot is planned on several, "" when on none. */
  planned: string;
}

const dayMonth = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

/**
 * The lots that finished at one gate on the day, for the OUTPUT list under Lines, whatever day they were planned on.
 * `finished` also has the day's planned lots that finished on another day; those only leave the queue.
 * No line is given, because the scans do not say which machine ran the lot.
 * `gateLots` are the gate's cards of every date.
 */
export function gateOutput(gateLots: readonly LotItem[], finished: readonly FinishedEvidence[], date: string): OutputRow[] {
  const cardsByLot = new Map<string, LotItem[]>();
  for (const lot of gateLots) {
    if (lot.kind !== "lot") continue;
    const key = lotAtGate(lot.gate, lot.label);
    cardsByLot.set(key, [...(cardsByLot.get(key) ?? []), lot]);
  }
  return finished.filter((row) => row.workDate === date).map((row) => {
    const cards = cardsByLot.get(lotAtGate(row.gate, row.lotNo)) ?? [];
    const today = cards.find((lot) => lot.plannedDate === date);
    const dates = [...new Set(cards.map((lot) => lot.plannedDate))].sort();
    return {
      key: row.id, product: row.product, lotNo: row.lotNo.trim(), nextGate: row.nextGate, shift: row.shift,
      sheets: (today ?? (cards.length === 1 ? cards[0] : null))?.sheets ?? null,
      time: row.scannedAt.slice(11, 16),
      timing: today ? "On plan" : !dates.length ? "Not in plan" : dates[0] < date ? "Late" : "Early",
      planned: dates.map(dayMonth).join(", "),
    };
  });
}

export interface OutputHour {
  from: string;
  to: string;
  /** Oldest first; empty for a quiet spell, which can be several hours long. */
  rows: OutputRow[];
  /** The hour running now. */
  now: boolean;
}

/** The hour a factory minute falls in, counted on past midnight (25 = 01:00). */
const hourOf = (minute: number) => Math.floor(minute / 60);

/**
 * One shift's OUTPUT hour by hour, from the shift's start to its last lot, or to the hour now while it runs:
 * the hours after the last lot of an ended shift say nothing, since it may not have worked them.
 * `now` is the factory minute on today's board, else null.
 */
export function outputHours(rows: readonly OutputRow[], shift: Shift, now: number | null): OutputHour[] {
  const byHour = new Map<number, OutputRow[]>();
  for (const row of [...rows].sort((a, b) => workMinute(a.time) - workMinute(b.time))) {
    const hour = hourOf(workMinute(row.time));
    byHour.set(hour, [...(byHour.get(hour) ?? []), row]);
  }
  const current = now !== null && now >= SHIFT_START[shift] && now < SHIFT_END[shift] ? hourOf(now) : null;
  const seen = [...byHour.keys(), ...(current === null ? [] : [current])];
  const hours: OutputHour[] = [];
  let quiet = false;
  for (let hour = Math.min(hourOf(SHIFT_START[shift]), ...seen); hour <= Math.max(...seen); hour++) {
    const own = byHour.get(hour) ?? [];
    const to = clockText((hour + 1) * 60);
    const wasQuiet = quiet;
    quiet = own.length === 0 && hour !== current;
    if (quiet && wasQuiet) hours[hours.length - 1].to = to;
    else hours.push({ from: clockText(hour * 60), to, rows: own, now: hour === current });
  }
  return hours;
}
