# Cutover runbook (draft, task 8.1)

A straight swap: merging `overhaul/peak` into `master` deploys the new version to `peak-pr-tracker`. Every step that touches
production or DNS needs the owner's go-ahead at the time. Decisions and reasons are in [execution-plan.md](./execution-plan.md), 8.1.

## Before the day
- [ ] Gates 1 to 7 are Approved and Phase 9 has no open gaps.
- [ ] The Expo web build is served at `/` instead of `/next`, and the old `client/` is out of `heroku-postbuild`. Not built yet.
- [ ] The old assistant tools and prompt sections (the `classic` toolset) are removed with the old client.
- [ ] `master` is merged into `overhaul/peak`, CI is green, and the review app runs that exact commit.
- [ ] Migrations from 030 on have run on a copy of a recent production backup, timed, with row counts before and after for
  `users`, `variations`, `variation_history`, `body_weight`, `food_entries` and `conversations`. Restore steps: [backups.md](./backups.md).
- [ ] The owner has told friends: everyone signs in again once, and unsent drafts are lost.

## Config on production
Names only; values are set with `heroku-app peak-pr-tracker config:set NAME`. Setting one restarts the app.

| Name | Why | If missing |
|---|---|---|
| `RESEND_API_KEY` (production key) | verification and reset email | new email sign-ups can never confirm |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in | Google sign-in is unavailable |
| `HEROKU_BILLING_TOKEN` | running cost in the admin dashboard | the cost section has no Heroku data |
| `PEAK_GOOGLE_NATIVE_CLIENT_IDS` | Google sign-in in the store apps | only needed once those exist |

`UI_FEEDBACK_ISSUE` stays off production. Leave `CANONICAL_HOST` unset until the swap has settled (below).
Google's console also needs the production redirect URI on the web client, and the consent screen published once `/privacy` is
live on peakhq.me.

## The swap
1. Run the backup workflow by hand (`gh workflow run db-backup.yml`) and wait for it to succeed.
2. Note the current release number: `heroku-app peak-pr-tracker releases 1`.
3. Merge `overhaul/peak` into `master`. The release phase runs the migrations; if one fails, the old version keeps running.
4. Watch the release and the log until the web process is up.
5. Check on a phone and a desktop: sign in, log and undo a food entry, start and finish a workout, weigh in, one assistant
   proposal confirmed and undone, and the owner's Shortcuts.
6. In Heroku Scheduler, replace the image redaction job with a daily `pnpm run maintenance` ([maintenance.md](./maintenance.md)).

## Rolling back
`heroku-app peak-pr-tracker rollback <version>` returns the old code. The migrations only add to the database, so the old version runs on
it, with these effects until the new version is back:
- Anything deleted since the swap shows again, because the old version does not know about undoable deletes.
- Workouts and splits logged since the swap are not visible; their data stays.
- Everyone signs in again.
- Maintenance must not run on its schedule, since the old version has no such script; put the old job back.

## Afterwards
- After a few quiet days: check router logs and API key last-used times for traffic on the herokuapp address, then set
  `CANONICAL_HOST=peakhq.me` to turn on the 308 redirect.
- After about 7 days: remove `sessionFromLegacyCookie`.
- After about a week without a rollback: drop `raw_llm_json` and `github_url`.
- Once regular staging has its own database: make `users.invite_code` NOT NULL.
