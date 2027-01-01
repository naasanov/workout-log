// Real-database tests for scripts/maintenance.js: each job gets rows on both sides of its
// cutoff. Jobs take an explicit `now` so the assertions do not depend on the database clock.
// Run with: DB_NAME=workout_log_test_maint pnpm run test:file tests/maintenance.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const db = require('../scripts/testDb');

const NOW = '2026-12-13 12:00:00';
const NOW_DATE = new Date('2026-12-13T12:00:00.000Z');

function datetimeOffset(days, hours = 0) {
  const d = new Date(NOW_DATE.getTime() + days * 86_400_000 + hours * 3_600_000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

const IMAGE_PARTS = [
  { type: 'text', text: 'lunch' },
  { type: 'file', mediaType: 'image/jpeg', url: 'data:image/jpeg;base64,AAAA' },
];

test('maintenance jobs', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307 (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const jobs = require('../scripts/maintenance');

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => { await db.closePool(); });

  async function conversation(user, { archivedAt, expiresAt }) {
    const [res] = await pool.query(
      'INSERT INTO conversations (user_uuid, archived_at, expires_at) VALUES (UUID_TO_BIN(?), ?, ?)',
      [user.uuid, archivedAt, expiresAt],
    );
    return res.insertId;
  }
  async function message(user, conversationId, parts = [{ type: 'text', text: 'hi' }], createdAt = NOW) {
    const [res] = await pool.query(
      'INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts, created_at) VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?)',
      [user.uuid, conversationId, `m-${Math.random()}`, 'user', JSON.stringify(parts), createdAt],
    );
    return res.insertId;
  }
  async function resolution(user, conversationId) {
    await pool.query(
      `INSERT INTO proposal_resolutions (user_uuid, conversation_id, tool_call_id, kind, status)
       VALUES (UUID_TO_BIN(?), ?, ?, 'entry', 'confirmed')`,
      [user.uuid, conversationId, `call-${Math.random()}`],
    );
  }
  const count = async (sql, params = []) => Number((await pool.query(sql, params))[0][0].n);

  await t.test('deleteExpiredArchivedChats removes chats past their expiry with their messages and resolutions', async () => {
    const user = await db.createTestUser();
    const expired = await conversation(user, { archivedAt: datetimeOffset(-31), expiresAt: datetimeOffset(-1) });
    const notYet = await conversation(user, { archivedAt: datetimeOffset(-29), expiresAt: datetimeOffset(1) });
    const active = await conversation(user, { archivedAt: null, expiresAt: null });
    for (const id of [expired, notYet, active]) {
      await message(user, id);
      await resolution(user, id);
    }

    const result = await jobs.deleteExpiredArchivedChats(pool, NOW);
    assert.deepEqual(result, { conversations: 1, messages: 1, resolutions: 1 });

    const left = (await pool.query('SELECT id FROM conversations'))[0].map((r) => r.id).sort();
    assert.deepEqual(left, [notYet, active].sort());
    assert.equal(await count('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?', [expired]), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM proposal_resolutions WHERE conversation_id = ?', [expired]), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM chat_messages'), 2);
    assert.equal(await count('SELECT COUNT(*) AS n FROM proposal_resolutions'), 2);
  });

  await t.test('deleteExpiredArchivedChats falls back to archived_at plus 30 days when expires_at is NULL', async () => {
    const user = await db.createTestUser();
    const old = await conversation(user, { archivedAt: datetimeOffset(-31), expiresAt: null });
    const recent = await conversation(user, { archivedAt: datetimeOffset(-29), expiresAt: null });

    const result = await jobs.deleteExpiredArchivedChats(pool, NOW);
    assert.equal(result.conversations, 1);
    const left = (await pool.query('SELECT id FROM conversations'))[0].map((r) => r.id);
    assert.deepEqual(left, [recent]);
    assert.notEqual(old, recent);
  });

  await t.test('purgeExpiredTokens deletes only refresh tokens past expires_at', async () => {
    const user = await db.createTestUser();
    await pool.query(
      'INSERT INTO tokens (user_uuid, token, expires_at) VALUES (UUID_TO_BIN(?), ?, ?), (UUID_TO_BIN(?), ?, ?)',
      [user.uuid, 'expired-token', datetimeOffset(0, -1), user.uuid, 'live-token', datetimeOffset(0, 1)],
    );

    const result = await jobs.purgeExpiredTokens(pool, NOW);
    assert.deepEqual(result, { refreshTokens: 1 });
    const left = (await pool.query('SELECT token FROM tokens'))[0].map((r) => r.token);
    assert.deepEqual(left, ['live-token']);
  });

  await t.test('purgeExpiredSessions deletes only sessions past expires_at', async () => {
    const user = await db.createTestUser();
    await pool.query('DELETE FROM sessions');
    await pool.query(
      'INSERT INTO sessions (user_uuid, token_hash, expires_at) VALUES (UUID_TO_BIN(?), ?, ?), (UUID_TO_BIN(?), ?, ?)',
      [user.uuid, 'expired-hash', datetimeOffset(0, -1), user.uuid, 'live-hash', datetimeOffset(0, 1)],
    );

    const result = await jobs.purgeExpiredSessions(pool, NOW);
    assert.deepEqual(result, { sessions: 1 });
    const left = (await pool.query('SELECT token_hash FROM sessions'))[0].map((r) => r.token_hash);
    assert.deepEqual(left, ['live-hash']);
  });

  await t.test('purgeExpiredEmailTokens deletes only tokens past expires_at', async () => {
    const user = await db.createTestUser();
    await pool.query(
      `INSERT INTO email_tokens (user_uuid, kind, token_hash, expires_at) VALUES
       (UUID_TO_BIN(?), 'verify', 'expired-hash', ?), (UUID_TO_BIN(?), 'reset', 'live-hash', ?)`,
      [user.uuid, datetimeOffset(0, -1), user.uuid, datetimeOffset(0, 1)],
    );

    const result = await jobs.purgeExpiredEmailTokens(pool, NOW);
    assert.deepEqual(result, { emailTokens: 1 });
    const left = (await pool.query('SELECT token_hash FROM email_tokens'))[0].map((r) => r.token_hash);
    assert.deepEqual(left, ['live-hash']);
  });

  await t.test('redactChatImages redacts images in rows older than the cutoff and keeps recent ones', async () => {
    const user = await db.createTestUser();
    const id = await conversation(user, { archivedAt: null, expiresAt: null });
    const oldRow = await message(user, id, IMAGE_PARTS, datetimeOffset(0, -7));
    const newRow = await message(user, id, IMAGE_PARTS, datetimeOffset(0, -5));

    const result = await jobs.redactChatImages(pool, NOW_DATE);
    assert.equal(result.images.redacted, 1);

    const parts = async (rowId) => String((await pool.query('SELECT parts FROM chat_messages WHERE id = ?', [rowId]))[0][0].parts);
    assert.ok(!(await parts(oldRow)).includes('base64'));
    assert.ok((await parts(newRow)).includes('base64'));
  });

  await t.test('redactChatImages trims tool payloads older than 7 days only', async () => {
    const user = await db.createTestUser();
    const id = await conversation(user, { archivedAt: null, expiresAt: null });
    const toolParts = [{ type: 'tool-calculator', toolCallId: 'c1', state: 'output-available', input: { a: 1 }, output: { b: 2 } }];
    const oldRow = await message(user, id, toolParts, datetimeOffset(-8));
    const newRow = await message(user, id, toolParts, datetimeOffset(-6));

    const result = await jobs.redactChatImages(pool, NOW_DATE);
    assert.equal(result.toolPayloads.trimmed, 1);

    const parts = async (rowId) => String((await pool.query('SELECT parts FROM chat_messages WHERE id = ?', [rowId]))[0][0].parts);
    assert.ok(!(await parts(oldRow)).includes('"output"'));
    assert.ok((await parts(newRow)).includes('"output"'));
  });

  await t.test('runAll runs every job even when one fails, and reports the failure', async () => {
    const user = await db.createTestUser();
    await pool.query(
      'INSERT INTO tokens (user_uuid, token, expires_at) VALUES (UUID_TO_BIN(?), ?, ?)',
      [user.uuid, 'expired-token', datetimeOffset(-1)],
    );
    const brokenArchive = {
      query: (...args) => pool.query(...args),
      getConnection: async () => { throw new Error('boom'); },
    };

    const originalError = console.error;
    console.error = () => {};
    let outcomes;
    try {
      outcomes = await jobs.runAll(brokenArchive, NOW_DATE);
    } finally {
      console.error = originalError;
    }

    assert.deepEqual(outcomes.map((o) => [o.name, o.ok]), [
      ['deleteExpiredArchivedChats', false],
      ['purgeDeletedChats', false],
      ['purgeExpiredTokens', true],
      ['purgeExpiredSessions', true],
      ['purgeExpiredPendingGoogleSignups', true],
      ['purgeExpiredEmailTokens', true],
      ['redactChatImages', true],
      ['failStaleAssistantRuns', true],
      ['purgeSoftDeletedWorkouts', true],
      ['purgeSoftDeletedNutrition', true],
      ['autoFinishForgottenWorkouts', true],
      ['purgeOldApiRequestIds', true],
      ['purgeOldAppliedPlans', true],
    ]);
    assert.equal(outcomes[0].error.message, 'boom');
    assert.equal(await count('SELECT COUNT(*) AS n FROM tokens'), 0);
  });

  await t.test('the script exits 0 when every job succeeds', () => {
    const env = { ...process.env, DB_HOST: process.env.DB_HOST, DB_USERNAME: process.env.DB_USERNAME, DB_PASSWORD: process.env.DB_PASSWORD, DB_NAME: process.env.DB_NAME };
    delete env.JAWSDB_URL;
    const res = spawnSync('node', [path.join(__dirname, '..', 'scripts', 'maintenance.js')], { env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  });
});
