const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");

const routesRoot = path.resolve(__dirname, "../routes");
const routePaths = fs.readdirSync(routesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => path.join(routesRoot, entry.name, "Planning System/SO Balance/SO Balance.js"))
  .filter((candidate) => fs.existsSync(candidate));
assert.equal(routePaths.length, 1, "Expected one SO Balance route");

// respond(sql, params) may return rows for one query (or throw); otherwise `rows` is returned.
// The same fake serves pool.query and the transaction client, so `queries` lists both in order.
async function withSOBalanceApi({ rows = [], fail = false, respond, user } = {}, callback) {
  const queries = [];
  const errors = [];
  const run = async (sql, params) => {
    queries.push({ sql, params });
    if (fail) throw new Error("SYNTHETIC_PRIVATE_DETAIL");
    const answer = respond ? await respond(sql, params) : undefined;
    return { rows: answer ?? rows, rowCount: (answer ?? rows).length };
  };
  const pool = {
    query: run,
    async connect() {
      return { query: run, release() {} };
    },
  };
  const actor = user === undefined ? { username: "planner1", full_name: "Planner One", role: "planner" } : user;
  const context = {
    module: { exports: {} },
    exports: {},
    console: { ...console, error: (...args) => errors.push(args) },
    process,
    setInterval: () => 0,
    clearInterval() {},
    require(name) {
      if (name === "express") return express;
      if (name === "../../config") return { pool_smart: pool };
      if (name === "../Auth/Auth") {
        return {
          verifyPlanner: (req, _res, next) => {
            if (actor) req.user = actor;
            next();
          },
        };
      }
      throw new Error("Unexpected SO Balance dependency");
    },
  };
  vm.runInNewContext(fs.readFileSync(routePaths[0], "utf8"), context);
  const app = express();
  app.use(express.json());
  app.use(context.module.exports);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const port = server.address().port;
  try {
    const send = async (method, urlPath, body) => {
      const response = await fetch("http://127.0.0.1:" + port + urlPath, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        body: await response.json(),
        cacheControl: response.headers.get("cache-control"),
      };
    };
    await callback((urlPath) => send("GET", urlPath), queries, errors, send);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("history rejects missing product or due date before querying", async () => {
  await withSOBalanceApi({}, async (get, queries) => {
    for (const url of ["/history", "/history?prd_name=TEST-PRODUCT", "/history?due_date=2026-11-23"]) {
      const res = await get(url);
      assert.equal(res.status, 400);
      assert.equal(res.body.status, "ERROR");
    }
    assert.equal(queries.length, 0);
  });
});

test("history rejects invalid dates and overlong products before querying", async () => {
  await withSOBalanceApi({}, async (get, queries) => {
    for (const due of ["2026-02-30", "2026-02-29", "2026-13-01", "invalid", "0000-01-01"]) {
      const res = await get("/history?prd_name=TEST-PRODUCT&due_date=" + due);
      assert.equal(res.status, 400);
    }
    const res = await get("/history?prd_name=" + "X".repeat(101) + "&due_date=2026-11-23");
    assert.equal(res.status, 400);
    assert.equal(queries.length, 0);
  });
});

test("history returns SO/PO line revision rows with active and due-date move status", async () => {
  const rows = [
    {
      prd_name: "TEST-PRODUCT", due_date: "2026-11-23", so_no: "SO-001", po_no: "PO-001",
      source_rev: 0, po_bal: null, source_update_at: null,
      is_active: true, moved_to_dates: [], moved_from_dates: ["2026-12-01"],
    },
    {
      prd_name: "TEST-PRODUCT", due_date: "2026-11-23", so_no: "SO-001", po_no: "PO-001",
      source_rev: 1, po_bal: 0, source_update_at: "2026-11-17 08:30:00",
      is_active: true, moved_to_dates: [], moved_from_dates: ["2026-12-01"],
    },
    {
      prd_name: "TEST-PRODUCT", due_date: "2026-11-23", so_no: "SO-002", po_no: "PO-001",
      source_rev: 0, po_bal: 50, source_update_at: "2026-11-17 09:00:00",
      is_active: false, moved_to_dates: ["2026-11-30"], moved_from_dates: [],
    },
  ];
  await withSOBalanceApi({ rows }, async (get, queries) => {
    const res = await get("/history?prd_name=TEST-PRODUCT&due_date=2026-11-23");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, rows);
    assert.match(res.cacheControl, /no-store/);
    assert.equal(queries.length, 1);
    const { sql, params } = queries[0];
    assert.match(sql, /FROM planning\.so_balance_history_so_no h/);
    assert.match(sql, /LEFT JOIN smart\.smart_pln_po_so_no c/);
    assert.match(sql, /h\.so_no,/);
    assert.match(sql, /h\.po_no,/);
    assert.match(sql, /h\.rev::int AS source_rev/);
    assert.match(sql, /to_char\(h\.updated_at,[^\n]+AS source_update_at/);
    assert.match(sql, /AS is_active,/);
    assert.match(sql, /AS moved_to_dates,/);
    assert.match(sql, /AS moved_from_dates/);
    assert.match(sql, /WHERE h\.prd_name = \$1 AND h\.due_date = CAST\(\$2 AS date\)/);
    assert.match(sql, /ORDER BY \(c\.prd_name IS NOT NULL\) DESC, h\.so_no ASC, h\.po_no ASC, h\.rev ASC/);
    assert.doesNotMatch(sql, /calculation_state|run_id|calculated_at|unmovement|net_required_pcs/);
    assert.deepEqual(Array.from(params), ["TEST-PRODUCT", "2026-11-23"]);
  });
});

test("table reads latest source_rev of active lines from planning.so_balance_history_so_no", async () => {
  await withSOBalanceApi({ rows: [] }, async (get, queries) => {
    const res = await get("/table");
    assert.equal(res.status, 200);
    const tableQueries = queries.filter((q) => q.sql.includes("FROM planning.v_so_amount"));
    assert.equal(tableQueries.length, 1);
    const { sql } = tableQueries[0];
    assert.match(sql, /WITH active_rev AS/);
    assert.match(sql, /FROM planning\.so_balance_history_so_no h/);
    assert.match(sql, /INNER JOIN smart\.smart_pln_po_so_no c/);
    assert.match(sql, /GROUP BY h\.prd_name, h\.due_date/);
    assert.match(sql, /LEFT JOIN active_rev ar\s+ON ar\.prd_name = v\.prd_name AND ar\.due_date = v\.due_date/);
    assert.doesNotMatch(sql, /WHERE h\.prd_name = v\.prd_name/);
    assert.doesNotMatch(sql, /FROM planning\.so_balance_history\b/);
  });
});

test("table reads the SO Return (2Z) balance that so_balance keeps apart from po_bal", async () => {
  await withSOBalanceApi({ rows: [] }, async (get, queries) => {
    const res = await get("/table");
    assert.equal(res.status, 200);
    const { sql } = queries.find((q) => q.sql.includes("FROM planning.v_so_amount"));
    assert.match(sql, /COALESCE\(pb\.so_return_bal, 0\)::float8\s+AS so_return_bal/);
    assert.match(sql, /COALESCE\(pb\.so_return_bal, 0\) > 0\s+AS is_so_return/);
    // The 2Z rule lives in Django so_balance.py; the backend must not re-derive it from the source lines.
    assert.doesNotMatch(sql, /LIKE '2Z%'/);
  });
});

test("summary totals the SO Return balance per status", async () => {
  await withSOBalanceApi({ rows: [] }, async (get, queries) => {
    const res = await get("/summary");
    assert.equal(res.status, 200);
    assert.match(queries[0].sql, /COALESCE\(SUM\(pb\.so_return_bal\), 0\)::float8\s+AS so_return_bal/);
  });
});

test("history accepts a valid leap date", async () => {
  await withSOBalanceApi({}, async (get, queries) => {
    const res = await get("/history?prd_name=TEST-PRODUCT&due_date=2028-02-29");
    assert.equal(res.status, 200);
    assert.equal(queries[0].params[1], "2028-02-29");
  });
});

test("history binds a product containing SQL syntax as a parameter", async () => {
  const product = "TEST-' OR 1=1 --";
  await withSOBalanceApi({}, async (get, queries) => {
    const res = await get("/history?prd_name=" + encodeURIComponent(product) + "&due_date=2026-11-23");
    assert.equal(res.status, 200);
    assert.equal(queries[0].params[0], product);
    assert.equal(queries[0].sql.includes(product), false);
  });
});

test("history returns an empty successful result when no revisions were saved", async () => {
  await withSOBalanceApi({}, async (get) => {
    const res = await get("/history?prd_name=TEST-PRODUCT&due_date=2026-11-23");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "OK");
    assert.deepEqual(res.body.data, []);
  });
});

test("history hides database details in both the response and log", async () => {
  await withSOBalanceApi({ fail: true }, async (get, _queries, errors) => {
    const res = await get("/history?prd_name=TEST-PRODUCT&due_date=2026-11-23");
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { status: "ERROR", data: [], message: "Internal Server Error" });
    assert.equal(JSON.stringify(errors).includes("SYNTHETIC_PRIVATE_DETAIL"), false);
  });
});

