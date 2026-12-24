const express = require("express");
const { LEVELING_GATES, ValidationError, isDate } = require("./capacityLeveling");

const NAME_MAX_LENGTH = 150;
const MAX_MOVES_PER_OP = 256;
const MAX_TOTAL_MOVES = 2000;
const MAX_ORDER_GROUPS = 120;
const MAX_ORDER_CARDS = 600;
const MAX_SYNC_LOTS = 5000;
const ID_MAX_LENGTH = 260;
const TEXT_MAX_LENGTH = 200;
const VALID_MODES = new Set(["normal", "sync", "reset"]);
const VALID_OP_TYPES = new Set(["move", "reorder", "sync", "reset", "discard"]);
const NIGHT_ORDER_KEY = "__night__";

const SELECT_ALL_DRAFTS_SQL = `
  SELECT gate_name, base_revision, draft_seq, draft_mode, moves, board_order, sync_lots,
         updated_by, updated_by_name, updated_at
  FROM planning.capacity_leveling_shared_draft
  ORDER BY gate_name`;

const SELECT_GATE_FOR_UPDATE_SQL = `
  SELECT gate_name, base_revision, draft_seq, draft_mode, moves, board_order, sync_lots,
         updated_by, updated_by_name, updated_at
  FROM planning.capacity_leveling_shared_draft
  WHERE gate_name = $1
  FOR UPDATE`;

const UPSERT_DRAFT_SQL = `
  INSERT INTO planning.capacity_leveling_shared_draft (
    gate_name, base_revision, draft_seq, draft_mode, moves, board_order, sync_lots,
    updated_by, updated_by_name, updated_at
  )
  VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, CURRENT_TIMESTAMP)
  ON CONFLICT (gate_name) DO UPDATE SET
    base_revision = EXCLUDED.base_revision,
    draft_seq = EXCLUDED.draft_seq,
    draft_mode = EXCLUDED.draft_mode,
    moves = EXCLUDED.moves,
    board_order = EXCLUDED.board_order,
    sync_lots = EXCLUDED.sync_lots,
    updated_by = EXCLUDED.updated_by,
    updated_by_name = EXCLUDED.updated_by_name,
    updated_at = CURRENT_TIMESTAMP
  RETURNING gate_name, base_revision, draft_seq, draft_mode, moves, board_order, sync_lots,
            updated_by, updated_by_name, updated_at`;

const DELETE_GATE_DRAFT_SQL = `
  DELETE FROM planning.capacity_leveling_shared_draft
  WHERE gate_name = $1
  RETURNING draft_seq`;

const SELECT_GATES_DRAFT_SQL = `
  SELECT gate_name
  FROM planning.capacity_leveling_shared_draft
  WHERE gate_name = ANY($1)`;

const DELETE_GATES_DRAFT_SQL = `
  DELETE FROM planning.capacity_leveling_shared_draft
  WHERE gate_name = ANY($1)`;

const parseGateParam = (value) => {
  const gate = typeof value === "string" ? value.trim() : "";
  if (!LEVELING_GATES.includes(gate)) {
    throw new ValidationError("Unknown gate.");
  }
  return gate;
};

const trimBounded = (value, max) => {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
};

const parseCardId = (value) => {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || id.length > ID_MAX_LENGTH) {
    throw new ValidationError("Invalid card identifier.");
  }
  return id;
};

const parseBaseRevision = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError("Invalid gate base version.");
  }
  return value;
};

