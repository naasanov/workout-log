// The 'plans' toolset: read, propose_changes, its prompt and its context, over real HTTP and a real schema.
// Run with: DB_NAME=workout_log_test_assistant pnpm run test:file tests/assistantPlans.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.PEAK_FAKE_EXTERNALS = '1';
const db = require('../scripts/testDb');

const PER_100G = { calories: 165, protein_g: 31, carbs_g: 0, fat_g: 3.6 };

test('the plans prompt names only tools that exist', () => {
  const { PLANS_CORE_PROMPT, PLANS_NUTRITION_PROMPT, PLANS_UNC_PROMPT, buildSystemPrompt } = db.requireTs('services/agent/prompt/index.ts');
  const text = [PLANS_CORE_PROMPT, PLANS_NUTRITION_PROMPT, PLANS_UNC_PROMPT].join('\n');
  for (const old of ['propose_entry', 'propose_custom_food', 'propose_mutation', 'list_resources', 'query_series', 'habit']) {
    assert.ok(!text.includes(old), `${old} is still in the prompt`);
  }
  assert.ok(text.includes('log_custom'));
  assert.ok(PLANS_NUTRITION_PROMPT.includes('## Saved foods and recipes'));
  assert.ok(!PLANS_NUTRITION_PROMPT.includes("`notes`"));
  const input = {
    uncEnabled: false, today: '2026-01-02', selectedDate: '2026-01-02', goalsLine: '', recentEntries: [],
    todayTotals: { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }, profileLines: ['Units: kg'],
  };
  const plans = buildSystemPrompt({ ...input, toolset: 'plans' });
  assert.ok(plans.startsWith(PLANS_CORE_PROMPT));
  assert.ok(plans.indexOf('Units: kg') > plans.indexOf(PLANS_NUTRITION_PROMPT));
  assert.ok(!buildSystemPrompt(input).includes('propose_changes'));
});

