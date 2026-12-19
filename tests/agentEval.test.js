// Assistant speed evaluation scripts (task 4.1): extract against seeded conversations, replay with the
// scripted fake model, and the production-database refusals.
// Run with: env -u JAWSDB_URL DB_NAME=workout_log_test_eval pnpm run test:file tests/agentEval.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../scripts/testDb');

delete process.env.JAWSDB_URL;
process.env.PEAK_FAKE_EXTERNALS = '1';
delete process.env.PEAK_FAKE_LLM_SCRIPT;

const extract = require('../scripts/agentEval/extract');
const replay = require('../scripts/agentEval/replay');
const common = require('../scripts/agentEval/common');

const PROD = 'mysql://prod:secret@prod-host.example.com:3306/prod_db';

function testUrl() {
  const { DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME } = process.env;
  return `mysql://${DB_USERNAME}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}`;
}

async function seedConversation(pool, userUuid, turns, createdAt, archivedAt = createdAt) {
  const [res] = await pool.query(
    'INSERT INTO conversations (user_uuid, archived_at) VALUES (UUID_TO_BIN(?), ?)', [userUuid, archivedAt],
  );
  let n = 0;
  for (const turn of turns) {
    n++;
    await pool.query(
      `INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts, created_at)
       VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?)`,
      [userUuid, res.insertId, `m${res.insertId}-${n}`, turn.role, JSON.stringify(turn.parts), createdAt],
    );
  }
  return res.insertId;
}

const user = (text, extra = []) => ({ role: 'user', parts: [{ type: 'text', text }, ...extra] });
const assistant = (parts) => ({ role: 'assistant', parts });

test('agent eval scripts', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database (see scripts/testDb.js).');
    return;
  }
  await db.setupTestDb();
  await db.resetDb();
  const pool = db.getPool();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'peak-eval-test-'));
  t.after(async () => {
    fs.rmSync(outDir, { recursive: true, force: true });
    await db.closePool();
  });

  const a = await db.createTestUser();
  const b = await db.createTestUser();
  await pool.query('UPDATE users SET time_zone = ? WHERE user_uuid = UUID_TO_BIN(?)', ['America/New_York', a.uuid]);
  // 02:30 UTC on the 20th is 21:30 on the 19th in New York.
  const stamp = '2026-12-20 02:30:00';
  const convA = await seedConversation(pool, a.uuid, [
    user('what did I eat'),
    assistant([{ type: 'tool-search_foods', toolCallId: 't1', state: 'output-available', input: {}, output: {} }, { type: 'text', text: 'Chicken.' }]),
    user('and protein?'),
    assistant([{ type: 'text', text: 'Lots.' }]),
  ], stamp, null);
  await seedConversation(pool, a.uuid, [user('photo', [{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' }])], stamp);
  await seedConversation(pool, b.uuid, [user('hello'), assistant([{ type: 'text', text: 'Hi' }])], stamp);

  await t.test('extract builds one case per user turn with transcript and context', async () => {
    const set = await extract.extractCases(testUrl(), { max: 100, perUser: 10 });
    assert.equal(set.cases.length, 4);
    const protein = set.cases.find((c) => c.conversationId === convA && c.messages.length === 3);
    assert.ok(protein);
    assert.equal(protein.userUuid, a.uuid);
    assert.deepEqual(protein.messages.map((m) => m.role), ['user', 'assistant', 'user']);
    assert.equal(protein.messages[2].parts[0].text, 'and protein?');
    assert.equal(protein.context.today, '2026-12-19');
    assert.equal(protein.context.localTime, '21:30');
    assert.equal(protein.derived.timeZone, 'America/New_York');
    const bCase = set.cases.find((c) => c.userUuid === b.uuid);
    assert.equal(bCase.context.today, '2026-12-20');
    assert.match(bCase.derived.timeZoneSource, /UTC fallback/);
  });

  await t.test('extract options: per-user cap, skip images, tools only', async () => {
    const capped = await extract.extractCases(testUrl(), { perUser: 1 });
    assert.equal(capped.cases.length, 2);
    const noImages = await extract.extractCases(testUrl(), { skipImages: true });
    assert.equal(noImages.cases.length, 3);
    assert.ok(noImages.cases.every((c) => !c.hasImage));
    const tools = await extract.extractCases(testUrl(), { toolsOnly: true });
    assert.equal(tools.cases.length, 1);
    assert.equal(tools.cases[0].messages[0].parts[0].text, 'what did I eat');
  });

  await t.test('extract session is read only', async () => {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection(common.parseDbUrl(testUrl()));
    await conn.query('SET SESSION TRANSACTION READ ONLY');
    await assert.rejects(conn.query('DELETE FROM chat_messages'), /read only/i);
    await conn.end();
  });

  await t.test('replay records model and tool timing for a scripted tool call', async () => {
    const { streamChat, resolveAgentModel } = db.requireTs('services/agent/index.ts');
    const { setFakeLlmScript } = db.requireTs('services/external/fakes/index.ts');
    const set = await extract.extractCases(testUrl(), { toolsOnly: true });
    const results = await replay.replayCases(set.cases, {
      streamChat,
      model: resolveAgentModel(),
      fakeScript: replay.DEFAULT_FAKE_SCRIPT,
      setFakeScript: setFakeLlmScript,
    });
    assert.equal(results.length, 1);
    const r = results[0];
    assert.equal(r.error, null);
    assert.equal(r.modelCalls.length, 2);
    assert.equal(r.modelCalls[0].inputTokens, 100);
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].name, 'search_foods');
    assert.equal(r.toolCalls[0].ok, true);
    assert.ok(r.totalMs >= 0 && r.firstTokenMs !== null);
    const summary = replay.summarize(results);
    assert.equal(summary.tools[0].name, 'search_foods');
    assert.match(replay.renderMarkdown(summary, { model: 'm', effort: 'medium', fake: true, concurrency: 1 }), /Slowest tools/);
  });

  await t.test('production database is refused', async () => {
    const env = { JAWSDB_URL: PROD, EVAL_SOURCE_DB_URL: PROD, EVAL_TARGET_DB_URL: PROD, PEAK_FAKE_EXTERNALS: '1' };
    await assert.rejects(extract.main([], env), /JAWSDB_URL/);
    assert.throws(() => replay.configureEnv({ ...env }), /JAWSDB_URL/);
    // Same server and schema with different credentials is still production.
    const sameDb = 'mysql://other:pw@prod-host.example.com:3306/prod_db';
    assert.throws(() => replay.configureEnv({ ...env, EVAL_TARGET_DB_URL: sameDb }), /JAWSDB_URL/);
  });

  await t.test('real replay needs the separate eval key', async () => {
    const base = { EVAL_TARGET_DB_URL: testUrl() };
    assert.throws(() => replay.configureEnv({ ...base }), /EVAL_OPENAI_API_KEY/);
    assert.throws(() => replay.configureEnv({ ...base, EVAL_OPENAI_API_KEY: 'k', OPENAI_API_KEY: 'k' }), /separate/);
    const env = { ...base, EVAL_OPENAI_API_KEY: 'eval', OPENAI_API_KEY: 'prod' };
    replay.configureEnv(env);
    assert.equal(env.OPENAI_API_KEY, 'eval');
  });

  await t.test('output inside the repo is refused', () => {
    assert.throws(() => common.resolveOutDir(path.join(common.REPO_ROOT, 'tmp-eval')), /inside the repo/);
    assert.equal(common.resolveOutDir(outDir), outDir);
  });
});
