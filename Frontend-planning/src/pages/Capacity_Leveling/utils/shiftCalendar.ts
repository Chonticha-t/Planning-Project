import type { CapacityDay, LevelingData, Shift } from "../types";

export type ShiftOff = { label: string; reason: string };

/**
 * Why one board shift takes no work on a date, or null while it is open or its capacity is unknown.
 * "Holiday" means tbl_date marks that shift as Holiday and no Special Day reopened it.
 */
export const shiftOff = (
  data: Pick<LevelingData, "days">,
  capacity: CapacityDay | undefined,
  date: string,
  shift: Shift,
): ShiftOff | null => {
  const cell = capacity?.shifts?.[shift];
  if (!cell || cell.open) return null;
  const name = shift === "day" ? "Day Shift" : "Night Shift";
  const calendar = data.days.find((day) => day.date === date)?.shifts;
  if (calendar?.[shift] === false) {
    return {
      label: "Off · Holiday",
      reason: `${name} is a holiday in the factory calendar, so no work is planned in it. Set a Special Day in Capacity Configuration to open it.`,
    };
  }
  return {
    label: "Off",
    reason: `${name} is closed by Capacity Configuration (shift turned off or a Special Day set to Off), so no work is planned in it.`,
  };
};
