// Owner-only /api/admin endpoints (tasks 6.1 to 6.3): usage report in the owner's local days,
// billed-over-estimate apportioning, running cost, user list and tool usage.
//
// Run with: DB_NAME=workout_log_test_admin6 pnpm run test:file tests/adminUsage.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

process.env.PEAK_FAKE_EXTERNALS = '1';
delete process.env.JAWSDB_URL;

async function request(baseUrl, user, method, path, body) {
  const res = await fetch(`${baseUrl}/api/admin${path}`, {
    method,
    headers: { ...(user ? user.authHeader() : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} should be near ${b}`);

async function seedUsage(pool, uuid, createdAt, costUsd, feature = null) {
  await pool.query(
    `INSERT INTO ai_usage (created_at, user_uuid, model, input_tokens, output_tokens, total_tokens, cost_usd, feature)
     VALUES (?, IF(? IS NULL, NULL, UUID_TO_BIN(?)), 'gpt-5.5', 100, 50, 150, ?, ?)`,
    [createdAt, uuid, uuid, costUsd, feature],
  );
}

test('admin routes', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }
  await db.setupTestDb();
  const router = db.requireTs('routes/admin.ts').default;
  const fakes = db.requireTs('services/external/fakes/index.ts');
  const pool = db.getPool();
  const { server, baseUrl } = await db.startTestServer('/api/admin', router);
  const originalOwner = process.env.OWNER_EMAIL;
  const originalCosts = fakes.fakeExternals.openaiCosts.getActualCostReport;

  let owner;
  let billed = null;
  t.beforeEach(async () => {
    await db.resetDb();
    fakes.resetFakeHeroku();
    delete process.env.DB_SIZE_LIMIT_MB;
    owner = await db.createTestUser({ email: 'owner@example.com' });
    process.env.OWNER_EMAIL = owner.email;
    await pool.query('UPDATE users SET time_zone = ? WHERE email = ?', ['America/New_York', owner.email]);
    billed = null;
    fakes.fakeExternals.openaiCosts.getActualCostReport = async () =>
      billed ? { status: 'ok', totalUsd: Object.values(billed).reduce((a, b) => a + b, 0), daily: Object.entries(billed).map(([date, costUsd]) => ({ date, costUsd })) } : null;
  });

  t.after(async () => {
    fakes.fakeExternals.openaiCosts.getActualCostReport = originalCosts;
    if (originalOwner === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = originalOwner;
    await db.stopTestServer(server);
    await db.closePool();
  });

  await t.test('a signed-in non-owner gets 404 from every endpoint, even with a malformed request', async () => {
    const other = await db.createTestUser();
    const calls = [
      ['GET', '/usage'], ['GET', '/usage?from=nope'], ['GET', '/running-cost'], ['GET', '/users'],
      ['GET', '/tool-usage'], ['PATCH', `/users/${other.uuid}/flags`, { flag: 'bad' }],
      ['PATCH', `/users/${other.uuid}/exclude-from-stats`, {}],
    ];
    for (const [method, path, body] of calls) {
      const res = await request(baseUrl, other, method, path, body);
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.deepEqual(res.body, { message: 'Not found' });
    }
    assert.equal((await request(baseUrl, null, 'GET', '/usage')).status, 401);
  });

  await t.test('days are the owner local days: a row near local midnight lands on the right side', async () => {
    const user = await db.createTestUser();
    // New York is UTC-5 in January: 04:30Z is 23:30 on Jan 10, 05:30Z is 00:30 on Jan 11.
    await seedUsage(pool, user.uuid, '2026-01-11 04:30:00', 0.1);
    await seedUsage(pool, user.uuid, '2026-01-11 05:30:00', 0.2);

    const first = await request(baseUrl, owner, 'GET', '/usage?from=2026-01-10&to=2026-01-10');
    assert.equal(first.status, 200);
    assert.equal(first.body.data.range.timeZone, 'America/New_York');
    near(ai(first).totalUsd, 0.1);
    const second = await request(baseUrl, owner, 'GET', '/usage?from=2026-01-11&to=2026-01-11');
    near(ai(second).totalUsd, 0.2);
    assert.equal(ai(second).daily.length, 1);
    assert.equal(ai(second).daily[0].estimated, true);
    assert.equal(ai(second).billedAvailable, false);
  });

  await t.test('billed cost replaces the estimate and a UTC day bill splits across local days by usage', async () => {
    const a = await db.createTestUser();
    const b = await db.createTestUser();
    // UTC day Jan 12: 02:00Z is local Jan 11 21:00, 10:00Z is local Jan 12 05:00.
    await seedUsage(pool, a.uuid, '2026-01-12 02:00:00', 0.1);
    await seedUsage(pool, b.uuid, '2026-01-12 10:00:00', 0.3);
    // UTC day Jan 13 is not billed yet, so it stays an estimate.
    await seedUsage(pool, b.uuid, '2026-01-13 15:00:00', 0.05);
    billed = { '2026-01-12': 2.0 };

    const res = await request(baseUrl, owner, 'GET', '/usage?from=2026-01-11&to=2026-01-13');
    const report = ai(res);
    const day = (d) => report.daily.find((x) => x.day === d);
    near(day('2026-01-11').costUsd, 0.5);
    near(day('2026-01-12').costUsd, 1.5);
    near(day('2026-01-13').costUsd, 0.05);
    assert.equal(day('2026-01-11').estimated, false);
    assert.equal(day('2026-01-13').estimated, true);
    assert.equal(report.estimatedDayCount, 1);
    assert.equal(report.billedAvailable, true);
    assert.equal(report.drift, true);
    assert.equal(day('2026-01-12').drift, true);
    assert.equal(day('2026-01-13').drift, false);
    near(report.byUser.find((u) => u.userUuid === a.uuid).costUsd, 0.5);
    near(report.byUser.find((u) => u.userUuid === b.uuid).costUsd, 1.55);
    assert.equal(report.byUser[0].userUuid, b.uuid, 'ranked by spend');
    near(report.totalUsd, 2.05);
  });

  await t.test('no drift flag when estimate and bill agree within 10 percent', async () => {
    const a = await db.createTestUser();
    await seedUsage(pool, a.uuid, '2026-01-12 15:00:00', 0.4);
    billed = { '2026-01-12': 0.42 };
    const report = ai(await request(baseUrl, owner, 'GET', '/usage?from=2026-01-12&to=2026-01-12'));
    near(report.totalUsd, 0.42);
    assert.equal(report.drift, false);
  });

  await t.test('spend with no user and billed days without usage are Unattributed', async () => {
    const a = await db.createTestUser();
    await seedUsage(pool, a.uuid, '2026-01-12 15:00:00', 0.1);
    await seedUsage(pool, null, '2026-01-12 16:00:00', 0.3, 'chat:other');
    billed = { '2026-01-12': 0.8, '2026-01-14': 0.5 };
    const report = ai(await request(baseUrl, owner, 'GET', '/usage?from=2026-01-12&to=2026-01-14'));
    near(report.unattributed.costUsd, 0.6 + 0.5);
    near(report.byUser.find((u) => u.userUuid === a.uuid).costUsd, 0.2);
    assert.equal(report.byUser.length, 1);
    near(report.daily.find((d) => d.day === '2026-01-12').unattributedCostUsd, 0.6);
    near(report.daily.find((d) => d.day === '2026-01-14').unattributedCostUsd, 0.5);
    near(report.totalUsd, 1.3);
  });

  await t.test('excluded users are left out of cost per active user and shown separately', async () => {
    const a = await db.createTestUser();
    const x = await db.createTestUser();
    await seedUsage(pool, a.uuid, '2026-01-12 15:00:00', 0.2);
    await seedUsage(pool, x.uuid, '2026-01-12 16:00:00', 0.5);
    await seedUsage(pool, null, '2026-01-12 17:00:00', 0.1);
    const toggle = await request(baseUrl, owner, 'PATCH', `/users/${x.uuid}/exclude-from-stats`, { excluded: true });
    assert.equal(toggle.status, 200);

    fakes.setFakeHerokuSnapshot({ plans: [{ kind: 'dyno', name: 'web', quantity: 1, monthlyUsd: 31 }] });
    const data = (await request(baseUrl, owner, 'GET', '/usage?from=2026-01-12&to=2026-01-12')).body.data;
    assert.equal(data.ai.activeUsers, 1);
    assert.deepEqual(data.ai.byUser.map((u) => u.userUuid), [a.uuid]);
    near(data.ai.excluded.costUsd, 0.5);
    assert.deepEqual(data.ai.excluded.users.map((u) => u.userUuid), [x.uuid]);
    near(data.ai.totalUsd, 0.8);
    near(data.runningCost.totalUsd, 1);
    near(data.headline.totalCostUsd, 1.8);
    // (1.8 total - 0.5 excluded - 0.1 unattributed) over one active user.
    near(data.headline.costPerActiveUserUsd, 1.2);
  });

  await t.test('cost per active user is null with no active users', async () => {
    const data = (await request(baseUrl, owner, 'GET', '/usage?range=last7')).body.data;
    assert.equal(data.headline.costPerActiveUserUsd, null);
    assert.equal(data.ai.daily.length, 7);
  });

  await t.test('cost breaks down by feature, with untagged rows named', async () => {
    const a = await db.createTestUser();
    await seedUsage(pool, a.uuid, '2026-01-12 15:00:00', 0.1, 'chat:nutrition');
    await seedUsage(pool, a.uuid, '2026-01-12 15:01:00', 0.2, 'quick_add');
    await seedUsage(pool, a.uuid, '2026-01-12 15:02:00', 0.05, 'chat:nutrition');
    await seedUsage(pool, a.uuid, '2026-01-12 15:03:00', 0.01);
    const features = ai(await request(baseUrl, owner, 'GET', '/usage?from=2026-01-12&to=2026-01-12')).byFeature;
    assert.deepEqual(features.map((f) => f.feature), ['quick_add', 'chat:nutrition', 'untagged']);
    near(features[1].costUsd, 0.15);
    assert.equal(features[1].requests, 2);
  });

  await t.test('GET /api/usage reports the same breakdown by feature for the owner and for users', async () => {
    const usageRouter = db.requireTs('routes/usage.ts').default;
    const { server: s2, baseUrl: base2 } = await db.startTestServer('/api/usage', usageRouter);
    try {
      const a = await db.createTestUser();
      await seedUsage(pool, a.uuid, '2026-01-12 15:00:00', 0.1, 'chat:home');
      const res = await fetch(`${base2}/api/usage?from=2026-01-12&to=2026-01-12`, { headers: a.authHeader() });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.data.byFeature[0].feature, 'chat:home');
      assert.equal(body.data.totals.turns, 1);
    } finally {
      await db.stopTestServer(s2);
    }
  });

  await t.test('Heroku cost is a prorated plan estimate until an invoice covers the month', async () => {
    fakes.setFakeHerokuSnapshot({
      plans: [
        { kind: 'dyno', name: 'web (standard-1x)', quantity: 1, monthlyUsd: 25 },
        { kind: 'addon', name: 'jawsdb:kitefin', quantity: 1, monthlyUsd: 10 },
      ],
      invoices: [],
    });
    let { runningCost } = (await request(baseUrl, owner, 'GET', '/running-cost?from=2026-01-01&to=2026-01-02')).body.data;
    assert.equal(runningCost.status, 'ok');
    near(runningCost.daily[0].costUsd, 35 / 31);
    assert.equal(runningCost.daily[0].estimated, true);
    near(runningCost.totalUsd, 70 / 31);

    fakes.setFakeHerokuSnapshot({ invoices: [{ periodStart: '2026-01-01', periodEnd: '2026-02-01', totalUsd: 62 }] });
    const res = await request(baseUrl, owner, 'GET', '/running-cost?from=2026-01-30&to=2026-02-01');
    runningCost = res.body.data.runningCost;
    near(runningCost.daily[0].costUsd, 2);
    assert.equal(runningCost.daily[0].estimated, false);
    assert.equal(runningCost.daily[2].estimated, true, 'February has no invoice yet');
    near(runningCost.daily[2].costUsd, 35 / 28);
  });

  await t.test('Heroku is off or unavailable without breaking the report; database size reports the limit', async () => {
    fakes.setFakeHerokuSnapshot(null);
    let data = (await request(baseUrl, owner, 'GET', '/usage?range=last7')).body.data;
    assert.equal(data.runningCost.status, 'off');
    assert.equal(data.database.limitMb, null);
    assert.equal(data.database.usedFraction, null);
    assert.ok(data.database.sizeMb > 0);
    process.env.DB_SIZE_LIMIT_MB = '1000';
    data = (await request(baseUrl, owner, 'GET', '/usage?range=last7')).body.data;
    assert.equal(data.database.limitMb, 1000);
    near(data.database.usedFraction, data.database.sizeMb / 1000);
  });

  await t.test('range validation rejects half a custom range and inverted dates', async () => {
    assert.equal((await request(baseUrl, owner, 'GET', '/usage?from=2026-01-01')).status, 400);
    assert.equal((await request(baseUrl, owner, 'GET', '/usage?from=2026-01-05&to=2026-01-01')).status, 400);
    assert.equal((await request(baseUrl, owner, 'GET', '/usage?range=yesterday')).status, 400);
  });

  await t.test('users list shows inviter, month cost and flags, with search and filters', async () => {
    const alice = await db.createTestUser({ email: 'alice@example.com' });
    const bob = await db.createTestUser({ email: 'bob@example.com' });
    await pool.query('UPDATE users SET invited_by = UUID_TO_BIN(?) WHERE email = ?', [alice.uuid, 'bob@example.com']);
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await seedUsage(pool, bob.uuid, now, 0.25);
    await seedUsage(pool, bob.uuid, '2020-01-01 00:00:00', 9);

    let res = await request(baseUrl, owner, 'GET', '/users?search=BOB');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.total, 1);
    const row = res.body.data.users[0];
    assert.equal(row.email, 'bob@example.com');
    assert.deepEqual(row.invitedBy, { userUuid: alice.uuid, email: 'alice@example.com' });
    near(row.monthCostUsd, 0.25);
    assert.deepEqual(row.flags, { unc_dining: false });
    assert.equal(row.excludeFromStats, false);
    assert.ok(row.signedUpAt);
    assert.ok(row.lastActiveAt, 'last active comes from the session');

    // % is literal in search.
    assert.equal((await request(baseUrl, owner, 'GET', '/users?search=%25')).body.data.total, 0);

    const flagged = await request(baseUrl, owner, 'PATCH', `/users/${alice.uuid}/flags`, { flag: 'unc_dining', enabled: true });
    assert.equal(flagged.status, 200);
    // A repeat toggle still finds the user.
    assert.equal((await request(baseUrl, owner, 'PATCH', `/users/${alice.uuid}/flags`, { flag: 'unc_dining', enabled: true })).status, 200);
    res = await request(baseUrl, owner, 'GET', '/users?flag=unc_dining');
    assert.deepEqual(res.body.data.users.map((u) => u.email), ['alice@example.com']);
    res = await request(baseUrl, owner, 'GET', '/users?flag=unc_dining&flagValue=false');
    assert.ok(!res.body.data.users.some((u) => u.email === 'alice@example.com'));

    await request(baseUrl, owner, 'PATCH', `/users/${bob.uuid}/exclude-from-stats`, { excluded: true });
    res = await request(baseUrl, owner, 'GET', '/users?excluded=true');
    assert.deepEqual(res.body.data.users.map((u) => u.email), ['bob@example.com']);
    assert.equal(res.body.data.users[0].excludeFromStats, true);
    res = await request(baseUrl, owner, 'GET', '/users?limit=1&offset=0');
    assert.equal(res.body.data.users.length, 1);
    assert.equal(res.body.data.total, 3);
  });

  await t.test('toggles validate their body and 404 for an unknown user', async () => {
    const ghost = '11111111-1111-4111-8111-111111111111';
    assert.equal((await request(baseUrl, owner, 'PATCH', `/users/${ghost}/flags`, { flag: 'unc_dining', enabled: true })).status, 404);
    assert.equal((await request(baseUrl, owner, 'PATCH', `/users/${ghost}/exclude-from-stats`, { excluded: true })).status, 404);
    assert.equal((await request(baseUrl, owner, 'PATCH', `/users/${ghost}/flags`, { flag: 'nope', enabled: true })).status, 400);
    assert.equal((await request(baseUrl, owner, 'PATCH', `/users/${ghost}/exclude-from-stats`, { excluded: 'yes' })).status, 400);
    assert.equal((await request(baseUrl, owner, 'PATCH', '/users/not-a-uuid/flags', { flag: 'unc_dining', enabled: true })).status, 400);
  });

  await t.test('tool usage counts each user-day once per tool, by hand or assistant, and skips excluded users', async () => {
    const a = await db.createTestUser();
    const b = await db.createTestUser();
    const x = await db.createTestUser();
    // Each user's own zone decides their local days; b lives in New York.
    await pool.query('UPDATE users SET time_zone = ? WHERE user_uuid = UUID_TO_BIN(?)', ['America/New_York', b.uuid]);
    await pool.query('UPDATE users SET exclude_from_stats = 1 WHERE user_uuid = UUID_TO_BIN(?)', [x.uuid]);

    async function seedVariation(user, loggedAt) {
      const [s] = await pool.query('INSERT INTO sections (user_uuid, label) VALUES (UUID_TO_BIN(?), ?)', [user.uuid, 'Chest']);
      const [m] = await pool.query('INSERT INTO movements (section_id, label) VALUES (?, ?)', [s.insertId, 'Bench']);
      const [v] = await pool.query('INSERT INTO variations (movement_id, label, weight, reps, date) VALUES (?, ?, ?, ?, ?)', [m.insertId, 'Flat', 100, 5, loggedAt]);
      return v.insertId;
    }
    const histories = (variationId, times) => Promise.all(times.map((time) =>
      pool.query('INSERT INTO variation_history (variation_id, weight, reps, date) VALUES (?, 100, 5, ?)', [variationId, time])));
    const food = (user, date) => pool.query(
      `INSERT INTO food_entries (user_uuid, date, meal, name, source) VALUES (UUID_TO_BIN(?), ?, 'lunch', 'Eggs', 'manual')`, [user.uuid, date]);
    const weigh = (user, at) => pool.query('INSERT INTO body_weight (user_uuid, weight, date) VALUES (UUID_TO_BIN(?), 180, ?)', [user.uuid, at]);

    // Owner zone New York. User a: workouts on Jan 12 twice plus history (one user-day), Jan 14.
    const va = await seedVariation(a, '2026-01-12 15:00:00');
    await histories(va, ['2026-01-12 15:00:00', '2026-01-12 16:00:00', '2026-01-14 15:00:00']);
    await food(a, '2026-01-12'); await food(a, '2026-01-12'); await food(a, '2026-01-13');
    await weigh(a, '2026-01-12 12:00:00');
    // User b: logs in the next ISO week, plus a weigh-in at 03:00Z on Jan 19, which is Sunday Jan 18 locally.
    const vb = await seedVariation(b, '2026-01-19 15:00:00');
    await histories(vb, ['2026-01-19 15:00:00']);
    await weigh(b, '2026-01-19 03:00:00');
    // Excluded user x logs everything on Jan 12.
    const vx = await seedVariation(x, '2026-01-12 15:00:00');
    await histories(vx, ['2026-01-12 15:00:00']);
    await food(x, '2026-01-12'); await weigh(x, '2026-01-12 12:00:00');

    const all = (await request(baseUrl, owner, 'GET', '/tool-usage?from=2026-01-12&to=2026-01-25')).body.data;
    assert.deepEqual(all.weeks, [
      { weekStart: '2026-01-12', workouts: 2, food: 2, weighIns: 2 },
      { weekStart: '2026-01-19', workouts: 1, food: 0, weighIns: 0 },
    ]);
    assert.deepEqual(all.totals, { workouts: 3, food: 2, weighIns: 2 });

    const one = (await request(baseUrl, owner, 'GET', `/tool-usage?from=2026-01-12&to=2026-01-25&userUuid=${a.uuid}`)).body.data;
    assert.equal(one.userUuid, a.uuid);
    assert.deepEqual(one.totals, { workouts: 2, food: 2, weighIns: 1 });

    // Naming an excluded user explicitly still returns their activity.
    const excluded = (await request(baseUrl, owner, 'GET', `/tool-usage?from=2026-01-12&to=2026-01-12&userUuid=${x.uuid}`)).body.data;
    assert.deepEqual(excluded.totals, { workouts: 1, food: 1, weighIns: 1 });
  });

  await t.test('chat usage tags map the opening screen and run kind to a feature', async () => {
    const usage = db.requireTs('services/nutrition/usage.ts');
    assert.equal(usage.chatFeature('nutrition'), 'chat:nutrition');
    assert.equal(usage.chatFeature('Workouts'), 'chat:workouts');
    assert.equal(usage.chatFeature('body-weight'), 'chat:body_weight');
    assert.equal(usage.chatFeature('weight'), 'chat:body_weight');
    assert.equal(usage.chatFeature('home'), 'chat:home');
    assert.equal(usage.chatFeature('settings'), 'chat:other');
    assert.equal(usage.chatFeature(undefined), 'chat:other');
    assert.equal(usage.featureForRun('quick_add'), 'quick_add');
    assert.equal(usage.featureForRun('shortcut'), 'shortcut_food');
    assert.equal(usage.featureForRun('chat', 'nutrition'), 'chat:nutrition');

    const a = await db.createTestUser();
    const data = { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, totalTokens: 2, steps: 1, toolCalls: 0, webSearchCalls: 0 };
    await usage.recordUsage(a.uuid, 'gpt-5.5', data, 'label_scan');
    await usage.recordUsage(a.uuid, 'gpt-5.5', data);
    const [rows] = await pool.query('SELECT feature FROM ai_usage ORDER BY id');
    assert.deepEqual(rows.map((r) => r.feature), ['label_scan', null]);
  });

  function ai(res) {
    assert.equal(res.status, 200);
    return res.body.data.ai;
  }
});
