// Migration 042 on a database that already has data: the backfill gives every variation's current
// numbers a history point, PR flags follow the record rule, and the cached record is the best point.
// Uses its own scratch schema; requires a reachable database (skipped otherwise).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');
const db = require('../scripts/testDb');

const REPO_ROOT = path.join(__dirname, '..');
const SCRATCH_DB = 'workout_log_test_sessions_migration';

test('migration 042 backfills records and PR flags on existing data', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  db.applyTestEnv();
  const connect = (database) => mysql.createConnection({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database,
  });
  const admin = await connect(undefined);
  await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH_DB}\``);
  await admin.query(`CREATE DATABASE \`${SCRATCH_DB}\``);
  t.after(async () => {
    await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH_DB}\``);
    await admin.end();
  });

  const migrate = (dir) => {
    const env = { ...process.env, DB_NAME: SCRATCH_DB, MIGRATIONS_DIR: dir };
    delete env.JAWSDB_URL;
    const res = spawnSync('node', ['scripts/migrate.js'], { cwd: REPO_ROOT, env, encoding: 'utf8' });
    assert.equal(res.status, 0, `migrate failed\n${res.stdout}\n${res.stderr}`);
  };

  // Everything before 042 first, so the data below is shaped like production before this release.
  const before = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-042-'));
  const all = path.join(REPO_ROOT, 'migrations');
  for (const file of fs.readdirSync(all).filter((f) => f.endsWith('.sql') && f < '042')) {
    fs.copyFileSync(path.join(all, file), path.join(before, file));
  }
  migrate(before);

  const conn = await connect(SCRATCH_DB);
  t.after(() => conn.end());
  const uuid = '33333333-3333-4333-8333-333333333333';
  await conn.query("INSERT INTO users (user_uuid, email, password, invite_code) VALUES (UUID_TO_BIN(?), 'm@example.com', 'x', 'MIGRATE1')", [uuid]);
  const [section] = await conn.query('INSERT INTO sections (user_uuid, label) VALUES (UUID_TO_BIN(?), ?)', [uuid, 'Chest']);
  const [movement] = await conn.query('INSERT INTO movements (section_id, label) VALUES (?, ?)', [section.insertId, 'Bench']);
  const variation = async (label, weight, reps, date) => (await conn.query(
    'INSERT INTO variations (movement_id, label, weight, reps, date) VALUES (?, ?, ?, ?, ?)',
    [movement.insertId, label, weight, reps, date],
  ))[0].insertId;
  const history = (variationId, rows) => conn.query(
    'INSERT INTO variation_history (variation_id, weight, reps, date) VALUES ?',
    [rows.map(([w, r, d]) => [variationId, w, r, d])],
  );

  // Current numbers missing from history: a manual point is added, and history stays the record.
  const missing = await variation('missing', 100, 5, '2025-03-01 10:00:00');
  await history(missing, [[90, 5, '2025-01-01 10:00:00'], [95, 5, '2025-02-01 10:00:00']]);
  // A deload overwrote the old record: the heavier history point is the record again.
  const deloaded = await variation('deloaded', 80, 10, '2025-03-01 10:00:00');
  await history(deloaded, [[100, 5, '2025-01-01 10:00:00'], [80, 10, '2025-03-01 10:00:00']]);
  // Already in history (a NULL-reps legacy row counts as 0 reps): nothing is added.
  const present = await variation('present', 60, 0, '2025-03-01 10:00:00');
  await history(present, [[50, null, '2025-01-01 10:00:00'], [60, null, '2025-03-01 10:00:00']]);
  // No weight, or the 0 x 0 placeholder: nothing to preserve.
  const empty = await variation('empty', null, 0, '2025-03-01 10:00:00');
  const placeholder = await variation('placeholder', 0, 0, '2025-03-01 10:00:00');
  // Equal points: the earliest holds the record and only strictly heavier or more reps are PRs.
  const ties = await variation('ties', 100, 5, '2025-04-01 10:00:00');
  await history(ties, [[100, 5, '2025-01-01 10:00:00'], [100, 5, '2025-02-01 10:00:00'], [100, 6, '2025-03-01 10:00:00'], [90, 12, '2025-03-15 10:00:00']]);

  migrate(all);

  const points = async (id) => (await conn.query(
    'SELECT history_id, weight, reps, DATE_FORMAT(date, "%Y-%m-%d") AS day, was_pr, workout_id FROM variation_history WHERE variation_id = ? ORDER BY date, history_id', [id],
  ))[0];
  const record = async (id) => (await conn.query(
    'SELECT weight, reps, DATE_FORMAT(date, "%Y-%m-%d") AS day, record_history_id, measure_type FROM variations WHERE variation_id = ?', [id],
  ))[0][0];

  let rows = await points(missing);
  assert.deepEqual(rows.map((r) => [r.weight, r.reps, r.day, r.was_pr]), [[90, 5, '2025-01-01', 0], [95, 5, '2025-02-01', 1], [100, 5, '2025-03-01', 1]]);
  assert.ok(rows.every((r) => r.workout_id === null), 'the backfilled point is a manual point');
  let rec = await record(missing);
  assert.deepEqual([rec.weight, rec.reps, rec.day, rec.measure_type], [100, 5, '2025-03-01', 'weight_reps']);
  assert.equal(rec.record_history_id, rows[2].history_id);

  rows = await points(deloaded);
  assert.deepEqual(rows.map((r) => [r.weight, r.reps, r.was_pr]), [[100, 5, 0], [80, 10, 0]]);
  rec = await record(deloaded);
  assert.deepEqual([rec.weight, rec.reps, rec.day], [100, 5, '2025-01-01']);

  rows = await points(present);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.was_pr), [0, 1]);
  rec = await record(present);
  assert.deepEqual([rec.weight, rec.reps], [60, 0]);

  assert.equal((await points(empty)).length, 0);
  assert.equal((await points(placeholder)).length, 0);
  assert.equal((await record(empty)).record_history_id, null);

  rows = await points(ties);
  assert.deepEqual(rows.map((r) => [r.weight, r.reps, r.was_pr]), [[100, 5, 0], [100, 5, 0], [100, 6, 1], [90, 12, 0]]);
  rec = await record(ties);
  assert.deepEqual([rec.weight, rec.reps, rec.day], [100, 6, '2025-03-01']);

  // Running it again changes nothing, and the new tables enforce one running workout per user.
  migrate(all);
  assert.equal((await points(missing)).length, 3);
  await conn.query('INSERT INTO workouts (user_uuid, started_at) VALUES (UUID_TO_BIN(?), NOW())', [uuid]);
  await assert.rejects(conn.query('INSERT INTO workouts (user_uuid, started_at) VALUES (UUID_TO_BIN(?), NOW())', [uuid]), /Duplicate entry/);
  await conn.query('UPDATE workouts SET ended_at = NOW()');
  await conn.query('INSERT INTO workouts (user_uuid, started_at) VALUES (UUID_TO_BIN(?), NOW())', [uuid]);
});
