// Capacity Leveling v2 storage (tables created by `python manage.py capacity_leveling_v2`).
//
// Each gate is saved on its own. One save of one gate is a revision (FVAC r1, r2, ...) that
// stores who saved it, every card of the gate in plain columns, the Summary Gate rows it was
// planned on (baseline rows, kept with the revision that captured them) and an audit row per
// changed card. The current plan of a gate is its
// newest revision; nothing spans gates. This module reads revisions back into the shapes the
// router uses (locked arrival rows, moves, board card order and move history).
const { HISTORY_LIMIT } = require("./capacityLevelingHistory");

const REVISION_COLUMNS = `r.gate_name, r.revision_no, r.save_mode, r.restored_from_revision_no, r.baseline_revision_no,
  r.note, r.saved_by, r.saved_by_name, to_char(r.saved_at, 'YYYY-MM-DD HH24:MI') AS saved_at,
  r.card_count, r.moved_count, (r.view_data IS NOT NULL) AS has_snapshot,
  to_char(r.released_through_date, 'YYYY-MM-DD') AS released_through_date,
  r.view_data->'boardShiftOverrides' AS board_shift_overrides`;
// The newest revision of every gate is that gate's current plan.
const CURRENT_SQL = `SELECT DISTINCT ON (r.gate_name) ${REVISION_COLUMNS}
  FROM planning.capacity_leveling_revision r
  ORDER BY r.gate_name, r.revision_no DESC`;
const REVISION_SQL = `SELECT ${REVISION_COLUMNS} FROM planning.capacity_leveling_revision r
  WHERE r.gate_name = $1 AND r.revision_no = $2`;
const REVISIONS_SQL = `SELECT ${REVISION_COLUMNS} FROM planning.capacity_leveling_revision r
  WHERE r.gate_name = $1 AND ($2::integer IS NULL OR r.revision_no < $2)
  ORDER BY r.revision_no DESC LIMIT 51`;
const CARDS_SQL = `SELECT c.gate_name, c.card_key, c.card_kind, c.lot_no, c.prd_name, c.item,
    to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
    to_char(c.source_arrive_date, 'YYYY-MM-DD') AS source_arrive_date,
    to_char(c.planned_date, 'YYYY-MM-DD') AS planned_date,
    c.manual_position, c.process_group, c.next_gate,
    c.qty_pcs::float8 AS qty_pcs, c.qty_sheets::float8 AS qty_sheets, c.pcs_per_sheet::float8 AS pcs_per_sheet,
    c.gate_state_at_save, c.current_gate_at_save, c.proc_disp_at_save, c.rem_proc_in_gate_at_save, c.pri_at_save
  FROM planning.capacity_leveling_revision_card c
  WHERE c.gate_name = $1 AND c.revision_no = $2`;
// Same names and types as the live Summary Gate rows (WORKS_SQL).
const BASELINE_ROWS_SQL = `SELECT b.card_key, b.pri, b.gate_order, b.po_no, b.prd_name, b.item, b.lot_no,
    to_char(b.due_date, 'YYYY-MM-DD') AS due_date, b.status,
    b.pcs_per_sheet::float8 AS pcs_per_sheet, b.qty::float8 AS qty, b.sheets::float8 AS sheets,
    b.gate_name, b.gate_state, b.process_group, b.prd_category, b.current_gate, b.proc_disp, b.is_hold,
    b.rem_proc_in_gate, b.total_proc_in_gate,
    to_char(b.arrive_by, 'YYYY-MM-DD') AS arrive_by, to_char(b.must_out, 'YYYY-MM-DD') AS must_out,
    to_char(b.prev_arrive_by, 'YYYY-MM-DD') AS prev_arrive_by,
    to_char(b.next_arrive_by, 'YYYY-MM-DD') AS next_arrive_by,
    b.prev_gate, to_char(b.prev_must_out, 'YYYY-MM-DD') AS prev_must_out,
    b.next_gate, to_char(b.next_must_out, 'YYYY-MM-DD') AS next_must_out,
    b.lead_days, b.row_no
  FROM planning.capacity_leveling_baseline_row b
  WHERE b.gate_name = $1 AND b.revision_no = $2
  ORDER BY b.row_no`;
