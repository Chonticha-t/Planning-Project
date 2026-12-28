const express = require("express");
const { randomUUID } = require("node:crypto");
const { LEVELING_GATES, MANPOWER_ONLY_GATES, LINE_MP_GATES, ValidationError, isDate } = require("../Capacity Leveling/capacityLeveling");

// A machine (or an unnamed "Line 7") added or stopped on one factory day (action 'open' / 'close', from
// start_time to the end of the run_until shift), today or planned ahead. Planning In Gate and Planning
// Leveling both make and read these changes: they add to the day's capacity in the browser
// (frontend capacityChanges.ts), and the capacity settings and saved plans stay as they are.
// Undoing a change keeps the row (closed_at), so who did what stays on record; reads list what was
// undone in the last days too, so a planner sees who took a change back.
// DDL: docs/in-gate-extra-machine.md. Without the table, reads answer an empty list and writes 503.
const DAY_START = 8 * 60; // The factory day runs 08:00-08:00: D/S to 20:00, then N/S.
const DAY_SHIFT_END = 20 * 60;
const DAY_END = 32 * 60;
/** How many days ahead a change can be planned, and the longest range one read may ask for. */
const DAYS_AHEAD = 90;
const MAX_RANGE_DAYS = 400;
const UNDONE_DAYS = 7;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const UNNAMED_LINE = /^Line [1-9]\d{0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Minutes after 00:00 of the factory day; 00:00-07:59 belongs to the evening before. */
const workMinute = (time) => {
  const [hour, minute] = time.split(":").map(Number);
  const value = hour * 60 + minute;
  return value < DAY_START ? value + 24 * 60 : value;
};

/** The factory date and minute of a moment, in Bangkok time (same rule as frontend todayRollover.ts). */
const factoryClock = (now) => {
  const local = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const time = local.toISOString().slice(11, 16);
  if (time < "08:00") local.setUTCDate(local.getUTCDate() - 1);
  return { date: local.toISOString().slice(0, 10), minute: workMinute(time) };
};

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** The dates to list: one day (`date`) or a range (`from`, `to`). */
const parseRange = ({ date, from = date, to = from }) => {
  if (!isDate(from) || !isDate(to)) throw new ValidationError("Choose a valid date (YYYY-MM-DD).");
  if (to < from || to > addDays(from, MAX_RANGE_DAYS)) throw new ValidationError(`Choose a range of at most ${MAX_RANGE_DAYS} days.`);
  return [from, to];
};

const parseOpenPayload = (body, clock) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("Choose a machine.");
  const { gate, date, startTime, runUntil, action = "open" } = body;
  if (action !== "open" && action !== "close") throw new ValidationError("Choose whether to add or stop the machine.");
  if (!LEVELING_GATES.includes(gate)) throw new ValidationError("Choose a valid gate.");
  if (MANPOWER_ONLY_GATES.has(gate)) throw new ValidationError(`${gate} counts people, not machines. Change its manpower in Capacity Configuration.`);
  // Its lines open by MP group as far as its people and max lines allow (mpLines.js); a machine has no group.
  if (Object.hasOwn(LINE_MP_GATES, gate)) throw new ValidationError(`${gate} opens its lines by MP group. Change its max lines or manpower in Capacity Configuration.`);
  if (!isDate(date)) throw new ValidationError("Choose a valid date (YYYY-MM-DD).");
  if (date < clock.date) throw new ValidationError("This day is over. Reload the page and choose today or a later date.");
  if (date > addDays(clock.date, DAYS_AHEAD)) throw new ValidationError(`Choose a date within ${DAYS_AHEAD} days from today.`);
  const mcNo = typeof body.mcNo === "string" ? body.mcNo.trim() : "";
  if (!mcNo || mcNo.length > 100 || /[\x00-\x1f\x7f]/.test(mcNo)) throw new ValidationError("Choose a machine.");
  if (typeof startTime !== "string" || !TIME.test(startTime)) throw new ValidationError("Choose a valid start time (HH:MM).");
  if (runUntil !== "day" && runUntil !== "night") throw new ValidationError("Choose until when: end of D/S or end of N/S.");
  const end = runUntil === "day" ? DAY_SHIFT_END : DAY_END;
  if (workMinute(startTime) >= end || (date === clock.date && clock.minute >= end)) throw new ValidationError("The start time must be before the end of the shift chosen.");
  return { gate, date, mcNo, startTime, runUntil, action };
};

