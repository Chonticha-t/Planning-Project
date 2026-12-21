const HISTORY_LIMIT = 50;

// Match the board's source priority so the first saved reorder has a real previous position.
const priorityOf = (row) => {
  const process = row.proc_disp?.trim().toUpperCase();
  const gate = row.current_gate?.trim().toUpperCase();
  const state = row.gate_state === "in_gate" ? 0 : row.gate_state === "coming" ? 1 : row.gate_state === "need_wip" ? 2 : 3;
  const remaining = row.rem_proc_in_gate;
  return [state, process && gate && process === gate ? 0 : 1,
    typeof remaining === "number" && Number.isInteger(remaining) && remaining >= 0 ? -remaining : null,
    Number.isInteger(row.pri) && row.pri >= 0 ? row.pri : null];
};
const compareNullable = (a, b) => a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;
const comparePriority = (a, b) => a[0] - b[0] || a[1] - b[1] || compareNullable(a[2], b[2]) || compareNullable(a[3], b[3]);

const boardPositions = (cards, order = []) => {
  const groups = new Map();
  for (const card of cards) {
    const groupKey = JSON.stringify([card.gate, card.plannedDate]);
    const group = groups.get(groupKey) ?? new Map();
    const label = card.lotNo?.trim() || "Need WIP";
    const id = JSON.stringify([card.gate, card.plannedDate, card.kind, card.kind === "lot" ? label : card.workKey]);
    const priority = card.allocations.map(priorityOf).reduce((best, next) => comparePriority(next, best) < 0 ? next : best);
    const item = group.get(id) ?? { id, label, kind: card.kind, priority, sourceIds: [] };
    if (comparePriority(priority, item.priority) < 0) item.priority = priority;
    item.sourceIds.push(card.id);
    group.set(id, item);
    groups.set(groupKey, group);
  }
  const overrides = new Map(order.map((group) => [JSON.stringify([group.gate, group.date]), group.cardIds]));
  const positions = new Map();
  const orderedGroups = new Map();
  for (const [key, group] of groups) {
    const ids = overrides.get(key) ?? [];
    const ranks = new Map(ids.map((id, index) => [id, index]));
    const sorted = [...group.values()].sort((a, b) =>
      (ranks.get(a.id) ?? ids.length) - (ranks.get(b.id) ?? ids.length)
      || comparePriority(a.priority, b.priority)
      || Number(a.kind !== "lot") - Number(b.kind !== "lot")
      || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    orderedGroups.set(key, sorted.map((item) => item.id));
    sorted.forEach((item, index) => {
      for (const id of item.sourceIds) positions.set(id, { boardId: item.id, position: index + 1 });
    });
  }
  return { positions, groups: orderedGroups };
};

/**
 * Return the minimal set of board IDs that changed relative order within their (gate, date) group.
 * Cards that only shifted because another card entered, left, or jumped past them belong to the
 * Longest Increasing Subsequence (LIS) of the staying cards and are excluded as ripple shifts.
 */
const findReorderedBoardIds = (beforeGroups, afterGroups) => {
  const reordered = new Set();
  for (const [groupKey, afterIds] of afterGroups) {
    const beforeIds = beforeGroups.get(groupKey);
    if (!beforeIds || beforeIds.length < 2 || afterIds.length < 2) continue;
    const afterSet = new Set(afterIds);
    const oldRank = new Map();
    let rank = 0;
    for (const id of beforeIds) {
      if (afterSet.has(id)) oldRank.set(id, rank++);
    }
    if (rank < 2) continue;
    const stayingAfter = afterIds.filter((id) => oldRank.has(id));
    const seq = stayingAfter.map((id) => oldRank.get(id));

    // Patience sorting LIS on oldRank indices: replacing tails[pos] with a smaller oldRank breaks
    // adjacent-swap ties in favour of attributing the reorder to the card promoted upward.
    const tails = [];
    const prev = new Int32Array(seq.length).fill(-1);
    for (let i = 0; i < seq.length; i++) {
      const value = seq[i];
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (seq[tails[mid]] < value) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0) prev[i] = tails[lo - 1];
      tails[lo] = i;
    }
    if (tails.length === stayingAfter.length) continue;

    const kept = new Set();
    for (let i = tails[tails.length - 1]; i !== -1; i = prev[i]) {
      kept.add(stayingAfter[i]);
    }
    for (const id of stayingAfter) {
      if (!kept.has(id)) reordered.add(id);
    }
  }
  return reordered;
};

/**
 * The server derives saved changes; client-supplied names, timestamps and audit events are never trusted.
 * metadata: { eventId ("FVAC:r3"), revision, changedBy, changedAt, note }.
 */
const collectNightIds = (order = []) => {
  const ids = new Set();
  for (const group of order ?? []) {
    for (const id of group?.nightCardIds ?? []) ids.add(id);
  }
  return ids;
};

const buildSavedMoveHistory = (before, after, beforeOrder, afterOrder, previousHistory, metadata) => {
  const previous = new Map(before.map((card) => [card.id, card]));
  const oldBoard = boardPositions(before, beforeOrder);
  const newBoard = boardPositions(after, afterOrder);
  const reorderedIds = findReorderedBoardIds(oldBoard.groups, newBoard.groups);
  const beforeNight = collectNightIds(beforeOrder);
  const afterNight = collectNightIds(afterOrder);
  const history = Object.create(null);
  for (const card of after) {
    const older = Array.isArray(previousHistory?.[card.id]) ? previousHistory[card.id] : [];
    const old = previous.get(card.id);
    const from = oldBoard.positions.get(card.id);
    const to = newBoard.positions.get(card.id);
    const nightChanged = Boolean(from && to && beforeNight.has(to.boardId) !== afterNight.has(to.boardId));
    const kind = old && old.plannedDate !== card.plannedDate ? "date"
      : from && to && ((from.position !== to.position && reorderedIds.has(to.boardId)) || nightChanged) ? "reorder" : null;
    const defaultReorderNote = nightChanged
      ? (afterNight.has(to.boardId) ? "Moved to Night Shift" : "Moved to Day Shift")
      : "Reordered within the same day";
    const entries = kind ? [{
      id: `${metadata.eventId}:${kind}:${from.boardId}:${to.boardId}`,
      kind, fromDate: old.plannedDate, toDate: card.plannedDate,
      ...(kind === "reorder" ? { fromPosition: from.position, toPosition: to.position } : {}),
      changedBy: metadata.changedBy, changedAt: metadata.changedAt, revision: metadata.revision,
      note: metadata.note || (kind === "reorder" ? defaultReorderNote : "Arrival date changed"),
    }, ...older] : older;
    if (entries.length) history[card.id] = entries.slice(0, HISTORY_LIMIT);
  }
  return history;
};

module.exports = { buildSavedMoveHistory, findReorderedBoardIds, HISTORY_LIMIT };
