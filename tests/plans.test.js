// POST /api/plans/apply, undo and delete-impact over real HTTP against a real schema.
// Run with: DB_NAME=workout_log_test_plans pnpm run test:file tests/plans.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const db = require('../scripts/testDb');

test('proposal plans', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/plans', db.requireTs('routes/plans.ts').default);
  app.use('/api/workouts', db.requireTs('routes/workoutSessions.ts').default);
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

  async function call(user, method, path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { ...user.authHeader(), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }
  const apply = (user, operations, planId = randomUUID()) => call(user, 'POST', '/api/plans/apply', { plan_id: planId, operations });
  const ok = async (user, operations, planId) => {
    const res = await apply(user, operations, planId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };
  const undo = (user, planId) => call(user, 'POST', `/api/plans/${planId}/undo`, {});
  const rows = async (sql, params = []) => (await pool.query(sql, params))[0];
  const one = async (sql, params) => (await rows(sql, params))[0];

  /** Every live row the user owns, as comparable JSON. */
  async function state(user) {
    const u = [user.uuid];
    const mine = 'user_uuid = UUID_TO_BIN(?)';
    const board = `JOIN sections s ON s.section_id = m.section_id WHERE s.${mine}`;
    const variations = `JOIN movements m ON m.movement_id = v.movement_id ${board}`;
    const queries = {
      users: `SELECT body_weight_unit, lift_unit, agent_instructions, target_weight, target_start_weight, target_set_at FROM users WHERE ${mine}`,
      sections: `SELECT section_id, label, position FROM sections WHERE ${mine} AND deleted_at IS NULL ORDER BY section_id`,
      movements: `SELECT m.movement_id, m.section_id, m.label, m.position FROM movements m ${board} AND m.deleted_at IS NULL ORDER BY m.movement_id`,
      variations: `SELECT v.* FROM variations v ${variations} AND v.deleted_at IS NULL ORDER BY v.variation_id`,
      resets: `SELECT r.reset_id, r.variation_id, r.reset_at FROM variation_record_resets r JOIN variations v ON v.variation_id = r.variation_id ${variations} ORDER BY r.reset_id`,
      manual: `SELECT h.* FROM variation_history h JOIN variations v ON v.variation_id = h.variation_id ${variations} AND h.workout_id IS NULL AND h.deleted_at IS NULL ORDER BY h.history_id`,
      sets: `SELECT h.* FROM variation_history h JOIN workouts w ON w.workout_id = h.workout_id WHERE w.${mine} AND w.deleted_at IS NULL AND h.deleted_at IS NULL ORDER BY h.history_id`,
      splits: `SELECT split_id, label, position FROM splits WHERE ${mine} AND deleted_at IS NULL ORDER BY split_id`,
      workouts: `SELECT workout_id, split_id, split_label, started_at, ended_at, note FROM workouts WHERE ${mine} AND deleted_at IS NULL ORDER BY workout_id`,
      cards: `SELECT we.workout_exercise_id, we.workout_id, we.variation_id, we.position FROM workout_exercises we JOIN workouts w ON w.workout_id = we.workout_id WHERE w.${mine} AND w.deleted_at IS NULL AND we.deleted_at IS NULL ORDER BY we.workout_exercise_id`,
      goals: `SELECT calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg FROM users LEFT JOIN nutrition_goals USING (user_uuid) WHERE users.${mine}`,
      bio: `SELECT height_cm, gender, birth_year FROM users WHERE ${mine}`,
      foods: `SELECT * FROM food_entries WHERE ${mine} AND deleted_at IS NULL ORDER BY id`,
      foodParts: `SELECT i.* FROM food_entry_ingredients i JOIN food_entries e ON e.id = i.entry_id WHERE e.${mine} AND e.deleted_at IS NULL ORDER BY i.id`,
      recipes: `SELECT * FROM custom_foods WHERE ${mine} AND deleted_at IS NULL ORDER BY id`,
      recipeParts: `SELECT i.* FROM custom_food_ingredients i JOIN custom_foods f ON f.id = i.custom_food_id WHERE f.${mine} AND f.deleted_at IS NULL ORDER BY i.id`,
      portions: `SELECT s.* FROM custom_food_servings s JOIN custom_foods f ON f.id = s.custom_food_id WHERE f.${mine} AND f.deleted_at IS NULL ORDER BY s.id`,
      weighIns: `SELECT id, weight + 0E0 AS weight, date FROM body_weight WHERE ${mine} ORDER BY id`,
    };
    const out = {};
    for (const [key, sql] of Object.entries(queries)) out[key] = JSON.parse(JSON.stringify(await rows(sql, u)));
    return out;
  }

  /** Applies, checks something changed, undoes and checks everything is back. */
  async function roundTrip(user, operations, label = JSON.stringify(operations)) {
    const before = await state(user);
    const planId = randomUUID();
    const applied = await ok(user, operations, planId);
    assert.notDeepEqual(await state(user), before, `${label} changed nothing`);
    const undone = await undo(user, planId);
    assert.equal(undone.status, 200, `${label}: ${JSON.stringify(undone.body)}`);
    assert.deepEqual(await state(user), before, label);
    return applied;
  }

  function routine() {
    const ops = [];
    for (let s = 0; s < 4; s++) {
      ops.push({ op: 'create', entity: 'section', ref: `s${s}`, label: `Group ${s}` });
      for (let m = 0; m < 3; m++) {
        const key = `m${s}_${m}`;
        ops.push({ op: 'create', entity: 'movement', ref: key, section_id: `ref:s${s}`, label: `Exercise ${s}.${m}` });
        ops.push({ op: 'create', entity: 'variation', ref: `v${s}_${m}`, movement_id: `ref:${key}`, label: 'Barbell' });
        ops.push({ op: 'create', entity: 'history_point', variation_id: `ref:v${s}_${m}`, weight: 100, reps: 5 });
      }
    }
    return ops;
  }

  // A board with history, a split, a finished workout, weigh-ins and a target.
  async function seeded() {
    const user = await db.createTestUser();
    const { results } = await ok(user, [
      { op: 'create', entity: 'section', ref: 'chest', label: 'Chest' },
      { op: 'create', entity: 'section', ref: 'back', label: 'Back' },
      { op: 'create', entity: 'movement', ref: 'bench', section_id: 'ref:chest', label: 'Bench' },
      { op: 'create', entity: 'variation', ref: 'barbell', movement_id: 'ref:bench', label: 'Barbell', note: '45 bar' },
      { op: 'create', entity: 'variation', ref: 'machine', movement_id: 'ref:bench', label: 'Machine' },
      { op: 'create', entity: 'movement', ref: 'fly', section_id: 'ref:chest', label: 'Fly' },
      { op: 'create', entity: 'history_point', ref: 'point', variation_id: 'ref:barbell', weight: 100, reps: 5, date: '2024-01-01' },
      { op: 'create', entity: 'history_point', movement_id: 'ref:fly', weight: 30, reps: 10 },
      { op: 'create', entity: 'split', ref: 'push', label: 'Push' },
      { op: 'create', entity: 'split', ref: 'pull', label: 'Pull' },
      { op: 'log_past', entity: 'workout', ref: 'w', date: '2024-03-01', start_time: '10:00', duration_min: 60, split_id: 'ref:push' },
      { op: 'create', entity: 'workout_exercise', ref: 'card', workout_id: 'ref:w', variation_id: 'ref:barbell' },
      { op: 'create', entity: 'workout_exercise', ref: 'card2', workout_id: 'ref:w', variation_id: 'ref:machine' },
      { op: 'create', entity: 'set', ref: 'set', workout_exercise_id: 'ref:card', weight: 120, reps: 3 },
      { op: 'create', entity: 'body_weight_entry', ref: 'bw', weight: 185.3, date: '2024-03-01' },
      { op: 'set', entity: 'body_weight_target', weight: 175 },
      { op: 'update', entity: 'agent_instructions', instructions: 'Be brief' },
    ]);
    const ids = Object.fromEntries(results.filter((r) => r.ref).map((r) => [r.ref, r.id]));
    return { user, ids };
  }

  await t.test('a full routine applies in one plan, replacing placeholder variations, and undoes', async () => {
    const user = await db.createTestUser();
    const applied = await roundTrip(user, routine(), 'routine');
    assert.equal(applied.summary, 'New routine · 4 muscle groups · 12 exercises');
    assert.equal(applied.results.length, 4 * 10);
    assert.ok(applied.results.every((r) => r.variation_id === undefined));
    const planId = randomUUID();
    await ok(user, routine(), planId);
    const after = await state(user);
    assert.equal(after.movements.length, 12);
    assert.equal(after.variations.length, 12);
    assert.ok(after.variations.every((v) => v.label === 'Barbell' && v.weight === 100));
    // Removed rows are soft-deleted and placeholders leave nothing behind.
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM variations WHERE label = ?', ['Variation'])).n), 0);
  });

  await t.test('an exercise without a variation op keeps its default one, with the measure type asked for', async () => {
    const user = await db.createTestUser();
    const { results } = await ok(user, [
      { op: 'create', entity: 'section', ref: 's', label: 'Core' },
      { op: 'create', entity: 'movement', section_id: 'ref:s', label: 'Plank', measure_type: 'time' },
    ]);
    const row = await one('SELECT measure_type FROM variations WHERE variation_id = ?', [results[1].variation_id]);
    assert.equal(row.measure_type, 'time');
  });

  await t.test('150 operations apply and undo in reasonable time', async () => {
    const user = await db.createTestUser();
    const ops = [
      { op: 'create', entity: 'section', ref: 's', label: 'Chest' },
      { op: 'create', entity: 'movement', ref: 'm', section_id: 'ref:s', label: 'Bench' },
      { op: 'log_past', entity: 'workout', ref: 'w', date: '2024-03-01', start_time: '10:00', duration_min: 60 },
      { op: 'create', entity: 'workout_exercise', ref: 'c', workout_id: 'ref:w', movement_id: 'ref:m' },
    ];
    while (ops.length < 150) ops.push({ op: 'create', entity: 'set', workout_exercise_id: 'ref:c', weight: 100 + ops.length, reps: 5 });
    const planId = randomUUID();
    const before = await state(user);
    let started = Date.now();
    await ok(user, ops, planId);
    const applied = Date.now() - started;
    started = Date.now();
    assert.equal((await undo(user, planId)).status, 200);
    const undone = Date.now() - started;
    assert.deepEqual(await state(user), before);
    t.diagnostic(`150 ops: apply ${applied} ms, undo ${undone} ms`);
    assert.ok(applied < 30000 && undone < 30000);
    const res = await apply(user, [...ops, ops[149]]);
    assert.equal(res.status, 400);
  });

  await t.test('a failing last operation writes nothing and leaves the plan id usable', async () => {
    const user = await db.createTestUser();
    const before = await state(user);
    const planId = randomUUID();
    const bad = [...routine(), { op: 'delete', entity: 'section', id: 999999999 }];
    const res = await apply(user, bad, planId);
    assert.equal(res.status, 404);
    assert.deepEqual(res.body.operation, { index: 40, path: 'operations.40.id', message: 'Muscle group with id 999999999 not found' });
    assert.deepEqual(await state(user), before);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM applied_plans')).n), 0);
    await ok(user, routine(), planId);
  });

  await t.test('invalid values and conflicts name the operation', async () => {
    const { user, ids } = await seeded();
    const expectError = async (operations, status, path) => {
      const before = await state(user);
      const res = await apply(user, operations);
      assert.equal(res.status, status, JSON.stringify(res.body));
      assert.ok(res.body.fieldErrors[path], `${path} in ${JSON.stringify(res.body)}`);
      assert.deepEqual(await state(user), before);
    };
    const rename = { op: 'update', entity: 'section', id: ids.chest, label: 'Pecs' };
    await expectError([rename, { op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: -5, reps: 3 }], 400, 'operations.1.weight');
    await expectError([rename, { op: 'create', entity: 'history_point', variation_id: ids.barbell, duration_s: 5 }], 400, 'operations.1.duration_s');
    await expectError([{ op: 'create', entity: 'body_weight_entry', weight: 500 }], 400, 'operations.0.weight');
    await expectError([{ op: 'create', entity: 'body_weight_entry', weight: 180, date: '2999-01-01' }], 400, 'operations.0.date');
    await expectError([{ op: 'create', entity: 'section', label: ' ' }], 400, 'operations.0.label');
    await expectError([{ op: 'delete', entity: 'section', id: ids.chest, label: 'x' }], 400, 'operations.0.label');
    await expectError([{ op: 'update', entity: 'variation', id: ids.barbell }], 400, 'operations.0.label');
    await expectError([{ op: 'create', entity: 'workout_exercise', workout_id: ids.w }], 400, 'operations.0.variation_id');
    await expectError([{ op: 'create', entity: 'nothing' }], 400, 'operations.0.entity');
    await expectError([{ op: 'create', entity: 'history_point', movement_id: ids.bench, weight: 1, reps: 1 }], 400, 'operations.0.movement_id');
    await expectError([{ op: 'reorder', entity: 'section', ids: [ids.chest] }], 400, 'operations.0.ids');
    await expectError([rename, { op: 'start', entity: 'workout' }, { op: 'start', entity: 'workout' }], 409, 'operations.2');
  });

  await t.test('ref errors are keyed by path', async () => {
    const user = await db.createTestUser();
    const cases = [
      [[{ op: 'create', entity: 'movement', section_id: 'ref:nope', label: 'a' }], 'operations.0.section_id'],
      [[{ op: 'create', entity: 'movement', section_id: 'ref:s', label: 'a' }, { op: 'create', entity: 'section', ref: 's', label: 'b' }], 'operations.0.section_id'],
      [[{ op: 'create', entity: 'section', ref: 's', label: 'a' }, { op: 'create', entity: 'section', ref: 's', label: 'b' }], 'operations.1.ref'],
      [[{ op: 'create', entity: 'section', ref: 's', label: 'a' }, { op: 'create', entity: 'variation', movement_id: 'ref:s', label: 'b' }], 'operations.1.movement_id'],
      [[{ op: 'create', entity: 'section', ref: 's', label: 'a' }, { op: 'reorder', entity: 'movement', section_id: 'ref:s', ids: ['ref:s'] }], 'operations.1.ids.0'],
      [[{ op: 'create', entity: 'section', label: 'a', ref: 'bad name' }], 'operations.0.ref'],
    ];
    for (const [operations, path] of cases) {
      const res = await apply(user, operations);
      assert.equal(res.status, 400);
      assert.ok(res.body.fieldErrors[path], `${path} in ${JSON.stringify(res.body)}`);
    }
  });

  await t.test('a repeat returns the stored result, also when concurrent, and different operations are 409', async () => {
    const user = await db.createTestUser();
    const planId = randomUUID();
    const ops = [{ op: 'create', entity: 'section', label: 'Chest' }];
    const responses = await Promise.all(Array.from({ length: 6 }, () => apply(user, ops, planId)));
    for (const res of responses) assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(responses.filter((r) => !r.body.data.already_applied).length, 1);
    assert.equal(new Set(responses.map((r) => r.body.data.results[0].id)).size, 1);
    assert.equal((await state(user)).sections.length, 1);
    // A null field means the same as an absent one.
    const repeat = await ok(user, [{ ...ops[0], ref: null }], planId);
    assert.equal(repeat.already_applied, true);
    assert.equal(repeat.summary, 'Added muscle group Chest');
    assert.equal((await apply(user, [{ ...ops[0], label: 'Back' }], planId)).status, 409);
    const other = await db.createTestUser();
    assert.equal((await ok(other, ops, planId)).already_applied, undefined);
  });

  await t.test('undo restores every entity and op', async () => {
    const { user, ids } = await seeded();
    const cases = {
      section: [
        { op: 'create', entity: 'section', label: 'Legs' },
        { op: 'update', entity: 'section', id: ids.chest, label: 'Pecs' },
        { op: 'delete', entity: 'section', id: ids.chest },
        { op: 'move', entity: 'section', id: ids.back, position: 0 },
        { op: 'reorder', entity: 'section', ids: [ids.back, ids.chest] },
      ],
      movement: [
        { op: 'create', entity: 'movement', section_id: ids.back, label: 'Row' },
        { op: 'update', entity: 'movement', id: ids.bench, label: 'Press' },
        { op: 'delete', entity: 'movement', id: ids.bench },
        { op: 'move', entity: 'movement', id: ids.bench, section_id: ids.back },
        { op: 'move', entity: 'movement', id: ids.fly, position: 0 },
        { op: 'reorder', entity: 'movement', section_id: ids.chest, ids: [ids.fly, ids.bench] },
        { op: 'group', entity: 'movement', movement_ids: [ids.bench, ids.fly], label: 'Chest press' },
        { op: 'group', entity: 'movement', movement_ids: [ids.fly], target_movement_id: ids.bench },
      ],
      variation: [
        { op: 'create', entity: 'variation', movement_id: ids.bench, label: 'Cable' },
        { op: 'update', entity: 'variation', id: ids.barbell, label: 'Bar', note: '' },
        { op: 'update', entity: 'variation', id: ids.barbell, measure_type: 'bodyweight_reps' },
        { op: 'delete', entity: 'variation', id: ids.barbell },
        { op: 'move', entity: 'variation', id: ids.machine, movement_id: ids.fly },
        { op: 'move', entity: 'variation', id: ids.machine, position: 0 },
        { op: 'reorder', entity: 'variation', movement_id: ids.bench, ids: [ids.machine, ids.barbell] },
        { op: 'reset_record', entity: 'variation', id: ids.barbell },
      ],
      history_point: [
        { op: 'create', entity: 'history_point', variation_id: ids.barbell, weight: 200, reps: 1 },
        { op: 'create', entity: 'history_point', variation_id: ids.machine, weight: 60, reps: 8 },
        { op: 'update', entity: 'history_point', id: ids.point, weight: 300 },
        { op: 'delete', entity: 'history_point', id: ids.point },
        { op: 'delete', entity: 'history_point', id: ids.set },
      ],
      split: [
        { op: 'create', entity: 'split', label: 'Legs' },
        { op: 'update', entity: 'split', id: ids.push, label: 'Press day' },
        { op: 'delete', entity: 'split', id: ids.push },
        { op: 'reorder', entity: 'split', ids: [ids.pull, ids.push] },
      ],
      workout: [
        { op: 'start', entity: 'workout', split_id: ids.push, same_as_last: true, note: 'go' },
        { op: 'log_past', entity: 'workout', date: '2024-03-02', start_time: '08:00', duration_min: 30, note: 'n' },
        { op: 'update', entity: 'workout', id: ids.w, date: '2024-02-01', duration_min: 45, note: 'deload', split_id: ids.pull },
        { op: 'update', entity: 'workout', id: ids.w, start_time: '18:00', split_id: 'none' },
        { op: 'delete', entity: 'workout', id: ids.w },
      ],
      workout_exercise: [
        { op: 'create', entity: 'workout_exercise', workout_id: ids.w, variation_id: ids.barbell },
        { op: 'delete', entity: 'workout_exercise', id: ids.card },
        { op: 'reorder', entity: 'workout_exercise', workout_id: ids.w, ids: [ids.card2, ids.card] },
      ],
      set: [
        { op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: 140, reps: 2 },
        { op: 'create', entity: 'set', workout_exercise_id: ids.card2, weight: 50, reps: 5 },
        { op: 'update', entity: 'set', id: ids.set, weight: 90, note: 'slow' },
        { op: 'delete', entity: 'set', id: ids.set },
      ],
      settings: [
        { op: 'create', entity: 'body_weight_entry', weight: 186 },
        { op: 'update', entity: 'body_weight_entry', id: ids.bw, weight: 190.7, date: '2024-02-20' },
        { op: 'delete', entity: 'body_weight_entry', id: ids.bw },
        { op: 'set', entity: 'body_weight_target', weight: 80, unit: 'kg' },
        { op: 'clear', entity: 'body_weight_target' },
        { op: 'update', entity: 'units', lift_unit: 'kg', body_weight_unit: 'kg' },
        { op: 'update', entity: 'agent_instructions', instructions: '' },
      ],
    };
    for (const list of Object.values(cases)) for (const operation of list) await roundTrip(user, [operation]);
    // All of one entity's compatible changes together, then everything deleted at once.
    await roundTrip(user, [
      { op: 'group', entity: 'movement', movement_ids: [ids.bench, ids.fly], label: 'Chest press' },
      { op: 'delete', entity: 'section', id: ids.chest },
      { op: 'delete', entity: 'workout', id: ids.w },
      { op: 'delete', entity: 'body_weight_entry', id: ids.bw },
    ]);
  });

  await t.test('undo of start and finish, and weights follow the unit', async () => {
    const { user, ids } = await seeded();
    const start = randomUUID();
    const { results } = await ok(user, [{ op: 'start', entity: 'workout' }], start);
    const finished = await roundTrip(user, [{ op: 'finish', entity: 'workout', id: results[0].id }]);
    assert.equal(finished.summary, 'Finished workout');
    assert.equal((await undo(user, start)).status, 200);
    assert.equal((await state(user)).workouts.length, 1);
    assert.deepEqual((await undo(user, start)).body.data, { plan_id: start, undone: true, already_undone: true });

    const logged = await ok(user, [
      { op: 'update', entity: 'units', lift_unit: 'kg' },
      { op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: 100, reps: 1 },
      { op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: 100, reps: 1, unit: 'lb' },
    ]);
    const stored = await rows('SELECT weight FROM variation_history WHERE history_id IN (?) ORDER BY history_id', [[logged.results[1].id, logged.results[2].id]]);
    assert.ok(Math.abs(stored[0].weight - 220.462) < 0.01);
    assert.equal(stored[1].weight, 100);
    assert.equal((await ok(user, [{ op: 'create', entity: 'body_weight_entry', weight: 185 }])).summary, 'Logged 185 lb');
  });

  await t.test('records and PR flags are right after apply and undo', async () => {
    const { user, ids } = await seeded();
    const record = () => one('SELECT weight, reps FROM variations WHERE variation_id = ?', [ids.barbell]);
    const planId = randomUUID();
    const { results } = await ok(user, [{ op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: 150, reps: 1 }], planId);
    assert.deepEqual({ ...(await record()) }, { weight: 150, reps: 1 });
    assert.equal((await one('SELECT was_pr FROM variation_history WHERE history_id = ?', [results[0].id])).was_pr, 1);
    await undo(user, planId);
    assert.deepEqual({ ...(await record()) }, { weight: 120, reps: 3 });
    assert.equal((await one('SELECT was_pr FROM variation_history WHERE history_id = ?', [ids.set])).was_pr, 1);
  });

  await t.test('a record with no history point survives undoing a first set', async () => {
    const { user, ids } = await seeded();
    await pool.query('UPDATE variations SET weight = 55, reps = 6 WHERE variation_id = ?', [ids.machine]);
    await roundTrip(user, [{ op: 'create', entity: 'set', workout_exercise_id: ids.card2, weight: 60, reps: 6 }]);
  });

  await t.test('undo is refused with nothing changed when a later edit would be lost', async () => {
    const { user, ids } = await seeded();
    const refused = async (operations, later) => {
      const planId = randomUUID();
      const { results } = await ok(user, operations, planId);
      await later(results);
      const before = await state(user);
      const res = await undo(user, planId);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.deepEqual(await state(user), before);
    };
    const rename = (label) => ({ op: 'update', entity: 'section', id: ids.back, label });
    await refused([rename('Lats')], () => ok(user, [rename('Traps')]));
    await refused([{ op: 'create', entity: 'section', label: 'Legs' }], ([r]) =>
      ok(user, [{ op: 'create', entity: 'movement', section_id: r.id, label: 'Squat' }]));
    await refused([{ op: 'update', entity: 'movement', id: ids.fly, label: 'Flye' }], () => ok(user, [{ op: 'delete', entity: 'movement', id: ids.fly }]));
    await refused([{ op: 'delete', entity: 'variation', id: ids.machine }], () => ok(user, [{ op: 'delete', entity: 'movement', id: ids.bench }]));
    const { results: added } = await ok(user, [{ op: 'create', entity: 'movement', section_id: ids.back, label: 'Row' }]);
    await refused([{ op: 'start', entity: 'workout' }], ([w]) =>
      ok(user, [{ op: 'create', entity: 'workout_exercise', workout_id: w.id, movement_id: added[0].id }]));
    const running = (await one('SELECT workout_id AS id FROM workouts WHERE ended_at IS NULL AND deleted_at IS NULL')).id;
    await refused([{ op: 'finish', entity: 'workout', id: running }], () => ok(user, [{ op: 'start', entity: 'workout' }]));
  });

  await t.test("another user's rows are 404 inside a plan and for undo and impact", async () => {
    const { user, ids } = await seeded();
    const other = await db.createTestUser();
    const own = await ok(other, [{ op: 'create', entity: 'section', ref: 's', label: 'Mine' }]);
    const sectionId = own.results[0].id;
    const operations = [
      { op: 'update', entity: 'section', id: ids.chest, label: 'x' },
      { op: 'move', entity: 'section', id: ids.chest, position: 0 },
      { op: 'create', entity: 'movement', section_id: ids.chest, label: 'x' },
      { op: 'delete', entity: 'movement', id: ids.bench },
      { op: 'move', entity: 'movement', id: ids.bench, section_id: sectionId },
      { op: 'group', entity: 'movement', movement_ids: [ids.bench, ids.fly], label: 'x' },
      { op: 'reorder', entity: 'movement', section_id: ids.chest, ids: [ids.bench] },
      { op: 'create', entity: 'variation', movement_id: ids.bench, label: 'x' },
      { op: 'update', entity: 'variation', id: ids.barbell, label: 'x' },
      { op: 'reset_record', entity: 'variation', id: ids.barbell },
      { op: 'create', entity: 'history_point', variation_id: ids.barbell, weight: 1, reps: 1 },
      { op: 'update', entity: 'history_point', id: ids.point, reps: 1 },
      { op: 'delete', entity: 'history_point', id: ids.set },
      { op: 'update', entity: 'split', id: ids.push, label: 'x' },
      { op: 'delete', entity: 'split', id: ids.push },
      { op: 'reorder', entity: 'split', ids: [ids.push] },
      { op: 'start', entity: 'workout', split_id: ids.push },
      { op: 'finish', entity: 'workout', id: ids.w },
      { op: 'update', entity: 'workout', id: ids.w, date: '2024-01-01' },
      { op: 'delete', entity: 'workout', id: ids.w },
      { op: 'create', entity: 'workout_exercise', workout_id: ids.w, variation_id: ids.barbell },
      { op: 'delete', entity: 'workout_exercise', id: ids.card },
      { op: 'reorder', entity: 'workout_exercise', workout_id: ids.w, ids: [ids.card] },
      { op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: 1, reps: 1 },
      { op: 'update', entity: 'set', id: ids.set, reps: 1 },
      { op: 'delete', entity: 'set', id: ids.set },
      { op: 'update', entity: 'body_weight_entry', id: ids.bw, weight: 100 },
      { op: 'delete', entity: 'body_weight_entry', id: ids.bw },
    ];
    const before = await state(user);
    for (const operation of operations) {
      const res = await apply(other, [operation]);
      assert.equal(res.status, 404, `${JSON.stringify(operation)} ${JSON.stringify(res.body)}`);
    }
    assert.deepEqual(await state(user), before);
    const planId = randomUUID();
    await ok(user, [{ op: 'create', entity: 'section', label: 'Legs' }], planId);
    assert.equal((await undo(other, planId)).status, 404);
    const impact = await call(other, 'POST', '/api/plans/delete-impact', { entity: 'section', id: ids.chest });
    assert.equal(impact.status, 404);
  });

  await t.test('delete-impact counts what a delete destroys', async () => {
    const { user, ids } = await seeded();
    const impact = async (entity, id) => (await call(user, 'POST', '/api/plans/delete-impact', { entity, id })).body.data;
    assert.deepEqual(await impact('section', ids.chest), { exercises: 2, variations: 3, history_points: 3, sets: 1, prs: 1 });
    assert.deepEqual(await impact('variation', ids.barbell), { exercises: 0, variations: 1, history_points: 2, sets: 1, prs: 1 });
    assert.deepEqual(await impact('section', ids.back), { exercises: 0, variations: 0, history_points: 0, sets: 0, prs: 0 });
    assert.deepEqual(await impact('workout', ids.w), { exercises: 2, variations: 0, history_points: 0, sets: 1, prs: 1 });
  });

  const ingredient = (name, calories, extra = {}) => ({
    name, source: 'manual', grams: 100, calories, protein_g: 10.3, carbs_g: 20.7, fat_g: 5.1, fiber_g: null, ...extra,
  });

  // A logged lunch, a chili recipe with portions, and goals.
  async function seededFood() {
    const user = await db.createTestUser();
    const { results, summary } = await ok(user, [
      { op: 'create', entity: 'custom_food', ref: 'chili', kind: 'meal', name: 'Chili', notes: 'hot', needs_check: ['calories'],
        ingredients: [ingredient('Beans', 300, { grams: 600 }), ingredient('Beef', 600, { grams: 300 })],
        servings: [
          { label: 'Bowl', def_type: 'fraction', def_value: 1 / 3 },
          { label: 'Half bowl', def_type: 'portion', def_value: 0.5, base_label: 'Bowl' },
        ] },
      { op: 'create', entity: 'food_entry', ref: 'wrap', name: 'Turkey wrap', meal: 'lunch', date: '2024-05-01', ingredients: [ingredient('Wrap', 430.5), ingredient('Mayo', 90)] },
      { op: 'log_custom', entity: 'food_entry', ref: 'bowl', custom_food_id: 'ref:chili', portion: 'half bowl', quantity: 2, meal: 'dinner', date: '2024-05-01' },
      { op: 'update', entity: 'nutrition_goals', calories: 2200, protein_g: 160 },
    ]);
    assert.equal(summary, '4 changes');
    return { user, ids: Object.fromEntries(results.filter((r) => r.ref).map((r) => [r.ref, r.id])) };
  }

  await t.test('food, recipes, goals and bio apply, and undo restores them', async () => {
    const { user, ids } = await seededFood();
    const bowl = await one('SELECT name, calories, from_custom_food_id AS recipe FROM food_entries WHERE id = ?', [ids.bowl]);
    assert.deepEqual([bowl.name, Math.round(bowl.calories), bowl.recipe], ['Chili', 300, ids.chili]);

    const summaries = [
      [{ op: 'create', entity: 'food_entry', name: 'Latte', meal: 'breakfast', ingredients: [ingredient('Latte', 180)] }, 'Logged Latte, 180 kcal'],
      [{ op: 'log_custom', entity: 'food_entry', custom_food_id: ids.chili, portion: 'Gram', quantity: 90, meal: 'snack' }, 'Logged Chili, 90 kcal'],
      [{ op: 'update', entity: 'food_entry', id: ids.wrap, ingredients: [ingredient('Half wrap', 215)] }, 'Updated Turkey wrap, 215 kcal'],
      [{ op: 'update', entity: 'food_entry', id: ids.wrap, date: '2024-05-02', meal: 'dinner', name: 'Wrap' }, 'Updated Wrap, 521 kcal'],
      [{ op: 'delete', entity: 'food_entry', id: ids.wrap }, 'Deleted Turkey wrap'],
      [{ op: 'copy', entity: 'food_entry', date: '2024-05-01', to_date: '2024-05-03' }, 'Copied 2 food entries to 2024-05-03'],
      [{ op: 'clear', entity: 'food_entry', date: '2024-05-01', meal: 'lunch' }, 'Cleared 1 food entry'],
      [{ op: 'update', entity: 'custom_food', id: ids.chili, name: 'Mild chili', notes: '' }, 'Updated recipe Mild chili'],
      [{ op: 'update', entity: 'custom_food', id: ids.chili, ingredients: [ingredient('Beans', 400)], servings: [] }, 'Updated recipe Chili'],
      [{ op: 'delete', entity: 'custom_food', id: ids.chili }, 'Deleted recipe Chili'],
      [{ op: 'update', entity: 'nutrition_goals', calories: 2000 }, 'Set the calorie goal to 2,000 kcal'],
      [{ op: 'update', entity: 'nutrition_goals', fiber_g: 30, clear: ['protein_g'] }, 'Updated nutrition goals'],
      [{ op: 'update', entity: 'bio', height_cm: 180.3, gender: 'other', birth_year: 1995 }, 'Updated your bio'],
    ];
    for (const [operation, summary] of summaries) assert.equal((await roundTrip(user, [operation])).summary, summary);

    // An old recipe keeps its place in the list, which updated_at orders.
    await pool.query("UPDATE custom_foods SET updated_at = '2024-01-01' WHERE id = ?", [ids.chili]);
    await roundTrip(user, [{ op: 'delete', entity: 'custom_food', id: ids.chili }]);

    const fresh = await db.createTestUser();
    await roundTrip(fresh, [{ op: 'update', entity: 'nutrition_goals', calories: 1800 }]);
  });

  await t.test('renaming a recipe keeps its portions', async () => {
    const { user, ids } = await seededFood();
    const portions = async () => (await state(user)).portions.map(({ id: _id, ...p }) => ({ ...p, def_value: p.def_value.toFixed(5) }));
    const before = await portions();
    await ok(user, [{ op: 'update', entity: 'custom_food', id: ids.chili, name: 'Chilli' }]);
    assert.deepEqual(await portions(), before);
  });

  await t.test('food undo is refused after a later edit and leaves a hand-deleted entry whole', async () => {
    const { user, ids } = await seededFood();
    const edit = (name) => ({ op: 'update', entity: 'food_entry', id: ids.wrap, ingredients: [ingredient(name, 300)] });
    const planId = randomUUID();
    await ok(user, [edit('A')], planId);
    await ok(user, [edit('B')]);
    const before = await state(user);
    assert.equal((await undo(user, planId)).status, 409);
    assert.deepEqual(await state(user), before);

    const logged = randomUUID();
    const { results } = await ok(user, [{ op: 'create', entity: 'food_entry', name: 'Tea', meal: 'snack', ingredients: [ingredient('Tea', 5)] }], logged);
    await ok(user, [{ op: 'delete', entity: 'food_entry', id: results[0].id }]);
    assert.equal((await undo(user, logged)).status, 200);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM food_entry_ingredients WHERE entry_id = ?', [results[0].id])).n), 1);
  });

  await t.test('food errors name the field, and other users get 404', async () => {
    const { user, ids } = await seededFood();
    const entry = { op: 'create', entity: 'food_entry', name: 'x', meal: 'lunch' };
    const cases = [
      [[{ ...entry, ingredients: [ingredient('a', -1)] }], 400, 'operations.0.ingredients.0.calories'],
      [[{ ...entry, ingredients: [] }], 400, 'operations.0.ingredients'],
      [[{ ...entry, meal: 'brunch', ingredients: [ingredient('a', 1)] }], 400, 'operations.0.meal'],
      [[{ op: 'log_custom', entity: 'food_entry', custom_food_id: ids.chili, portion: 'Cup', quantity: 1, meal: 'lunch' }], 400, 'operations.0.portion'],
      [[{ op: 'copy', entity: 'food_entry', date: '2020-01-01', to_date: '2020-01-02' }], 400, 'operations.0.date'],
      [[{ op: 'update', entity: 'custom_food', id: ids.chili, servings: [{ label: 'A', def_type: 'portion', def_value: 1, base_label: 'A' }] }], 400, 'operations.0.servings.0.base_label'],
      [[{ op: 'update', entity: 'bio', height_cm: 10 }], 400, 'operations.0.height_cm'],
      [[{ op: 'update', entity: 'nutrition_goals' }], 400, 'operations.0.calories'],
    ];
    for (const [operations, status, path] of cases) {
      const res = await apply(user, operations);
      assert.equal(res.status, status, JSON.stringify(res.body));
      assert.ok(res.body.fieldErrors[path], `${path} in ${JSON.stringify(res.body)}`);
    }
    const other = await db.createTestUser();
    for (const operation of [
      { op: 'update', entity: 'food_entry', id: ids.wrap, name: 'x' },
      { op: 'delete', entity: 'food_entry', id: ids.wrap },
      { op: 'log_custom', entity: 'food_entry', custom_food_id: ids.chili, portion: 'Bowl', quantity: 1, meal: 'lunch' },
      { op: 'update', entity: 'custom_food', id: ids.chili, name: 'x' },
      { op: 'delete', entity: 'custom_food', id: ids.chili },
    ]) assert.equal((await apply(other, [operation])).status, 404, JSON.stringify(operation));
  });

  await t.test('maintenance purges old plans and account deletion removes them', async () => {
    const user = await db.createTestUser();
    const ops = [{ op: 'create', entity: 'section', label: 'Chest' }];
    await ok(user, ops, 'old-plan-id');
    await ok(user, ops, 'new-plan-id');
    await pool.query("UPDATE applied_plans SET applied_at = DATE_SUB(NOW(), INTERVAL 31 DAY) WHERE plan_id = 'old-plan-id'");
    assert.deepEqual(await jobs.purgeOldAppliedPlans(pool), { appliedPlans: 1 });
    assert.equal((await undo(user, 'old-plan-id')).status, 404);
    await deleteAccount(user.uuid);
    assert.equal(Number((await one('SELECT COUNT(*) AS n FROM applied_plans')).n), 0);
  });
});
