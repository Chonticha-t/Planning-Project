// Persistent list of Need WIP (Input WIP) items that planners explicitly excluded from a gate board.
// Source rows in planning_summary_gate are never deleted; excluded items are simply filtered out
// of Capacity Leveling's board/load/updates for that (gate, product, due_date) and can be restored anytime.

const MAX_GATE_LEN = 50;
const MAX_PRD_LEN = 150;
const MAX_NAME_LEN = 150;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const excludedNeedKey = (gate, prdName, dueDate) =>
  `${String(gate ?? "").trim()}|${String(prdName ?? "").trim()}|${String(dueDate ?? "").trim()}`;

const isNeedWipRow = (row) => {
  const lot = typeof row?.lot_no === "string" ? row.lot_no.trim() : "";
  return row?.gate_state === "need_wip" || !lot || lot.toUpperCase() === "NEED WIP" || lot.toUpperCase() === "INPUT WIP";
};

const filterExcludedNeedWipRows = (rows, excludedSet) => {
  if (!Array.isArray(rows) || !excludedSet || excludedSet.size === 0) return rows;
  return rows.filter((row) => {
    if (!isNeedWipRow(row)) return true;
    const key = excludedNeedKey(row.gate_name, row.prd_name, row.due_date);
    return !excludedSet.has(key);
  });
};

const toPublicItem = (row) => ({
  gate: row.gate_name,
  prdName: row.prd_name,
  dueDate: row.due_date,
  arriveBy: row.arrive_by ?? null,
  qty: row.qty !== null && row.qty !== undefined ? Number(row.qty) : null,
  excludedBy: row.excluded_by,
  excludedByName: row.excluded_by_name,
  excludedAt: row.excluded_at,
});

const createExcludedNeedWipStore = (pool) => {
  let initialization;
  const ready = () => {
    if (!initialization) {
      initialization = pool
        .query(`CREATE TABLE IF NOT EXISTS planning.capacity_leveling_excluded_need_wip (
          gate_name VARCHAR(${MAX_GATE_LEN}) NOT NULL,
          prd_name VARCHAR(${MAX_PRD_LEN}) NOT NULL,
          due_date DATE NOT NULL,
          arrive_by DATE,
          qty NUMERIC,
          excluded_by VARCHAR(${MAX_NAME_LEN}) NOT NULL,
          excluded_by_name VARCHAR(${MAX_NAME_LEN}) NOT NULL,
          excluded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (gate_name, prd_name, due_date)
        )`)
        .catch((error) => {
          initialization = null;
          throw error;
        });
    }
    return initialization;
  };

  return {
    async list(db = pool) {
      await ready();
      const { rows } = await db.query(
        `SELECT gate_name, prd_name,
                to_char(due_date, 'YYYY-MM-DD') AS due_date,
                to_char(arrive_by, 'YYYY-MM-DD') AS arrive_by,
                qty::float8 AS qty,
                excluded_by, excluded_by_name,
                to_char(excluded_at, 'YYYY-MM-DD HH24:MI') AS excluded_at
         FROM planning.capacity_leveling_excluded_need_wip
         ORDER BY excluded_at DESC, gate_name ASC, prd_name ASC`
      );
      return rows.map(toPublicItem);
    },

    async exclude(db = pool, { gate, prdName, dueDate, arriveBy, qty, actor, actorName }) {
      await ready();
      const cleanGate = String(gate ?? "").trim().slice(0, MAX_GATE_LEN);
      const cleanPrd = String(prdName ?? "").trim().slice(0, MAX_PRD_LEN);
      const cleanDue = String(dueDate ?? "").trim();
      const cleanArrive = typeof arriveBy === "string" && ISO_DATE_RE.test(arriveBy.trim()) ? arriveBy.trim() : null;
      const numQty = Number.isFinite(Number(qty)) ? Number(qty) : null;
      const cleanActor = String(actor ?? "unknown").trim().slice(0, MAX_NAME_LEN);
      const cleanActorName = String(actorName ?? cleanActor).trim().slice(0, MAX_NAME_LEN);

      const { rows } = await db.query(
        `INSERT INTO planning.capacity_leveling_excluded_need_wip
           (gate_name, prd_name, due_date, arrive_by, qty, excluded_by, excluded_by_name, excluded_at)
         VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, CURRENT_TIMESTAMP)
         ON CONFLICT (gate_name, prd_name, due_date) DO UPDATE SET
           arrive_by = COALESCE(EXCLUDED.arrive_by, planning.capacity_leveling_excluded_need_wip.arrive_by),
           qty = COALESCE(EXCLUDED.qty, planning.capacity_leveling_excluded_need_wip.qty),
           excluded_by = EXCLUDED.excluded_by,
           excluded_by_name = EXCLUDED.excluded_by_name,
           excluded_at = CURRENT_TIMESTAMP
         RETURNING gate_name, prd_name,
                   to_char(due_date, 'YYYY-MM-DD') AS due_date,
                   to_char(arrive_by, 'YYYY-MM-DD') AS arrive_by,
                   qty::float8 AS qty,
                   excluded_by, excluded_by_name,
                   to_char(excluded_at, 'YYYY-MM-DD HH24:MI') AS excluded_at`,
        [cleanGate, cleanPrd, cleanDue, cleanArrive, numQty, cleanActor, cleanActorName]
      );
      return rows[0] ? toPublicItem(rows[0]) : null;
    },

    async restore(db = pool, { gate, prdName, dueDate }) {
      await ready();
      const cleanGate = String(gate ?? "").trim();
      const cleanPrd = String(prdName ?? "").trim();
      const cleanDue = String(dueDate ?? "").trim();
      const res = await db.query(
        `DELETE FROM planning.capacity_leveling_excluded_need_wip
         WHERE gate_name = $1 AND prd_name = $2 AND due_date = $3::date`,
        [cleanGate, cleanPrd, cleanDue]
      );
      return res.rowCount > 0;
    },

    async restoreGate(db = pool, gate) {
      await ready();
      const cleanGate = String(gate ?? "").trim();
      const res = await db.query(
        `DELETE FROM planning.capacity_leveling_excluded_need_wip
         WHERE gate_name = $1`,
        [cleanGate]
      );
      return res.rowCount;
    },
  };
};

module.exports = {
  createExcludedNeedWipStore,
  excludedNeedKey,
  filterExcludedNeedWipRows,
  isNeedWipRow,
};
