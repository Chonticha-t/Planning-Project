const express = require("express");
const crypto = require("crypto");
const router = express.Router();

const { pool_smart } = require("../../config");
const { resolveSessionKey } = require("./sessionKey");
const { createLoginAttempts } = require("./loginAttempts");
const query = (text, params) => pool_smart.query(text, params);

// Sliding session: a token lives 2 hours; the frontend renews it through POST /refresh while the
// planner is active, so 2 hours without activity ends the session. No renewal goes past
// 12 hours after the sign-in (one shift): then the planner signs in again.
const TOKEN_TTL_SECONDS = 2 * 60 * 60;
const SESSION_MAX_SECONDS = 12 * 60 * 60;
const JWT_SECRET = resolveSessionKey(process.env, console.warn);
const loginAttempts = createLoginAttempts();

const setNoCache = (res) => {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  });
};

// ── Password Helpers (Plain Text) ────────────────────────────────────
// ปรับเป็น Plain Text (ไม่ใช้ hash) ตามความต้องการของผู้ใช้
const hashPassword = (password) => String(password ?? "");

const verifyPassword = (password, storedPassword) => {
  if (!storedPassword || typeof storedPassword !== "string") return false;
  const pwd = String(password ?? "");

  // ตรวจสอบแบบ Plain text โดยตรง
  if (pwd === storedPassword) {
    return true;
  }

  // Fallback: รองรับกรณีข้อมูลเดิมใน Database ยังคงเป็น scrypt hash ค้างอยู่
  if (storedPassword.startsWith("scrypt$")) {
    const parts = storedPassword.split("$");
    if (parts.length === 3) {
      const [, salt, keyHex] = parts;
      try {
        const keyBuf = Buffer.from(keyHex, "hex");
        const derivedKey = crypto.scryptSync(pwd, salt, 64);
        if (
          keyBuf.length === derivedKey.length &&
          crypto.timingSafeEqual(keyBuf, derivedKey)
        ) {
          return true;
        }
      } catch {
        return false;
      }
    }
  }

  return false;
};

// ── JWT Helpers (HS256) ──────────────────────────────────────────────
// loginAt (seconds) is the original sign-in; a refreshed token keeps it, and exp never passes loginAt + 12 h
const signToken = (payload, loginAt = Math.floor(Date.now() / 1000)) => {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" })
  ).toString("base64url");

  const now = Math.floor(Date.now() / 1000);
  const sessionEnd = loginAt + SESSION_MAX_SECONDS;
  const exp = Math.min(now + TOKEN_TTL_SECONDS, sessionEnd);
  const fullPayload = { ...payload, login_at: loginAt, iat: now, exp };

  const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString(
    "base64url"
  );
  const data = `${headerB64}.${payloadB64}`;
  const signatureB64 = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(data)
    .digest("base64url");

  return {
    token: `${data}.${signatureB64}`,
    expiresAt: exp * 1000,
    expiresIn: exp - now,
    sessionExpiresAt: sessionEnd * 1000,
  };
};

const verifyToken = (token) => {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, signatureB64] = parts;
  const data = `${headerB64}.${payloadB64}`;

  try {
    const expectedSig = crypto
      .createHmac("sha256", JWT_SECRET)
      .update(data)
      .digest();
    const actualSig = Buffer.from(signatureB64, "base64url");

    if (
      expectedSig.length !== actualSig.length ||
      !crypto.timingSafeEqual(expectedSig, actualSig)
    ) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    );
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= now) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
};

// ── Database Initialization (Auto-create table & first admin) ────────
let dbInitPromise = null;

const DEFAULT_ADMIN_PASSWORD = "admin";

// The first admin of an empty database gets its password from PLANNING_ADMIN_PASSWORD. There is no
// built-in password: everyone who reads the code would know it. Existing accounts never change here.
const ensureAdminAccount = async () => {
  const { rows: admins } = await query(`
    SELECT username, password_hash
    FROM planning.planning_users
    WHERE role = 'admin' AND is_active
  `);

  if (admins.length === 0) {
    const password = process.env.PLANNING_ADMIN_PASSWORD;
    if (!password) {
      console.warn(
        "[auth] There is no active admin account. Set PLANNING_ADMIN_PASSWORD and restart to create one."
      );
      return;
    }
    await query(
      `
        INSERT INTO planning.planning_users (username, password_hash, full_name, role, is_active)
        VALUES ($1, $2, $3, 'admin', TRUE)
        ON CONFLICT (username) DO NOTHING;
      `,
      ["admin", hashPassword(password), "Administrator"]
    );
    return;
  }

  for (const admin of admins) {
    if (verifyPassword(DEFAULT_ADMIN_PASSWORD, admin.password_hash)) {
      console.warn(
        `[auth] The admin account "${admin.username}" still has the default password. Change it: anyone can guess it.`
      );
    }
  }
};

