const { priorityForDayLeft } = require("../WorkingDayCalendar/workingCalendar");

// SO priority for Planning In Gate's line board, counted the way Planning Summary counts it: working
// days from today to the SO's Ship to P1 (priorityForDayLeft: Urgent < 0, High <= 3, Top <= 7,
// Next Week <= 14, else Next Plan). Ship to P1 is read from planning.planning_summary by product and
// SO due date, the pair every In Gate card carries. Read only.

const MAX_ITEMS = 5000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const SHIP_DATE_SQL = `SELECT prd_name, to_char(due_date, 'YYYY-MM-DD') AS due_date,
    to_char(MIN(ship_to_p1), 'YYYY-MM-DD') AS ship_to_p1
  FROM planning.planning_summary
  WHERE (prd_name, due_date) IN (SELECT * FROM unnest($1::text[], $2::date[]))
    AND ship_to_p1 IS NOT NULL
  GROUP BY prd_name, due_date`;

const pairKey = (product, dueDate) => JSON.stringify([product, dueDate]);

function parsePriorityItems(body) {
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) throw new Error("INVALID_REQUEST");
  const seen = new Map();
  for (const item of body.items) {
    const product = typeof item?.product === "string" ? item.product.trim() : "";
    const dueDate = typeof item?.dueDate === "string" ? item.dueDate.slice(0, 10) : "";
    if (!product || product.length > 150 || !DATE.test(dueDate)) throw new Error("INVALID_REQUEST");
    seen.set(pairKey(product, dueDate), { product, dueDate });
  }
  return [...seen.values()];
}

/** The date range the calendar must cover: today and every Ship to P1. */
function calendarRange(today, shipRows) {
  const dates = [today, ...shipRows.map((row) => row.ship_to_p1)].sort();
  return [dates[0], dates[dates.length - 1]];
}

/** Each pair's Ship to P1, working days left and priority; null where Planning Summary has no ship date. */
function resolvePriorities(items, shipRows, calendar, today) {
  const ship = new Map(shipRows.map((row) => [pairKey(row.prd_name, row.due_date), row.ship_to_p1]));
  return items.map(({ product, dueDate }) => {
    const shipToP1 = ship.get(pairKey(product, dueDate)) ?? null;
    if (!shipToP1) return { product, dueDate, shipToP1: null, dayLeft: null, priority: null };
    const dayLeft = calendar.dayLeft(today, shipToP1);
    return { product, dueDate, shipToP1, dayLeft, priority: priorityForDayLeft(dayLeft) };
  });
}

/** POST /priority { items: [{ product, dueDate }] }. `loadCalendar` is the cached gate calendar loader. */
function createPriorityHandler({ pool, loadCalendar }) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    let items;
    try { items = parsePriorityItems(req.body); }
    catch { return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: `Provide 1 to ${MAX_ITEMS} items with a product and a due date (YYYY-MM-DD).` }); }
    try {
      const today = (await pool.query("SELECT CURRENT_DATE::text AS today")).rows[0].today;
      const shipRows = (await pool.query(SHIP_DATE_SQL, [items.map((item) => item.product), items.map((item) => item.dueDate)])).rows;
      let results = items.map((item) => ({ ...item, shipToP1: null, dayLeft: null, priority: null }));
      if (shipRows.length) {
        const [start, end] = calendarRange(today, shipRows);
        const loaded = await loadCalendar(start, end);
        results = resolvePriorities(items, shipRows, loaded.calendar ?? loaded, today);
      }
      return res.json({ status: "OK", data: { today, results } });
    } catch (error) {
      if (error?.code === "42P01" || error?.code === "42703") {
        return res.status(503).json({ status: "ERROR", code: "SCHEMA_NOT_READY", message: "Planning Summary is not ready on this database." });
      }
      return res.status(503).json({ status: "ERROR", code: "PRIORITY_UNAVAILABLE", message: "SO priority is unavailable. Please retry." });
    }
  };
}

module.exports = { createPriorityHandler, parsePriorityItems, resolvePriorities, calendarRange, SHIP_DATE_SQL };