// The action column came after the table: without it every row is an added machine.
const columns = (hasAction) => `extra_machine_id, gate_name, to_char(work_date, 'YYYY-MM-DD') AS work_date, mc_no,
         to_char(start_time, 'HH24:MI') AS start_time, run_until, opened_by_name, opened_at${hasAction ? ", action" : ""}`;

const listSql = (hasAction) => `
  SELECT ${columns(hasAction)}, closed_by_name, closed_at
  FROM planning.in_gate_extra_machine
  WHERE work_date BETWEEN $1::date AND $2::date
    AND (closed_at IS NULL OR closed_at > CURRENT_TIMESTAMP - INTERVAL '${UNDONE_DAYS} days')
  ORDER BY work_date, opened_at, extra_machine_id`;

// The machines of the gate; a gate with none there has unnamed lines instead.
const GATE_MACHINES_SQL = `
  SELECT DISTINCT TRIM(mc_no) AS mc_no
  FROM planning.machines_classify
  WHERE TRIM(gate) = $1 AND NULLIF(TRIM(mc_no), '') IS NOT NULL`;

const OPEN_SQL = `
  INSERT INTO planning.in_gate_extra_machine (
    extra_machine_id, gate_name, work_date, mc_no, start_time, run_until, opened_by, opened_by_name
  ) VALUES ($1::uuid, $2, $3::date, $4, $5::time, $6, $7, $8)
  RETURNING ${columns(false)}`;

const CLOSE_SQL = `
  INSERT INTO planning.in_gate_extra_machine (
    extra_machine_id, gate_name, work_date, mc_no, start_time, run_until, opened_by, opened_by_name, action
  ) VALUES ($1::uuid, $2, $3::date, $4, $5::time, $6, $7, $8, 'close')
  RETURNING ${columns(true)}`;

const UNDO_SQL = `
  UPDATE planning.in_gate_extra_machine
  SET closed_by = $2, closed_by_name = $3, closed_at = CURRENT_TIMESTAMP
  WHERE extra_machine_id = $1::uuid AND closed_at IS NULL
  RETURNING ${columns(false)}`;

const isoTime = (value) => (value instanceof Date ? value.toISOString() : String(value));

const formatRow = (row) => ({
  id: row.extra_machine_id,
  gate: row.gate_name,
  date: row.work_date,
  mcNo: row.mc_no,
  action: row.action ?? "open",
  startTime: row.start_time,
  runUntil: row.run_until,
  openedBy: row.opened_by_name,
  openedAt: isoTime(row.opened_at),
});

/** The changes in force, and those undone lately, the latest first. */
const splitRows = (rows) => ({
  machines: rows.filter((row) => !row.closed_at).map(formatRow),
  undone: rows.filter((row) => row.closed_at)
    .map((row) => ({ ...formatRow(row), undoneBy: row.closed_by_name, undoneAt: isoTime(row.closed_at) }))
    .sort((a, b) => b.undoneAt.localeCompare(a.undoneAt)),
});

const DONE = { open: "added", close: "stopped" };

const isSchemaMissing = (error) => error?.code === "42P01" || error?.code === "42703";