// Every change of the gate up to this revision, with who saved it.
const CHANGES_SQL = `SELECT ch.gate_name, ch.card_key, ch.change_type,
    to_char(ch.from_date, 'YYYY-MM-DD') AS from_date, to_char(ch.to_date, 'YYYY-MM-DD') AS to_date,
    ch.from_position, ch.to_position,
    r.revision_no, r.saved_by, r.saved_at, r.note
  FROM planning.capacity_leveling_change ch
  JOIN planning.capacity_leveling_revision r
    ON r.gate_name = ch.gate_name AND r.revision_no = ch.revision_no
  WHERE ch.gate_name = $1 AND ch.revision_no <= $2
  ORDER BY ch.revision_no DESC, ch.card_key`;
const CARDS_BATCH_SQL = `SELECT c.gate_name, c.card_key, c.card_kind, c.lot_no, c.prd_name, c.item,
    to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
    to_char(c.source_arrive_date, 'YYYY-MM-DD') AS source_arrive_date,
    to_char(c.planned_date, 'YYYY-MM-DD') AS planned_date,
    c.manual_position, c.process_group, c.next_gate,
    c.qty_pcs::float8 AS qty_pcs, c.qty_sheets::float8 AS qty_sheets, c.pcs_per_sheet::float8 AS pcs_per_sheet,
    c.gate_state_at_save, c.current_gate_at_save, c.proc_disp_at_save, c.rem_proc_in_gate_at_save, c.pri_at_save
  FROM planning.capacity_leveling_revision_card c
  JOIN unnest($1::varchar[], $2::integer[]) AS req(gate_name, revision_no)
    ON c.gate_name = req.gate_name AND c.revision_no = req.revision_no`;
const BASELINE_ROWS_BATCH_SQL = `SELECT b.card_key, b.pri, b.gate_order, b.po_no, b.prd_name, b.item, b.lot_no,
    to_char(b.due_date, 'YYYY-MM-DD') AS due_date, b.status,
    b.pcs_per_sheet::float8 AS pcs_per_sheet, b.qty::float8 AS qty, b.sheets::float8 AS sheets,
    b.gate_name, b.gate_state, b.process_group, b.prd_category, b.current_gate, b.proc_disp, b.is_hold,
    b.rem_proc_in_gate, b.total_proc_in_gate,
    to_char(b.arrive_by, 'YYYY-MM-DD') AS arrive_by, to_char(b.must_out, 'YYYY-MM-DD') AS must_out,
    to_char(b.prev_arrive_by, 'YYYY-MM-DD') AS prev_arrive_by,
    to_char(b.next_arrive_by, 'YYYY-MM-DD') AS next_arrive_by,
    b.prev_gate, to_char(b.prev_must_out, 'YYYY-MM-DD') AS prev_must_out,
    b.next_gate, to_char(b.next_must_out, 'YYYY-MM-DD') AS next_must_out,
    b.lead_days, b.row_no
  FROM planning.capacity_leveling_baseline_row b
  JOIN unnest($1::varchar[], $2::integer[]) AS req(gate_name, revision_no)
    ON b.gate_name = req.gate_name AND b.revision_no = req.revision_no
  ORDER BY b.gate_name, b.row_no`;
const CHANGES_BATCH_SQL = `SELECT ch.gate_name, ch.card_key, ch.change_type,
    to_char(ch.from_date, 'YYYY-MM-DD') AS from_date, to_char(ch.to_date, 'YYYY-MM-DD') AS to_date,
    ch.from_position, ch.to_position,
    r.revision_no, r.saved_by, r.saved_at, r.note
  FROM planning.capacity_leveling_change ch
  JOIN unnest($1::varchar[], $2::integer[]) AS req(gate_name, revision_no)
    ON ch.gate_name = req.gate_name AND ch.revision_no <= req.revision_no
  JOIN planning.capacity_leveling_revision r
    ON r.gate_name = ch.gate_name AND r.revision_no = ch.revision_no
  ORDER BY ch.gate_name, ch.revision_no DESC, ch.card_key`;