// ── Skip Stock (OPR) ────────────────────────────────────────────────

const skipResponder = ({ tableReady = true, balance, assigned = [], inserted = true, updated = true, deleted = true, error } = {}) =>
  (sql) => {
    if (error && error.match.test(sql)) {
      const err = new Error("synthetic");
      err.code = error.code;
      throw err;
    }
    if (sql.includes("to_regclass('planning.so_balance_po_return')")) return [{ ready: tableReady }];
    if (sql.includes("FROM planning.so_balance\n")) return balance ? [balance] : [];
    if (sql.includes("FROM planning.planning_lot_assign")) return assigned.map((lot_no) => ({ lot_no }));
    if (sql.includes("INSERT INTO planning.so_balance_po_return")) {
      return inserted ? [{ prd_name: "OPR-100", due_date: "2026-12-10", reason: "r" }] : [];
    }
    if (sql.includes("UPDATE planning.so_balance_po_return")) {
      return updated ? [{ prd_name: "OPR-100", due_date: "2026-12-10", reason: "Updated reason" }] : [];
    }
    if (sql.includes("DELETE FROM planning.so_balance_po_return")) {
      return deleted ? [{ prd_name: "OPR-100", due_date: "2026-12-10" }] : [];
    }
    return [];
  };

const okBalance = { so_bal: 500, status: "ready", upcoming: true };
const skipBody = { prd_name: "OPR-100", due_date: "2026-12-10", reason: "Customer postponed" };

