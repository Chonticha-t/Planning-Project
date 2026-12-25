// Sliding session: 2-hour tokens renewed by POST /auth/refresh, never past 12 hours after sign-in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");
const crypto = require("node:crypto");

const authPath = path.join(__dirname, "../routes/10.17.87.244/Planning System/Auth/Auth.js");
// Auth.js runs in a vm: its own neighbours (./sessionKey, ./loginAttempts) are loaded from its folder.
const requireFromAuth = require("node:module").createRequire(authPath);
const SECRET = "test-secret";
const HOUR = 60 * 60;

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (payload) => {
  const data = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
  return `${data}.${crypto.createHmac("sha256", SECRET).update(data).digest("base64url")}`;
};
const decode = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
const nowSec = () => Math.floor(Date.now() / 1000);

async function harness(run) {
  const users = [
    { user_id: 1, username: "planner", full_name: "Planner", password_hash: "pw", role: "planner", is_active: true },
  ];
  const pool = {
    async query(sql, params = []) {
      if (sql.includes("WHERE LOWER(username)")) return { rows: users.filter((u) => u.username.toLowerCase() === params[0].toLowerCase()) };
      if (sql.includes("WHERE user_id = $1")) return { rows: users.filter((u) => u.user_id === params[0]) };
      return { rows: [] };
    },
    async connect() { return { query: pool.query, release() {} }; },
  };
  const context = {
    module: { exports: {} },
    require: (name) => (name === "../../config" ? { pool_smart: pool } : requireFromAuth(name)),
    process: { env: { PLANNING_JWT_SECRET: SECRET } }, Buffer, console: { error() {}, log() {}, warn() {} },
  };
  vm.runInNewContext(fs.readFileSync(authPath, "utf8"), context, { filename: authPath });
  const auth = context.module.exports;
  await auth.initAuthDb();
  const app = express();
  app.use(express.json());
  app.use("/auth", auth.router);
  app.post("/planning", auth.verifyPlanner, (req, res) => res.json({ actor: req.user.username, role: req.user.role }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const post = async (url, token, body = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const login = async () => (await post("/auth/login", null, { username: "planner", password: "pw" })).body.data;
  try { await run({ post, login, users }); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 5000, `${label}: ${actual} vs ${expected}`);

test("login gives a 2-hour token and reports the 12-hour session end", async () => harness(async ({ login }) => {
  const data = await login();
  near(data.expiresAt, Date.now() + 2 * HOUR * 1000, "expiresAt");
  near(data.sessionExpiresAt, Date.now() + 12 * HOUR * 1000, "sessionExpiresAt");
  assert.equal(data.expiresIn, 2 * HOUR);
  const payload = decode(data.token);
  assert.equal(payload.login_at, payload.iat);
}));

test("refresh renews a valid token, keeps the sign-in time, and the new token can write", async () => harness(async ({ post }) => {
  const loginAt = nowSec() - HOUR;
  const old = sign({ user_id: 1, username: "planner", full_name: "Planner", role: "planner", login_at: loginAt, iat: loginAt, exp: nowSec() + HOUR });
  const res = await post("/auth/refresh", old);
  assert.equal(res.status, 200);
  const payload = decode(res.body.data.token);
  assert.equal(payload.login_at, loginAt, "the sign-in time carries over");
  near(res.body.data.expiresAt, Date.now() + 2 * HOUR * 1000, "expiresAt");
  near(res.body.data.sessionExpiresAt, (loginAt + 12 * HOUR) * 1000, "sessionExpiresAt");
  assert.equal((await post("/planning", res.body.data.token)).status, 200);
}));

test("refresh without a valid token is 401", async () => harness(async ({ post }) => {
  assert.equal((await post("/auth/refresh", null)).status, 401);
  assert.equal((await post("/auth/refresh", "x.y.z")).status, 401);
  const expired = sign({ user_id: 1, role: "planner", login_at: nowSec() - HOUR, iat: nowSec() - HOUR, exp: nowSec() - 1 });
  assert.equal((await post("/auth/refresh", expired)).status, 401, "an expired token cannot be renewed");
}));

test("near the 12-hour limit the token is cut at the limit, and past it refresh is refused", async () => harness(async ({ post }) => {
  const almost = nowSec() - 12 * HOUR + 600;
  const token = sign({ user_id: 1, role: "planner", login_at: almost, iat: nowSec() - 60, exp: nowSec() + 300 });
  const res = await post("/auth/refresh", token);
  assert.equal(res.status, 200);
  assert.equal(decode(res.body.data.token).exp, almost + 12 * HOUR, "exp stops at sign-in + 12 h");
  assert.ok(res.body.data.expiresIn <= 600);

  const over = nowSec() - 12 * HOUR;
  const late = sign({ user_id: 1, role: "planner", login_at: over, iat: nowSec() - 60, exp: nowSec() + 300 });
  const refused = await post("/auth/refresh", late);
  assert.equal(refused.status, 401);
  assert.equal(refused.body.code, "SESSION_MAX_REACHED");
}));

test("a token without login_at counts from its issue time", async () => harness(async ({ post }) => {
  const iat = nowSec() - HOUR;
  const res = await post("/auth/refresh", sign({ user_id: 1, role: "planner", iat, exp: nowSec() + HOUR }));
  assert.equal(res.status, 200);
  assert.equal(decode(res.body.data.token).login_at, iat);
  const old = nowSec() - 12 * HOUR - 1;
  assert.equal((await post("/auth/refresh", sign({ user_id: 1, role: "planner", iat: old, exp: nowSec() + HOUR }))).body.code, "SESSION_MAX_REACHED");
}));

test("refresh reads the user again: deactivated or no longer a planner ends the session, a new role is applied", async () => harness(async ({ post, login, users }) => {
  const { token } = await login();
  users[0].role = "admin";
  const promoted = await post("/auth/refresh", token);
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.data.user.role, "admin");
  assert.equal(decode(promoted.body.data.token).role, "admin");

  users[0].role = "viewer";
  const demoted = await post("/auth/refresh", token);
  assert.equal(demoted.status, 401);
  assert.equal(demoted.body.code, "SESSION_REVOKED");

  users[0].role = "planner";
  users[0].is_active = false;
  assert.equal((await post("/auth/refresh", token)).body.code, "SESSION_REVOKED");

  users.length = 0;
  assert.equal((await post("/auth/refresh", token)).body.code, "SESSION_REVOKED", "a deleted user cannot renew");
}));
