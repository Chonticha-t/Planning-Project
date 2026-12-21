const express = require("express");
const { addDays, buildDays, buildOverviewRows, isIsoDate } = require("./overviewCalc");

const DEFAULT_DAYS = 14;
const MAX_DAYS = 62;
const ITEM_PREFIXES = new Set(["94", "95"]);
// After the working-day calendar fails, use the Sunday-off fallback for this long before retrying.
const CALENDAR_RETRY_MS = 60000;

const setNoCache = (res) => {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  });
};

const asStr = (val) => {
  if (Array.isArray(val)) return String(val[0] ?? "").trim();
  return typeof val === "string" ? val.trim() : "";
};

const latest = (...values) => values.filter(Boolean).sort().pop() || null;

/**
 * GET /table?days=14&startdate=YYYY-MM-DD&item_prefix=94|95
 * Read-only. Returns the shown working days and, per product with open PO, the cumulative
 * PO balance and B/L FG for each of those days.
 */
const createPlanningOverviewRouter = ({ query, connect, loadWorkingCalendar, now = Date.now }) => {
  const router = express.Router();
  let calendarFailedAt = -Infinity;

  // Read PO and supply on one REPEATABLE READ snapshot when a pool client is available,
  // so a 5-minute smartfactory DELETE+INSERT cannot split the two queries.
  const withReadSnapshot = async (fn) => {
    if (typeof connect !== "function") return fn(query);
    const client = await connect();
    let inTx = false;
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      inTx = true;
      const result = await fn((text, params) => client.query(text, params));
      await client.query("COMMIT");
      inTx = false;
      return result;
    } catch (err) {
      if (inTx) await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };

  const workingDayCheck = async (start, end) => {
    if (typeof loadWorkingCalendar !== "function" || now() - calendarFailedAt < CALENDAR_RETRY_MS) {
      return null;
    }
    try {
      const calendar = await loadWorkingCalendar(start, end);
      return (iso) => calendar.isWorking(iso);
    } catch (err) {
      calendarFailedAt = now();
      console.warn("Planning Overview: working-day calendar unavailable, hiding Sundays instead:", err.message);
      return null;
    }
  };

  router.get("/table", async (req, res) => {
    setNoCache(res);
    const startParam = asStr(req.query.startdate);
    const daysParam = asStr(req.query.days);
    const itemPrefix = asStr(req.query.item_prefix);
    const span = daysParam ? Number(daysParam) : DEFAULT_DAYS;

    let error = "";
    if (startParam && !isIsoDate(startParam)) error = "Invalid startdate format. Expected YYYY-MM-DD.";
    else if (!Number.isInteger(span) || span < 1 || span > MAX_DAYS) error = `days must be a whole number from 1 to ${MAX_DAYS}.`;
    else if (itemPrefix && !ITEM_PREFIXES.has(itemPrefix)) error = "item_prefix must be 94 or 95.";
    if (error) return res.status(400).json({ status: "ERROR", data: null, message: error });

    try {
      const todayRes = await query("SELECT CURRENT_DATE::text AS today");
      const today = todayRes.rows[0]?.today;
      const start = startParam || today;
      const end = addDays(start, span - 1);

      const isWorking = await workingDayCheck(start, end);
      const days = buildDays(start, end, today, isWorking);
      const base = { today, start, end, calendar: isWorking ? "working-calendar" : "fallback", days, products: [], updated_at: null };
      if (!days.length) {
        return res.json({ status: "OK", data: base, message: "No working days in this range." });
      }

      const lastDay = days[days.length - 1].date;
      const poParams = [lastDay];
      let itemCondition = "";
      if (itemPrefix) {
        poParams.push(`${itemPrefix}%`);
        itemCondition = "AND TRIM(b.item) LIKE $2";
      }

      const { poLines, supply } = await withReadSnapshot(async (runQuery) => {
        const poRes = await runQuery(
          `
            SELECT b.prd_name,
                   to_char(b.due_date, 'YYYY-MM-DD') AS due_date,
                   SUM(b.so_bal)::float8 AS qty
            FROM planning.so_balance b
            WHERE b.due_date <= $1::date
              AND b.so_bal > 0
              -- Skip Stock (OPR): so_balance cuts no stock and needs nothing for these due dates
              AND b.status IS DISTINCT FROM 'skipped'
              ${itemCondition}
            GROUP BY b.prd_name, b.due_date
          `,
          poParams
        );
        const rows = poRes.rows || [];
        const names = [...new Set(rows.map((r) => r.prd_name).filter(Boolean))];
        if (!names.length) return { poLines: rows, supply: [] };

        // F/G and Unmovement are running balances per SO line, so the largest value is the stock on hand.
        // COLLATE "C" keeps MAX(item) deterministic across primary (Thai_Thailand.874) and mirror (en_US.UTF-8).
        const supplyRes = await runQuery(
          `
            SELECT prd_name,
                   MAX(TRIM(item) COLLATE "C") AS item,
                   COALESCE(MAX(f_g), 0)::float8 AS f_g,
                   COALESCE(MAX(unmovement), 0)::float8 AS unmovement,
                   to_char(MAX(updated_at), 'YYYY-MM-DD HH24:MI:SS') AS updated_at
            FROM planning.so_balance
            WHERE prd_name = ANY($1::text[])
            GROUP BY prd_name
          `,
          [names]
        );
        return { poLines: rows, supply: supplyRes.rows || [] };
      });

      if (!poLines.some((r) => Boolean(r.prd_name))) {
        return res.json({ status: "OK", data: base, message: "No open PO in this range." });
      }

      const products = buildOverviewRows({ days, poLines, supply, wip: [] });
      const updatedAt = latest(...supply.map((r) => r.updated_at));

      return res.json({
        status: "OK",
        data: { ...base, products, updated_at: updatedAt },
        message: products.length ? "Data found." : "No open PO in this range.",
      });
    } catch (err) {
      console.error("Error in GET /planning_overview/table:", err);
      return res.status(500).json({ status: "ERROR", data: null, message: "Internal server error" });
    }
  });

  return router;
};

module.exports = { createPlanningOverviewRouter, DEFAULT_DAYS, MAX_DAYS };
