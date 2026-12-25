// Malformed, tampered and borderline tokens and login bodies.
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
// The key that used to be written in Auth.js. It is public (git history), so it must never work.
const RETIRED_SECRET = "fujikura_smart_planning_jwt_secret_2026";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (payload, { secret = SECRET, header = { alg: "HS256", typ: "JWT" } } = {}) => {
  const data = `${b64(header)}.${b64(payload)}`;
  return `${data}.${crypto.createHmac("sha256", secret).update(data).digest("base64url")}`;
};
const future = () => Math.floor(Date.now() / 1000) + 600;

async function withAuth(env, run) {
  const users = [{ user_id: 1, username: "Planner", full_name: "P", password_hash: "pw", role: "planner", is_active: true }];
  const pool = {
    async query(sql, params = []) {
      if (sql.includes("WHERE LOWER(username)")) return { rows: users.filter((u) => u.username.toLowerCase() === params[0].toLowerCase()) };
      return { rows: [] };
    },
    async connect() { return { query: pool.query, release() {} }; },
  };
  const context = {
    module: { exports: {} },
    require: (name) => (name === "../../config" ? { pool_smart: pool } : requireFromAuth(name)),
    process: { env }, Buffer, console: { error() {}, log() {}, warn() {} },
  };
  vm.runInNewContext(fs.readFileSync(authPath, "utf8"), context, { filename: authPath });
  const auth = context.module.exports;
  await auth.initAuthDb();
  const app = express();
  app.use(express.json());
  app.use("/auth", auth.router);
  app.post("/planning", auth.verifyPlanner, (req, res) => res.json({ actor: req.user.username }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const call = async (url, { body, authorization, raw } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: body === undefined && raw === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try { await run({ call }); } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}
const withSecret = (run) => withAuth({ PLANNING_JWT_SECRET: SECRET }, run);

test("malformed bearer tokens are 401, never a crash", async () => withSecret(async ({ call }) => {
  const good = sign({ role: "planner", username: "p", exp: future() });
  const [h, p, s] = good.split(".");
  const cases = {
    "no header": undefined,
    "empty bearer": "Bearer ",
    "two parts": `Bearer ${h}.${p}`,
    "four parts": `Bearer ${good}.x`,
    "lowercase scheme": `bearer ${good}`,
    "token without scheme": good,
    "payload not JSON": `Bearer ${h}.${Buffer.from("not json").toString("base64url")}.${s}`,
    "garbage": "Bearer %%%.%%%.%%%",
    "truncated signature": `Bearer ${h}.${p}.${s.slice(0, -4)}`,
  };
  for (const [name, authorization] of Object.entries(cases)) {
    assert.equal((await call("/planning", { body: {}, authorization })).status, 401, name);
  }
}));

test("alg none, a swapped payload and a token signed with another secret are rejected", async () => withSecret(async ({ call }) => {
  const none = `${b64({ alg: "none", typ: "JWT" })}.${b64({ role: "admin", exp: future() })}.`;
  assert.equal((await call("/planning", { body: {}, authorization: `Bearer ${none}` })).status, 401);
  const viewer = sign({ role: "viewer", exp: future() });
  const [h, , s] = viewer.split(".");
  const swapped = `${h}.${b64({ role: "admin", exp: future() })}.${s}`;
  assert.equal((await call("/planning", { body: {}, authorization: `Bearer ${swapped}` })).status, 401);
  assert.equal((await call("/planning", { body: {}, authorization: `Bearer ${sign({ role: "admin", exp: future() }, { secret: RETIRED_SECRET })}` })).status, 401,
    "with a configured secret, the old key from the source code does not work");
}));

test("a token without exp, or that expires this second, is rejected", async () => withSecret(async ({ call }) => {
  const now = Math.floor(Date.now() / 1000);
  for (const payload of [{ role: "admin" }, { role: "admin", exp: 0 }, { role: "admin", exp: now }]) {
    assert.equal((await call("/planning", { body: {}, authorization: `Bearer ${sign(payload)}` })).status, 401, JSON.stringify(payload));
  }
}));

test("role checks are exact: case, arrays and unknown roles do not pass", async () => withSecret(async ({ call }) => {
  for (const role of ["ADMIN", "Planner", ["admin"], "superuser", null]) {
    const status = (await call("/planning", { body: {}, authorization: `Bearer ${sign({ role, exp: future() })}` })).status;
    assert.equal(status, 403, JSON.stringify(role));
  }
}));

test("/me with a bad token answers 401 with the viewer fallback", async () => withSecret(async ({ call }) => {
  const { status, body } = await call("/auth/me", { authorization: "Bearer x.y.z" });
  assert.equal(status, 401);
  assert.deepEqual(body.data, { authenticated: false, role: "viewer", user: null });
}));

test("login rejects missing or non-text credentials with 400 and matches the username case-insensitively", async () => withSecret(async ({ call }) => {
  for (const body of [{}, { username: "planner" }, { password: "pw" }, { username: "  ", password: "pw" },
    { username: ["planner"], password: "pw" }, { username: "planner", password: 123 }]) {
    assert.equal((await call("/auth/login", { body })).status, 400, JSON.stringify(body));
  }
  const ok = await call("/auth/login", { body: { username: "  PLANNER ", password: "pw" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.user.username, "Planner", "the stored spelling is used in the token");
  assert.equal((await call("/auth/login", { body: { username: "planner", password: "PW" } })).status, 401, "passwords are case-sensitive");
  assert.equal((await call("/auth/login", { body: { username: "nobody", password: "pw" } })).status, 401);
}));

test("a login body that is not valid JSON is a 4xx, not a 500", async () => withSecret(async ({ call }) => {
  const { status } = await call("/auth/login", { raw: "{\"username\": " });
  assert.ok(status >= 400 && status < 500, `got ${status}`);
}));
