/**
 * When the calendar day changes on an open page (a TV left on overnight), a view that was on the old
 * today follows to the new one; a date or month the user picked stays.
 */
export const followToday = (
  previousToday: string,
  nextToday: string,
  view: { date: string; month: string },
): { date: string; month: string } => ({
  date: view.date === previousToday ? nextToday : view.date,
  month: view.month === previousToday.slice(0, 7) ? nextToday.slice(0, 7) : view.month,
});
