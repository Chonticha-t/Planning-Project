import type { CapacityDay } from "../../Capacity_Leveling/types";

export interface DayStepPlan {
  /** The factory calendar (tbl_date). */
  calendarDays: readonly { date: string; isWorking: boolean }[];
  /** The chosen gate's capacity by date; it already counts Special Days, so an opened holiday is not off. */
  capacity?: Readonly<Record<string, Pick<CapacityDay, "off"> | undefined>>;
  /** Dates with lots planned at the gate: always shown, even on a holiday. */
  scheduledDates: readonly string[];
}

/** Longest run of off days the arrows look past. */
const MAX_STEPS = 60;

const addDays = (date: string, days: number) => {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
};

/** The dates the ‹ › arrows go to: the nearest days the gate works or has lots. Without a calendar, the next day. */
export function dayStepper({ calendarDays, capacity, scheduledDates }: DayStepPlan): (date: string, step: 1 | -1) => string {
  const working = new Map(calendarDays.map((day) => [day.date, day.isWorking]));
  const scheduled = new Set(scheduledDates);
  const off = (date: string) => !scheduled.has(date) && (capacity?.[date]?.off ?? working.get(date) === false);
  return (date, step) => {
    for (let count = 1; count <= MAX_STEPS; count += 1) {
      const next = addDays(date, step * count);
      if (!off(next)) return next;
    }
    return addDays(date, step);
  };
}
