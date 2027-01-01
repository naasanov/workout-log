# workout-log

Express + TypeScript + MySQL server at the repo root, React + Vite client under `client/`, and the
new Expo (React Native) app under `app/`, which replaces `client/` at cutover and is served under
`/next` until then. They are **separate pnpm projects**, not a workspace: each has its own
`package.json`, `pnpm-lock.yaml` and `node_modules`, and Heroku installs each independently
(`heroku-postbuild`).

Every fresh clone or worktree installs all three before anything else:

```
pnpm install --frozen-lockfile
(cd client && pnpm install --frozen-lockfile)
(cd app && pnpm install --frozen-lockfile)
```

The Expo app's checks run from `app/`: `pnpm run typecheck`, `pnpm run build:web`, `pnpm run e2e`
(Playwright against the web export). It may import `shared/pure/` at runtime, like the client.

The pnpm version is pinned by `packageManager`; keep it the same in every `package.json`.
Each project's `pnpm-workspace.yaml` holds pnpm settings only. A new dependency with a build
script fails the install until it is listed under `allowBuilds` there.

Server/client shared shapes (zod schemas + their inferred types, or plain TS types for a
server-computed response) live in `shared/` at the repo root, read by both tsconfigs. Client
imports from `shared/` must be `import type` only, so no server runtime code (zod included)
reaches the client bundle. The exception is `shared/pure/`: zod-free, no node builtins, no imports
from outside itself (enforced by `scripts/sharedPure.test.js`), so the client may import it at runtime.

## Validating a change

Always use these scripts rather than invoking the underlying tools by hand. They exist
because the hand-rolled equivalents are several times slower.

| Command | What it does |
|---|---|
| `pnpm run typecheck` | Server types, via `tsgo` |
| `pnpm run typecheck:client` | Client types, via `tsgo` (delegates into `client/`) |
| `pnpm test` | Full server suite, ~500 tests |
| `pnpm run test:file tests/foo.test.js` | One test file, the usual inner loop |
| `pnpm run verify` | Both typechecks plus the full suite; the pre-commit gate |
| `pnpm run build` | Server build (the client has its own). On the factory box builds and typechecks queue for a shared lock (`scripts/heavy.sh`), so run them in the background |

**Use `tsgo`, not `tsc`, for type checking.** It comes from the `@typescript/native-preview`
dependency and is roughly 2x faster on the server and 6x on the client. `pnpm run build` still
uses `tsc`, because that one emits the deployed JavaScript and swapping the emitting compiler
is a different risk from swapping a checker that only reports.

`vite build` transpiles per file and does **not** check types across files, so a green client
build proves imports resolve, not that types line up. Run `pnpm run typecheck:client` too.

## Tests

`node:test`, no framework. Server tests live in `tests/`; `scripts/*.test.js` are pure unit
tests needing no database.

DB-backed tests run against a dedicated schema on the dev MySQL container, created and
migrated automatically by `scripts/testDb.js`. Start the database first:

```
docker compose up -d
```

Without it, DB-backed tests **skip** rather than fail, so `pnpm test` still passes.

Two things to know before writing tests:

- **`DB_NAME` must contain `_test`.** The harness refuses anything else, because `resetDb()`
  empties every table. When unset it defaults to `workout_log_test_<checkout dir name>`, so
  each checkout has its own schema, created on first run. To run concurrently within one
  checkout, take your own: `DB_NAME=workout_log_test_mine pnpm run test:file tests/foo.test.js`.
  `tests/migrate.test.js` derives its scratch schema as `<DB_NAME>_migrate_scratch`.
- **`resetDb()` uses `DELETE`, not `TRUNCATE`**, so `AUTO_INCREMENT` is not reset and ids
  climb across tests within a file. Never assert a literal id value.

Test files share one schema and empty it between tests, which is why `pnpm test` passes
`--test-concurrency=1`. Leave that flag alone.

Do not mock `pool.query` in tests that cover SQL. Most of these are characterization tests
guarding a refactor, and a mock only asserts the query string was retyped identically.

**End-to-end tests and fakes.** Playwright lives in `client/e2e` (`pnpm run e2e`; phone and
desktop projects, seeded by `seeds/e2e.js`). Every third-party service goes through
`services/external/` and is faked when `PEAK_FAKE_EXTERNALS=1`, the assistant scripted per test.
Overhaul tasks ship e2e specs for their acceptance criteria on both viewports. CI
(`.github/workflows/ci.yml`) sets `REQUIRE_TEST_DB=1` so DB tests fail rather than skip.
Details: `docs/testing.md`.

