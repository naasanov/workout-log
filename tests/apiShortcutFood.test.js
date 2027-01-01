// One-shot food endpoint (task 5.3): answers "sent" at once, logs from a background shortcut run with
// one or several photos, and the chat shows in Chat History marked as a shortcut chat. Scripted fake model.
// Run with: DB_NAME=workout_log_test_api53 pnpm run test:file tests/apiShortcutFood.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

delete process.env.JAWSDB_URL;
process.env.PEAK_FAKE_EXTERNALS = '1';
delete process.env.PEAK_FAKE_LLM_SCRIPT;

const BASE = '/api/v1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(20);
  }
}
const PHOTO = 'data:image/jpeg;base64,/9j/AAAA';
const PROPOSE = {
  toolCalls: [{
    toolName: 'propose_entry',
    input: {
      meal: 'lunch', name: 'Chicken bowl', source: 'photo',
      ingredients: [{ name: 'Chicken', source: 'manual', grams: 150, calories: 250, protein_g: 40, carbs_g: 0, fat_g: 8 }],
    },
  }],
};

async function req(baseUrl, method, path, { apiKey, token, body, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (apiKey) h['X-API-Key'] = apiKey;
  if (token) h.Cookie = `peak_session=${token}`;
  const res = await fetch(`${baseUrl}${BASE}${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}

test('api one-shot food entry', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const apiV1 = db.requireTs('routes/apiV1.ts').default;
  const chat = db.requireTs('routes/chat.ts').default;
  const runs = db.requireTs('services/agent/runs.ts');
  const { setFakeLlmScript, resetFakeLlm, fakeLlmCalls } = db.requireTs('services/external/fakes/index.ts');
  const { server, baseUrl } = await db.startTestServer(BASE, apiV1);
  const chatServer = await db.startTestServer('/api/chat', chat);
  t.beforeEach(async () => { await db.resetDb(); resetFakeLlm(); runs.resetRunRegistryForTests(); });
  t.after(async () => {
    resetFakeLlm();
    runs.resetRunRegistryForTests();
    await db.stopTestServer(server);
    await db.stopTestServer(chatServer.server);
    await db.closePool();
  });

  async function keyFor(user) {
    return (await req(baseUrl, 'POST', '/keys', { token: user.token, body: { label: 'k' } })).body.data.key;
  }
  const entries = async (user) => (await pool.query('SELECT name, calories, source FROM food_entries WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]))[0];
  const runRow = async (id) => (await pool.query('SELECT status, kind, error FROM assistant_runs WHERE id = ?', [id]))[0][0];
  const ended = (id) => waitFor(async () => { const r = await runRow(id); return r.status !== 'running' ? r : null; });

  await t.test('answers sent immediately and the background run logs the entry', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    setFakeLlmScript([{ ...PROPOSE, delayMs: 50 }, { text: 'Logged.' }]);
    const r = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'chicken bowl', date: '2026-12-02' } });
    assert.equal(r.status, 202);
    assert.equal(r.body.data.status, 'sent');
    assert.equal(typeof r.body.data.runId, 'number');
    assert.deepEqual(await entries(user), []);

    const row = await ended(r.body.data.runId);
    assert.equal(row.status, 'completed', row.error);
    assert.equal(row.kind, 'shortcut');
    const rows = await entries(user);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Chicken bowl');
    const [[day]] = await pool.query("SELECT DATE_FORMAT(date, '%Y-%m-%d') AS d FROM food_entries WHERE user_uuid = UUID_TO_BIN(?)", [user.uuid]);
    assert.equal(day.d, '2026-12-02');
  });

  await t.test('several photos are accepted and reach the model; the single image field still works', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    setFakeLlmScript([PROPOSE, { text: 'Logged.' }]);
    const many = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'lunch', images: [PHOTO, PHOTO, PHOTO] } });
    assert.equal(many.status, 202);
    await ended(many.body.data.runId);
    const sent = JSON.stringify(fakeLlmCalls[0]);
    assert.equal((sent.match(/image\/jpeg|data:image\/jpeg/g) ?? []).length >= 3, true);
    const [[msg]] = await pool.query(
      "SELECT parts FROM chat_messages WHERE conversation_id = ? AND role = 'user'", [many.body.data.conversationId]);
    assert.equal(JSON.parse(msg.parts).filter((p) => p.type === 'data-imageExpired').length, 3);

    setFakeLlmScript([PROPOSE, { text: 'Logged.' }]);
    const one = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'lunch', image: PHOTO } });
    assert.equal(one.status, 202);
    await ended(one.body.data.runId);
    const [[msg1]] = await pool.query(
      "SELECT parts FROM chat_messages WHERE conversation_id = ? AND role = 'user'", [one.body.data.conversationId]);
    assert.equal(JSON.parse(msg1.parts).filter((p) => p.type === 'data-imageExpired').length, 1);
    assert.equal((await entries(user)).length, 2);
  });

  await t.test('validation: prompt and images are checked with fieldErrors', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    const noPrompt = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: '  ' } });
    assert.equal(noPrompt.status, 400);
    assert.ok(noPrompt.body.fieldErrors.prompt);
    const badImage = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'x', images: ['not-a-data-url'] } });
    assert.equal(badImage.status, 400);
    assert.ok(badImage.body.fieldErrors['images.0']);
    const tooMany = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'x', images: Array(7).fill(PHOTO) } });
    assert.equal(tooMany.status, 400);
  });

  await t.test('a repeated request ID returns the same "sent" without a second run', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    setFakeLlmScript([PROPOSE, { text: 'Logged.' }]);
    const headers = { 'Idempotency-Key': 'food-1' };
    const a = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'lunch' }, headers });
    const b = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'lunch' }, headers });
    assert.deepEqual(b.body, a.body);
    await ended(a.body.data.runId);
    assert.equal((await entries(user)).length, 1);
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM assistant_runs');
    assert.equal(n.n, 1);
  });

  await t.test('the chat is listed in Chat History as a shortcut chat and leaves the active chat alone', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    const [ins] = await pool.query('INSERT INTO conversations (user_uuid) VALUES (UUID_TO_BIN(?))', [user.uuid]);
    await pool.query(
      `INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts)
       VALUES (UUID_TO_BIN(?), ?, 'm1', 'user', '[{"type":"text","text":"hi"}]')`, [user.uuid, ins.insertId]);
    setFakeLlmScript([PROPOSE, { text: 'Logged.' }]);
    const r = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'a chicken bowl for lunch' } });
    await ended(r.body.data.runId);

    const res = await fetch(`${chatServer.baseUrl}/api/chat/conversations`, { headers: { Cookie: `peak_session=${user.token}` } });
    const list = await res.json();
    const shortcut = list.data.find((c) => c.id === r.body.data.conversationId);
    assert.equal(shortcut.source, 'shortcut');
    assert.equal(shortcut.active, false);
    assert.equal(shortcut.title, 'Logged lunch · 250 kcal');
    const mine = list.data.find((c) => c.id === ins.insertId);
    assert.equal(mine.active, true);
    assert.equal(mine.source, 'chat');
  });

  await t.test('a run that proposes no entry fails and logs nothing', async () => {
    const user = await db.createTestUser();
    const apiKey = await keyFor(user);
    setFakeLlmScript([{ text: 'What did you eat?' }]);
    const r = await req(baseUrl, 'POST', '/nutrition/entry', { apiKey, body: { prompt: 'something' } });
    const row = await ended(r.body.data.runId);
    assert.equal(row.status, 'failed');
    assert.deepEqual(await entries(user), []);
  });
});
