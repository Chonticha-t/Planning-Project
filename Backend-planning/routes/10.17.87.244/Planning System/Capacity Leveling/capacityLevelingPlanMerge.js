// Pure helpers for saving one revision per gate (no database access).
const { arrivalWorkKey, isDate } = require("./capacityLeveling");
const { boardIdOf } = require("./capacityLevelingStore");

const finiteNonNegative = (value) => {
  const num = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(num) && num >= 0 ? num : null;
};
const finitePositive = (value) => {
  const num = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(num) && num > 0 ? num : null;
};

const cardBoardId = (card) => boardIdOf(card.gate, card.plannedDate, card.kind, card.lotNo, card.workKey);

/** Summary Gate rows of each board card, keyed like card.id (`${workKey}|${gate}`). */
function cardRowsById(sourceRows) {
  const rows = new Map();
  sourceRows.forEach((row, index) => {
    if (row.gate_state === "passed" || !isDate(row.arrive_by)) return;
    const id = `${arrivalWorkKey(row, index)}|${row.gate_name}`;
    const list = rows.get(id) ?? [];
    list.push(row);
    rows.set(id, list);
  });
  return rows;
}

const minInteger = (values) => {
  const list = values.filter(Number.isInteger);
  return list.length ? Math.min(...list) : null;
};
const statusFrom = (rows, field) => {
  const active = rows.find((row) => row[field("gate_state")] === "in_gate") ?? rows[0];
  const remaining = active[field("rem_proc_in_gate")];
  return {
    gate_state_at_save: rows.some((row) => row[field("gate_state")] === "in_gate") ? "in_gate" : rows[0][field("gate_state")] ?? null,
    current_gate_at_save: active[field("current_gate")] ?? null,
    proc_disp_at_save: active[field("proc_disp")] ?? null,
    rem_proc_in_gate_at_save: Number.isInteger(remaining) ? remaining : null,
    pri_at_save: minInteger(rows.map((row) => row[field("pri")])),
  };
};
const liveStatus = (rows) => statusFrom(rows, (name) => name);
// Rows merged from a saved baseline carry saved_* fields: keep them for days the planner did not order.
const carriedStatus = (rows) => (rows[0].saved_gate_state === undefined ? liveStatus(rows)
  : statusFrom(rows, (name) => `saved_${name}`));
const NO_STATUS = { gate_state_at_save: null, current_gate_at_save: null, proc_disp_at_save: null,
  rem_proc_in_gate_at_save: null, pri_at_save: null };

/**
 * One capacity_leveling_revision_card row per board card of one gate. Days with a saved board
 * order record each card's position and the live status it was ordered on; other days keep the
 * status recorded earlier, as the previous snapshot rows did.
 */
function buildRevisionCards(gateCards, order, rowsByCard) {
  const orderedGroups = new Set(order.map((group) => `${group.gate}|${group.date}`));
  const positions = new Map();
  for (const group of order) group.cardIds.forEach((id, index) => positions.set(id, index + 1));
  return gateCards.map((card) => {
    const rows = rowsByCard.get(card.id) ?? [];
    const ordered = orderedGroups.has(`${card.gate}|${card.plannedDate}`);
    return {
      card_key: card.workKey,
      card_kind: card.kind,
      lot_no: card.kind === "lot" ? String(card.lotNo).trim() : null,
      prd_name: String(card.prdName ?? "").trim() || "(unknown)",
      item: card.item ?? null,
      due_date: isDate(card.dueDate) ? card.dueDate : null,
      process_group: card.processGroup || null,
      next_gate: card.nextGate || null,
      qty_pcs: finiteNonNegative(card.qty),
      qty_sheets: finiteNonNegative(card.sheets),
      pcs_per_sheet: finitePositive(card.allocations?.[0]?.pcs_per_sheet),
      source_arrive_date: card.baseDate,
      planned_date: card.plannedDate,
      manual_position: ordered ? positions.get(cardBoardId(card)) ?? null : null,
      ...(rows.length ? (ordered ? liveStatus(rows) : carriedStatus(rows)) : NO_STATUS),
    };
  });
}

/** Comparable fingerprint of a gate: which cards, on which day, in which planner position. */
const cardsSignature = (cards) => cards
  .map((card) => `${card.card_key}\u0000${card.planned_date}\u0000${card.manual_position ?? ""}`)
  .sort().join("\n");

