// Chooses which planning database every request uses: 10.17.87.244 ("primary") or the failover copy
// on 10.17.88.61 ("mirror"). The choice is the marker row planning.db_failover_state on 10.17.88.61,
// changed only by `python manage.py planning_db_switch --activate ...` in smartfactory, so every backend
// process (and planning_db_sync) follows the same database.
//
// Rules:
// - Until the marker has been read once, requests wait (bounded by the marker read timeout).
// - A missing marker table or row means "primary" (failover not set up yet).
// - When the marker cannot be read (10.17.88.61 down) the last known choice is kept; an unreachable
//   database never switches anything by itself.

const ROLES = ["primary", "mirror"];
const MARKER_SQL = "SELECT active FROM planning.db_failover_state WHERE id = 1";

function createFailoverPool({ pools, readMarker, pollMs = 5000, now = Date.now, log = console }) {
  if (!pools?.primary) throw new Error("createFailoverPool needs a primary pool");
  let active = "primary";
  const listeners = new Set();
  const check = { ok: null, at: null, error: null, marker: null };
  let timer = null;

  const refresh = async () => {
    try {
      const marker = await readMarker();
      check.ok = true;
      check.at = now();
      check.error = null;
      check.marker = marker;
      const next = marker ?? "primary";
      if (!ROLES.includes(next) || !pools[next]) {
        check.ok = false;
        check.error = "UNKNOWN_MARKER";
        return active;
      }
      if (next !== active) {
        const from = active;
        active = next;
        log.warn?.(`[db-failover] active database switched ${from} -> ${next}`);
        for (const listener of listeners) {
          try {
            listener({ from, to: next });
          } catch (error) {
            log.error?.(`[db-failover] switch listener failed: ${error.message}`);
          }
        }
      }
    } catch (error) {
      check.ok = false;
      check.at = now();
      // Only the code: messages can contain hosts.
      check.error = error?.code || "UNAVAILABLE";
    }
    return active;
  };

  const ready = refresh();
  if (pools.mirror && pollMs > 0) {
    timer = setInterval(refresh, pollMs);
    timer.unref?.();
  }

  const current = async () => {
    await ready;
    return pools[active];
  };

  // Same surface the routes use from a pg Pool.
  const pool = {
    query: async (...args) => (await current()).query(...args),
    connect: async (...args) => (await current()).connect(...args),
    on: (event, handler) => {
      for (const target of Object.values(pools)) target.on(event, handler);
      return pool;
    },
    end: async () => {
      if (timer) clearInterval(timer);
      await Promise.all(Object.values(pools).map((target) => target.end()));
    },
  };

  return {
    pool,
    ready,
    refresh,
    active: () => active,
    onSwitch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    status: () => ({
      active,
      mirrorConfigured: Boolean(pools.mirror),
      marker: { ...check },
    }),
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

// Marker reader for the real pools: a missing table/row is "primary"; any other failure throws.
const markerReader = (mirrorPool) => async () => {
  try {
    const { rows } = await mirrorPool.query(MARKER_SQL);
    return rows[0]?.active ?? "primary";
  } catch (error) {
    if (error?.code === "42P01") return "primary";
    throw error;
  }
};

module.exports = { createFailoverPool, markerReader, MARKER_SQL, ROLES };
