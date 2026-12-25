const express = require("express");
const { LEVELING_GATES, isDate } = require("./capacityLeveling");

const PRESENCE_TTL_MS = 45000;
const PRESENCE_REFRESH_MS = 10000;
const ACTIVITY_TTL_MS = 35000;
const MAX_ACTIVITY_CARDS = 64;
const CARD_KEY_MAX_LENGTH = 180;
const LABEL_MAX_LENGTH = 80;
const ACTIVITY_ACTIONS = new Set(["viewing", "selecting", "dragging"]);
const REORDER_POSITIONS = new Set(["before", "after"]);
// Matches created_by elsewhere; the smartfactory Capacity_Leveling command widens existing tables to this.
const NAME_MAX_LENGTH = 150;
const validTab = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const parseScopes = (value) => {
  if (!Array.isArray(value) || value.length > 256) throw new Error("Invalid editing areas.");
  const scopes = value.map((scope) => {
    if (!scope || !["plan", "capacity"].includes(scope.kind) || !LEVELING_GATES.includes(scope.gate) ||
      (scope.kind === "plan" && scope.date !== null && !isDate(scope.date))) throw new Error("Invalid editing area.");
    return { kind: scope.kind, gate: scope.gate, date: scope.kind === "capacity" ? null : scope.date };
  });
  return [...new Map(scopes.map((scope) => [JSON.stringify(scope), scope])).values()];
};

const parseCardKey = (value) => {
  if (typeof value !== "string") throw new Error("Invalid card key.");
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > CARD_KEY_MAX_LENGTH) throw new Error("Invalid card key.");
  return trimmed;
};

const parseActivity = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid live activity.");
  if (!LEVELING_GATES.includes(value.gate)) throw new Error("Invalid activity gate.");
  if (!ACTIVITY_ACTIONS.has(value.action)) throw new Error("Invalid activity action.");
  const rawKeys = value.cardKeys ?? [];
  if (!Array.isArray(rawKeys) || rawKeys.length > MAX_ACTIVITY_CARDS) throw new Error("Invalid activity cards.");
  const cardKeys = [...new Set(rawKeys.map(parseCardKey))];
  const targetDate = value.targetDate == null || value.targetDate === "" ? null : value.targetDate;
  if (targetDate !== null && !isDate(targetDate)) throw new Error("Invalid activity target date.");
  const reorderCardKey =
    value.reorderCardKey == null || value.reorderCardKey === "" ? null : parseCardKey(value.reorderCardKey);
  const reorderPosition =
    reorderCardKey === null
      ? null
      : REORDER_POSITIONS.has(value.reorderPosition)
      ? value.reorderPosition
      : (() => {
          throw new Error("Invalid reorder position.");
        })();
  const primaryLabel =
    typeof value.primaryLabel === "string" && value.primaryLabel.trim()
      ? value.primaryLabel.trim().slice(0, LABEL_MAX_LENGTH)
      : null;
  return {
    gate: value.gate,
    action: value.action,
    cardKeys,
    primaryLabel,
    targetDate,
    reorderCardKey,
    reorderPosition,
  };
};

// In-memory store for high-frequency card selection / drag-hover activity (never writes to DB).
const createActivityStore = (now = () => Date.now()) => {
  const entries = new Map();
  const prune = () => {
    const ts = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= ts) entries.delete(key);
    }
  };
  return {
    set(user, tabId, activity) {
      prune();
      const key = `${user.username}|${tabId}`;
      if (!activity) {
        return entries.delete(key);
      }
      const ts = now();
      const expiresAt = Math.min(ts + ACTIVITY_TTL_MS, user.exp ? user.exp * 1000 : Infinity);
      if (expiresAt <= ts) {
        return entries.delete(key);
      }
      entries.set(key, {
        username: user.username,
        fullName: String(user.full_name || user.username).slice(0, NAME_MAX_LENGTH),
        role: user.role,
        tabId,
        ...activity,
        updatedAt: ts,
        expiresAt,
      });
      return true;
    },
    remove(username, tabId) {
      return entries.delete(`${username}|${tabId}`);
    },
    list() {
      prune();
      return [...entries.values()]
        .map(({ expiresAt: _expiresAt, ...entry }) => entry)
        .sort((a, b) => a.username.localeCompare(b.username) || a.tabId.localeCompare(b.tabId));
    },
  };
};

const groupEditors = (rows) => {
  const users = new Map();
  for (const row of rows) {
    const editor = users.get(row.username) ?? { username: row.username, fullName: row.full_name, role: row.role, scopes: [] };
    editor.scopes.push(...row.scopes);
    users.set(row.username, editor);
  }
  return [...users.values()].map((user) => ({ ...user,
    scopes: [...new Map(user.scopes.map((scope) => [JSON.stringify(scope), scope])).values()],
  })).sort((a, b) => a.username.localeCompare(b.username));
};

