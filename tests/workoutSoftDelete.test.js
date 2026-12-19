// Soft delete and restore for muscle groups, exercises and variations, over real HTTP against a
// real schema. Run with: DB_NAME=workout_log_test_softdel node --test tests/workoutSoftDelete.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

async function request(baseUrl, method, path, auth, body) {
  const headers = { ...auth };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${path}`, init);
  let responseBody = null;
  try { responseBody = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: responseBody };
}

test('workout soft delete and restore', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/sections', db.requireTs('routes/sections.ts').default);
  app.use('/api/movements', db.requireTs('routes/movements.ts').default);
  app.use('/api/variations', db.requireTs('routes/variations.ts').default);
  app.use('/api/v1', db.requireTs('routes/apiV1.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();
  const { getWorkoutTree } = db.requireTs('services/workouts/tree.ts');
  const { buildExport } = db.requireTs('services/auth/accountData.ts');
  const jobs = require('../scripts/maintenance');

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = (user, method, path, body) => request(baseUrl, method, path, user.authHeader(), body ?? (method === 'GET' ? undefined : {}));
  const section = async (user, label) => (await call(user, 'POST', '/api/sections', { label })).body.data.sectionId;
  const movement = async (user, sectionId, label) => (await call(user, 'POST', `/api/movements/${sectionId}`, { label })).body.data.movementId;
  const variation = async (user, movementId, label, weight = 100, reps = 5) =>
    (await call(user, 'POST', `/api/variations/${movementId}`, { label, weight, reps })).body.data.variationId;
  const sectionIds = async (user) => (await call(user, 'GET', '/api/sections/user')).body.data.map((s) => s.id);
  const movementIds = async (user, sectionId) => (await call(user, 'GET', `/api/movements/section/${sectionId}`)).body.data.map((m) => m.id);
  const variationIds = async (user, movementId) => (await call(user, 'GET', `/api/variations/movement/${movementId}`)).body.data.map((v) => v.id);
  const count = async (sql, params = []) => Number((await pool.query(sql, params))[0][0].n);

  async function board(user) {
    const s = [await section(user, 'Chest'), await section(user, 'Back'), await section(user, 'Legs')];
    const m = [await movement(user, s[0], 'Bench'), await movement(user, s[0], 'Fly'), await movement(user, s[0], 'Dips')];
    const v = [await variation(user, m[0], 'Flat'), await variation(user, m[0], 'Incline'), await variation(user, m[0], 'Decline')];
    // Every new exercise starts with a default variation, listed first.
    const all = await variationIds(user, m[0]);
    return { s, m, v, all };
  }

  await t.test('deleting a variation hides it everywhere and keeps history', async () => {
    const user = await db.createTestUser();
    const { m, v } = await board(user);
    await call(user, 'PATCH', `/api/variations/${v[1]}`, { weight: 150 });
    assert.equal((await call(user, 'DELETE', `/api/variations/${v[1]}`)).status, 200);

    assert.ok(!(await variationIds(user, m[0])).includes(v[1]));
    assert.equal((await call(user, 'GET', `/api/variations/variation/${v[1]}`)).status, 404);
    assert.equal((await call(user, 'GET', `/api/variations/history/${v[1]}`)).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/variations/${v[1]}`, { weight: 1 })).status, 404);
    assert.equal((await call(user, 'DELETE', `/api/variations/${v[1]}`)).status, 404);
    const batch = await call(user, 'GET', `/api/variations/movements?ids=${m[0]}`);
    assert.ok(!JSON.stringify(batch.body).includes('Incline'));
    assert.ok(!JSON.stringify(await getWorkoutTree(user.uuid)).includes('Incline'));
    assert.ok(!JSON.stringify(await buildExport(user.uuid)).includes('Incline'));
    assert.equal(await count('SELECT COUNT(*) AS n FROM variation_history WHERE variation_id = ?', [v[1]]), 1);
  });

  await t.test('deleting an exercise or group hides it and everything below it', async () => {
    const user = await db.createTestUser();
    const { s, m, v, all } = await board(user);
    assert.equal((await call(user, 'DELETE', `/api/movements/${m[0]}`)).status, 200);
    assert.deepEqual(await movementIds(user, s[0]), [m[1], m[2]]);
    assert.equal((await call(user, 'GET', `/api/movements/movement/${m[0]}`)).status, 404);
    assert.equal((await call(user, 'GET', `/api/variations/movement/${m[0]}`)).status, 404);
    assert.equal((await call(user, 'GET', `/api/variations/variation/${v[0]}`)).status, 404);
    assert.equal((await call(user, 'POST', `/api/variations/${m[0]}`, { label: 'x', weight: 1, reps: 1 })).status, 404);
    assert.equal((await call(user, 'PUT', `/api/variations/movement/${m[0]}/order`, { ids: [all[0], ...v] })).status, 404);

    assert.equal((await call(user, 'DELETE', `/api/sections/${s[0]}`)).status, 200);
    assert.deepEqual(await sectionIds(user), [s[1], s[2]]);
    assert.equal((await call(user, 'GET', `/api/sections/section/${s[0]}`)).status, 404);
    assert.equal((await call(user, 'GET', `/api/movements/section/${s[0]}`)).status, 404);
    assert.equal((await call(user, 'GET', `/api/movements/movement/${m[1]}`)).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/sections/${s[0]}`, { label: 'x' })).status, 404);
    assert.equal((await call(user, 'POST', `/api/movements/${s[0]}`, { label: 'x' })).status, 404);
    assert.equal((await call(user, 'DELETE', `/api/sections/${s[0]}`)).status, 404);
    const tree = await getWorkoutTree(user.uuid);
    assert.deepEqual(tree.map((x) => x.id), [s[1], s[2]]);
    const exported = JSON.stringify(await buildExport(user.uuid));
    assert.ok(!exported.includes('Chest') && !exported.includes('Bench'));
  });

  await t.test('reorder, move and group ignore deleted rows', async () => {
    const user = await db.createTestUser();
    const { s, m, v, all } = await board(user);
    await call(user, 'DELETE', `/api/sections/${s[1]}`);
    assert.equal((await call(user, 'PUT', '/api/sections/order', { ids: [s[2], s[0]] })).status, 200);
    assert.equal((await call(user, 'PUT', '/api/sections/order', { ids: [s[2], s[1], s[0]] })).status, 404);
    assert.deepEqual(await sectionIds(user), [s[2], s[0]]);

    await call(user, 'DELETE', `/api/movements/${m[1]}`);
    assert.equal((await call(user, 'PUT', `/api/movements/section/${s[0]}/order`, { ids: [m[2], m[0]] })).status, 200);
    assert.equal((await call(user, 'PUT', `/api/movements/section/${s[0]}/order`, { ids: [m[2], m[1], m[0]] })).status, 404);
    assert.equal((await call(user, 'POST', `/api/movements/${m[1]}/move`, { sectionId: s[2] })).status, 404);
    assert.equal((await call(user, 'POST', `/api/movements/${m[0]}/move`, { sectionId: s[1] })).status, 404);
    assert.equal((await call(user, 'POST', '/api/movements/group', { movementIds: [m[0], m[1]], label: 'G' })).status, 404);

    await call(user, 'DELETE', `/api/variations/${v[1]}`);
    assert.equal((await call(user, 'PUT', `/api/variations/movement/${m[0]}/order`, { ids: [all[0], v[2], v[0]] })).status, 200);
    assert.equal((await call(user, 'PUT', `/api/variations/movement/${m[0]}/order`, { ids: [all[0], v[2], v[1], v[0]] })).status, 404);
    assert.equal((await call(user, 'POST', `/api/variations/${v[1]}/move`, { movementId: m[2] })).status, 404);
  });

  await t.test('the 409 on moving the last variation counts only live variations', async () => {
    const user = await db.createTestUser();
    const { m, v, all } = await board(user);
    for (const id of [all[0], v[0], v[1]]) await call(user, 'DELETE', `/api/variations/${id}`);
    assert.equal((await call(user, 'POST', `/api/variations/${v[2]}/move`, { movementId: m[1] })).status, 409);
    // Deleting the last live variation is allowed.
    assert.equal((await call(user, 'DELETE', `/api/variations/${v[2]}`)).status, 200);
    assert.deepEqual(await variationIds(user, m[0]), []);
  });

  await t.test('restore puts a variation back at its position with history intact', async () => {
    const user = await db.createTestUser();
    const { m, all, v } = await board(user);
    await call(user, 'PATCH', `/api/variations/${v[1]}`, { weight: 160 });
    await call(user, 'DELETE', `/api/variations/${v[1]}`);
    const restored = await call(user, 'POST', `/api/variations/${v[1]}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.id, v[1]);
    assert.equal(restored.body.data.label, 'Incline');
    assert.equal(restored.body.data.weight, 160);
    assert.deepEqual(await variationIds(user, m[0]), all);
    const history = await call(user, 'GET', `/api/variations/history/${v[1]}`);
    assert.equal(history.status, 200);
    assert.equal(history.body.data.length, 1);
    assert.equal(history.body.data[0].weight, 160);
    assert.equal((await call(user, 'POST', `/api/variations/${v[1]}/restore`)).status, 404, 'not deleted any more');
  });

  await t.test('restore makes room when the position was taken after the reorder', async () => {
    const user = await db.createTestUser();
    const { s, m } = await board(user);
    await call(user, 'DELETE', `/api/movements/${m[1]}`);
    await call(user, 'PUT', `/api/movements/section/${s[0]}/order`, { ids: [m[2], m[0]] });
    const restored = await call(user, 'POST', `/api/movements/${m[1]}/restore`);
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.body.data, { id: m[1], label: 'Fly' });
    const order = await movementIds(user, s[0]);
    assert.equal(order.length, 3);
    assert.equal(order.indexOf(m[1]), 1);

    await call(user, 'DELETE', `/api/sections/${s[0]}`);
    const sec = await call(user, 'POST', `/api/sections/${s[0]}/restore`);
    assert.equal(sec.status, 200);
    assert.deepEqual(sec.body.data, { id: s[0], label: 'Chest', showItems: false });
    // The exercises come back with the group, in the same order.
    assert.deepEqual(await movementIds(user, s[0]), order);
    const bench = (await getWorkoutTree(user.uuid))[0].movements.find((x) => x.id === m[0]);
    assert.equal(bench.variations.length, 4);
  });

  await t.test('a restored section keeps its slot between its neighbours', async () => {
    const user = await db.createTestUser();
    const { s } = await board(user);
    await call(user, 'DELETE', `/api/sections/${s[1]}`);
    await call(user, 'POST', '/api/sections', { label: 'New' });
    assert.equal((await call(user, 'POST', `/api/sections/${s[1]}/restore`)).status, 200);
    const ids = await sectionIds(user);
    assert.deepEqual(ids.slice(0, 3), s);
    assert.equal(ids.length, 4);
  });

  await t.test('restoring a child of a deleted parent is 404 until the parent is restored', async () => {
    const user = await db.createTestUser();
    const { s, m, v, all } = await board(user);
    await call(user, 'DELETE', `/api/variations/${v[0]}`);
    await call(user, 'DELETE', `/api/movements/${m[0]}`);
    assert.equal((await call(user, 'POST', `/api/variations/${v[0]}/restore`)).status, 404);
    await call(user, 'DELETE', `/api/sections/${s[0]}`);
    assert.equal((await call(user, 'POST', `/api/movements/${m[0]}/restore`)).status, 404);
    assert.equal((await call(user, 'POST', `/api/sections/${s[0]}/restore`)).status, 200);
    assert.equal((await call(user, 'POST', `/api/movements/${m[0]}/restore`)).status, 200);
    assert.equal((await call(user, 'POST', `/api/variations/${v[0]}/restore`)).status, 200);
    assert.deepEqual(await variationIds(user, m[0]), all);
  });

  await t.test('restore validates ids and never reaches other users', async () => {
    const owner = await db.createTestUser();
    const other = await db.createTestUser();
    const { s, m, v } = await board(owner);
    await call(owner, 'DELETE', `/api/variations/${v[0]}`);
    await call(owner, 'DELETE', `/api/movements/${m[1]}`);
    await call(owner, 'DELETE', `/api/sections/${s[2]}`);
    assert.equal((await call(other, 'POST', `/api/variations/${v[0]}/restore`)).status, 404);
    assert.equal((await call(other, 'POST', `/api/movements/${m[1]}/restore`)).status, 404);
    assert.equal((await call(other, 'POST', `/api/sections/${s[2]}/restore`)).status, 404);
    assert.equal((await call(owner, 'POST', `/api/sections/${s[0]}/restore`)).status, 404, 'live rows are not restorable');
    assert.equal((await call(owner, 'POST', '/api/sections/abc/restore')).status, 400);
    assert.equal((await call(owner, 'POST', '/api/movements/0/restore')).status, 400);
    assert.equal((await call(other, 'DELETE', `/api/movements/${m[0]}`)).status, 404);
  });

  await t.test('the public API ignores deleted rows', async () => {
    const user = await db.createTestUser();
    const { s, m, v, all } = await board(user);
    const key = (await request(baseUrl, 'POST', '/api/v1/keys', user.authHeader(), { label: 'k' })).body.data.key;
    const api = (method, path) => request(baseUrl, method, `/api/v1${path}`, { 'X-API-Key': key });
    await call(user, 'DELETE', `/api/variations/${v[1]}`);
    await call(user, 'DELETE', `/api/movements/${m[1]}`);
    await call(user, 'DELETE', `/api/sections/${s[1]}`);

    assert.deepEqual((await api('GET', '/workouts')).body.data.map((x) => x.id), [s[0], s[2]]);
    assert.deepEqual((await api('GET', `/movements?workoutId=${s[0]}`)).body.data.map((x) => x.id), [m[0], m[2]]);
    assert.deepEqual((await api('GET', `/variations?movementId=${m[0]}`)).body.data.map((x) => x.id), [all[0], v[0], v[2]]);
    assert.deepEqual((await api('GET', `/movements?workoutId=${s[1]}`)).body.data, []);
    assert.equal((await api('GET', `/history/${v[1]}`)).status, 404);
    assert.equal((await api('DELETE', `/variations/${v[1]}`)).status, 404);
    assert.equal((await api('DELETE', `/movements/${m[1]}`)).status, 404);
    assert.equal((await api('DELETE', `/workouts/${s[1]}`)).status, 404);
    const summary = JSON.stringify((await api('GET', '/summary')).body);
    assert.ok(!summary.includes('Incline') && !summary.includes('Fly') && !summary.includes('Back'));

    await call(user, 'DELETE', `/api/sections/${s[0]}`);
    assert.equal((await api('DELETE', `/movements/${m[0]}`)).status, 404, 'child of a deleted group');
    assert.equal((await request(baseUrl, 'POST', '/api/v1/variations', { 'X-API-Key': key, 'Content-Type': 'application/json' }, { movementId: m[0], label: 'z', weight: 1 })).status, 404);
  });

  await t.test('maintenance purges rows deleted over 30 days ago, children included', async () => {
    const user = await db.createTestUser();
    const { s, m, v } = await board(user);
    const NOW = '2026-06-30 12:00:00';
    await movement(user, s[1], 'BackRow');
    await call(user, 'DELETE', `/api/variations/${v[0]}`);
    await call(user, 'DELETE', `/api/variations/${v[1]}`);
    await call(user, 'DELETE', `/api/movements/${m[1]}`);
    await call(user, 'DELETE', `/api/sections/${s[1]}`);
    const setAt = (table, idCol, id, at) => pool.query(`UPDATE ${table} SET deleted_at = ? WHERE ${idCol} = ?`, [at, id]);
    await setAt('variations', 'variation_id', v[0], '2026-05-01 00:00:00');
    await setAt('variations', 'variation_id', v[1], '2026-06-15 00:00:00');
    await setAt('movements', 'movement_id', m[1], '2026-05-01 00:00:00');
    await setAt('sections', 'section_id', s[1], '2026-06-15 00:00:00');

    const result = await jobs.purgeSoftDeletedWorkouts(pool, NOW);
    assert.equal(result.sections, 0);
    assert.equal(result.movements, 1);
    assert.equal(result.variations, 1);
    assert.equal(await count('SELECT COUNT(*) AS n FROM variations WHERE variation_id = ?', [v[0]]), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM variations WHERE variation_id = ?', [v[1]]), 1);
    assert.equal(await count('SELECT COUNT(*) AS n FROM movements WHERE movement_id = ?', [m[1]]), 0);
    assert.equal((await call(user, 'POST', `/api/variations/${v[1]}/restore`)).status, 200);

    await setAt('sections', 'section_id', s[1], '2026-05-01 00:00:00');
    const second = await jobs.purgeSoftDeletedWorkouts(pool, NOW);
    assert.equal(second.sections, 1);
    assert.equal(await count('SELECT COUNT(*) AS n FROM movements WHERE section_id = ?', [s[1]]), 0, 'children cascade');
    assert.equal(await count('SELECT COUNT(*) AS n FROM sections WHERE section_id = ?', [s[0]]), 1);
  });

  await t.test('account deletion removes soft-deleted rows too', async () => {
    const user = await db.createTestUser();
    const { s, v } = await board(user);
    await call(user, 'DELETE', `/api/variations/${v[0]}`);
    await call(user, 'DELETE', `/api/sections/${s[1]}`);
    const { deleteAccount } = db.requireTs('services/auth/accountData.ts');
    await deleteAccount(user.uuid);
    assert.equal(await count('SELECT COUNT(*) AS n FROM sections'), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM variations'), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM variation_history'), 0);
  });
});
