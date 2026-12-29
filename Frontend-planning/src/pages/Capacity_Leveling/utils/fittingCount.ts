/**
 * How many buttons of a row fit on one line, counted from the first. When some do not, the line also keeps room
 * for the "…" button (`more`) that holds them. All sizes are in px.
 */
export const fittingCount = (widths: readonly number[], more: number, gap: number, room: number): number => {
  // Widths are fractions of a pixel, so an exact fit may read a hair over.
  const limit = room + 0.5;
  const all = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (all <= limit) return widths.length;
  let used = more;
  let count = 0;
  for (const width of widths) {
    used += width + gap;
    if (used > limit) break;
    count += 1;
  }
  return count;
};
