// Invite-only sign-up, invite code regeneration, account deletion and data export
// (routes/auth.ts, routes/users.ts, services/auth/inviteCodes.ts, services/auth/accountData.ts).
//
// Run with: DB_NAME=workout_log_test_account pnpm run test:file tests/accountLifecycle.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const PASSWORD = 'Password1!';
const ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

test('account lifecycle', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }

  await db.setupTestDb();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', db.requireTs('routes/auth.ts').default);
  app.use('/api/users', db.requireTs('routes/users.ts').default);
  app.use('/api/usage', db.requireTs('routes/usage.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();
  const originalOwnerEmail = process.env.OWNER_EMAIL;

  t.beforeEach(async () => {
    await db.resetDb();
    delete process.env.OWNER_EMAIL;
  });
  t.after(async () => {
    if (originalOwnerEmail === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = originalOwnerEmail;
    await db.stopTestServer(server);
    await db.closePool();
  });

  const send = (method, path, { user, body } = {}) =>
    fetch(`${baseUrl}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(user ? user.authHeader() : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const signup = (inviteCode, email = 'new@example.com') =>
    send('POST', '/auth/signup', { body: { email, password: PASSWORD, inviteCode } });
  const userRow = async (email) =>
    (await pool.query('SELECT BIN_TO_UUID(user_uuid) AS uuid, invite_code, BIN_TO_UUID(invited_by) AS invitedBy FROM users WHERE email = ?', [email]))[0][0];

  await t.test('signup requires a valid invite code and records the inviter', async () => {
    const inviter = await db.createTestUser();

    const missing = await send('POST', '/auth/signup', { body: { email: 'new@example.com', password: PASSWORD } });
    assert.equal(missing.status, 400);
    assert.ok((await missing.json()).fieldErrors.inviteCode);

    const unknown = await signup('ZZZZZZZZ');
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).fieldErrors.inviteCode, "That invite code isn't valid");
    assert.equal(await userRow('new@example.com'), undefined);

    const ok = await signup(inviter.inviteCode);
    assert.equal(ok.status, 201);
    const { data } = await ok.json();
    assert.match(data.user.inviteCode, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
    const row = await userRow('new@example.com');
    assert.equal(row.invitedBy, inviter.uuid);
    assert.match(row.invite_code, ALPHABET);
    assert.notEqual(row.invite_code, inviter.inviteCode);
  });

  await t.test('codes match case-insensitively, ignoring whitespace and one dash', async () => {
    const inviter = await db.createTestUser();
    const code = inviter.inviteCode;
    const variants = [code.toLowerCase(), `  ${code}  `, `${code.slice(0, 4)}-${code.slice(4)}`, `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`];
    for (const [i, variant] of variants.entries()) {
      const res = await signup(variant, `variant${i}@example.com`);
      assert.equal(res.status, 201, `variant ${JSON.stringify(variant)}`);
      assert.equal((await userRow(`variant${i}@example.com`)).invitedBy, inviter.uuid);
    }
    assert.equal((await signup(`${code.slice(0, 2)}--${code.slice(2)}`, 'two@example.com')).status, 400);
  });

  await t.test('the payload of signup, login, logged-in and me carries the invite code', async () => {
    const inviter = await db.createTestUser();
    const shown = `${inviter.inviteCode.slice(0, 4)}-${inviter.inviteCode.slice(4)}`;

    const login = await send('POST', '/auth/login', { body: { email: inviter.email, password: inviter.password } });
    assert.equal(login.status, 201);
    assert.equal((await login.json()).data.user.inviteCode, shown);
    assert.equal((await (await send('GET', '/auth/me', { user: inviter })).json()).data.user.inviteCode, shown);
    assert.equal((await (await send('GET', '/auth/logged-in', { user: inviter })).json()).data.user.inviteCode, shown);
  });

  await t.test('regenerate issues a new code and kills the old one', async () => {
    const inviter = await db.createTestUser();
    const unauth = await send('POST', '/auth/invite-code/regenerate');
    assert.equal(unauth.status, 401);

    const res = await send('POST', '/auth/invite-code/regenerate', { user: inviter });
    assert.equal(res.status, 200);
    const { inviteCode } = (await res.json()).data;
    const bare = inviteCode.replace('-', '');
    assert.match(bare, ALPHABET);
    assert.notEqual(bare, inviter.inviteCode);

    assert.equal((await signup(inviter.inviteCode)).status, 400, 'old code is dead');
    assert.equal((await signup(inviteCode)).status, 201, 'new code works');
  });

  await t.test('existing accounts log in without an invite code', async () => {
    const user = await db.createTestUser();
    const res = await send('POST', '/auth/login', { body: { email: user.email, password: user.password } });
    assert.equal(res.status, 201);
  });

  await t.test('a user created without a code (pre-overhaul insert) gets one on first load', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE users SET invite_code = NULL WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    const me = await (await send('GET', '/auth/me', { user })).json();
    assert.match(me.data.user.inviteCode.replace('-', ''), ALPHABET);
    assert.equal((await userRow(user.email)).invite_code, me.data.user.inviteCode.replace('-', ''));
    const login = await send('POST', '/auth/login', { body: { email: user.email, password: user.password } });
    assert.equal((await login.json()).data.user.inviteCode, me.data.user.inviteCode, 'code is stable once assigned');
  });

  // Gives the user at least one row in every table that holds user data and returns the
  // per-table counts, each as a [label, SQL counting that user's rows] pair.
  async function seedEverything(user) {
    const q = (sql, params) => pool.query(sql, params);
    const u = user.uuid;
    const [sec] = await q('INSERT INTO sections (user_uuid, label) VALUES (UUID_TO_BIN(?), ?)', [u, 'Chest']);
    const [mov] = await q('INSERT INTO movements (section_id, label) VALUES (?, ?)', [sec.insertId, 'Bench']);
    const [vari] = await q('INSERT INTO variations (movement_id, label, weight, reps) VALUES (?, ?, ?, ?)', [mov.insertId, 'Barbell', 135, 5]);
    await q('INSERT INTO variation_history (variation_id, weight, reps) VALUES (?, ?, ?)', [vari.insertId, 130, 5]);
    await q('INSERT INTO body_weight (user_uuid, weight) VALUES (UUID_TO_BIN(?), ?)', [u, 180]);
    const [entry] = await q(
      "INSERT INTO food_entries (user_uuid, date, meal, name, source, calories) VALUES (UUID_TO_BIN(?), '2026-12-01', 'lunch', 'Rice', 'manual', 200)",
      [u],
    );
    await q("INSERT INTO food_entry_ingredients (entry_id, name, grams, source) VALUES (?, 'Rice', 100, 'manual')", [entry.insertId]);
    const [food] = await q("INSERT INTO custom_foods (user_uuid, kind, name) VALUES (UUID_TO_BIN(?), 'food', 'Shake')", [u]);
    await q("INSERT INTO custom_food_ingredients (custom_food_id, name, grams, source) VALUES (?, 'Milk', 200, 'manual')", [food.insertId]);
    await q("INSERT INTO custom_food_servings (custom_food_id, label, def_type, def_value, grams) VALUES (?, 'cup', 'grams', 200, 200)", [food.insertId]);
    await q('INSERT INTO nutrition_goals (user_uuid, calories) VALUES (UUID_TO_BIN(?), 2400)', [u]);
    await q("INSERT INTO habits (user_uuid, name) VALUES (UUID_TO_BIN(?), 'walk')", [u]);
    await q("INSERT INTO habit_tallies (user_uuid, habit_name, date, count) VALUES (UUID_TO_BIN(?), 'walk', '2026-12-01', 2)", [u]);
    const [conv] = await q("INSERT INTO conversations (user_uuid, title) VALUES (UUID_TO_BIN(?), 'Hello')", [u]);
    await q(
      "INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts) VALUES (UUID_TO_BIN(?), ?, 'm1', 'user', ?)",
      [u, conv.insertId, JSON.stringify([{ type: 'text', text: 'hi there' }])],
    );
    await q(
      "INSERT INTO proposal_resolutions (user_uuid, conversation_id, tool_call_id, kind, status) VALUES (UUID_TO_BIN(?), ?, 'tc1', 'entry', 'confirmed')",
      [u, conv.insertId],
    );
    const [fb] = await q("INSERT INTO feedback (user_uuid, category, message) VALUES (UUID_TO_BIN(?), 'bug', 'It broke')", [u]);
    await q("INSERT INTO feedback_attachments (feedback_id, mime_type, image_data, public_token) VALUES (?, 'image/png', 'xx', ?)", [fb.insertId, `tok${u.replace(/-/g, '')}`.slice(0, 32)]);
    await q("INSERT INTO api_keys (key_hash, label, user_uuid) VALUES (?, 'Shortcut', UUID_TO_BIN(?))", [`secret-hash-${u}`, u]);
    await q("INSERT INTO tab_preferences (user_uuid, enabled_tabs, known_tabs) VALUES (UUID_TO_BIN(?), JSON_ARRAY('workouts'), JSON_ARRAY('workouts'))", [u]);
    await q("INSERT INTO tokens (user_uuid, token, expires_at) VALUES (UUID_TO_BIN(?), 'legacy', DATE_ADD(NOW(), INTERVAL 1 DAY))", [u]);
    await q(
      'INSERT INTO ai_usage (user_uuid, model, input_tokens, output_tokens, cost_usd, steps) VALUES (UUID_TO_BIN(?), ?, 100, 50, 0.25, 1)',
      [u, 'gpt-5.5'],
    );
    // users has the session from createTestUser; the sessions table is covered by cascade.

    const own = 'UUID_TO_BIN(?)';
    return [
      ['sections', `SELECT COUNT(*) n FROM sections WHERE user_uuid = ${own}`],
      ['movements', `SELECT COUNT(*) n FROM movements m JOIN sections s ON s.section_id = m.section_id WHERE s.user_uuid = ${own}`],
      ['variations', `SELECT COUNT(*) n FROM variations v JOIN movements m ON m.movement_id = v.movement_id JOIN sections s ON s.section_id = m.section_id WHERE s.user_uuid = ${own}`],
      ['variation_history', `SELECT COUNT(*) n FROM variation_history h JOIN variations v ON v.variation_id = h.variation_id JOIN movements m ON m.movement_id = v.movement_id JOIN sections s ON s.section_id = m.section_id WHERE s.user_uuid = ${own}`],
      ['body_weight', `SELECT COUNT(*) n FROM body_weight WHERE user_uuid = ${own}`],
      ['food_entries', `SELECT COUNT(*) n FROM food_entries WHERE user_uuid = ${own}`],
      ['food_entry_ingredients', `SELECT COUNT(*) n FROM food_entry_ingredients i JOIN food_entries e ON e.id = i.entry_id WHERE e.user_uuid = ${own}`],
      ['custom_foods', `SELECT COUNT(*) n FROM custom_foods WHERE user_uuid = ${own}`],
      ['custom_food_ingredients', `SELECT COUNT(*) n FROM custom_food_ingredients i JOIN custom_foods f ON f.id = i.custom_food_id WHERE f.user_uuid = ${own}`],
      ['custom_food_servings', `SELECT COUNT(*) n FROM custom_food_servings s JOIN custom_foods f ON f.id = s.custom_food_id WHERE f.user_uuid = ${own}`],
      ['nutrition_goals', `SELECT COUNT(*) n FROM nutrition_goals WHERE user_uuid = ${own}`],
      ['habits', `SELECT COUNT(*) n FROM habits WHERE user_uuid = ${own}`],
      ['habit_tallies', `SELECT COUNT(*) n FROM habit_tallies WHERE user_uuid = ${own}`],
      ['conversations', `SELECT COUNT(*) n FROM conversations WHERE user_uuid = ${own}`],
      ['chat_messages', `SELECT COUNT(*) n FROM chat_messages WHERE user_uuid = ${own}`],
      ['proposal_resolutions', `SELECT COUNT(*) n FROM proposal_resolutions WHERE user_uuid = ${own}`],
      ['feedback', `SELECT COUNT(*) n FROM feedback WHERE user_uuid = ${own}`],
      ['feedback_attachments', `SELECT COUNT(*) n FROM feedback_attachments a JOIN feedback f ON f.id = a.feedback_id WHERE f.user_uuid = ${own}`],
      ['api_keys', `SELECT COUNT(*) n FROM api_keys WHERE user_uuid = ${own}`],
      ['tab_preferences', `SELECT COUNT(*) n FROM tab_preferences WHERE user_uuid = ${own}`],
      ['tokens', `SELECT COUNT(*) n FROM tokens WHERE user_uuid = ${own}`],
      ['sessions', `SELECT COUNT(*) n FROM sessions WHERE user_uuid = ${own}`],
      ['users', `SELECT COUNT(*) n FROM users WHERE user_uuid = ${own}`],
    ];
  }
  const counts = async (checks, uuid) => {
    const out = {};
    for (const [label, sql] of checks) out[label] = (await pool.query(sql, [uuid]))[0][0].n;
    return out;
  };

  await t.test('delete account erases every table for that user and leaves other users alone', async () => {
    const victim = await db.createTestUser({ password: PASSWORD });
    const bystander = await db.createTestUser();
    const checks = await seedEverything(victim);
    await seedEverything(bystander);
    // The bystander signed up with the victim's code.
    await pool.query('UPDATE users SET invited_by = UUID_TO_BIN(?) WHERE user_uuid = UUID_TO_BIN(?)', [victim.uuid, bystander.uuid]);

    const before = await counts(checks, victim.uuid);
    for (const [label, n] of Object.entries(before)) assert.ok(n >= 1, `${label} seeded`);
    const bystanderBefore = await counts(checks, bystander.uuid);

    const res = await send('DELETE', '/users/me', { user: victim, body: { confirm: ' DELETE ', password: PASSWORD } });
    assert.equal(res.status, 200);
    assert.match(res.headers.getSetCookie().find((c) => c.startsWith('peak_session=')) ?? '', /peak_session=;|Expires=Thu, 01 Jan 1970/);

    const after = await counts(checks, victim.uuid);
    for (const [label, n] of Object.entries(after)) assert.equal(n, 0, `${label} erased`);
    assert.deepEqual(await counts(checks, bystander.uuid), bystanderBefore);

    const kept = await userRow(bystander.email);
    assert.equal(kept.invitedBy, null, 'invitee keeps the account, invited_by cleared');
    assert.equal((await send('GET', '/auth/me', { user: victim })).status, 401, 'session ended');
    assert.equal((await send('POST', '/auth/login', { body: { email: victim.email, password: PASSWORD } })).status, 401);
  });

  await t.test('delete account anonymizes ai_usage and the owner report still sums it', async () => {
    const owner = await db.createTestUser();
    const victim = await db.createTestUser({ password: PASSWORD });
    const other = await db.createTestUser();
    process.env.OWNER_EMAIL = owner.email;
    for (const u of [victim, other]) {
      await pool.query('INSERT INTO ai_usage (user_uuid, model, cost_usd, steps) VALUES (UUID_TO_BIN(?), ?, 0.25, 1)', [u.uuid, 'gpt-5.5']);
    }

    const report = async (viewer, query = '') => {
      const res = await send('GET', `/usage${query}`, { user: viewer });
      assert.equal(res.status, 200);
      return (await res.json()).data;
    };
    const beforeTotal = (await report(owner)).totals.costUsd;
    assert.ok(Math.abs(beforeTotal - 0.5) < 1e-6);

    const res = await send('DELETE', '/users/me', { user: victim, body: { confirm: 'delete', password: PASSWORD } });
    assert.equal(res.status, 200);

    const [[{ n, nulls }]] = await pool.query('SELECT COUNT(*) n, SUM(user_uuid IS NULL) nulls FROM ai_usage');
    assert.equal(Number(n), 2);
    assert.equal(Number(nulls), 1);

    const afterOwner = await report(owner);
    assert.ok(Math.abs(afterOwner.totals.costUsd - 0.5) < 1e-6);
    const { DELETED_USER_UUID } = db.requireTs('shared/pure/deletedUser.ts');
    const bucket = afterOwner.byUser.find((r) => r.userUuid === DELETED_USER_UUID);
    assert.ok(bucket, 'deleted-user bucket present');
    assert.equal(bucket.email, null);
    assert.ok(Math.abs(bucket.costUsd - 0.25) < 1e-6);
    assert.equal(afterOwner.byUser.filter((r) => r.userUuid === 'null').length, 0);

    const filtered = await report(owner, `?userUuid=${DELETED_USER_UUID}`);
    assert.ok(Math.abs(filtered.totals.costUsd - 0.25) < 1e-6);

    const own = await report(other);
    assert.ok(Math.abs(own.totals.costUsd - 0.25) < 1e-6);
    assert.deepEqual(own.byUser.map((r) => r.userUuid), [other.uuid]);
  });

  await t.test('delete account rejects a wrong password, a wrong confirmation and anonymous callers', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    const wrongPassword = await send('DELETE', '/users/me', { user, body: { confirm: 'delete', password: 'Nope1234!' } });
    assert.equal(wrongPassword.status, 400);
    assert.ok((await wrongPassword.json()).fieldErrors.password);

    const wrongConfirm = await send('DELETE', '/users/me', { user, body: { confirm: 'remove', password: PASSWORD } });
    assert.equal(wrongConfirm.status, 400);
    assert.ok((await wrongConfirm.json()).fieldErrors.confirm);

    assert.equal((await send('DELETE', '/users/me', { body: { confirm: 'delete', password: PASSWORD } })).status, 401);
    assert.equal((await userRow(user.email)).uuid, user.uuid, 'account still exists');
    assert.equal((await send('GET', '/auth/me', { user })).status, 200);
  });

  await t.test('export contains the caller data and no secrets or other users rows', async () => {
    const me = await db.createTestUser();
    const other = await db.createTestUser();
    await seedEverything(me);
    await seedEverything(other);
    await pool.query("UPDATE feedback SET message = 'other users feedback' WHERE user_uuid = UUID_TO_BIN(?)", [other.uuid]);
    await pool.query("UPDATE conversations SET title = 'other users chat' WHERE user_uuid = UUID_TO_BIN(?)", [other.uuid]);

    assert.equal((await send('GET', '/users/me/export')).status, 401);
    const res = await send('GET', '/users/me/export', { user: me });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="peak-export-\d{4}-\d{2}-\d{2}\.json"$/);
    const text = await res.text();
    const data = JSON.parse(text);

    assert.equal(data.version, 1);
    assert.ok(!Number.isNaN(Date.parse(data.exportedAt)));
    assert.equal(data.account.email, me.email);
    assert.equal(data.account.settings.bodyWeightUnit, 'lb');
    assert.equal(data.workouts[0].label, 'Chest');
    assert.equal(data.workouts[0].movements[0].variations[0].history.length, 1);
    assert.equal(data.bodyWeight[0].weight, 180);
    assert.equal(data.nutrition.goals.calories, 2400);
    assert.equal(data.nutrition.entries[0].date, '2026-12-01');
    assert.equal(data.nutrition.entries[0].ingredients.length, 1);
    assert.equal(data.nutrition.customFoods[0].ingredients.length, 1);
    assert.equal(data.nutrition.customFoods[0].servings.length, 1);
    assert.equal(data.habits.habits[0].name, 'walk');
    assert.equal(data.habits.tallies[0].count, 2);
    assert.equal(data.conversations.length, 1);
    assert.equal(data.conversations[0].messages[0].parts[0].text, 'hi there');
    assert.equal(data.conversations[0].proposalResolutions.length, 1);
    assert.equal(data.feedback[0].message, 'It broke');
    assert.equal(data.feedback[0].attachments.length, 1);
    assert.deepEqual(Object.keys(data.apiKeys[0]).sort(), ['createdAt', 'label', 'lastUsedAt']);

    const [[{ password }]] = await pool.query('SELECT password FROM users WHERE user_uuid = UUID_TO_BIN(?)', [me.uuid]);
    const [[{ key_hash }]] = await pool.query('SELECT key_hash FROM api_keys WHERE user_uuid = UUID_TO_BIN(?)', [me.uuid]);
    for (const secret of [password, key_hash, me.token, require('node:crypto').createHash('sha256').update(me.token).digest('hex'), 'legacy', other.email, 'other users feedback', 'other users chat']) {
      assert.ok(!text.includes(secret), `export must not contain ${secret.slice(0, 12)}`);
    }
  });
});