test("table leaves out Skip Stock columns until so_balance has created the table", async () => {
  await withSOBalanceApi({ respond: skipResponder({ tableReady: false }) }, async (get, queries) => {
    assert.equal((await get("/table")).status, 200);
    const { sql } = queries.find((q) => q.sql.includes("FROM planning.v_so_amount"));
    assert.doesNotMatch(sql, /so_balance_po_return/);
  });
});

test("table returns the Skip Stock details and whether so_balance still has to apply them", async () => {
  await withSOBalanceApi({ respond: skipResponder() }, async (get, queries) => {
    assert.equal((await get("/table")).status, 200);
    const { sql } = queries.find((q) => q.sql.includes("FROM planning.v_so_amount"));
    assert.match(sql, /LEFT JOIN planning\.so_balance_po_return k\s+ON k\.prd_name = v\.prd_name AND k\.due_date = v\.due_date/);
    assert.match(sql, /AS stock_skip_reason/);
    assert.match(sql, /WHEN k\.prd_name IS NOT NULL THEN v\.status NOT IN \('skipped', 'so return'\)/);
    assert.match(sql, /ELSE v\.status = 'skipped'/);
  });
});

test("status=po return filters every PO Return: 2Z (so return), OPR (skipped) and due dates mixed with 2Z", async () => {
  await withSOBalanceApi({ respond: skipResponder() }, async (get, queries) => {
    const tableQuery = () => queries.find((q) => q.sql.includes("FROM planning.v_so_amount"));
    const poReturnWhere = /\(v\.status = ANY\(\$1::text\[\]\) OR COALESCE\(pb\.so_return_bal, 0\) > 0\)/;

    assert.equal((await get("/table?status=po%20return")).status, 200);
    assert.match(tableQuery().sql, poReturnWhere);
    assert.match(tableQuery().sql, /LEFT JOIN planning\.so_balance pb/);
    assert.deepEqual(Array.from(tableQuery().params[0]), ["so return", "skipped"]);

    // The summary applies the same filter and joins so_balance the same way.
    queries.length = 0;
    assert.equal((await get("/summary?status=po%20return&prd_name=SYL")).status, 200);
    assert.match(tableQuery().sql, poReturnWhere);
    assert.match(tableQuery().sql, /LEFT JOIN planning\.so_balance pb/);
    assert.match(tableQuery().sql, /v\.prd_name ILIKE \$2/);

    // Any other value is still one exact status, including names of Object prototype keys.
    for (const status of ["ready", "skipped", "constructor"]) {
      queries.length = 0;
      assert.equal((await get(`/table?status=${status}`)).status, 200);
      assert.match(tableQuery().sql, /v\.status = \$1/);
      assert.equal(tableQuery().params[0], status);
    }
  });
});