const parseDraftOp = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Invalid draft operation.");
  }
  const type = body.type;
  if (!VALID_OP_TYPES.has(type)) {
    throw new ValidationError("Unsupported draft operation.");
  }
  const tabId = typeof body.tabId === "string" ? body.tabId.trim().slice(0, 64) : null;
  const summary = trimBounded(body.summary, TEXT_MAX_LENGTH) || null;

  if (type === "discard") {
    return { type, tabId, summary };
  }

  const baseRevision = parseBaseRevision(body.baseRevision);

  if (type === "move") {
    if (!Array.isArray(body.moves) || body.moves.length === 0 || body.moves.length > MAX_MOVES_PER_OP) {
      throw new ValidationError("A move operation requires 1 to 256 cards.");
    }
    const moves = body.moves.map((item) => {
      if (!item || typeof item !== "object") throw new ValidationError("Invalid move entry.");
      const cardId = parseCardId(item.cardId);
      const plannedDate = item.plannedDate === null ? null : item.plannedDate;
      if (plannedDate !== null && !isDate(plannedDate)) {
        throw new ValidationError("Invalid planned date.");
      }
      const fromDate = item.fromDate && isDate(item.fromDate) ? item.fromDate : null;
      return {
        cardId,
        plannedDate,
        fromDate,
        lotLabel: trimBounded(item.lotLabel, 100) || null,
        product: trimBounded(item.product, 120) || null,
        note: trimBounded(item.note, TEXT_MAX_LENGTH) || null,
        eventId: trimBounded(item.eventId, 100) || null,
      };
    });
    return { type, baseRevision, tabId, summary, moves };
  }

  if (type === "reorder") {
    if (!isDate(body.date)) {
      throw new ValidationError("Invalid reorder date.");
    }
    let cardIds = null;
    if (body.cardIds !== null && body.cardIds !== undefined) {
      if (!Array.isArray(body.cardIds) || body.cardIds.length > MAX_ORDER_CARDS) {
        throw new ValidationError("Invalid board card order.");
      }
      cardIds = [...new Set(body.cardIds.map(parseCardId))];
    }
    let nightCardIds = null;
    if (body.nightCardIds !== null && body.nightCardIds !== undefined) {
      if (!Array.isArray(body.nightCardIds) || body.nightCardIds.length > MAX_ORDER_CARDS) {
        throw new ValidationError("Invalid board night shift order.");
      }
      const parsed = [...new Set(body.nightCardIds.map(parseCardId))];
      nightCardIds = parsed.length > 0 ? parsed : null;
    }
    return { type, baseRevision, tabId, summary, date: body.date, cardIds, nightCardIds };
  }

  if (type === "sync") {
    const rawLots = body.syncLots ?? [];
    if (!Array.isArray(rawLots) || rawLots.length > MAX_SYNC_LOTS) {
      throw new ValidationError("Invalid sync lot list.");
    }
    const syncLots = [
      ...new Set(
        rawLots
          .map((item) => trimBounded(item, 200))
          .filter(Boolean)
      ),
    ].sort();
    return { type, baseRevision, tabId, summary, syncLots };
  }

  // type === "reset"
  return { type, baseRevision, tabId, summary };
};

const toSharedDraftEntry = (row) => {
  if (!row) return null;
  const moves = row.moves && typeof row.moves === "object" && !Array.isArray(row.moves) ? row.moves : {};
  const rawOrder =
    row.board_order && typeof row.board_order === "object" && !Array.isArray(row.board_order)
      ? row.board_order
      : {};
  const boardOrder = {};
  const nightOrder = {};
  for (const [key, value] of Object.entries(rawOrder)) {
    if (key === NIGHT_ORDER_KEY) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const [nightDate, ids] of Object.entries(value)) {
          if (Array.isArray(ids) && ids.length > 0) nightOrder[nightDate] = ids;
        }
      }
    } else if (Array.isArray(value)) {
      boardOrder[key] = value;
    }
  }
  const syncLots = Array.isArray(row.sync_lots) ? row.sync_lots : [];
  return {
    gate: row.gate_name,
    baseRevision: Number(row.base_revision ?? 0),
    draftSeq: Number(row.draft_seq ?? 0),
    draftMode: VALID_MODES.has(row.draft_mode) ? row.draft_mode : "normal",
    moves,
    boardOrder,
    nightOrder,
    syncLots,
    updatedBy: row.updated_by,
    updatedByName: row.updated_by_name,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? ""),
  };
};