test('the plans toolset', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const { proposeChanges, proposeChangesSchema } = db.requireTs('services/agent/tools/changes.ts');
  const { readAll } = db.requireTs('services/agent/tools/read.ts');
  const { buildProfileLines } = db.requireTs('services/agent/profile.ts');
  const { applyPlan } = db.requireTs('services/plans/apply.ts');
  const { ENTITIES } = db.requireTs('services/plans/index.ts');
  const { setFakeLlmScript, resetFakeLlm, fakeLlmCalls } = db.requireTs('services/external/fakes/index.ts');
  const { server, baseUrl } = await db.startTestServer('/api/chat', db.requireTs('routes/chat.ts').default);

  t.beforeEach(async () => { await db.resetDb(); });
  t.after(async () => {
    resetFakeLlm();
    await db.stopTestServer(server);
    await db.closePool();
  });

  let plans = 0;
  const apply = (user, operations) => applyPlan(user.uuid, { plan_id: `test-plan-${++plans}`, operations });
  const propose = (user, operations, extra = {}) =>
    proposeChanges({ userUuid: user.uuid, selectedDate: '2024-05-01' }, { operations, ...extra });
  const count = async (table) => Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table}`))[0][0].n);

  async function seeded() {
    const user = await db.createTestUser();
    const { results } = await apply(user, [
      { op: 'create', entity: 'section', ref: 'chest', label: 'Chest' },
      { op: 'create', entity: 'movement', ref: 'bench', section_id: 'ref:chest', label: 'Bench Press' },
      { op: 'log_past', entity: 'workout', ref: 'w', date: '2024-04-30', start_time: '23:30', duration_min: 20 },
      { op: 'create', entity: 'workout_exercise', ref: 'card', workout_id: 'ref:w', movement_id: 'ref:bench' },
      { op: 'create', entity: 'set', ref: 'set', workout_exercise_id: 'ref:card', weight: 225, reps: 4 },
      { op: 'create', entity: 'set', workout_exercise_id: 'ref:card', weight: 200, reps: 5 },
      { op: 'create', entity: 'body_weight_entry', weight: 180, date: '2024-04-30' },
      { op: 'set', entity: 'body_weight_target', weight: 170 },
      { op: 'create', entity: 'food_entry', ref: 'wrap', name: 'Wrap', meal: 'lunch', date: '2024-05-01',
        ingredients: [{ name: 'Wrap', source: 'manual', grams: 100, calories: 400, protein_g: 20, carbs_g: 40, fat_g: 10 }] },
    ]);
    const ids = Object.fromEntries(results.filter((r) => r.ref).map((r) => [r.ref, r.id]));
    ids.variation = results[1].variation_id;
    return { user, ids };
  }

  await t.test('the schema has one branch per entity, and a null field counts as omitted', async () => {
    const schema = await proposeChangesSchema.jsonSchema;
    const names = new Set(JSON.stringify(schema).match(/"const":"[a-z_]+"/g).map((m) => m.slice(9, -1)));
    for (const entity of ENTITIES.keys()) assert.ok(names.has(entity), entity);
    assert.equal(schema.type, 'object');
    const good = await proposeChangesSchema.validate({ operations: [{ entity: 'section', op: 'create', label: 'Legs', id: null }], note: null });
    assert.deepEqual(good.value, { operations: [{ entity: 'section', op: 'create', label: 'Legs' }] });
    assert.equal((await proposeChangesSchema.validate({ operations: [{ entity: 'habit', op: 'create' }] })).success, false);
    t.diagnostic(`propose_changes schema: ${JSON.stringify(schema).length} characters`);
  });

  await t.test('a proposal writes nothing, hides made-up ids and applies as it stands', async () => {
    const user = await db.createTestUser();
    const operations = [
      { op: 'create', entity: 'section', ref: 's', label: 'Legs' },
      { op: 'create', entity: 'movement', ref: 'm', section_id: 'ref:s', label: 'Squat' },
      { op: 'create', entity: 'history_point', movement_id: 'ref:m', weight: 300, reps: 5 },
    ];
    const out = await propose(user, operations, { note: 'Assumed today', replaces: 'older-plan' });
    assert.equal(out.error, undefined, JSON.stringify(out));
    for (const table of ['sections', 'movements', 'variation_history', 'applied_plans']) assert.equal(await count(table), 0, table);
    assert.deepEqual(out.results.map((r) => r.id), [null, null, null]);
    assert.ok(out.results.every((r) => r.variation_id === undefined));
    assert.equal(out.summary, 'New routine · 1 muscle group · 1 exercise');
    assert.deepEqual([out.note, out.replaces], ['Assumed today', 'older-plan']);
    const applied = await applyPlan(user.uuid, { plan_id: out.plan_id, operations: out.operations });
    assert.equal(applied.results.length, 3);
    assert.equal(await count('movements'), 1);
  });

  await t.test('food is scaled from its base, lands on the viewed day and carries warnings', async () => {
    const user = await db.createTestUser();
    const chicken = { name: 'Chicken', source: 'usda', source_ref: '1', grams: 200, base: { per100g: PER_100G } };
    const out = await propose(user, [{ op: 'create', entity: 'food_entry', name: 'Chicken', meal: 'dinner', ingredients: [chicken] }]);
    assert.equal(out.operations[0].date, '2024-05-01');
    assert.equal(out.operations[0].ingredients[0].calories, 330);
    assert.equal(out.results[0].calories, 330);
    assert.equal(out.summary, null);
    assert.deepEqual(out.warnings, []);
    const big = await propose(user, [{ op: 'create', entity: 'food_entry', name: 'Chicken', meal: 'dinner', ingredients: [{ ...chicken, grams: 9000 }] }]);
    assert.ok(big.warnings.some((w) => w.index === 0 && w.field === 'calories'));
    assert.equal((await propose(user, [{ op: 'update', entity: 'nutrition_goals', calories: 12000 }])).warnings[0].field, 'calories');
    assert.equal(await count('food_entries'), 0);
  });

  await t.test('deletes carry what they destroy; bad ids and values come back as errors', async () => {
    const { user, ids } = await seeded();
    const out = await propose(user, [{ op: 'delete', entity: 'section', id: ids.chest }]);
    assert.deepEqual(out.impacts, [{ index: 0, exercises: 1, variations: 1, history_points: 2, sets: 2, prs: out.impacts[0].prs }]);
    assert.equal(out.results[0].name, 'Chest');
    const other = await db.createTestUser();
    const foreign = await propose(other, [{ op: 'delete', entity: 'section', id: ids.chest }]);
    assert.ok(foreign.fields['operations.0.id'] || foreign.fields['operations.0'], JSON.stringify(foreign));
    assert.ok((await propose(user, [{ op: 'create', entity: 'set', workout_exercise_id: ids.card, weight: -1, reps: 1 }])).fields['operations.0.weight']);
    assert.ok((await propose(user, [{ op: 'update', entity: 'section', id: ids.chest }])).fields['operations.0.label']);
  });

  await t.test('read answers every type in the user\'s units and local time', async () => {
    const { user, ids } = await seeded();
    await pool.query("UPDATE users SET lift_unit = 'kg', time_zone = 'America/New_York' WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    const ask = async (query) => {
      const [res] = await readAll(user.uuid, [query]);
      assert.equal(res.error, undefined, `${query.type}: ${res.error}`);
      return res.data;
    };
    const board = await ask({ type: 'record_board' });
    assert.equal(board.unit, 'kg');
    const bench = board.muscle_groups[0].exercises[0];
    assert.equal(bench.movement_id, ids.bench);
    assert.ok(Math.abs(bench.variations[0].record.weight - 102.058) < 0.01);
    const variation = await ask({ type: 'variation', id: ids.variation });
    assert.equal(variation.points.length, 2);
    assert.match(variation.points[0].date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal((await ask({ type: 'variation', id: ids.variation, from: '2024-06-01' })).points.length, 0);
    const [session] = await ask({ type: 'workouts' });
    assert.equal(session.id, ids.w);
    assert.equal((await ask({ type: 'workouts', before: '2024-04-01' })).length, 0);
    assert.equal((await ask({ type: 'workout', id: ids.w })).exercises[0].sets.length, 2);
    const volume = await ask({ type: 'series', metric: 'workouts.volume', from: '2024-04-01', to: '2024-05-31', bucket: 'month' });
    assert.equal(volume.unit, 'kg');
    assert.ok(Math.abs(volume.points[0].value - 1900 / 2.2046226) < 0.1, JSON.stringify(volume.points));
    assert.equal((await ask({ type: 'series', metric: 'workouts.sessions', from: '2024-04-01', to: '2024-05-31' })).points[0].value, 1);
    assert.equal((await ask({ type: 'series', metric: `exercise:${ids.variation}.volume`, from: '2024-04-01', to: '2024-05-31' })).points.length, 1);
    assert.equal((await ask({ type: 'series', metric: 'body_weight', from: '2024-04-01', to: '2024-05-31' })).points[0].value, 180);
    const day = await ask({ type: 'food_day', date: '2024-05-01' });
    assert.deepEqual([day.entries[0].id, day.entries[0].calories], [ids.wrap, 400]);
    assert.equal((await ask({ type: 'food_totals', from: '2024-04-28', to: '2024-05-03' })).length, 1);
    assert.equal((await ask({ type: 'weigh_ins', from: '2024-04-01', to: '2024-05-31' })).weigh_ins[0].weight, 180);
    assert.equal((await ask({ type: 'weight_target' })).targetWeight, 170);
    assert.equal((await ask({ type: 'settings' })).units.lift_unit, 'kg');
    for (const type of ['workout_summary', 'splits', 'custom_foods']) await ask({ type });
  });

  await t.test('a failed query is an error of its own, and other users\' rows are not found', async () => {
    const { ids } = await seeded();
    const other = await db.createTestUser();
    const results = await readAll(other.uuid, [
      { type: 'variation', id: ids.variation }, { type: 'workout', id: ids.w }, { type: 'custom_food', id: 1 },
      { type: 'food_day' }, { type: 'food_totals', from: '2020-01-01', to: '2024-01-01' },
      { type: 'series', metric: 'habit:x', from: '2024-01-01', to: '2024-01-02' }, { type: 'splits' },
    ]);
    assert.deepEqual(results.map((r) => !!r.error), [true, true, true, true, true, true, false]);
  });

  await t.test('the context names units, bio, target and the running workout', async () => {
    const { user, ids } = await seeded();
    assert.ok((await buildProfileLines(user.uuid)).includes('No workout is running'));
    await apply(user, [
      { op: 'update', entity: 'bio', height_cm: 180, gender: 'male', birth_year: 1995 },
      { op: 'start', entity: 'workout', ref: 'w' },
      { op: 'create', entity: 'workout_exercise', ref: 'c', workout_id: 'ref:w', movement_id: ids.bench },
      { op: 'create', entity: 'set', workout_exercise_id: 'ref:c', weight: 185, reps: 5 },
    ]);
    const text = (await buildProfileLines(user.uuid)).join('\n');
    for (const part of ['lifts in lb', '180 cm tall', 'weighs 180 lb', 'Target weight: 170 lb', 'Bench Press', '185 lb x 5']) {
      assert.ok(text.includes(part), `${part} in ${text}`);
    }
  });

  await t.test('a chat turn stores the full card, and the model later sees only its short form', async () => {
    const user = await db.createTestUser();
    const send = async (messages, body = {}) => {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...user.authHeader() },
        body: JSON.stringify({ messages, today: '2024-05-01', toolset: 'plans', ...body }),
      });
      assert.equal(res.status, 200, await (res.ok ? '' : res.text()));
      return res.text();
    };
    const first = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'add legs' }] };
    setFakeLlmScript([
      { toolCalls: [{ toolName: 'propose_changes', input: { operations: [{ op: 'create', entity: 'section', label: 'Legs day marker', ref: null }] } }] },
      { text: 'Here you go.' },
    ]);
    await send([first]);
    const tools = fakeLlmCalls[0].tools.map((x) => x.name);
    for (const name of ['read', 'propose_changes', 'search_foods']) assert.ok(tools.includes(name), name);
    for (const name of ['propose_entry', 'propose_mutation', 'list_resources', 'query_series']) assert.ok(!tools.includes(name), name);

    const list = await (await fetch(`${baseUrl}/api/chat/active`, { headers: user.authHeader() })).json();
    const reply = list.data.messages.find((m) => m.role === 'assistant');
    const card = reply.parts.find((p) => p.type === 'tool-propose_changes');
    assert.equal(card.output.operations[0].label, 'Legs day marker');
    assert.equal(await count('sections'), 0);

    setFakeLlmScript([{ text: 'Sure.' }]);
    await send([first, { id: reply.message_id, role: 'assistant', parts: reply.parts }, { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'ok' }] }]);
    const results = fakeLlmCalls[0].prompt.filter((m) => m.role === 'tool').flatMap((m) => m.content);
    assert.equal(results[0].output.value.plan_id, card.output.plan_id);
    assert.equal(results[0].output.value.operations, undefined);

    setFakeLlmScript([{ text: 'Classic.' }]);
    await send([{ id: 'u3', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], { toolset: undefined });
    assert.ok(fakeLlmCalls[0].tools.some((x) => x.name === 'propose_entry'));
  });
});
