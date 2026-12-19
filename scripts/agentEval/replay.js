// Replays an evaluation set through the real streamChat against a target database and records
// per-turn timing: total, time to first token, every model call and every tool call. See README.md.
// streamChat writes ai_usage rows to the target database, so the target must be a disposable copy.
'use strict';

const fs = require('fs');
const path = require('path');
const { parseDbUrl, requireDbUrl, resolveOutDir, parseArgs, percentile, stamp, REPO_ROOT } = require('./common');

const OPTIONS = {
  input: { type: 'string', default: undefined },
  outDir: { type: 'string', default: undefined },
  concurrency: { type: 'number', default: 1 },
  limit: { type: 'number', default: 0 },
  effort: { type: 'string', default: undefined },
};

const DEFAULT_FAKE_SCRIPT = [
  { toolCalls: [{ toolName: 'search_foods', input: { query: 'chicken breast' } }] },
  { text: 'Fake reply after one lookup.' },
];

/** Runs one case and returns its timing record; never throws. */
// Stored parts reference OpenAI items in production's project, which the eval key cannot read, so
// replays send every part inline. Production keeps the references for its recent turns.
function withoutStoredItemRefs(messages) {
  return (messages ?? []).map((message) => ({
    ...message,
    parts: (message.parts ?? []).map(({ providerMetadata, callProviderMetadata, resultProviderMetadata, ...rest }) => rest),
  }));
}

