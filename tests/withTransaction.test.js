// Ambient transactions: pool queries and nested withTransaction calls join the open one, against real MySQL.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

test('withTransaction', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const withTransaction = db.requireTs('utils/withTransaction.ts').default;
  const pool = db.requireTs('database.ts').default;
  let user;

  t.beforeEach(async () => {
    await db.resetDb();
    user = await db.createTestUser();
  });
  t.after(async () => { await db.closePool(); });

  const add = (conn, weight) =>
    conn.query('INSERT INTO body_weight (user_uuid, weight, date) VALUES (UUID_TO_BIN(?), ?, NOW())', [user.uuid, weight]);
  const weights = async () => {
    const [rows] = await pool.query('SELECT weight FROM body_weight WHERE user_uuid = UUID_TO_BIN(?) ORDER BY id', [user.uuid]);
    return rows.map((r) => Number(r.weight));
  };

  await t.test('pool queries inside the callback see and share the transaction', async () => {
    await assert.rejects(withTransaction(async (conn) => {
      await add(conn, 150);
      await add(pool, 151);
      assert.deepEqual(await weights(), [150, 151]);
      throw new Error('stop');
    }), /stop/);
    assert.deepEqual(await weights(), []);
  });

  await t.test('a nested call commits only with the outer one', async () => {
    await assert.rejects(withTransaction(async () => {
      await withTransaction((conn) => add(conn, 150));
      throw new Error('stop');
    }), /stop/);
    assert.deepEqual(await weights(), []);
  });

  await t.test('a caught nested failure undoes only its own writes', async () => {
    await withTransaction(async (conn) => {
      await add(conn, 150);
      await withTransaction(async (inner) => {
        await add(inner, 151);
        throw new Error('inner');
      }).catch(() => {});
      await withTransaction((inner) => add(inner, 152));
    });
    assert.deepEqual(await weights(), [150, 152]);
  });

  await t.test('work left running after the end uses the pool', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let late;
    await withTransaction(async () => {
      late = gate.then(() => add(pool, 153));
    });
    release();
    await late;
    assert.deepEqual(await weights(), [153]);
  });

  await t.test('concurrent transactions stay separate', async () => {
    const results = await Promise.allSettled([
      withTransaction(async () => { await add(pool, 160); throw new Error('stop'); }),
      withTransaction(async () => { await add(pool, 161); }),
    ]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled']);
    assert.deepEqual(await weights(), [161]);
  });
});