function createInGateExtraMachineRouter({ pool, verifyPlanner, now = () => new Date() }) {
  const router = express.Router();
  const actorOf = (req) => {
    const username = String(req.user?.username || "admin").trim().slice(0, 150) || "admin";
    return [username, String(req.user?.full_name || username).trim().slice(0, 150) || username];
  };
  const refuse = (res, status, code, message) => res.status(status).json({ status: "ERROR", code, message });
  const fail = (res, error, message) => {
    if (error instanceof ValidationError) return refuse(res, 400, "INVALID_REQUEST", error.message);
    if (error?.code === "42703") {
      return refuse(res, 503, "SCHEMA_NOT_READY", "Stopping a machine is not set up yet: planning.in_gate_extra_machine has no action column.");
    }
    if (isSchemaMissing(error)) {
      return refuse(res, 503, "SCHEMA_NOT_READY", "Adding and stopping machines is not set up yet: the table planning.in_gate_extra_machine is missing.");
    }
    return refuse(res, 503, "UNAVAILABLE", message);
  };

  const readRows = async (range) => {
    try {
      return { rows: (await pool.query(listSql(true), range)).rows, closeReady: true };
    } catch (error) {
      if (error?.code !== "42703") throw error;
      return { rows: (await pool.query(listSql(false), range)).rows, closeReady: false };
    }
  };
  /** "Line 7 was already added by Anna": what the planner who came second needs to know. */
  const alreadyChanged = async ({ gate, date, mcNo }) => {
    const found = await readRows([date, date])
      .then(({ rows }) => splitRows(rows).machines.find((item) => item.gate === gate && item.mcNo === mcNo)).catch(() => null);
    return found ? `${mcNo} was already ${DONE[found.action]} on this date by ${found.openedBy}. Nothing was changed.`
      : `${mcNo} was already changed on this date. Nothing was changed.`;
  };

  // Read-only, like the queue order: viewers and TV screens see the added machines too.
  router.get("/extra_machine", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { rows, closeReady } = await readRows(parseRange(req.query));
      return res.json({ status: "OK", data: { ...splitRows(rows), schemaReady: true, closeReady } });
    } catch (error) {
      if (isSchemaMissing(error)) return res.json({ status: "OK", data: { machines: [], undone: [], schemaReady: false, closeReady: false } });
      return fail(res, error, "Unable to load the machines added or stopped. Please try again.");
    }
  });

  router.post("/extra_machine", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let input;
    try {
      input = parseOpenPayload(req.body, factoryClock(now()));
      const machines = (await pool.query(GATE_MACHINES_SQL, [input.gate])).rows.map((row) => row.mc_no);
      // A gate with a machine list can still run unnamed lines (a Daily MC keeps only the count), so those can be closed.
      const unnamed = UNNAMED_LINE.test(input.mcNo) && (!machines.length || input.action === "close");
      if (!unnamed && !machines.includes(input.mcNo)) {
        throw new ValidationError(`${input.mcNo} is not a machine of ${input.gate}.`);
      }
      const { rows } = await pool.query(input.action === "close" ? CLOSE_SQL : OPEN_SQL, [randomUUID(), input.gate, input.date, input.mcNo, input.startTime,
        input.runUntil, ...actorOf(req)]);
      return res.json({ status: "OK", data: { machine: formatRow(rows[0]) }, message: `${input.mcNo} ${DONE[input.action]}.` });
    } catch (error) {
      // The unique index on active rows: two planners changed the same machine.
      if (error?.code === "23505") return refuse(res, 409, "ALREADY_CHANGED", await alreadyChanged(input));
      return fail(res, error, "Unable to change the machine. Nothing was changed.");
    }
  });

  router.delete("/extra_machine/:id", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!UUID.test(req.params.id)) throw new ValidationError("Choose a machine that was added or stopped.");
      const { rows } = await pool.query(UNDO_SQL, [req.params.id, ...actorOf(req)]);
      if (!rows.length) return refuse(res, 404, "NOT_ACTIVE", "This change was already undone.");
      return res.json({ status: "OK", data: { machine: formatRow(rows[0]) }, message: `${rows[0].mc_no} is back to its capacity setting.` });
    } catch (error) {
      return fail(res, error, "Unable to undo the change. Nothing was changed.");
    }
  });

  return router;
}

module.exports = { createInGateExtraMachineRouter, parseOpenPayload, factoryClock, workMinute };
