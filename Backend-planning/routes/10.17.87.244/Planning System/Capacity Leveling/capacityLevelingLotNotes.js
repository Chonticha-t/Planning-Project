const express = require("express");
const { ValidationError } = require("./capacityLeveling");

// Widths match planning.capacity_leveling_lot_note, created by the smartfactory
// `Capacity_Leveling` management command (the Node backend never creates it).
const LOT_NO_MAX_LENGTH = 100;
const NOTE_MAX_LENGTH = 1000;
const NAME_MAX_LENGTH = 150;

const RETURNING = "note, revision, updated_by_name, updated_at";
const SELECT_NOTE_SQL = `SELECT ${RETURNING} FROM planning.capacity_leveling_lot_note WHERE lot_no = $1`;
const SELECT_ALL_NOTES_SQL = `SELECT lot_no, ${RETURNING} FROM planning.capacity_leveling_lot_note`;
// revision 0 means the client saw no note: only create one if nobody else has meanwhile.
const INSERT_NOTE_SQL = `INSERT INTO planning.capacity_leveling_lot_note (lot_no, note, revision, updated_by, updated_by_name)
  VALUES ($1, $2, 1, $3, $4)
  ON CONFLICT (lot_no) DO NOTHING
  RETURNING ${RETURNING}`;
const UPDATE_NOTE_SQL = `UPDATE planning.capacity_leveling_lot_note
  SET note = $2, revision = revision + 1, updated_by = $3, updated_by_name = $4, updated_at = CURRENT_TIMESTAMP
  WHERE lot_no = $1 AND revision = $5
  RETURNING ${RETURNING}`;
const DELETE_NOTE_SQL = `DELETE FROM planning.capacity_leveling_lot_note
  WHERE lot_no = $1 AND revision = $2
  RETURNING lot_no`;

const parseLotNo = (value) => {
  const lotNo = typeof value === "string" ? value.trim() : "";
  if (!lotNo || lotNo.length > LOT_NO_MAX_LENGTH) throw new ValidationError("A valid lot number is required.");
  return lotNo;
};

/** An empty note clears it. baseRevision is the revision the client last read (0 = no note). */
const parseLotNotePayload = (body) => {
  const lotNo = parseLotNo(body?.lotNo);
  if (typeof body?.note !== "string") throw new ValidationError("The note must be text.");
  const note = body.note.trim();
  if (note.length > NOTE_MAX_LENGTH) throw new ValidationError(`A note can be up to ${NOTE_MAX_LENGTH} characters.`);
  const baseRevision = body?.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new ValidationError("The note revision is invalid.");
  return { lotNo, note, baseRevision };
};

const toNoteEntry = (row) => (row ? {
  note: row.note,
  revision: Number(row.revision),
  updatedBy: row.updated_by_name,
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
} : null);

const createLotNoteRouter = ({ pool, verifyPlanner, fail, broadcastNote }) => {
  const router = express.Router();
  const readNote = async (lotNo) => toNoteEntry((await pool.query(SELECT_NOTE_SQL, [lotNo])).rows[0]);

  router.get("/lot-notes", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { rows } = await pool.query(SELECT_ALL_NOTES_SQL);
      const notes = {};
      for (const row of rows) {
        if (row?.lot_no) notes[row.lot_no] = toNoteEntry(row);
      }
      return res.json({ status: "OK", data: notes });
    } catch (error) {
      if (error?.code === "42P01") return res.json({ status: "OK", data: {} });
      return fail(res, error, "Unable to load lot notes. Please try again.");
    }
  });

  router.get("/lot-note", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      return res.json({ status: "OK", data: await readNote(parseLotNo(req.query.lotNo)) });
    } catch (error) {
      return fail(res, error, "Unable to load the lot note. Please try again.");
    }
  });

  router.put("/lot-note", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { lotNo, note, baseRevision } = parseLotNotePayload(req.body);
      // The author always comes from the verified token, never from the request body.
      const username = String(req.user?.username || "admin").slice(0, NAME_MAX_LENGTH);
      const displayName = String(req.user?.full_name || username).slice(0, NAME_MAX_LENGTH);
      if (!note) {
        if (baseRevision > 0 && (await pool.query(DELETE_NOTE_SQL, [lotNo, baseRevision])).rows.length) {
          broadcastNote?.({ kind: "lot", lotNo, entry: null });
          return res.json({ status: "OK", data: null });
        }
      } else {
        const { rows } = baseRevision > 0
          ? await pool.query(UPDATE_NOTE_SQL, [lotNo, note, username, displayName, baseRevision])
          : await pool.query(INSERT_NOTE_SQL, [lotNo, note, username, displayName]);
        if (rows.length) {
          const saved = toNoteEntry(rows[0]);
          broadcastNote?.({ kind: "lot", lotNo, entry: saved });
          return res.json({ status: "OK", data: saved });
        }
      }
      const current = await readNote(lotNo);
      // Clearing a note that is already gone leaves the same result, so it is not a conflict.
      if (!note && !current) return res.json({ status: "OK", data: null });
      return res.status(409).json({ status: "ERROR", code: "NOTE_CONFLICT",
        message: "Someone else changed this note. The latest note is shown; review it and save again.", data: current });
    } catch (error) {
      return fail(res, error, "Unable to save the lot note. Please try again.");
    }
  });

  return router;
};

module.exports = { createLotNoteRouter, parseLotNotePayload, LOT_NO_MAX_LENGTH, NOTE_MAX_LENGTH };