const VIEW_SQL = `SELECT view_data FROM planning.capacity_leveling_revision
  WHERE gate_name = $1 AND revision_no = $2`;

const BASELINE_ROW_COLUMNS = [
  ["row_no", "integer"], ["card_key", "varchar"], ["lot_no", "varchar"], ["prd_name", "varchar"],
  ["item", "varchar"], ["po_no", "varchar"], ["due_date", "date"], ["status", "varchar"], ["pri", "integer"],
  ["qty", "numeric"], ["sheets", "numeric"], ["pcs_per_sheet", "numeric"], ["process_group", "varchar"],
  ["prd_category", "varchar"], ["gate_order", "integer"], ["gate_state", "varchar"], ["current_gate", "varchar"],
  ["proc_disp", "varchar"], ["is_hold", "boolean"], ["rem_proc_in_gate", "integer"], ["total_proc_in_gate", "integer"],
  ["lead_days", "integer"], ["arrive_by", "date"], ["must_out", "date"], ["prev_gate", "varchar"],
  ["prev_arrive_by", "date"], ["prev_must_out", "date"], ["next_gate", "varchar"], ["next_arrive_by", "date"],
  ["next_must_out", "date"],
];
const CARD_COLUMNS = [
  ["card_key", "varchar"], ["card_kind", "varchar"], ["lot_no", "varchar"], ["prd_name", "varchar"], ["item", "varchar"],
  ["due_date", "date"], ["process_group", "varchar"], ["next_gate", "varchar"], ["qty_pcs", "numeric"],
  ["qty_sheets", "numeric"], ["pcs_per_sheet", "numeric"], ["source_arrive_date", "date"], ["planned_date", "date"],
  ["manual_position", "integer"], ["gate_state_at_save", "varchar"], ["current_gate_at_save", "varchar"],
  ["proc_disp_at_save", "varchar"], ["rem_proc_in_gate_at_save", "integer"], ["pri_at_save", "integer"],
];
const CHANGE_COLUMNS = [
  ["card_key", "varchar"], ["change_type", "varchar"], ["from_date", "date"], ["to_date", "date"],
  ["from_position", "integer"], ["to_position", "integer"],
];
const recordsetInsert = (table, fixed, columns) => {
  const names = columns.map(([name]) => name);
  return `INSERT INTO planning.${table} (${[...fixed.map(([name]) => name), ...names].join(", ")})
  SELECT ${[...fixed.map(([, value]) => value), ...names.map((name) => `x.${name}`)].join(", ")}
  FROM jsonb_to_recordset($${fixed.length + 1}::jsonb) AS x(${columns.map(([name, type]) => `${name} ${type}`).join(", ")})`;
};
const INSERT_BASELINE_ROWS_SQL = recordsetInsert("capacity_leveling_baseline_row",
  [["gate_name", "$1"], ["revision_no", "$2::integer"]], BASELINE_ROW_COLUMNS);
const INSERT_REVISION_SQL = `INSERT INTO planning.capacity_leveling_revision
  (gate_name, revision_no, save_mode, restored_from_revision_no, baseline_revision_no, note, saved_by, saved_by_name,
   card_count, moved_count, view_data, released_through_date)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::date)`;
const INSERT_CARDS_SQL = recordsetInsert("capacity_leveling_revision_card",
  [["gate_name", "$1"], ["revision_no", "$2::integer"]], CARD_COLUMNS);
const INSERT_CHANGES_SQL = recordsetInsert("capacity_leveling_change",
  [["gate_name", "$1"], ["revision_no", "$2::integer"]], CHANGE_COLUMNS);

