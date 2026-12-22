const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createInGateRoutingRouter } = require("../routes/10.17.87.244/Planning System/Planning In Gate/inGateRouting");

const date = "2026-11-12";

async function withApi(callback, { fail = false } = {}) {
  const queries = [];
  const pool = { connect: async () => ({ release: () => queries.push(["RELEASE"]), query: async (sql, params) => {
    queries.push([sql, params]);
    if (fail && sql.includes("FROM planning.gate_output_log")) throw new Error("Internal connection details");
    return { rows: sql.includes("FROM planning.gate_output_log") ? [{
      prd_name: "PRODUCT-A",
      lot_no: "LOT-A",
      gate_name: "GATE-A",
      next_gate: "GATE-B",
      source_process: "PROCESS-1",
      scan_type: "SCAN IN",
      scanned_at: `${date}T22:56:00.000`,
      work_date: date,
      shift: "N/S",
      process_group: "EFPC_GEN",
      updated_at: `${date} 23:00`,
    }] : [] };
  } }) };
  const app = express();
  app.use(createInGateRoutingRouter({ pool }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try { await callback(async day => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/finished?date=${encodeURIComponent(day)}`);
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
  }, queries); } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test("finished endpoint is available without authentication or planner middleware", async () => {
  await withApi(async (api) => {
    const result = await api(date);
    assert.equal(result.status, 200);
    assert.equal(result.cache, "no-store");
    assert.equal(result.body.data.date, date);
    assert.equal(result.body.data.rows.length, 1);
    assert.equal(result.body.data.rows[0].lotNo, "LOT-A");
    assert.equal(result.body.data.rows[0].gate, "GATE-A");
    assert.equal(result.body.data.rows[0].workDate, date);
    assert.equal(result.body.data.rows[0].shift, "N/S");
  });
});

test("anonymous finished requests validate dates before database access", async () => {
  await withApi(async (api, queries) => {
    for (const day of ["2026-02-30", "2026-11-12' OR true --", ""]) assert.equal((await api(day)).status, 400);
    assert.equal(queries.length, 0);
  });
});
test("API reads all observed lots from gate_output_log in a parameterized read-only snapshot", async () => {
  await withApi(async (api, queries) => {
    const result = await api(date);
    assert.equal(result.status, 200);
    assert.equal(result.cache, "no-store");
    assert.equal(result.body.data.coverage, "latest_wip_only");
    assert.equal(result.body.data.rows.length, 1);
    assert.ok(queries[0][0].includes("REPEATABLE READ READ ONLY"));
    const scan = queries.find(([sql]) => sql.includes("FROM planning.gate_output_log"));
    assert.deepEqual(scan[1], [date]);
    assert.match(scan[0], /g\.work_date = \(\$1::text\)::date/);
    // Planned lots come from each gate's newest revision (v2 tables), never the old plan tables.
    assert.match(scan[0], /SELECT DISTINCT ON \(r\.gate_name\) r\.gate_name, r\.revision_no\s+FROM planning\.capacity_leveling_revision r\s+ORDER BY r\.gate_name, r\.revision_no DESC/);
    assert.doesNotMatch(scan[0], /capacity_leveling_plan\b|plan_version/);
    assert.match(scan[0], /JOIN planning\.capacity_leveling_revision_card c\s+ON c\.gate_name = cr\.gate_name AND c\.revision_no = cr\.revision_no/);
    assert.doesNotMatch(scan[0], /work_plan|baseline_snapshot|jsonb_array_elements/);
    assert.match(scan[0], /planned_on_day/);
    // Never mix untyped/text $1 with $1::date in the same query (PostgreSQL rejects 42P08).
    assert.ok(!/\$1::date\b/.test(scan[0]), "SQL must cast $1 consistently as text before casting to date");
    assert.ok(!queries.some(([sql]) => /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/.test(sql)));
    assert.equal(queries.at(-2)[0], "COMMIT");
    assert.equal(queries.at(-1)[0], "RELEASE");
  });
});
test("a logged lot that Summary Gate still has coming to or in the gate is not finished", async () => {
  await withApi(async (api, queries) => {
    await api(date);
    const sql = queries.find(([text]) => text.includes("FROM planning.gate_output_log"))[0].replace(/\s+/g, " ");
    // Applies to both kinds of rows (finished that day, planned that day): it stands outside their OR group.
    assert.match(sql, /p\.gate_name = g\.gate_name \) \) AND NOT EXISTS \( SELECT 1 FROM planning\.planning_summary_gate s WHERE TRIM\(s\.lot_no\) = g\.lot_no AND s\.gate_name = g\.gate_name AND s\.gate_state IN \('coming', 'in_gate'\) AND s\.updated_at > g\.source_in_date \+ INTERVAL '10 minutes' \)/);
  });
});
test("finished endpoint reports unavailable without a legacy fallback when the v2 plan tables are missing", async () => {
  const queries = [];
  const pool = {
    connect: async () => ({
      release: () => queries.push(["RELEASE"]),
      query: async (sql, params) => {
        queries.push([sql, params]);
        if (sql.includes("capacity_leveling_revision_card")) {
          const err = new Error('relation "planning.capacity_leveling_revision_card" does not exist');
          err.code = "42P01";
          throw err;
        }
        return { rows: [] };
      },
    }),
  };
  const app = express();
  app.use(createInGateRoutingRouter({ pool }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/finished?date=${date}`);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.code, "FINISHED_UNAVAILABLE");
    assert.ok(!JSON.stringify(body).includes("capacity_leveling_revision_card"));
    assert.ok(!queries.some(([sql]) => /work_plan|jsonb_array_elements/.test(sql ?? "")));
    assert.equal(queries.at(-2)[0], "ROLLBACK");
    assert.equal(queries.at(-1)[0], "RELEASE");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
test("source failures are explicit and release the connection without leaking database details", async () => {
  await withApi(async (api, queries) => {
    const result = await api(date);
    assert.equal(result.status, 503);
    assert.ok(!JSON.stringify(result.body).includes("Internal connection"));
    assert.equal(queries.at(-2)[0], "ROLLBACK");
    assert.equal(queries.at(-1)[0], "RELEASE");
  }, { fail: true });
});
