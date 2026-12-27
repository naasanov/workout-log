// Test database harness for route-level characterization tests under tests/*.test.js.
//
// Uses a per-checkout schema (workout_log_test_<checkout dir>) on the SAME MySQL container that
// docker-compose.yml / DB_PORT=3307 already point at, rather than a second
// container or host port -- other Claude sessions share this Docker daemon
// and its ports, so a second published port would collide.
//
// REQUIRE_TEST_DB=1 turns "database unreachable" from a skip into a failure (see isDbReachable).
//
// All of this only takes effect if the relevant DB_* env vars are not already
// set by the caller, so `pnpm test` still works unmodified in CI/dev setups
// that configure their own env.
'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const { createHash, randomBytes } = require('crypto');
const INVITE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const bcrypt = require('bcrypt');

const { getAdminConfig } = require('./dbConfig');

const REPO_ROOT = path.join(__dirname, '..');

// Each checkout gets its own schema, so migrations run in one checkout never
// leak into another. The directory name is reduced to a MySQL-safe, short slug.
function defaultDbName() {
  const slug = path
    .basename(REPO_ROOT)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30)
    .replace(/_+$/, '');
  return `workout_log_test_${slug || 'checkout'}`;
}

const TEST_DB_DEFAULTS = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '3307',
  // root, not the `dev` app user: creating/dropping the test schema
  // requires privileges dev (scoped to `workout_log` only) does not have.
  DB_USERNAME: 'root',
  DB_PASSWORD: 'root',
  DB_NAME: defaultDbName(),
  ACCESS_TOKEN_SECRET: 'test-access-token-secret',
  REFRESH_TOKEN_SECRET: 'test-refresh-token-secret',
};

function applyTestEnv() {
  // JAWSDB_URL takes precedence in database.ts, so a leaked production-style
  // env var would silently redirect tests at a real database. Never test against that.
  delete process.env.JAWSDB_URL;
  for (const [key, value] of Object.entries(TEST_DB_DEFAULTS)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

let tsNodeRegistered = false;
function requireTs(modulePath) {
  if (!tsNodeRegistered) {
    require('ts-node').register({ transpileOnly: true });
    tsNodeRegistered = true;
  }
  const resolved = path.isAbsolute(modulePath) ? modulePath : path.join(REPO_ROOT, modulePath);
  return require(resolved);
}

// Lazily loaded so requiring this module never itself requires mysql2/express
// before applyTestEnv() has had a chance to run.
function getPool() {
  applyTestEnv();
  return requireTs(path.join(REPO_ROOT, 'database.ts')).default;
}

async function isDbReachable() {
  applyTestEnv();
  const mysql = require('mysql2/promise');
  let conn;
  try {
    conn = await mysql.createConnection({ ...getAdminConfig(), connectTimeout: 2000 });
    await conn.ping();
    return true;
  } catch (err) {
    // CI sets REQUIRE_TEST_DB=1 so an unreachable database fails the run instead of skipping it.
    if (process.env.REQUIRE_TEST_DB === '1') {
      throw new Error(`REQUIRE_TEST_DB=1 but MySQL is unreachable at ${process.env.DB_HOST}:${process.env.DB_PORT}: ${err.message}`);
    }
    return false;
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
}

async function ensureSchemaExists() {
  applyTestEnv();
  const mysql = require('mysql2/promise');
  const conn = await mysql.createConnection(getAdminConfig());
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\``);
  } finally {
    await conn.end();
  }
}

// Destructive helpers below create schemas and truncate every table, so the
// target must be a dedicated test schema. Callers that set DB_NAME themselves
// keep control, but never at the cost of pointing this at dev or production.
function assertTestSchema() {
  applyTestEnv();
  // A trailing suffix is allowed so concurrent runs can each take their own
  // schema (workout_log_test_habits and so on) without truncating each other.
  const name = process.env.DB_NAME;
  if (!name || !/_test(_|$)/.test(name)) {
    throw new Error(
      `Refusing to run destructive test setup against DB_NAME="${name}". ` +
        'The test schema name must contain "_test".',
    );
  }
}

// Runs the exact same scripts/migrate.js used for dev/production, as a child
// process pointed at the test schema, so migration behavior is never reimplemented.
function runMigrations() {
  applyTestEnv();
  execFileSync('node', ['scripts/migrate.js'], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'pipe',
  });
}

