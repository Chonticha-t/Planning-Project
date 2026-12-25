const crypto = require("crypto");

// SHA-256 of the key that used to be written in Auth.js. Anyone with the code can read it in the
// git history, so it must not sign sessions again, not even when it is copied into .env.
const RETIRED_KEY_SHA256 = "1e91e9d8c4e2cecfe90a10cd1af01146519447b65a44aaab8ace61800b384026";

const isRetired = (key) =>
  crypto.createHash("sha256").update(key.trim()).digest("hex") === RETIRED_KEY_SHA256;

/**
 * The key that signs the login tokens: PLANNING_JWT_SECRET (or JWT_SECRET) from the environment.
 * Whoever knows it can sign in as anyone, so there is no default in the code. Without a usable
 * one the process makes its own random key: sign-in still works, but a restart ends every session
 * and a second backend process does not accept the sessions of this one.
 */
const resolveSessionKey = (env, warn = () => {}) => {
  const configured = env.PLANNING_JWT_SECRET || env.JWT_SECRET || "";
  if (configured.trim() && !isRetired(configured)) return configured;

  warn(
    `[auth] ${configured.trim() ? "The configured login key is the old public one and is ignored" : "PLANNING_JWT_SECRET is not set"}. ` +
      "Using a random key: everyone signs in again after each restart. " +
      "Set PLANNING_JWT_SECRET in Backend-planning/.env to a long random text."
  );
  return crypto.randomBytes(48).toString("base64url");
};

module.exports = { resolveSessionKey };