test("stock_skip rejects bad input before touching the database", async () => {
  await withSOBalanceApi({ respond: skipResponder() }, async (_get, queries, _errors, send) => {
    const bad = [
      { ...skipBody, prd_name: "CAD-100" },
      { ...skipBody, prd_name: "" },
      { ...skipBody, due_date: "2026-02-30" },
      { ...skipBody, reason: "  " },
      { ...skipBody, reason: "x".repeat(501) },
    ];
    for (const body of bad) {
      const res = await send("POST", "/stock_skip", body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.code, "INVALID_INPUT");
    }
    assert.equal((await send("DELETE", "/stock_skip", { prd_name: "CAD-1", due_date: "2026-12-10" })).status, 400);
    assert.equal(queries.length, 0);
  });
});

test("stock_skip accepts the OPR prefix in any case and with spaces", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance }) }, async (_get, _q, _e, send) => {
    const res = await send("POST", "/stock_skip", { ...skipBody, prd_name: " opr-100 " });
    assert.equal(res.status, 200);
  });
});

test("stock_skip saves the skip with the logged-in planner and commits", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance }) }, async (_get, queries, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "OK");
    const insert = queries.find((q) => q.sql.includes("INSERT INTO planning.so_balance_po_return"));
    assert.deepEqual(Array.from(insert.params), ["OPR-100", "2026-12-10", "Customer postponed", "planner1", "Planner One"]);
    assert.deepEqual(queries.map((q) => q.sql).filter((sql) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)), ["BEGIN", "COMMIT"]);
  });
});

test("stock_skip needs a logged-in user", async () => {
  await withSOBalanceApi({ user: null, respond: skipResponder({ balance: okBalance }) }, async (_g, queries, _e, send) => {
    assert.equal((await send("POST", "/stock_skip", skipBody)).status, 401);
    assert.equal(queries.length, 0);
  });
});

test("stock_skip refuses a due date missing from so_balance or already past", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: null }) }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "NOT_FOUND");
    assert.ok(queries.some((q) => q.sql === "ROLLBACK"));
  });
  await withSOBalanceApi({ respond: skipResponder({ balance: { ...okBalance, upcoming: false } }) }, async (_g, _q, _e, send) => {
    assert.equal((await send("POST", "/stock_skip", skipBody)).status, 404);
  });
});

test("stock_skip refuses a due date with only SO Return (2Z) lines", async () => {
  const balance = { so_bal: 0, status: "so return", upcoming: true };
  await withSOBalanceApi({ respond: skipResponder({ balance }) }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "NOTHING_TO_SKIP");
    assert.ok(!queries.some((q) => q.sql.includes("INSERT INTO")));
  });
});

test("stock_skip refuses a due date that has Assign Due lots and lists them", async () => {
  const respond = skipResponder({ balance: okBalance, assigned: ["LOT-A", "LOT-B"] });
  await withSOBalanceApi({ respond }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "ASSIGNED_LOTS");
    assert.deepEqual(res.body.data.lots, ["LOT-A", "LOT-B"]);
    const lookup = queries.find((q) => q.sql.includes("FROM planning.planning_lot_assign"));
    assert.match(lookup.sql, /target_due_date = \$2::date/);
    assert.match(lookup.sql, /COLLATE "C"/);
    assert.ok(!queries.some((q) => q.sql.includes("INSERT INTO")));
    assert.ok(queries.some((q) => q.sql === "ROLLBACK"));
  });
});