// Ephemeral rows in PostgreSQL let every backend worker see the same editors.
const createPresenceStore = (pool) => {
  let initialization;
  const ready = () => {
    if (!initialization) initialization = pool.query(`CREATE TABLE IF NOT EXISTS planning.capacity_leveling_presence (
      username VARCHAR(${NAME_MAX_LENGTH}) NOT NULL, tab_id UUID NOT NULL,
      full_name VARCHAR(${NAME_MAX_LENGTH}) NOT NULL, role VARCHAR(20) NOT NULL,
      scopes JSONB NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (username, tab_id)
    )`).catch((error) => { initialization = null; throw error; });
    return initialization;
  };
  return {
    async touch(user, tabId, scopes) {
      await ready();
      await pool.query("DELETE FROM planning.capacity_leveling_presence WHERE expires_at <= CURRENT_TIMESTAMP");
      if (!scopes.length) return this.remove(user.username, tabId);
      const expiresAt = new Date(Math.min(Date.now() + PRESENCE_TTL_MS, user.exp ? user.exp * 1000 : Infinity));
      await pool.query(`INSERT INTO planning.capacity_leveling_presence (username, tab_id, full_name, role, scopes, expires_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        ON CONFLICT (username, tab_id) DO UPDATE SET full_name = EXCLUDED.full_name,
          role = EXCLUDED.role, scopes = EXCLUDED.scopes, expires_at = EXCLUDED.expires_at`,
      // full_name is display-only, so trim it; username is the lease identity and is never cut.
      [user.username, tabId, String(user.full_name || user.username).slice(0, NAME_MAX_LENGTH), user.role,
        JSON.stringify(scopes), expiresAt]);
    },
    async remove(username, tabId) {
      await ready();
      await pool.query("DELETE FROM planning.capacity_leveling_presence WHERE username = $1 AND tab_id = $2", [username, tabId]);
    },
    async list() {
      await ready();
      const { rows } = await pool.query(`SELECT username, full_name, role, scopes FROM planning.capacity_leveling_presence
        WHERE expires_at > CURRENT_TIMESTAMP ORDER BY username, tab_id`);
      return groupEditors(rows);
    },
  };
};

const createPresenceRouter = ({ pool, verifyPlanner, readDraftVersions }) => {
  const router = express.Router();
  const store = createPresenceStore(pool);
  const activityStore = createActivityStore();
  const viewers = new Set();
  let timer = null, pending = null;
  let refreshAfterWrite = false;

  const removeViewer = (res) => {
    viewers.delete(res);
    if (!viewers.size && timer) { clearInterval(timer); timer = null; }
  };
  const broadcastEvent = (eventName, payload) => {
    const message = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of viewers) {
      try {
        if (!res.write(message)) {
          removeViewer(res); res.end();
        }
        res.flush?.();
      } catch { removeViewer(res); res.end(); }
    }
  };
  const refresh = (afterWrite = false) => {
    if (!viewers.size) return;
    if (pending) {
      // A change committed during this read may be missing from its snapshot.
      refreshAfterWrite ||= afterWrite;
      return pending;
    }
    pending = (async () => {
      try {
        // The draft numbers let a screen that missed a change (background tab, lost connection, another backend
        // process) notice it. Without them the editors are still sent.
        const [editors, draftVersions] = await Promise.all([
          store.list(),
          readDraftVersions ? readDraftVersions().catch(() => undefined) : undefined,
        ]);
        const activities = activityStore.list();
        broadcastEvent("presence", { editors, activities, ...(draftVersions ? { draftVersions } : {}) });
      } catch {
        for (const res of viewers) { removeViewer(res); res.end(); }
      }
    })().finally(() => {
      pending = null;
      const refreshAgain = refreshAfterWrite;
      refreshAfterWrite = false;
      if (refreshAgain) void refresh();
    });
    return pending;
  };

  router.get("/presence/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    viewers.add(res);
    res.on("close", () => removeViewer(res));
    if (!timer) { timer = setInterval(refresh, PRESENCE_REFRESH_MS); timer.unref?.(); }
    void refresh();
  });

  router.post("/presence", verifyPlanner, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let scopes;
    try {
      if (!validTab(req.body?.tabId)) throw new Error("Invalid tab ID.");
      scopes = parseScopes(req.body?.scopes);
    } catch (error) { return res.status(400).json({ status: "ERROR", message: error.message }); }
    try {
      await store.touch(req.user, req.body.tabId, scopes);
      void refresh(true);
      return res.json({ status: "OK" });
    } catch { return res.status(503).json({ status: "ERROR", message: "Editing status is temporarily unavailable." }); }
  });
  router.post("/presence/activity", verifyPlanner, (req, res) => {
    res.set("Cache-Control", "no-store");
    let activity;
    try {
      if (!validTab(req.body?.tabId)) throw new Error("Invalid tab ID.");
      activity = parseActivity(req.body?.activity);
    } catch (error) { return res.status(400).json({ status: "ERROR", message: error.message }); }
    activityStore.set(req.user, req.body.tabId, activity);
    if (viewers.size) {
      broadcastEvent("activity", { activities: activityStore.list() });
    }
    return res.json({ status: "OK" });
  });
  router.delete("/presence/:tabId", verifyPlanner, async (req, res) => {
    if (!validTab(req.params.tabId)) return res.status(400).json({ status: "ERROR" });
    activityStore.remove(req.user.username, req.params.tabId);
    try {
      await store.remove(req.user.username, req.params.tabId);
      void refresh(true);
      return res.json({ status: "OK" });
    } catch { return res.status(503).json({ status: "ERROR" }); }
  });

  router.broadcastDraft = (payload) => {
    if (viewers.size) broadcastEvent("draft", payload);
  };
  router.broadcastPlanSaved = (payload) => {
    if (viewers.size) broadcastEvent("plan_saved", payload);
  };
  // Input WIP (Need WIP) excluded from or restored to a gate board.
  router.broadcastNeedWip = (payload) => {
    if (viewers.size) broadcastEvent("need_wip", payload);
  };
  router.broadcastNote = (payload) => {
    if (viewers.size) broadcastEvent("note", payload);
  };

  return router;
};

module.exports = {
  createPresenceRouter,
  createPresenceStore,
  createActivityStore,
  parseScopes,
  parseActivity,
  groupEditors,
  PRESENCE_TTL_MS,
  ACTIVITY_TTL_MS,
  NAME_MAX_LENGTH,
};