const initAuthDb = () => {
  if (dbInitPromise) return dbInitPromise;

  dbInitPromise = (async () => {
    try {
      await query(`
        CREATE TABLE IF NOT EXISTS planning.planning_users (
          user_id SERIAL PRIMARY KEY,
          username VARCHAR(50) UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          full_name VARCHAR(100) NOT NULL,
          role VARCHAR(20) NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'planner', 'admin')),
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // เพิ่มคอลัมน์เก็บประวัติผู้ทำรายการ (Audit Trail) ในตารางเดิมหากยังไม่มี
      // Update the existing role constraint atomically for databases created before Planner.
      await query(`
        DO $$ BEGIN
          ALTER TABLE planning.planning_users DROP CONSTRAINT IF EXISTS planning_users_role_check;
          ALTER TABLE planning.planning_users ADD CONSTRAINT planning_users_role_check
            CHECK (role IN ('viewer', 'planner', 'admin'));
        END $$;
      `);

      await query(`
        ALTER TABLE planning.exchange_rate_monthly
        ADD COLUMN IF NOT EXISTS updated_by VARCHAR(100);
      `);

      await query(`
        ALTER TABLE planning.planning_lot_skip
        ADD COLUMN IF NOT EXISTS skipped_by VARCHAR(100);
      `);

      await ensureAdminAccount();
    } catch (err) {
      console.error("Failed to initialize planning_users table:", err.message);
      dbInitPromise = null;
    }
  })();

  return dbInitPromise;
};

// เรียกเตรียมตารางทันทีเมื่อโหลดโมดูล
initAuthDb();

// ── Middleware: ตรวจสอบสิทธิ์ Admin สำหรับ API แก้ไขข้อมูล ─────────────
const authorizeRoles = (roles) => (req, res, next) => {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({
      status: "ERROR",
      code: "UNAUTHORIZED",
      message: "Session expired or not logged in. Please sign in again.",
    });
  }

  if (!roles.includes(payload.role)) {
    return res.status(403).json({
      status: "ERROR",
      code: "FORBIDDEN",
      message: "Your role does not have permission for this action.",
    });
  }

  req.user = payload;
  next();
};

// ── POST /api_p1/planning/auth/login ─────────────────────────────────
const verifyPlanner = authorizeRoles(["planner", "admin"]);
const verifyAdmin = authorizeRoles(["admin"]);

// Only administrators can provision accounts. Serialize creation to match case-insensitive login.
router.post("/users", verifyAdmin, async (req, res) => {
  setNoCache(res);
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const fullName = typeof req.body?.full_name === "string" ? req.body.full_name.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const role = req.body?.role;
  const errors = {};
  if (!username || username.length > 50) errors.username = "Enter a username of up to 50 characters.";
  if (!fullName || fullName.length > 100) errors.full_name = "Enter a display name of up to 100 characters.";
  if (!password.trim()) errors.password = "Enter a password.";
  if (!["planner", "admin"].includes(role)) errors.role = "Choose Planner or Admin.";
  if (Object.keys(errors).length) return res.status(400).json({ status: "ERROR", message: "Please check the highlighted fields.", errors });

  let client;
  try {
    await initAuthDb();
    client = await pool_smart.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(74152931)");
    const existing = await client.query("SELECT user_id FROM planning.planning_users WHERE LOWER(username) = LOWER($1)", [username]);
    if (existing.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ status: "ERROR", message: "Username is already in use.", errors: { username: "Username is already in use." } });
    }
    const { rows } = await client.query(`
      INSERT INTO planning.planning_users (username, password_hash, full_name, role, is_active)
      VALUES ($1, $2, $3, $4, TRUE)
      RETURNING user_id, username, full_name, role, is_active
    `, [username, hashPassword(password), fullName, role]);
    await client.query("COMMIT");
    return res.status(201).json({ status: "OK", data: { user: rows[0] }, message: "User created successfully." });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23505") return res.status(409).json({ status: "ERROR", errors: { username: "Username is already in use." }, message: "Username is already in use." });
    console.error("Failed to create planning user:", err.message);
    return res.status(500).json({ status: "ERROR", message: "Unable to create user. Please try again." });
  } finally {
    client?.release();
  }
});

router.post("/login", async (req, res) => {
  setNoCache(res);
  await initAuthDb();

  const username =
    typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password =
    typeof req.body?.password === "string" ? req.body.password : "";

  if (!username || !password) {
    return res.status(400).json({
      status: "ERROR",
      message: "Please enter both username and password.",
    });
  }

  const waitMs = loginAttempts.start(username, req.ip);
  if (waitMs > 0) {
    const minutes = Math.ceil(waitMs / 60000);
    res.set("Retry-After", String(Math.ceil(waitMs / 1000)));
    return res.status(429).json({
      status: "ERROR",
      code: "TOO_MANY_ATTEMPTS",
      message: `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    });
  }

  try {
    const { rows } = await query(
      `
        SELECT user_id, username, password_hash, full_name, role, is_active
        FROM planning.planning_users
        WHERE LOWER(username) = LOWER($1)
        LIMIT 1
      `,
      [username]
    );

    const user = rows[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({
        status: "ERROR",
        message: "Invalid username or password.",
      });
    }
    loginAttempts.succeed(username, req.ip);

    // หากบัญชีเดิมยังติด hash scrypt ให้อัปเดตเป็น plain text อัตโนมัติ
    if (
      user.password_hash &&
      typeof user.password_hash === "string" &&
      user.password_hash.startsWith("scrypt$")
    ) {
      query(
        `UPDATE planning.planning_users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE user_id = $2`,
        [password, user.user_id]
      ).catch((e) => console.error("Failed to auto-migrate password:", e));
    }

    if (!user.is_active) {
      return res.status(403).json({
        status: "ERROR",
        message: "This account has been deactivated.",
      });
    }

    if (!["planner", "admin"].includes(user.role)) {
      return res.status(403).json({
        status: "ERROR",
        message: "This account does not have planning permissions.",
      });
    }

    const userPayload = {
      user_id: user.user_id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    };

    const { token, expiresAt, expiresIn, sessionExpiresAt } = signToken(userPayload);

    return res.json({
      status: "OK",
      data: {
        token,
        expiresAt,
        expiresIn,
        sessionExpiresAt,
        user: userPayload,
      },
      message: "Login successful.",
    });
  } catch (err) {
    loginAttempts.cancel(username, req.ip);
    console.error("Error in POST /auth/login:", err);
    return res.status(500).json({
      status: "ERROR",
      message: "Internal server error during login.",
    });
  }
});