test("stock_skip reports a due date that is already skipped", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance, inserted: false }) }, async (_g, _q, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "ALREADY_SKIPPED");
  });
});

test("stock_skip answers 503 SCHEMA_NOT_READY while the table is missing", async () => {
  const error = { match: /so_balance_po_return/, code: "42P01" };
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance, error }) }, async (_g, _q, _e, send) => {
    const res = await send("POST", "/stock_skip", skipBody);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "SCHEMA_NOT_READY");
    const undo = await send("DELETE", "/stock_skip", { prd_name: "OPR-100", due_date: "2026-12-10" });
    assert.equal(undo.status, 503);
  });
});

test("Undo Skip Stock deletes the row and reports one that was not skipped", async () => {
  await withSOBalanceApi({ respond: skipResponder() }, async (_g, queries, _e, send) => {
    const res = await send("DELETE", "/stock_skip", { prd_name: "OPR-100", due_date: "2026-12-10" });
    assert.equal(res.status, 200);
    const del = queries.find((q) => q.sql.includes("DELETE FROM planning.so_balance_po_return"));
    assert.deepEqual(Array.from(del.params), ["OPR-100", "2026-12-10"]);
  });
  await withSOBalanceApi({ respond: skipResponder({ deleted: false }) }, async (_g, _q, _e, send) => {
    const res = await send("DELETE", "/stock_skip?prd_name=OPR-100&due_date=2026-12-10");
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "NOT_SKIPPED");
  });
});

test("stock_skip/check reports assigned lots or eligibility before opening the form", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance, assigned: ["LOT-1"] }) }, async (get) => {
    const res = await get("/stock_skip/check?prd_name=OPR-100&due_date=2026-12-10");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.canSkip, false);
    assert.equal(res.body.data.code, "ASSIGNED_LOTS");
    assert.deepEqual(res.body.data.assignedLots, ["LOT-1"]);
  });
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance }) }, async (get) => {
    const res = await get("/stock_skip/check?prd_name=OPR-100&due_date=2026-12-10");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.canSkip, true);
    assert.equal(res.body.data.code, "ELIGIBLE");
  });
});

test("PUT /stock_skip updates the reason for an existing skip and rejects missing skips", async () => {
  await withSOBalanceApi({ respond: skipResponder() }, async (_g, queries, _e, send) => {
    const res = await send("PUT", "/stock_skip", { prd_name: "OPR-100", due_date: "2026-12-10", reason: "Updated reason" });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.reason, "Updated reason");
    assert.ok(queries.some((q) => q.sql.includes("UPDATE planning.so_balance_po_return")));
  });
  await withSOBalanceApi({ respond: skipResponder({ updated: false }) }, async (_g, _q, _e, send) => {
    const res = await send("PUT", "/stock_skip", { prd_name: "OPR-100", due_date: "2026-12-10", reason: "Updated reason" });
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "NOT_SKIPPED");
  });
});

test("POST /stock_skip/bulk and /stock_skip/bulk_undo validate, deduplicate, and commit atomically", async () => {
  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance }) }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip/bulk", {
      items: [
        { prd_name: "OPR-100", due_date: "2026-12-10" },
        { prd_name: "OPR-100", due_date: "2026-12-10" }, // duplicate
        { prd_name: "OPR-100", due_date: "2026-12-15" },
      ],
      reason: "Customer postponed whole batch",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.count, 2);
    assert.equal(queries.filter((q) => q.sql.includes("INSERT INTO planning.so_balance_po_return")).length, 2);
  });

  await withSOBalanceApi({ respond: skipResponder({ balance: okBalance, assigned: ["LOT-X"] }) }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip/bulk", {
      items: [{ prd_name: "OPR-100", due_date: "2026-12-10" }],
      reason: "Batch skip",
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "ASSIGNED_LOTS");
    assert.ok(queries.some((q) => q.sql === "ROLLBACK"));
  });

  await withSOBalanceApi({ respond: skipResponder() }, async (_g, queries, _e, send) => {
    const res = await send("POST", "/stock_skip/bulk_undo", {
      items: [
        { prd_name: "OPR-100", due_date: "2026-12-10" },
        { prd_name: "OPR-100", due_date: "2026-12-15" },
      ],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.count, 2);
    assert.equal(queries.filter((q) => q.sql.includes("DELETE FROM planning.so_balance_po_return")).length, 2);
  });
});