// Keep only the declared columns, with undefined stored as NULL and text cut to the column width.
const TEXT_LIMITS = {
  card_key: 500, lot_no: 100, prd_name: 150, item: 100, po_no: 100, status: 20, process_group: 20,
  prd_category: 20, gate_state: 20, current_gate: 50, proc_disp: 100, prev_gate: 50, next_gate: 50,
  card_kind: 12, gate_state_at_save: 20, current_gate_at_save: 50, proc_disp_at_save: 100, change_type: 10,
};
const pick = (row, columns) => Object.fromEntries(columns.map(([name]) => {
  let value = row[name];
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) value = null;
  if (typeof value === "string" && TEXT_LIMITS[name]) value = value.slice(0, TEXT_LIMITS[name]);
  return [name, value];
}));
const movedCount = (cards) => cards.filter((card) => card.planned_date !== card.source_arrive_date).length;

const sqlQueries = {
  fetchCurrent: async (db) => (await db.query(CURRENT_SQL)).rows,
  fetchRevision: async (db, gate, revisionNo) => (await db.query(REVISION_SQL, [gate, revisionNo])).rows[0] ?? null,
  fetchRevisions: async (db, gate, before) => (await db.query(REVISIONS_SQL, [gate, before ?? null])).rows,
  fetchCards: async (db, gate, revisionNo) => (await db.query(CARDS_SQL, [gate, revisionNo])).rows,
  fetchCardsBatch: async (db, gates, revisionNos) => (await db.query(CARDS_BATCH_SQL, [gates, revisionNos])).rows,
  fetchBaselineRows: async (db, gate, baselineRevisionNo) => (await db.query(BASELINE_ROWS_SQL, [gate, baselineRevisionNo])).rows,
  fetchBaselineRowsBatch: async (db, gates, baselineRevisionNos) => (await db.query(BASELINE_ROWS_BATCH_SQL, [gates, baselineRevisionNos])).rows,
  fetchChanges: async (db, gate, revisionNo) => (await db.query(CHANGES_SQL, [gate, revisionNo])).rows,
  fetchChangesBatch: async (db, gates, revisionNos) => (await db.query(CHANGES_BATCH_SQL, [gates, revisionNos])).rows,
  fetchView: async (db, gate, revisionNo) => (await db.query(VIEW_SQL, [gate, revisionNo])).rows[0]?.view_data ?? null,
  insertBaselineRows: async (db, gate, revisionNo, rows) => {
    if (rows.length) await db.query(INSERT_BASELINE_ROWS_SQL, [gate, revisionNo,
      JSON.stringify(rows.map((row) => pick(row, BASELINE_ROW_COLUMNS)))]);
  },
  insertRevision: async (db, revision) => {
    await db.query(INSERT_REVISION_SQL, [revision.gate, revision.revisionNo, revision.saveMode,
      revision.restoredFrom ?? null, revision.baselineRevisionNo, revision.note || null, revision.savedBy, revision.savedByName,
      revision.cardCount, revision.movedCount, revision.view ? JSON.stringify(revision.view) : null,
      revision.releasedThroughDate ?? null]);
  },
  insertCards: async (db, gate, revisionNo, cards) => {
    if (cards.length) await db.query(INSERT_CARDS_SQL, [gate, revisionNo,
      JSON.stringify(cards.map((card) => pick(card, CARD_COLUMNS)))]);
  },
  insertChanges: async (db, gate, revisionNo, changes) => {
    if (changes.length) await db.query(INSERT_CHANGES_SQL, [gate, revisionNo,
      JSON.stringify(changes.map((change) => pick(change, CHANGE_COLUMNS)))]);
  },
};

const boardIdOf = (gate, date, kind, lotNo, key) =>
  JSON.stringify([gate, date, kind, kind === "lot" ? String(lotNo ?? "").trim() : key]);

const DEFAULT_NOTE = { reorder: "Reordered within the same day", date: "Arrival date changed" };
const toIso = (value) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());
const compareNullable = (a, b) => (a === b ? 0 : a === null || a === undefined ? 1 : b === null || b === undefined ? -1 : a - b);
// The order Summary Gate rows had when every gate was read at once (WORKS_SQL order).
const compareBaselineRows = (a, b) => compareNullable(a.gate_order, b.gate_order) || compareNullable(a.pri, b.pri)
  || String(a.gate_name).localeCompare(String(b.gate_name)) || a.row_no - b.row_no;

