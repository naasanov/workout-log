---
name: run-verify-detached-to-file
description: pnpm run verify can take over 10 minutes when other checkouts run tests; run it detached into a log file and read the TAP summary
type: project
applies-to: all
---

On the shared box `pnpm run verify` runs 2 to 7 minutes alone and well over 10 when the overhaul checkout is testing at the same time. A foreground call hits the 600s tool limit, gets moved to the background, and killing or re-running it wastes the whole run. Piping it through `| tail` also hides the result: the pipeline exit code is tail's, not verify's.

**Why:** two verify runs in one build were backgrounded and one was killed (exit 143) before a detached run finished.
**How to apply:** start it as `(env -u JAWSDB_URL nohup pnpm run verify > /tmp/<unit>-verify.log 2>&1 &)`, poll the log for `^# duration_ms`, then read `^# (tests|pass|fail|skipped)` and any `error TS`. Never wait with `pgrep -f "pnpm run verify"` or `pkill -f` patterns that also match your own shell command.
