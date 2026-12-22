// SO priority for Planning In Gate's line board, read directly from planning.planning_summary so it
// matches Planning Summary exactly: lots already inside FFPC have priority "Normal" (no badge),
// while PRE_FFPC lots and Need WIP rows carry Urgent / High / Top / Next Week / Next Plan. Read only.

const MAX_ITEMS = 5000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRIORITY_RANK = ["Urgent", "High", "Top", "Next Week", "Next Plan"];

const PRIORITY_SQL = `SELECT
    prd_name,
    to_char(due_date, 'YYYY-MM-DD') AS due_date,
    NULLIF(TRIM(COALESCE(lot_no, '')), '') AS lot_no,
    priority,
    day_left::int4 AS day_left,
    to_char(ship_to_p1, 'YYYY-MM-DD') AS ship_to_p1
  FROM planning.planning_summary
  WHERE (
      (prd_name, due_date) IN (SELECT * FROM unnest($1::text[], $2::date[]))
      OR (cardinality($3::text[]) > 0 AND TRIM(lot_no) = ANY($3::text[]))
    )
    AND (status IS NULL OR LOWER(TRIM(status)) <> 'ready')`;

const normalizeLotNo = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

const itemKey = (product, dueDate, lotNo = null) => JSON.stringify([product, dueDate, normalizeLotNo(lotNo)]);
const productLotKey = (product, lotNo) => JSON.stringify([product, normalizeLotNo(lotNo)]);

function normalizePriority(value) {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  if (!upper || upper === "NORMAL") return null;
  if (upper === "URGENT" || upper === "P1") return "Urgent";
  if (upper === "HIGH" || upper === "P2") return "High";
  if (upper.includes("TOP")) return "Top";
  if (upper === "NEXT WEEK") return "Next Week";
  if (upper === "NEXT PLAN") return "Next Plan";
  return null;
}

function parsePriorityItems(body) {
  if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) throw new Error("INVALID_REQUEST");
  const seen = new Map();
  for (const item of body.items) {
    const product = typeof item?.product === "string" ? item.product.trim() : "";
    const dueDate = typeof item?.dueDate === "string" ? item.dueDate.slice(0, 10) : "";
    if (item?.lotNo !== undefined && item?.lotNo !== null && typeof item.lotNo !== "string") {
      throw new Error("INVALID_REQUEST");
    }
    const lotNo = normalizeLotNo(item?.lotNo);
    if (!product || product.length > 150 || !DATE.test(dueDate) || (lotNo && lotNo.length > 100)) {
      throw new Error("INVALID_REQUEST");
    }
    seen.set(itemKey(product, dueDate, lotNo), { product, dueDate, lotNo });
  }
  return [...seen.values()];
}

function pickMostPressingRow(rows) {
  if (!rows || rows.length === 0) return null;
  let bestRow = rows[0];
  let bestPriority = normalizePriority(bestRow.priority);
  let bestRank = bestPriority ? PRIORITY_RANK.indexOf(bestPriority) : Number.POSITIVE_INFINITY;
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const priority = normalizePriority(row.priority);
    const rank = priority ? PRIORITY_RANK.indexOf(priority) : Number.POSITIVE_INFINITY;
    if (rank < bestRank) {
      bestRow = row;
      bestPriority = priority;
      bestRank = rank;
    }
  }
  return {
    shipToP1: bestRow.ship_to_p1 ?? null,
    dayLeft: bestRow.day_left === null || bestRow.day_left === undefined ? null : Number(bestRow.day_left),
    priority: bestPriority,
  };
}

/**
 * Resolve each requested (product, dueDate, lotNo) directly from planning.planning_summary rows.
 * Physical lots match by (prd_name, due_date, lot_no) first, falling back to (prd_name, lot_no) if
 * Planning Summary moved the lot's due date after the Capacity Leveling snapshot was saved.
 * Need WIP items (lotNo === null) match (prd_name, due_date, lot_no IS NULL).
 */
function resolvePriorities(items, summaryRows) {
  const byExact = new Map();
  const byProductLot = new Map();
  for (const row of summaryRows) {
    const prd = typeof row.prd_name === "string" ? row.prd_name.trim() : "";
    const due = typeof row.due_date === "string" ? row.due_date.slice(0, 10) : "";
    const lot = normalizeLotNo(row.lot_no);
    if (!prd || !due) continue;
    const exactKey = itemKey(prd, due, lot);
    const list = byExact.get(exactKey);
    if (list) list.push(row);
    else byExact.set(exactKey, [row]);
    if (lot) {
      const plKey = productLotKey(prd, lot);
      const plList = byProductLot.get(plKey);
      if (plList) plList.push(row);
      else byProductLot.set(plKey, [row]);
    }
  }

  return items.map(({ product, dueDate, lotNo = null }) => {
    const normalizedLot = normalizeLotNo(lotNo);
    const exactRows = byExact.get(itemKey(product, dueDate, normalizedLot));
    const matchedRows = exactRows?.length
      ? exactRows
      : normalizedLot
        ? byProductLot.get(productLotKey(product, normalizedLot))
        : null;
    const picked = pickMostPressingRow(matchedRows);
    if (!picked) {
      return { product, dueDate, lotNo: normalizedLot, shipToP1: null, dayLeft: null, priority: null };
    }
    return { product, dueDate, lotNo: normalizedLot, ...picked };
  });
}

/** POST /priority { items: [{ product, dueDate, lotNo? }] }. */
function createPriorityHandler({ pool }) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    let items;
    try { items = parsePriorityItems(req.body); }
    catch { return res.status(400).json({ status: "ERROR", code: "INVALID_REQUEST", message: `Provide 1 to ${MAX_ITEMS} items with a product, due date (YYYY-MM-DD), and optional lotNo.` }); }
    try {
      const today = (await pool.query("SELECT CURRENT_DATE::text AS today")).rows[0].today;
      const pairMap = new Map();
      const lotSet = new Set();
      for (const item of items) {
        pairMap.set(JSON.stringify([item.product, item.dueDate]), item);
        if (item.lotNo) lotSet.add(item.lotNo);
      }
      const uniquePairs = [...pairMap.values()];
      const summaryRows = (await pool.query(PRIORITY_SQL, [
        uniquePairs.map((item) => item.product),
        uniquePairs.map((item) => item.dueDate),
        [...lotSet],
      ])).rows;
      const results = resolvePriorities(items, summaryRows);
      return res.json({ status: "OK", data: { today, results } });
    } catch (error) {
      if (error?.code === "42P01" || error?.code === "42703") {
        return res.status(503).json({ status: "ERROR", code: "SCHEMA_NOT_READY", message: "Planning Summary is not ready on this database." });
      }
      return res.status(503).json({ status: "ERROR", code: "PRIORITY_UNAVAILABLE", message: "SO priority is unavailable. Please retry." });
    }
  };
}

module.exports = { createPriorityHandler, parsePriorityItems, resolvePriorities, normalizePriority, PRIORITY_SQL };