const isDraftEmpty = (draftMode, moves, boardOrder, nightOrder = {}) =>
  draftMode === "normal"
  && Object.keys(moves).length === 0
  && Object.keys(boardOrder).length === 0
  && Object.keys(nightOrder).length === 0;

const packBoardOrderColumn = (boardOrder, nightOrder) => {
  if (!nightOrder || Object.keys(nightOrder).length === 0) return boardOrder;
  return { ...boardOrder, [NIGHT_ORDER_KEY]: nightOrder };
};

const applyOpToState = (current, op, actor, nowIso) => {
  const nextMoves = { ...(current?.moves ?? {}) };
  const nextOrder = { ...(current?.boardOrder ?? {}) };
  const nextNightOrder = { ...(current?.nightOrder ?? {}) };
  let nextMode = current?.draftMode ?? "normal";
  let nextSyncLots = Array.isArray(current?.syncLots) ? [...current.syncLots] : [];

  if (op.type === "move") {
    for (const move of op.moves) {
      if (move.plannedDate === null) {
        delete nextMoves[move.cardId];
      } else {
        nextMoves[move.cardId] = {
          plannedDate: move.plannedDate,
          fromDate: move.fromDate,
          lotLabel: move.lotLabel,
          product: move.product,
          changedAt: nowIso,
          changedBy: `${actor.displayName} · Draft`,
          changedByUsername: actor.username,
          note: move.note,
          eventId: move.eventId,
        };
      }
    }
    if (Object.keys(nextMoves).length > MAX_TOTAL_MOVES) {
      throw new ValidationError("Draft exceeds the maximum supported moved cards per gate.");
    }
  } else if (op.type === "reorder") {
    if (!op.cardIds || op.cardIds.length === 0) {
      delete nextOrder[op.date];
    } else {
      nextOrder[op.date] = op.cardIds;
    }
    if (!op.nightCardIds || op.nightCardIds.length === 0) {
      delete nextNightOrder[op.date];
    } else {
      nextNightOrder[op.date] = op.nightCardIds;
    }
    if (Object.keys(nextOrder).length > MAX_ORDER_GROUPS || Object.keys(nextNightOrder).length > MAX_ORDER_GROUPS) {
      throw new ValidationError("Draft exceeds the maximum supported reordered days per gate.");
    }
  } else if (op.type === "sync") {
    if (nextMode !== "reset") {
      const wasFullSync = nextMode === "sync" && nextSyncLots.length === 0;
      nextMode = "sync";
      if (wasFullSync || op.syncLots.length === 0) {
        nextSyncLots = [];
      } else {
        nextSyncLots = [...new Set([...nextSyncLots, ...op.syncLots])].sort().slice(0, MAX_SYNC_LOTS);
      }
    }
  } else if (op.type === "reset") {
    return {
      draftMode: "reset",
      moves: {},
      boardOrder: {},
      nightOrder: {},
      syncLots: [],
    };
  }

  return {
    draftMode: nextMode,
    moves: nextMoves,
    boardOrder: nextOrder,
    nightOrder: nextNightOrder,
    syncLots: nextSyncLots,
  };
};

/**
 * Deletes shared drafts for the specified gates inside an existing transaction.
 * Uses a savepoint so a missing optional table (42P01) never aborts the outer Save/Restore transaction.
 */
const clearSharedDrafts = async (client, gates) => {
  if (!Array.isArray(gates) || !gates.length) return;
  try {
    await client.query("SAVEPOINT clear_shared_drafts");
    const existing = await client.query(SELECT_GATES_DRAFT_SQL, [gates]);
    if (existing?.rows?.length) {
      await client.query(DELETE_GATES_DRAFT_SQL, [gates]);
    }
    await client.query("RELEASE SAVEPOINT clear_shared_drafts");
  } catch (error) {
    if (error?.code === "42P01") {
      try { await client.query("ROLLBACK TO SAVEPOINT clear_shared_drafts"); } catch {}
      return;
    }
    throw error;
  }
};

