---
name: workout-record-cache
description: variations.weight/reps/date and record_* are a cache of the best history point; change points, then recalculate
type: project
applies-to: services/workouts/**, routes/variations.ts, routes/apiV1.ts, seeds/**
---

The record of a variation is its best active `variation_history` point under `shared/pure/recordRule.ts`. The numbers on the `variations` row are a cache that `recalculateRecord` (`services/workouts/records.ts`) rewrites, along with `was_pr` for the point chain.

**Why:** workout sets, manual points and deletes all feed one record, and PR counts must not change when the record board is edited.
**How to apply:** never UPDATE `variations.weight/reps/date` directly. Insert, edit, delete or restore a point, then call `recalculateRecord` in the same transaction. Readers of `variation_history` filter with `activePoint()` so deleted sets and sets of deleted workouts do not count. Seeds and fixtures that insert current numbers need a matching history point and `record_history_id`.

Record resets (`variation_record_resets`) cut the chain: `recalculateRecord`, est. 1RM and the board's est. 1RM count only points after the latest reset (`afterReset()` in `services/workouts/records.ts`; same-second points compare by `after_history_id`). A measure type change inserts a `type_change` reset in the same transaction. Older points keep their `was_pr`.