/** Rebuild the router's inputs from the current revision of each gate. */
function buildBoardState(pieces) {
  const gates = new Map(pieces.map(({ revision }) => [revision.gate_name, {
    revisionNo: Number(revision.revision_no), baselineRevisionNo: Number(revision.baseline_revision_no), revision,
  }]));
  const cards = pieces.flatMap((piece) => piece.cards);
  const baselineRows = pieces.flatMap((piece) => piece.baselineRows).sort(compareBaselineRows)
    .map(({ row_no: _rowNo, ...row }) => row);
  const changes = pieces.flatMap((piece) => piece.changes);
  const cardById = new Map(cards.map((card) => [`${card.card_key}|${card.gate_name}`, card]));
  // The status each card was saved with drives the board's saved priority and In Gate promotion.
  const lockedRows = baselineRows.map((row) => {
    const card = cardById.get(`${row.card_key}|${row.gate_name}`);
    const copy = { ...row };
    if (card && card.gate_state_at_save !== null && card.gate_state_at_save !== undefined) {
      copy.saved_gate_state = card.gate_state_at_save;
      copy.saved_current_gate = card.current_gate_at_save ?? null;
      copy.saved_proc_disp = card.proc_disp_at_save ?? null;
      copy.saved_rem_proc_in_gate = card.rem_proc_in_gate_at_save ?? null;
      copy.saved_pri = card.pri_at_save ?? null;
    }
    return Object.freeze(copy);
  });
  const moves = cards.filter((card) => card.planned_date !== card.source_arrive_date).map((card) => ({
    work_key: card.card_key, gate_name: card.gate_name, prd_name: card.prd_name, lot_no: card.lot_no,
    due_date: card.due_date, original_date: card.source_arrive_date, planned_date: card.planned_date,
  }));
  const groups = new Map();
  for (const card of cards) {
    if (card.manual_position === null || card.manual_position === undefined) continue;
    const key = `${card.gate_name}|${card.planned_date}`;
    const group = groups.get(key) ?? { gate: card.gate_name, date: card.planned_date, items: [] };
    group.items.push({ id: boardIdOf(card.gate_name, card.planned_date, card.card_kind, card.lot_no, card.card_key),
      position: card.manual_position });
    groups.set(key, group);
  }
  const nightByGroup = new Map();
  for (const piece of pieces) {
    const overrides = piece.revision?.board_shift_overrides;
    if (!Array.isArray(overrides)) continue;
    for (const item of overrides) {
      if (!item || typeof item.gate !== "string" || typeof item.date !== "string" || !Array.isArray(item.nightCardIds)) continue;
      if (item.gate !== piece.revision.gate_name) continue;
      const ids = item.nightCardIds.filter((id) => typeof id === "string" && id.length > 0);
      if (ids.length > 0) nightByGroup.set(`${item.gate}|${item.date}`, ids);
    }
  }
  const boardCardOrder = [...groups.values()]
    .sort((a, b) => a.gate.localeCompare(b.gate) || a.date.localeCompare(b.date))
    .map(({ gate, date, items }) => {
      const cardIds = [...new Set(items.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).map((item) => item.id))];
      const cardIdSet = new Set(cardIds);
      const rawNight = nightByGroup.get(`${gate}|${date}`);
      const nightCardIds = rawNight ? [...new Set(rawNight.filter((id) => cardIdSet.has(id)))] : [];
      return {
        gate,
        date,
        cardIds,
        ...(nightCardIds.length > 0 ? { nightCardIds } : {}),
      };
    });
  const moveHistory = Object.create(null);
  for (const change of changes) {
    const id = `${change.card_key}|${change.gate_name}`;
    if (!cardById.has(id)) continue;
    const list = moveHistory[id] ?? (moveHistory[id] = []);
    if (list.length >= HISTORY_LIMIT) continue;
    list.push({
      id: `${change.gate_name}:r${change.revision_no}:${change.change_type}:${change.card_key}`,
      kind: change.change_type, fromDate: change.from_date, toDate: change.to_date,
      ...(change.change_type === "reorder" ? { fromPosition: change.from_position, toPosition: change.to_position } : {}),
      changedBy: change.saved_by, changedAt: toIso(change.saved_at), revision: Number(change.revision_no),
      note: change.note || DEFAULT_NOTE[change.change_type],
    });
  }
  const gateCards = new Map();
  for (const card of cards) {
    const list = gateCards.get(card.gate_name) ?? [];
    list.push(card);
    gateCards.set(card.gate_name, list);
  }
  return { gates, lockedRows: Object.freeze(lockedRows), moves, boardCardOrder, moveHistory, gateCards };
}