test("table returns recalculation timing metadata computed on the database clock", async () => {
  const respond = (sql) => {
    if (sql.includes("to_regclass('planning.so_balance_po_return')")) return [{ ready: true }];
    if (sql.includes("EXTRACT(EPOCH FROM (LOCALTIMESTAMP - MAX(updated_at)))")) {
      return [{ last_updated_at: "2026-12-08 13:10:00", elapsed_sec: 42.5 }];
    }
    return [];
  };
  await withSOBalanceApi({ respond }, async (get) => {
    const res = await get("/table");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.recalc, {
      last_updated_at: "2026-12-08 13:10:00",
      elapsed_sec: 42.5,
      interval_sec: 300,
    });
  });

  // Clamps sub-zero clock jitter to 0 and handles an empty table cleanly
  const negativeRespond = (sql) => {
    if (sql.includes("to_regclass('planning.so_balance_po_return')")) return [{ ready: true }];
    if (sql.includes("EXTRACT(EPOCH FROM (LOCALTIMESTAMP - MAX(updated_at)))")) {
      return [{ last_updated_at: "2026-12-08 13:10:00", elapsed_sec: -0.4 }];
    }
    return [];
  };
  await withSOBalanceApi({ respond: negativeRespond }, async (get) => {
    const res = await get("/table");
    assert.equal(res.status, 200);
    assert.equal(res.body.recalc.elapsed_sec, 0);
  });

  const emptyRespond = (sql) => {
    if (sql.includes("to_regclass('planning.so_balance_po_return')")) return [{ ready: true }];
    if (sql.includes("EXTRACT(EPOCH FROM (LOCALTIMESTAMP - MAX(updated_at)))")) {
      return [{ last_updated_at: null, elapsed_sec: null }];
    }
    return [];
  };
  await withSOBalanceApi({ respond: emptyRespond }, async (get) => {
    const res = await get("/table");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.recalc, {
      last_updated_at: null,
      elapsed_sec: null,
      interval_sec: 300,
    });
  });
});

test("POST /stock_skip and /stock_skip/bulk acquire SUMMARY_WRITE_LOCK_KEY right after BEGIN and map 55P03 to 503 SUMMARY_BUSY", async () => {
  const SUMMARY_WRITE_LOCK_KEY = "5786085741084626265";
  for (const [urlPath, body] of [
    ["/stock_skip", skipBody],
    ["/stock_skip/bulk", { items: [{ prd_name: "OPR-100", due_date: "2026-12-10" }], reason: "Batch skip" }],
  ]) {
    await withSOBalanceApi({ respond: skipResponder({ balance: okBalance }) }, async (_g, queries, _e, send) => {
      const res = await send("POST", urlPath, body);
      assert.equal(res.status, 200);
      const beginIdx = queries.findIndex((q) => q.sql === "BEGIN");
      assert.ok(beginIdx >= 0);
      assert.equal(queries[beginIdx + 1].sql, "SET LOCAL lock_timeout = '30s'");
      assert.equal(queries[beginIdx + 2].sql, "SELECT pg_advisory_xact_lock($1::bigint)");
      assert.deepEqual(Array.from(queries[beginIdx + 2].params), [SUMMARY_WRITE_LOCK_KEY]);
    });

    await withSOBalanceApi(
      { respond: skipResponder({ balance: okBalance, error: { match: /pg_advisory_xact_lock/, code: "55P03" } }) },
      async (_g, queries, _e, send) => {
        const res = await send("POST", urlPath, body);
        assert.equal(res.status, 503);
        assert.equal(res.body.code, "SUMMARY_BUSY");
        assert.ok(queries.some((q) => q.sql === "ROLLBACK"));
      }
    );
  }
});
