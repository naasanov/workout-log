// Chat History, archiving, proposals, stop/retry, quick add, What's New and chat feedback, over real
// HTTP against real MySQL with the fake model.
// Run with: DB_NAME=workout_log_test_chat pnpm run test:file tests/chatHistory.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

delete process.env.JAWSDB_URL;
process.env.PEAK_FAKE_EXTERNALS = '1';
delete process.env.PEAK_FAKE_LLM_SCRIPT;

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
const entry = (name, meal, calories, extra = {}) => ({
  toolName: 'propose_entry',
  input: {
    meal, name, source: 'text', ...extra,
    ingredients: [{ name, source: 'manual', grams: 100, calories, protein_g: 10, carbs_g: 5, fat_g: 2 }],
  },
});

test('chat history', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const chat = db.requireTs('routes/chat.ts').default;
  const store = db.requireTs('services/conversations/store.ts');
  const titles = db.requireTs('services/conversations/titles.ts');
  const runs = db.requireTs('services/agent/runs.ts');
  const fakes = db.requireTs('services/external/fakes/index.ts');
  const { server, baseUrl } = await db.startTestServer('/api/chat', chat);
  const users = await db.startTestServer('/api/users', db.requireTs('routes/users.ts').default);
  const feedback = await db.startTestServer('/api/feedback', db.requireTs('routes/feedback.ts').default);

  t.beforeEach(async () => {
    await titles.waitForTitles();
    await db.resetDb();
    fakes.resetFakeLlm();
    fakes.resetFakeTitles();
    fakes.resetFakeGithub();
    runs.resetRunRegistryForTests();
    runs.runConfig.retentionMs = 120_000;
  });
  t.after(async () => {
    await titles.waitForTitles();
    runs.resetRunRegistryForTests();
    for (const s of [server, users.server, feedback.server]) await db.stopTestServer(s);
    await db.closePool();
  });

  async function call(user, method, path, body, root = `${baseUrl}/api/chat`) {
    const res = await fetch(`${root}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...user.authHeader() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
    return { status: res.status, body: json, text, runId: Number(res.headers.get('x-peak-run-id')) };
  }
  const ended = (runId) => waitFor(async () => {
    const [[row]] = await pool.query('SELECT status, error, conversation_id FROM assistant_runs WHERE id = ?', [runId]);
    return row && row.status !== 'running' ? row : null;
  });
  const active = async (user) => (await call(user, 'GET', '/active')).body.data;
  const get = async (user, id) => (await call(user, 'GET', `/conversations/${id}`)).body.data;
  const list = async (user, q) => (await call(user, 'GET', `/conversations${q === undefined ? '' : `?q=${encodeURIComponent(q)}`}`)).body.data;
  const userMessage = (text, id = `u-${Math.random().toString(36).slice(2)}`) => ({ id, role: 'user', parts: [{ type: 'text', text }] });

  /** Sends one turn the way the client does (its whole history) and waits for the reply. */
  async function turn(user, text, steps) {
    if (steps) fakes.setFakeLlmScript(steps);
    const history = (await active(user)).messages.map((m) => ({ id: m.message_id, role: m.role, parts: m.parts }));
    const res = await call(user, 'POST', '/', { messages: [...history, userMessage(text)] });
    assert.equal(res.status, 200, res.text);
    const row = await ended(res.runId);
    await titles.waitForTitles();
    return { runId: res.runId, conversationId: row.conversation_id, status: row.status };
  }
  const resolve = (user, id, toolCallId, status, extra = {}) =>
    call(user, 'POST', `/conversations/${id}/resolutions`, { toolCallId, kind: 'entry', status, ...extra });
  const toolCallIdOf = async (user, id) => {
    for (const m of (await get(user, id)).messages) {
      const part = m.parts.find((p) => p.type === 'tool-propose_entry');
      if (part) return part.toolCallId;
    }
    return null;
  };
  const lastPrompt = () => fakes.fakeLlmCalls[fakes.fakeLlmCalls.length - 1].prompt.filter((m) => m.role !== 'system');

  // ---- list, preview, empty chats ----

  await t.test('list: preview is one stripped line, empty chats are hidden, a new chat reuses an empty one', async () => {
    const user = await db.createTestUser();
    const first = await active(user);
    const again = await call(user, 'POST', '/conversations', {});
    assert.equal(again.body.data.conversation.id, first.conversation.id);
    assert.deepEqual(await list(user), []);

    await turn(user, 'what did I eat', [{ text: `## Today\n\n- **Eggs** and [toast](http://x.example)\n\n${'word '.repeat(60)}` }]);
    const [row] = await list(user);
    assert.equal(row.kind, 'chat');
    assert.equal(row.last_error, null);
    assert.ok(row.preview.startsWith('Today Eggs and toast word'), row.preview);
    assert.equal(row.preview.length <= 120, true);
    const fresh = await call(user, 'POST', '/conversations', {});
    assert.notEqual(fresh.body.data.conversation.id, first.conversation.id);
    assert.equal((await list(user)).length, 1);
  });

  await t.test('list: last_error is set only while the latest run failed, without secrets', async () => {
    const user = await db.createTestUser();
    const failed = await turn(user, 'hi', [{ text: 'par ', error: 'Incorrect API key provided: sk-proj-abcdef123456 at https://api.example/v1' }]);
    assert.equal(failed.status, 'failed');
    const [row] = await list(user);
    assert.match(row.last_error, /Incorrect API key provided/);
    assert.doesNotMatch(row.last_error, /abcdef|https/);
    const run = (await call(user, 'GET', `/conversations/${failed.conversationId}/run`)).body.run;
    assert.equal(run.error, row.last_error);
    await turn(user, 'again', [{ text: 'fine' }]);
    assert.equal((await list(user))[0].last_error, null);
  });

  // ---- search ----

  await t.test('search: titles and message text only, wildcards escaped, snippet with match offsets', async () => {
    const user = await db.createTestUser();
    const id = await store.createConversation(user.uuid);
    await store.appendMessage(user.uuid, id, 'a', 'user', [{ type: 'text', text: 'protein was 100% on target' }]);
    await store.appendMessage(user.uuid, id, 'b', 'assistant', [
      { type: 'tool-search_foods', toolCallId: 'c', state: 'output-available', input: { query: 'hidden-payload' }, output: {} },
      { type: 'text', text: `${'filler '.repeat(40)}the Zucchini bread is here ${'tail '.repeat(40)}` },
    ]);
    const other = await store.createConversation(user.uuid);
    await store.appendMessage(user.uuid, other, 'c', 'user', [{ type: 'text', text: '1000 grams of rice' }]);

    const [hit] = await list(user, 'zucchini');
    assert.equal(hit.id, id);
    assert.equal(hit.preview.slice(hit.match.start, hit.match.start + hit.match.length), 'Zucchini');
    assert.equal(hit.preview.length <= 120, true);
    assert.deepEqual((await list(user, '100%')).map((c) => c.id), [id]);
    assert.deepEqual(await list(user, '1_00'), []);
    assert.deepEqual(await list(user, 'hidden-payload'), []);
    assert.deepEqual(await list(user, 'toolCallId'), []);
    assert.deepEqual(await list(user, '"type"'), []);

    await call(user, 'PATCH', `/conversations/${other}`, { title: 'Dinner plans' });
    const [titled] = await list(user, 'dinner');
    assert.equal(titled.id, other);
    assert.equal(titled.preview.slice(titled.match.start, titled.match.start + titled.match.length), 'Dinner');
    const stranger = await db.createTestUser();
    assert.deepEqual(await list(stranger, 'zucchini'), []);
  });

  // ---- titles ----

  await t.test('titles: written after the first reply and again on archive; usage is tagged', async () => {
    const user = await db.createTestUser();
    fakes.setFakeTitle('"Logged lunch and dinner."');
    const { conversationId } = await turn(user, 'log my lunch', [{ text: 'Done.' }]);
    assert.equal((await get(user, conversationId)).conversation.title, 'Logged lunch and dinner');
    assert.equal(fakes.fakeTitleCalls[0].model, 'gpt-5.6-luna');
    assert.match(fakes.fakeTitleCalls[0].transcript, /User: log my lunch\nAssistant: Done\./);

    await turn(user, 'now my workout', [{ text: 'Sure.' }]);
    assert.equal(fakes.fakeTitleCalls.length, 1);
    fakes.setFakeTitle('Lunch and a workout');
    await call(user, 'POST', `/conversations/${conversationId}/archive`, {});
    await titles.waitForTitles();
    assert.equal((await get(user, conversationId)).conversation.title, 'Lunch and a workout');
    assert.match(fakes.fakeTitleCalls[1].transcript, /now my workout/);
    const [[usage]] = await pool.query("SELECT COUNT(*) AS n FROM ai_usage WHERE feature = 'chat_title'");
    assert.equal(usage.n, 2);
  });

  await t.test('titles: a rename beats the auto title, and a failure keeps the old one', async () => {
    const user = await db.createTestUser();
    fakes.setFakeTitle(new Error('title model down'));
    const { conversationId, status } = await turn(user, 'log my lunch', [{ text: 'Done.' }]);
    assert.equal(status, 'completed');
    assert.equal((await get(user, conversationId)).conversation.title, 'log my lunch');

    const renamed = await call(user, 'PATCH', `/conversations/${conversationId}`, { title: '  Mine  ' });
    assert.equal(renamed.body.data.conversation.title, 'Mine');
    fakes.setFakeTitle('Robot title');
    await turn(user, 'more', [{ text: 'ok' }]);
    const archived = await call(user, 'POST', `/conversations/${conversationId}/archive`, {});
    assert.equal(archived.status, 200);
    await titles.waitForTitles();
    assert.equal((await get(user, conversationId)).conversation.title, 'Mine');

    for (const title of ['', 'x'.repeat(121)]) {
      assert.equal((await call(user, 'PATCH', `/conversations/${conversationId}`, { title })).status, 400);
    }
    const stranger = await db.createTestUser();
    assert.equal((await call(stranger, 'PATCH', `/conversations/${conversationId}`, { title: 'x' })).status, 404);
  });

  // ---- delete and restore ----

  await t.test('delete is soft, restore is its inverse, and maintenance purges after a day', async () => {
    const user = await db.createTestUser();
    const stranger = await db.createTestUser();
    const { conversationId: id } = await turn(user, 'zebra', [{ text: 'ok' }]);

    assert.equal((await call(stranger, 'DELETE', `/conversations/${id}`)).status, 404);
    assert.equal((await call(user, 'DELETE', `/conversations/${id}`)).status, 200);
    for (const [method, path] of [['GET', ''], ['DELETE', ''], ['POST', '/continue'], ['GET', '/resolutions'], ['GET', '/run']]) {
      assert.equal((await call(user, method, `/conversations/${id}${path}`)).status, 404, `${method} ${path}`);
    }
    assert.deepEqual(await list(user), []);
    assert.deepEqual(await list(user, 'zebra'), []);
    // The empty chat opened meanwhile gives way to the restored one.
    assert.notEqual((await active(user)).conversation.id, id);
    assert.equal((await call(stranger, 'POST', `/conversations/${id}/restore`)).status, 404);
    const restored = await call(user, 'POST', `/conversations/${id}/restore`);
    assert.equal(restored.body.data.conversation.active, true);
    assert.equal((await active(user)).conversation.id, id);

    const jobs = require('../scripts/maintenance');
    await call(user, 'DELETE', `/conversations/${id}`);
    assert.equal((await jobs.purgeDeletedChats(pool)).conversations, 0);
    await pool.query('UPDATE conversations SET deleted_at = DATE_SUB(NOW(), INTERVAL 2 DAY) WHERE id = ?', [id]);
    assert.equal((await jobs.purgeDeletedChats(pool)).conversations, 1);
    assert.equal((await call(user, 'POST', `/conversations/${id}/restore`)).status, 404);
    assert.ok(jobs.JOBS.some(([name]) => name === 'purgeDeletedChats'));
  });

  // ---- archive cleanup and expiry ----

  await t.test('archive strips images and tool calls, keeps confirmed notes, and expires the rest', async () => {
    const user = await db.createTestUser();
    fakes.setFakeLlmScript([{ text: 'Two options.', toolCalls: [entry('Iced latte', 'breakfast', 180), entry('Bagel', 'breakfast', 300)] }, { text: 'Confirm one.' }]);
    const message = { id: 'u-photo', role: 'user', parts: [{ type: 'text', text: 'this' }, { type: 'file', mediaType: 'image/jpeg', url: PHOTO }] };
    const res = await call(user, 'POST', '/', { messages: [message] });
    const { conversation_id: id } = await ended(res.runId);
    const reply = (await get(user, id)).messages[1];
    const [latte, bagel] = reply.parts.filter((p) => p.type === 'tool-propose_entry').map((p) => p.toolCallId);
    assert.equal((await resolve(user, id, latte, 'confirmed', { displayName: 'Logged iced latte, 180 kcal', result: { id: 77 } })).status, 204);

    await call(user, 'POST', `/conversations/${id}/archive`, {});
    const once = await get(user, id);
    await call(user, 'POST', `/conversations/${id}/archive`, {});
    const twice = await get(user, id);
    assert.deepEqual(twice.messages, once.messages);
    const parts = once.messages.flatMap((m) => m.parts);
    assert.deepEqual(parts.filter((p) => p.type.startsWith('tool-')), []);
    assert.equal(JSON.stringify(parts).includes('base64'), false);
    assert.ok(parts.some((p) => p.type === 'data-imageExpired'));
    assert.deepEqual(parts.find((p) => p.type === 'data-proposalSummary').data,
      { toolCallId: latte, kind: 'entry', text: 'Logged iced latte, 180 kcal', ids: [77] });

    const rows = (await call(user, 'GET', `/conversations/${id}/resolutions`)).body.data;
    assert.equal(rows.find((r) => r.tool_call_id === bagel).status, 'expired');
    assert.equal((await resolve(user, id, bagel, 'confirmed')).status, 409);
    assert.equal((await resolve(user, id, 'never-seen', 'dismissed')).status, 409);

    await call(user, 'POST', `/conversations/${id}/continue`, {});
    assert.equal((await resolve(user, id, bagel, 'confirmed')).status, 409);
    await turn(user, 'make that half', [{ text: 'ok' }]);
    const prompt = JSON.stringify(lastPrompt());
    assert.match(prompt, /Confirmed by the user: Logged iced latte, 180 kcal \(entry, id 77\)/);
    assert.match(prompt, /image no longer available/);
  });

  await t.test('an archived chat that was never cleaned reads its proposals as expired', async () => {
    const user = await db.createTestUser();
    const { conversationId: id } = await turn(user, 'latte', [{ toolCalls: [entry('Latte', 'breakfast', 100)] }, { text: 'ok' }]);
    const toolCallId = await toolCallIdOf(user, id);
    // Archived the way code without the cleanup does it.
    await pool.query('UPDATE conversations SET archived_at = NOW() WHERE id = ?', [id]);
    const rows = (await call(user, 'GET', `/conversations/${id}/resolutions`)).body.data;
    assert.deepEqual(rows.map((r) => [r.tool_call_id, r.status]), [[toolCallId, 'expired']]);
    assert.equal((await resolve(user, id, toolCallId, 'confirmed')).status, 409);
    await call(user, 'POST', `/conversations/${id}/continue`, {});
    assert.equal((await resolve(user, id, toolCallId, 'confirmed')).status, 409);
  });

  // ---- notes ----

  await t.test('resolution notes and dismissals go out once, with the next message, and replay identically', async () => {
    const user = await db.createTestUser();
    const { conversationId: id } = await turn(user, 'log', [{ toolCalls: [entry('A', 'lunch', 100), entry('B', 'lunch', 200)] }, { text: 'ok' }]);
    const [a, b] = (await get(user, id)).messages[1].parts.filter((p) => p.type === 'tool-propose_entry').map((p) => p.toolCallId);
    await resolve(user, id, a, 'confirmed', { displayName: 'A', note: 'user edited the proposal: removed cable fly' });
    await resolve(user, id, b, 'dismissed', { displayName: 'B' });
    assert.equal((await resolve(user, id, b, 'dismissed', { note: 'x'.repeat(1001) })).status, 400);

    // The client's own copy of the history never has the notes part.
    const client = (await get(user, id)).messages.map((m) => ({ id: m.message_id, role: m.role, parts: m.parts }));
    const next = userMessage('next', 'u-next');
    fakes.setFakeLlmScript([{ text: 'noted' }]);
    await ended((await call(user, 'POST', '/', { messages: [...client, next], deniedProposalCount: 1 })).runId);
    const first = lastPrompt();
    const noted = first.find((m) => JSON.stringify(m).includes('Proposal updates'));
    assert.match(JSON.stringify(noted), /removed cable fly[\s\S]*Dismissed the proposal[\s\S]*next/);

    const stored = (await get(user, id)).messages;
    assert.equal(stored.find((m) => m.message_id === 'u-next').parts[0].type, 'data-proposalNotes');
    const after = userMessage('after', 'u-after');
    const reply = stored[stored.length - 1];
    fakes.setFakeLlmScript([{ text: 'sure' }]);
    await ended((await call(user, 'POST', '/', { messages: [...client, next, { id: reply.message_id, role: 'assistant', parts: reply.parts }, after] })).runId);
    const second = lastPrompt();
    assert.deepEqual(second.slice(0, first.length), first);
    assert.equal(JSON.stringify(second).match(/Proposal updates/g).length, 1);
  });

  // ---- stop, resume, retry ----

  await t.test('stop keeps the text, marks it, cancels open tool calls and tells the next turn', async () => {
    const user = await db.createTestUser();
    fakes.setFakeLlmScript([{ text: 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10', delayMs: 60 }]);
    const res = await call(user, 'POST', '/conversations', {});
    const id = res.body.data.conversation.id;
    const question = userMessage('count', 'u-count');
    const stream = fetch(`${baseUrl}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...user.authHeader() }, body: JSON.stringify({ messages: [question] }),
    });
    const live = await stream;
    const runId = Number(live.headers.get('x-peak-run-id'));
    await waitFor(() => runs.getRunSummary(runId).lastSeq >= 6);
    await call(user, 'POST', `/runs/${runId}/cancel`);
    const sse = await live.text();

    const reply = (await get(user, id)).messages[1];
    assert.equal(reply.stopped, true);
    assert.ok(sse.includes(`"messageId":"${reply.message_id}"`), 'the client is told the stored id');
    assert.match(JSON.stringify(reply.parts), /w1 /);

    // A client that only kept half the reply still replays the stored one, with the note after it.
    fakes.setFakeLlmScript([{ text: 'ok' }]);
    const partial = { id: reply.message_id, role: 'assistant', parts: [{ type: 'text', text: 'w1' }, { type: 'tool-search_foods', toolCallId: 'cut', state: 'input-available', input: {} }] };
    await ended((await call(user, 'POST', '/', { messages: [question, partial, userMessage('go on')] })).runId);
    const prompt = lastPrompt();
    assert.deepEqual(prompt.map((m) => m.role), ['user', 'assistant', 'user', 'user']);
    assert.match(JSON.stringify(prompt[2]), /user stopped this reply/);
  });

  await t.test('a tool call without a result is stored and replayed as cancelled', async () => {
    const history = db.requireTs('services/agent/history.ts');
    const parts = history.partsForUnfinishedReply([
      { type: 'reasoning', text: 'hm' },
      { type: 'text', text: 'looking', providerMetadata: { openai: { itemId: 'm1' } } },
      { type: 'tool-search_foods', toolCallId: 'c1', state: 'input-streaming', input: undefined },
      { type: 'tool-propose_entry', toolCallId: 'c2', state: 'output-available', input: {}, output: { name: 'kept' } },
    ], true);
    assert.deepEqual(parts.map((p) => p.type), ['text', 'tool-search_foods', 'tool-propose_entry', 'data-stopped']);
    assert.equal(parts[0].providerMetadata, undefined);
    assert.equal(parts[1].state, 'output-error');
    assert.equal(parts[1].errorText, 'cancelled');
    assert.equal(parts[2].state, 'output-available');

    const user = await db.createTestUser();
    fakes.setFakeLlmScript([{ text: 'ok' }]);
    const open = { id: 'a', role: 'assistant', parts: [{ type: 'tool-search_foods', toolCallId: 'c9', state: 'input-available', input: { query: 'egg' } }] };
    const res = await call(user, 'POST', '/', { messages: [userMessage('one'), open, userMessage('two')] });
    assert.equal((await ended(res.runId)).status, 'completed');
    const result = lastPrompt().find((m) => m.role === 'tool');
    assert.match(JSON.stringify(result), /cancelled/);
  });

  await t.test('resume replays after N and answers 204 beyond the replay window', async () => {
    const user = await db.createTestUser();
    runs.runConfig.retentionMs = 100;
    fakes.setFakeLlmScript([{ text: 'a b c d' }]);
    const res = await call(user, 'POST', '/', { messages: [userMessage('hi')] });
    await ended(res.runId);
    const resumed = await call(user, 'GET', `/runs/${res.runId}/stream?after=3`);
    assert.equal(resumed.status, 200);
    assert.match(resumed.text, /^id: 4\n/);
    await waitFor(() => runs.getRunSummary(res.runId) === null);
    assert.equal((await call(user, 'GET', `/runs/${res.runId}/stream?after=3`)).status, 204);
  });

  await t.test('retry re-runs a failed or stopped reply without duplicating the message', async () => {
    const user = await db.createTestUser();
    const failed = await turn(user, 'hello', [{ text: 'par ', error: 'boom' }]);
    const id = failed.conversationId;
    const stranger = await db.createTestUser();
    assert.equal((await call(stranger, 'POST', `/conversations/${id}/retry`, {})).status, 404);

    fakes.setFakeLlmScript([{ text: 'r1 r2 r3 r4 r5 r6', delayMs: 50 }]);
    const live = fetch(`${baseUrl}/api/chat/conversations/${id}/retry`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...user.authHeader() }, body: '{}',
    });
    const response = await live;
    assert.equal(response.status, 200);
    assert.equal((await call(user, 'POST', `/conversations/${id}/retry`, {})).status, 409);
    await response.text();
    assert.equal((await ended(Number(response.headers.get('x-peak-run-id')))).status, 'completed');
    const messages = (await get(user, id)).messages;
    assert.equal(messages.filter((m) => m.role === 'user').length, 1);
    assert.deepEqual(lastPrompt().map((m) => m.role), ['user']);
    assert.equal((await call(user, 'POST', `/conversations/${id}/retry`, {})).status, 400);
  });

  // ---- quick add ----

  const quick = (user, body = {}) => call(user, 'POST', '/quick-add', { text: 'lunch and last night', today: '2026-12-10', localTime: '13:00', ...body });
  const foodDates = async (user) => (await pool.query(
    "SELECT name, DATE_FORMAT(date, '%Y-%m-%d') AS d FROM food_entries WHERE user_uuid = UUID_TO_BIN(?) ORDER BY id", [user.uuid]))[0];

  await t.test('quick add logs every entry in its own archived chat and undo removes them all', async () => {
    const user = await db.createTestUser();
    const stranger = await db.createTestUser();
    const { conversationId: mine } = await turn(user, 'latte', [{ toolCalls: [entry('Latte', 'breakfast', 100)] }, { text: 'ok' }]);
    const open = await toolCallIdOf(user, mine);

    fakes.setFakeLlmScript([{ toolCalls: [entry('Soup', 'lunch', 400), entry('Pasta', 'lunch', 1000, { date: '2026-12-09' })], delayMs: 30 }, { text: 'Logged.' }]);
    const started = await quick(user, { photos: [PHOTO] });
    assert.equal(started.status, 202, started.text);
    const { runId, conversationId } = started.body.data;
    assert.equal((await quick(user)).status, 409);
    assert.equal((await ended(runId)).status, 'completed');
    assert.match(JSON.stringify(fakes.fakeLlmCalls[0]), /image\/jpeg/);

    const status = (await call(user, 'GET', `/quick-add/${runId}`)).body.data;
    assert.equal(status.status, 'completed');
    assert.equal(status.title, 'Logged lunch · 1,400 kcal');
    assert.equal(status.error, null);
    assert.deepEqual(status.entries.map((e) => e.name), ['Soup', 'Pasta']);
    assert.deepEqual((await foodDates(user)).map((e) => e.d), ['2026-12-10', '2026-12-09']);

    const row = (await list(user)).find((c) => c.id === conversationId);
    assert.equal(row.kind, 'quick_add');
    assert.equal(row.active, false);
    const stored = (await get(user, conversationId)).messages.flatMap((m) => m.parts);
    assert.equal(stored.filter((p) => p.type === 'data-proposalSummary').length, 2);
    assert.equal(JSON.stringify(stored).includes('base64'), false);
    assert.equal((await active(user)).conversation.id, mine);
    assert.equal((await resolve(user, mine, open, 'confirmed')).status, 204);

    assert.equal((await call(stranger, 'GET', `/quick-add/${runId}`)).status, 404);
    assert.equal((await call(stranger, 'POST', `/quick-add/${runId}/undo`)).status, 404);
    assert.equal((await call(user, 'POST', `/quick-add/${runId}/undo`)).body.data.removed, 2);
    assert.equal((await call(user, 'POST', `/quick-add/${runId}/undo`)).body.data.removed, 0);
    assert.deepEqual((await call(user, 'GET', `/quick-add/${runId}`)).body.data.entries, []);
    const texts = (await get(user, conversationId)).messages.flatMap((m) => m.parts).filter((p) => p.text?.startsWith('Undone'));
    assert.equal(texts.length, 1);
  });

  await t.test('a failed quick add says so in its chat; input is validated', async () => {
    const user = await db.createTestUser();
    fakes.setFakeLlmScript([{ text: 'I cannot tell what that is.' }]);
    const { runId, conversationId } = (await quick(user, { text: undefined, photos: [PHOTO] })).body.data;
    await ended(runId);
    const status = (await call(user, 'GET', `/quick-add/${runId}`)).body.data;
    assert.equal(status.status, 'failed');
    assert.match(status.error, /did not produce a food entry/);
    assert.equal(status.title, 'Quick add');
    const messages = (await get(user, conversationId)).messages;
    assert.match(messages[messages.length - 1].parts[0].text, /^Couldn't log this/);
    assert.match((await list(user))[0].last_error, /did not produce/);

    for (const body of [{ text: '' }, { today: 'x' }, { localTime: undefined }, { photos: ['nope'] }, { photos: Array(7).fill(PHOTO) }]) {
      assert.equal((await quick(user, body)).status, 400, JSON.stringify(body));
    }
  });

  // ---- What's New ----

  await t.test("What's New: signups start seen, older accounts unread, and it never moves backwards", async () => {
    const user = await db.createTestUser();
    const root = `${users.baseUrl}/api/users`;
    const seen = async () => (await call(user, 'GET', '/whats-new', undefined, root)).body.data.last_seen;
    assert.match(await seen(), /^\d{4}-\d{2}-\d{2}$/);
    await pool.query('UPDATE users SET whats_new_seen_at = NULL WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    assert.equal(await seen(), null);
    assert.equal((await call(user, 'PUT', '/whats-new', { last_seen: '2026-12-17' }, root)).body.data.last_seen, '2026-12-17');
    assert.equal((await call(user, 'PUT', '/whats-new', { last_seen: '2026-01-01' }, root)).body.data.last_seen, '2026-12-17');
    assert.equal((await call(user, 'PUT', '/whats-new', { last_seen: 'soon' }, root)).status, 400);
  });

  // ---- feedback ----

  await t.test('feedback carries the chat id and a text-only excerpt, for the owner of the chat only', async () => {
    const user = await db.createTestUser({ email: 'sam@example.com' });
    const stranger = await db.createTestUser();
    const id = await store.createConversation(user.uuid);
    await store.appendMessage(user.uuid, id, 'a', 'user', [{ type: 'text', text: 'mail me at sam@example.com @someone' }, { type: 'file', mediaType: 'image/jpeg', url: PHOTO }]);
    await store.appendMessage(user.uuid, id, 'b', 'assistant', [{ type: 'text', text: 'Logged ![x](data:image/png;base64,AAAA) it' }]);
    await store.saveResolution(user.uuid, id, 'c', 'entry', 'confirmed', 'Logged iced latte, 180 kcal');
    const root = `${feedback.baseUrl}/api/feedback`;

    assert.equal((await call(stranger, 'POST', '', { conversation_id: id }, root)).status, 404);
    assert.equal(fakes.fakeGithubIssues.length, 0);
    assert.equal((await call(user, 'POST', '', { conversation_id: id }, root)).status, 200);
    const [issue] = fakes.fakeGithubIssues;
    assert.match(issue.title, new RegExp(`Chat #${id} feedback`));
    assert.match(issue.body, new RegExp(`\\*\\*Chat ID:\\*\\* ${id}`));
    assert.match(issue.body, /```text\nUser: mail me at \[email\] @someone\nAssistant: Logged it\nConfirmed: Logged iced latte, 180 kcal\n```/);
    assert.doesNotMatch(issue.body, /example\.com|base64/);
  });
});