// ── POST /api_p1/planning/auth/refresh ───────────────────────────────
// Renews a still-valid token (the frontend calls it while the planner is active). The user is read
// again, so a deactivated account or a role taken away ends the session at the next renewal.
router.post("/refresh", async (req, res) => {
  setNoCache(res);
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({
      status: "ERROR",
      code: "UNAUTHORIZED",
      message: "Session expired or not logged in. Please sign in again.",
    });
  }

  // Tokens issued before login_at existed count from their own issue time
  const loginAt = Number.isFinite(payload.login_at) ? payload.login_at : payload.iat;
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(loginAt) || loginAt + SESSION_MAX_SECONDS <= now) {
    return res.status(401).json({
      status: "ERROR",
      code: "SESSION_MAX_REACHED",
      message: "Your 12-hour session has ended. Please sign in again.",
    });
  }

  try {
    await initAuthDb();
    const { rows } = await query(
      `
        SELECT user_id, username, full_name, role, is_active
        FROM planning.planning_users
        WHERE user_id = $1
        LIMIT 1
      `,
      [payload.user_id]
    );
    const user = rows[0];
    if (!user || !user.is_active || !["planner", "admin"].includes(user.role)) {
      return res.status(401).json({
        status: "ERROR",
        code: "SESSION_REVOKED",
        message: "This account can no longer edit planning. Please sign in again.",
      });
    }

    const userPayload = {
      user_id: user.user_id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
    };
    return res.json({
      status: "OK",
      data: { ...signToken(userPayload, loginAt), user: userPayload },
      message: "Session renewed.",
    });
  } catch (err) {
    console.error("Error in POST /auth/refresh:", err.message);
    return res.status(500).json({
      status: "ERROR",
      code: "REFRESH_FAILED",
      message: "Unable to renew the session.",
    });
  }
});

// ── GET /api_p1/planning/auth/me ─────────────────────────────────────
router.get("/me", (req, res) => {
  setNoCache(res);
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({
      status: "ERROR",
      code: "UNAUTHORIZED",
      data: {
        authenticated: false,
        role: "viewer",
        user: null,
      },
      message: "Not authenticated or session expired.",
    });
  }

  return res.json({
    status: "OK",
    data: {
      authenticated: true,
      role: payload.role,
      expiresAt: payload.exp * 1000,
      user: {
        user_id: payload.user_id,
        username: payload.username,
        full_name: payload.full_name,
        role: payload.role,
      },
    },
    message: "Session valid.",
  });
});

module.exports = {
  router,
  verifyPlanner,
  verifyAdmin,
  initAuthDb,
  hashPassword,
  verifyPassword,
};

