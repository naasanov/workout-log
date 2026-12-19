# Assistant speed evaluation (task 4.1)

Two scripts: `extract.js` samples real user turns from stored conversations into an evaluation set,
and `replay.js` runs each turn through the real `streamChat` and records per-step timing. Output goes
to `/tmp/peak-eval/` (or `--out-dir`); both scripts refuse any directory inside the repo because the
evaluation set holds real user chats. Files are written mode 0600.

## extract.js

Reads `EVAL_SOURCE_DB_URL` (`mysql://user:pass@host:port/db`) in a READ ONLY session, SELECT only.
One case per sampled user message: user uuid, the transcript up to and including that message (UI
parts as stored) and a context snapshot (`today`, `localTime`, `selectedDate`, `tab`,
`focusedResource`, `effort`). Only the message time and the user's time zone are stored, so `today`
and `localTime` are derived from `created_at` in `users.time_zone` (UTC when unset); `tab`,
`focusedResource` and `effort` are not stored and default to null, null and medium. Each case's
`derived` block records what was derived and from what.

Options: `--max 100`, `--per-user 10`, `--skip-images`, `--tools-only` (turns whose stored reply used
a tool), `--seed 1` (sampling is a seeded shuffle), `--scan 5000` (most recent user messages
considered), `--out-dir`, `--out`.

## replay.js

Reads the newest `eval-set-*.json` in the output directory (or `--input`). For each case it calls
`streamChat` with the timing hooks and records total time, time to first text token, each model call
(duration, input and output tokens) and each tool call (name, duration, ok). Writes `results-*.json`
and `results-*.md` (p50 and p90 per turn, slowest tools, model vs tool time share, turns with the
most steps). Options: `--concurrency 1`, `--limit N`, `--effort low|medium|high` (overrides the
snapshot), `--input`, `--out-dir`.

Target database: `EVAL_TARGET_DB_URL`. Tools read the user's data by uuid, so the target must hold
the same users and data as the source: a restored copy of the nightly backup (`docs/backups.md`).
`streamChat` also INSERTs an `ai_usage` row per turn into the target, and the replay never writes
anything else, so use a disposable restore, never a database anyone depends on.

## Safety rules

- `EVAL_SOURCE_DB_URL` and `EVAL_TARGET_DB_URL` are refused when they equal `JAWSDB_URL` or name the
  same host, port and schema (production). Replay then unsets `JAWSDB_URL` in its own process.
- Real OpenAI calls need `EVAL_OPENAI_API_KEY`, a non-production key; it is used instead of
  `OPENAI_API_KEY`, and the run refuses if the two are equal. Without `PEAK_FAKE_EXTERNALS=1` and
  without that variable, replay refuses to start. Staging and eval traffic must not hit the
  production OpenAI bill.
- Other externals (food lookups, web search) are real in a real run.

## Dry run (fake LLM, no network)

```
export EVAL_SOURCE_DB_URL=mysql://root:root@127.0.0.1:3307/workout_log_test_eval
export EVAL_TARGET_DB_URL=$EVAL_SOURCE_DB_URL
node scripts/agentEval/extract.js --max 10
PEAK_FAKE_EXTERNALS=1 node scripts/agentEval/replay.js
```

The fake model answers every case with one `search_foods` call then a text reply (override with
`EVAL_FAKE_SCRIPT=path/to/steps.json`, an array of fake steps). Timings are not meaningful.

## Real run (once the eval OpenAI key exists)

```
# 1. restore the latest backup into a scratch schema (docs/backups.md), then:
export EVAL_SOURCE_DB_URL=<read-only URL of the restored copy>
export EVAL_TARGET_DB_URL=<URL of a second restored copy, or the same one>
export EVAL_OPENAI_API_KEY=<non-production eval key>
node scripts/agentEval/extract.js --max 100 --per-user 10 --skip-images
node scripts/agentEval/replay.js
```

Extract can also read production's data through a restored backup; it must never be pointed at
`JAWSDB_URL` directly. Compare runs by keeping the eval set fixed and changing only the code or
`--effort`.
