/**
 * Slows down password guessing. After `maxFailures` wrong passwords for one username from one
 * address, that pair waits `blockMs`; colleagues on other computers are not affected. The count
 * starts again after a correct password, after the wait, and after `forgetMs` without a try.
 * Kept in memory, per process.
 */
const createLoginAttempts = ({
  maxFailures = 10,
  blockMs = 5 * 60 * 1000,
  forgetMs = 15 * 60 * 1000,
  maxEntries = 5000,
  now = Date.now,
} = {}) => {
  const entries = new Map(); // oldest try first

  // The username is cut because it comes from the request body, which may be very long
  const keyOf = (username, address) => `${username.toLowerCase().slice(0, 100)}|${address}`;

  const current = (key) => {
    const entry = entries.get(key);
    if (!entry) return null;
    const over = entry.blockedUntil ? entry.blockedUntil <= now() : entry.lastAt + forgetMs <= now();
    if (over) entries.delete(key);
    return over ? null : entry;
  };

  return {
    /**
     * Counts a try before its password is checked, so many tries sent at the same moment are
     * counted too. Returns 0, or how many ms to wait when the pair is blocked.
     */
    start(username, address) {
      const key = keyOf(username, address);
      const entry = current(key) || { failures: 0, lastAt: 0, blockedUntil: 0 };
      if (entry.blockedUntil) return entry.blockedUntil - now();
      entry.failures += 1;
      entry.lastAt = now();
      if (entry.failures >= maxFailures) entry.blockedUntil = now() + blockMs;
      entries.delete(key);
      entries.set(key, entry);
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      return 0;
    },
    /** The password was right. */
    succeed(username, address) {
      entries.delete(keyOf(username, address));
    },
    /** The password could not be checked (database error): the try does not count. */
    cancel(username, address) {
      const entry = entries.get(keyOf(username, address));
      if (!entry) return;
      entry.failures -= 1;
      entry.blockedUntil = 0;
      if (entry.failures <= 0) entries.delete(keyOf(username, address));
    },
  };
};

module.exports = { createLoginAttempts };
