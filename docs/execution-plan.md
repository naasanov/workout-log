# Peak Execution Plan

# How to use this doc (orchestrator instructions)
- The [Peak Design Doc](https://app.notion.com/p/41bd2fcdbb0381f29aead1a68b7cabd1) in Notion is the source of truth for WHAT to build. This file defines ORDER, parallelism, gates, and status. Peak already exists, so the new UI is built against the existing API; tickets marked **[API]** change the server.
- **This file is the plan** (moved from Notion 2026-12-12). It lives on the long-lived `overhaul/peak` branch, and staging's `/status` page renders it from GitHub, so every status change is committed and pushed the moment it happens (docs-only commits with a pathspec).
- **Outside the Software Factory pipeline** (decided 2026-12-12): this overhaul runs in its own Claude Code session, on `overhaul/peak` and its own staging app (`peak-ui-overhaul-review`), not as pipeline tickets or nightly builds. The pipeline keeps handling small fixes to the current app meanwhile; coordinate with it before cutover so those fixes aren't lost.
- You are the orchestrator (Opus, in Claude Code). Spawn sub-agents per task. Tasks in the same **parallel group** can run at once. Phases are not strictly sequential: any task whose dependencies are done (including any gate it depends on being Approved) can start, even while an earlier gate awaits review.
- Each sub-agent: read the referenced design doc sections, build the task, write Playwright tests for its acceptance criteria (OpenAI, food databases, email, Google, and Heroku faked in automated tests), make sure everything passes, then report back.
- **Only the orchestrator edits this file and the design doc.** Sub-agents report back and the orchestrator updates Status lines.
- **Update the Status line on each task** as work progresses: Not started → In progress → Done (or Blocked: reason). Gates go Not started → Awaiting review → Approved. Work spans multiple sessions, so at the start of every session, read this file and resume from the first unfinished task.
- **🛑 GATE = hard stop.** When you reach a gate, first run the pre-gate review loop (see Testing strategy) until it comes back clean, then set the gate to "Awaiting review," summarize what to look at, and tell the user. Work that depends on the gated work stops until the user marks the gate Approved; work that doesn't depend on it keeps going. If they give feedback, fix it before continuing dependent work. Keep every gate's and manual item's Status line current so the user can see at a glance what awaits their review and what manual setup they owe.
- **Skeletons for every loading state** (Quality bar in the design doc) apply to every ticket: no screen, list, card, chart, widget, or sheet ships without one.
- If the design doc is ambiguous or a task conflicts with it, don't guess on product decisions. Note the question under Open questions and ask.

# Manual setup (human tasks)
Things the orchestrator cannot fully do itself. Rule: hand work to the orchestrator via CLI only when that is genuinely faster than the user clicking through it. When a task needs one of these, check this list. If an item isn't done, mark the task Blocked and tell the user exactly what's needed. Step-by-step instructions are in [manual-setup.md](./manual-setup.md).

**User does manually (browser consoles, payments, identity):**
- **Staging environment:** decided 2026-12-12: the overhaul stages on the existing Heroku app `peak-ui-overhaul-review` (config vars set, no code deployed yet), which shares its JawsDB with `peak-pr-tracker-staging`. The owner approved copying production data into that database. Status: Done (2026-12-12: production copied into the shared staging database: 12 users, 77 variations, 186 weigh-ins, 1033 food entries, 433 chats; the previous staging data is backed up on the factory box at /tmp/peak-db/staging-backup.sql.gz)
- **🛑 Email provider:** blocks email work in 2.1 and 2.4. Decided 2026-12-12: Resend (as in Green Room). Owner creates the Resend account and starts domain verification; the orchestrator then adds the DNS records with the owner's approval. When 2.1 or 2.4 reaches email verification or password reset, stop that email work, set this to "Awaiting owner," and tell the user exactly what's needed; other work continues. Status: Awaiting owner (2026-12-16: 2.1 is ready for email; steps in manual-setup.md, Email provider)
- **🛑 Google sign-in setup:** blocks the Google parts of 2.1 and 2.4. Peak has no Google sign-in today (2026-12-12 audit), so it is built new. Owner creates a Google Cloud project, configures the OAuth consent screen, and creates a Web OAuth client with the redirect URIs the orchestrator provides, then hands over the client ID and secret. When 2.1 or 2.4 reaches Google sign-in, stop that work, set this to "Awaiting owner" with the exact URIs, and tell the user; other work continues. Status: Done (2026-12-17: client ID and secret on the box as PEAK_GOOGLE_CLIENT_ID and PEAK_GOOGLE_CLIENT_SECRET; consent screen in Testing until the privacy policy (2.6) is live, see 8.1)
- **Heroku read access:** create a Heroku API token that can read invoices and add-on plans (for the total running cost view). Status: Not started
- **OpenAI project for staging:** decided 2026-12-12: staging, review and eval traffic gets its own OpenAI project so its spend stays out of prod's billed cost. Owner creates a separate OpenAI project with its own API key for the staging apps and evals, and gives the orchestrator prod's project ID to set as OPENAI_PROJECT_ID on prod (billed cost already works through the admin key, see 0.1 audit). Status: Not started
- **Demo account:** create a demo account with realistic data for the landing page clips. Status: Not started
- **Shortcut templates:** build the Log weight and Log food shortcuts in the iOS Shortcuts app and publish them as shared iCloud links (a web app cannot generate them). Status: Not started
- **Real account for Phase 9:** the owner's real account (or a staging copy of its data) for the final walkthrough. Status: Not started

**Orchestrator does via CLI:**
- GitHub branches, PRs, CI (`gh`).
- Heroku staging deploys, config vars, add-ons, and the 308 redirect from the old herokuapp.com address (`heroku-app` on the factory box).
- DNS records for email (each change needs the owner's approval).

# Testing strategy
- **Per phase:** every task ships with Playwright end-to-end tests derived from its design doc section, run on a phone-sized viewport and a desktop viewport. External services (OpenAI, USDA, FatSecret, Open Food Facts, Google, the email provider, Heroku API) sit behind adapter interfaces with fakes for tests. Seed data mirrors the owner's real shape (8 muscle groups, 29 exercises, 58 variations, about 62 weigh-ins over 260 days). The full suite runs in CI on every change.
- **Pre-gate review (before every gate):** once the work a gate covers is built and its automated tests pass, deploy to staging and spawn a fresh review sub-agent with none of the builders' context. Give it only the relevant design doc sections and this plan's tickets for that gate. It derives every user story that work is responsible for and walks each one end to end with Playwright (or another headless browser) on phone and desktop viewports, checking that everything functions as expected and looks right (layout, skeletons, empty and error states, visual polish), with screenshots as evidence. It reports findings to the orchestrator, which hands fixes to builders; then a new fresh reviewer re-walks the affected stories. Repeat until a review comes back clean. Only then set the gate to "Awaiting review" and send it to the user, with a summary of the stories walked and what was fixed along the way.
- **Final validation:** an LLM agent using the Playwright MCP walks the real app on staging with the owner's real account (no fakes) and the real assistant. It goes through the design doc section by section, exercising each feature and comparing behavior to the doc, and files every gap or bug as a GitHub issue.

# Phase 0: Foundation
Parallel group 0A
- **0.1 Repo audit and baseline.** Read the existing repo: stack, API routes, data model, how it deploys, existing tests. Write a short summary and any conflicts with the design doc under Open questions. Check whether the app already fetches billed cost from OpenAI. Review the stack and architecture as a whole and recommend changes, each for the owner to decide. Status: Done (2026-12-12; findings under Open questions, "0.1 audit")
- **0.5 Status page.** A standalone `/status` route on staging that renders this file from GitHub: summary, phase and ticket tree with status badges, gates awaiting review, manual setup with the steps from manual-setup.md. Status: Done (2026-12-12: live at https://peak-ui-overhaul-review-21cb8d61c929.herokuapp.com/status)
- **0.2 Test harness.** Using the 0.1 audit, keep any existing tests that still fit the new design and replace the rest. Playwright setup, seed data, adapter interfaces and fakes for every external service, phone and desktop viewports, CI run on every change. Status: Done (2026-12-13: external service fakes, e2e seed, Playwright phone and desktop, CI green on GitHub; runners pinned to Ubuntu 24.04 until Playwright supports 26.04)
- **0.3 Server cleanup.** **[API]** Remove the date-keyed nutrition chat endpoints; permanently redirect the old herokuapp.com address to peakhq.me with a 308 (#392); stop using the `raw_llm_json` and `github_url` columns (the actual drop waits until after cutover, see 8.1); replace separate scheduled jobs with one maintenance script registered once in Heroku Scheduler (deletes archived chats after 30 days, purges expired sessions and tokens, redacts old chat images; decided 2026-12-12); before switching on the 308, check router logs and API key last-used times for traffic still hitting the herokuapp address; merge the personal usage endpoint and the owner usage report into one (owner sees everyone, others see only their own); the public API's variation update uses the app's path (a normal manual history point). Status: Done (2026-12-13: code landed; GET /api/usage serves owner and non-owner, `pnpm run maintenance` replaces the image redaction script. Switching on the 308 and registering the maintenance job are prod steps, moved to 8.1)
- **0.4 Units backend.** **[API]** Separate body weight and lift unit settings; every number follows its own setting. Everything is stored once in pounds and converted only for display (decided 2026-12-10); weight columns move from FLOAT to DOUBLE so kg round trips don't drift (decided 2026-12-12); conversion lives in the shared pure module from 0.6; typed input converts to pounds on save, and the public API and Shortcuts accept an explicit unit that defaults to the user's setting. Status: Done (2026-12-13; also did 0.3's two public API items: variation updates share the app's path, and the Shortcut endpoint no longer writes `raw_llm_json`)
- **0.6 Platform basics.** Adopted 2026-12-12 from the 0.1 audit: CI on every PR (typecheck, tests, migrations from an empty database, client build; can land with 0.2), each user's IANA time zone stored on the account so the server knows the user's "today" (Shortcuts, Quick add, workout auto-finish, local-day dashboard), and Node 23.5 to 24 LTS. Also adopted 2026-12-12: Express 5 (native async error handling; fixes the Express 4 vs @types/express 5 mismatch); one validation convention, zod at every route boundary with one error shape `{message, fieldErrors}` that names the field, set up here and applied by every **[API]** task as it touches routes; and a zod-free part of `shared/` the client may import at runtime (unit conversion, record rule, Est. 1RM, macro scaling), with the repo CLAUDE.md's shared/ rule updated to match. Status: Done (2026-12-13: Node 24, Express 5, validation convention, per-user time zone, shared/pure, CI)

# Phase 1: Component library
Parallel group 1A
- **1.1 Design system and showcase page.** Tokens, skeleton variants for every component, bottom tab bar, top bar (profile, feedback, What's New), peeking assistant sheet with handle and floating button, bottom drawers, dialogs, toasts with Undo, workout-running and tray pills, Home widget cards, set cards, nutrient rows, tray bar, quick-food rows, proposal cards (compact, with nested tree), drag handles, empty states, error states, chart styles. Also shows how the bottom of the screen stacks (tab bar, assistant handle, floating button, workout and tray pills) so the arrangement can be decided at Gate 1. Showcase page lists every component in its states, on phone and desktop. Status: Not started
- **1.2 Detailed chart mockups.** The Trends tab and the other charts, with every chart considered individually (daily calories with goal line, average macros, calories with body weight, weight with goal line, lift charts), so each can be reviewed and decided. Status: Not started
- **1.3 Quick foods mockup.** Pinned foods, suggested pins, and the add-food drawer layout, for visual confirmation. Status: Not started

🛑 **GATE 1: Component library review.** User reviews the showcase page, the chart mockups, and the quick foods mockup on phone and desktop. Status: Not started

# Phase 2: Account, shell, and settings
Parallel group 2A
- **2.1 Auth backend.** **[API]** Decided 2026-12-12: extend the existing auth with hashed, opaque, revocable database sessions (expiry and rotation, like API keys) rather than adopting a library; investigate the real cause of #312 first, since the code already allows several sessions. Multiple simultaneous sessions (signing in on a second device no longer ends the first, #312; Sign out ends only this device, Sign out everywhere ends all, and a password change or reset ends all other devices), invite-only sign-up (every user has a permanent invite code they can regenerate; a code is required for email and Google sign-up; existing accounts are unaffected), Sign in with Google (new: OAuth flow; a Google account whose verified email matches an existing account links to it; needs the Google sign-in setup), email verification at sign-up (new email-and-password signups are blocked until they click the link; Google signups count as verified; existing accounts are grandfathered with no prompts), forgot-password email reset, change password, delete account (typed confirmation plus password re-entry, or a Google re-confirm; an export is offered first; deletion is immediate and erases everything including chats and API keys; the user's AI usage rows are anonymized, not deleted, so past cost totals stay correct), data export. Status: In progress (2026-12-16: 2.1a done, revocable database sessions with a 90-day idle window, sign out this device or everywhere, password change ends other devices, a server hiccup never signs anyone out (#312). 2.1b done, invite-only sign-up with regenerable codes, delete account, data export. 2.1c done (2026-12-17), Sign in with Google server side: links by verified email, invite required for new Google users (pending sign-up holds the identity 15 minutes), an unconfirmed email signup is claimed by the Google owner (password removed, devices signed out), Google-only users delete their account after a Google re-confirm. Buttons come in 2.4. Remaining: email verification and forgot-password, which wait on the owner's Resend setup)
- **2.2 App shell and navigation.** Bottom tab bar (Home, Workouts, Nutrition, Body Weight), top bar, Home as the landing screen after sign-in, per-tool titles and bookmarkable addresses, signing out clears everything cached, signed-out visitors go to the landing page. Status: Not started
- **2.3 Settings.** Profile icon opens a menu (Settings, Admin dashboard for the owner only, Sign out as the last row); Settings is one screen: Bio, Preferences (two unit settings), Ask Peak (personal instructions, own usage totals), Automations (API keys), Account (email, invite code with copy, share, and regenerate, change password, export, sign out everywhere, delete at the bottom). Status: Not started
- **2.4 Sign-in and sign-up screens.** Email and password with validation and an invite code field, Sign in with Google (new Google users enter an invite code too; checked inside the iOS home-screen web app), a "check your email" screen with resend for unverified signups, forgot-password flow. Status: Not started
- **2.5 First-run setup.** Panels in order: units, bio, aim, suggested targets as an editable preview; skip on every panel with a progress hint; the "no tools" screen goes away. Depends on the Nutrition goals work (3.x) for the targets panel; build the panel shell now and wire it in Phase 3. Status: Not started
- **2.6 Privacy policy page.** Added 2026-12-17: Google will not publish the consent screen to production without a privacy policy URL. Public page at /privacy (no sign-in, linked from sign-in and sign-up) stating what Peak stores, which services receive what, retention, backups, and how to export or delete. Also stops feedback issues putting the submitter's full email in the public repo. Status: Done (2026-12-17: /privacy live on the overhaul branch, Privacy links on sign-in and sign-up; feedback issues carry only the part of the email before the @. Contact address is a placeholder until the owner picks one)

# Phase 3: Core tools
Parallel group 3A (Body Weight, Nutrition, and Workouts are independent of each other)
- **3.1 Body Weight.** Summary card (from the first weigh-in; change and rate from the second; the empty state shows a set target), chart with ranges and smoothed trend, weigh-in sheet with hard stops and confirm prompts, same-day replace or add, weigh-in list, target weight with goal line, a "Goal reached" state (replaces the to-go line and date, one-time celebration, "Set a new goal" link; direction taken from where the weight was when the target was set), empty state, units. **[API]** for target weight. Status: Not started
- **3.2 Nutrition: the day.** Date bar, calories left hero, Nutrients card, meals with collapse, My goals modal and Suggest my targets, Log again, copy day or meal, clear, delete with Undo. Status: Not started
- **3.3 Nutrition: add-food drawer.** Search with ranking, recent foods, food step, the tray with Log, Enter manually, Ask Peak to log it, photo panel, barcode scanner (full screen, Type number, not-found options), drafts that survive. Status: Not started
- **3.4 Nutrition: custom foods and recipes.** My foods tab, Create food, label scan through an assistant chat, recipes with portions, Save as recipe, editing recipes. Status: Not started
- **3.5 Nutrition: Trends tab.** As approved at Gate 1. Status: Not started
- **3.6 Nutrition: quick foods.** Pin from an entry, pinned rows in the drawer, a Pinned section at the top of My foods to unpin and reorder, suggested pins after 3 or more logs in two weeks. As approved at Gate 1. Status: Not started
- **3.7 Workouts: records board.** Raise the 50-character limit on muscle group, exercise and variation names so names of 100+ characters fit (decided 2026-12-12). Muscle groups, exercises, variations, add and rename and delete with confirms and Undo (deleting never removes sets from past workouts; they stay, labeled by name), reorder by drag, move, group as variations, notes, summary card with workouts per week, dots, and streak. **[API]** for reorder, move, and group. Status: Not started
- **3.8 Workouts: sessions.** Start workout, splits and Manage splits, add exercise search, sets, the record rule for every measurement type (weight × reps, bodyweight with added load, time, distance) and the PR celebration, workout history cards, edit past workouts, Log past workout, running pill, forgotten-workout timeout, last and best line, and a one-tap "Same exercises as last Push" option in the split picker that adds the last session's exercises as empty cards (no sets copied; hidden when the split has no past workout). **[API]** for sessions, sets, and splits. Status: Not started
- **3.9 Workouts: variation view.** Est. 1RM on the summary card of weight × reps variations (best estimate across sets, same formula as the chart), measurement types, history list with edit and delete, Record set, Reset record, charts. **[API]** for history points and reset markers. Status: Not started

🛑 **GATE 2: Body Weight and Nutrition review.** Status: Not started

🛑 **GATE 3: Workouts review.** Use it in a real gym session if possible. Status: Not started

# Phase 4: Assistant
- **4.0 Assistant run design.** **[API]** Decided 2026-12-12: one server-owned assistant run, detached from the HTTP request, with a numbered event buffer, cancel, background mode, and per-step timing written to the database. One design underpins 4.1 (timing), 4.3 (resume, stop), 5.2 (Quick add) and 5.3 (background Shortcut runs); in-process on one dyno, and a deploy mid-run marks the run failed. Build it before group 4A. Status: In progress (2026-12-17)

Parallel group 4A
- **4.1 Speed measurement first.** Check whether production logs hold per-step timing; build the evaluation set from real conversations with saved context snapshots; replay and record per-turn and per-tool time. Fixes are chosen from the results. Status: Not started
- **4.2 Sheet, composer, and Chat History.** Peeking handle, floating button, desktop right panel, header menu (New chat, Chat history, Send feedback), composer with plus menu, example prompts, Chat History inside the sheet (search, three-dot rename and delete), auto titles. Status: Not started
- **4.3 Streaming robustness.** **[API]** Resumable replies, stop, queued messages, error and stall handling with Retry and Reconnect. Status: Not started
- **4.4 Proposals.** **[API]** Nested batch cards, one transactional endpoint with plan IDs, in-card editing, revise and dismiss, Confirm all, expiry on archive, failed-confirm retry, Undo toast after confirming (about 8 seconds; reverses a whole batch by its plan ID), append-only transcript. Status: Not started
- **4.5 Tools and coverage.** **[API]** One union propose tool and one union read tool, generic tool renderer with hidden flags, full CRUD coverage across tools, context (units, active workout, bio, focus), lifting trend stats, UNC dining tool, and the assistant picking the meal itself when none is named (no fixed time-of-day rules). The assistant no longer proposes habit changes (decided 2026-12-12; the habits API and data stay). Status: Not started

🛑 **GATE 4: Assistant review.** Status: Not started

# Phase 5: Home, automation, and feedback
Parallel group 5A
- **5.1 Home.** Workout, nutrition, and weight widgets with their empty and during-workout states; up to three pinned-food chips on the nutrition widget (one tap logs to today in the meal the pin was last logged in, with Undo; none when there are no pins); "Goal reached" replaces "lb to go" on the weight widget once the target is reached. Status: Not started
- **5.2 Quick add.** Photo panel to a new chat that logs with no confirm, toast with Undo, a background chat (never the active chat, templated title) that shows in Chat History. Logs to the real today unless the description says otherwise; the widget shows a "Logging…" row that blocks a double send; failure gives a Retry toast and an error in the chat's Chat History entry; Undo reverses everything one send logged. Status: Not started
- **5.3 Public API and Shortcuts.** **[API]** Weight log and read (a same-day weigh-in replaces by default; an implausible value is rejected with a clear error), nutrition reads, a unique request ID on every write so a repeat is ignored, one-shot food endpoint with several photos, Shortcut chats in Chat History, "Get a shortcut" in Settings, which creates or reuses a named key limited to that template's endpoint. Status: Not started
- **5.4 Feedback and What's New.** Feedback sidebar copied from Green Room's, top-bar icons, unread dot (What's New is a file in the repo with a date, text, and optional feedback issue link; the dot compares the newest date with a last-seen date on the account, so it clears on every device; new signups start with nothing unread). Send feedback from the assistant opens the same sidebar with the chat attached as a removable chip and shares the one draft; the issue gets the chat ID plus a short excerpt, no images. Status: Not started

🛑 **GATE 5: Home and Quick add review.** Status: Not started

# Phase 6: Admin
Parallel group 6A
- **6.1 Usage data.** **[API]** Billed cost over estimates (already pulled from the OpenAI Costs API; extend it), per-user split, feature tags on every request, local-day handling, an Unattributed line for spend with no real user. Status: Not started
- **6.2 Running cost.** **[API]** Heroku daily estimate from plans, replaced by the monthly invoice; database size against the plan limit. Status: Not started
- **6.3 Users and tool usage.** **[API]** Searchable users list (including who invited each person) with flag toggles and an Exclude from stats toggle (demo and test accounts are left out of cost per active user and tool usage), weekly active-days chart per tool. Status: Not started
- **6.4 Dashboard UI.** Reached from the profile menu, owner only (anyone else gets not found). Top to bottom: headline numbers and database size, running cost with the by-feature breakdown, users ranked by spend with the Users list, tool usage; the date range applies to cost and usage, database size is a current snapshot, and tapping a user filters the charts. Date presets and custom range, headline numbers, charts, ranked list, feature breakdown. Status: Not started

🛑 **GATE 6: Admin dashboard review.** Status: Not started

# Phase 7: Landing page
- **7.1 Clip generator.** A Playwright script drives the real app on the demo account and records one looping clip per section (Workouts, Nutrition, Body Weight, Ask Peak); regenerate whenever the UI changes. Status: Not started
- **7.2 Landing page.** Headline, Sign up and Sign in, four sections with a line and a clip each. Status: Not started

🛑 **GATE 7: Landing page review.** Phone and desktop. Status: Not started

# Phase 8: Migration and cutover
- **8.1 Cutover.** Decided 2026-12-12: straight swap, no feature flag or parallel period. Destructive database changes (such as dropping `raw_llm_json` and `github_url`) are held back until the new version has run stably for about a week, so a Heroku rollback to the previous release stays clean. Existing users may be signed out and old drafts may be lost; the owner sends friends a heads-up before the swap. Write a short runbook: pre-swap checklist, the swap, and rollback steps. Carried from 0.3: before setting `CANONICAL_HOST=peakhq.me` on prod (turns on the 308), check router logs and API key last-used times for traffic still on the herokuapp address; replace the Heroku Scheduler job with a daily `pnpm run maintenance` (the old image redaction script no longer runs on its own). Carried from 2.1: about 7 days after the swap, delete `sessionFromLegacyCookie` (old refresh cookies), and once regular staging no longer shares the database, make `users.invite_code` NOT NULL. Google sign-in: the consent screen stays in Testing (allowlisted test users only) until a privacy policy is live on peakhq.me; once it is, add its URL under Branding and click Publish app. Status: Not started

# Phase 9: Validation
- **9.1 Full automated suite green.** On staging. Status: Not started
- **9.2 LLM walkthrough via Playwright MCP.** On staging with the owner's real account. Go through every design doc section, file gaps as GitHub issues. Status: Not started
- **9.3 Fix loop.** Resolve issues, re-run affected checks. Status: Not started

🛑 **GATE 8: Final sign-off.** Status: Not started

# Open questions
- **0.1 audit decisions (decided 2026-12-12):** every recommendation adopted. Auth extends our own with revocable sessions (2.1); CI, time zone, Node 24, Express 5, validation convention and shared pure logic (0.6); one maintenance job (0.3); DOUBLE weight columns (0.4); longer names (3.7); one server-owned assistant run (4.0); separate OpenAI project (manual item); Google sign-in built new. Full findings below.
- **Billed OpenAI cost (before 6.1 starts):** it already exists (the admin usage report pulls the OpenAI Costs API with the admin key), so the stale "Decided against #352" line was removed from the design doc (2026-12-12); 6.1 extends what exists.
- **Account deletion and AI usage:** decided 2026-12-12: anonymize (see 2.1).
- **Habits in the assistant:** decided 2026-12-12: the assistant drops habit proposals along with the habits UI (see 4.5).
- **Asked 2026-12-13 (decision set d20261213-eb646f):** visual direction for the component library (blocks 1.1 to 1.3), light and dark mode, and how long an idle sign-in lasts (2.1 uses 90 days until answered).
- **Emails in public feedback issues (found 2026-12-17):** prod's feedback route writes the submitter's full email into the issue body on the public repo; 187 issues expose 5 distinct addresses. Fixed on the overhaul branch in 2.6; prod keeps doing it until cutover or a master fix. Scrubbing the existing issues needs the owner's go-ahead.
- **Feedback token:** the feedback GitHub token expires 2026-12-23, after which feedback submissions fail.
- **Image redaction job:** the owner believes it is still in Heroku Scheduler (2026-12-12); 0.3's cleanup job is a chance to confirm.

## 0.1 audit (2026-12-12)

**Baseline.** Express 4 + TypeScript + mysql2 (raw SQL) on JawsDB MySQL; React 18 + Vite client; Vercel AI SDK with OpenAI. One Basic dyno, release phase runs migrations. 744 server tests (real MySQL route tests plus unit tests), no client tests, and no CI: merging to master deploys prod untested.

**Billed OpenAI cost** already exists (#374, #389). Gaps for 6.1: days are UTC not local, no feature tags, no exclude-from-stats flag, and staging and the review app use prod's OpenAI key, so their spend lands in prod's bill.

**Conflicts with the design doc:**
- Google sign-in does not exist; decided 2026-12-12: build it new (see Google sign-in setup).
- #312 isn't what the code does: logins already create one token row each and sign-out deletes only its own. Likely cause is the iOS home-screen app's separate cookie storage or the 7-day inactivity expiry; investigate before building 2.1's multi-device part.
- Refresh tokens never expire, are stored in plain text, are returned in the response body, and are never rotated or purged.
- The Shortcut food endpoint needs a rewrite: UTC date default, keeps only the first food of a multi-food sentence, one photo only, no chat record, synchronous with a 30 s timeout.
- Proposal batches run client-side one by one with no transaction; 4.4 needs write logic moved out of routes first.
- Weights are FLOAT columns (about 6 significant digits); reps are whole numbers only.
- Smaller: What's New last-seen is per device; tool-preference tables go dead; exercise names cap at 50 characters; the agent still proposes habit changes; the database is JawsDB MySQL, not Heroku Postgres.

**Recommendations (owner decides each):**
- CI on every PR. Small. Recommend first.
- Separate OpenAI project or key for staging, review and evals. Small.
- Store each user's time zone so the server knows the user's "today". Small to medium.
- One server-owned assistant "run" covering 4.1, 4.3, 5.2 and 5.3. Medium to large.
- Auth: extend the hand-rolled auth with hashed, revocable database sessions rather than adopting a library.
- Field-level validation with zod at every route, one error shape that names the field. Medium.
- Share pure logic (unit conversion, record rule, 1RM, macro scaling) from shared/. Small.
- Node 23.5 (end of life) to 24 LTS; Express 5 optional. Small.
- One maintenance job in Scheduler (expired chats, tokens, image redaction). Small.
- Keep MySQL.
