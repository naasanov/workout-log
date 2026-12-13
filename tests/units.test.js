// Weight units: settings endpoint, migration 031, public API unit input/output,
// and app/API variation-update parity. Storage is always pounds.
//
// Run with: DB_NAME=workout_log_test_units node --test tests/units.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const db = require('../scripts/testDb');
const { splitStatements } = require('../scripts/migrate');

test('weight units', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307 (see scripts/testDb.js).');
    return;
  }

  await db.setupTestDb();
  const express = require('express');
  const { errorHandler } = db.requireTs('middleware/errorHandler.ts');
  const app = express();
  app.use(express.json());
  app.use('/api/users', db.requireTs('routes/users.ts').default);
  app.use('/api/variations', db.requireTs('routes/variations.ts').default);
  app.use('/api/v1', db.requireTs('routes/apiV1.ts').default);
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = async (method, url, { headers = {}, body } = {}) => {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  async function apiUser() {
    const user = await db.createTestUser();
    const { body } = await call('POST', '/api/v1/keys', { headers: user.authHeader(), body: { label: 'k' } });
    return { user, key: { 'X-API-Key': body.data.key } };
  }

  async function seedMovement(user) {
    const [s] = await pool.query('INSERT INTO sections (user_uuid, label) VALUES (UUID_TO_BIN(?), ?)', [user.uuid, 'S']);
    const [m] = await pool.query('INSERT INTO movements (section_id, label) VALUES (?, ?)', [s.insertId, 'M']);
    return m.insertId;
  }

  const setUnits = (user, body) => call('PUT', '/api/users/units', { headers: user.authHeader(), body });

  await t.test('settings: defaults, update one or both, reads back', async () => {
    const user = await db.createTestUser();
    const got = await call('GET', '/api/users', { headers: user.authHeader() });
    assert.equal(got.body.data.bodyWeightUnit, 'lb');
    assert.equal(got.body.data.liftUnit, 'lb');

    const one = await setUnits(user, { liftUnit: 'kg' });
    assert.equal(one.status, 200);
    assert.deepEqual(one.body.data, { bodyWeightUnit: 'lb', liftUnit: 'kg' });
    const both = await setUnits(user, { bodyWeightUnit: 'kg', liftUnit: 'lb' });
    assert.deepEqual(both.body.data, { bodyWeightUnit: 'kg', liftUnit: 'lb' });
    const again = await call('GET', '/api/users', { headers: user.authHeader() });
    assert.equal(again.body.data.bodyWeightUnit, 'kg');
    assert.equal(again.body.data.liftUnit, 'lb');
  });

  await t.test('settings: invalid input is a 400 with fieldErrors and changes nothing', async () => {
    const user = await db.createTestUser();
    const bad = await setUnits(user, { liftUnit: 'stone' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fieldErrors.liftUnit);
    const empty = await setUnits(user, {});
    assert.equal(empty.status, 400);
    assert.ok(empty.body.fieldErrors._root);
    const extra = await setUnits(user, { liftUnit: 'kg', other: 1 });
    assert.equal(extra.status, 400);
    const got = await call('GET', '/api/users', { headers: user.authHeader() });
    assert.equal(got.body.data.liftUnit, 'lb');
  });

  await t.test('settings: unauthenticated is 401', async () => {
    const res = await call('PUT', '/api/users/units', { body: { liftUnit: 'kg' } });
    assert.equal(res.status, 401);
  });

  await t.test('migration 031 settles widened FLOAT noise and kg round trips are exact', async () => {
    const user = await db.createTestUser();
    await pool.query('ALTER TABLE body_weight MODIFY COLUMN weight FLOAT NOT NULL');
    await pool.query('INSERT INTO body_weight (user_uuid, weight, date) VALUES (UUID_TO_BIN(?), 182.4, NOW())', [user.uuid]);
    const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '031_weight_units.sql'), 'utf8');
    const widen = splitStatements(sql).filter((s) => /(ALTER TABLE \w+ MODIFY|\bUPDATE \w+ SET)/.test(s));
    // Widening alone exposes the float noise; the migration's UPDATE removes it.
    await pool.query(widen.find((s) => /body_weight MODIFY/.test(s)));
    const [[noisy]] = await pool.query('SELECT weight FROM body_weight');
    assert.notEqual(noisy.weight, 182.4);
    for (const stmt of widen) await pool.query(stmt);
    const [[clean]] = await pool.query('SELECT weight FROM body_weight');
    assert.equal(clean.weight, 182.4);

    // Re-running the migration's statements is safe.
    for (const stmt of widen) await pool.query(stmt);
    const [[again]] = await pool.query('SELECT weight FROM body_weight');
    assert.equal(again.weight, 182.4);
  });

  await t.test('API: kg in, kg out through DOUBLE storage; lb view of the same data', async () => {
    const { user, key } = await apiUser();
    const movementId = await seedMovement(user);
    const created = await call('POST', '/api/v1/variations', { headers: key, body: { label: 'Bar', weight: 100, unit: 'kg', movementId } });
    assert.equal(created.status, 201);

    const [[row]] = await pool.query('SELECT weight FROM variations WHERE variation_id = ?', [created.body.data.id]);
    assert.ok(Math.abs(row.weight - 220.46226218487757) < 1e-9);

    const kg = await call('GET', `/api/v1/variations?movementId=${movementId}&unit=kg`, { headers: key });
    assert.equal(kg.body.unit, 'kg');
    assert.equal(kg.body.data[0].weight, 100);
    const lb = await call('GET', `/api/v1/variations?movementId=${movementId}&unit=lb`, { headers: key });
    assert.equal(lb.body.unit, 'lb');
    assert.equal(lb.body.data[0].weight, 220.462);
  });

  await t.test('API: unit defaults to the lift setting; body weight setting does not affect it', async () => {
    const { user, key } = await apiUser();
    const movementId = await seedMovement(user);
    await setUnits(user, { liftUnit: 'kg', bodyWeightUnit: 'lb' });
    const created = await call('POST', '/api/v1/variations', { headers: key, body: { label: 'Bar', weight: 60, movementId } });
    const id = created.body.data.id;
    const [[row]] = await pool.query('SELECT weight FROM variations WHERE variation_id = ?', [id]);
    assert.ok(Math.abs(row.weight - 132.27735731) < 1e-6);

    const list = await call('GET', `/api/v1/variations?movementId=${movementId}`, { headers: key });
    assert.equal(list.body.unit, 'kg');
    assert.equal(list.body.data[0].weight, 60);

    // An explicit unit overrides the setting, on input and output.
    await call('PATCH', `/api/v1/variations/${id}`, { headers: key, body: { weight: 200, unit: 'lb' } });
    const [[row2]] = await pool.query('SELECT weight FROM variations WHERE variation_id = ?', [id]);
    assert.equal(row2.weight, 200);

    const hist = await call('GET', `/api/v1/history/${id}`, { headers: key });
    assert.equal(hist.body.unit, 'kg');
    assert.equal(hist.body.data.at(-1).weight, 90.718);
    const histLb = await call('GET', `/api/v1/history/${id}?unit=lb`, { headers: key });
    assert.equal(histLb.body.unit, 'lb');
    assert.equal(histLb.body.data.at(-1).weight, 200);

    const summary = await call('GET', '/api/v1/summary', { headers: key });
    assert.equal(summary.body.unit, 'kg');
    const summaryLb = await call('GET', '/api/v1/summary?unit=lb', { headers: key });
    assert.equal(summaryLb.body.unit, 'lb');
    assert.equal(summaryLb.body.data[0].movements[0].variations[0].currentWeight, 200);
  });

  await t.test('API: invalid unit is a 400 with fieldErrors', async () => {
    const { user, key } = await apiUser();
    const movementId = await seedMovement(user);
    const post = await call('POST', '/api/v1/variations', { headers: key, body: { label: 'B', weight: 1, unit: 'st', movementId } });
    assert.equal(post.status, 400);
    assert.ok(post.body.fieldErrors.unit);
    const get = await call('GET', `/api/v1/variations?movementId=${movementId}&unit=st`, { headers: key });
    assert.equal(get.status, 400);
    assert.ok(get.body.fieldErrors.unit);
  });

  await t.test('app and API variation updates produce identical history rows', async () => {
    const { user, key } = await apiUser();
    const movementId = await seedMovement(user);
    const mk = async () => (await call('POST', '/api/v1/variations', { headers: key, body: { label: 'B', movementId } })).body.data.id;
    const viaApp = await mk();
    const viaApi = await mk();
    const steps = [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }, { reps: 8 }, { weight: 105.5 }];
    for (const step of steps) {
      const a = await call('PATCH', `/api/variations/${viaApp}`, { headers: user.authHeader(), body: step });
      const b = await call('PATCH', `/api/v1/variations/${viaApi}`, { headers: key, body: { ...step, unit: 'lb' } });
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
    }
    const rows = async (id) => (await pool.query(
      'SELECT weight, reps FROM variation_history WHERE variation_id = ? ORDER BY history_id', [id]))[0]
      .map((r) => ({ weight: r.weight, reps: r.reps }));
    const appRows = await rows(viaApp);
    assert.deepEqual(appRows, [{ weight: 100, reps: 5 }, { weight: 100, reps: 8 }, { weight: 105.5, reps: 8 }]);
    assert.deepEqual(await rows(viaApi), appRows);
  });
});