function createPlanStore(queries = sqlQueries) {
  // Revisions are immutable once committed, so the rows of each one are cached by gate and number.
  const pieceCache = new Map();
  const MAX_PIECES = 36;
  // A transaction client runs one query at a time; a pool can run them in parallel.
  const runAll = (db, reads) => (typeof db?.release === "function"
    ? reads.reduce((chain, read) => chain.then(async (results) => [...results, await read()]), Promise.resolve([]))
    : Promise.all(reads.map((read) => read())));
  const readPiece = (db, revision) => {
    const key = `${revision.gate_name}#${revision.revision_no}`;
    const cached = pieceCache.get(key);
    if (cached) return cached;
    const gate = revision.gate_name;
    const promise = runAll(db, [
      () => queries.fetchCards(db, gate, Number(revision.revision_no)),
      () => queries.fetchBaselineRows(db, gate, Number(revision.baseline_revision_no)),
      () => queries.fetchChanges(db, gate, Number(revision.revision_no)),
    ]).then(([cards, baselineRows, changes]) => ({ revision, cards, baselineRows, changes }));
    // A failed read is retried next time.
    promise.catch(() => { if (pieceCache.get(key) === promise) pieceCache.delete(key); });
    pieceCache.set(key, promise);
    while (pieceCache.size > MAX_PIECES) pieceCache.delete(pieceCache.keys().next().value);
    return promise;
  };
  return {
    /** The newest revision of every saved gate, ordered by gate. */
    readCurrentRevisions: (db) => queries.fetchCurrent(db),
    readRevision: (db, gate, revisionNo) => queries.fetchRevision(db, gate, revisionNo),
    listRevisions: (db, gate, before) => queries.fetchRevisions(db, gate, before),
    readRevisionView: (db, gate, revisionNo) => queries.fetchView(db, gate, revisionNo),
    readRevisionCards: async (db, revision) => (await readPiece(db, revision)).cards,
    /** Board inputs built from the given revisions (one per gate). */
    async readBoardState(db, revisions) {
      if (!revisions.length) return buildBoardState([]);
      const keyOf = (revision) => `${revision.gate_name}#${revision.revision_no}`;
      const missing = [];
      const seenMissing = new Set();
      for (const revision of revisions) {
        const key = keyOf(revision);
        if (!pieceCache.has(key) && !seenMissing.has(key)) {
          seenMissing.add(key);
          missing.push(revision);
        }
      }
      const canBatch =
        missing.length > 1
        && typeof queries.fetchCardsBatch === "function"
        && typeof queries.fetchBaselineRowsBatch === "function"
        && typeof queries.fetchChangesBatch === "function";
      if (canBatch) {
        const gates = missing.map((rev) => rev.gate_name);
        const revNos = missing.map((rev) => Number(rev.revision_no));
        const baseRevNos = missing.map((rev) => Number(rev.baseline_revision_no));
        const groupByGate = (rows) => {
          const map = new Map();
          for (const row of rows) {
            let list = map.get(row.gate_name);
            if (!list) {
              list = [];
              map.set(row.gate_name, list);
            }
            list.push(row);
          }
          return map;
        };
        const batchPromise = runAll(db, [
          () => queries.fetchCardsBatch(db, gates, revNos),
          () => queries.fetchBaselineRowsBatch(db, gates, baseRevNos),
          () => queries.fetchChangesBatch(db, gates, revNos),
        ]).then(([cards, baselineRows, changes]) => ({
          cardsByGate: groupByGate(cards),
          baselineByGate: groupByGate(baselineRows),
          changesByGate: groupByGate(changes),
        }));
        for (const revision of missing) {
          const key = keyOf(revision);
          const gate = revision.gate_name;
          const piecePromise = batchPromise.then(({ cardsByGate, baselineByGate, changesByGate }) => ({
            revision,
            cards: cardsByGate.get(gate) ?? [],
            baselineRows: baselineByGate.get(gate) ?? [],
            changes: changesByGate.get(gate) ?? [],
          }));
          piecePromise.catch(() => { if (pieceCache.get(key) === piecePromise) pieceCache.delete(key); });
          pieceCache.set(key, piecePromise);
        }
        while (pieceCache.size > MAX_PIECES) pieceCache.delete(pieceCache.keys().next().value);
      }
      const pieces = typeof db?.release === "function"
        ? await revisions.reduce((chain, revision) => chain.then(async (list) => [...list, await readPiece(db, revision)]), Promise.resolve([]))
        : await Promise.all(revisions.map((revision) => readPiece(db, revision)));
      return buildBoardState(pieces);
    },
    /**
     * Write one new revision per entry. An entry that brings baseline rows (first save, Update
     * Lots, Reset) keeps them under its own revision; otherwise it reuses baselineRevisionNo's rows.
     */
    async saveRevisions(db, entries) {
      for (const entry of entries) {
        const baselineRevisionNo = entry.baselineRows ? entry.revisionNo : entry.baselineRevisionNo;
        await queries.insertRevision(db, { ...entry, baselineRevisionNo, cardCount: entry.cards.length, movedCount: movedCount(entry.cards) });
        if (entry.baselineRows) await queries.insertBaselineRows(db, entry.gate, entry.revisionNo, entry.baselineRows);
        await queries.insertCards(db, entry.gate, entry.revisionNo, entry.cards);
        await queries.insertChanges(db, entry.gate, entry.revisionNo, entry.changes);
      }
    },
  };
}

