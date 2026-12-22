// Public API body weight and nutrition reads (task 5.3).
// Run with: DB_NAME=workout_log_test_api53 pnpm run test:file tests/apiBodyWeightNutrition.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const BASE = '/api/v1';
let counter = 0;

async function req(baseUrl, method, path, { apiKey, token, body, query, id = true } = {}) {
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['X-API-Key'] = apiKey;
  if (token) headers.Cookie = `peak_session=${token}`;
  if (id && method !== 'GET') headers['Idempotency-Key'] = `k-${Date.now()}-${++counter}`;
  const res = await fetch(`${baseUrl}${BASE}${path}${qs}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}

const isoDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test('api body weight and nutrition reads', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const apiV1 = db.requireTs('routes/apiV1.ts').default;
  const nutritionStore = db.requireTs('services/nutrition/store.ts');
  const { server, baseUrl } = await db.startTestServer(BASE, apiV1);
  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => { await db.stopTestServer(server); await db.closePool(); });

  async function keyFor(user) {
    const { body } = await req(baseUrl, 'POST', '/keys', { token: user.token, body: { label: 'k' }, id: false });
    return body.data.key;
  }
  const weighIns = async (apiKey, query) => (await req(baseUrl, 'GET', '/body-weight', { apiKey, query })).body.data;

  async function food(user, localDate, name, calories, protein = 10) {
    return nutritionStore.createEntry(user.uuid, {
      localDate, meal: 'lunch', name, source: 'manual',
      ingredients: [{ name, source: 'manual', grams: 100, calories, protein_g: protein, carbs_g: 20, fat_g: 5 }],
    });
  }

  // ── body weight ─────────────────────────────────────────────────────────

  await t.test('a weigh-in needs a request ID and is idempotent', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    const missing = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170 }, id: false });
    assert.equal(missing.status, 400);
    assert.ok(missing.body.fieldErrors.requestId);

    const send = () => fetch(`${baseUrl}${BASE}/body-weight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey, 'Idempotency-Key': 'weigh-1' },
      body: JSON.stringify({ weight: 170, mode: 'add' }),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const a = await send();
    const b = await send();
    assert.equal(a.status, 201);
    assert.deepEqual(b, a);
    assert.equal((await weighIns(apiKey)).length, 1);
  });

  await t.test('weight is read in the body weight unit by default and an explicit unit overrides it', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    const lb = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170, date: isoDay(-3) } });
    assert.equal(lb.status, 201);
    assert.equal(lb.body.data.unit, 'lb');
    assert.equal(lb.body.data.date, isoDay(-3));
    const kg = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 77, unit: 'kg', date: isoDay(-2) } });
    assert.equal(kg.status, 201);
    assert.equal(kg.body.data.unit, 'kg');
    const [row] = (await pool.query('SELECT weight FROM body_weight WHERE id = ?', [kg.body.data.id]))[0];
    assert.ok(Math.abs(row.weight - 169.755) < 0.01);

    await pool.query("UPDATE users SET body_weight_unit = 'kg' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const list = await req(baseUrl, 'GET', '/body-weight', { apiKey });
    assert.equal(list.body.unit, 'kg');
    assert.deepEqual(list.body.data.map((r) => r.date), [isoDay(-3), isoDay(-2)]);
    assert.equal(list.body.data[1].weight, 77);
    const inLb = await req(baseUrl, 'GET', '/body-weight', { apiKey, query: { unit: 'lb' } });
    assert.equal(inLb.body.data[0].weight, 170);
  });

  await t.test('the date defaults to the user\'s local today', async () => {
    const user = await db.createTestUser();
    await pool.query("UPDATE users SET time_zone = 'Pacific/Auckland' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const apiKey = await keyFor(user);
    const { localNowIn } = db.requireTs('services/time/userToday.ts');
    const r = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 150 } });
    assert.equal(r.body.data.date, localNowIn('Pacific/Auckland').date);
    assert.equal((await weighIns(apiKey))[0].date, localNowIn('Pacific/Auckland').date);
  });

  await t.test('same day: replace is the default, add keeps both', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    const day = isoDay(-1);
    await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170, date: day } });
    const replaced = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 171, date: day } });
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.data.replaced, 1);
    let rows = await weighIns(apiKey);
    assert.deepEqual(rows.map((r) => r.weight), [171]);

    const added = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 172, date: day, mode: 'add' } });
    assert.equal(added.status, 201);
    rows = await weighIns(apiKey);
    assert.deepEqual(rows.map((r) => r.weight).sort(), [171, 172]);

    const other = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 169, date: isoDay(-2) } });
    assert.equal(other.body.data.replaced, 0);
    assert.equal((await weighIns(apiKey)).length, 3);
  });

  await t.test('hard stops are 400 with fieldErrors', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    for (const [body, field] of [
      [{ weight: 0 }, 'weight'], [{ weight: -5 }, 'weight'], [{ weight: '170' }, 'weight'],
      [{ weight: 170, date: isoDay(2) }, 'date'], [{ weight: 170, date: '2026-13-40' }, 'date'],
      [{ weight: 170, mode: 'both' }, 'mode'], [{ weight: 170, unit: 'stone' }, 'unit'], [{ weight: 2000 }, 'weight'],
    ]) {
      const r = await req(baseUrl, 'POST', '/body-weight', { apiKey, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.ok(r.body.fieldErrors[field], JSON.stringify(body));
    }
    assert.equal((await weighIns(apiKey)).length, 0);
  });

  await t.test('an implausible weight or date is a 422 and nothing is saved', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    // With no history only the hard stops apply.
    assert.equal((await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170, date: isoDay(-10) } })).status, 201);

    const big = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 400 } });
    assert.equal(big.status, 422);
    assert.match(big.body.message, /more than double your latest weigh-in/);
    assert.ok(big.body.fieldErrors.weight);
    const small = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 80 } });
    assert.equal(small.status, 422);
    assert.match(small.body.message, /less than half/);
    const kgTypo = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 77, unit: 'lb' } });
    assert.equal(kgTypo.status, 422);
    const old = await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170, date: '1990-01-01' } });
    assert.equal(old.status, 422);
    assert.ok(old.body.fieldErrors.date);
    assert.equal((await weighIns(apiKey)).length, 1);

    // exactly double and exactly half are allowed
    assert.equal((await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 340, date: isoDay(-1) } })).status, 201);
  });

  await t.test('a 422 frees the request ID for a corrected retry', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: 170, date: isoDay(-5) } });
    const post = (weight) => fetch(`${baseUrl}${BASE}/body-weight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey, 'Idempotency-Key': 'typo-fix' },
      body: JSON.stringify({ weight }),
    });
    assert.equal((await post(400)).status, 422);
    assert.equal((await post(171)).status, 201);
  });

  await t.test('GET filters by from and to (inclusive, local days) and validates them', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    for (const [i, w] of [[-4, 170], [-3, 171], [-2, 172], [-1, 173]]) {
      await req(baseUrl, 'POST', '/body-weight', { apiKey, body: { weight: w, date: isoDay(i) } });
    }
    const rows = await weighIns(apiKey, { from: isoDay(-3), to: isoDay(-2) });
    assert.deepEqual(rows.map((r) => r.weight), [171, 172]);
    assert.equal((await weighIns(apiKey, { from: isoDay(-1) })).length, 1);
    const bad = await req(baseUrl, 'GET', '/body-weight', { apiKey, query: { from: 'yesterday' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fieldErrors.from);
  });

  await t.test('weigh-ins are scoped to the key\'s user', async () => {
    const userA = await db.createTestUser();
    const userB = await db.createTestUser();
    const keyA = await keyFor(userA);
    const keyB = await keyFor(userB);
    await req(baseUrl, 'POST', '/body-weight', { apiKey: keyA, body: { weight: 170 } });
    assert.deepEqual(await weighIns(keyB), []);
    // B's first weigh-in ignores A's history for plausibility
    assert.equal((await req(baseUrl, 'POST', '/body-weight', { apiKey: keyB, body: { weight: 60, unit: 'kg' } })).status, 201);
    assert.equal((await weighIns(keyA)).length, 1);
  });

  // ── nutrition reads ─────────────────────────────────────────────────────

  await t.test('GET /nutrition/entries returns a day or a range, scoped to the user', async () => {
    const userA = await db.createTestUser();
    const userB = await db.createTestUser();
    const keyA = await keyFor(userA);
    const keyB = await keyFor(userB);
    await food(userA, '2026-12-01', 'Oats', 300);
    await food(userA, '2026-12-01', 'Eggs', 200);
    await food(userA, '2026-12-03', 'Rice', 400);
    await food(userB, '2026-12-01', 'Secret', 999);

    const one = await req(baseUrl, 'GET', '/nutrition/entries', { apiKey: keyA, query: { date: '2026-12-01' } });
    assert.equal(one.status, 200);
    assert.equal(one.body.data.length, 1);
    assert.deepEqual(one.body.data[0].entries.map((e) => e.name).sort(), ['Eggs', 'Oats']);
    assert.equal(one.body.data[0].totals.calories, 500);

    const range = await req(baseUrl, 'GET', '/nutrition/entries', { apiKey: keyA, query: { from: '2026-12-01', to: '2026-12-03' } });
    assert.deepEqual(range.body.data.map((d) => [d.date, d.entries.length]), [['2026-12-01', 2], ['2026-12-02', 0], ['2026-12-03', 1]]);

    const other = await req(baseUrl, 'GET', '/nutrition/entries', { apiKey: keyB, query: { date: '2026-12-01' } });
    assert.deepEqual(other.body.data[0].entries.map((e) => e.name), ['Secret']);
  });

  await t.test('GET /nutrition/entries validates its query', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    for (const query of [{}, { from: '2026-12-01' }, { date: '2026-12-01', from: '2026-12-01', to: '2026-12-02' }, { date: 'x' },
      { from: '2026-12-05', to: '2026-12-01' }, { from: '2026-01-01', to: '2026-12-01' }]) {
      const r = await req(baseUrl, 'GET', '/nutrition/entries', { apiKey, query });
      assert.equal(r.status, 400, JSON.stringify(query));
      assert.ok(Object.keys(r.body.fieldErrors).length > 0);
    }
  });

  await t.test('GET /nutrition/totals returns calories and macros per day with zero days filled', async () => {
    const userA = await db.createTestUser();
    const userB = await db.createTestUser();
    const keyA = await keyFor(userA);
    await food(userA, '2026-12-01', 'Oats', 300, 12);
    await food(userA, '2026-12-01', 'Eggs', 200, 18);
    await food(userA, '2026-12-03', 'Rice', 400, 8);
    await food(userB, '2026-12-02', 'Secret', 999);

    const r = await req(baseUrl, 'GET', '/nutrition/totals', { apiKey: keyA, query: { from: '2026-12-01', to: '2026-12-03' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.map((d) => [d.date, d.calories, d.protein_g, d.entryCount]), [
      ['2026-12-01', 500, 30, 2], ['2026-12-02', 0, 0, 0], ['2026-12-03', 400, 8, 1],
    ]);
    assert.equal(r.body.data[0].carbs_g, 40);
    assert.equal((await req(baseUrl, 'GET', '/nutrition/totals', { apiKey: keyA })).status, 400);
  });
});