/** Comparable fingerprint of manual Night Shift placements across days of a gate. */
const shiftOverridesSignature = (order = []) => (Array.isArray(order) ? order : [])
  .flatMap((group) => {
    const night = Array.isArray(group?.nightCardIds) ? [...new Set(group.nightCardIds)].sort() : [];
    return night.length > 0 ? [`${group.gate}\u0000${group.date}\u0000${night.join("\u0001")}`] : [];
  })
  .sort()
  .join("\n");

/** The audit rows of this save: the newest history entry of each card, when this save created it. */
function newChanges(gateCards, history, eventId) {
  return gateCards.flatMap((card) => {
    const entry = history?.[card.id]?.[0];
    if (!entry || !String(entry.id).startsWith(`${eventId}:`)) return [];
    return [{ card_key: card.workKey, change_type: entry.kind, from_date: entry.fromDate, to_date: entry.toDate,
      from_position: entry.fromPosition ?? null, to_position: entry.toPosition ?? null }];
  });
}

/**
 * Changes made by restoring an older revision, compared with the current one: date changes, and
 * reorders where both revisions placed the card by hand on the same day.
 */
function restoreChanges(restoredCards, currentCards) {
  const current = new Map(currentCards.map((card) => [card.card_key, card]));
  return restoredCards.flatMap((card) => {
    const before = current.get(card.card_key);
    if (!before) return [];
    if (before.planned_date !== card.planned_date) {
      return [{ card_key: card.card_key, change_type: "date", from_date: before.planned_date, to_date: card.planned_date,
        from_position: null, to_position: null }];
    }
    if (Number.isInteger(before.manual_position) && Number.isInteger(card.manual_position)
      && before.manual_position !== card.manual_position) {
      return [{ card_key: card.card_key, change_type: "reorder", from_date: card.planned_date, to_date: card.planned_date,
        from_position: before.manual_position, to_position: card.manual_position }];
    }
    return [];
  });
}

/** A gate's part of a full board view: its cards, rows, order and capacity only. */
function gateView(view, gate, revisions = []) {
  const pickGate = (grid) => (grid && typeof grid === "object" && Object.prototype.hasOwnProperty.call(grid, gate)
    ? { [gate]: grid[gate] } : {});
  const byGroup = (groups) => Object.fromEntries(Object.entries(groups).map(([group, grid]) => [group, pickGate(grid)]));
  const gateOrder = (view.boardCardOrder ?? []).filter((group) => group.gate === gate);
  const gateShiftOverrides = gateOrder
    .filter((group) => Array.isArray(group.nightCardIds) && group.nightCardIds.length > 0)
    .map((group) => ({ gate: group.gate, date: group.date, nightCardIds: [...group.nightCardIds] }));
  return {
    ...view,
    gates: (view.gates ?? []).filter((item) => item.gate === gate),
    capacity: pickGate(view.capacity),
    requiredCapacity: pickGate(view.requiredCapacity),
    ...(view.capacityByGroup ? { capacityByGroup: byGroup(view.capacityByGroup) } : {}),
    ...(view.requiredCapacityByGroup ? { requiredCapacityByGroup: byGroup(view.requiredCapacityByGroup) } : {}),
    cards: (view.cards ?? []).filter((card) => card.gate === gate),
    orphanMoves: (view.orphanMoves ?? []).filter((move) => (move.gate ?? move.gate_name) === gate),
    arrivalRows: (view.arrivalRows ?? []).filter((row) => row.gate_name === gate),
    boardCardOrder: gateOrder,
    ...(gateShiftOverrides.length > 0 ? { boardShiftOverrides: gateShiftOverrides } : {}),
    revisions,
  };
}

/** A new baseline: the Summary Gate rows of one gate as used by this save, with their card keys. */
const baselineRowsFor = (gate, sourceRows) => sourceRows
  .flatMap((row, index) => (row.gate_name === gate
    ? [{
        ...row,
        // Keep each SO allocation's own Summary Gate arrival date in the baseline table so
        // Lot Detail can still display original per-due arrival dates after future saves.
        arrive_by: isDate(row.original_arrive_by) ? row.original_arrive_by : row.arrive_by,
        card_key: arrivalWorkKey(row, index),
      }]
    : []))
  .map((row, index) => ({ ...row, row_no: index + 1 }));

module.exports = {
  cardRowsById, buildRevisionCards, cardsSignature, shiftOverridesSignature, newChanges, restoreChanges, gateView, baselineRowsFor,
  finiteNonNegative, finitePositive,
};
