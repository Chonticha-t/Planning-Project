const express = require("express");

// GET /health/db: which database this process uses and whether each one answers. Read-only, no
// login (for monitoring); it reports roles ("primary"/"mirror") and error codes, never hosts.
function createDatabaseHealthRouter({ failover, pools, pingTimeoutMs = 3000, now = Date.now }) {
  const router = express.Router();

  const ping = async (pool) => {
    const started = now();
    let timer;
    try {
      await Promise.race([
        pool.query("SELECT 1"),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "TIMEOUT" })), pingTimeoutMs);
        }),
      ]);
      return { ok: true, ms: now() - started };
    } catch (error) {
      return { ok: false, ms: now() - started, error: error?.code || "UNAVAILABLE" };
    } finally {
      clearTimeout(timer);
    }
  };

  router.get("/db", async (_req, res) => {
    const names = Object.keys(pools);
    const results = await Promise.all(names.map((name) => ping(pools[name])));
    const databases = Object.fromEntries(names.map((name, index) => [name, results[index]]));
    const status = failover.status();
    const activeOk = databases[status.active]?.ok === true;
    res.status(activeOk ? 200 : 503).json({
      status: activeOk ? "OK" : "ERROR",
      ...(activeOk ? {} : { code: "ACTIVE_DATABASE_UNAVAILABLE", message: "The active planning database does not answer." }),
      data: {
        active: status.active,
        mirrorConfigured: status.mirrorConfigured,
        marker: {
          ok: status.marker.ok,
          checkedAt: status.marker.at ? new Date(status.marker.at).toISOString() : null,
          error: status.marker.error,
        },
        databases,
      },
    });
  });

  return router;
}

module.exports = { createDatabaseHealthRouter };