const createSharedDraftRouter = ({
  pool,
  verifyPlanner,
  fail,
  readCurrentRevision,
  broadcastDraft,
}) => {
  const router = express.Router();

  router.get("/drafts", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { rows } = await pool.query(SELECT_ALL_DRAFTS_SQL);
      const drafts = {};
      for (const row of rows) {
        const entry = toSharedDraftEntry(row);
        if (entry) drafts[entry.gate] = entry;
      }
      return res.json({ status: "OK", data: drafts });
    } catch (error) {
      if (error?.code === "42P01") return res.json({ status: "OK", data: {} });
      return fail(res, error, "Unable to load shared drafts. Please try again.");
    }
  });

  router.post("/drafts/:gate/op", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let gate;
    let op;
    try {
      gate = parseGateParam(req.params.gate);
      op = parseDraftOp(req.body);
    } catch (error) {
      return fail(res, error, error.message);
    }

    const username = String(req.user?.username || "planner").slice(0, NAME_MAX_LENGTH);
    const displayName = String(req.user?.full_name || username).slice(0, NAME_MAX_LENGTH);
    const actor = { username, displayName };

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existingRow = (await client.query(SELECT_GATE_FOR_UPDATE_SQL, [gate])).rows[0] ?? null;
      const existing = toSharedDraftEntry(existingRow);

      if (op.type === "discard") {
        const deleted = (await client.query(DELETE_GATE_DRAFT_SQL, [gate])).rows[0] ?? null;
        const draftSeq = Number(deleted?.draft_seq ?? existing?.draftSeq ?? 0) + 1;
        await client.query("COMMIT");
        broadcastDraft?.({
          gate,
          draft: null,
          draftSeq,
          opType: "discard",
          summary: op.summary || "discarded draft",
          actor,
          tabId: op.tabId,
        });
        return res.json({ status: "OK", data: { gate, draft: null, draftSeq } });
      }

      const currentRev = readCurrentRevision
        ? await readCurrentRevision(client, gate)
        : op.baseRevision;
      if (op.baseRevision !== currentRev) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          status: "ERROR",
          code: "GATE_REVISION_CONFLICT",
          gates: [gate],
          currentRevision: currentRev,
          message: `Someone saved ${gate} (Version ${currentRev}). Reloading latest plan…`,
        });
      }

      // Discard stale draft content left over from an earlier revision before applying the new op.
      const baseState = existing && existing.baseRevision === currentRev ? existing : null;
      const nextSeq = Number(existing?.draftSeq ?? 0) + 1;
      const nextState = applyOpToState(baseState, op, actor, new Date().toISOString());

      let savedDraft = null;
      if (isDraftEmpty(nextState.draftMode, nextState.moves, nextState.boardOrder, nextState.nightOrder)) {
        await client.query(DELETE_GATE_DRAFT_SQL, [gate]);
      } else {
        const { rows } = await client.query(UPSERT_DRAFT_SQL, [
          gate,
          currentRev,
          nextSeq,
          nextState.draftMode,
          JSON.stringify(nextState.moves),
          JSON.stringify(packBoardOrderColumn(nextState.boardOrder, nextState.nightOrder)),
          JSON.stringify(nextState.syncLots),
          username,
          displayName,
        ]);
        savedDraft = toSharedDraftEntry(rows[0]);
      }

      await client.query("COMMIT");
      broadcastDraft?.({
        gate,
        draft: savedDraft,
        draftSeq: nextSeq,
        opType: op.type,
        summary: op.summary,
        actor,
        tabId: op.tabId,
      });
      return res.json({ status: "OK", data: { gate, draft: savedDraft, draftSeq: nextSeq } });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      return fail(res, error, "Unable to update shared draft. Please try again.");
    } finally {
      client.release();
    }
  });

  return router;
};

module.exports = {
  createSharedDraftRouter,
  clearSharedDrafts,
  parseDraftOp,
  applyOpToState,
  toSharedDraftEntry,
};
