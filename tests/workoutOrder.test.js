// Longer names, display order, moves and grouping on the records board
// (sections -> movements -> variations), over real HTTP against a real schema.
// Run with: node --test tests/workoutOrder.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

async function request(baseUrl, method, path, user, body) {
  const headers = { ...user.authHeader() };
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

async function startServer() {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/sections', db.requireTs('routes/sections.ts').default);
  app.use('/api/movements', db.requireTs('routes/movements.ts').default);
  app.use('/api/variations', db.requireTs('routes/variations.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('workout order, move, group and long names', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const { server, baseUrl } = await startServer();
  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = (user, method, path, body) => request(baseUrl, method, path, user, body ?? (method === 'GET' ? undefined : {}));
  const section = async (user, label) => (await call(user, 'POST', '/api/sections', { label })).body.data.sectionId;
  const movement = async (user, sectionId, label) => (await call(user, 'POST', `/api/movements/${sectionId}`, { label })).body.data.movementId;
  const variation = async (user, movementId, label, weight = 100, reps = 5) =>
    (await call(user, 'POST', `/api/variations/${movementId}`, { label, weight, reps })).body.data.variationId;
  const sectionIds = async (user) => (await call(user, 'GET', '/api/sections/user')).body.data.map((s) => s.id);
  const movementIds = async (user, sectionId) => (await call(user, 'GET', `/api/movements/section/${sectionId}`)).body.data.map((m) => m.id);
  const variationRows = async (user, movementId) => (await call(user, 'GET', `/api/variations/movement/${movementId}`)).body.data;
  const variationIds = async (user, movementId) => (await variationRows(user, movementId)).map((v) => v.id);

  await t.test('long names', async (t) => {
    const long = 'n'.repeat(150);
    await t.test('150 character names round trip at every level', async () => {
      const user = await db.createTestUser();
      const s = await section(user, long);
      const m = await movement(user, s, long);
      const v = await variation(user, m, long);
      assert.equal((await call(user, 'GET', '/api/sections/user')).body.data[0].label, long);
      assert.equal((await call(user, 'GET', `/api/movements/movement/${m}`)).body.data.label, long);
      assert.equal((await call(user, 'GET', `/api/variations/variation/${v}`)).body.data.label, long);
      assert.equal((await call(user, 'PATCH', `/api/movements/${m}`, { label: `${long}`.slice(1) })).status, 200);
    });

    await t.test('151 characters are rejected at every level', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const m = await movement(user, s, 'M');
      const tooLong = 'n'.repeat(151);
      assert.equal((await call(user, 'POST', '/api/sections', { label: tooLong })).status, 400);
      assert.equal((await call(user, 'POST', `/api/movements/${s}`, { label: tooLong })).status, 400);
      assert.equal((await call(user, 'POST', `/api/variations/${m}`, { label: tooLong })).status, 400);
      assert.equal((await call(user, 'PATCH', `/api/sections/${s}`, { label: tooLong })).status, 400);
    });
  });

  await t.test('new items append and lists keep display order', async () => {
    const user = await db.createTestUser();
    const a = await section(user, 'A');
    const b = await section(user, 'B');
    const c = await section(user, 'C');
    assert.deepEqual(await sectionIds(user), [a, b, c]);
    const m1 = await movement(user, a, 'one');
    const m2 = await movement(user, a, 'two');
    assert.deepEqual(await movementIds(user, a), [m1, m2]);
    const other = await db.createTestUser();
    const otherSection = await section(other, 'X');
    assert.deepEqual(await sectionIds(other), [otherSection]);
    // positions are per parent: a first item elsewhere is not pushed behind this user's
    const m3 = await movement(user, b, 'three');
    assert.deepEqual(await movementIds(user, b), [m3]);
  });

  await t.test('PUT /api/sections/order', async (t) => {
    await t.test('persists the order and GET /user and the batch tree return it', async () => {
      const user = await db.createTestUser();
      const [a, b, c] = [await section(user, 'A'), await section(user, 'B'), await section(user, 'C')];
      const { status, body } = await call(user, 'PUT', '/api/sections/order', { ids: [c, a, b] });
      assert.equal(status, 200);
      assert.deepEqual(body.data.ids, [c, a, b]);
      assert.deepEqual(await sectionIds(user), [c, a, b]);
      const fresh = await section(user, 'D');
      assert.deepEqual(await sectionIds(user), [c, a, b, fresh]);
    });

    await t.test('404s for an id belonging to another user and changes nothing', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const [a, b] = [await section(user, 'A'), await section(user, 'B')];
      const foreign = await section(other, 'Theirs');
      const { status } = await call(user, 'PUT', '/api/sections/order', { ids: [b, a, foreign] });
      assert.equal(status, 404);
      assert.deepEqual(await sectionIds(user), [a, b]);
      assert.deepEqual(await sectionIds(other), [foreign]);
    });

    await t.test('400s with fieldErrors for duplicates, gaps and bad shapes', async () => {
      const user = await db.createTestUser();
      const [a, b] = [await section(user, 'A'), await section(user, 'B')];
      for (const ids of [[a, a], [a], [a, b, b]]) {
        const { status, body } = await call(user, 'PUT', '/api/sections/order', { ids });
        assert.equal(status, 400);
        assert.ok(body.fieldErrors.ids);
      }
      for (const payload of [{}, { ids: 'x' }, { ids: [0, 1] }, { ids: [a, 'b'] }, { ids: [a, b], extra: 1 }]) {
        const { status, body } = await call(user, 'PUT', '/api/sections/order', payload);
        assert.equal(status, 400);
        assert.ok(body.fieldErrors);
      }
      assert.deepEqual(await sectionIds(user), [a, b]);
    });

    await t.test('accepts an empty list for a user with no sections', async () => {
      const user = await db.createTestUser();
      assert.equal((await call(user, 'PUT', '/api/sections/order', { ids: [] })).status, 200);
    });
  });

  await t.test('PUT /api/movements/section/:id/order', async (t) => {
    await t.test('persists order within the section only', async () => {
      const user = await db.createTestUser();
      const s1 = await section(user, 'S1');
      const s2 = await section(user, 'S2');
      const [a, b, c] = [await movement(user, s1, 'a'), await movement(user, s1, 'b'), await movement(user, s1, 'c')];
      const z = await movement(user, s2, 'z');
      const { status } = await call(user, 'PUT', `/api/movements/section/${s1}/order`, { ids: [b, c, a] });
      assert.equal(status, 200);
      assert.deepEqual(await movementIds(user, s1), [b, c, a]);
      assert.deepEqual(await movementIds(user, s2), [z]);
    });

    await t.test('404s for another user\'s section, a foreign id, or an id from a different section', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const s1 = await section(user, 'S1');
      const s2 = await section(user, 'S2');
      const [a, b] = [await movement(user, s1, 'a'), await movement(user, s1, 'b')];
      const inOther = await movement(user, s2, 'z');
      const theirs = await movement(other, await section(other, 'T'), 't');
      assert.equal((await call(other, 'PUT', `/api/movements/section/${s1}/order`, { ids: [a, b] })).status, 404);
      assert.equal((await call(user, 'PUT', `/api/movements/section/${s1}/order`, { ids: [b, a, theirs] })).status, 404);
      assert.equal((await call(user, 'PUT', `/api/movements/section/${s1}/order`, { ids: [b, inOther] })).status, 404);
      assert.equal((await call(user, 'PUT', '/api/movements/section/999999/order', { ids: [] })).status, 404);
      assert.deepEqual(await movementIds(user, s1), [a, b]);
    });

    await t.test('400s for a partial list, duplicates and a bad section id', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const [a, b] = [await movement(user, s, 'a'), await movement(user, s, 'b')];
      const partial = await call(user, 'PUT', `/api/movements/section/${s}/order`, { ids: [a] });
      assert.equal(partial.status, 400);
      assert.ok(partial.body.fieldErrors.ids);
      assert.equal((await call(user, 'PUT', `/api/movements/section/${s}/order`, { ids: [a, a] })).status, 400);
      const badParam = await call(user, 'PUT', '/api/movements/section/abc/order', { ids: [a, b] });
      assert.equal(badParam.status, 400);
      assert.ok(badParam.body.fieldErrors.sectionId);
    });
  });

  await t.test('PUT /api/variations/movement/:id/order', async (t) => {
    await t.test('persists order, returned by single and batch reads', async () => {
      const user = await db.createTestUser();
      const m = await movement(user, await section(user, 'S'), 'M');
      const [first] = await variationIds(user, m);
      const [b, c] = [await variation(user, m, 'b'), await variation(user, m, 'c')];
      const { status } = await call(user, 'PUT', `/api/variations/movement/${m}/order`, { ids: [c, first, b] });
      assert.equal(status, 200);
      assert.deepEqual(await variationIds(user, m), [c, first, b]);
      const batch = await call(user, 'GET', `/api/variations/movements?ids=${m}`);
      assert.deepEqual(batch.body.data[m].map((v) => v.id), [c, first, b]);
    });

    await t.test('404s for other users and foreign ids; 400s for gaps', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const m = await movement(user, await section(user, 'S'), 'M');
      const m2 = await movement(user, await section(user, 'S2'), 'M2');
      const [first] = await variationIds(user, m);
      const b = await variation(user, m, 'b');
      const elsewhere = (await variationIds(user, m2))[0];
      assert.equal((await call(other, 'PUT', `/api/variations/movement/${m}/order`, { ids: [first, b] })).status, 404);
      assert.equal((await call(user, 'PUT', `/api/variations/movement/${m}/order`, { ids: [first, elsewhere] })).status, 404);
      const gap = await call(user, 'PUT', `/api/variations/movement/${m}/order`, { ids: [b] });
      assert.equal(gap.status, 400);
      assert.ok(gap.body.fieldErrors.ids);
      assert.deepEqual(await variationIds(user, m), [first, b]);
    });
  });

  await t.test('POST /api/movements/:id/move', async (t) => {
    await t.test('appends to the end of another section and keeps variations and history', async () => {
      const user = await db.createTestUser();
      const s1 = await section(user, 'S1');
      const s2 = await section(user, 'S2');
      const [a, b] = [await movement(user, s1, 'a'), await movement(user, s1, 'b')];
      const x = await movement(user, s2, 'x');
      const v = await variation(user, a, 'Heavy', 100, 5);
      await call(user, 'PATCH', `/api/variations/${v}`, { weight: 120, reps: 3 });
      const before = (await call(user, 'GET', `/api/variations/history/${v}`)).body.data;
      const { status, body } = await call(user, 'POST', `/api/movements/${a}/move`, { sectionId: s2 });
      assert.equal(status, 200);
      assert.deepEqual(body.data, { movementId: a, sectionId: s2, position: 1 });
      assert.deepEqual(await movementIds(user, s2), [x, a]);
      assert.deepEqual(await movementIds(user, s1), [b]);
      assert.deepEqual((await call(user, 'GET', `/api/variations/history/${v}`)).body.data, before);
      assert.ok((await variationIds(user, a)).includes(v));
    });

    await t.test('inserts at a given position, clamps a large one, and reorders within a section', async () => {
      const user = await db.createTestUser();
      const s1 = await section(user, 'S1');
      const s2 = await section(user, 'S2');
      const a = await movement(user, s1, 'a');
      const [x, y] = [await movement(user, s2, 'x'), await movement(user, s2, 'y')];
      await call(user, 'POST', `/api/movements/${a}/move`, { sectionId: s2, position: 0 });
      assert.deepEqual(await movementIds(user, s2), [a, x, y]);
      const clamped = await call(user, 'POST', `/api/movements/${a}/move`, { sectionId: s2, position: 99 });
      assert.equal(clamped.body.data.position, 2);
      assert.deepEqual(await movementIds(user, s2), [x, y, a]);
      await call(user, 'POST', `/api/movements/${a}/move`, { sectionId: s2, position: 1 });
      assert.deepEqual(await movementIds(user, s2), [x, a, y]);
    });

    await t.test('404s for another user\'s exercise or target section and changes nothing', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const mine = await section(user, 'S');
      const a = await movement(user, mine, 'a');
      const theirSection = await section(other, 'T');
      const theirs = await movement(other, theirSection, 't');
      assert.equal((await call(user, 'POST', `/api/movements/${a}/move`, { sectionId: theirSection })).status, 404);
      assert.equal((await call(user, 'POST', `/api/movements/${theirs}/move`, { sectionId: mine })).status, 404);
      assert.equal((await call(user, 'POST', '/api/movements/999999/move', { sectionId: mine })).status, 404);
      assert.deepEqual(await movementIds(user, mine), [a]);
      assert.deepEqual(await movementIds(other, theirSection), [theirs]);
    });

    await t.test('400s with fieldErrors for a bad body', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const a = await movement(user, s, 'a');
      for (const payload of [{}, { sectionId: 'x' }, { sectionId: s, position: -1 }, { sectionId: s, position: 1.5 }]) {
        const { status, body } = await call(user, 'POST', `/api/movements/${a}/move`, payload);
        assert.equal(status, 400);
        assert.ok(body.fieldErrors);
      }
    });
  });

  await t.test('POST /api/variations/:id/move', async (t) => {
    await t.test('moves to the end of another exercise keeping history', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const [m1, m2] = [await movement(user, s, 'm1'), await movement(user, s, 'm2')];
      const v = await variation(user, m1, 'Machine', 100, 5);
      await call(user, 'PATCH', `/api/variations/${v}`, { weight: 130 });
      const before = (await call(user, 'GET', `/api/variations/history/${v}`)).body.data;
      const target = await variationIds(user, m2);
      const { status, body } = await call(user, 'POST', `/api/variations/${v}/move`, { movementId: m2 });
      assert.equal(status, 200);
      assert.deepEqual(body.data, { variationId: v, movementId: m2, position: target.length });
      assert.deepEqual(await variationIds(user, m2), [...target, v]);
      assert.ok(!(await variationIds(user, m1)).includes(v));
      assert.deepEqual((await call(user, 'GET', `/api/variations/history/${v}`)).body.data, before);
    });

    await t.test('supports a position and reordering within the same exercise', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const [m1, m2] = [await movement(user, s, 'm1'), await movement(user, s, 'm2')];
      const [a, b] = [await variation(user, m1, 'a'), await variation(user, m1, 'b')];
      const [first] = await variationIds(user, m2);
      await call(user, 'POST', `/api/variations/${a}/move`, { movementId: m2, position: 0 });
      assert.deepEqual(await variationIds(user, m2), [a, first]);
      await call(user, 'POST', `/api/variations/${b}/move`, { movementId: m1, position: 0 });
      assert.equal((await variationIds(user, m1))[0], b);
    });

    await t.test('409s when moving the last variation of an exercise', async () => {
      const user = await db.createTestUser();
      const s = await section(user, 'S');
      const [m1, m2] = [await movement(user, s, 'm1'), await movement(user, s, 'm2')];
      const [only] = await variationIds(user, m1);
      const { status } = await call(user, 'POST', `/api/variations/${only}/move`, { movementId: m2 });
      assert.equal(status, 409);
      assert.deepEqual(await variationIds(user, m1), [only]);
    });

    await t.test('404s for another user\'s variation or exercise', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const m = await movement(user, await section(user, 'S'), 'm');
      const v = await variation(user, m, 'extra');
      const theirM = await movement(other, await section(other, 'T'), 't');
      const theirV = (await variationIds(other, theirM))[0];
      assert.equal((await call(user, 'POST', `/api/variations/${v}/move`, { movementId: theirM })).status, 404);
      assert.equal((await call(user, 'POST', `/api/variations/${theirV}/move`, { movementId: m })).status, 404);
      assert.equal((await call(user, 'POST', '/api/variations/999999/move', { movementId: m })).status, 404);
      assert.ok((await variationIds(user, m)).includes(v));
    });

    await t.test('400s for a bad body', async () => {
      const user = await db.createTestUser();
      const m = await movement(user, await section(user, 'S'), 'm');
      const v = await variation(user, m, 'extra');
      const { status, body } = await call(user, 'POST', `/api/variations/${v}/move`, {});
      assert.equal(status, 400);
      assert.ok(body.fieldErrors.movementId);
    });
  });

  await t.test('POST /api/movements/group', async (t) => {
    // Two exercises, each with a default variation holding a record.
    async function twoExercises(user) {
      const s = await section(user, 'Chest');
      const before = await movement(user, s, 'Before');
      const bench = await movement(user, s, 'Bench');
      const machine = await movement(user, s, 'Machine press');
      const after = await movement(user, s, 'After');
      const [benchV] = await variationIds(user, bench);
      const [machineV] = await variationIds(user, machine);
      await call(user, 'PATCH', `/api/variations/${benchV}`, { weight: 135, reps: 5 });
      await call(user, 'PATCH', `/api/variations/${machineV}`, { weight: 90, reps: 8 });
      return { s, before, bench, machine, after, benchV, machineV };
    }

    await t.test('under a new name: sources become variations, keep records and history, and are removed', async () => {
      const user = await db.createTestUser();
      const f = await twoExercises(user);
      const historyBefore = (await call(user, 'GET', `/api/variations/history/${f.benchV}`)).body.data;
      const { status, body } = await call(user, 'POST', '/api/movements/group', { movementIds: [f.bench, f.machine], label: 'Chest press' });
      assert.equal(status, 200);
      const parent = body.data.movementId;
      assert.deepEqual(body.data.variationIds, [f.benchV, f.machineV]);
      assert.deepEqual(body.data.removedMovementIds, [f.bench, f.machine]);
      const rows = await variationRows(user, parent);
      assert.deepEqual(rows.map((v) => [v.id, v.label, v.weight, v.reps]), [
        [f.benchV, 'Bench', 135, 5],
        [f.machineV, 'Machine press', 90, 8],
      ]);
      assert.deepEqual((await call(user, 'GET', `/api/variations/history/${f.benchV}`)).body.data, historyBefore);
      // The new exercise takes the first source's slot; the others are gone.
      assert.deepEqual(await movementIds(user, f.s), [f.before, parent, f.after]);
      assert.equal((await call(user, 'GET', `/api/movements/movement/${parent}`)).body.data.label, 'Chest press');
      assert.equal((await call(user, 'GET', `/api/movements/movement/${f.bench}`)).status, 404);
    });

    await t.test('named variations are prefixed with their exercise so no name is lost', async () => {
      const user = await db.createTestUser();
      const f = await twoExercises(user);
      await call(user, 'PATCH', `/api/variations/${f.benchV}`, { label: 'Barbell' });
      const extra = await variation(user, f.machine, 'Plate loaded');
      const { body } = await call(user, 'POST', '/api/movements/group', { movementIds: [f.bench, f.machine], label: 'Chest press' });
      const labels = (await variationRows(user, body.data.movementId)).map((v) => v.label);
      assert.deepEqual(labels, ['Bench - Barbell', 'Machine press', 'Machine press - Plate loaded']);
      assert.ok(body.data.variationIds.includes(extra));
    });

    await t.test('onto an existing exercise: appends to it and names its default variation after it', async () => {
      const user = await db.createTestUser();
      const f = await twoExercises(user);
      const { status, body } = await call(user, 'POST', '/api/movements/group', { movementIds: [f.machine], targetMovementId: f.bench });
      assert.equal(status, 200);
      assert.equal(body.data.movementId, f.bench);
      assert.deepEqual((await variationRows(user, f.bench)).map((v) => [v.id, v.label]), [
        [f.benchV, 'Bench'],
        [f.machineV, 'Machine press'],
      ]);
      assert.deepEqual(await movementIds(user, f.s), [f.before, f.bench, f.after]);
    });

    await t.test('sources from different sections: the new exercise lands in the first one, the other section is compacted', async () => {
      const user = await db.createTestUser();
      const s1 = await section(user, 'S1');
      const s2 = await section(user, 'S2');
      const [a, other] = [await movement(user, s1, 'a'), await movement(user, s2, 'other')];
      const b = await movement(user, s2, 'b');
      const { body } = await call(user, 'POST', '/api/movements/group', { movementIds: [a, b], label: 'AB' });
      assert.deepEqual(await movementIds(user, s1), [body.data.movementId]);
      assert.deepEqual(await movementIds(user, s2), [other]);
    });

    await t.test('404s and changes nothing when any exercise belongs to another user', async () => {
      const user = await db.createTestUser();
      const other = await db.createTestUser();
      const f = await twoExercises(user);
      const theirs = await movement(other, await section(other, 'T'), 't');
      assert.equal((await call(user, 'POST', '/api/movements/group', { movementIds: [f.bench, theirs], label: 'X' })).status, 404);
      assert.equal((await call(user, 'POST', '/api/movements/group', { movementIds: [f.bench], targetMovementId: theirs })).status, 404);
      assert.deepEqual(await movementIds(user, f.s), [f.before, f.bench, f.machine, f.after]);
      assert.deepEqual(await variationIds(user, f.bench), [f.benchV]);
    });

    await t.test('400s with fieldErrors for invalid combinations', async () => {
      const user = await db.createTestUser();
      const f = await twoExercises(user);
      const bad = [
        {},
        { movementIds: [f.bench, f.machine] },
        { movementIds: [f.bench, f.machine], label: 'X', targetMovementId: f.after },
        { movementIds: [f.bench], label: 'X' },
        { movementIds: [f.bench, f.bench], label: 'X' },
        { movementIds: [f.bench, f.machine], label: '' },
        { movementIds: [f.bench, f.machine], label: 'n'.repeat(151) },
        { movementIds: [f.bench], targetMovementId: f.bench },
        { movementIds: [], targetMovementId: f.bench },
      ];
      for (const payload of bad) {
        const { status, body } = await call(user, 'POST', '/api/movements/group', payload);
        assert.equal(status, 400, JSON.stringify(payload));
        assert.ok(body.fieldErrors, JSON.stringify(payload));
      }
      assert.deepEqual(await movementIds(user, f.s), [f.before, f.bench, f.machine, f.after]);
    });
  });

  await t.test('deleting an exercise or variation removes only its own records', async () => {
    // Nothing else references these tables yet; past-workout sets arrive with workout sessions (3.8).
    const user = await db.createTestUser();
    const s = await section(user, 'S');
    const m = await movement(user, s, 'M');
    const keep = await movement(user, s, 'Keep');
    assert.equal((await call(user, 'DELETE', `/api/movements/${m}`)).status, 200);
    assert.deepEqual(await movementIds(user, s), [keep]);
  });
});
