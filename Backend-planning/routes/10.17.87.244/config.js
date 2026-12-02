const { Pool } = require("pg");
const { createFailoverPool, markerReader } = require("./databaseFailover");

/** A non-negative integer from the environment, or the fallback. 0 disables the timeouts below. */
const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
};

const poolOptions = {
  // Same size as the pg default; raise only together with the database's max_connections.
  max: envInt("PLANNING_DB_POOL_MAX", 10) || 10,
  idleTimeoutMillis: envInt("PLANNING_DB_IDLE_TIMEOUT_MS", 30000),
  // Fail a request that waits this long for a free connection instead of hanging indefinitely.
  connectionTimeoutMillis: envInt("PLANNING_DB_CONNECT_TIMEOUT_MS", 15000),
  // Server-side limits per session; a route can still lower them with SET LOCAL (In Gate uses 8s).
  statement_timeout: envInt("PLANNING_DB_STATEMENT_TIMEOUT_MS", 60000),
  idle_in_transaction_session_timeout: envInt("PLANNING_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS", 60000),
};

const primaryConnection = {
  host: process.env.POSTGRES_HOST_NAME_10_17_87_244,
  port: process.env.POSTGRES_PORTS_10_17_87_244,
  user: process.env.POSTGRES_USER_NAME_10_17_87_244,
  password: process.env.POSTGRES_PASSWORD_10_17_87_244,
  database: process.env.POSTGRES_DATABASE_NAME_10_17_87_244 || "smart",
};

// Failover copy on 10.17.88.61. Without POSTGRES_HOST_NAME_10_17_88_61 the backend uses 10.17.87.244
// only, exactly as before. User, password and database default to the primary's.
const mirrorConnection = process.env.POSTGRES_HOST_NAME_10_17_88_61
  ? {
    host: process.env.POSTGRES_HOST_NAME_10_17_88_61,
    port: process.env.POSTGRES_PORTS_10_17_88_61 || 9999,
    user: process.env.POSTGRES_USER_NAME_10_17_88_61 || primaryConnection.user,
    password: process.env.POSTGRES_PASSWORD_10_17_88_61 || primaryConnection.password,
    database: process.env.POSTGRES_DATABASE_NAME_10_17_88_61 || primaryConnection.database,
  }
  : null;

const pools = { primary: new Pool({ ...primaryConnection, ...poolOptions }) };
let readMarker = async () => "primary";
if (mirrorConnection) {
  pools.mirror = new Pool({ ...mirrorConnection, ...poolOptions });
  // One short-timeout connection for the marker, so a down 10.17.88.61 delays startup by seconds only.
  const markerPool = new Pool({
    ...mirrorConnection, max: 1, idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 3000, statement_timeout: 3000,
  });
  markerPool.on("error", (err) => console.error("Unexpected error on idle client (marker):", err.message));
  readMarker = markerReader(markerPool);
}

const failover = createFailoverPool({
  pools,
  readMarker,
  pollMs: envInt("PLANNING_DB_MARKER_POLL_MS", 5000),
});

// Every route keeps using pool_smart; it always points at the active database.
const pool_smart = failover.pool;

pool_smart.on("error", (err) => {
  console.error("Unexpected error on idle client (pool_smart):", err.message);
});

module.exports = { pool_smart, failover, pools };
