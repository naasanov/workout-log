// Target weight, goal-reached state, celebration and summary for routes/bodyWeight.ts, against real MySQL.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

test('body weight target', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const router = db.requireTs('routes/bodyWeight.ts').default;
  const { server, baseUrl } = await db.startTestServer('/api/body-weight', router);
  const pool = db.getPool();

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = async (user, method, path, body) => {
    const res = await fetch(`${baseUrl}/api/body-weight${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...user.authHeader() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const weigh = (user, weight, date) => call(user, 'POST', '', { weight, date });
  const setUnit = (user, unit) =>
    pool.query('UPDATE users SET body_weight_unit = ? WHERE user_uuid = UUID_TO_BIN(?)', [unit, user.uuid]);

  await t.test('requires authentication', async () => {
    const res = await fetch(`${baseUrl}/api/body-weight/target`);
    assert.equal(res.status, 401);
  });

  await t.test('GET /target with nothing set', async () => {
    const user = await db.createTestUser();
    const { status, body } = await call(user, 'GET', '/target');
    assert.equal(status, 200);
    assert.equal(body.data.targetWeightLb, null);
    assert.equal(body.data.reached, false);
    assert.equal(body.data.celebrationPending, false);
    assert.equal(body.data.direction, null);
  });

  await t.test('set, change and clear a target in pounds', async () => {
    const user = await db.createTestUser();
    await weigh(user, 180, daysAgo(2));
    let r = await call(user, 'PUT', '/target', { weight: 170 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.targetWeightLb, 170);
    assert.equal(r.body.data.startWeightLb, 180);
    assert.equal(r.body.data.direction, 'lose');
    assert.equal(r.body.data.remainingLb, 10);
    assert.equal(r.body.data.reached, false);

    r = await call(user, 'PUT', '/target', { weight: 175.5 });
    assert.equal(r.body.data.targetWeightLb, 175.5);

    r = await call(user, 'DELETE', '/target');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.targetWeightLb, null);
    assert.equal(r.body.data.startWeightLb, null);
    r = await call(user, 'GET', '/target');
    assert.equal(r.body.data.targetWeightLb, null);
  });

  await t.test('input defaults to the body weight unit and accepts an explicit unit', async () => {
    const user = await db.createTestUser();
    await setUnit(user, 'kg');
    let r = await call(user, 'PUT', '/target', { weight: 70 });
    assert.equal(r.status, 200);
    assert.ok(Math.abs(r.body.data.targetWeightLb - 154.324) < 0.001);
    assert.equal(r.body.data.unit, 'kg');
    assert.equal(r.body.data.targetWeight, 70);

    r = await call(user, 'PUT', '/target', { weight: 160, unit: 'lb' });
    assert.equal(r.body.data.targetWeightLb, 160);
    assert.equal(r.body.data.targetWeight, 72.6);
  });

  await t.test('direction comes from the weight when the target was set', async () => {
    const user = await db.createTestUser();
    await weigh(user, 150, daysAgo(3));
    const r = await call(user, 'PUT', '/target', { weight: 160 });
    assert.equal(r.body.data.direction, 'gain');
    // Later weigh-ins past the target in the other direction do not flip it.
    await weigh(user, 140, daysAgo(0));
    const g = await call(user, 'GET', '/target');
    assert.equal(g.body.data.direction, 'gain');
    assert.equal(g.body.data.reached, false);
    assert.equal(g.body.data.remainingLb, 20);
  });

  await t.test('goal reached when losing: meeting and crossing the target', async () => {
    const user = await db.createTestUser();
    await weigh(user, 180, daysAgo(10));
    await call(user, 'PUT', '/target', { weight: 170 });
    await weigh(user, 171, daysAgo(5));
    assert.equal((await call(user, 'GET', '/target')).body.data.reached, false);
    await weigh(user, 170, daysAgo(3));
    let d = (await call(user, 'GET', '/target')).body.data;
    assert.equal(d.reached, true);
    assert.equal(d.remainingLb, 0);
    await weigh(user, 168, daysAgo(1));
    d = (await call(user, 'GET', '/target')).body.data;
    assert.equal(d.reached, true);
  });

  await t.test('goal reached when gaining', async () => {
    const user = await db.createTestUser();
    await weigh(user, 140, daysAgo(10));
    await call(user, 'PUT', '/target', { weight: 150 });
    await weigh(user, 149.9, daysAgo(2));
    assert.equal((await call(user, 'GET', '/target')).body.data.reached, false);
    await weigh(user, 151, daysAgo(0));
    assert.equal((await call(user, 'GET', '/target')).body.data.reached, true);
  });

  await t.test('no starting weight: the first weigh-in logged afterwards sets the direction', async () => {
    const user = await db.createTestUser();
    let r = await call(user, 'PUT', '/target', { weight: 160 });
    assert.equal(r.body.data.startWeightLb, null);
    assert.equal(r.body.data.direction, null);
    assert.equal(r.body.data.reached, false);

    await weigh(user, 170, daysAgo(4));
    r = await call(user, 'GET', '/target');
    assert.equal(r.body.data.direction, 'lose');
    assert.equal(r.body.data.reached, false);
    await weigh(user, 159, daysAgo(0));
    assert.equal((await call(user, 'GET', '/target')).body.data.reached, true);
  });

  await t.test('celebration is pending once, acknowledged across sessions, reset by a new target', async () => {
    const user = await db.createTestUser();
    await weigh(user, 180, daysAgo(10));
    await call(user, 'PUT', '/target', { weight: 170 });

    // Acknowledging before the goal is reached does not consume the celebration.
    let r = await call(user, 'POST', '/target/celebration');
    assert.equal(r.status, 200);
    await weigh(user, 169, daysAgo(0));
    r = await call(user, 'GET', '/target');
    assert.equal(r.body.data.celebrationPending, true);

    r = await call(user, 'POST', '/target/celebration');
    assert.equal(r.body.data.celebrationPending, false);
    assert.equal(r.body.data.reached, true);
    r = await call(user, 'POST', '/target/celebration');
    assert.equal(r.status, 200);
    assert.equal((await call(user, 'GET', '/target')).body.data.celebrationPending, false);

    // A new target (already reached from the latest weight) celebrates again.
    r = await call(user, 'PUT', '/target', { weight: 169 });
    assert.equal(r.body.data.startWeightLb, 169);
    assert.equal(r.body.data.direction, 'maintain');
    assert.equal(r.body.data.celebrationPending, true);
  });

  await t.test('acknowledging with no target is 404', async () => {
    const user = await db.createTestUser();
    const r = await call(user, 'POST', '/target/celebration');
    assert.equal(r.status, 404);
  });

  await t.test('targets and celebrations are per user', async () => {
    const a = await db.createTestUser();
    const b = await db.createTestUser();
    await weigh(a, 180, daysAgo(2));
    await call(a, 'PUT', '/target', { weight: 170 });
    const r = await call(b, 'GET', '/target');
    assert.equal(r.body.data.targetWeightLb, null);
    assert.equal((await call(b, 'POST', '/target/celebration')).status, 404);
    assert.equal((await call(a, 'GET', '/target')).body.data.targetWeightLb, 170);
  });

  await t.test('validation returns 400 with fieldErrors', async () => {
    const user = await db.createTestUser();
    for (const bad of [{}, { weight: 0 }, { weight: -5 }, { weight: '170' }, { weight: 5000 }, { weight: 160, unit: 'stone' }, { weight: 160, extra: 1 }]) {
      const r = await call(user, 'PUT', '/target', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(typeof r.body.message, 'string');
      assert.ok(Object.keys(r.body.fieldErrors).length > 0);
    }
    const r = await call(user, 'PUT', '/target', { weight: 0 });
    assert.ok('weight' in r.body.fieldErrors);
    await setUnit(user, 'kg');
    const kg = await call(user, 'PUT', '/target', { weight: 900 });
    assert.equal(kg.status, 400);
    assert.ok('weight' in kg.body.fieldErrors);
    const q = await call(user, 'GET', '/summary?range=2W');
    assert.equal(q.status, 400);
    assert.ok('range' in q.body.fieldErrors);
  });

  await t.test('summary: empty, one weigh-in, then change and rate from the second', async () => {
    const user = await db.createTestUser();
    let s = (await call(user, 'GET', '/summary')).body.data;
    assert.equal(s.entryCount, 0);
    assert.equal(s.currentLb, null);
    assert.equal(s.target, null);
    assert.equal(s.estimate, null);

    await weigh(user, 180, daysAgo(14));
    s = (await call(user, 'GET', '/summary?range=1M')).body.data;
    assert.equal(s.currentLb, 180);
    assert.equal(s.changeLb, null);
    assert.equal(s.weeklyRateLb, null);

    await weigh(user, 176, daysAgo(0));
    s = (await call(user, 'GET', '/summary?range=1M')).body.data;
    assert.equal(s.entryCount, 2);
    assert.equal(s.currentLb, 176);
    assert.ok(s.changeLb < 0);
    assert.ok(s.weeklyRateLb < 0);
  });

  await t.test('summary: unit conversion, estimate on pace, not on pace, reached', async () => {
    const user = await db.createTestUser();
    for (let i = 28; i >= 0; i -= 7) await weigh(user, 180 - (28 - i) * 0.25, daysAgo(i));
    await call(user, 'PUT', '/target', { weight: 170 });
    let s = (await call(user, 'GET', '/summary?range=3M')).body.data;
    assert.equal(s.estimate.status, 'onPace');
    assert.match(s.estimate.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(s.target.reached, false);

    await call(user, 'PUT', '/target', { weight: 190 });
    s = (await call(user, 'GET', '/summary?range=3M')).body.data;
    assert.equal(s.estimate.status, 'notOnPace');
    assert.equal(s.estimate.date, null);

    await call(user, 'PUT', '/target', { weight: 173 });
    s = (await call(user, 'GET', '/summary')).body.data;
    assert.equal(s.estimate.status, 'reached');

    await setUnit(user, 'kg');
    s = (await call(user, 'GET', '/summary')).body.data;
    assert.equal(s.unit, 'kg');
    assert.equal(s.current, Math.round(s.currentLb * 0.45359237 * 10) / 10);
  });

  await t.test('existing GET / response is unchanged by a target', async () => {
    const user = await db.createTestUser();
    await weigh(user, 150, '2024-01-01');
    await call(user, 'PUT', '/target', { weight: 140 });
    const r = await call(user, 'GET', '');
    assert.equal(r.body.data.length, 1);
    assert.deepEqual(Object.keys(r.body.data[0]).sort(), ['date', 'id', 'weight']);
  });
});
