// Workout sessions over real HTTP against a real schema: splits, workouts, exercise cards, sets, the
// record rule, forgotten workouts, soft delete, record-board deletes and maintenance.
// Run with: DB_NAME=workout_log_test_sessions node --test tests/workoutSessions.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const HOUR = 3_600_000;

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

test('workout sessions', async (t) => {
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
  app.use('/api/splits', db.requireTs('routes/splits.ts').default);
  app.use('/api/workouts', db.requireTs('routes/workoutSessions.ts').default);
  app.use('/api/sets', db.requireTs('routes/sets.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();
  const jobs = require('../scripts/maintenance');
  const { deleteAccount } = db.requireTs('services/auth/accountData.ts');

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const call = (user, method, path, body) => request(baseUrl, method, path, user.authHeader(), body ?? (method === 'GET' ? undefined : {}));
  const one = async (sql, params = []) => (await pool.query(sql, params))[0][0];

  // Builds a muscle group > exercise > variation and returns their ids.
  async function board(user, names = {}) {
    const sectionId = (await call(user, 'POST', '/api/sections', { label: names.section ?? 'Chest' })).body.data.sectionId;
    const movementId = (await call(user, 'POST', `/api/movements/${sectionId}`, { label: names.movement ?? 'Bench Press' })).body.data.movementId;
    const variationId = (await call(user, 'POST', `/api/variations/${movementId}`, { label: names.variation ?? 'Barbell', reps: 0 })).body.data.variationId;
    return { sectionId, movementId, variationId };
  }
  const addVariation = async (user, movementId, label) =>
    (await call(user, 'POST', `/api/variations/${movementId}`, { label, reps: 0 })).body.data.variationId;
  const setType = (user, variationId, measure_type) => call(user, 'PATCH', `/api/variations/${variationId}`, { measure_type });
  const start = (user, body) => call(user, 'POST', '/api/workouts/start', body ?? {});
  const addCard = async (user, workoutId, variationId) =>
    (await call(user, 'POST', `/api/workouts/${workoutId}/exercises`, { variation_id: variationId })).body.data;
  const logSet = (user, workoutId, cardId, body) => call(user, 'POST', `/api/workouts/${workoutId}/exercises/${cardId}/sets`, body);
  const variationRow = (variationId) => one('SELECT weight, reps, record_duration_s, record_distance_m, record_history_id, measure_type FROM variations WHERE variation_id = ?', [variationId]);
  const getWorkout = async (user, id) => (await call(user, 'GET', `/api/workouts/${id}`)).body.data;
  const makeSplit = async (user, label) => (await call(user, 'POST', '/api/splits', { label })).body.data;

  // A running workout with one card, ready for sets.
  async function running(user, variationId, startBody) {
    const workout = (await start(user, startBody)).body.data;
    const card = await addCard(user, workout.id, variationId);
    return { workoutId: workout.id, cardId: card.id };
  }

  await t.test('weight x reps: heavier always wins, a lighter set never does, ties are not PRs', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);
    const log = async (weight, reps) => (await logSet(user, workoutId, cardId, { weight, reps })).body.data;

    const first = await log(100, 5);
    assert.equal(first.set.is_pr, false, 'the first set is the baseline, not a PR');
    assert.equal(first.best.weight, 100);
    const lighter = await log(90, 10);
    assert.equal(lighter.set.is_pr, false);
    assert.equal(lighter.best.weight, 100);
    assert.equal(lighter.best.reps, 5);
    assert.equal((await log(100, 6)).set.is_pr, true);
    const heavy = await log(120, 1);
    assert.equal(heavy.set.is_pr, true, 'more weight wins whatever the reps');
    assert.equal(heavy.best.weight, 120);
    const tie = await log(120, 1);
    assert.equal(tie.set.is_pr, false);
    assert.equal(tie.best.weight, 120);
    assert.equal((await log(110, 20)).set.is_pr, false);

    const row = await variationRow(variationId);
    assert.equal(row.weight, 120);
    assert.equal(row.reps, 1);
    // The tie did not take over the record: it still points at the first 120 x 1.
    const recordPoint = await one('SELECT position FROM variation_history WHERE history_id = ?', [row.record_history_id]);
    assert.equal(recordPoint.position, 3);
    const variation = (await call(user, 'GET', `/api/variations/variation/${variationId}`)).body.data;
    assert.equal(variation.weight, 120);
    const workout = await getWorkout(user, workoutId);
    assert.equal(workout.pr_count, 2);
    assert.equal(workout.set_count, 6);
    assert.equal(workout.exercises[0].best.weight, 120);
  });

  await t.test('half reps and decimal weights are kept exactly', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);
    const { set, best } = (await logSet(user, workoutId, cardId, { weight: 102.5, reps: 8.5 })).body.data;
    assert.equal(set.reps, 8.5);
    assert.equal(set.weight, 102.5);
    assert.equal(best.reps, 8.5);
    assert.equal((await variationRow(variationId)).reps, 8.5);
    const more = (await logSet(user, workoutId, cardId, { weight: 102.5, reps: 9 })).body.data;
    assert.equal(more.set.is_pr, true);
  });

  await t.test('bodyweight x reps: added load wins, assisted is negative, empty load is zero', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user, { movement: 'Pull-Up' });
    assert.equal((await setType(user, variationId, 'bodyweight_reps')).status, 200);
    const { workoutId, cardId } = await running(user, variationId);
    const log = async (body) => (await logSet(user, workoutId, cardId, body)).body.data;

    assert.equal((await log({ weight: -40, reps: 8 })).set.is_pr, false);
    assert.equal((await log({ weight: -30, reps: 5 })).set.is_pr, true, '-30 beats -40');
    assert.equal((await log({ reps: 3 })).set.is_pr, true, 'no load beats assisted');
    assert.equal((await log({ weight: 0, reps: 3 })).set.is_pr, false, 'empty load is 0, so 0 x 3 ties');
    assert.equal((await log({ weight: 0, reps: 4 })).set.is_pr, true);
    const loaded = await log({ weight: 25, reps: 1 });
    assert.equal(loaded.set.is_pr, true);
    assert.equal(loaded.best.weight, 25);
    assert.equal(loaded.best.measure_type, 'bodyweight_reps');
  });

  await t.test('time and distance records', async () => {
    const user = await db.createTestUser();
    const { movementId, variationId: plank } = await board(user, { movement: 'Plank', variation: 'Front' });
    const carry = await addVariation(user, movementId, 'Farmer carry');
    await setType(user, plank, 'time');
    await setType(user, carry, 'distance');
    const workout = (await start(user)).body.data;
    const plankCard = await addCard(user, workout.id, plank);
    const carryCard = await addCard(user, workout.id, carry);
    assert.equal(plankCard.measure_type, 'time');

    const timed = async (s) => (await logSet(user, workout.id, plankCard.id, { duration_s: s })).body.data;
    assert.equal((await timed(60)).set.is_pr, false);
    assert.equal((await timed(45)).set.is_pr, false);
    const longer = await timed(75.5);
    assert.equal(longer.set.is_pr, true);
    assert.equal(longer.best.duration_s, 75.5);
    assert.equal((await variationRow(plank)).record_duration_s, 75.5);

    const carried = async (body) => (await logSet(user, workout.id, carryCard.id, body)).body.data;
    assert.equal((await carried({ distance_m: 40 })).set.is_pr, false);
    assert.equal((await carried({ distance_m: 60 })).set.is_pr, true);
    assert.equal((await carried({ distance_m: 30, weight: 50 })).set.is_pr, true, 'more carried weight wins');
    const further = await carried({ distance_m: 35, weight: 50 });
    assert.equal(further.set.is_pr, true);
    assert.equal(further.best.distance_m, 35);
    assert.equal(further.best.weight, 50);
  });

  await t.test('sets are validated by the exercise measure type', async () => {
    const user = await db.createTestUser();
    const { movementId, variationId } = await board(user);
    const bw = await addVariation(user, movementId, 'Bodyweight');
    const timeV = await addVariation(user, movementId, 'Timed');
    const dist = await addVariation(user, movementId, 'Carry');
    await setType(user, bw, 'bodyweight_reps');
    await setType(user, timeV, 'time');
    await setType(user, dist, 'distance');
    const workout = (await start(user)).body.data;
    const card = async (v) => (await addCard(user, workout.id, v)).id;
    const [wr, bwCard, tCard, dCard] = [await card(variationId), await card(bw), await card(timeV), await card(dist)];

    const bad = async (cardId, body, field) => {
      const res = await logSet(user, workout.id, cardId, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.ok(field in res.body.fieldErrors, `${JSON.stringify(body)} should flag ${field}: ${JSON.stringify(res.body)}`);
    };
    await bad(wr, { weight: 100 }, 'reps');
    await bad(wr, { reps: 5 }, 'weight');
    await bad(wr, { weight: 100, reps: 0 }, 'reps');
    await bad(wr, { weight: -5, reps: 5 }, 'weight');
    await bad(wr, { weight: 100, reps: -1 }, 'reps');
    await bad(wr, { weight: 100, reps: 5, duration_s: 30 }, 'duration_s');
    await bad(wr, { weight: 'heavy', reps: 5 }, 'weight');
    await bad(bwCard, { weight: -20 }, 'reps');
    await bad(bwCard, { reps: 0 }, 'reps');
    await bad(tCard, { duration_s: 0 }, 'duration_s');
    await bad(tCard, {}, 'duration_s');
    await bad(tCard, { duration_s: 30, reps: 3 }, 'reps');
    await bad(dCard, { weight: 10 }, 'distance_m');
    await bad(dCard, { distance_m: 20, weight: -5 }, 'weight');
    await bad(dCard, { distance_m: 20, reps: 4 }, 'reps');
    assert.equal((await logSet(user, workout.id, wr, { weight: 100, reps: 5, bogus: 1 })).status, 400);

    assert.equal((await logSet(user, workout.id, bwCard, { weight: -20.5, reps: 6.5 })).status, 201);
    assert.equal((await logSet(user, workout.id, dCard, { distance_m: 20 })).status, 201);
    assert.equal((await logSet(user, workout.id, wr, { weight: 0, reps: 5, note: 'bar only' })).status, 201);
    assert.equal((await getWorkout(user, workout.id)).exercises[0].sets[0].note, 'bar only');
  });

  await t.test('one workout runs at a time, and finishing frees the slot', async () => {
    const user = await db.createTestUser();
    const other = await db.createTestUser();
    const first = await start(user);
    assert.equal(first.status, 201);
    assert.equal(first.body.data.running, true);
    assert.equal(first.body.data.logged_past, false);
    const again = await start(user);
    assert.equal(again.status, 409);
    assert.equal(again.body.workout_id, first.body.data.id);
    assert.equal((await start(other)).status, 201);

    const active = (await call(user, 'GET', '/api/workouts/active')).body.data;
    assert.equal(active.id, first.body.data.id);
    const finished = await call(user, 'POST', `/api/workouts/${first.body.data.id}/finish`);
    assert.equal(finished.status, 200);
    assert.equal(finished.body.data.running, false);
    assert.equal(finished.body.data.confirm_duration, undefined);
    assert.equal((await call(user, 'GET', '/api/workouts/active')).body.data, null);
    assert.equal((await call(user, 'POST', `/api/workouts/${first.body.data.id}/finish`)).status, 409);
    assert.equal((await start(user)).status, 201);
  });

  await t.test('start on a split snapshots its label; same_as_last copies the last workout as empty cards', async () => {
    const user = await db.createTestUser();
    const { movementId, variationId: bench } = await board(user);
    const incline = await addVariation(user, movementId, 'Incline');
    const fly = await addVariation(user, movementId, 'Fly');
    const push = await makeSplit(user, 'Push');
    const pull = await makeSplit(user, 'Pull');

    const a = (await start(user, { split_id: push.id })).body.data;
    assert.equal(a.split_label, 'Push');
    const cardIncline = await addCard(user, a.id, incline);
    const cardBench = await addCard(user, a.id, bench);
    await addCard(user, a.id, fly);
    await logSet(user, a.id, cardIncline.id, { weight: 80, reps: 8 });
    await logSet(user, a.id, cardBench.id, { weight: 100, reps: 5 });
    await call(user, 'PUT', `/api/workouts/${a.id}/exercises/order`, { workout_exercise_ids: [cardBench.id, cardIncline.id, (await getWorkout(user, a.id)).exercises[2].id] });
    await call(user, 'POST', `/api/workouts/${a.id}/finish`);

    // A pull day with other exercises must not leak into Push.
    const p = (await start(user, { split_id: pull.id })).body.data;
    await addCard(user, p.id, fly);
    await call(user, 'POST', `/api/workouts/${p.id}/finish`);

    const b = await start(user, { split_id: push.id, same_as_last: true });
    assert.equal(b.status, 201);
    assert.deepEqual(b.body.data.exercises.map((e) => e.variation_id), [bench, incline, fly]);
    assert.ok(b.body.data.exercises.every((e) => e.sets.length === 0));
    assert.equal(b.body.data.set_count, 0);
    // The empty cards show what to beat: last time's top set and the record.
    assert.equal(b.body.data.exercises[0].last.weight, 100);
    assert.equal(b.body.data.exercises[0].best.weight, 100);
    assert.equal(b.body.data.exercises[2].last, null);
    await call(user, 'POST', `/api/workouts/${b.body.data.id}/finish`);

    const empty = await makeSplit(user, 'Legs');
    const c = await start(user, { split_id: empty.id, same_as_last: true });
    assert.equal(c.status, 201);
    assert.deepEqual(c.body.data.exercises, []);
    await call(user, 'POST', `/api/workouts/${c.body.data.id}/finish`);

    assert.equal((await start(user, { same_as_last: true })).status, 400);
    assert.equal((await start(user, { split_id: 999999999 })).status, 404);
    const stranger = await db.createTestUser();
    assert.equal((await start(stranger, { split_id: push.id })).status, 404);
    // Removing a deleted variation's card source: gone variations are skipped.
    await call(user, 'DELETE', `/api/variations/${fly}`);
    const d = (await start(user, { split_id: push.id, same_as_last: true })).body.data;
    assert.deepEqual(d.exercises.map((e) => e.variation_id), [bench, incline]);
  });

  await t.test('a logged past workout is dated in the user time zone and has no timer', async () => {
    const user = await db.createTestUser();
    await pool.query("UPDATE users SET time_zone = 'America/New_York' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const { variationId } = await board(user);
    const split = await makeSplit(user, 'Push');
    // A running workout does not block logging a past one.
    assert.equal((await start(user)).status, 201);

    const res = await call(user, 'POST', '/api/workouts/past', { date: '2026-03-10', start_time: '18:30', duration_min: 60, split_id: split.id });
    assert.equal(res.status, 201);
    const w = res.body.data;
    assert.equal(w.started_at, '2026-03-10T22:30:00.000Z');
    assert.equal(w.ended_at, '2026-03-10T23:30:00.000Z');
    assert.equal(w.duration_min, 60);
    assert.equal(w.logged_past, true);
    assert.equal(w.running, false);
    assert.equal(w.split_label, 'Push');

    const card = await addCard(user, w.id, variationId);
    const s1 = (await logSet(user, w.id, card.id, { weight: 100, reps: 5 })).body.data.set;
    const s2 = (await logSet(user, w.id, card.id, { weight: 105, reps: 5 })).body.data.set;
    assert.equal(s1.date, '2026-03-10T22:30:00.000Z');
    assert.ok(new Date(s2.date) > new Date(s1.date), 'sets keep chronological order');
    assert.ok(new Date(s2.date) < new Date(w.ended_at));
    assert.equal(s2.is_pr, true, 'a past workout updates records and PRs');
    assert.equal((await variationRow(variationId)).weight, 105);

    assert.equal((await call(user, 'POST', '/api/workouts/past', { date: '2999-01-01', start_time: '08:00', duration_min: 30 })).status, 400);
    assert.equal((await call(user, 'POST', '/api/workouts/past', { date: '2026-02-30', start_time: '08:00', duration_min: 30 })).status, 400);
    assert.equal((await call(user, 'POST', '/api/workouts/past', { date: '2026-03-10', start_time: '8am', duration_min: 30 })).status, 400);
    assert.equal((await call(user, 'POST', '/api/workouts/past', { date: '2026-03-10', start_time: '08:00', duration_min: 0 })).status, 400);
    assert.equal((await call(user, 'POST', '/api/workouts/past', { date: '2026-03-10', start_time: '08:00', duration_min: 30, split_id: 999999999 })).status, 404);
  });

  await t.test('finishing after more than 3 hours suggests the last set time', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);
    const setId = (await logSet(user, workoutId, cardId, { weight: 100, reps: 5 })).body.data.set.id;
    const startedAt = new Date(Date.now() - 5 * HOUR);
    const lastSet = new Date(Date.now() - 4 * HOUR);
    await pool.query('UPDATE workouts SET started_at = ? WHERE workout_id = ?', [startedAt, workoutId]);
    await pool.query('UPDATE variation_history SET date = ? WHERE history_id = ?', [lastSet, setId]);

    const res = await call(user, 'POST', `/api/workouts/${workoutId}/finish`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.running, false);
    assert.equal(new Date(res.body.data.confirm_duration.suggested_ended_at).getTime(), Math.round(lastSet.getTime() / 1000) * 1000);
    // Accepting the suggestion is a normal edit of the end time.
    const fixed = await call(user, 'PATCH', `/api/workouts/${workoutId}`, { ended_at: res.body.data.confirm_duration.suggested_ended_at });
    assert.equal(fixed.body.data.duration_min, 60);

    // With no sets the suggestion is the end time itself; a short workout asks nothing.
    const quiet = (await start(user)).body.data;
    await pool.query('UPDATE workouts SET started_at = ? WHERE workout_id = ?', [new Date(Date.now() - 4 * HOUR), quiet.id]);
    const longEmpty = await call(user, 'POST', `/api/workouts/${quiet.id}/finish`, {});
    assert.equal(longEmpty.body.data.confirm_duration.suggested_ended_at, longEmpty.body.data.ended_at);
    const short = (await start(user)).body.data;
    const shortDone = await call(user, 'POST', `/api/workouts/${short.id}/finish`, {});
    assert.equal(shortDone.body.data.confirm_duration, undefined);

    const early = (await start(user)).body.data;
    assert.equal((await call(user, 'POST', `/api/workouts/${early.id}/finish`, { ended_at: '2000-01-01T00:00:00.000Z' })).status, 400);
  });

  await t.test('a workout left running over 6 hours auto-finishes at its last set when next read', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);
    const setId = (await logSet(user, workoutId, cardId, { weight: 100, reps: 5 })).body.data.set.id;
    const startedAt = new Date(Date.now() - 7 * HOUR);
    const lastSet = new Date(Date.now() - 6.5 * HOUR);
    await pool.query('UPDATE workouts SET started_at = ? WHERE workout_id = ?', [startedAt, workoutId]);
    await pool.query('UPDATE variation_history SET date = ? WHERE history_id = ?', [lastSet, setId]);

    assert.equal((await call(user, 'GET', '/api/workouts/active')).body.data, null);
    const w = await getWorkout(user, workoutId);
    assert.equal(w.running, false);
    assert.equal(new Date(w.ended_at).getTime(), Math.round(lastSet.getTime() / 1000) * 1000);
    assert.equal(w.auto_finish.at, w.ended_at);
    const listed = (await call(user, 'GET', '/api/workouts')).body.data.workouts;
    assert.equal(listed[0].auto_finish.at, w.ended_at);
    const dismissed = await call(user, 'PATCH', `/api/workouts/${workoutId}`, { dismiss_auto_finish: true });
    assert.equal(dismissed.body.data.auto_finish, null);

    // Starting a new workout applies it too, with no sets the end is the start.
    const empty = (await start(user)).body.data;
    await pool.query('UPDATE workouts SET started_at = ? WHERE workout_id = ?', [startedAt, empty.id]);
    assert.equal((await start(user)).status, 201);
    const emptyAfter = await getWorkout(user, empty.id);
    assert.equal(emptyAfter.ended_at, emptyAfter.started_at);
    assert.equal(emptyAfter.duration_min, 0);

    // Under the limit it keeps running.
    const fresh = await getWorkout(user, (await call(user, 'GET', '/api/workouts/active')).body.data.id);
    assert.equal(fresh.running, true);
  });

  await t.test('maintenance auto-finishes forgotten workouts for users who never come back', async () => {
    const user = await db.createTestUser();
    const { workoutId } = await running(user, (await board(user)).variationId);
    await pool.query('UPDATE workouts SET started_at = ? WHERE workout_id = ?', [new Date(Date.now() - 8 * HOUR), workoutId]);
    const recent = await db.createTestUser();
    const recentWorkout = (await start(recent)).body.data;
    const result = await jobs.autoFinishForgottenWorkouts(pool);
    assert.equal(result.workouts, 1);
    const row = await one('SELECT ended_at, auto_finished_at FROM workouts WHERE workout_id = ?', [workoutId]);
    assert.ok(row.ended_at && row.auto_finished_at);
    assert.equal((await one('SELECT ended_at FROM workouts WHERE workout_id = ?', [recentWorkout.id])).ended_at, null);
  });

  await t.test('deleting or editing the PR set falls back to the next best, and restore brings it back', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);
    await logSet(user, workoutId, cardId, { weight: 100, reps: 5 });
    const mid = (await logSet(user, workoutId, cardId, { weight: 110, reps: 3 })).body.data.set;
    const top = (await logSet(user, workoutId, cardId, { weight: 120, reps: 1 })).body.data.set;
    assert.equal((await variationRow(variationId)).weight, 120);

    const del = await call(user, 'DELETE', `/api/sets/${top.id}`);
    assert.equal(del.status, 200);
    assert.equal(del.body.data.best.weight, 110);
    assert.equal((await variationRow(variationId)).weight, 110);
    assert.equal((await getWorkout(user, workoutId)).set_count, 2);
    assert.equal((await call(user, 'DELETE', `/api/sets/${top.id}`)).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/sets/${top.id}`, { reps: 2 })).status, 404);

    const restored = await call(user, 'POST', `/api/sets/${top.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.best.weight, 120);
    assert.equal(restored.body.data.set.is_pr, true);
    assert.equal((await call(user, 'POST', `/api/sets/${top.id}/restore`)).status, 404);

    // Editing the top set down recalculates the record and the PR flags.
    const edited = await call(user, 'PATCH', `/api/sets/${top.id}`, { weight: 105 });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.best.weight, 110);
    assert.equal(edited.body.data.set.is_pr, false);
    assert.equal((await variationRow(variationId)).weight, 110);
    const up = await call(user, 'PATCH', `/api/sets/${mid.id}`, { reps: 4, note: 'felt good' });
    assert.equal(up.body.data.set.reps, 4);
    assert.equal(up.body.data.set.note, 'felt good');
    assert.equal(up.body.data.set.weight, 110, 'fields not sent keep their value');
    assert.equal((await call(user, 'PATCH', `/api/sets/${mid.id}`, { reps: 0 })).status, 400);
    assert.equal((await call(user, 'PATCH', `/api/sets/${mid.id}`, { note: null })).body.data.set.note, null);
  });

  await t.test('exercises: remove, restore, reorder and add validation', async () => {
    const user = await db.createTestUser();
    const { movementId, variationId: a } = await board(user);
    const b = await addVariation(user, movementId, 'Incline');
    const c = await addVariation(user, movementId, 'Fly');
    const workout = (await start(user)).body.data;
    const ca = await addCard(user, workout.id, a);
    const cb = await addCard(user, workout.id, b);
    const cc = await addCard(user, workout.id, c);
    assert.deepEqual([ca.position, cb.position, cc.position], [0, 1, 2]);
    await logSet(user, workout.id, ca.id, { weight: 100, reps: 5 });
    await logSet(user, workout.id, cb.id, { weight: 60, reps: 8 });

    const removed = await call(user, 'DELETE', `/api/workouts/${workout.id}/exercises/${ca.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.data.set_count, 1);
    assert.equal((await variationRow(a)).weight, null, 'its sets leave the records');
    assert.equal((await variationRow(a)).record_history_id, null);
    let w = await getWorkout(user, workout.id);
    assert.deepEqual(w.exercises.map((e) => e.id), [cb.id, cc.id]);
    assert.equal(w.set_count, 1);
    assert.equal((await call(user, 'DELETE', `/api/workouts/${workout.id}/exercises/${ca.id}`)).status, 404);
    assert.equal((await logSet(user, workout.id, ca.id, { weight: 1, reps: 1 })).status, 404);

    const restored = await call(user, 'POST', `/api/workouts/${workout.id}/exercises/${ca.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.sets.length, 1);
    assert.equal((await variationRow(a)).weight, 100);
    w = await getWorkout(user, workout.id);
    assert.deepEqual(w.exercises.map((e) => e.id), [ca.id, cb.id, cc.id]);
    assert.equal((await call(user, 'POST', `/api/workouts/${workout.id}/exercises/${ca.id}/restore`)).status, 404);

    const order = [cc.id, ca.id, cb.id];
    assert.equal((await call(user, 'PUT', `/api/workouts/${workout.id}/exercises/order`, { workout_exercise_ids: order })).status, 200);
    assert.deepEqual((await getWorkout(user, workout.id)).exercises.map((e) => e.id), order);
    assert.equal((await call(user, 'PUT', `/api/workouts/${workout.id}/exercises/order`, { workout_exercise_ids: [cc.id, cc.id, ca.id] })).status, 400);
    assert.equal((await call(user, 'PUT', `/api/workouts/${workout.id}/exercises/order`, { workout_exercise_ids: [cc.id, ca.id] })).status, 400);
    assert.equal((await call(user, 'PUT', `/api/workouts/${workout.id}/exercises/order`, { workout_exercise_ids: [cc.id, ca.id, 999999999] })).status, 404);

    await call(user, 'DELETE', `/api/variations/${c}`);
    assert.equal((await call(user, 'POST', `/api/workouts/${workout.id}/exercises`, { variation_id: c })).status, 404);
    assert.equal((await call(user, 'POST', `/api/workouts/${workout.id}/exercises`, { variation_id: 999999999 })).status, 404);
    assert.equal((await call(user, 'POST', `/api/workouts/${workout.id}/exercises`, { variation_id: 'x' })).status, 400);
    const stranger = await db.createTestUser();
    const theirs = await board(stranger);
    assert.equal((await call(user, 'POST', `/api/workouts/${workout.id}/exercises`, { variation_id: theirs.variationId })).status, 404);
  });

  await t.test('deleting and restoring a workout recalculates every record it touched', async () => {
    const user = await db.createTestUser();
    const { movementId, variationId: bench } = await board(user);
    const incline = await addVariation(user, movementId, 'Incline');
    const split = await makeSplit(user, 'Push');

    const first = (await start(user, { split_id: split.id })).body.data;
    const fb = await addCard(user, first.id, bench);
    await logSet(user, first.id, fb.id, { weight: 100, reps: 5 });
    await call(user, 'POST', `/api/workouts/${first.id}/finish`);

    const second = (await start(user, { split_id: split.id })).body.data;
    const sb = await addCard(user, second.id, bench);
    const si = await addCard(user, second.id, incline);
    await logSet(user, second.id, sb.id, { weight: 120, reps: 3 });
    await logSet(user, second.id, sb.id, { weight: 125, reps: 1 });
    await logSet(user, second.id, si.id, { weight: 60, reps: 10 });
    assert.equal((await variationRow(bench)).weight, 125);

    const del = await call(user, 'DELETE', `/api/workouts/${second.id}`);
    assert.equal(del.status, 200);
    assert.equal(del.body.data.set_count, 3);
    assert.equal(del.body.data.pr_count, 2);
    assert.equal((await variationRow(bench)).weight, 100);
    assert.equal((await variationRow(incline)).weight, null);
    assert.equal((await call(user, 'GET', `/api/workouts/${second.id}`)).status, 404);
    assert.equal((await call(user, 'DELETE', `/api/workouts/${second.id}`)).status, 404);
    assert.equal((await call(user, 'POST', `/api/workouts/${second.id}/exercises`, { variation_id: bench })).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/workouts/${second.id}`, { note: 'x' })).status, 404);
    assert.equal((await call(user, 'GET', '/api/workouts')).body.data.workouts.length, 1);
    // The deleted workout no longer counts as "last" for the split.
    assert.equal((await call(user, 'GET', '/api/splits')).body.data[0].last_workout.workout_id, first.id);
    // History shows only what still counts.
    assert.deepEqual((await call(user, 'GET', `/api/variations/history/${bench}`)).body.data.map((r) => r.weight), [100]);

    const restored = await call(user, 'POST', `/api/workouts/${second.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.set_count, 3);
    assert.equal((await variationRow(bench)).weight, 125);
    assert.equal((await variationRow(incline)).weight, 60);
    assert.equal((await call(user, 'POST', `/api/workouts/${second.id}/restore`)).status, 404);

    // A deleted running workout cannot return while another one runs.
    await call(user, 'POST', `/api/workouts/${second.id}/finish`);
    const runningOne = (await start(user)).body.data;
    await call(user, 'DELETE', `/api/workouts/${runningOne.id}`);
    assert.equal((await start(user)).status, 201);
    assert.equal((await call(user, 'POST', `/api/workouts/${runningOne.id}/restore`)).status, 409);
  });

  await t.test('splits: presets, rename, order, soft delete and restore keep past workouts labeled', async () => {
    const user = await db.createTestUser();
    assert.deepEqual((await call(user, 'GET', '/api/splits')).body.data, []);
    const ppl = await call(user, 'POST', '/api/splits/presets', { preset: 'push_pull_legs' });
    assert.equal(ppl.status, 201);
    assert.deepEqual(ppl.body.data.map((s) => s.label), ['Push', 'Pull', 'Legs']);
    const ul = await call(user, 'POST', '/api/splits/presets', { preset: 'upper_lower' });
    assert.deepEqual(ul.body.data.map((s) => s.label), ['Upper', 'Lower']);
    assert.equal((await call(user, 'POST', '/api/splits/presets', { preset: 'bro_split' })).status, 400);
    const custom = await makeSplit(user, '  Arms  ');
    assert.equal(custom.label, 'Arms');
    assert.equal(custom.last_workout, null);
    assert.equal((await call(user, 'POST', '/api/splits', { label: '' })).status, 400);
    assert.equal((await call(user, 'POST', '/api/splits', { label: 'x'.repeat(151) })).status, 400);

    let list = (await call(user, 'GET', '/api/splits')).body.data;
    assert.deepEqual(list.map((s) => s.label), ['Push', 'Pull', 'Legs', 'Upper', 'Lower', 'Arms']);
    const [push, pull, legs, upper, lower, arms] = list;
    const order = [arms.id, upper.id, push.id, pull.id, legs.id, lower.id];
    assert.equal((await call(user, 'PUT', '/api/splits/order', { split_ids: order })).status, 200);
    assert.deepEqual((await call(user, 'GET', '/api/splits')).body.data.map((s) => s.id), order);
    assert.equal((await call(user, 'PUT', '/api/splits/order', { split_ids: order.slice(1) })).status, 400);
    assert.equal((await call(user, 'PUT', '/api/splits/order', { split_ids: [...order.slice(1), order[1]] })).status, 400);
    assert.equal((await call(user, 'PUT', '/api/splits/order', { split_ids: [...order.slice(1), 999999999] })).status, 404);

    const workout = (await start(user, { split_id: push.id })).body.data;
    await call(user, 'POST', `/api/workouts/${workout.id}/finish`);
    list = (await call(user, 'GET', '/api/splits')).body.data;
    assert.equal(list.find((s) => s.id === push.id).last_workout.workout_id, workout.id);
    assert.ok(list.find((s) => s.id === push.id).last_workout.started_at);

    const renamed = await call(user, 'PATCH', `/api/splits/${push.id}`, { label: 'Push day' });
    assert.equal(renamed.body.data.label, 'Push day');
    assert.equal((await getWorkout(user, workout.id)).split_label, 'Push day');

    assert.equal((await call(user, 'DELETE', `/api/splits/${push.id}`)).status, 200);
    assert.ok(!(await call(user, 'GET', '/api/splits')).body.data.some((s) => s.id === push.id));
    assert.equal((await getWorkout(user, workout.id)).split_label, 'Push day', 'past workouts keep their split label');
    assert.equal((await call(user, 'DELETE', `/api/splits/${push.id}`)).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/splits/${push.id}`, { label: 'x' })).status, 404);
    assert.equal((await start(user, { split_id: push.id })).status, 404);

    const restored = await call(user, 'POST', `/api/splits/${push.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.last_workout.workout_id, workout.id);
    assert.deepEqual((await call(user, 'GET', '/api/splits')).body.data.map((s) => s.id), order);
    assert.equal((await call(user, 'POST', `/api/splits/${push.id}/restore`)).status, 404);
  });

  await t.test('the workout list pages newest first with summaries', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const split = await makeSplit(user, 'Push');
    const ids = [];
    for (let day = 1; day <= 3; day++) {
      const w = (await call(user, 'POST', '/api/workouts/past', { date: `2025-01-0${day}`, start_time: '10:00', duration_min: 45 * day, split_id: split.id })).body.data;
      const card = await addCard(user, w.id, variationId);
      await logSet(user, w.id, card.id, { weight: 100 + day * 5, reps: 5 });
      await logSet(user, w.id, card.id, { weight: 90, reps: 5 });
      ids.push(w.id);
    }
    const live = (await start(user)).body.data;

    const page1 = (await call(user, 'GET', '/api/workouts?limit=2')).body.data;
    assert.deepEqual(page1.workouts.map((w) => w.id), [live.id, ids[2]]);
    assert.equal(page1.workouts[0].running, true);
    assert.equal(page1.workouts[0].duration_min, null);
    const card = page1.workouts[1];
    assert.equal(card.duration_min, 135);
    assert.equal(card.split_label, 'Push');
    assert.equal(card.exercise_count, 1);
    assert.equal(card.set_count, 2);
    assert.equal(card.pr_count, 1);
    assert.equal(card.logged_past, true);
    assert.equal(card.auto_finish, null);
    const page2 = (await call(user, 'GET', `/api/workouts?limit=2&before=${encodeURIComponent(page1.next_before)}`)).body.data;
    assert.deepEqual(page2.workouts.map((w) => w.id), [ids[1], ids[0]]);
    assert.equal((await call(user, 'GET', '/api/workouts?limit=0')).status, 400);
    assert.equal((await call(user, 'GET', '/api/workouts?before=yesterday')).status, 400);
    // Only the three past workouts were logged in order, so day 1 was the baseline and 2, 3 set PRs.
    assert.deepEqual([...page2.workouts, card].map((w) => w.pr_count), [1, 0, 1]);
  });

  await t.test('PATCH edits start, duration, end, note and split', async () => {
    const user = await db.createTestUser();
    const push = await makeSplit(user, 'Push');
    const pull = await makeSplit(user, 'Pull');
    const w = (await call(user, 'POST', '/api/workouts/past', { date: '2025-05-05', start_time: '09:00', duration_min: 60, split_id: push.id })).body.data;

    const dur = await call(user, 'PATCH', `/api/workouts/${w.id}`, { duration_min: 90, note: 'deload week', split_id: pull.id });
    assert.equal(dur.status, 200);
    assert.equal(dur.body.data.duration_min, 90);
    assert.equal(dur.body.data.note, 'deload week');
    assert.equal(dur.body.data.split_label, 'Pull');
    const moved = await call(user, 'PATCH', `/api/workouts/${w.id}`, { started_at: '2025-05-05T10:00:00.000Z', duration_min: 30 });
    assert.equal(moved.body.data.started_at, '2025-05-05T10:00:00.000Z');
    assert.equal(moved.body.data.ended_at, '2025-05-05T10:30:00.000Z');
    const ended = await call(user, 'PATCH', `/api/workouts/${w.id}`, { ended_at: '2025-05-05T11:15:00.000Z' });
    assert.equal(ended.body.data.duration_min, 75);
    const cleared = await call(user, 'PATCH', `/api/workouts/${w.id}`, { split_id: null, note: null });
    assert.equal(cleared.body.data.split_label, null);
    assert.equal(cleared.body.data.note, null);

    assert.equal((await call(user, 'PATCH', `/api/workouts/${w.id}`, { duration_min: 30, ended_at: '2025-05-05T11:15:00.000Z' })).status, 400);
    assert.equal((await call(user, 'PATCH', `/api/workouts/${w.id}`, { ended_at: '2025-05-05T09:00:00.000Z' })).status, 400);
    assert.equal((await call(user, 'PATCH', `/api/workouts/${w.id}`, { split_id: 999999999 })).status, 404);
    assert.equal((await call(user, 'PATCH', `/api/workouts/${w.id}`, { bogus: 1 })).status, 400);
    const live = (await start(user)).body.data;
    assert.equal((await call(user, 'PATCH', `/api/workouts/${live.id}`, { duration_min: 30 })).status, 409);
    assert.equal((await call(user, 'PATCH', `/api/workouts/${live.id}`, { note: 'running note' })).status, 200);
  });

  await t.test('exercise cards show last time and the record', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const a = (await call(user, 'POST', '/api/workouts/past', { date: '2025-02-01', start_time: '10:00', duration_min: 60 })).body.data;
    const ac = await addCard(user, a.id, variationId);
    await logSet(user, a.id, ac.id, { weight: 100, reps: 8 });
    await logSet(user, a.id, ac.id, { weight: 110, reps: 3 });
    await logSet(user, a.id, ac.id, { weight: 105, reps: 10 });
    const b = (await call(user, 'POST', '/api/workouts/past', { date: '2025-02-08', start_time: '10:00', duration_min: 60 })).body.data;
    const bc = await addCard(user, b.id, variationId);
    await logSet(user, b.id, bc.id, { weight: 115, reps: 2 });

    const fresh = (await start(user)).body.data;
    const card = await addCard(user, fresh.id, variationId);
    assert.equal(card.last.weight, 115, 'the top set of the most recent other workout');
    assert.equal(card.last.reps, 2);
    assert.equal(card.last.workout_id, b.id);
    assert.ok(card.last.date.startsWith('2025-02-08'));
    assert.equal(card.best.weight, 115);
    assert.equal(card.variation_deleted, false);
    assert.equal(card.variation_label, 'Barbell');
    assert.equal(card.movement_label, 'Bench Press');
    assert.equal(card.section_label, 'Chest');
    // The earlier workout looks at the other one too, and a never-done variation has neither.
    const aView = await getWorkout(user, a.id);
    assert.equal(aView.exercises[0].last.workout_id, b.id);
    const neverDone = await addVariation(user, (await board(user, { section: 'Back', movement: 'Row' })).movementId, 'Cable');
    const never = await addCard(user, fresh.id, neverDone);
    assert.equal(never.last, null);
    assert.equal(never.best, null);
  });

  await t.test('exercise search ranks the split first, then recent use, then name', async () => {
    const user = await db.createTestUser();
    const sectionId = (await call(user, 'POST', '/api/sections', { label: 'Everything' })).body.data.sectionId;
    const mk = async (label, variations = ['Barbell']) => {
      const movementId = (await call(user, 'POST', `/api/movements/${sectionId}`, { label })).body.data.movementId;
      const ids = [];
      for (const v of variations) ids.push(await addVariation(user, movementId, v));
      return { movementId, ids };
    };
    const press = await mk('Press', ['Barbell', 'Dumbbell']);
    const pressDown = await mk('Tricep Pressdown');
    const chestPress = await mk('Chest Press', ['Machine']);
    const curl = await mk('Curl');
    const push = await makeSplit(user, 'Push');
    const pull = await makeSplit(user, 'Pull');

    const doIt = async (splitId, variationId, date) => {
      const w = (await call(user, 'POST', '/api/workouts/past', { date, start_time: '10:00', duration_min: 30, split_id: splitId })).body.data;
      await addCard(user, w.id, variationId);
    };
    await doIt(pull.id, pressDown.ids[0], '2025-03-10');
    await doIt(push.id, chestPress.ids[0], '2025-03-01');
    await doIt(push.id, press.ids[0], '2025-03-02');
    await doIt(push.id, press.ids[1], '2025-03-03');
    const search = async (q, splitId) => (await call(user, 'GET', `/api/workouts/exercise-search?q=${encodeURIComponent(q)}${splitId ? `&split_id=${splitId}` : ''}`)).body.data;

    const hits = await search('press', push.id);
    // Done in Push first (most recently used first), then the rest by recent use, then name.
    assert.deepEqual(hits.map((h) => h.label), ['Press', 'Chest Press', 'Tricep Pressdown']);
    // Every new exercise starts with a default variation.
    assert.deepEqual(hits[0].variations.map((v) => v.label), ['Variation', 'Barbell', 'Dumbbell']);
    assert.equal(hits[0].variations[1].measure_type, 'weight_reps');
    assert.equal(hits[0].uses_in_split, 2);
    const noSplit = await search('PRESS');
    assert.deepEqual(noSplit.map((h) => h.label), ['Tricep Pressdown', 'Press', 'Chest Press']);
    assert.deepEqual((await search('press', pull.id)).map((h) => h.label)[0], 'Tricep Pressdown');
    // A variation name match lists only the matching variations.
    const byVariation = await search('dumb');
    assert.deepEqual(byVariation.map((h) => [h.label, h.variations.map((v) => v.label)]), [['Press', ['Dumbbell']]]);
    assert.deepEqual(await search('zzz'), []);
    // Empty query: what the split uses most, nothing never-used.
    assert.deepEqual((await search('', push.id)).map((h) => h.label), ['Press', 'Chest Press']);
    assert.deepEqual((await search('', pull.id)).map((h) => h.label), ['Tricep Pressdown']);
    // Soft-deleted exercises are not suggested.
    await call(user, 'DELETE', `/api/movements/${press.movementId}`);
    assert.ok(!(await search('press', push.id)).some((h) => h.label === 'Press'));
    const stranger = await db.createTestUser();
    assert.deepEqual((await call(stranger, 'GET', '/api/workouts/exercise-search?q=press')).body.data, []);
  });

  await t.test('weights follow the lift unit: kg in and out, pounds stored', async () => {
    const user = await db.createTestUser();
    await pool.query("UPDATE users SET lift_unit = 'kg' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const { variationId } = await board(user);
    const { workoutId, cardId } = await running(user, variationId);

    const res = await logSet(user, workoutId, cardId, { weight: 100, reps: 5 });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.unit, 'kg');
    assert.equal(res.body.data.set.weight, 100);
    assert.equal(res.body.data.best.weight, 100);
    const stored = await one('SELECT weight FROM variation_history WHERE history_id = ?', [res.body.data.set.id]);
    assert.ok(Math.abs(stored.weight - 220.462) < 0.001, `stored ${stored.weight} lb`);
    assert.ok(Math.abs((await variationRow(variationId)).weight - 220.462) < 0.001);

    const patched = await call(user, 'PATCH', `/api/sets/${res.body.data.set.id}`, { weight: 102.5 });
    assert.equal(patched.body.data.set.weight, 102.5);
    const workout = await getWorkout(user, workoutId);
    assert.equal(workout.unit, 'kg');
    assert.equal(workout.exercises[0].sets[0].weight, 102.5);
    assert.equal(workout.exercises[0].best.weight, 102.5);
    // Equal kg values tie, so a repeat of the same kg load is not a PR.
    assert.equal((await logSet(user, workoutId, cardId, { weight: 102.5, reps: 5 })).body.data.set.is_pr, false);
    // The record board numbers stay in pounds.
    const boardRow = (await call(user, 'GET', `/api/variations/variation/${variationId}`)).body.data;
    assert.ok(Math.abs(boardRow.weight - 225.97) < 0.01);

    await pool.query("UPDATE users SET lift_unit = 'lb' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    assert.ok(Math.abs((await getWorkout(user, workoutId)).exercises[0].sets[0].weight - 225.97) < 0.01);
  });

  await t.test('the record-board numbers path adds a manual point, so a lighter number never lowers the record', async () => {
    const user = await db.createTestUser();
    const { variationId } = await board(user);
    const patch = (body) => call(user, 'PATCH', `/api/variations/${variationId}`, body);
    await patch({ weight: 100, reps: 5, date: '2025-01-01T10:00:00.000Z' });
    await patch({ weight: 80, reps: 12, date: '2025-02-01T10:00:00.000Z' });
    const row = await variationRow(variationId);
    assert.equal(row.weight, 100);
    assert.equal(row.reps, 5);
    const history = (await call(user, 'GET', `/api/variations/history/${variationId}`)).body.data;
    assert.deepEqual(history.map((h) => [h.weight, h.reps]), [[100, 5], [80, 12]]);
    await patch({ weight: 110 });
    assert.equal((await variationRow(variationId)).weight, 110);
    assert.equal((await variationRow(variationId)).reps, 5);
    // The same numbers again add nothing.
    await patch({ weight: 110, reps: 5 });
    assert.equal((await call(user, 'GET', `/api/variations/history/${variationId}`)).body.data.length, 3);
    // Manual points are not tied to a workout.
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history WHERE variation_id = ? AND workout_id IS NULL', [variationId])).n, 3);
    // Changing the measure type starts the record fresh under the new type; old points stay.
    assert.equal((await setType(user, variationId, 'time')).status, 200);
    const fresh = await variationRow(variationId);
    assert.equal(fresh.weight, null);
    assert.equal(fresh.record_history_id, null);
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history WHERE variation_id = ?', [variationId])).n, 3);
    assert.equal((await patch({ measure_type: 'sprint' })).status, 400);
    // Every type change places a reset, so going back does not revive the older points.
    await setType(user, variationId, 'weight_reps');
    assert.equal((await variationRow(variationId)).weight, null);
    assert.equal((await one("SELECT COUNT(*) AS n FROM variation_record_resets WHERE variation_id = ? AND reason = 'type_change'", [variationId])).n, 2);
  });

  await t.test('a set that duplicates the creation weight cannot lose it: the baseline becomes a point', async () => {
    const user = await db.createTestUser();
    const sectionId = (await call(user, 'POST', '/api/sections', { label: 'Chest' })).body.data.sectionId;
    const movementId = (await call(user, 'POST', `/api/movements/${sectionId}`, { label: 'Bench' })).body.data.movementId;
    const variationId = (await call(user, 'POST', `/api/variations/${movementId}`, { label: 'Barbell', weight: 100, reps: 5 })).body.data.variationId;
    const { workoutId, cardId } = await running(user, variationId);
    const lighter = (await logSet(user, workoutId, cardId, { weight: 80, reps: 8 })).body.data;
    assert.equal(lighter.best.weight, 100);
    assert.equal(lighter.set.is_pr, false);
    const heavier = (await logSet(user, workoutId, cardId, { weight: 105, reps: 1 })).body.data;
    assert.equal(heavier.set.is_pr, true);
  });

  await t.test('ownership: every route answers 404 for another user and changes nothing', async () => {
    const owner = await db.createTestUser();
    const intruder = await db.createTestUser();
    const { variationId } = await board(owner);
    const split = await makeSplit(owner, 'Push');
    const { workoutId, cardId } = await running(owner, variationId, { split_id: split.id });
    const setId = (await logSet(owner, workoutId, cardId, { weight: 100, reps: 5 })).body.data.set.id;
    const removedCard = (await addCard(owner, workoutId, variationId)).id;
    await call(owner, 'DELETE', `/api/workouts/${workoutId}/exercises/${removedCard}`);
    const deletedSet = (await logSet(owner, workoutId, cardId, { weight: 90, reps: 5 })).body.data.set.id;
    await call(owner, 'DELETE', `/api/sets/${deletedSet}`);
    const gone = (await call(owner, 'POST', '/api/workouts/past', { date: '2025-01-01', start_time: '10:00', duration_min: 30 })).body.data.id;
    await call(owner, 'DELETE', `/api/workouts/${gone}`);
    const deletedSplit = (await makeSplit(owner, 'Gone')).id;
    await call(owner, 'DELETE', `/api/splits/${deletedSplit}`);
    const before = await one('SELECT (SELECT COUNT(*) FROM variation_history) AS h, (SELECT COUNT(*) FROM workouts WHERE deleted_at IS NULL) AS w, (SELECT COUNT(*) FROM splits WHERE deleted_at IS NULL) AS s, (SELECT weight FROM variations WHERE variation_id = ?) AS weight', [variationId]);

    const routes = [
      ['PATCH', `/api/splits/${split.id}`, { label: 'x' }],
      ['DELETE', `/api/splits/${split.id}`],
      ['POST', `/api/splits/${deletedSplit}/restore`],
      ['PUT', '/api/splits/order', { split_ids: [split.id] }],
      ['GET', `/api/workouts/${workoutId}`],
      ['POST', `/api/workouts/${workoutId}/finish`],
      ['PATCH', `/api/workouts/${workoutId}`, { note: 'x' }],
      ['DELETE', `/api/workouts/${workoutId}`],
      ['POST', `/api/workouts/${gone}/restore`],
      ['POST', `/api/workouts/${workoutId}/exercises`, { variation_id: variationId }],
      ['PUT', `/api/workouts/${workoutId}/exercises/order`, { workout_exercise_ids: [cardId] }],
      ['DELETE', `/api/workouts/${workoutId}/exercises/${cardId}`],
      ['POST', `/api/workouts/${workoutId}/exercises/${removedCard}/restore`],
      ['POST', `/api/workouts/${workoutId}/exercises/${cardId}/sets`, { weight: 1, reps: 1 }],
      ['PATCH', `/api/sets/${setId}`, { reps: 9 }],
      ['DELETE', `/api/sets/${setId}`],
      ['POST', `/api/sets/${deletedSet}/restore`],
    ];
    for (const [method, path, body] of routes) {
      const res = await call(intruder, method, path, body);
      assert.equal(res.status, 404, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
    }
    // The intruder's own workout cannot reach the owner's exercise card either.
    const mine = (await start(intruder)).body.data;
    assert.equal((await call(intruder, 'POST', `/api/workouts/${mine.id}/exercises/${cardId}/sets`, { weight: 1, reps: 1 })).status, 404);
    assert.equal((await call(intruder, 'DELETE', `/api/workouts/${mine.id}/exercises/${cardId}`)).status, 404);
    assert.equal((await call(intruder, 'GET', '/api/workouts/active')).body.data.id, mine.id);
    assert.deepEqual((await call(intruder, 'GET', '/api/splits')).body.data, []);
    assert.equal((await call(intruder, 'GET', '/api/workouts')).body.data.workouts.length, 1);

    const after = await one('SELECT (SELECT COUNT(*) FROM variation_history) AS h, (SELECT COUNT(*) FROM workouts WHERE deleted_at IS NULL) AS w, (SELECT COUNT(*) FROM splits WHERE deleted_at IS NULL) AS s, (SELECT weight FROM variations WHERE variation_id = ?) AS weight', [variationId]);
    assert.equal(after.h, before.h);
    assert.equal(after.s, before.s);
    assert.equal(after.w, before.w + 1);
    assert.equal(after.weight, before.weight);
    // Unauthenticated calls never reach the data.
    for (const path of ['/api/splits', '/api/workouts', '/api/workouts/active', '/api/workouts/exercise-search']) {
      assert.equal((await request(baseUrl, 'GET', path, {})).status, 401);
    }
    assert.equal((await request(baseUrl, 'PATCH', `/api/sets/${setId}`, {}, { reps: 1 })).status, 401);
    // Malformed ids are a 400, not a crash.
    assert.equal((await call(owner, 'GET', '/api/workouts/abc')).status, 400);
    assert.equal((await call(owner, 'PATCH', '/api/sets/0', { reps: 1 })).status, 400);
  });

  // A finished workout with sets on two variations, one of them a PR, used by the delete tests.
  async function sessionOnTwoVariations(user) {
    const { sectionId, movementId, variationId: bench } = await board(user);
    const incline = await addVariation(user, movementId, 'Incline');
    const split = await makeSplit(user, 'Push');
    const earlier = (await call(user, 'POST', '/api/workouts/past', { date: '2025-01-05', start_time: '10:00', duration_min: 60, split_id: split.id })).body.data;
    const ec = await addCard(user, earlier.id, bench);
    await logSet(user, earlier.id, ec.id, { weight: 100, reps: 5 });
    const w = (await call(user, 'POST', '/api/workouts/past', { date: '2025-01-12', start_time: '10:00', duration_min: 60, split_id: split.id })).body.data;
    const cb = await addCard(user, w.id, bench);
    const ci = await addCard(user, w.id, incline);
    await logSet(user, w.id, cb.id, { weight: 110, reps: 5 });
    await logSet(user, w.id, cb.id, { weight: 90, reps: 5 });
    await logSet(user, w.id, ci.id, { weight: 60, reps: 10 });
    return { sectionId, movementId, bench, incline, workoutId: w.id, benchCard: cb.id, inclineCard: ci.id };
  }

  await t.test('deleting from the record board keeps workout sets, counts, PRs and names', async () => {
    const user = await db.createTestUser();
    const s = await sessionOnTwoVariations(user);
    const before = await getWorkout(user, s.workoutId);
    assert.equal(before.set_count, 3);
    assert.equal(before.pr_count, 1);
    await call(user, 'PATCH', `/api/variations/${s.bench}`, { label: 'Flat Barbell' });

    assert.equal((await call(user, 'DELETE', `/api/variations/${s.bench}`)).status, 200);
    let after = await getWorkout(user, s.workoutId);
    assert.equal(after.set_count, 3);
    assert.equal(after.pr_count, 1);
    assert.equal(after.exercise_count, 2);
    const card = after.exercises.find((e) => e.id === s.benchCard);
    assert.equal(card.variation_deleted, true);
    assert.equal(card.variation_id, null, 'no link to a variation that is gone');
    assert.equal(card.variation_label, 'Barbell', 'the names the card was added with');
    assert.equal(card.movement_label, 'Bench Press');
    assert.equal(card.best, null);
    assert.equal(card.sets.length, 2);
    assert.equal(card.sets.filter((x) => x.is_pr).length, 1);
    // Editing a set of a deleted variation still works and keeps the snapshot.
    assert.equal((await call(user, 'PATCH', `/api/sets/${card.sets[1].id}`, { reps: 6 })).status, 200);
    // A restore brings the live names back.
    await call(user, 'POST', `/api/variations/${s.bench}/restore`);
    after = await getWorkout(user, s.workoutId);
    const live = after.exercises.find((e) => e.id === s.benchCard);
    assert.equal(live.variation_deleted, false);
    assert.equal(live.variation_label, 'Flat Barbell');
    assert.equal(live.best.weight, 110);

    // Deleting the whole muscle group hides everything on the board; the workout keeps its sets.
    await call(user, 'DELETE', `/api/sections/${s.sectionId}`);
    after = await getWorkout(user, s.workoutId);
    assert.equal(after.set_count, 3);
    assert.equal(after.pr_count, 1);
    assert.equal(after.exercises.every((e) => e.variation_deleted && e.variation_id === null), true);
    assert.equal((await call(user, 'GET', '/api/splits')).body.data[0].last_workout.workout_id, s.workoutId);
  });

  await t.test('maintenance purge removes manual points and detaches workout sets with their names', async () => {
    const user = await db.createTestUser();
    const s = await sessionOnTwoVariations(user);
    // Manual points on both variations, via the record-board numbers path.
    await call(user, 'PATCH', `/api/variations/${s.bench}`, { weight: 200, reps: 1 });
    await call(user, 'PATCH', `/api/variations/${s.incline}`, { weight: 70, reps: 8 });
    const before = await getWorkout(user, s.workoutId);
    const manual = async (v) => (await one('SELECT COUNT(*) AS n FROM variation_history WHERE variation_id = ? AND workout_id IS NULL', [v])).n;
    assert.equal(await manual(s.bench), 1);

    await call(user, 'PATCH', `/api/variations/${s.bench}`, { label: 'Renamed Before Delete' });
    await call(user, 'DELETE', `/api/variations/${s.bench}`);
    const longAgo = new Date(Date.now() - 40 * 24 * HOUR);
    await pool.query('UPDATE variations SET deleted_at = ? WHERE variation_id = ?', [longAgo, s.bench]);
    const result = await jobs.purgeSoftDeletedWorkouts(pool);
    assert.equal(result.variations, 1);
    assert.equal(result.manualPoints, 1);

    assert.equal((await one('SELECT COUNT(*) AS n FROM variations WHERE variation_id = ?', [s.bench])).n, 0);
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history WHERE workout_id IS NULL AND variation_id IS NULL')).n, 0, 'no ownerless manual points');
    const detached = await pool.query('SELECT variation_id, was_pr, weight FROM variation_history WHERE workout_exercise_id = ? ORDER BY position', [s.benchCard]);
    assert.equal(detached[0].length, 2);
    assert.ok(detached[0].every((r) => r.variation_id === null));
    assert.equal(detached[0].filter((r) => r.was_pr).length, 1, 'detached sets keep their PR flag');

    const after = await getWorkout(user, s.workoutId);
    assert.equal(after.set_count, before.set_count);
    assert.equal(after.pr_count, before.pr_count);
    const card = after.exercises.find((e) => e.id === s.benchCard);
    assert.equal(card.variation_label, 'Renamed Before Delete');
    assert.equal(card.movement_label, 'Bench Press');
    assert.equal(card.variation_deleted, true);
    assert.deepEqual(card.sets.map((x) => x.weight), [110, 90]);
    // The other variation is untouched, manual point included.
    assert.equal(await manual(s.incline), 1);

    // An expired muscle group purges its variations' manual points the same way.
    await call(user, 'DELETE', `/api/sections/${s.sectionId}`);
    await pool.query('UPDATE sections SET deleted_at = ? WHERE section_id = ?', [longAgo, s.sectionId]);
    const sectionPurge = await jobs.purgeSoftDeletedWorkouts(pool);
    assert.equal(sectionPurge.sections, 1);
    assert.equal(sectionPurge.manualPoints, 1);
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history WHERE workout_id IS NULL')).n, 0);
    assert.equal((await getWorkout(user, s.workoutId)).set_count, 3);
  });

  await t.test('maintenance purges soft-deleted workouts, cards, sets and splits after 30 days', async () => {
    const user = await db.createTestUser();
    const s = await sessionOnTwoVariations(user);
    const split = (await call(user, 'GET', '/api/splits')).body.data[0];
    const w = await getWorkout(user, s.workoutId);
    await call(user, 'DELETE', `/api/workouts/${s.workoutId}/exercises/${s.inclineCard}`);
    const loneSet = w.exercises[0].sets[1].id;
    await call(user, 'DELETE', `/api/sets/${loneSet}`);
    await call(user, 'DELETE', `/api/splits/${split.id}`);
    const old = new Date(Date.now() - 40 * 24 * HOUR);
    await pool.query('UPDATE workout_exercises SET deleted_at = ? WHERE workout_exercise_id = ?', [old, s.inclineCard]);
    await pool.query('UPDATE variation_history SET deleted_at = ? WHERE history_id = ?', [old, loneSet]);
    await pool.query('UPDATE splits SET deleted_at = ? WHERE split_id = ?', [old, split.id]);
    const result = await jobs.purgeSoftDeletedWorkouts(pool);
    assert.equal(result.workoutExercises, 1);
    assert.equal(result.splits, 1);
    assert.ok(result.sets >= 1);
    assert.equal((await getWorkout(user, s.workoutId)).set_count, 1);

    await call(user, 'DELETE', `/api/workouts/${s.workoutId}`);
    await pool.query('UPDATE workouts SET deleted_at = ? WHERE workout_id = ?', [old, s.workoutId]);
    const purged = await jobs.purgeSoftDeletedWorkouts(pool);
    assert.equal(purged.workouts, 1);
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history WHERE workout_id = ?', [s.workoutId])).n, 0);
    // The earlier workout still holds its split label although the split itself is gone.
    const rest = (await call(user, 'GET', '/api/workouts')).body.data.workouts;
    assert.equal(rest.length, 1);
    assert.equal(rest[0].split_label, 'Push');
  });

  await t.test('deleting an account removes its manual points and sets', async () => {
    const user = await db.createTestUser();
    const s = await sessionOnTwoVariations(user);
    await call(user, 'PATCH', `/api/variations/${s.bench}`, { weight: 200, reps: 1 });
    assert.ok((await one('SELECT COUNT(*) AS n FROM variation_history')).n > 0);
    await deleteAccount(user.uuid);
    assert.equal((await one('SELECT COUNT(*) AS n FROM variation_history')).n, 0);
    assert.equal((await one('SELECT COUNT(*) AS n FROM workouts')).n, 0);
    assert.equal((await one('SELECT COUNT(*) AS n FROM splits')).n, 0);
  });
});
