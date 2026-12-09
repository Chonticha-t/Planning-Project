const normalized = value => typeof value === "string" ? value.replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ") : "";
const isDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// Lots planned on this day in the current Capacity Leveling plan (v2 tables): the cards of
// each gate's newest revision.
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
  g.process_group,
  COALESCE(g.source_updated_at::text, g.recorded_at::text) AS updated_at
  FROM planning.gate_output_log g
  WHERE g.gate_name <> 'PRE_FFPC'
    AND (
      (g.source_in_date >= ($1::text)::date AND g.source_in_date < ($1::text)::date + INTERVAL '1 day')
      OR EXISTS (
        SELECT 1 FROM planned_on_day p
        WHERE p.lot_no = g.lot_no AND p.gate_name = g.gate_name
      )
    )
  ORDER BY g.source_in_date DESC, g.lot_no LIMIT 5001`;

// The FPC-NON line: smartfactory prd_routing_master gives NDB/NDN products these gate names.
const FPC_NON_GATES = new Set(["NON-FADL", "NON-FBLK", "NON-FIN"]);

// Same category rules as the Summary Gate source; conflicting product aliases stay unclassified.
function categoryFor(product, routes) {
  const group = routes.filter(row => row.prd_name.replace(/-/g, "") === product.replace(/-/g, ""));
  const names = new Set(group.map(row => row.prd_name));
  const categories = new Set(group.map(row => row.prd_category));
  if (!group.length || names.size !== 1 || categories.size !== 1 || !["FPC", "FULL", "SMT"].includes(group[0].prd_category)) return null;
  if (group[0].prd_category === "SMT") return "SMT";
  if (!group.some(row => row.proc_type === "FPC") || group.some(row => !["FPC", "SMT"].includes(row.proc_type)
    || row.proc_type === "FPC" && !normalized(row.proc_disp))) return null;
  if (group.some(row => row.proc_type === "FPC" && row.proc_disp.includes("AT-"))) return "EFPC_AUTO";
  return group.some(row => FPC_NON_GATES.has(normalized(row.gate_name))) ? "EFPC_NON" : "EFPC_GEN";
}

/** The next gate's latest SCAN IN is evidence for its immediate predecessor, never every earlier gate. */
function inferFinished(wips, routes, date, resolveRoute) {
  const rows = new Map();
  const byProduct = new Map();
  const byAlias = new Map();
  const categories = new Map();
  for (const row of routes) {
    const group = byProduct.get(row.prd_name) || [];
    group.push(row);
    byProduct.set(row.prd_name, group);
    const alias = row.prd_name.replace(/-/g, "");
    const aliases = byAlias.get(alias) || [];
    aliases.push(row);
    byAlias.set(alias, aliases);
  }
  let unresolved = 0;
  for (const wip of wips) {
    if (typeof wip.prd_name !== "string" || !wip.prd_name || typeof wip.lot !== "string" || !wip.lot) { unresolved++; continue; }
    if (normalized(wip.scan_type).toUpperCase() !== "SCAN IN" || typeof wip.scanned_at !== "string" || wip.scanned_at.slice(0, 10) !== date) continue;
    const route = resolveRoute({ key: "finished", product: wip.prd_name, lot: wip.lot }, byProduct.get(wip.prd_name) || [], [wip]);
    if (route.status !== "matched") { unresolved++; continue; }
    const steps = [...route.steps].sort((a, b) => a.seq - b.seq);
    let index = steps.findIndex(step => step.seq === route.current.seq);
    while (index >= 0 && steps[index].gate === route.current.gate) index--;
    const previous = steps[index]?.gate;
    if (!previous || previous === "PRE_FFPC") continue;
    const id = JSON.stringify([wip.prd_name, wip.lot, previous]);
    const existing = rows.get(id);
    if (existing && existing.scannedAt >= wip.scanned_at) continue;
    if (!categories.has(wip.prd_name)) categories.set(wip.prd_name, categoryFor(wip.prd_name, byAlias.get(wip.prd_name.replace(/-/g, "")) || []));
    rows.set(id, { id, product: wip.prd_name, lotNo: wip.lot, gate: previous, nextGate: route.current.gate,
      currentProcess: route.current.process, scannedAt: wip.scanned_at, scanType: "SCAN IN",
      processGroup: categories.get(wip.prd_name), sourceUpdatedAt: wip.updated_at });
  }
  return { rows: [...rows.values()].sort((a, b) => b.scannedAt.localeCompare(a.scannedAt) || a.id.localeCompare(b.id)), unresolved };
}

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
        scanType: "SCAN IN",
        processGroup: row.process_group,
        sourceUpdatedAt: row.updated_at,
      }));
      await client.query("COMMIT");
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

module.exports = { createFinishedHandler, inferFinished, categoryFor };
