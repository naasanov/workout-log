# Maintenance job

`scripts/maintenance.js` (`pnpm run maintenance`) is the one scheduled job. It runs, in order:
`deleteExpiredArchivedChats` (archived chats past `expires_at`, 30 days after archiving, with their messages
and proposal resolutions), `purgeDeletedChats` (chats deleted more than a day ago), `purgeExpiredTokens` (legacy refresh tokens past `expires_at`), `purgeExpiredSessions` (login sessions past
their sliding `expires_at`), `purgeExpiredPendingGoogleSignups` (Google sign-ups past their 15 minute
window), `redactChatImages` (images older than 6 hours, tool payloads older than 7 days, then `OPTIMIZE TABLE`),
`failStaleAssistantRuns` (runs whose process died), `purgeSoftDeletedWorkouts` and `purgeSoftDeletedNutrition` (deleted more
than 30 days ago), `autoFinishForgottenWorkouts`, `purgeOldApiRequestIds` (public API request IDs older than 7 days), and
`purgeOldAppliedPlans` (assistant plans applied more than 30 days ago, which ends their Undo). A failing job is logged
and the rest still run; the exit code is non-zero if any failed.

Register it once in Heroku Scheduler: open the add-on dashboard (`heroku addons:open scheduler`), add a job
with `pnpm run maintenance`, frequency daily, at an off-peak hour, on the production app. Then confirm the job
is listed and check the next run's log for `[maintenance]` lines. Remove any older `redact-chat-images` job.

Run it by hand against a local database with `node scripts/maintenance.js` (same `DB_*` convention as
`scripts/migrate.js`; `JAWSDB_URL` wins when set, so unset it unless you mean to hit that database).
Tests: `pnpm run test:file tests/maintenance.test.js`.