/**
 * In-memory tables with the same row shapes as the SQL queries, for tests. Each call is also sent
 * to db.query as a comment ("/* plan-store:<name> *\/") so a scripted test pool can count and order it.
 */
function createMemoryPlanQueries() {
  const queries = createMemoryTables();
  for (const [name, fn] of Object.entries(queries)) {
    if (typeof fn !== "function") continue;
    queries[name] = async (db, ...args) => {
      if (db && typeof db.query === "function") await db.query(`/* plan-store:${name} */`, []);
      return fn(db, ...args);
    };
  }
  // Transaction support for a scripted pool: copy the tables on BEGIN, put them back on ROLLBACK.
  let saved = null;
  queries.begin = () => { saved = structuredClone(queries.tables); };
  queries.rollback = () => {
    if (saved) for (const name of Object.keys(saved)) queries.tables[name] = saved[name];
    saved = null;
  };
  return queries;
}

function createMemoryTables() {
  const t = { baselineRows: [], revisions: [], cards: [], changes: [] };
  let clock = 0;
  const revisionRow = (r) => ({
    gate_name: r.gate, revision_no: r.revisionNo, save_mode: r.saveMode, restored_from_revision_no: r.restoredFrom ?? null,
    baseline_revision_no: r.baselineRevisionNo, note: r.note || null, saved_by: r.savedBy, saved_by_name: r.savedByName,
    saved_at: r.savedAtText, card_count: r.cardCount, moved_count: r.movedCount, has_snapshot: r.view !== null,
    released_through_date: r.releasedThroughDate ?? null,
    board_shift_overrides: r.view ? (JSON.parse(r.view).boardShiftOverrides ?? null) : null,
  });
  const ofRevision = (row, gate, revisionNo) => row.gate_name === gate && row.revisionNo === revisionNo;
  const latest = () => [...t.revisions.reduce((map, r) => (r.revisionNo > (map.get(r.gate)?.revisionNo ?? 0)
    ? map.set(r.gate, r) : map), new Map()).values()].sort((a, b) => a.gate.localeCompare(b.gate));
  return {
    tables: t,
    fetchCurrent: async () => latest().map(revisionRow),
    fetchRevision: async (_db, gate, revisionNo) => {
      const found = t.revisions.find((r) => r.gate === gate && r.revisionNo === revisionNo);
      return found ? revisionRow(found) : null;
    },
    fetchRevisions: async (_db, gate, before) => t.revisions.filter((r) => r.gate === gate && (before == null || r.revisionNo < before))
      .sort((a, b) => b.revisionNo - a.revisionNo).slice(0, 51).map(revisionRow),
    fetchCards: async (_db, gate, revisionNo) => t.cards.filter((c) => ofRevision(c, gate, revisionNo))
      .map(({ revisionNo: _r, ...card }) => ({ ...card })),
    fetchBaselineRows: async (_db, gate, revisionNo) => t.baselineRows
      .filter((row) => ofRevision(row, gate, revisionNo))
      .sort((a, b) => a.row_no - b.row_no).map(({ revisionNo: _r, ...row }) => ({ ...row })),
    fetchChanges: async (_db, gate, revisionNo) => t.changes.filter((ch) => ch.gate_name === gate && ch.revisionNo <= revisionNo)
      .map(({ revisionNo: number, ...ch }) => {
        const revision = t.revisions.find((r) => r.gate === gate && r.revisionNo === number);
        return { ...ch, revision_no: number, saved_by: revision.savedBy, saved_at: revision.savedAt, note: revision.note || null };
      }).sort((a, b) => b.revision_no - a.revision_no || a.card_key.localeCompare(b.card_key)),
    fetchView: async (_db, gate, revisionNo) => {
      const found = t.revisions.find((r) => r.gate === gate && r.revisionNo === revisionNo);
      return found?.view ? JSON.parse(found.view) : null;
    },
    insertBaselineRows: async (_db, gate, revisionNo, rows) => {
      if (!t.revisions.some((r) => r.gate === gate && r.revisionNo === revisionNo)) throw Object.assign(new Error("baseline rows need their revision"), { code: "23503" });
      for (const row of rows) t.baselineRows.push({ ...JSON.parse(JSON.stringify(pick(row, BASELINE_ROW_COLUMNS))), gate_name: gate, revisionNo });
    },
    insertRevision: async (_db, revision) => {
      if (t.revisions.some((r) => r.gate === revision.gate && r.revisionNo === revision.revisionNo)) {
        throw Object.assign(new Error("duplicate revision"), { code: "23505" });
      }
      clock += 1;
      t.revisions.push({ gate: revision.gate, revisionNo: revision.revisionNo, saveMode: revision.saveMode,
        restoredFrom: revision.restoredFrom ?? null, baselineRevisionNo: revision.baselineRevisionNo, note: revision.note || null,
        savedBy: revision.savedBy, savedByName: revision.savedByName, cardCount: revision.cardCount,
        movedCount: revision.movedCount, view: revision.view ? JSON.stringify(revision.view) : null,
        releasedThroughDate: revision.releasedThroughDate ?? null,
        savedAt: new Date(Date.UTC(2026, 10, 12, 5, 0, clock)), savedAtText: `2026-11-12 12:${String(clock).padStart(2, "0")}` });
    },
    insertCards: async (_db, gate, revisionNo, cards) => {
      for (const card of cards) t.cards.push({ ...JSON.parse(JSON.stringify(pick(card, CARD_COLUMNS))), gate_name: gate, revisionNo });
    },
    insertChanges: async (_db, gate, revisionNo, changes) => {
      for (const change of changes) t.changes.push({ ...pick(change, CHANGE_COLUMNS), gate_name: gate, revisionNo });
    },
  };
}

module.exports = {
  createPlanStore, createMemoryPlanQueries, buildBoardState, boardIdOf, sqlQueries,
  CURRENT_SQL, CARDS_SQL, BASELINE_ROWS_SQL, CHANGES_SQL, BASELINE_ROW_COLUMNS, CARD_COLUMNS,
};
