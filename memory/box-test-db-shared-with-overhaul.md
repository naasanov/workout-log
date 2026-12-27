---
name: box-test-db-shared-with-overhaul
description: Test schemas are per checkout; a schema that picked up overhaul migrations breaks master's admin usage tests
type: project
applies-to: tests/**, scripts/testDb.js, services/nutrition/usage.ts
---

`scripts/testDb.js` defaults `DB_NAME` to `workout_log_test_<checkout dir name>`, so each checkout has its own schema and `migrate.js` moving one forward no longer leaks into another. A schema that did pick up overhaul migrations (033 adds `users.created_at`) makes 22 admin usage tests (`adminUsage`, `adminUsageByUser`, `adminBilledCostRoute`, `adminOpenAiCosts`) fail with `ER_NON_UNIQ_ERROR: Column 'created_at' in where clause is ambiguous`.

**Why:** the by-user query in `services/nutrition/usage.ts` has an unqualified `created_at` next to a `users` join. It is fine on master's real schema and breaks once `users.created_at` exists, which also happens on any DB that gets overhaul migration 033.
**How to apply:** an explicit `DB_NAME=workout_log_test_<unique>` is still how to run concurrently within one checkout. If those 22 fail, check whether the schema carries migration 033 before blaming your change, and do not fix them inside an unrelated unit.
