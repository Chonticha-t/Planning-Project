// GET /lot-status: where one lot is now, and whether an SO due still needs it. The Updates tab of the lot
// details asks for it while the lot is open, so it reads the live tables and is never cached.
const express = require("express");
const { ValidationError, isDate } = require("./capacityLeveling");

const WIP_SQL = `
  SELECT NULLIF(TRIM(w.proc_disp), '') AS proc_disp
  FROM planning.wip_in_process w
  WHERE TRIM(w.lot) = $1
  ORDER BY w.in_date DESC NULLS LAST
  LIMIT 1`;

// Every row of a lot names the same current gate and process.
const SUMMARY_SQL = `
  SELECT g.current_gate, NULLIF(TRIM(g.proc_disp), '') AS proc_disp, BOOL_OR(g.gate_state = 'in_gate') AS in_gate
  FROM planning.planning_summary_gate g
  WHERE TRIM(g.lot_no) = $1
  GROUP BY 1, 2
  LIMIT 1`;

// net_required_pcs is negative while a due is short. A PO Return due ('skipped') takes no stock and no WIP.
const SO_SQL = `
  SELECT COUNT(*) FILTER (WHERE b.so_bal > 0 AND b.status IS DISTINCT FROM 'skipped')::int AS open_dues,
         COUNT(*) FILTER (WHERE b.net_required_pcs < 0)::int AS short_dues,
         SUM(b.so_bal) FILTER (WHERE b.due_date = $2::date)::float8 AS so_bal,
         SUM(COALESCE(b.unmovement, 0) + COALESCE(b.f_g, 0)) FILTER (WHERE b.due_date = $2::date)::float8 AS stock,
         EXISTS (SELECT 1 FROM planning.planning_summary s
                 WHERE TRIM(s.prd_name) = $1 AND s.status = 'need wip') AS needs_wip
  FROM planning.so_balance b
  WHERE TRIM(b.prd_name) = $1`;

/** The answer built from the three reads; `wip` and `summary` are undefined when the lot has no row there. */
const buildLotStatus = ({ wip, summary, so }) => {
  const procDisp = wip?.proc_disp ?? summary?.proc_disp ?? null;
  // WIP is read before Summary Gate is rebuilt from it, so for some minutes the two can name different processes.
  const isBehind = Boolean(wip?.proc_disp && summary?.proc_disp && wip.proc_disp !== summary.proc_disp);
  const status = {
    inWip: Boolean(wip),
    procDisp,
    gate: summary && !isBehind ? summary.current_gate ?? null : null,
    inGate: Boolean(summary && !isBehind && summary.in_gate),
    summaryAt: isBehind ? summary.current_gate ?? summary.proc_disp : null,
    notNeeded: null,
  };
  // Summary Gate holds a WIP lot only while an SO due uses it.
  if (wip && !summary) {
    const reason = !so?.open_dues ? "no_so"
      : !so.short_dues ? "stock"
        : !so.needs_wip ? "other_lots"
          : "unknown";
    status.notNeeded = { reason, soBal: so?.so_bal ?? null, stock: so?.stock ?? null };
  }
  return status;
};

const createLotStatusRouter = ({ pool, fail }) => {
  const router = express.Router();
  router.get("/lot-status", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const read = (value) => (typeof value === "string" ? value.trim() : "");
      const lotNo = read(req.query.lot_no);
      const prdName = read(req.query.prd_name);
      const dueDate = read(req.query.due_date);
      if (!lotNo || lotNo.length > 100) throw new ValidationError("A valid lot number (lot_no) is required.");
      if (!prdName || prdName.length > 150) throw new ValidationError("A valid product name (prd_name) is required.");
      if (dueDate && !isDate(dueDate)) throw new ValidationError("The SO due date is invalid.");
      const [wip, summary, so] = await Promise.all([
        pool.query(WIP_SQL, [lotNo]),
        pool.query(SUMMARY_SQL, [lotNo]),
        pool.query(SO_SQL, [prdName, dueDate || null]),
      ]);
      return res.json({ status: "OK", data: { lotNo, ...buildLotStatus({ wip: wip.rows[0], summary: summary.rows[0], so: so.rows[0] }) } });
    } catch (error) {
      return fail(res, error, "Unable to load where the lot is now.");
    }
  });
  return router;
};

module.exports = { createLotStatusRouter, buildLotStatus };