async function replayCase(testCase, { streamChat, model, effort, fakeScript, setFakeScript }) {
  if (setFakeScript) setFakeScript(fakeScript);
  const modelCalls = [];
  const toolCalls = [];
  const starts = new Map();
  const timing = {
    onLanguageModelCallStart: (event) => { starts.set(event.callId, performance.now()); },
    onLanguageModelCallEnd: (event) => {
      const startedAt = starts.get(event.callId) ?? performance.now() - (event.performance?.responseTimeMs ?? 0);
      starts.delete(event.callId);
      modelCalls.push({
        durationMs: Math.round(performance.now() - startedAt),
        inputTokens: event.usage?.inputTokens ?? null,
        outputTokens: event.usage?.outputTokens ?? null,
        cachedInputTokens: event.usage?.inputTokenDetails?.cacheReadTokens ?? event.usage?.cachedInputTokens ?? null,
        reasoningTokens: event.usage?.outputTokenDetails?.reasoningTokens ?? event.usage?.reasoningTokens ?? null,
      });
    },
    onToolExecutionEnd: (event) => {
      toolCalls.push({
        name: event.toolCall.toolName,
        durationMs: Math.round(event.toolExecutionMs),
        ok: event.toolOutput?.type !== 'tool-error',
      });
    },
  };
  const t0 = performance.now();
  let firstTokenMs = null;
  let error = null;
  try {
    const ctx = testCase.context ?? {};
    const result = await streamChat({
      userUuid: testCase.userUuid,
      today: ctx.today ?? undefined,
      localTime: ctx.localTime ?? undefined,
      selectedDate: ctx.selectedDate ?? ctx.today,
      tab: ctx.tab ?? undefined,
      focusedResource: ctx.focusedResource ?? undefined,
      messages: withoutStoredItemRefs(testCase.messages),
      effort: effort ?? ctx.effort ?? 'medium',
      timing,
    });
    for await (const part of result.fullStream) {
      if (firstTokenMs === null && part.type === 'text-delta') firstTokenMs = Math.round(performance.now() - t0);
      if (part.type === 'error') throw part.error instanceof Error ? part.error : new Error(String(part.error));
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  return {
    caseId: testCase.id,
    model,
    totalMs: Math.round(performance.now() - t0),
    firstTokenMs,
    modelCalls,
    toolCalls,
    error,
  };
}

async function replayCases(cases, deps, concurrency = 1) {
  const results = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= cases.length) return;
      results[i] = await replayCase(cases[i], deps);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const fmt = (n) => (n === null || n === undefined ? 'n/a' : String(Math.round(n)));

function summarize(results) {
  const ok = results.filter((r) => !r.error);
  const totals = ok.map((r) => r.totalMs);
  const ttft = ok.map((r) => r.firstTokenMs).filter((v) => v !== null);
  const modelMs = sum(ok.map((r) => sum(r.modelCalls.map((c) => c.durationMs))));
  const toolMs = sum(ok.map((r) => sum(r.toolCalls.map((c) => c.durationMs))));
  const totalMs = sum(totals);
  const byTool = new Map();
  for (const r of ok) for (const c of r.toolCalls) {
    if (!byTool.has(c.name)) byTool.set(c.name, { durations: [], failures: 0 });
    const entry = byTool.get(c.name);
    entry.durations.push(c.durationMs);
    if (!c.ok) entry.failures++;
  }
  const tools = [...byTool.entries()].map(([name, e]) => ({
    name,
    count: e.durations.length,
    failures: e.failures,
    p50: percentile(e.durations, 50),
    p90: percentile(e.durations, 90),
    maxMs: Math.max(...e.durations),
    totalMs: sum(e.durations),
  })).sort((a, b) => b.p90 - a.p90 || b.totalMs - a.totalMs);
  const stepsOf = (r) => r.modelCalls.length + r.toolCalls.length;
  return {
    turns: results.length,
    failed: results.length - ok.length,
    total: { p50: percentile(totals, 50), p90: percentile(totals, 90), max: totals.length ? Math.max(...totals) : null },
    firstToken: { p50: percentile(ttft, 50), p90: percentile(ttft, 90) },
    modelCallsPerTurn: { p50: percentile(ok.map((r) => r.modelCalls.length), 50), p90: percentile(ok.map((r) => r.modelCalls.length), 90) },
    share: {
      modelPct: totalMs ? (100 * modelMs) / totalMs : null,
      toolPct: totalMs ? (100 * toolMs) / totalMs : null,
      otherPct: totalMs ? (100 * (totalMs - modelMs - toolMs)) / totalMs : null,
    },
    tools,
    mostSteps: [...ok].sort((a, b) => stepsOf(b) - stepsOf(a)).slice(0, 5)
      .map((r) => ({ caseId: r.caseId, steps: stepsOf(r), modelCalls: r.modelCalls.length, toolCalls: r.toolCalls.length, totalMs: r.totalMs })),
  };
}

function renderMarkdown(summary, meta) {
  const s = summary;
  const lines = [
    '# Assistant speed replay',
    '',
    `Model \`${meta.model}\`, effort ${meta.effort}, ${meta.fake ? 'FAKE LLM (dry run, timings are not real)' : 'real OpenAI'}, ${s.turns} turns (${s.failed} failed), concurrency ${meta.concurrency}.`,
    '',
    '## Per turn (ms)',
    '',
    '| metric | p50 | p90 |',
    '|---|---|---|',
    `| total | ${fmt(s.total.p50)} | ${fmt(s.total.p90)} |`,
    `| time to first token | ${fmt(s.firstToken.p50)} | ${fmt(s.firstToken.p90)} |`,
    `| model calls per turn | ${fmt(s.modelCallsPerTurn.p50)} | ${fmt(s.modelCallsPerTurn.p90)} |`,
    '',
    '## Time share',
    '',
    `Model calls ${fmt(s.share.modelPct)}%, tool execution ${fmt(s.share.toolPct)}%, other (context load, history conversion, streaming gaps) ${fmt(s.share.otherPct)}%.`,
    '',
    '## Slowest tools (by p90)',
    '',
    '| tool | calls | failed | p50 | p90 | max | total |',
    '|---|---|---|---|---|---|---|',
    ...s.tools.slice(0, 10).map((t) => `| ${t.name} | ${t.count} | ${t.failures} | ${fmt(t.p50)} | ${fmt(t.p90)} | ${fmt(t.maxMs)} | ${fmt(t.totalMs)} |`),
    '',
    '## Turns with the most steps',
    '',
    '| case | steps | model calls | tool calls | total ms |',
    '|---|---|---|---|---|',
    ...s.mostSteps.map((t) => `| ${t.caseId} | ${t.steps} | ${t.modelCalls} | ${t.toolCalls} | ${t.totalMs} |`),
    '',
  ];
  return lines.join('\n');
}

function latestEvalSet(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^eval-set-.*\.json$/.test(f)).sort();
  if (files.length === 0) throw new Error(`No eval-set-*.json in ${dir}; run extract.js first`);
  return path.join(dir, files[files.length - 1]);
}

/** Points the database and OpenAI env at the eval targets before any server module loads. */
function configureEnv(env = process.env) {
  const targetUrl = requireDbUrl('EVAL_TARGET_DB_URL', env);
  const fake = env.PEAK_FAKE_EXTERNALS === '1';
  if (!fake) {
    const key = env.EVAL_OPENAI_API_KEY;
    if (!key) {
      throw new Error('Real replay needs EVAL_OPENAI_API_KEY (the non-production eval key); set PEAK_FAKE_EXTERNALS=1 for a dry run');
    }
    if (env.OPENAI_API_KEY && env.OPENAI_API_KEY === key) {
      throw new Error('EVAL_OPENAI_API_KEY equals OPENAI_API_KEY; the eval key must be a separate non-production key');
    }
    env.OPENAI_API_KEY = key;
  }
  const db = parseDbUrl(targetUrl);
  delete env.JAWSDB_URL;
  env.DB_HOST = db.host;
  env.DB_PORT = String(db.port);
  env.DB_USERNAME = db.user;
  env.DB_PASSWORD = db.password;
  env.DB_NAME = db.database;
  return { fake, target: `${db.host}:${db.port}/${db.database}` };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv, OPTIONS);
  const { fake, target } = configureEnv(env);
  const dir = resolveOutDir(args.outDir);
  const inputFile = args.input ? path.resolve(args.input) : latestEvalSet(dir);
  const evalSet = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
  const cases = args.limit > 0 ? evalSet.cases.slice(0, args.limit) : evalSet.cases;

  require(path.join(REPO_ROOT, 'node_modules', 'ts-node')).register({ transpileOnly: true });
  const { streamChat, resolveAgentModel } = require(path.join(REPO_ROOT, 'services/agent/index.ts'));
  const pool = require(path.join(REPO_ROOT, 'database.ts')).default;
  let fakeScript = DEFAULT_FAKE_SCRIPT;
  let setFakeScript;
  if (fake) {
    setFakeScript = require(path.join(REPO_ROOT, 'services/external/fakes/index.ts')).setFakeLlmScript;
    if (env.EVAL_FAKE_SCRIPT) fakeScript = JSON.parse(fs.readFileSync(env.EVAL_FAKE_SCRIPT, 'utf8'));
    if (args.concurrency > 1) throw new Error('The fake LLM script is global; use concurrency 1 for a dry run');
  }
  const model = resolveAgentModel();
  const effort = args.effort;
  console.log(`Replaying ${cases.length} cases against ${target} (${fake ? 'fake LLM' : 'real OpenAI'}, model ${model})`);
  try {
    const results = await replayCases(cases, { streamChat, model, effort, fakeScript, setFakeScript }, args.concurrency);
    const summary = summarize(results);
    const meta = { model, effort: effort ?? 'per-case', fake, concurrency: args.concurrency, input: inputFile, target };
    const base = path.join(dir, `results-${stamp()}`);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ meta, summary, results }, null, 2), { mode: 0o600 });
    const md = renderMarkdown(summary, meta);
    fs.writeFileSync(`${base}.md`, md);
    console.log(md);
    console.log(`Wrote ${base}.json and ${base}.md`);
  } finally {
    await pool.end().catch(() => {});
  }
}

module.exports = { replayCase, replayCases, summarize, renderMarkdown, configureEnv, main, DEFAULT_FAKE_SCRIPT };

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error(err.message);
    process.exit(1);
  });
}
