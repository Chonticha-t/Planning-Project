const isDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// Lots planned on this day in the current Capacity Leveling plan (v2 tables): the cards of
// each gate's newest revision.
// A log row is not believed while Summary Gate, rebuilt after that scan, still has the lot coming to or in
// the gate: the log can name a gate the lot has not reached (AT-FVAC logged from a scan the routing puts in
// AT-FADL), or the lot came back. Capacity Leveling applies the same rule (mergeLiveStatusIntoLockedRows), so
// the lot stays in both queues. The 10 minutes let Summary Gate (every 5) catch up with a real finish.
const FINISHED_LOG_SQL = `WITH current_revision AS (
  SELECT DISTINCT ON (r.gate_name) r.gate_name, r.revision_no
  FROM planning.capacity_leveling_revision r
  ORDER BY r.gate_name, r.revision_no DESC
), planned_on_day AS (
  SELECT DISTINCT c.lot_no, c.gate_name
  FROM current_revision cr
  JOIN planning.capacity_leveling_revision_card c
    ON c.gate_name = cr.gate_name AND c.revision_no = cr.revision_no
  WHERE c.card_kind = 'lot'
    AND c.planned_date = ($1::text)::date
)
SELECT g.prd_name, g.lot_no, g.gate_name, g.next_gate, g.source_process, g.scan_type,
  to_char(g.source_in_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS scanned_at,
  g.work_date::text AS work_date, g.shift,
  g.process_group,
  COALESCE(g.source_updated_at::text, g.recorded_at::text) AS updated_at
  FROM planning.gate_output_log g
  WHERE g.gate_name <> 'PRE_FFPC'
    AND (
      g.work_date = ($1::text)::date
      OR EXISTS (
        SELECT 1 FROM planned_on_day p
        WHERE p.lot_no = g.lot_no AND p.gate_name = g.gate_name
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM planning.planning_summary_gate s
      WHERE TRIM(s.lot_no) = g.lot_no AND s.gate_name = g.gate_name
        AND s.gate_state IN ('coming', 'in_gate')
        AND s.updated_at > g.source_in_date + INTERVAL '10 minutes'
    )
  ORDER BY g.source_in_date DESC, g.lot_no LIMIT 5001`;

function createFinishedHandler({ pool, cache }) {
  const load = async date => {
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout = '8s'");
      await client.query("SET LOCAL lock_timeout = '2s'");
      const finished = (await client.query(FINISHED_LOG_SQL, [date])).rows;
      if (finished.length > 5000) throw new Error("WIP_LIMIT");
      const rows = finished.map(row => ({
        id: JSON.stringify([row.prd_name, row.lot_no, row.gate_name]),
        product: row.prd_name,
        lotNo: row.lot_no,
        gate: row.gate_name,
        nextGate: row.next_gate,
        currentProcess: row.source_process,
        scannedAt: row.scanned_at,
        ...(row.work_date ? { workDate: row.work_date } : {}),
        ...(row.shift ? { shift: row.shift } : {}),
        scanType: "SCAN IN",
        processGroup: row.process_group,
        sourceUpdatedAt: row.updated_at,
      }));
      await client.query("COMMIT");
      // "latest_wip_only" is a legacy name: rows now come from gate_output_log. The frontend
      // (useFinishedToday.ts) checks this exact value, so rename both together.
      return { date, rows, unresolved: 0, coverage: "latest_wip_only", checkedAt: new Date().toISOString() };
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client?.release(); }
  };

  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const date = req.query.date;
    if (!isDay(date)) return res.status(400).json({ code: "INVALID_DATE", message: "Choose a valid calendar date." });
    try {
      if (!cache) return res.json({ status: "OK", data: await load(date) });
      const result = await cache.read(date, () => load(date), { force: req.query.refresh === "true" });
      res.set("X-In-Gate-Cache", result.status);
      return res.json({ status: "OK", data: result.value });
    } catch {
      return res.status(503).json({ code: "FINISHED_UNAVAILABLE", message: "Unable to read finished evidence from gate output log. Please retry." });
    }
  };
}

module.exports = { createFinishedHandler };