// Full one-time setup: create the schema if absent and bring it up to date.
// Safe to call repeatedly -- migrate.js already tracks applied migrations.
async function setupTestDb() {
  assertTestSchema();
  await ensureSchemaExists();
  runMigrations();
}

// Empties every table in the test schema except schema_migrations, so each
// test starts from an empty-but-migrated database. FK checks are toggled off
// for the duration so table order doesn't matter.
//
// DELETE, not TRUNCATE: TRUNCATE drops/recreates each InnoDB tablespace even
// when empty (~46ms/table) while DELETE costs ~45ms for the whole schema.
// Ids do not reset between tests within a file as a result; no test may rely on one starting at 1.
async function resetDb() {
  assertTestSchema();
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = ? AND table_name != 'schema_migrations'`,
    [process.env.DB_NAME]
  );
  await pool.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const row of rows) {
    const table = row.table_name ?? row.TABLE_NAME;
    await pool.query(`DELETE FROM \`${table}\``);
  }
  await pool.query('SET FOREIGN_KEY_CHECKS = 1');
}

// Inserts a login session straight into the sessions table and returns its raw token, so
// route tests authenticate with the same cookie the real login sets.
async function createTestSession(uuid, { userAgent = 'node-test' } = {}) {
  const raw = randomBytes(32).toString('base64url');
  const pool = getPool();
  await pool.query(
    `INSERT INTO sessions (user_uuid, token_hash, expires_at, user_agent)
     VALUES (UUID_TO_BIN(?), ?, DATE_ADD(NOW(), INTERVAL 90 DAY), ?)`,
    [uuid, createHash('sha256').update(raw).digest('hex'), userAgent],
  );
  return raw;
}

// Inserts a user directly (bypassing the signup route) and returns its uuid,
// credentials, bare invite code, and a session: `token` is the raw session token and authHeader()
// the Cookie header carrying it.
async function createTestUser({ email, password = 'password123', verified = true } = {}) {
  const pool = getPool();
  const uniqueEmail = email ?? `test-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const hashed = await bcrypt.hash(password, 10);

  let inviteCode = '';
  for (let i = 0; i < 8; i++) inviteCode += INVITE_ALPHABET[Math.floor(Math.random() * INVITE_ALPHABET.length)];
  await pool.query('INSERT INTO users (email, password, invite_code, email_verified_at) VALUES (?, ?, ?, IF(?, NOW(), NULL))', [uniqueEmail, hashed, inviteCode, verified]);
  const [[row]] = await pool.query(
    'SELECT BIN_TO_UUID(user_uuid) as uuid FROM users WHERE email = ?',
    [uniqueEmail]
  );
  const token = await createTestSession(row.uuid);

  return {
    uuid: row.uuid,
    email: uniqueEmail,
    password,
    inviteCode,
    token,
    authHeader: () => ({ Cookie: `peak_session=${token}` }),
  };
}

// Mounts a router (already `require`d/transpiled by the caller via requireTs)
// on a fresh express() app and starts it on an ephemeral port. index.ts is
// left untouched -- this rebuilds just enough of the app for one router.
async function startTestServer(mountPath, router) {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);
  app.use(requireTs('middleware/errorHandler.ts').errorHandler);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function stopTestServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function closePool() {
  const pool = getPool();
  await pool.end();
}

module.exports = {
  applyTestEnv,
  defaultDbName,
  requireTs,
  getPool,
  isDbReachable,
  setupTestDb,
  resetDb,
  createTestUser,
  createTestSession,
  startTestServer,
  stopTestServer,
  closePool,
};
