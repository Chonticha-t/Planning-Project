const express = require("express");
const { ValidationError, isDate } = require("./capacityLeveling");

// Widths and constraints match planning.capacity_leveling_shift_note.
const GATE_MAX_LENGTH = 20;
const NOTE_MAX_LENGTH = 1000;
const NAME_MAX_LENGTH = 150;
const VALID_SHIFT_CODES = new Set(["day", "night"]);

const RETURNING = "note, revision, updated_by_name, updated_at";
const SELECT_NOTE_SQL = `SELECT ${RETURNING}
  FROM planning.capacity_leveling_shift_note
  WHERE gate_name = $1 AND note_date = $2::date AND shift_code = $3`;
const SELECT_NOTES_BASE_SQL = `SELECT gate_name, to_char(note_date, 'YYYY-MM-DD') AS note_date, shift_code, ${RETURNING}
  FROM planning.capacity_leveling_shift_note`;
// revision 0 means the client saw no note: only create one if nobody else has meanwhile.
const INSERT_NOTE_SQL = `INSERT INTO planning.capacity_leveling_shift_note
  (gate_name, note_date, shift_code, note, revision, updated_by, updated_by_name)
  VALUES ($1, $2::date, $3, $4, 1, $5, $6)
  ON CONFLICT (gate_name, note_date, shift_code) DO NOTHING
  RETURNING ${RETURNING}`;
const UPDATE_NOTE_SQL = `UPDATE planning.capacity_leveling_shift_note
  SET note = $4, revision = revision + 1, updated_by = $5, updated_by_name = $6, updated_at = CURRENT_TIMESTAMP
  WHERE gate_name = $1 AND note_date = $2::date AND shift_code = $3 AND revision = $7
  RETURNING ${RETURNING}`;
const DELETE_NOTE_SQL = `DELETE FROM planning.capacity_leveling_shift_note
  WHERE gate_name = $1 AND note_date = $2::date AND shift_code = $3 AND revision = $4
  RETURNING gate_name`;

const parseGateName = (value) => {
  const gate = typeof value === "string" ? value.trim() : "";
  if (!gate || gate.length > GATE_MAX_LENGTH) throw new ValidationError("A valid gate name is required.");
  return gate;
};

const parseNoteDate = (value) => {
  if (!isDate(value)) throw new ValidationError("A valid note date (YYYY-MM-DD) is required.");
  return value;
};

const parseShiftCode = (value) => {
  const shift = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!VALID_SHIFT_CODES.has(shift)) throw new ValidationError("Shift must be 'day' or 'night'.");
  return shift;
};

/** An empty note clears it. baseRevision is the revision the client last read (0 = no note). */
const parseShiftNotePayload = (body) => {
  const gate = parseGateName(body?.gate);
  const date = parseNoteDate(body?.date);
  const shift = parseShiftCode(body?.shift);
  if (typeof body?.note !== "string") throw new ValidationError("The note must be text.");
  const note = body.note.trim();
  if (note.length > NOTE_MAX_LENGTH) throw new ValidationError(`A note can be up to ${NOTE_MAX_LENGTH} characters.`);
  const baseRevision = body?.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new ValidationError("The note revision is invalid.");
  return { gate, date, shift, note, baseRevision };
};

const toNoteEntry = (row) => (row ? {
  note: row.note,
  revision: Number(row.revision),
  updatedBy: row.updated_by_name,
  updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
} : null);

const shiftNoteKey = (gate, date, shift) => `${gate}|${date}|${shift}`;

const createShiftNoteRouter = ({ pool, verifyPlanner, fail, broadcastNote }) => {
  const router = express.Router();
  const readNote = async (gate, date, shift) =>
    toNoteEntry((await pool.query(SELECT_NOTE_SQL, [gate, date, shift])).rows[0]);

  router.get("/shift-notes", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const clauses = [];
      const params = [];
      if (req.query.gate !== undefined && req.query.gate !== "") {
        params.push(parseGateName(req.query.gate));
        clauses.push(`gate_name = $${params.length}`);
      }
      if (req.query.startdate !== undefined && req.query.startdate !== "") {
        params.push(parseNoteDate(req.query.startdate));
        clauses.push(`note_date >= $${params.length}::date`);
      }
      if (req.query.stopdate !== undefined && req.query.stopdate !== "") {
        params.push(parseNoteDate(req.query.stopdate));
        clauses.push(`note_date <= $${params.length}::date`);
      }
      const sql = clauses.length ? `${SELECT_NOTES_BASE_SQL} WHERE ${clauses.join(" AND ")}` : SELECT_NOTES_BASE_SQL;
      const { rows } = await pool.query(sql, params);
      const notes = {};
      for (const row of rows) {
        if (row?.gate_name && row?.note_date && row?.shift_code) {
          notes[shiftNoteKey(row.gate_name, row.note_date, row.shift_code)] = toNoteEntry(row);
        }
      }
      return res.json({ status: "OK", data: notes });
    } catch (error) {
      if (error?.code === "42P01") return res.json({ status: "OK", data: {} });
      return fail(res, error, "Unable to load shift notes. Please try again.");
    }
  });

  router.put("/shift-note", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { gate, date, shift, note, baseRevision } = parseShiftNotePayload(req.body);
      // The author always comes from the verified token, never from the request body.
      const username = String(req.user?.username || "admin").slice(0, NAME_MAX_LENGTH);
      const displayName = String(req.user?.full_name || username).slice(0, NAME_MAX_LENGTH);
      if (!note) {
        if (baseRevision > 0 && (await pool.query(DELETE_NOTE_SQL, [gate, date, shift, baseRevision])).rows.length) {
          broadcastNote?.({ kind: "shift", gate, date, shift, entry: null });
          return res.json({ status: "OK", data: null });
        }
      } else {
        const { rows } = baseRevision > 0
          ? await pool.query(UPDATE_NOTE_SQL, [gate, date, shift, note, username, displayName, baseRevision])
          : await pool.query(INSERT_NOTE_SQL, [gate, date, shift, note, username, displayName]);
        if (rows.length) {
          const saved = toNoteEntry(rows[0]);
          broadcastNote?.({ kind: "shift", gate, date, shift, entry: saved });
          return res.json({ status: "OK", data: saved });
        }
      }
      const current = await readNote(gate, date, shift);
      // Clearing a note that is already gone leaves the same result, so it is not a conflict.
      if (!note && !current) return res.json({ status: "OK", data: null });
      return res.status(409).json({
        status: "ERROR",
        code: "NOTE_CONFLICT",
        message: "Someone else changed this shift note. The latest note is shown; review it and save again.",
        data: current,
      });
    } catch (error) {
      return fail(res, error, "Unable to save the shift note. Please try again.");
    }
  });

  return router;
};

module.exports = {
  createShiftNoteRouter,
  parseShiftNotePayload,
  shiftNoteKey,
  GATE_MAX_LENGTH,
  NOTE_MAX_LENGTH,
};
