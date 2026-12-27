// The variation view over real HTTP: record resets, history points (manual and workout sets as one
// list), chart data, the records board fields, the summary card and the other readers of history.
// Run with: DB_NAME=workout_log_test_s39 node --test tests/variationView.test.js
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

const DAY = 86_400_000;
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

test('variation view', async (t) => {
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
  app.use('/api/workouts', db.requireTs('routes/workoutSessions.ts').default);
  app.use('/api/sets', db.requireTs('routes/sets.ts').default);
  app.use('/api/history', db.requireTs('routes/history.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = (user, method, path, body) => request(baseUrl, method, path, user.authHeader(), body ?? (method === 'GET' ? undefined : {}));
  const one = async (sql, params = []) => (await pool.query(sql, params))[0][0];

  async function board(user) {
    const sectionId = (await call(user, 'POST', '/api/sections', { label: 'Chest' })).body.data.sectionId;
    const movementId = (await call(user, 'POST', `/api/movements/${sectionId}`, { label: 'Bench Press' })).body.data.movementId;
    const variationId = (await call(user, 'POST', `/api/variations/${movementId}`, { label: 'Barbell', reps: 0 })).body.data.variationId;
    return { sectionId, movementId, variationId };
  }
  const record = (user, variationId, body) => call(user, 'POST', `/api/variations/${variationId}/history`, body);
  const view = async (user, variationId) => (await call(user, 'GET', `/api/variations/${variationId}/history`)).body.data;
  // A past-dated manual point, inserted directly so tests can order points around a reset.
  const insertPoint = async (variationId, weight, reps, date, extra = {}) => {
    const [r] = await pool.query(
      "INSERT INTO variation_history (variation_id, weight, reps, date, measure_type) VALUES (?, ?, ?, ?, ?)",
      [variationId, weight, reps, date, extra.type ?? 'weight_reps'],
    );
    return r.insertId;
  };

  await t.test('record set creates a manual point and the record follows the rule', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const first = await record(user, variationId, { weight: 100, reps: 5, date: isoDay(-2) });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.point.was_pr, false);
    assert.equal(first.body.data.point.source, null);
    assert.equal(first.body.data.record.weight, 100);
    const second = await record(user, variationId, { weight: 110, reps: 3, note: 'felt good' });
    assert.equal(second.body.data.point.was_pr, true);
    assert.equal(second.body.data.record.weight, 110);

    const data = await view(user, variationId);
    assert.equal(data.variation.name, 'Barbell');
    assert.equal(data.variation.movement, 'Bench Press');
    assert.equal(data.variation.section, 'Chest');
    assert.equal(data.variation.measure_type, 'weight_reps');
    assert.equal(data.est_1rm, 121);
    assert.equal(data.points.length, 2);
    assert.ok(data.points[0].date >= data.points[1].date, 'newest first');
    assert.equal(data.points.every((p) => p.before_reset === false), true);

    assert.equal((await record(user, variationId, { weight: 100 })).status, 400, 'reps are required for weight x reps');
    assert.equal((await record(user, variationId, { weight: 100, reps: 5, duration_s: 4 })).status, 400);
    assert.equal((await record(user, variationId, { weight: 100, reps: 5, date: isoDay(5) })).status, 400, 'future dates are rejected');
  });

  await t.test('weights cross the history endpoints in the lift unit', async () => {
    const user = await db.createTestUser();
    await pool.query("UPDATE users SET lift_unit = 'kg' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const { variationId } = await board(user);
    const made = await record(user, variationId, { weight: 100, reps: 1 });
    assert.equal(made.body.data.point.weight, 100);
    const stored = await one('SELECT weight FROM variation_history WHERE variation_id = ?', [variationId]);
    assert.ok(Math.abs(stored.weight - 220.462) < 0.01);
    assert.equal((await view(user, variationId)).points[0].weight, 100);
  });

  await t.test('reset record: points before it are kept but stop counting, and undo restores them', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    await insertPoint(variationId, 200, 3, new Date(Date.now() - 10 * DAY));
    await insertPoint(variationId, 150, 5, new Date(Date.now() - 5 * DAY));
    await call(user, 'POST', `/api/variations/${variationId}/history`, { weight: 120, reps: 5, date: isoDay(-3) });
    assert.equal((await view(user, variationId)).record.weight, 200);

    const reset = await call(user, 'POST', `/api/variations/${variationId}/reset-record`);
    assert.equal(reset.status, 201);
    assert.equal(reset.body.data.reset.reason, 'manual');
    assert.equal(reset.body.data.record, null);
    let data = await view(user, variationId);
    assert.equal(data.record, null);
    assert.equal(data.est_1rm, null);
    assert.equal(data.resets.length, 1);
    assert.equal(data.points.length, 3, 'older points are kept');
    assert.equal(data.points.every((p) => p.before_reset), true);

    // A set recorded right after the reset sets the new starting record: a baseline, not a PR.
    const fresh = await record(user, variationId, { weight: 80, reps: 8 });
    assert.equal(fresh.body.data.record.weight, 80);
    assert.equal(fresh.body.data.point.was_pr, false);
    assert.equal(fresh.body.data.point.before_reset, false);
    assert.equal((await record(user, variationId, { weight: 85, reps: 5 })).body.data.point.was_pr, true);
    data = await view(user, variationId);
    assert.equal(data.est_1rm, Math.round(80 * (1 + 8 / 30)) > Math.round(85 * (1 + 5 / 30)) ? Math.round(80 * (1 + 8 / 30)) : Math.round(85 * (1 + 5 / 30)));
    assert.equal(data.points.filter((p) => p.before_reset).length, 3);

    const undo = await call(user, 'DELETE', `/api/variations/${variationId}/reset-record/${reset.body.data.reset.reset_id}`);
    assert.equal(undo.status, 200);
    assert.equal(undo.body.data.record.weight, 200);
    assert.equal((await view(user, variationId)).resets.length, 0);
    assert.equal((await call(user, 'DELETE', `/api/variations/${variationId}/reset-record/${reset.body.data.reset.reset_id}`)).status, 404);
  });

  await t.test('changing the measure type inserts a type_change reset, the same type does not', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    await record(user, variationId, { weight: 100, reps: 5 });
    assert.equal((await call(user, 'PATCH', `/api/variations/${variationId}`, { measure_type: 'weight_reps' })).status, 200);
    assert.equal((await view(user, variationId)).resets.length, 0);

    assert.equal((await call(user, 'PATCH', `/api/variations/${variationId}`, { measure_type: 'time' })).status, 200);
    let data = await view(user, variationId);
    assert.equal(data.resets.length, 1);
    assert.equal(data.resets[0].reason, 'type_change');
    assert.equal(data.record, null);
    assert.equal(data.est_1rm, null);
    assert.equal(data.points.length, 1, 'existing points keep their own type');
    assert.equal(data.points[0].measure_type, 'weight_reps');

    const plank = await record(user, variationId, { duration_s: 60 });
    assert.equal(plank.status, 201);
    assert.equal(plank.body.data.record.duration_s, 60);
    assert.equal((await record(user, variationId, { weight: 100, reps: 5 })).status, 400);

    // Changing back resets again and the old weight x reps point still does not count.
    await call(user, 'PATCH', `/api/variations/${variationId}`, { measure_type: 'weight_reps' });
    data = await view(user, variationId);
    assert.equal(data.resets.length, 2);
    assert.equal(data.record, null);
  });

  await t.test('a workout set is the same row as its history point', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    await pool.query("UPDATE users SET time_zone = 'America/New_York' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    await pool.query("INSERT INTO splits (user_uuid, label) VALUES (UUID_TO_BIN(?), 'Push')", [user.uuid]);
    const split = await one('SELECT split_id FROM splits LIMIT 1');
    const workout = (await call(user, 'POST', '/api/workouts/start', { split_id: split.split_id })).body.data;
    const card = (await call(user, 'POST', `/api/workouts/${workout.id}/exercises`, { variation_id: variationId })).body.data;
    const set = (await call(user, 'POST', `/api/workouts/${workout.id}/exercises/${card.id}/sets`, { weight: 100, reps: 5 })).body.data.set;

    let data = await view(user, variationId);
    assert.equal(data.points.length, 1);
    assert.equal(data.points[0].history_id, set.id);
    assert.equal(data.points[0].source.workout_id, workout.id);
    assert.equal(data.points[0].source.split_label, 'Push');

    const patched = await call(user, 'PATCH', `/api/history/${set.id}`, { weight: 120 });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.record.weight, 120);
    const viaWorkout = (await call(user, 'GET', `/api/workouts/${workout.id}`)).body.data;
    assert.equal(viaWorkout.exercises[0].sets[0].weight, 120, 'the card sees the edit');
    assert.equal((await call(user, 'PATCH', `/api/history/${set.id}`, { date: isoDay(-1) })).status, 400, 'a set is dated by its workout');

    assert.equal((await call(user, 'DELETE', `/api/history/${set.id}`)).status, 200);
    assert.equal((await view(user, variationId)).points.length, 0);
    assert.equal((await view(user, variationId)).record, null);
    assert.equal((await call(user, 'DELETE', `/api/history/${set.id}`)).status, 404);
    const restored = await call(user, 'POST', `/api/history/${set.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.record.weight, 120);

    // The other way round: a set edited on its card shows in the history list.
    await call(user, 'PATCH', `/api/sets/${set.id}`, { weight: 130 });
    assert.equal((await view(user, variationId)).points[0].weight, 130);
    // Detached from its variation, the set is still reachable through its workout.
    await pool.query('UPDATE variation_history SET variation_id = NULL WHERE history_id = ?', [set.id]);
    const detached = await call(user, 'PATCH', `/api/history/${set.id}`, { reps: 6 });
    assert.equal(detached.status, 200);
    assert.equal(detached.body.data.record, null);
  });

  await t.test('manual points can be edited, deleted and restored; the record recalculates', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const a = (await record(user, variationId, { weight: 100, reps: 5, date: isoDay(-4) })).body.data.point;
    const b = (await record(user, variationId, { weight: 130, reps: 2, date: isoDay(-2) })).body.data.point;
    assert.equal(b.was_pr, true);

    const moved = await call(user, 'PATCH', `/api/history/${b.history_id}`, { date: isoDay(-6), note: 'typo fixed' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.point.note, 'typo fixed');
    assert.equal(moved.body.data.point.was_pr, false, 'dated before the 100 now, so it is the baseline');
    assert.equal(moved.body.data.record.weight, 130);

    const del = await call(user, 'DELETE', `/api/history/${b.history_id}`);
    assert.equal(del.body.data.record.weight, 100);
    assert.equal((await view(user, variationId)).points.length, 1);
    assert.equal((await call(user, 'POST', `/api/history/${b.history_id}/restore`)).body.data.record.weight, 130);
    assert.equal((await call(user, 'PATCH', `/api/history/${a.history_id}`, { weight: -1 })).status, 400);
  });

  await t.test('ownership: another user gets 404 everywhere', async () => {
    const owner = await db.createTestUser();
    const other = await db.createTestUser();
    const { variationId } = await board(owner);
    const point = (await record(owner, variationId, { weight: 100, reps: 5 })).body.data.point;
    const reset = (await call(owner, 'POST', `/api/variations/${variationId}/reset-record`)).body.data.reset;
    for (const [method, path, body] of [
      ['GET', `/api/variations/${variationId}/history`],
      ['GET', `/api/variations/${variationId}/chart`],
      ['POST', `/api/variations/${variationId}/history`, { weight: 1, reps: 1 }],
      ['POST', `/api/variations/${variationId}/reset-record`],
      ['DELETE', `/api/variations/${variationId}/reset-record/${reset.reset_id}`],
      ['PATCH', `/api/history/${point.history_id}`, { weight: 1 }],
      ['DELETE', `/api/history/${point.history_id}`],
      ['POST', `/api/history/${point.history_id}/restore`],
    ]) {
      assert.equal((await call(other, method, path, body)).status, 404, `${method} ${path}`);
    }
  });

  await t.test('chart: one point per local day by default, every set with all_sets=1, pre-reset flagged', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const day = new Date(Date.now() - 20 * DAY);
    day.setUTCHours(10, 0, 0, 0);
    await insertPoint(variationId, 100, 5, day);
    await insertPoint(variationId, 120, 3, new Date(day.getTime() + 600_000));
    await insertPoint(variationId, 110, 8, new Date(day.getTime() + 1_200_000));
    await insertPoint(variationId, 130, 1, new Date(day.getTime() + 5 * DAY));
    await call(user, 'POST', `/api/variations/${variationId}/reset-record`);
    await record(user, variationId, { weight: 90, reps: 5 });

    const byDay = (await call(user, 'GET', `/api/variations/${variationId}/chart`)).body.data;
    assert.equal(byDay.points.length, 3);
    assert.deepEqual(byDay.points.map((p) => p.weight), [120, 130, 90]);
    assert.deepEqual(byDay.points.map((p) => p.before_reset), [true, true, false]);
    assert.equal(byDay.points[0].est_1rm, 132);
    assert.equal(byDay.resets.length, 1);
    const all = (await call(user, 'GET', `/api/variations/${variationId}/chart?all_sets=1`)).body.data;
    assert.equal(all.points.length, 5);
    assert.ok(all.points.every((p) => p.history_id));
    assert.equal((await call(user, 'GET', `/api/variations/${variationId}/chart?all_sets=2`)).status, 400);
  });

  await t.test('records board: measure type, record, est. 1RM, note flag and recent records', async () => {
    const user = await db.createTestUser();
    const { variationId, movementId } = await board(user);
    const oldId = (await call(user, 'POST', `/api/variations/${movementId}`, { label: 'Machine', reps: 0 })).body.data.variationId;
    await call(user, 'PATCH', `/api/variations/${oldId}`, { notes: 'seat 4' });
    await insertPoint(oldId, 50, 10, new Date(Date.now() - 30 * DAY));
    await pool.query('UPDATE variations SET weight = 50, reps = 10, date = ?, record_history_id = (SELECT MAX(history_id) FROM variation_history) WHERE variation_id = ?', [new Date(Date.now() - 30 * DAY), oldId]);
    await record(user, variationId, { weight: 100, reps: 5 });

    const tree = (await call(user, 'GET', '/api/sections/tree')).body.data;
    const variations = tree[0].movements[0].variations;
    const fresh = variations.find((v) => v.id === variationId);
    const old = variations.find((v) => v.id === oldId);
    assert.equal(fresh.measure_type, 'weight_reps');
    assert.equal(fresh.record.weight, 100);
    assert.equal(fresh.est_1rm, 117);
    assert.equal(fresh.record_is_new, true);
    assert.equal(fresh.has_note, false);
    assert.equal(old.has_note, true);
    assert.equal(old.record_is_new, false);
    assert.equal(old.est_1rm, 67);
    assert.equal(fresh.weight, 100, 'existing fields stay');

    await call(user, 'POST', `/api/variations/${variationId}/reset-record`);
    const after = (await call(user, 'GET', '/api/sections/tree')).body.data[0].movements[0].variations.find((v) => v.id === variationId);
    assert.equal(after.record, null);
    assert.equal(after.est_1rm, null);
    assert.equal(after.record_is_new, false);
  });

  await t.test('summary card: this week, streak, 8 weeks and split balance in the user zone', async () => {
    const user = await db.createTestUser();
    await pool.query("UPDATE users SET time_zone = 'Pacific/Auckland' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const { getWorkoutSummary } = db.requireTs('services/workouts/summary.ts');
    const empty = await getWorkoutSummary(user.uuid, new Date('2026-12-23T12:00:00Z'));
    assert.equal(empty.streak_weeks, 0);
    assert.equal(empty.weeks.length, 8);
    assert.deepEqual(empty.this_week.days, [false, false, false, false, false, false, false]);

    const add = (iso, label, extra = '') => pool.query(
      `INSERT INTO workouts (user_uuid, split_label, started_at, ended_at, deleted_at) VALUES (UUID_TO_BIN(?), ?, ?, ?, ${extra || 'NULL'})`,
      [user.uuid, label, new Date(iso), new Date(new Date(iso).getTime() + 3_600_000)],
    );
    // Auckland is UTC+13 in December: 2026-12-27 21:00Z is Monday 2026-12-28 locally.
    await add('2026-12-27T21:00:00Z', 'Push');
    await add('2026-12-17T20:00:00Z', 'Pull');
    await add('2026-12-09T20:00:00Z', 'Push');
    await add('2026-11-01T20:00:00Z', 'Legs');
    await add('2026-12-20T20:00:00Z', 'Legs', 'NOW()');

    const s = await getWorkoutSummary(user.uuid, new Date('2026-12-29T00:00:00Z'));
    assert.equal(s.this_week.count, 1);
    assert.deepEqual(s.this_week.days, [true, false, false, false, false, false, false]);
    assert.equal(s.weeks.length, 8);
    assert.equal(s.weeks[7].week_start, '2026-12-28');
    assert.equal(s.weeks[7].count, 1);
    assert.deepEqual(s.weeks.slice(4, 8).map((w) => w.count), [1, 1, 0, 1]);
    assert.equal(s.streak_weeks, 1, 'the deleted workout does not bridge the week of Dec 21');
    assert.deepEqual(s.split_balance, [{ split_label: 'Push', count: 2 }, { split_label: 'Pull', count: 1 }]);

    // This week empty: the streak counts back from last week.
    const idle = await getWorkoutSummary(user.uuid, new Date('2026-12-26T00:00:00Z'));
    assert.equal(idle.this_week.count, 0);
    const res = await call(user, 'GET', '/api/workouts/summary');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.data.weeks));
  });

  await t.test('other readers: assistant history, export and tool usage skip deleted points and include new columns', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const keep = (await record(user, variationId, { weight: 100, reps: 5, note: 'keep' })).body.data.point;
    const gone = (await record(user, variationId, { weight: 140, reps: 1 })).body.data.point;
    await call(user, 'DELETE', `/api/history/${gone.history_id}`);

    const tools = db.requireTs('services/agent/tools/workouts.ts');
    const entries = await tools.listVariationHistory(user.uuid, String(variationId));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].note, 'keep');
    assert.equal(entries[0].measure_type, 'weight_reps');
    assert.equal(entries[0].history_id, keep.history_id);

    await call(user, 'POST', `/api/variations/${variationId}/reset-record`);
    const { buildExport } = db.requireTs('services/auth/accountData.ts');
    const data = await buildExport(user.uuid);
    const exported = data.workouts[0].movements[0].variations.find((v) => v.label === 'Barbell');
    assert.equal(exported.history.length, 1);
    assert.equal(exported.history[0].note, 'keep');
    assert.equal(exported.resets.length, 1);
    assert.deepEqual(Object.keys(data.workoutLog).sort(), ['detachedSets', 'splits', 'workoutExercises', 'workouts']);

    const { getToolUsage } = db.requireTs('services/admin/toolUsage.ts');
    const today = isoDay(0);
    const usage = await getToolUsage(isoDay(-7), today, user.uuid);
    assert.ok(usage.totals.workouts >= 1);
    await pool.query('UPDATE variation_history SET deleted_at = NOW() WHERE history_id = ?', [keep.history_id]);
    await pool.query('UPDATE variations SET date = ?', [new Date(Date.now() - 60 * DAY)]);
    assert.equal((await getToolUsage(isoDay(-7), today, user.uuid)).totals.workouts, 0, 'deleted points are not activity');
  });
});
