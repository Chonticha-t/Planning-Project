const express = require("express");
const { randomUUID } = require("node:crypto");
const {
  LEVELING_GATES,
  ValidationError,
  isDate,
} = require("../Capacity Leveling/capacityLeveling");

// Dedicated advisory lock key for In Gate queue order writes ("INGATEWR"),
// independent of Capacity Leveling's PLAN_LOCK_KEY so the two never block each other.
const IN_GATE_ORDER_LOCK_KEY = 0x494e474154455752;
const MAX_CARDS_PER_ORDER = 2000;
const MAX_CARD_ID_LENGTH = 500;
const MAX_ORDER_LIST_ROWS = 2000;
const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 100;
const ITEM_KINDS = new Set(["lot", "need", "unidentified"]);
const PIN_SHIFTS = new Set(["day", "night"]);
const MAX_LINE_LENGTH = 100;

const hasControlChars = (value) => /[\x00-\x1f\x7f]/.test(value);

const cleanOptionalText = (value, maxLength, fieldName) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError(`${fieldName} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength || hasControlChars(trimmed)) {
    throw new ValidationError(`${fieldName} is invalid or exceeds ${maxLength} characters.`);
  }
  return trimmed;
};

const parseCardIds = (value, fieldName, { allowEmpty = false } = {}) => {
  if (!Array.isArray(value)) throw new ValidationError(`${fieldName} must be an array.`);
  if (!allowEmpty && value.length === 0) throw new ValidationError(`${fieldName} cannot be empty.`);
  if (value.length > MAX_CARDS_PER_ORDER) {
    throw new ValidationError(`${fieldName} exceeds the maximum of ${MAX_CARDS_PER_ORDER} cards.`);
  }
  const seen = new Set();
  const result = [];
  for (const raw of value) {
    if (typeof raw !== "string") throw new ValidationError(`${fieldName} contains a non-string card ID.`);
    const id = raw.trim();
    if (!id || id.length > MAX_CARD_ID_LENGTH || hasControlChars(id)) {
      throw new ValidationError(`${fieldName} contains an invalid card ID.`);
    }
    if (seen.has(id)) throw new ValidationError(`${fieldName} contains duplicate card IDs.`);
    seen.add(id);
    result.push(id);
  }
  return result;
};

const parseLabelList = (value, fieldName) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_CARDS_PER_ORDER) {
    throw new ValidationError(`${fieldName} must be an array of up to ${MAX_CARDS_PER_ORDER} labels.`);
  }
  const seen = new Set();
  const labels = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new ValidationError(`${fieldName} must contain text labels.`);
    const text = entry.trim();
    if (!text || text.length > 150 || hasControlChars(text)) {
      throw new ValidationError(`${fieldName} contains an invalid label.`);
    }
    if (!seen.has(text)) {
      seen.add(text);
      labels.push(text);
    }
  }
  return labels;
};

const inferItemMeta = (cardId) => {
  try {
    const parsed = JSON.parse(cardId);
    if (Array.isArray(parsed) && parsed.length >= 4) {
      const rawKind = typeof parsed[2] === "string" ? parsed[2] : "lot";
      const itemKind = ITEM_KINDS.has(rawKind) ? rawKind : "lot";
      const rawLabel = typeof parsed[3] === "string" ? parsed[3].trim() : "";
      const lotNo = itemKind === "lot" && rawLabel ? rawLabel.slice(0, 100) : null;
      return { cardId, lotNo, prdName: null, itemKind };
    }
  } catch {
    // Non-JSON card IDs fall back to generic metadata.
  }
  return { cardId, lotNo: null, prdName: null, itemKind: "lot" };
};

const parseItems = (rawItems) => {
  const map = new Map();
  if (rawItems === undefined || rawItems === null) return map;
  if (!Array.isArray(rawItems) || rawItems.length > MAX_CARDS_PER_ORDER) {
    throw new ValidationError("items must be an array.");
  }
  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError("Each item entry must be an object.");
    }
    if (typeof item.cardId !== "string" || !item.cardId.trim() || item.cardId.trim().length > MAX_CARD_ID_LENGTH) {
      throw new ValidationError("Each item must have a valid cardId.");
    }
    const cardId = item.cardId.trim();
    const itemKind = item.itemKind === undefined ? "lot" : item.itemKind;
    if (typeof itemKind !== "string" || !ITEM_KINDS.has(itemKind)) {
      throw new ValidationError("itemKind must be lot, need, or unidentified.");
    }
    const lotNo = cleanOptionalText(item.lotNo, 100, "lotNo");
    const prdName = cleanOptionalText(item.prdName, 150, "prdName");
    map.set(cardId, { cardId, lotNo, prdName, itemKind });
  }
  return map;
};

// Lots a planner put on a line by hand: { cardId, line, shift, after }. `after` is the card of the queue it
// runs behind (null: first). Undefined when the page sent none, so an older page never clears them.
const parsePins = (value, cardIds) => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > MAX_CARDS_PER_ORDER) {
    throw new ValidationError(`pins must be an array of up to ${MAX_CARDS_PER_ORDER} lots.`);
  }
  const cards = new Set(cardIds);
  const seen = new Set();
  return value.map((pin) => {
    if (!pin || typeof pin !== "object" || Array.isArray(pin)) throw new ValidationError("Each pin must be an object.");
    const cardId = typeof pin.cardId === "string" ? pin.cardId.trim() : "";
    if (!cards.has(cardId)) throw new ValidationError("A lot placed by hand is not in this queue. Reload and try again.");
    if (seen.has(cardId)) throw new ValidationError("A lot can be placed by hand only once.");
    seen.add(cardId);
    const line = cleanOptionalText(pin.line, MAX_LINE_LENGTH, "line");
    if (!line) throw new ValidationError("Choose the line of each lot placed by hand.");
    if (!PIN_SHIFTS.has(pin.shift)) throw new ValidationError("Choose D/S or N/S for each lot placed by hand.");
    return { cardId, line, shift: pin.shift, after: cleanOptionalText(pin.after, MAX_CARD_ID_LENGTH, "after") };
  });
};

/** What a save changed in the lots placed by hand: `from` null when the board had placed it, `to` null when given back. */
const computePinChanges = (before, after, itemMetaMap) => {
  const was = new Map(before.map((pin) => [pin.cardId, pin]));
  const is = new Map(after.map((pin) => [pin.cardId, pin]));
  const place = (pin) => (pin ? { line: pin.line, shift: pin.shift } : null);
  return [...new Set([...is.keys(), ...was.keys()])].flatMap((cardId) => {
    const from = was.get(cardId);
    const to = is.get(cardId);
    if (from && to && from.line === to.line && from.shift === to.shift && from.after === to.after) return [];
    const meta = itemMetaMap.get(cardId) ?? inferItemMeta(cardId);
    return [{ cardId, lotId: meta.lotNo || "No lot ID", product: meta.prdName || "", from: place(from), to: place(to) }];
  });
};

const parseSaveOrderPayload = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Order save payload is required.");
  }
  if (!LEVELING_GATES.includes(body.gate)) {
    throw new ValidationError("Choose a valid gate.");
  }
  if (!isDate(body.date)) {
    throw new ValidationError("Choose a valid planned date (YYYY-MM-DD).");
  }
  // The Capacity Leveling revision of this gate the queue was ordered from (FVAC r3 -> 3).
  if (!Number.isSafeInteger(body.planRevision) || body.planRevision < 1 || body.planRevision > 2147483647) {
    throw new ValidationError("planRevision must be the gate's saved Planning Leveling revision.");
  }
  const baseRevision = body.baseRevision === undefined ? 0 : body.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0 || baseRevision > 2147483647) {
    throw new ValidationError("baseRevision must be a non-negative integer.");
  }
  const cardIds = parseCardIds(body.cardIds, "cardIds", { allowEmpty: false });
  const cardIdsBefore = body.cardIdsBefore === undefined
    ? null
    : parseCardIds(body.cardIdsBefore, "cardIdsBefore", { allowEmpty: true });
  const inactiveCardIds = body.inactiveCardIds === undefined
    ? []
    : parseCardIds(body.inactiveCardIds, "inactiveCardIds", { allowEmpty: true });
  const items = parseItems(body.items);
  const pushedOutLots = parseLabelList(body.pushedOutLots, "pushedOutLots");
  const nowFitLots = parseLabelList(body.nowFitLots, "nowFitLots");
  const reason = cleanOptionalText(body.reason ?? body.note, 500, "reason");
  const resetToPlan = body.resetToPlan === true;
  const pins = parsePins(body.pins, cardIds);
  return {
    gate: body.gate,
    date: body.date,
    planRevision: body.planRevision,
    baseRevision,
    cardIds,
    cardIdsBefore,
    inactiveCardIds,
    items,
    pushedOutLots,
    nowFitLots,
    reason,
    resetToPlan,
    pins,
  };
};

/**
 * Reconcile the effective pre-save ordering against the submitted card set.
 * Option A preserves saved In Gate order across Capacity Leveling plan versions:
 * retained IDs keep their prior saved rank and newly added cards inherit their
 * relative order from cardIdsBefore (or afterCardIds).
 */
const reconcileBeforeOrder = (existingCardIds, submittedBefore, afterCardIds) => {
  const afterSet = new Set(afterCardIds);
  const placed = new Set();
  const result = [];
  const pushValid = (source) => {
    if (!Array.isArray(source)) return;
    for (const id of source) {
      if (typeof id === "string" && afterSet.has(id) && !placed.has(id)) {
        placed.add(id);
        result.push(id);
      }
    }
  };
  if (Array.isArray(existingCardIds) && existingCardIds.length > 0) {
    pushValid(existingCardIds);
    pushValid(submittedBefore);
    pushValid(afterCardIds);
  } else {
    pushValid(submittedBefore);
    pushValid(afterCardIds);
  }
  return result;
};

const computePositionMoves = (beforeOrder, afterOrder, itemMetaMap, inactiveCardIds = []) => {
  const inactive = inactiveCardIds.length ? new Set(inactiveCardIds) : null;
  const activeBefore = inactive ? beforeOrder.filter((id) => !inactive.has(id)) : beforeOrder;
  const activeAfter = inactive ? afterOrder.filter((id) => !inactive.has(id)) : afterOrder;
  const beforeRank = new Map(activeBefore.map((id, index) => [id, index + 1]));
  const moves = [];
  activeAfter.forEach((cardId, index) => {
    const fromPosition = beforeRank.get(cardId);
    const toPosition = index + 1;
    if (!fromPosition || fromPosition === toPosition) return;
    const meta = itemMetaMap.get(cardId) ?? inferItemMeta(cardId);
    moves.push({
      cardId,
      lotNo: meta.lotNo,
      prdName: meta.prdName,
      itemKind: meta.itemKind,
      fromPosition,
      toPosition,
      direction: toPosition < fromPosition ? "up" : "down",
    });
  });
  return moves;
};

const toIso = (value) => (value instanceof Date ? value.toISOString() : String(value));

const formatOrderRow = (row) => ({
  orderId: row.order_id,
  gate: row.gate_name,
  date: row.planned_date,
  planRevision: row.plan_revision_no,
  revision: row.revision,
  cardIds: Array.isArray(row.card_ids) ? row.card_ids : [],
  pins: Array.isArray(row.lot_pins) ? row.lot_pins : [],
  note: row.note ?? null,
  updatedBy: row.updated_by,
  updatedAt: toIso(row.updated_at),
});

const formatMoveRow = (row) => ({
  cardId: row.card_id,
  lotId: row.lot_no || (row.item_kind === "need" ? "Need WIP" : "No lot ID"),
  product: row.prd_name || "",
  itemKind: row.item_kind,
  from: row.from_position,
  to: row.to_position,
});

const formatHistoryRow = (row, moves) => ({
  id: row.history_id,
  revision: row.revision,
  savedAt: toIso(row.saved_at),
  savedBy: row.saved_by,
  planRevision: row.plan_revision_no,
  ...(row.reason ? { reason: row.reason } : {}),
  pushedOut: Array.isArray(row.pushed_out_lots) ? row.pushed_out_lots : [],
  nowFit: Array.isArray(row.now_fit_lots) ? row.now_fit_lots : [],
  pins: Array.isArray(row.pin_changes) ? row.pin_changes : [],
  moves,
});

// v2 tables (python manage.py capacity_leveling_v2): card lists are rows, and each order points to
// the Capacity Leveling revision of its own gate.
// The two jsonb columns for lots placed by hand (docs/in-gate-lot-pins.md) came after the tables. Without
// them reads leave those lots out (pinReady: false) and only a save that places a lot by hand is refused.
const selectOrdersSql = (hasPins) => `
  SELECT o.order_id, o.gate_name, to_char(o.planned_date, 'YYYY-MM-DD') AS planned_date,
         o.plan_revision_no, o.revision,
         COALESCE((SELECT json_agg(c.card_id ORDER BY c.queue_position)
                   FROM planning.in_gate_order_card c WHERE c.order_id = o.order_id), '[]'::json) AS card_ids,
         o.note, o.updated_by, o.updated_at${hasPins ? ", o.lot_pins" : ""}
  FROM planning.in_gate_order o
  WHERE ($1::varchar IS NULL OR o.gate_name = $1)
    AND ($2::date IS NULL OR o.planned_date = $2)
    AND ($3::date IS NULL OR o.planned_date >= $3)
    AND ($4::date IS NULL OR o.planned_date <= $4)
  ORDER BY o.planned_date ASC, o.gate_name ASC
  LIMIT ${MAX_ORDER_LIST_ROWS}
`;

const historyLotsSql = (effect) => `COALESCE((SELECT json_agg(l.lot_label ORDER BY l.list_order)
                   FROM planning.in_gate_order_history_lot l
                   WHERE l.history_id = h.history_id AND l.capacity_effect = '${effect}'), '[]'::json)`;

const selectHistorySql = (hasPins) => `
  SELECT h.history_id, h.order_id, h.gate_name, to_char(h.planned_date, 'YYYY-MM-DD') AS planned_date,
         h.plan_revision_no, h.revision,
         ${historyLotsSql("pushed_out")} AS pushed_out_lots,
         ${historyLotsSql("now_fit")} AS now_fit_lots,
         h.reason, h.saved_by, h.saved_at${hasPins ? ", h.pin_changes" : ""}
  FROM planning.in_gate_order_history h
  WHERE h.gate_name = $1 AND h.planned_date = $2::date
  ORDER BY h.saved_at DESC, h.revision DESC
  LIMIT $3
`;

// Moves are not stored: the view derives them from the before/after history cards, counting
// only active cards when any active card moved (the same rule as computePositionMoves).
const SELECT_HISTORY_MOVES_SQL = `
  SELECT history_id, card_id, lot_no, prd_name, card_kind AS item_kind, from_position, to_position
  FROM planning.v_in_gate_order_move
  WHERE history_id = ANY($1::uuid[])
  ORDER BY to_position ASC, card_id ASC
`;

const INSERT_ORDER_CARDS_SQL = `
  INSERT INTO planning.in_gate_order_card (order_id, queue_position, card_id, card_kind, lot_no)
  SELECT $1::uuid, u.queue_position, u.card_id, u.card_kind, u.lot_no
  FROM UNNEST($2::integer[], $3::text[], $4::varchar[], $5::varchar[])
    AS u(queue_position, card_id, card_kind, lot_no)
`;

const INSERT_HISTORY_CARDS_SQL = `
  INSERT INTO planning.in_gate_order_history_card (
    history_id, list_type, queue_position, card_id, card_kind, lot_no, prd_name, is_active
  )
  SELECT $1::uuid, u.list_type, u.queue_position, u.card_id, u.card_kind, u.lot_no, u.prd_name, u.is_active
  FROM UNNEST($2::varchar[], $3::integer[], $4::text[], $5::varchar[], $6::varchar[], $7::varchar[], $8::boolean[])
    AS u(list_type, queue_position, card_id, card_kind, lot_no, prd_name, is_active)
`;

const INSERT_HISTORY_LOTS_SQL = `
  INSERT INTO planning.in_gate_order_history_lot (history_id, capacity_effect, list_order, lot_label)
  SELECT $1::uuid, u.capacity_effect, u.list_order, u.lot_label
  FROM UNNEST($2::varchar[], $3::integer[], $4::varchar[]) AS u(capacity_effect, list_order, lot_label)
`;

// Column arrays for one ordered card list, with the kind, lot and product read from the submitted
// items. A card listed in inactiveCardIds is stored with is_active = false.
const cardColumns = (cardIds, itemMetaMap, inactiveCardIds = []) => {
  const metas = cardIds.map((cardId) => itemMetaMap.get(cardId) ?? inferItemMeta(cardId));
  const inactive = new Set(inactiveCardIds);
  return {
    positions: cardIds.map((_id, index) => index + 1),
    kinds: metas.map((meta) => meta.itemKind),
    lotNos: metas.map((meta) => meta.lotNo ?? null),
    // The column rejects blank text, so an empty product is stored as NULL.
    prdNames: metas.map((meta) => (meta.prdName && meta.prdName.trim() ? meta.prdName : null)),
    actives: cardIds.map((cardId) => !inactive.has(cardId)),
  };
};

const isSchemaMissingError = (error) => error?.code === "42P01" || error?.code === "42703";

const PIN_COLUMNS_SQL = `
  SELECT COUNT(*)::int AS found
  FROM information_schema.columns
  WHERE table_schema = 'planning'
    AND (table_name, column_name) IN (('in_gate_order', 'lot_pins'), ('in_gate_order_history', 'pin_changes'))`;
const hasPinColumns = async (client) => (await client.query(PIN_COLUMNS_SQL)).rows[0]?.found === 2;

function createInGateOrderRouter({ pool, verifyPlanner }) {
  const router = express.Router();
  const actorOf = (req) => {
    const raw = String(req.user?.username || "admin").trim().slice(0, 150);
    return raw || "admin";
  };

  // Read-only: Viewer and TV mode can load active In Gate queue order overlays.
  router.get("/order", async (req, res) => {
    res.set("Cache-Control", "no-store");
    let gate = null;
    let date = null;
    let from = null;
    let to = null;
    try {
      if (req.query.gate !== undefined && req.query.gate !== "") {
        if (typeof req.query.gate !== "string" || !LEVELING_GATES.includes(req.query.gate)) {
          throw new ValidationError("Choose a valid gate.");
        }
        gate = req.query.gate;
      }
      if (req.query.date !== undefined && req.query.date !== "") {
        if (!isDate(req.query.date)) throw new ValidationError("Choose a valid date (YYYY-MM-DD).");
        date = req.query.date;
      }
      if (req.query.from !== undefined && req.query.from !== "") {
        if (!isDate(req.query.from)) throw new ValidationError("Choose a valid from date (YYYY-MM-DD).");
        from = req.query.from;
      }
      if (req.query.to !== undefined && req.query.to !== "") {
        if (!isDate(req.query.to)) throw new ValidationError("Choose a valid to date (YYYY-MM-DD).");
        to = req.query.to;
      }
      if (from && to && to < from) {
        throw new ValidationError("The end date cannot be before the start date.");
      }
    } catch (error) {
      return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout = '8s'");
      await client.query("SET LOCAL lock_timeout = '2s'");
      const pinReady = await hasPinColumns(client);
      const { rows } = await client.query(selectOrdersSql(pinReady), [gate, date, from, to]);
      await client.query("COMMIT");
      return res.json({
        status: "OK",
        data: { orders: rows.map(formatOrderRow), schemaReady: true, pinReady },
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (isSchemaMissingError(error)) {
        return res.json({ status: "OK", data: { orders: [], schemaReady: false, pinReady: false } });
      }
      return res.status(503).json({
        status: "ERROR",
        code: "UNAVAILABLE",
        message: "Unable to load Planning In Gate queue orders. Please try again.",
      });
    } finally {
      client?.release();
    }
  });

  // Read-only: fetch saved In Gate queue reorder history for one gate and planned date.
  router.get("/order/history", async (req, res) => {
    res.set("Cache-Control", "no-store");
    let gate;
    let date;
    let limit = DEFAULT_HISTORY_LIMIT;
    try {
      if (typeof req.query.gate !== "string" || !LEVELING_GATES.includes(req.query.gate)) {
        throw new ValidationError("Choose a valid gate.");
      }
      if (!isDate(req.query.date)) {
        throw new ValidationError("Choose a valid date (YYYY-MM-DD).");
      }
      gate = req.query.gate;
      date = req.query.date;
      if (req.query.limit !== undefined && req.query.limit !== "") {
        const parsed = Number(req.query.limit);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_HISTORY_LIMIT) {
          throw new ValidationError(`limit must be between 1 and ${MAX_HISTORY_LIMIT}.`);
        }
        limit = parsed;
      }
    } catch (error) {
      return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout = '8s'");
      await client.query("SET LOCAL lock_timeout = '2s'");
      const historyRows = (await client.query(selectHistorySql(await hasPinColumns(client)), [gate, date, limit])).rows;
      const historyIds = historyRows.map((row) => row.history_id);
      const movesByHistory = new Map();
      if (historyIds.length > 0) {
        const moveRows = (await client.query(SELECT_HISTORY_MOVES_SQL, [historyIds])).rows;
        for (const move of moveRows) {
          const list = movesByHistory.get(move.history_id) ?? [];
          list.push(formatMoveRow(move));
          movesByHistory.set(move.history_id, list);
        }
      }
      await client.query("COMMIT");
      return res.json({
        status: "OK",
        data: {
          gate,
          date,
          entries: historyRows.map((row) => formatHistoryRow(row, movesByHistory.get(row.history_id) ?? [])),
          schemaReady: true,
        },
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (isSchemaMissingError(error)) {
        return res.json({
          status: "OK",
          data: { gate, date, entries: [], schemaReady: false },
        });
      }
      return res.status(503).json({
        status: "ERROR",
        code: "UNAVAILABLE",
        message: "Unable to load Planning In Gate order history. Please try again.",
      });
    } finally {
      client?.release();
    }
  });

  // Planner write: persist Planning In Gate queue order independently of Capacity Leveling plan versions.
  router.put("/order", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let payload;
    try {
      payload = parseSaveOrderPayload(req.body);
    } catch (error) {
      return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '15s'");
      await client.query("SELECT pg_advisory_xact_lock($1)", [IN_GATE_ORDER_LOCK_KEY]);

      // Verify the referenced Capacity Leveling revision of this gate exists.
      const planRes = await client.query(
        `SELECT revision_no
         FROM planning.capacity_leveling_revision
         WHERE gate_name = $1 AND revision_no = $2`,
        [payload.gate, payload.planRevision]
      );
      if (!planRes.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({
          status: "ERROR",
          code: "PLAN_NOT_FOUND",
          message: `${payload.gate} Version ${payload.planRevision} is not a saved Planning Leveling version. Reload and try again.`,
        });
      }
      const planRevision = planRes.rows[0].revision_no;
      const planLabel = `${payload.gate} Version ${planRevision}`;

      const pinReady = await hasPinColumns(client);
      if (!pinReady && payload.pins?.length) {
        await client.query("ROLLBACK");
        return res.status(503).json({
          status: "ERROR",
          code: "SCHEMA_NOT_READY",
          message: "Placing a lot on a line by hand is not set up yet: planning.in_gate_order has no lot_pins column. Nothing was changed.",
        });
      }

      // Read current active In Gate order for (gate_name, planned_date) under lock.
      const existingRes = await client.query(
        `SELECT order_id, revision${pinReady ? ", lot_pins" : ""}
         FROM planning.in_gate_order
         WHERE gate_name = $1 AND planned_date = $2::date
         FOR UPDATE`,
        [payload.gate, payload.date]
      );
      const existing = existingRes.rows[0] ?? null;
      const existingCardIds = existing
        ? (await client.query(
          "SELECT card_id FROM planning.in_gate_order_card WHERE order_id = $1 ORDER BY queue_position",
          [existing.order_id]
        )).rows.map((row) => row.card_id)
        : [];
      const currentRevision = existing ? existing.revision : 0;

      if (currentRevision !== payload.baseRevision) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          status: "ERROR",
          code: "ORDER_VERSION_CONFLICT",
          currentRevision,
          message: "Someone else updated the queue order for this gate and date. Reloading the latest order before saving again.",
        });
      }

      const existingPins = Array.isArray(existing?.lot_pins) ? existing.lot_pins : [];
      const storedPins = payload.pins ?? (payload.resetToPlan ? [] : existingPins);
      // A lot that left the queue since (another date, another plan) took its place with it: that is no change.
      const queued = new Set(payload.cardIds);
      const pinChanges = computePinChanges(existingPins.filter((pin) => queued.has(pin.cardId)), storedPins, payload.items);

      if (payload.resetToPlan && existingCardIds.length === 0 && existingPins.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: "ERROR",
          code: "NO_CHANGES",
          message: "Queue order is already following the Planning Leveling plan.",
        });
      }

      const beforeOrder = reconcileBeforeOrder(existingCardIds, payload.cardIdsBefore, payload.cardIds);
      let moves = computePositionMoves(beforeOrder, payload.cardIds, payload.items, payload.inactiveCardIds);
      if (moves.length === 0 && payload.inactiveCardIds.length > 0) {
        moves = computePositionMoves(beforeOrder, payload.cardIds, payload.items);
      }
      if (!payload.resetToPlan && moves.length === 0 && pinChanges.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          status: "ERROR",
          code: "NO_CHANGES",
          message: "No order changes to save.",
        });
      }

      const actor = actorOf(req);
      const nextRevision = currentRevision + 1;
      const orderId = existing ? existing.order_id : randomUUID();
      const historyId = randomUUID();
      // Placing lots by hand leaves the queue alone: one that followed the plan goes on following it.
      const storedCardIds = payload.resetToPlan || (existingCardIds.length === 0 && moves.length === 0) ? [] : payload.cardIds;
      const storedReason = payload.reason || (payload.resetToPlan ? `Reset to ${planLabel}` : null);
      const actorName = String(req.user?.full_name || actor).trim().slice(0, 150) || actor;
      const ORDER_RETURNING = `order_id, gate_name, to_char(planned_date, 'YYYY-MM-DD') AS planned_date,
                       plan_revision_no, revision, note, updated_by, updated_at`;
      const orderRow = existing
        ? (await client.query(
          `UPDATE planning.in_gate_order
           SET plan_revision_no = $2, revision = $3, note = $4,
               updated_by = $5, updated_by_name = $6, updated_at = CURRENT_TIMESTAMP
           WHERE order_id = $1
           RETURNING ${ORDER_RETURNING}`,
          [orderId, planRevision, nextRevision, storedReason, actor, actorName]
        )).rows[0]
        : (await client.query(
          `INSERT INTO planning.in_gate_order (
             order_id, gate_name, planned_date, plan_revision_no, revision, note, updated_by, updated_by_name
           )
           VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8)
           RETURNING ${ORDER_RETURNING}`,
          [orderId, payload.gate, payload.date, planRevision, nextRevision, storedReason, actor, actorName]
        )).rows[0];
      // The current queue is replaced as a whole; an empty list means "follow the plan order".
      await client.query("DELETE FROM planning.in_gate_order_card WHERE order_id = $1", [orderId]);
      if (storedCardIds.length > 0) {
        const cols = cardColumns(storedCardIds, payload.items);
        await client.query(INSERT_ORDER_CARDS_SQL, [orderId, cols.positions, storedCardIds, cols.kinds, cols.lotNos]);
      }
      if (pinReady) {
        await client.query("UPDATE planning.in_gate_order SET lot_pins = $2::jsonb WHERE order_id = $1",
          [orderId, JSON.stringify(storedPins)]);
      }
      const savedOrderRow = { ...orderRow, card_ids: storedCardIds, lot_pins: storedPins };

      const historyHeader = (
        await client.query(
          `INSERT INTO planning.in_gate_order_history (
             history_id, order_id, gate_name, planned_date, plan_revision_no, revision, reason, saved_by, saved_by_name
           )
           VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)
           RETURNING history_id, order_id, gate_name, to_char(planned_date, 'YYYY-MM-DD') AS planned_date,
                     plan_revision_no, revision, reason, saved_by, saved_at`,
          [historyId, orderId, payload.gate, payload.date, planRevision, nextRevision, storedReason, actor, actorName]
        )
      ).rows[0];
      const before = cardColumns(beforeOrder, payload.items, payload.inactiveCardIds);
      const after = cardColumns(payload.cardIds, payload.items, payload.inactiveCardIds);
      if (beforeOrder.length + payload.cardIds.length > 0) {
        await client.query(INSERT_HISTORY_CARDS_SQL, [
          historyId,
          [...beforeOrder.map(() => "before"), ...payload.cardIds.map(() => "after")],
          [...before.positions, ...after.positions],
          [...beforeOrder, ...payload.cardIds],
          [...before.kinds, ...after.kinds],
          [...before.lotNos, ...after.lotNos],
          [...before.prdNames, ...after.prdNames],
          [...before.actives, ...after.actives],
        ]);
      }
      const lots = [
        ...payload.pushedOutLots.map((label, index) => ["pushed_out", index + 1, label]),
        ...payload.nowFitLots.map((label, index) => ["now_fit", index + 1, label]),
      ];
      if (lots.length > 0) {
        await client.query(INSERT_HISTORY_LOTS_SQL, [historyId, lots.map((lot) => lot[0]),
          lots.map((lot) => lot[1]), lots.map((lot) => lot[2])]);
      }
      if (pinReady && pinChanges.length > 0) {
        await client.query("UPDATE planning.in_gate_order_history SET pin_changes = $2::jsonb WHERE history_id = $1",
          [historyId, JSON.stringify(pinChanges)]);
      }
      const historyRow = { ...historyHeader, pin_changes: pinChanges,
        pushed_out_lots: payload.pushedOutLots, now_fit_lots: payload.nowFitLots };

      await client.query("COMMIT");

      const formattedMoves = moves.map((m) => ({
        cardId: m.cardId,
        lotId: m.lotNo || (m.itemKind === "need" ? "Need WIP" : "No lot ID"),
        product: m.prdName || "",
        itemKind: m.itemKind,
        from: m.fromPosition,
        to: m.toPosition,
      }));

      return res.json({
        status: "OK",
        message: payload.resetToPlan ? `Queue order reset to ${planLabel}.` : "Queue order saved.",
        data: {
          order: formatOrderRow(savedOrderRow),
          historyEntry: formatHistoryRow(historyRow, formattedMoves),
        },
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (error instanceof ValidationError) {
        return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: error.message });
      }
      if (isSchemaMissingError(error)) {
        return res.status(503).json({
          status: "ERROR",
          code: "SCHEMA_NOT_READY",
          message: "Planning In Gate queue order tables are not set up yet. Run python manage.py capacity_leveling_v2 in smartfactory first.",
        });
      }
      return res.status(503).json({
        status: "ERROR",
        code: "UNAVAILABLE",
        message: "Unable to save Planning In Gate queue order. Nothing was changed.",
      });
    } finally {
      client?.release();
    }
  });

  return router;
}

module.exports = {
  createInGateOrderRouter,
  parseSaveOrderPayload,
  reconcileBeforeOrder,
  computePositionMoves,
  computePinChanges,
  inferItemMeta,
  IN_GATE_ORDER_LOCK_KEY,
};
