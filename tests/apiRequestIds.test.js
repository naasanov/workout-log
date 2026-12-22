// Public API request IDs, limited template keys and their app endpoint (task 5.3).
// Run with: DB_NAME=workout_log_test_api53 pnpm run test:file tests/apiRequestIds.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const BASE = '/api/v1';

async function req(baseUrl, method, path, { apiKey, token, body, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (apiKey) h['X-API-Key'] = apiKey;
  if (token) h.Cookie = `peak_session=${token}`;
  const res = await fetch(`${baseUrl}${BASE}${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

test('api request ids and template keys', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const apiV1 = db.requireTs('routes/apiV1.ts').default;
  const { server, baseUrl } = await db.startTestServer(BASE, apiV1);
  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => { await db.stopTestServer(server); await db.closePool(); });

  async function fullKey(user) {
    const { body } = await req(baseUrl, 'POST', '/keys', { token: user.token, body: { label: 'full' } });
    return body.data.key;
  }
  const countWorkouts = async (user) => (await pool.query('SELECT COUNT(*) AS n FROM sections WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]))[0][0].n;

  await t.test('a repeated Idempotency-Key returns the stored response without writing again', async () => {
    const user = await db.createTestUser();
    const apiKey = await fullKey(user);
    const first = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Legs' }, headers: { 'Idempotency-Key': 'abc-1' } });
    assert.equal(first.status, 201);
    const again = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Legs' }, headers: { 'Idempotency-Key': 'abc-1' } });
    assert.equal(again.status, 201);
    assert.deepEqual(again.body, first.body);
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    assert.equal(await countWorkouts(user), 1);
  });

  await t.test('the ID also works as body requestId, and a different ID writes again', async () => {
    const user = await db.createTestUser();
    const apiKey = await fullKey(user);
    const a = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Back', requestId: 'r-1' } });
    const b = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Back', requestId: 'r-1' } });
    const c = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Back', requestId: 'r-2' } });
    assert.equal(a.status, 201);
    assert.deepEqual(b.body, a.body);
    assert.notDeepEqual(c.body, a.body);
    assert.equal(await countWorkouts(user), 2);
  });

  await t.test('existing writes still work with no request ID', async () => {
    const user = await db.createTestUser();
    const apiKey = await fullKey(user);
    assert.equal((await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'A' } })).status, 201);
    assert.equal((await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'A' } })).status, 201);
    assert.equal(await countWorkouts(user), 2);
  });

  await t.test('request IDs are per user, and reuse on another route is a 422', async () => {
    const userA = await db.createTestUser();
    const userB = await db.createTestUser();
    const keyA = await fullKey(userA);
    const keyB = await fullKey(userB);
    const h = { 'Idempotency-Key': 'shared' };
    const a = await req(baseUrl, 'POST', '/workouts', { apiKey: keyA, body: { name: 'A' }, headers: h });
    const b = await req(baseUrl, 'POST', '/workouts', { apiKey: keyB, body: { name: 'B' }, headers: h });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.data.id, b.body.data.id);
    const wrong = await req(baseUrl, 'DELETE', `/workouts/${a.body.data.id}`, { apiKey: keyA, headers: h });
    assert.equal(wrong.status, 422);
    assert.ok(wrong.body.fieldErrors.requestId);
  });

  await t.test('a failed call frees its ID so a corrected retry runs', async () => {
    const user = await db.createTestUser();
    const apiKey = await fullKey(user);
    const bad = await req(baseUrl, 'POST', '/workouts', { apiKey, body: {}, headers: { 'Idempotency-Key': 'retry-1' } });
    assert.equal(bad.status, 400);
    const ok = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'Fixed' }, headers: { 'Idempotency-Key': 'retry-1' } });
    assert.equal(ok.status, 201);
  });

  await t.test('a malformed request ID is a 400 with fieldErrors', async () => {
    const user = await db.createTestUser();
    const apiKey = await fullKey(user);
    const r = await req(baseUrl, 'POST', '/workouts', { apiKey, body: { name: 'A', requestId: 'has space' } });
    assert.equal(r.status, 400);
    assert.ok(r.body.fieldErrors.requestId);
  });

  await t.test('maintenance purges request IDs past the retention window only', async () => {
    const user = await db.createTestUser();
    await pool.query(
      `INSERT INTO api_request_ids (user_uuid, request_id, method, path, state, status_code, response_body, created_at)
       VALUES (UUID_TO_BIN(?), 'old', 'POST', '/x', 'done', 201, '{}', DATE_SUB(NOW(), INTERVAL 8 DAY)),
              (UUID_TO_BIN(?), 'new', 'POST', '/x', 'done', 201, '{}', NOW())`,
      [user.uuid, user.uuid],
    );
    const { purgeOldApiRequestIds } = require('../scripts/maintenance');
    const out = await purgeOldApiRequestIds(pool);
    assert.equal(out.apiRequestIds, 1);
    const [rows] = await pool.query('SELECT request_id FROM api_request_ids');
    assert.deepEqual(rows.map((r) => r.request_id), ['new']);
  });

  // ── template keys ───────────────────────────────────────────────────────

  await t.test('POST /keys/template needs a session, validates the template, and creates a scoped key', async () => {
    const user = await db.createTestUser();
    assert.equal((await req(baseUrl, 'POST', '/keys/template', { body: { template: 'log_food' } })).status, 401);
    const bad = await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'nope' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fieldErrors.template);

    const made = await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_food' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.data.label, 'Log food shortcut');
    assert.equal(made.body.data.scope, 'log_food');
    assert.equal(made.body.data.existed, false);

    const list = await req(baseUrl, 'GET', '/keys', { token: user.token });
    assert.deepEqual(list.body.data.map((k) => [k.label, k.scope]), [['Log food shortcut', 'log_food']]);
    assert.equal(list.body.data[0].key, undefined);
  });

  await t.test('asking again keeps one row, re-issues the secret and revokes the old one', async () => {
    const user = await db.createTestUser();
    const first = (await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_weight' } })).body.data;
    const second = await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_weight' } });
    assert.equal(second.status, 200);
    assert.equal(second.body.data.existed, true);
    assert.equal(second.body.data.id, first.id);
    assert.notEqual(second.body.data.key, first.key);
    const list = await req(baseUrl, 'GET', '/keys', { token: user.token });
    assert.equal(list.body.data.length, 1);
    assert.equal((await req(baseUrl, 'GET', '/body-weight', { apiKey: first.key })).status, 401);
    // a different template or another user gets its own key
    const food = await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_food' } });
    assert.equal(food.status, 201);
    const other = await db.createTestUser();
    assert.equal((await req(baseUrl, 'POST', '/keys/template', { token: other.token, body: { template: 'log_weight' } })).status, 201);
  });

  await t.test('a limited key may call only its endpoint; everything else is a 403', async () => {
    const user = await db.createTestUser();
    const weightKey = (await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_weight' } })).body.data.key;
    const foodKey = (await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_food' } })).body.data.key;

    for (const [method, path] of [['GET', '/workouts'], ['POST', '/workouts'], ['GET', '/body-weight'], ['GET', '/nutrition/totals'], ['POST', '/nutrition/entry']]) {
      const r = await req(baseUrl, method, path, { apiKey: weightKey, body: method === 'POST' ? { name: 'x' } : undefined });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.match(r.body.message, /limited to logging weight/);
    }
    for (const [method, path] of [['GET', '/summary'], ['POST', '/body-weight'], ['GET', '/body-weight']]) {
      const r = await req(baseUrl, method, path, { apiKey: foodKey, body: method === 'POST' ? { weight: 150 } : undefined });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.match(r.body.message, /limited to logging food/);
    }
    // its own endpoint is reachable (the request ID is required, so a missing one is a 400, not a 403)
    const own = await req(baseUrl, 'POST', '/body-weight', { apiKey: weightKey, body: { weight: 150 } });
    assert.equal(own.status, 400);
    assert.ok(own.body.fieldErrors.requestId);
    // a full key is unaffected
    const full = await fullKey(user);
    assert.equal((await req(baseUrl, 'GET', '/workouts', { apiKey: full })).status, 200);
  });

  await t.test('revoking a template key works and stops its secret', async () => {
    const user = await db.createTestUser();
    const made = (await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_weight' } })).body.data;
    assert.equal((await req(baseUrl, 'DELETE', `/keys/${made.id}`, { token: user.token })).status, 200);
    assert.equal((await req(baseUrl, 'GET', '/body-weight', { apiKey: made.key })).status, 401);
    const again = await req(baseUrl, 'POST', '/keys/template', { token: user.token, body: { template: 'log_weight' } });
    assert.equal(again.status, 201);
  });
});
