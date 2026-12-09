const {
  SHIFTS, dateRange, occupancyCalendarRange, buildArrivalCards, shiftMinutesPerMachine,
  capacityGrid, capacityGridsByGroup, arrivalWorkKey, isDate, resolveBoardCardOrder, ValidationError,
} = require("./capacityLeveling");

// Build both the live response and the saved view from server-owned inputs.
async function buildLevelingView({ sourceRows, moves, config, configByGroup = null, today, start, end, loadCalendar,
  history = {}, order = [], revisions = [], legacy = false, calculationMethod }) {
  const { cards, orphanMoves, undated, duplicates } = buildArrivalCards(sourceRows, moves, today, config);
  const range = occupancyCalendarRange(cards, start, end);
  for (const card of cards) {
    for (const candidate of [card.plannedDate, card.baseDate]) {
      if (!isDate(candidate)) continue;
      if (candidate < range.start) range.start = candidate;
      if (candidate > range.end) range.end = candidate;
    }
  }
  if (Date.parse(`${range.end}T00:00:00Z`) - Date.parse(`${range.start}T00:00:00Z`) > 3660 * 86400000) {
    throw new ValidationError("The planning dates exceed the supported ten-year calendar range.");
  }
  const maxLead = cards.reduce((max, card) => Math.max(max, card.leadDays || 1), 1);
  range.end = new Date(Date.parse(`${range.end}T00:00:00Z`) + (maxLead * 7 + 14) * 86400000).toISOString().slice(0, 10);
  const { calendar } = await loadCalendar(range.start, range.end);
  // Capacity opens each shift by its own tbl_date result; lead-time counting (calendarDays) stays per day.
  const calendarDay = (date) => ({ date, isWorking: calendar.isWorking(date), shifts: calendar.shiftsOpen(date) });
  const days = dateRange(start, end).map(calendarDay);
  const calendarDays = dateRange(range.start, range.end).map((date) => ({ date, isWorking: calendar.isWorking(date) }));
  const capacityDateSet = new Set(days.map((day) => day.date));
  for (const card of cards) {
    if (isDate(card.plannedDate)) capacityDateSet.add(card.plannedDate);
  }
  const capacityDays = [...capacityDateSet].sort().map(calendarDay);
  const capResult = configByGroup
    ? capacityGridsByGroup(configByGroup, config, capacityDays)
    : { combined: capacityGrid(config, capacityDays), byGroup: null };
  const reqCapResult = configByGroup
    ? capacityGridsByGroup(configByGroup, config, capacityDays, { includeOt: false })
    : { combined: capacityGrid(config, capacityDays, { includeOt: false }), byGroup: null };
  return {
    today, days, calendarDays,
    gates: config.map(({ gate, group, shifts }) => ({ gate, group,
      standardShiftMin: Object.fromEntries(SHIFTS.map((code) => [code, shiftMinutesPerMachine(shifts[code], code, false)])),
    })),
    capacity: capResult.combined,
    requiredCapacity: reqCapResult.combined,
    ...(capResult.byGroup ? { capacityByGroup: capResult.byGroup } : {}),
    ...(reqCapResult.byGroup ? { requiredCapacityByGroup: reqCapResult.byGroup } : {}),
    cards: cards.map((card) => ({ ...card, moveHistory: Array.isArray(history?.[card.id]) ? history[card.id] : [] })),
    orphanMoves, undatedCount: undated,
    arrivalRows: sourceRows.map((row, index) => ({ ...row, workKey: arrivalWorkKey(row, index) })),
    undatedArrivalCount: sourceRows.filter((row) => !isDate(row.arrive_by)).length,
    loadBasis: "summary_gate_arrivals_v1", duplicateWorkCount: duplicates, calculationMethod,
    legacyPlanAvailable: Boolean(legacy), revisions,
    boardCardOrder: resolveBoardCardOrder(order, cards, today),
  };
}

module.exports = { buildLevelingView };
