// Soft delete and undo, batch day actions, pins, recipes, search ranking, trends, bio and
// suggested targets, against a real MySQL schema.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const db = require('../scripts/testDb');

const ing = (overrides = {}) => ({
  name: 'Oats', grams: 100, source: 'manual', calories: 100, protein_g: 10, carbs_g: 10, fat_g: 2, ...overrides,
});
const serving = (overrides = {}) =>
  ing({ grams: null, serving_qty: 1, serving_label: '1 slice', ...overrides });
const entry = (overrides = {}) => ({
  localDate: '2024-03-01', meal: 'breakfast', name: 'Porridge', source: 'manual', ingredients: [ing()], ...overrides,
});
const recipe = (overrides = {}) => ({
  kind: 'meal', status: 'saved', name: 'Chili',
  ingredients: [ing({ name: 'Beans', grams: 600, calories: 600 }), ing({ name: 'Beef', grams: 200, calories: 400 })],
  servings: [], ...overrides,
});

test('nutrition overhaul', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database.');
    return;
  }
  await db.setupTestDb();
  const express = require('express');
  const app = express.Router();
  app.use('/nutrition', db.requireTs('routes/nutrition.ts').default);
  app.use('/users', db.requireTs('routes/users.ts').default);
  const { server, baseUrl } = await db.startTestServer('/api', app);
  const pool = db.getPool();
  const { userToday } = db.requireTs('services/time/userToday.ts');
  const { shiftDateString } = db.requireTs('services/time/zoned.ts');

  async function call(user, method, url, body) {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...user.authHeader() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }
  const api = (user) => ({
    get: (url) => call(user, 'GET', `/nutrition${url}`),
    post: (url, body) => call(user, 'POST', `/nutrition${url}`, body),
    put: (url, body) => call(user, 'PUT', `/nutrition${url}`, body),
    patch: (url, body) => call(user, 'PATCH', `/nutrition${url}`, body),
    del: (url) => call(user, 'DELETE', `/nutrition${url}`),
  });
  async function setup() {
    const user = await db.createTestUser();
    return { user, ...api(user), today: (await userToday(user.uuid)).date };
  }
  const add = async (c, overrides) => (await c.post('/entries', entry(overrides))).body.data.id;
  const dayIds = async (c, date) => (await c.get(`/day/${date}`)).body.data.entries.map((e) => e.id);
  const count = async (sql, params) => Number((await pool.query(sql, params))[0][0].n);

  t.beforeEach(() => db.resetDb());
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  await t.test('goals take sugar and sodium, merge, warn and name bad fields', async () => {
    const c = await setup();
    await c.put('/goals', { calories: 2000, sugar_g: 40 });
    const merged = await c.put('/goals', { sodium_mg: 2300 });
    assert.equal(merged.body.data.sugar_g, 40);
    assert.equal(merged.body.data.sodium_mg, 2300);
    assert.deepEqual(merged.body.warnings, []);
    assert.equal((await c.put('/goals', { calories: 12000 })).body.warnings[0].field, 'calories');
    const bad = await c.put('/goals', { protein_g: -1 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.fieldErrors.protein_g, "Protein can't be negative");
  });

  await t.test('entry saves return warnings and still save', async () => {
    const c = await setup();
    const res = await c.post('/entries', entry({ ingredients: [ing({ calories: 12000, fat_g: 600 })] }));
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.warnings.map((w) => w.field), ['calories', 'fat_g']);
    const patched = await c.patch(`/entries/${res.body.data.id}`, entry());
    assert.deepEqual(patched.body.warnings, []);
    const bad = await c.post('/entries', entry({ ingredients: [ing({ protein_g: -3 })] }));
    assert.equal(bad.body.fieldErrors['ingredients.0.protein_g'], "Protein can't be negative");
  });

  await t.test('a deleted entry is hidden from every reader and restore brings it back', async () => {
    const c = await setup();
    const id = await add(c, { localDate: c.today });
    const other = await setup();
    assert.equal((await other.del(`/entries/${id}`)).status, 404);
    assert.equal((await c.post(`/entries/${id}/restore`)).status, 404);
    assert.equal((await c.del(`/entries/${id}`)).status, 200);

    assert.deepEqual(await dayIds(c, c.today), []);
    assert.equal((await c.get(`/entries/${id}`)).status, 404);
    assert.equal((await c.patch(`/entries/${id}`, entry())).status, 404);
    assert.equal((await c.del(`/entries/${id}`)).status, 404);
    assert.deepEqual((await c.get('/recent-foods')).body.data, []);
    const store = db.requireTs('services/nutrition/store.ts');
    assert.deepEqual(await store.searchFoodHistory(c.user.uuid, 'porridge'), []);
    assert.deepEqual(await store.recentEntries(c.user.uuid, 3), []);
    const { dailyTotals } = db.requireTs('services/nutrition/rangeReads.ts');
    assert.equal((await dailyTotals(c.user.uuid, c.today, c.today))[0].entryCount, 0);
    const { buildMetricSql } = db.requireTs('services/analytics/sql.ts');
    const metric = buildMetricSql(c.user.uuid, { kind: 'nutrition', field: 'calories' });
    assert.equal(await count(`SELECT COUNT(*) AS n FROM food_entries WHERE ${metric.conditions.join(' AND ')}`, metric.params), 0);
    const { getToolUsage } = db.requireTs('services/admin/toolUsage.ts');
    assert.equal((await getToolUsage(c.today, c.today, c.user.uuid)).totals.food, 0);
    const { buildExport } = db.requireTs('services/auth/accountData.ts');
    assert.deepEqual((await buildExport(c.user.uuid)).nutrition.entries, []);

    assert.equal((await other.post(`/entries/${id}/restore`)).status, 404);
    const restored = await c.post(`/entries/${id}/restore`);
    assert.equal(restored.body.data.ingredients.length, 1);
    assert.deepEqual(await dayIds(c, c.today), [id]);
  });

  await t.test('custom food delete, restore and used_in_entries', async () => {
    const c = await setup();
    const food = (await c.post('/custom-foods', recipe())).body.data;
    await add(c, { from_custom_food_id: food.id });
    assert.equal((await c.get(`/custom-foods/${food.id}`)).body.data.used_in_entries, 1);
    assert.equal((await (await setup()).del(`/custom-foods/${food.id}`)).status, 404);
    assert.equal((await c.del(`/custom-foods/${food.id}`)).status, 200);
    assert.equal((await c.get(`/custom-foods/${food.id}`)).status, 404);
    assert.equal((await c.patch(`/custom-foods/${food.id}`, recipe())).status, 404);
    assert.deepEqual((await c.get('/custom-foods')).body.data, []);
    assert.deepEqual((await c.get('/custom-foods/recent')).body.data, []);
    const store = db.requireTs('services/nutrition/store.ts');
    assert.deepEqual(await store.searchCustomFoods(c.user.uuid, 'chili'), []);
    assert.equal((await c.post(`/custom-foods/${food.id}/restore`)).body.data.ingredients.length, 2);
  });

  await t.test('maintenance purges rows deleted over 30 days ago with their children', async () => {
    const c = await setup();
    const old = await add(c);
    const recent = await add(c);
    const food = (await c.post('/custom-foods', recipe())).body.data;
    await c.del(`/entries/${old}`);
    await c.del(`/entries/${recent}`);
    await c.del(`/custom-foods/${food.id}`);
    await pool.query('UPDATE food_entries SET deleted_at = DATE_SUB(NOW(), INTERVAL 31 DAY) WHERE id = ?', [old]);
    await pool.query('UPDATE custom_foods SET deleted_at = DATE_SUB(NOW(), INTERVAL 31 DAY) WHERE id = ?', [food.id]);
    const { purgeSoftDeletedNutrition } = require(path.join(__dirname, '../scripts/maintenance.js'));
    assert.deepEqual(await purgeSoftDeletedNutrition(pool), { entries: 1, customFoods: 1, pins: 0 });
    assert.equal(await count('SELECT COUNT(*) AS n FROM food_entry_ingredients WHERE entry_id = ?', [old]), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM food_entry_ingredients WHERE entry_id = ?', [recent]), 1);
    assert.equal(await count('SELECT COUNT(*) AS n FROM custom_food_ingredients WHERE custom_food_id = ?', [food.id]), 0);
  });

  await t.test('log again, copy, clear and batch delete and restore', async () => {
    const c = await setup();
    const a = await add(c);
    const b = await add(c, { meal: 'lunch', name: 'Soup' });

    const again = await c.post(`/entries/${a}/log-again`);
    assert.equal(again.status, 201);
    const copy = (await c.get(`/entries/${again.body.data.ids[0]}`)).body.data;
    assert.equal(copy.date, c.today);
    assert.equal(copy.meal, 'breakfast');
    assert.equal(copy.ingredients.length, 1);

    const empty = await c.post('/entries/copy', { from_date: '2000-01-01', to_date: '2024-03-02' });
    assert.equal(empty.status, 400);
    const copied = await c.post('/entries/copy', { from_date: '2024-03-01', to_date: '2024-03-02' });
    assert.equal(copied.body.data.ids.length, 2);
    await c.post('/entries/copy', { from_date: '2024-03-01', meal: 'lunch', to_date: '2024-03-02' });
    assert.equal((await dayIds(c, '2024-03-02')).length, 3);
    const cleared = await c.post('/entries/clear', { date: '2024-03-02', meal: 'lunch' });
    assert.equal(cleared.body.data.ids.length, 2);
    assert.equal((await dayIds(c, '2024-03-02')).length, 1);
    await c.post('/entries/restore', { ids: cleared.body.data.ids });
    assert.equal((await dayIds(c, '2024-03-02')).length, 3);

    const other = await setup();
    const foreign = await add(other);
    assert.equal((await c.post(`/entries/${foreign}/log-again`)).status, 404);
    assert.equal((await c.post('/entries/delete', { ids: [a, foreign] })).status, 404);
    assert.deepEqual(await dayIds(c, '2024-03-01'), [a, b]);
    assert.deepEqual((await c.post('/entries/delete', { ids: [a, b] })).body.data.ids, [a, b]);
    assert.equal((await c.post('/entries/restore', { ids: [a, foreign] })).status, 404);
    assert.deepEqual(await dayIds(c, '2024-03-01'), []);
    await c.post('/entries/restore', { ids: [a, b] });
    assert.deepEqual(await dayIds(c, '2024-03-01'), [a, b]);
    assert.equal((await c.post('/entries/delete', { ids: Array.from({ length: 201 }, (_, i) => i + 1) })).status, 400);
  });

  await t.test('recent foods are distinct by name with the newest winning', async () => {
    const c = await setup();
    await add(c);
    const newest = await add(c, { ingredients: [ing({ grams: 150, calories: 150 })] });
    const two = await add(c, { name: 'Sandwich', ingredients: [serving({ serving_qty: 2 }), ing()] });
    const { data } = (await c.get('/recent-foods')).body;
    assert.deepEqual(data.map((f) => [f.entry_id, f.amount]), [[two, null], [newest, '150 g']]);
    assert.equal((await c.get('/recent-foods?limit=1')).body.data.length, 1);
  });

  await t.test('pins: create once, order, log, delete and restore', async () => {
    const c = await setup();
    const a = await add(c);
    const b = await add(c, { name: 'Soup', meal: 'dinner' });
    const first = await c.post('/pins', { entry_id: a });
    assert.equal(first.status, 201);
    const same = await c.post('/pins', { entry_id: a });
    assert.equal(same.status, 200);
    assert.equal(same.body.data.id, first.body.data.id);
    const second = (await c.post('/pins', { entry_id: b })).body.data;
    const ids = [second.id, first.body.data.id];

    const other = await setup();
    assert.equal((await other.post('/pins', { entry_id: a })).status, 404);
    assert.equal((await other.post(`/pins/${ids[0]}/log`, {})).status, 404);
    assert.equal((await other.del(`/pins/${ids[0]}`)).status, 404);
    assert.equal((await other.put('/pins/order', { ids })).status, 404);
    assert.equal((await c.put('/pins/order', { ids: [ids[0]] })).status, 400);
    assert.deepEqual((await c.put('/pins/order', { ids })).body.data.map((p) => p.id), ids);

    const logged = await c.post(`/pins/${second.id}/log`);
    assert.equal(logged.body.data.meal, 'dinner');
    assert.equal(logged.body.data.date, c.today);
    await c.post(`/pins/${second.id}/log`, { meal: 'lunch', date: '2024-03-05' });
    assert.equal((await c.post(`/pins/${second.id}/log`, {})).body.data.meal, 'lunch');

    await c.del(`/pins/${second.id}`);
    assert.equal((await c.get('/pins')).body.data.length, 1);
    assert.equal((await c.post(`/pins/${second.id}/log`, {})).status, 404);
    await c.post(`/pins/${second.id}/restore`);
    assert.deepEqual((await c.get('/pins')).body.data.map((p) => p.id), ids);
  });

  await t.test('suggestions need 3 logs in 14 days and drop pinned and dismissed names', async () => {
    const c = await setup();
    const log = async (name, times, localDate = c.today) => {
      let id;
      for (let i = 0; i < times; i++) id = await add(c, { name, localDate });
      return id;
    };
    const coffee = await log('Coffee', 4);
    await log('Shake', 3);
    await log('Twice', 2);
    await log('Stale', 3, shiftDateString(c.today, -14));
    const names = async () => (await c.get('/pins/suggestions')).body.data.map((s) => s.name);
    assert.deepEqual(await names(), ['Coffee', 'Shake']);
    await c.post('/pins', { entry_id: coffee });
    await c.post('/pins/suggestions/dismiss', { name: 'shake' });
    assert.deepEqual(await names(), []);
    for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) await log(name, 3);
    assert.equal((await names()).length, 5);
  });

  await t.test('recipe portions resolve chains and reject bad references', async () => {
    const c = await setup();
    const bowl = { label: 'Bowl', def_type: 'grams', def_value: 400 };
    const half = { label: 'Half bowl', def_type: 'portion', def_value: 0.5, base_label: 'Bowl' };
    const res = await c.post('/custom-foods', recipe({ servings: [bowl, half], needs_check: ['fat_g'] }));
    assert.equal(res.status, 201);
    const food = res.body.data;
    assert.deepEqual(food.portions.map((p) => [p.label, p.grams, p.calories]), [
      ['Gram', 1, 1.25], ['Whole batch', 800, 1000], ['Bowl', 400, 500], ['Half bowl', 200, 250],
    ]);
    assert.equal(food.portions[3].def_type, 'portion');
    assert.equal(food.servings[1].def_type, 'grams');
    assert.deepEqual(food.needs_check, ['fat_g']);
    const copy = (await c.post(`/custom-foods/${food.id}/duplicate`)).body.data;
    assert.equal(copy.portions[3].base_label, 'Bowl');

    for (const [servings, key] of [
      [[half], 'servings.0.base_label'],
      [[half, bowl], 'servings.0.base_label'],
      [[{ ...half, label: 'Bowl' }], 'servings.0.base_label'],
      [[{ ...bowl, def_type: 'portion', base_label: 'Half bowl' }, half], 'servings.0.base_label'],
    ]) {
      const bad = await c.patch(`/custom-foods/${food.id}`, recipe({ servings }));
      assert.equal(bad.status, 400);
      assert.ok(bad.body.fieldErrors[key], JSON.stringify(bad.body));
    }
    assert.equal((await c.get(`/custom-foods/${food.id}`)).body.data.servings.length, 2);
  });

  await t.test('a weightless batch keeps fraction portions until batch_grams gives it a weight', async () => {
    const c = await setup();
    const input = recipe({
      ingredients: [serving({ calories: 300 })],
      servings: [{ label: 'Half', def_type: 'fraction', def_value: 0.5 }],
    });
    const food = (await c.post('/custom-foods', input)).body.data;
    assert.equal(food.total_grams, null);
    assert.deepEqual(food.servings, []);
    assert.deepEqual(food.portions.map((p) => [p.label, p.grams, p.calories]), [['Whole batch', null, 300], ['Half', null, 150]]);

    const weighed = (await c.patch(`/custom-foods/${food.id}`, { ...input, batch_grams: 500 })).body.data;
    assert.equal(weighed.total_grams, 500);
    assert.deepEqual(weighed.portions.map((p) => p.label), ['Gram', 'Whole batch', 'Half']);
    assert.equal(weighed.servings[0].grams, 250);
    // A save that omits batch_grams keeps it; null clears it.
    assert.equal((await c.patch(`/custom-foods/${food.id}`, input)).body.data.total_grams, 500);
    assert.equal((await c.patch(`/custom-foods/${food.id}`, { ...input, batch_grams: null })).body.data.total_grams, null);
  });

  await t.test('custom foods return per-serving values', async () => {
    const c = await setup();
    const res = await c.post('/custom-foods', {
      kind: 'food', status: 'saved', name: 'Bar', servings: [],
      ingredients: [serving({ serving_label: '1 bar', serving_qty: 1, calories: 210 })],
    });
    assert.equal(res.body.data.per_serving.label, '1 bar');
    assert.equal(res.body.data.per_serving.calories, 210);
  });

  await t.test('logging a portion, save-and-log and save-as-recipe', async () => {
    const c = await setup();
    const food = (await c.post('/custom-foods', recipe({ servings: [{ label: 'Bowl', def_type: 'grams', def_value: 400 }] }))).body.data;
    const logged = await c.post(`/custom-foods/${food.id}/log`, { portion_key: 'custom:Bowl', quantity: 1.5, meal: 'dinner' });
    assert.equal(logged.status, 201);
    assert.equal(logged.body.data.name, 'Chili');
    assert.equal(logged.body.data.calories, 750);
    assert.equal(logged.body.data.date, c.today);
    assert.equal(logged.body.data.ingredients[0].serving_label, 'Bowl');
    const grams = await c.post(`/custom-foods/${food.id}/log`, { portion_key: 'gram', quantity: 80, meal: 'lunch', date: '2024-03-01' });
    assert.equal(grams.body.data.calories, 100);
    assert.equal(grams.body.data.ingredients[0].grams, 80);
    assert.equal((await (await setup()).post(`/custom-foods/${food.id}/log`, { portion_key: 'batch', quantity: 1, meal: 'lunch' })).status, 404);

    const before = await count('SELECT COUNT(*) AS n FROM custom_foods');
    const failed = await c.post('/custom-foods/save-and-log', {
      recipe: recipe({ name: 'Stew' }), portion_key: 'custom:Nope', quantity: 1, meal: 'dinner',
    });
    assert.equal(failed.status, 400);
    assert.equal(await count('SELECT COUNT(*) AS n FROM custom_foods'), before);
    const both = await c.post('/custom-foods/save-and-log', {
      recipe: recipe({ name: 'Stew', status: 'draft' }), portion_key: 'batch', quantity: 0.5, meal: 'dinner',
    });
    assert.equal(both.status, 201);
    assert.equal(both.body.data.custom_food.status, 'saved');
    assert.equal(both.body.data.entry.calories, 500);

    const id = await add(c);
    const total = await count('SELECT COUNT(*) AS n FROM custom_foods');
    const prefill = await c.post(`/entries/${id}/save-as-recipe`);
    assert.equal(prefill.body.data.name, 'Porridge');
    assert.equal(prefill.body.data.ingredients.length, 1);
    assert.equal(await count('SELECT COUNT(*) AS n FROM custom_foods'), total);
    assert.equal((await (await setup()).post(`/entries/${id}/save-as-recipe`)).status, 404);
  });

  await t.test('search ranks own, generic, branded and drops cross-source repeats', () => {
    const { rankByTier } = db.requireTs('services/nutrition/providers.ts');
    const food = (name, source, tier, calories) => ({ name, source, tier, source_ref: name, per100g: { calories } });
    const ranked = rankByTier([
      food('Banana', 'off', 'branded', 90),
      food('Banana Chips', 'usda', 'branded', 500),
      food('banana', 'usda', 'generic', 89),
      food('Banana', 'fatsecret', 'generic', 140),
      food('My banana bread', 'custom', 'own', 300),
    ]);
    assert.deepEqual(ranked.map((f) => `${f.tier}:${f.name}`), [
      'own:My banana bread', 'generic:banana', 'generic:Banana', 'branded:Banana Chips',
    ]);
  });

  await t.test('trends summarise the range with and without empty days', async () => {
    const c = await setup();
    await c.put('/goals', { calories: 2000 });
    const log = (daysAgo, calories) => add(c, { localDate: shiftDateString(c.today, -daysAgo), ingredients: [ing({ calories })] });
    await log(0, 2100);
    await log(1, 1000);
    await log(7, 9000);
    const week = (await c.get('/trends?range=week')).body.data;
    assert.equal(week.days.length, 7);
    assert.deepEqual(week.summary, { avg_calories: 1550, days_on_target: 1, days_counted: 2 });
    assert.equal(week.averages.protein_g, 10);
    assert.equal(week.weight.show, false);
    const all = (await c.get('/trends?range=week&count_empty=1')).body.data;
    assert.equal(all.summary.days_counted, 7);
    assert.equal(all.summary.avg_calories, 3100 / 7);

    await pool.query("UPDATE users SET body_weight_unit = 'kg' WHERE user_uuid = UUID_TO_BIN(?)", [c.user.uuid]);
    for (const daysAgo of [3, 1]) {
      await pool.query('INSERT INTO body_weight (user_uuid, weight, date) VALUES (UUID_TO_BIN(?), 200, DATE_SUB(NOW(), INTERVAL ? DAY))', [c.user.uuid, daysAgo]);
    }
    const month = (await c.get('/trends?range=month')).body.data;
    assert.equal(month.days.length, 30);
    assert.equal(month.weight.show, true);
    assert.equal(month.weight.unit, 'kg');
    assert.equal(month.weight.points[0].weight, 90.718);
    assert.equal((await c.get('/trends?range=year')).status, 400);
  });

  await t.test('bio merges, validates, and feeds suggested targets', async () => {
    const c = await setup();
    const missing = await c.post('/goals/suggest', { aim: 'lose', activity: 'light' });
    assert.equal(missing.status, 422);
    assert.deepEqual(missing.body.missing, ['height_cm', 'gender', 'birth_year', 'weight']);

    const year = Number(c.today.slice(0, 4));
    await call(c.user, 'PUT', '/users/bio', { height_cm: 180, gender: 'male' });
    const saved = await call(c.user, 'PUT', '/users/bio', { birth_year: year - 30 });
    assert.equal(saved.body.data.height_cm, 180);
    assert.equal(saved.body.data.age, 30);
    assert.equal(saved.body.data.weight, null);
    for (const bad of [{ height_cm: 30 }, { birth_year: year - 5 }, { gender: 'x' }]) {
      assert.equal((await call(c.user, 'PUT', '/users/bio', bad)).status, 400);
    }
    await pool.query('INSERT INTO body_weight (user_uuid, weight) VALUES (UUID_TO_BIN(?), 180)', [c.user.uuid]);
    assert.equal((await call(c.user, 'GET', '/users/bio')).body.data.weight, 180);

    const res = await c.post('/goals/suggest', { aim: 'lose', activity: 'moderate' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.floor_applied, false);
    assert.equal(res.body.data.goals.protein_g, 144);
    assert.equal((await c.get('/goals')).body.data.calories, null);
    const { buildExport } = db.requireTs('services/auth/accountData.ts');
    assert.equal((await buildExport(c.user.uuid)).account.settings.heightCm, 180);
  });

  await t.test('suggested targets follow Mifflin-St Jeor and apply the floor', () => {
    const { suggestTargets } = db.requireTs('shared/pure/nutritionTargets.ts');
    const base = { weightLb: 100 / 0.45359237, heightCm: 180, age: 30, gender: 'male', activity: 'light' };
    // 10*100 + 6.25*180 - 150 + 5 = 1980; x1.375 = 2722.5
    const keep = suggestTargets({ ...base, aim: 'maintain', pace: 2 });
    assert.equal(keep.steps.bmr, 1980);
    assert.equal(keep.goals.calories, 2723);
    assert.equal(keep.goals.fat_g, 76);
    assert.equal(keep.goals.fiber_g, 38);
    assert.equal(suggestTargets({ ...base, aim: 'lose' }).goals.calories, 2223);
    assert.equal(suggestTargets({ ...base, aim: 'gain' }).goals.calories, 2973);
    assert.equal(suggestTargets({ ...base, gender: 'other', aim: 'maintain' }).steps.bmr, 1897);
    const floored = suggestTargets({ ...base, weightLb: 100, heightCm: 150, gender: 'female', aim: 'lose', pace: 2 });
    assert.equal(floored.goals.calories, 1200);
    assert.equal(floored.floor_applied, true);
  });

  await t.test('account deletion removes pins and dismissals', async () => {
    const c = await setup();
    await c.post('/pins', { entry_id: await add(c) });
    await c.post('/pins/suggestions/dismiss', { name: 'x' });
    const { deleteAccount } = db.requireTs('services/auth/accountData.ts');
    await deleteAccount(c.user.uuid);
    assert.equal(await count('SELECT COUNT(*) AS n FROM food_pins'), 0);
    assert.equal(await count('SELECT COUNT(*) AS n FROM food_pin_dismissals'), 0);
  });
});