## Conventions that bite

- **Validation.** Parse input with `parseBody` / `parseQuery` / `parseParams` (or the `validate({ body, query, params })`
  middleware) from `utils/validate.ts`. They throw `ValidationError`, which the error middleware at the end of
  `index.ts` answers with 400 `{ message, fieldErrors }` (`fieldErrors` keyed by dotted field path), so handlers
  just throw. Every [API] task converts the routes it touches to this; `PUT /api/users/time-zone` is the example.
- **Ownership scoping.** Every query is scoped by `user_uuid`, and a resource belonging to
  another user returns **404, not 403**, so ids stay unenumerable. Only `sections` carries
  `user_uuid` in the workouts tree; movements and variations reach it by joining up through
  sections, via the `ownsSection` / `ownsMovement` / `ownsVariation` helpers.
- **The authenticated user is `res.locals.user`**, not `req.user`.
- **Date column types differ.** `body_weight.date`, `variations.date`, and
  `variation_history.date` are `DATETIME`; `food_entries.date` and `habit_tallies.date` are
  `DATE`. A bare `YYYY-MM-DD` upper bound against a `DATETIME` column must resolve to the
  start of the next day compared with `<`, or it silently drops that whole day. See
  `resolveTo` in `services/bodyWeight/store.ts`.
- **`habit_tallies` joins the habits registry by `habit_name`, not id**, and tallies can
  exist for names with no registry row.
- **Migrations** are applied by `scripts/migrate.js` and tracked in `schema_migrations`.
  Errors 1050 and 1060 are tolerated so re-runs are safe. It runs in Heroku's release phase,
  so a failing migration blocks the deploy by design.
- **Font-family and letter-spacing are global** (`body` in `client/src/styles/index.css`);
  don't set them in component styles except a deliberate override. `scripts/typography.test.js`
  enforces it. Font sizes are still set per component.

## Memory

`memory/` is version-controlled project memory: lessons, gotchas and decisions not derivable from the code. `memory/MEMORY.md` is the index and describes the format. Read it at session start and the entries relevant to the work; record durable lessons there.

## Factory pipeline sessions

Sessions started by the factory pipeline (the box's nightly build and morning triage) follow their pipeline prompt, which overrides this file where they conflict. Everything else here still applies. They record lessons in `memory/` (see `applies-to` in `memory/MEMORY.md`).

## Tech debt

`.claude/tech-debt/` is the running triage list for **medium-to-large** tech debt: `README.md`
is the index, one file per item. When you find something structural while planning or building a
feature, add an entry there rather than fixing it inline or forgetting it. Entries may propose
replacing hand-rolled code with a library; they do not have to match how the codebase does
things today.

**Nothing in it gets implemented without the owner signing off.** It is a triage list, not a
work queue. Tiny cleanups do not belong there.

That directory is **gitignored on purpose** — it is planning scratch, not repo content. Two
consequences: it never shows up in a PR diff, and **a worktree will not have it**, since
worktrees do not inherit untracked files. A brief that needs it must point at the absolute path
in the main checkout.

## Changelog

The in-app What's New list is `client/src/config/changelog.js`, maintained by hand. **When a
user-visible change merges to master, add it there** in the same batch; nothing generates it.

- Write bullets for users, not PR titles. Refactors, chores, tests, and dev tooling stay out.
- Tag a bullet `{ text, issues: [n] }` only when a PR actually **closed** that issue. A PR that only
  references an issue, or a fix that leaves the issue open, gets an untagged string, because the tag
  badges the bullet for whoever filed that issue.
- Ship new bullets under a **new, later date**, never appended to an existing entry. The header's
  unread dot fires only when `LATEST_CHANGELOG_DATE` is later than the date a user last saw
  (`client/src/components/Header.tsx`), so bullets added under an old date notify nobody.

## Backups

A nightly encrypted prod DB backup runs from `.github/workflows/db-backup.yml`; see `docs/backups.md` for restore steps and key handling.

## The agent

`services/agent/` holds the AI chat. Its system prompt is assembled in **stability order**:
stable core, then stable per-domain sections, then volatile context last. The prompt and tool
schemas occupy the request's cacheable prefix, so volatile text placed ahead of stable text
invalidates the cache for everything after it. Do not reorder it for readability.

The agent **never writes to the database**. It calls a `propose_*` tool that validates and
echoes its arguments; the user confirms in the UI and the client performs the write.
