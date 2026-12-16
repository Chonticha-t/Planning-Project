export const FACTORY_TIME_ZONE = "Asia/Bangkok";
export const FACTORY_DAY_START = "08:00:00";

/**
 * Compute the active factory work date (YYYY-MM-DD), rolling over at 08:00 Asia/Bangkok
 * to match gate_output_log.work_date and Monthly Summary (so Night Shift 00:00–07:59 stays
 * on the evening's work date).
 */
export const factoryWorkDate = (
  now: Date = new Date(),
  dayStart: string = FACTORY_DAY_START,
  timeZone: string = FACTORY_TIME_ZONE,
): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  if (`${parts.hour}:${parts.minute}:${parts.second}` >= dayStart) return localDate;
  const previous = new Date(`${localDate}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
};

/**
 * When the factory day rolls over on an open page (e.g. a TV left on overnight, rolling at 08:00),
 * a view that was on the old today follows to the new one; a date or month the user picked stays.
 */
export const followToday = (
  previousToday: string,
  nextToday: string,
  view: { date: string; month: string },
): { date: string; month: string } => ({
  date: view.date === previousToday ? nextToday : view.date,
  month: view.month === previousToday.slice(0, 7) ? nextToday.slice(0, 7) : view.month,
});
