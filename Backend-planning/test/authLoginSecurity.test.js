// The login key and the first admin account.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const express = require("express");
const crypto = require("node:crypto");

const authPath = path.join(__dirname, "../routes/10.17.87.244/Planning System/Auth/Auth.js");
const requireFromAuth = require("node:module").createRequire(authPath);
const { resolveSessionKey } = requireFromAuth("./sessionKey");

// The key that used to be written in Auth.js. It is public (git history), so it must never work.
const RETIRED_SECRET = "fujikura_smart_planning_jwt_secret_2026";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const forge = (secret) => {
  const data = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ user_id: 1, username: "admin", role: "admin", exp: Math.floor(Date.now() / 1000) + 600 })}`;
  return `${data}.${crypto.createHmac("sha256", secret).update(data).digest("base64url")}`;
};

async function withAuth({ env = {}, users = [] }, run) {
  const warnings = [];
  const statements = [];
  const pool = {
    async query(sql, params = []) {
      statements.push(sql);
      if (sql.includes("WHERE LOWER(username)")) {
        return { rows: users.filter((u) => u.username.toLowerCase() === params[0].toLowerCase()) };
      }
      if (sql.includes("WHERE role = 'admin' AND is_active")) return { rows: users.filter((u) => u.role === "admin" && u.is_active) };
      if (sql.includes("INSERT INTO planning.planning_users")) {
        users.push({ user_id: users.length + 1, username: params[0], password_hash: params[1], full_name: params[2], role: "admin", is_active: true });
      }
      return { rows: [] };
    },
    async connect() { return { query: pool.query, release() {} }; },
  };
  const context = {
    module: { exports: {} },
    require: (name) => (name === "../../config" ? { pool_smart: pool } : requireFromAuth(name)),
    process: { env }, Buffer, console: { error() {}, log() {}, warn: (text) => warnings.push(text) },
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
  const post = async (url, body, token) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const login = (username, password) => post("/auth/login", { username, password });
  try { await run({ post, login, warnings, statements, users }); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

const person = (over = {}) => ({ user_id: 1, username: "planner", full_name: "Planner", password_hash: "right", role: "planner", is_active: true, ...over });

test("without a configured key a token signed with the old public key is refused, and sign-in still works", async () =>
  withAuth({ users: [person()] }, async ({ post, login, warnings }) => {
    assert.equal((await post("/planning", {}, forge(RETIRED_SECRET))).status, 401);
    assert.equal((await post("/planning", {}, forge(""))).status, 401);
    const { status, body } = await login("planner", "right");
    assert.equal(status, 200);
    assert.equal((await post("/planning", {}, body.data.token)).status, 200);
    assert.match(warnings.join("\n"), /PLANNING_JWT_SECRET is not set/);
  }));

test("the old public key is refused even when it is put into the environment", async () => {
  for (const env of [{ PLANNING_JWT_SECRET: RETIRED_SECRET }, { JWT_SECRET: ` ${RETIRED_SECRET} ` }]) {
    await withAuth({ env, users: [person()] }, async ({ post, warnings }) => {
      assert.equal((await post("/planning", {}, forge(RETIRED_SECRET))).status, 401);
      assert.match(warnings.join("\n"), /old public one and is ignored/);
    });
  }
});

test("a configured key is used as it is; without one every process has its own", () => {
  const warnings = [];
  const warn = (text) => warnings.push(text);
  assert.equal(resolveSessionKey({ PLANNING_JWT_SECRET: "one", JWT_SECRET: "two" }, warn), "one");
  assert.equal(resolveSessionKey({ JWT_SECRET: "two" }, warn), "two");
  assert.deepEqual(warnings, []);
  const first = resolveSessionKey({}, warn);
  assert.ok(first.length >= 64);
  assert.notEqual(resolveSessionKey({ PLANNING_JWT_SECRET: "  " }, warn), first);
  assert.equal(warnings.length, 2);
  assert.ok(!warnings.join().includes(first), "the key is never written to the log");
});

test("a database without an admin gets no default account", async () =>
  withAuth({}, async ({ login, users, warnings }) => {
    assert.equal(users.length, 0);
    assert.equal((await login("admin", "admin")).status, 401);
    assert.match(warnings.join("\n"), /Set PLANNING_ADMIN_PASSWORD/);
  }));

test("PLANNING_ADMIN_PASSWORD creates the first admin only", async () => {
  await withAuth({ env: { PLANNING_ADMIN_PASSWORD: "first-one" } }, async ({ login }) => {
    assert.equal((await login("admin", "admin")).status, 401);
    assert.equal((await login("admin", "first-one")).status, 200);
  });
  const users = [person({ username: "boss", role: "admin", password_hash: "own" })];
  await withAuth({ env: { PLANNING_ADMIN_PASSWORD: "first-one" }, users }, async ({ login }) => {
    assert.equal(users.length, 1);
    assert.equal((await login("boss", "own")).status, 200);
  });
});

test("a start never changes a stored password and warns about the default one", async () => {
  const salt = "salt";
  const hashed = `scrypt$${salt}$${crypto.scryptSync("my own", salt, 64).toString("hex")}`;
  await withAuth({ users: [person({ username: "admin", role: "admin", password_hash: hashed })] }, async ({ statements, warnings, login }) => {
    assert.ok(!statements.some((sql) => /UPDATE planning\.planning_users/.test(sql)));
    assert.ok(!warnings.some((text) => /default password/.test(text)));
    assert.equal((await login("admin", "admin")).status, 401);
    assert.equal((await login("admin", "my own")).status, 200);
  });
  await withAuth({ users: [person({ username: "admin", role: "admin", password_hash: "admin" })] }, async ({ warnings }) => {
    assert.match(warnings.join("\n"), /"admin" still has the default password/);
  });
});
