# Testing

Three layers, all runnable locally with the same commands CI uses (`.github/workflows/ci.yml`).

| Layer | Command | Notes |
|---|---|---|
| Types | `pnpm run typecheck`, `pnpm run typecheck:client` | `tsgo` |
| Server | `pnpm test` (one file: `pnpm run test:file tests/foo.test.js`) | `node:test`; DB-backed tests use a `_test` schema |
| End to end | `cd client && pnpm run e2e` | Playwright, phone and desktop, fakes for every external service |

## Server tests and MySQL

DB tests need MySQL at `DB_HOST:DB_PORT` (default `127.0.0.1:3307`, root/root) and skip when it is
unreachable. `REQUIRE_TEST_DB=1` turns that skip into a failure; CI sets it so DB tests always run.
Take your own schema when running beside someone else: `DB_NAME=workout_log_test_mine pnpm test`.

Signing in is an httpOnly `peak_session` cookie backed by the `sessions` table. Route tests get one
from `createTestUser()` in `scripts/testDb.js`: send `authHeader()` (a `Cookie` header) with each
request, or call `createTestSession(uuid)` for a second device.

## External service fakes

Every third-party call goes through the registry in `services/external/`. `external()` returns the
real clients, or the fakes when `PEAK_FAKE_EXTERNALS=1` (read on each call). Services: `llm`
(OpenAI chat model and web search tool), `food` (USDA, Open Food Facts), `fatsecret`, `unc`
(dining scrape), `openaiCosts`, `github` (feedback issues), `google` (sign-in). `services/external/README.md` explains
how to add one (email and the Heroku API are not there yet).

The fake chat model is a real AI SDK model, so the agent loop, tool execution and streaming all run.
It is scripted one model call at a time:

- In a test process: `setFakeLlmScript([{ text: 'hi' }, ...])` from `services/external/fakes`.
- Against a running server (e2e): write the same JSON array to the file named by
  `PEAK_FAKE_LLM_SCRIPT`; the server pops one entry per model call. The Playwright fixture
  `scriptAssistant(steps)` does this.
- A step is `{ text }` or `{ toolCalls: [{ toolName, input }] }`. After a tool call the loop
  calls the model again, so script the follow-up text as the next step. An empty queue answers
  "Fake assistant: no scripted response."

The fake Google service redirects `authorizationUrl` straight back to the callback. Script the identity
with `setFakeGoogleIdentity({ sub, email, emailVerified, name })` and `resetFakeGoogle()` in a test
process; in e2e write the same JSON to the file named by `PEAK_FAKE_GOOGLE_IDENTITY` (fixture
`scriptGoogle(identity)`). `PEAK_FAKE_GOOGLE_UNCONFIGURED=1` makes the fake report not configured.

## Seed data

`seeds/e2e.js` builds, deterministically, a user shaped like the owner's account: 8 sections,
29 movements, 58 variations with history, 62 weigh-ins over 260 days ending today, 21 days of food
entries with goals, 2 custom foods, 3 chats, 2 habits, all tabs enabled. A second user has no data.
Credentials: `e2e-seeded@example.com` and `e2e-empty@example.com`, both password `e2e-password-1`
(exported from `seeds/e2e.js`, mirrored in `client/e2e/support/env.ts`). Dates are UTC and Playwright
runs in UTC. `node scripts/e2eDb.js` creates, migrates and seeds the schema by hand; `--reseed`
only reseeds. The schema name must contain `_test` (default `workout_log_e2e_test`, override with
`E2E_DB_NAME`).

## Playwright harness

`client/playwright.config.ts` defines a `phone` project (390x844, touch, mobile UA) and a
`desktop` project (1280x800), both Chromium. `client/e2e/global-setup.ts` prepares the schema, then
boots the real server (port 4317, fakes on, the e2e schema) and the Vite dev client (port 3317);
override with `E2E_SERVER_PORT` and `E2E_CLIENT_PORT`. Logs land in `client/test-results/*.log`.

Fixtures (`client/e2e/support/fixtures.ts`):

- `seededPage` / `emptyPage`: a page already signed in through the real `/api/auth/login`.
- `scriptAssistant(steps)`: queue fake model answers; cleared before and after each test.
- `resetData()`: reseed the database (also drops sessions, so sign in again).

Everything shares one database and one assistant queue, so the suite runs on one worker. A spec that
changes data should call `resetData()` in `beforeEach`/`afterAll` so later files see the seed.
`app-loads.spec.ts` and `assistant.spec.ts` are the patterns to copy.

First run needs `pnpm run e2e:install` (Chromium). If the box lacks the pinned build, the config
uses the newest `chromium-*` in `~/.cache/ms-playwright`, or `E2E_CHROMIUM_PATH`.
`client/e2e/legacy/` holds the two specs for the old UI; they assume port 3000 and only take
screenshots, so the default run ignores them.

## CI

`ci.yml` runs on every push and pull request, Node 24, pnpm from `packageManager`, a MySQL 8 service
on port 3307. Job `checks`: both typechecks, `node scripts/migrate.js` on an empty schema, `pnpm test`
with `REQUIRE_TEST_DB=1`, client build. Job `e2e`: Chromium install (cached) and `pnpm run e2e`;
the Playwright report and traces upload as an artifact when it fails.
