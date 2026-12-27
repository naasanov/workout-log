// The deterministic e2e seed matches the owner-shaped counts and is repeatable.
// Requires the test database (see scripts/testDb.js); skipped when unreachable.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const db = require('../scripts/testDb');
const { seedE2e, E2E_USER, E2E_EMPTY_USER, SEED_COUNTS } = require('../seeds/e2e');

test('seedE2e builds the owner-shaped dataset and an empty user', async (t) => {
  const available = await db.isDbReachable();
  if (!available) return t.skip('No reachable database (see scripts/testDb.js).');
  await db.setupTestDb();

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  try {
    const today = new Date(Date.UTC(2026, 5, 15));
    await seedE2e(conn, { today });
    const count = async (sql, ...params) => (await conn.query(sql, params))[0][0].n;

    assert.equal(await count('SELECT COUNT(*) n FROM sections'), SEED_COUNTS.sections);
    assert.equal(await count('SELECT COUNT(*) n FROM movements'), SEED_COUNTS.movements);
    assert.equal(await count('SELECT COUNT(*) n FROM variations'), SEED_COUNTS.variations);
    assert.ok((await count('SELECT COUNT(*) n FROM variation_history')) > SEED_COUNTS.variations);
    // The cached record on every variation is its heaviest history point, and the baseline is no PR.
    assert.equal(await count(
      `SELECT COUNT(*) n FROM variations v JOIN variation_history h ON h.history_id = v.record_history_id
       WHERE h.variation_id = v.variation_id AND h.weight = v.weight AND h.reps = v.reps
         AND h.weight = (SELECT MAX(weight) FROM variation_history WHERE variation_id = v.variation_id)`,
    ), SEED_COUNTS.variations);
    assert.equal(await count(
      `SELECT COUNT(*) n FROM variation_history h WHERE h.was_pr = 0
         AND h.history_id <> (SELECT MIN(history_id) FROM variation_history WHERE variation_id = h.variation_id)`,
    ), 0);
    assert.equal(await count('SELECT COUNT(*) n FROM body_weight'), SEED_COUNTS.weighIns);
    assert.equal(await count('SELECT COUNT(*) n FROM custom_foods'), SEED_COUNTS.customFoods);
    assert.equal(await count('SELECT COUNT(*) n FROM conversations'), SEED_COUNTS.conversations);
    assert.equal(await count('SELECT COUNT(*) n FROM nutrition_goals'), 1);

    const [[span]] = await conn.query(
      `SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') first, DATE_FORMAT(MAX(date), '%Y-%m-%d') last FROM body_weight`,
    );
    assert.equal(span.last, '2026-06-15');
    assert.equal(span.first, '2025-09-28');

    // The empty user owns nothing.
    assert.equal(await count('SELECT COUNT(*) n FROM sections WHERE user_uuid = UUID_TO_BIN(?)', E2E_EMPTY_USER.uuid), 0);
    assert.equal(await count('SELECT COUNT(*) n FROM users'), 2);
    assert.equal(await count('SELECT COUNT(*) n FROM users WHERE user_uuid = UUID_TO_BIN(?)', E2E_USER.uuid), 1);

    // Same anchor date, same rows.
    const [before] = await conn.query('SELECT weight FROM body_weight ORDER BY date, id');
    await seedE2e(conn, { today });
    const [after] = await conn.query('SELECT weight FROM body_weight ORDER BY date, id');
    assert.deepEqual(after, before);
  } finally {
    await db.resetDb();
    await conn.end();
    await db.closePool();
  }
});

test('seedE2e refuses a schema that is not a test schema', async () => {
  await assert.rejects(seedE2e({ config: { database: 'workout_log' } }), /_test/);
});
