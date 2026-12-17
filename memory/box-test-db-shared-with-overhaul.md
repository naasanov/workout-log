---
name: box-test-db-shared-with-overhaul
description: Master's admin usage tests fail on the box when the shared test schema has overhaul migrations; compare against a master baseline
type: project
applies-to: tests/**, scripts/testDb.js, services/nutrition/usage.ts
---

The default test schema `workout_log_test` is shared by every checkout on the box, and `migrate.js` only moves forward. When the overhaul checkout has run its tests, the schema carries overhaul migrations (033 adds `users.created_at`), so on master 22 admin usage tests (`adminUsage`, `adminUsageByUser`, `adminBilledCostRoute`, `adminOpenAiCosts`) fail with `ER_NON_UNIQ_ERROR: Column 'created_at' in where clause is ambiguous`.

**Why:** the by-user query in `services/nutrition/usage.ts` has an unqualified `created_at` next to a `users` join. It is fine on master's real schema and breaks only once `users.created_at` exists, which also happens on any DB that gets overhaul migration 033.
**How to apply:** run `pnpm test` on master first and compare failing test names, or run with your own `DB_NAME=workout_log_test_<unique>`. Do not treat these 22 as caused by your change, and do not fix them inside an unrelated unit.
