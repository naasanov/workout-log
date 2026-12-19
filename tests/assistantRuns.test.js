// Assistant run manager (task 4.0): detached runs, numbered event buffer, cancel, background mode,
// timing rows, restart sweeps, and the three run routes. Real MySQL and the scripted fake model.
// Run with: env -u JAWSDB_URL DB_NAME=workout_log_test_runs pnpm run test:file tests/assistantRuns.test.js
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

// Reads an SSE response into { ids, events, done }.
async function readSse(res, { stopAfter } = {}) {
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  const out = { ids: [], events: [], done: false };
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const id = /^id: (\d+)$/m.exec(block);
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (data === '[DONE]') { out.done = true; continue; }
      if (data !== undefined) {
        out.events.push(JSON.parse(data));
        out.ids.push(id ? Number(id[1]) : null);
      }
    }
    if (stopAfter && out.events.length >= stopAfter) {
      await reader.cancel();
      break;
    }
  }
  return out;
}

const textOf = (events) => events.filter((e) => e.type === 'text-delta').map((e) => e.delta).join('');

test('assistant runs', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  const pool = db.getPool();
  const runs = db.requireTs('services/agent/runs.ts');
  const { streamChat, resolveAgentModel } = db.requireTs('services/agent/index.ts');
  const { setFakeLlmScript, resetFakeLlm } = db.requireTs('services/external/fakes/index.ts');
  const chat = db.requireTs('routes/chat.ts').default;
  const { server, baseUrl } = await db.startTestServer('/api/chat', chat);

  t.after(async () => {
    resetFakeLlm();
    runs.resetRunRegistryForTests();
    await db.stopTestServer(server);
    await db.closePool();
  });
  t.beforeEach(async () => {
    await db.resetDb();
    resetFakeLlm();
    runs.resetRunRegistryForTests();
    runs.runConfig.retentionMs = 120_000;
    runs.runConfig.maxChunks = 10_000;
  });

  async function setup() {
    const user = await db.createTestUser();
    const [res] = await pool.query('INSERT INTO conversations (user_uuid) VALUES (UUID_TO_BIN(?))', [user.uuid]);
    return { user, conversationId: res.insertId };
  }

  function begin(user, conversationId, extra = {}) {
    return runs.startRun({
      userUuid: user.uuid,
      conversationId,
      kind: 'chat',
      model: resolveAgentModel(),
      effort: 'medium',
      start: (abortSignal, timing) => streamChat({
        userUuid: user.uuid,
        selectedDate: '2026-12-01',
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
        abortSignal,
        timing,
      }),
      ...extra,
    });
  }

  const runRow = async (id) => (await pool.query('SELECT * FROM assistant_runs WHERE id = ?', [id]))[0][0];
  const stepRows = async (id) => (await pool.query('SELECT * FROM assistant_run_steps WHERE run_id = ? ORDER BY seq', [id]))[0];
  const assistantRows = async (conversationId) => (await pool.query(
    "SELECT * FROM chat_messages WHERE conversation_id = ? AND role = 'assistant'", [conversationId]))[0];
  const ended = (id) => waitFor(async () => (await runRow(id)).status !== 'running' && (await runRow(id)));

  function collect(runId, afterSeq = 0) {
    const got = { seqs: [], chunks: [], end: null };
    const unsub = runs.subscribe(runId, afterSeq,
      (seq, chunk) => { got.seqs.push(seq); got.chunks.push(chunk); },
      (status, error) => { got.end = { status, error }; });
    return { got, unsub };
  }

  await t.test('a run completes, persists the assistant message once, and records timing and first token', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'Hello there friend' }]);
    const { id } = await begin(user, conversationId);
    const row = await ended(id);
    assert.equal(row.status, 'completed');
    assert.equal(row.kind, 'chat');
    assert.equal(row.instance_id, runs.INSTANCE_ID);
    assert.ok(row.finished_at);
    assert.ok(row.total_ms >= 0);
    assert.ok(row.first_token_ms !== null && row.first_token_ms <= row.total_ms);
    const msgs = await assistantRows(conversationId);
    assert.equal(msgs.length, 1);
    assert.equal(row.assistant_message_row_id, msgs[0].id);
    assert.equal(msgs[0].interrupted, 0);
    assert.match(JSON.stringify(msgs[0].parts), /Hello there friend/);
  });

  await t.test('chunks are numbered from 1 without gaps', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'one two three four' }]);
    const { id } = await begin(user, conversationId);
    await ended(id);
    const { got } = collect(id);
    assert.ok(got.chunks.length > 4);
    assert.deepEqual(got.seqs, got.chunks.map((_, i) => i + 1));
    assert.equal(textOf(got.chunks), 'one two three four');
    assert.equal(got.end.status, 'completed');
    assert.equal(runs.getRunSummary(id).lastSeq, got.chunks.length);
  });

  await t.test('subscribe with afterSeq replays only the missed chunks, then live ones', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'aa bb cc dd ee ff', delayMs: 40 }]);
    const { id } = await begin(user, conversationId);
    await waitFor(() => runs.getRunSummary(id).lastSeq >= 4);
    const seen = runs.getRunSummary(id).lastSeq;
    const { got } = collect(id, 3);
    assert.equal(got.seqs[0], 4);
    await ended(id);
    await waitFor(() => got.end);
    assert.ok(got.seqs.length > seen - 3, 'live chunks arrived after the replay');
    assert.deepEqual(got.seqs, got.seqs.map((_, i) => i + 4));
    const full = collect(id).got;
    assert.deepEqual(got.chunks, full.chunks.slice(3));
  });

  await t.test('unsubscribing does not stop the run', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'slow reply words here', delayMs: 30 }]);
    const { id } = await begin(user, conversationId);
    const { unsub } = collect(id);
    unsub();
    const row = await ended(id);
    assert.equal(row.status, 'completed');
    assert.equal((await assistantRows(conversationId)).length, 1);
  });

  await t.test('cancel mid-run gives cancelled with the partial text kept and marked interrupted', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10', delayMs: 60 }]);
    const { id } = await begin(user, conversationId);
    await waitFor(() => runs.getRunSummary(id).lastSeq >= 5);
    assert.equal(await runs.cancelRun(id), true);
    const row = await runRow(id);
    assert.equal(row.status, 'cancelled');
    const msgs = await assistantRows(conversationId);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].interrupted, 1);
    const text = JSON.stringify(msgs[0].parts);
    assert.match(text, /w1/);
    assert.doesNotMatch(text, /w10/);
    assert.equal(await runs.cancelRun(id), false);
  });

  await t.test('a stream error fails the run with the message', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'partial ', error: 'provider exploded' }]);
    const { id } = await begin(user, conversationId);
    const row = await ended(id);
    assert.equal(row.status, 'failed');
    assert.match(row.error, /provider exploded/);
    const { got } = collect(id);
    assert.equal(got.end.status, 'failed');
    assert.ok(got.chunks.some((c) => c.type === 'error'));
  });

  await t.test('a second run on the same conversation is rejected while one runs', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'a b c d e f', delayMs: 50 }]);
    const { id } = await begin(user, conversationId);
    await assert.rejects(begin(user, conversationId), (err) => err.name === 'RunConflictError' && err.runId === id);
    await ended(id);
    setFakeLlmScript([{ text: 'again' }]);
    const second = await begin(user, conversationId);
    assert.equal((await ended(second.id)).status, 'completed');
  });

  await t.test('timing rows: one tool row and two model rows for a scripted tool call', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([
      { toolCalls: [{ toolName: 'search_foods', input: { query: 'chicken breast' } }] },
      { text: 'Chicken has protein.' },
    ]);
    const { id } = await begin(user, conversationId);
    const row = await ended(id);
    assert.equal(row.status, 'completed');
    await waitFor(async () => (await stepRows(id)).length === 3);
    const steps = await stepRows(id);
    assert.deepEqual(steps.map((s) => s.kind).sort(), ['model', 'model', 'tool']);
    assert.deepEqual(steps.map((s) => s.seq), [1, 2, 3]);
    const tool = steps.find((s) => s.kind === 'tool');
    assert.equal(tool.tool_name, 'search_foods');
    assert.equal(tool.ok, 1);
    for (const s of steps) {
      assert.ok(s.duration_ms >= 0 && s.duration_ms <= row.total_ms + 5, `duration ${s.duration_ms}`);
      assert.ok(s.started_at);
    }
    for (const s of steps.filter((x) => x.kind === 'model')) {
      assert.equal(s.input_tokens, 100);
      assert.equal(s.output_tokens, 20);
    }
  });

  await t.test('background runs complete with no subscriber and return the id', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'Logged it.' }]);
    const id = await runs.runInBackground({
      userUuid: user.uuid,
      conversationId,
      kind: 'shortcut',
      model: resolveAgentModel(),
      start: (abortSignal, timing) => streamChat({
        userUuid: user.uuid,
        selectedDate: '2026-12-01',
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'log it' }] }],
        abortSignal,
        timing,
      }),
    });
    assert.equal(typeof id, 'number');
    const row = await ended(id);
    assert.equal(row.status, 'completed');
    assert.equal(row.kind, 'shortcut');
    assert.equal((await assistantRows(conversationId)).length, 1);
  });

  await t.test('the buffer is dropped after the retention window', async () => {
    runs.runConfig.retentionMs = 80;
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'short' }]);
    const { id } = await begin(user, conversationId);
    await ended(id);
    await waitFor(() => runs.getRunSummary(id));
    assert.ok(runs.getActiveRun(conversationId));
    await waitFor(() => runs.getRunSummary(id) === null);
    assert.equal(runs.subscribe(id, 0, () => {}, () => {}), null);
    assert.equal(runs.getActiveRun(conversationId), null);
  });

  await t.test('a run past the buffer cap fails with a clear error', async () => {
    runs.runConfig.maxChunks = 5;
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'a b c d e f g h i j' }]);
    const { id } = await begin(user, conversationId);
    const row = await ended(id);
    assert.equal(row.status, 'failed');
    assert.match(row.error, /buffer limit/);
    assert.equal(runs.getRunSummary(id).lastSeq, 5);
  });

  await t.test('boot sweep and the maintenance job fail only stale running runs', async () => {
    const { user, conversationId } = await setup();
    async function insert(heartbeatSql, status = 'running') {
      const [res] = await pool.query(
        `INSERT INTO assistant_runs (user_uuid, conversation_id, status, model, instance_id, started_at, heartbeat_at)
         VALUES (UUID_TO_BIN(?), ?, ?, 'm', 'other-instance-0', NOW(3), ${heartbeatSql})`,
        [user.uuid, conversationId, status],
      );
      return res.insertId;
    }
    const stale = await insert('DATE_SUB(NOW(3), INTERVAL 5 MINUTE)');
    const fresh = await insert('NOW(3)');
    const staleDone = await insert('DATE_SUB(NOW(3), INTERVAL 5 MINUTE)', 'completed');
    assert.equal(await runs.sweepStaleRuns(), 1);
    assert.equal((await runRow(stale)).status, 'failed');
    assert.equal((await runRow(stale)).error, 'server restarted');
    assert.equal((await runRow(fresh)).status, 'running');
    assert.equal((await runRow(staleDone)).status, 'completed');

    const maintenance = require('../scripts/maintenance');
    const stale2 = await insert('DATE_SUB(NOW(3), INTERVAL 5 MINUTE)');
    const result = await maintenance.failStaleAssistantRuns(pool);
    assert.equal(result.assistantRuns, 1);
    assert.equal((await runRow(stale2)).status, 'failed');
    assert.equal((await runRow(fresh)).status, 'running');
    assert.ok(maintenance.JOBS.some(([name]) => name === 'failStaleAssistantRuns'));
  });

  await t.test('the SIGTERM path fails this instance runs and aborts them', async () => {
    const { user, conversationId } = await setup();
    setFakeLlmScript([{ text: 'x1 x2 x3 x4 x5 x6 x7 x8 x9 x10', delayMs: 60 }]);
    const { id } = await begin(user, conversationId);
    const [other] = await pool.query(
      `INSERT INTO assistant_runs (user_uuid, conversation_id, status, model, instance_id, started_at, heartbeat_at)
       VALUES (UUID_TO_BIN(?), ?, 'running', 'm', 'other-instance-0', NOW(3), NOW(3))`,
      [user.uuid, conversationId],
    );
    await waitFor(() => runs.getRunSummary(id).lastSeq >= 3);
    await runs.failInstanceRuns();
    const row = await runRow(id);
    assert.equal(row.status, 'failed');
    assert.equal(row.error, 'server restarted');
    assert.ok(row.finished_at);
    assert.equal((await runRow(other.insertId)).status, 'running');
    assert.equal(runs.getRunSummary(id).status, 'failed');
  });

  // ---- routes ----
  const authed = (user, extra = {}) => ({ headers: { 'Content-Type': 'application/json', ...user.authHeader() }, ...extra });
  const postChat = (user, text = 'hi') => fetch(`${baseUrl}/api/chat`, authed(user, {
    method: 'POST',
    body: JSON.stringify({ messages: [{ id: `u-${Math.random()}`, role: 'user', parts: [{ type: 'text', text }] }] }),
  }));

  await t.test('POST / streams SSE with sequence ids and a run id header, and persists once', async () => {
    const user = await db.createTestUser();
    setFakeLlmScript([{ text: 'Route reply here' }]);
    const res = await postChat(user);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    assert.equal(res.headers.get('x-vercel-ai-ui-message-stream'), 'v1');
    const runId = Number(res.headers.get('x-peak-run-id'));
    assert.ok(runId > 0);
    const sse = await readSse(res);
    assert.ok(sse.done);
    assert.deepEqual(sse.ids, sse.ids.map((_, i) => i + 1));
    assert.equal(textOf(sse.events), 'Route reply here');
    const row = await ended(runId);
    assert.equal(row.status, 'completed');
    assert.equal((await pool.query("SELECT id FROM chat_messages WHERE role = 'assistant'"))[0].length, 1);
  });

  await t.test('disconnecting the HTTP client does not stop the run; the stream route resumes it', async () => {
    const user = await db.createTestUser();
    setFakeLlmScript([{ text: 'p1 p2 p3 p4 p5 p6 p7 p8', delayMs: 50 }]);
    const res = await postChat(user);
    const runId = Number(res.headers.get('x-peak-run-id'));
    const first = await readSse(res, { stopAfter: 4 });
    const lastSeen = first.ids[first.ids.length - 1];
    assert.equal(lastSeen, 4);

    const [[conv]] = await pool.query('SELECT conversation_id AS id FROM assistant_runs WHERE id = ?', [runId]);
    const status = await (await fetch(`${baseUrl}/api/chat/conversations/${conv.id}/run`, authed(user))).json();
    assert.equal(status.run.id, runId);
    assert.equal(status.run.status, 'running');

    const resumed = await fetch(`${baseUrl}/api/chat/runs/${runId}/stream?after=${lastSeen}`, authed(user));
    assert.equal(resumed.status, 200);
    const rest = await readSse(resumed);
    assert.equal(rest.ids[0], lastSeen + 1);
    assert.deepEqual(rest.ids, rest.ids.map((_, i) => i + lastSeen + 1));
    assert.ok(rest.done);
    assert.equal(textOf([...first.events, ...rest.events]), 'p1 p2 p3 p4 p5 p6 p7 p8');
    assert.equal((await ended(runId)).status, 'completed');

    const after = await (await fetch(`${baseUrl}/api/chat/conversations/${conv.id}/run`, authed(user))).json();
    assert.equal(after.run.status, 'completed');
    assert.equal(after.run.lastSeq, rest.ids[rest.ids.length - 1]);
  });

  await t.test('POST / answers 409 with the run id while a run is in progress', async () => {
    const user = await db.createTestUser();
    setFakeLlmScript([{ text: 'q1 q2 q3 q4 q5 q6', delayMs: 60 }]);
    const res = await postChat(user);
    const runId = Number(res.headers.get('x-peak-run-id'));
    const second = await postChat(user, 'again');
    assert.equal(second.status, 409);
    const body = await second.json();
    assert.equal(body.runId, runId);
    assert.ok(body.message);
    await readSse(res);
  });

  await t.test('POST /runs/:id/cancel stops the run, is idempotent, and a finished stream gives 204 once dropped', async () => {
    runs.runConfig.retentionMs = 100;
    const user = await db.createTestUser();
    setFakeLlmScript([{ text: 'c1 c2 c3 c4 c5 c6 c7 c8 c9 c10', delayMs: 60 }]);
    const res = await postChat(user);
    const runId = Number(res.headers.get('x-peak-run-id'));
    await readSse(res, { stopAfter: 4 });
    const cancel = await fetch(`${baseUrl}/api/chat/runs/${runId}/cancel`, authed(user, { method: 'POST' }));
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json()).status, 'cancelled');
    const again = await fetch(`${baseUrl}/api/chat/runs/${runId}/cancel`, authed(user, { method: 'POST' }));
    assert.equal(again.status, 200);
    assert.equal((await again.json()).status, 'cancelled');
    await waitFor(() => runs.getRunSummary(runId) === null);
    const gone = await fetch(`${baseUrl}/api/chat/runs/${runId}/stream?after=0`, authed(user));
    assert.equal(gone.status, 204);
  });

  await t.test("another user's run is 404 on all three run routes", async () => {
    const owner = await db.createTestUser();
    const intruder = await db.createTestUser();
    setFakeLlmScript([{ text: 'secret words' }]);
    const res = await postChat(owner);
    const runId = Number(res.headers.get('x-peak-run-id'));
    await readSse(res);
    const [[conv]] = await pool.query('SELECT conversation_id AS id FROM assistant_runs WHERE id = ?', [runId]);
    assert.equal((await fetch(`${baseUrl}/api/chat/conversations/${conv.id}/run`, authed(intruder))).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/chat/runs/${runId}/stream?after=0`, authed(intruder))).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/chat/runs/${runId}/cancel`, authed(intruder, { method: 'POST' }))).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/chat/runs/999999/cancel`, authed(owner, { method: 'POST' }))).status, 404);
  });

  await t.test('run routes validate their input', async () => {
    const user = await db.createTestUser();
    const bad = await fetch(`${baseUrl}/api/chat/runs/abc/stream`, authed(user));
    assert.equal(bad.status, 400);
    const badAfter = await fetch(`${baseUrl}/api/chat/runs/1/stream?after=-2`, authed(user));
    assert.equal(badAfter.status, 400);
    const noAuth = await fetch(`${baseUrl}/api/chat/runs/1/cancel`, { method: 'POST' });
    assert.equal(noAuth.status, 401);
  });
});
