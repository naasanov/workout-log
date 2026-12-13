// Per-user time zone: the PUT /api/users/time-zone endpoint, the userToday helper,
// and the date the public API's nutrition entry defaults to.
//
// Run with: DB_NAME=workout_log_test_tz node --test tests/userTimeZone.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

test('user time zone', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307 (see scripts/testDb.js).');
    return;
  }

  await db.setupTestDb();
  const users = db.requireTs('routes/users.ts').default;
  const { errorHandler } = db.requireTs('middleware/errorHandler.ts');
  const { isValidTimeZone, localNowIn, userToday, resolveEntryDate } = db.requireTs('services/time/userToday.ts');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/users', users);
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const put = (user, body) => fetch(`${baseUrl}/api/users/time-zone`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...user.authHeader() },
    body: JSON.stringify(body),
  });

  await t.test('PUT stores a valid zone and GET / returns it', async () => {
    const user = await db.createTestUser();
    const res = await put(user, { timeZone: 'America/New_York' });
    assert.equal(res.status, 200);
    const me = await (await fetch(`${baseUrl}/api/users`, { headers: user.authHeader() })).json();
    assert.equal(me.data.timeZone, 'America/New_York');
  });

  await t.test('PUT rejects an invalid zone with the field-error shape', async () => {
    const user = await db.createTestUser();
    for (const bad of ['Mars/Olympus', '+05:00', '', 42]) {
      const res = await put(user, { timeZone: bad });
      assert.equal(res.status, 400, String(bad));
      const body = await res.json();
      assert.equal(typeof body.message, 'string');
      assert.ok(body.fieldErrors.timeZone);
    }
    const res = await put(user, {});
    assert.equal(res.status, 400);
  });

  await t.test('PUT requires authentication', async () => {
    const res = await fetch(`${baseUrl}/api/users/time-zone`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeZone: 'UTC' }),
    });
    assert.ok(res.status === 401 || res.status === 403);
  });

  await t.test('isValidTimeZone', () => {
    assert.ok(isValidTimeZone('Europe/London'));
    assert.ok(isValidTimeZone('UTC'));
    assert.ok(!isValidTimeZone('Nope/Zone'));
    assert.ok(!isValidTimeZone(null));
  });

  await t.test('localNowIn crosses the date line per zone and falls back to UTC', () => {
    const instant = new Date('2026-03-10T02:30:00Z');
    assert.deepEqual(localNowIn(null, instant), { date: '2026-03-10', time: '02:30', timeZone: 'UTC' });
    assert.deepEqual(localNowIn('America/Los_Angeles', instant), { date: '2026-03-09', time: '19:30', timeZone: 'America/Los_Angeles' });
    assert.equal(localNowIn('Asia/Tokyo', instant).date, '2026-03-10');
    assert.equal(localNowIn('Asia/Tokyo', new Date('2026-03-10T00:00:00Z')).time, '09:00');
  });

  await t.test('userToday and resolveEntryDate use the stored zone, UTC when null', async () => {
    const user = await db.createTestUser();
    const instant = new Date('2026-03-10T02:30:00Z');
    assert.equal((await userToday(user.uuid, instant)).date, '2026-03-10');
    assert.equal(await resolveEntryDate(user.uuid, undefined, instant), '2026-03-10');

    await put(user, { timeZone: 'America/Los_Angeles' });
    assert.equal((await userToday(user.uuid, instant)).date, '2026-03-09');
    assert.equal(await resolveEntryDate(user.uuid, undefined, instant), '2026-03-09');
    assert.equal(await resolveEntryDate(user.uuid, 'not-a-date', instant), '2026-03-09');
    assert.equal(await resolveEntryDate(user.uuid, '2026-01-02', instant), '2026-01-02');
  });
});
