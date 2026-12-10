// Process-local cache for the read-only gate table. No database credentials or rows are logged.

// Every cache's invalidate, so a database switch can clear them all (invalidateAllGateTableCaches).
const liveInvalidators = new Set();

const invalidateAllGateTableCaches = () => {
  for (const invalidate of liveInvalidators) invalidate();
  return liveInvalidators.size;
};

const measureValueBytes = (value) => {
  if (typeof value === "string") return Buffer.byteLength(value);
  if (Buffer.isBuffer(value)) return value.length;
  if (value && typeof value === "object" && Number.isFinite(value.cacheBytes) && value.cacheBytes >= 0) {
    return value.cacheBytes;
  }
  return Buffer.byteLength(JSON.stringify(value));
};

const createGateTableCache = ({
  ttlMs = 60000, staleWhileRevalidateMs = 0, maxEntries = 16, maxBytes = 64 * 1024 * 1024, now = Date.now,
} = {}) => {
  const entries = new Map();
  const counts = { hits: 0, staleHits: 0, misses: 0, shared: 0, refreshes: 0, bypasses: 0, oversized: 0, evictions: 0, invalidations: 0 };
  const swrMs = Number.isFinite(staleWhileRevalidateMs) && staleWhileRevalidateMs > 0 ? staleWhileRevalidateMs : 0;
  let bytes = 0;
  let generation = 0;
  const remove = key => {
    const entry = entries.get(key);
    if (entry) bytes -= entry.bytes;
    entries.delete(key);
  };
  const stats = () => ({ ...counts, entries: entries.size, bytes, maxBytes, ttlMs });
  const invalidate = () => {
    generation++;
    entries.clear();
    bytes = 0;
    counts.invalidations++;
  };
  const read = async (key, load, { force = false } = {}) => {
    const reply = (entry, status, reason, previousAgeMs = null) => ({
      value: entry.value, status: entry.oversized ? "OVERSIZE" : status,
      reason: entry.oversized ? "BYTE_LIMIT" : reason, previousAgeMs,
      ageMs: Math.max(0, now() - entry.loadedAt), stats: stats(),
    });
    if (ttlMs <= 0 || maxEntries <= 0 || maxBytes <= 0 || Buffer.byteLength(key) > 16384) {
      counts.bypasses++;
      return { value: await load({ background: false }), status: "BYPASS", reason: "DISABLED_OR_KEY_LIMIT", previousAgeMs: null, ageMs: 0, stats: stats() };
    }
    const cached = entries.get(key);
    // A manual refresh must not join an older ordinary read. Simultaneous forced reads can share.
    if (cached?.pending && (!force || cached.forced)) {
      counts.shared++;
      await cached.pending;
      return reply(cached, "SHARED", "IN_FLIGHT");
    }
    const currentNow = now();
    if (!force && cached && !cached.pending && cached.expiresAt > currentNow) {
      counts.hits++;
      entries.delete(key);
      entries.set(key, cached);
      return reply(cached, "HIT", "FRESH");
    }
    // Stale-while-revalidate: serve the stale entry immediately and refresh silently in the background.
    if (!force && swrMs > 0 && cached && !cached.pending && cached.staleUntil > currentNow) {
      counts.staleHits++;
      entries.delete(key);
      entries.set(key, cached);
      if (!cached.refreshing) {
        const gen = generation;
        cached.refreshing = Promise.resolve().then(() => load({ background: true })).then(value => {
          cached.refreshing = null;
          if (generation !== gen || entries.get(key) !== cached) return;
          const nextBytes = measureValueBytes(value) + Buffer.byteLength(key);
          bytes -= cached.bytes;
          cached.value = value;
          cached.loadedAt = now();
          cached.expiresAt = cached.loadedAt + ttlMs;
          cached.staleUntil = cached.expiresAt + swrMs;
          cached.bytes = nextBytes;
          cached.oversized = false;
          bytes += cached.bytes;
          if (cached.bytes > maxBytes) {
            cached.oversized = true;
            counts.oversized++;
            remove(key);
          }
          while (bytes > maxBytes) {
            remove(entries.keys().next().value);
            counts.evictions++;
          }
        }).catch(() => {
          cached.refreshing = null;
        });
      }
      return reply(cached, "STALE", "STALE_REVALIDATING");
    }
    const reason = force ? "FORCED" : cached ? "EXPIRED" : "ABSENT";
    const previousAgeMs = cached && !cached.pending ? Math.max(0, currentNow - cached.loadedAt) : null;
    for (const [entryKey, entry] of entries) {
      if (!entry.pending && !entry.refreshing && entry.staleUntil <= currentNow) remove(entryKey);
    }
    remove(key);
    if (force) counts.refreshes++;
    else counts.misses++;
    const entry = { bytes: 0, value: null, loadedAt: 0, expiresAt: 0, staleUntil: 0, pending: null, refreshing: null, forced: force };
    entry.pending = Promise.resolve().then(() => load({ background: false })).then(value => {
      entry.value = value;
      entry.loadedAt = now();
      entry.expiresAt = entry.loadedAt + ttlMs;
      entry.staleUntil = entry.expiresAt + swrMs;
      // Entry identity prevents invalidated, replaced or evicted reads from repopulating the cache.
      if (entries.get(key) === entry) {
        entry.bytes = measureValueBytes(value) + Buffer.byteLength(key);
        bytes += entry.bytes;
        if (entry.bytes > maxBytes) {
          entry.oversized = true;
          counts.oversized++;
          remove(key);
        }
        while (bytes > maxBytes) {
          remove(entries.keys().next().value);
          counts.evictions++;
        }
      }
      entry.pending = null;
    }).catch(error => {
      if (entries.get(key) === entry) remove(key);
      throw error;
    });
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      remove(entries.keys().next().value);
      counts.evictions++;
    }
    await entry.pending;
    return reply(entry, force ? "REFRESH" : "MISS", reason, previousAgeMs);
  };
  liveInvalidators.add(invalidate);
  return { read, invalidate, stats };
};

module.exports = { createGateTableCache, invalidateAllGateTableCaches };
