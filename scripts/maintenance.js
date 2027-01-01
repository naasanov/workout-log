// Daily maintenance for Heroku Scheduler: `pnpm run maintenance` (see docs/maintenance.md).
// Each job is an exported function taking a mysql2 pool and an optional `now` ('YYYY-MM-DD HH:MM:SS'
// or Date, default the database's NOW()). Jobs run in sequence; one that throws is logged and the
// rest still run, and the process exits non-zero if any failed.
'use strict';

const { connect, runChatRetention, toMysqlDatetime } = require('./redactOldChatImages');

// Archived chats get expires_at = archived_at + this many days (ARCHIVE_EXPIRY_DAYS in
// services/conversations/store.ts); a row with no expires_at falls back to the same window.
const ARCHIVE_EXPIRY_DAYS = 30;

// Soft-deleted workout rows stay restorable for this many days.
const SOFT_DELETE_RETENTION_DAYS = 30;

function cutoffParam(now) {
  if (now === undefined || now === null) return null;
  return now instanceof Date ? toMysqlDatetime(now) : now;
}

/** Hard-deletes the conversations matching `where`, with their chat_messages and proposal_resolutions. */
async function deleteConversationsWhere(pool, where, params) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(`SELECT id FROM conversations WHERE ${where}`, params);
    const ids = rows.map((r) => r.id);
    let messages = 0;
    let resolutions = 0;
    if (ids.length > 0) {
      [{ affectedRows: messages }] = await conn.query('DELETE FROM chat_messages WHERE conversation_id IN (?)', [ids]);
      [{ affectedRows: resolutions }] = await conn.query('DELETE FROM proposal_resolutions WHERE conversation_id IN (?)', [ids]);
      await conn.query('DELETE FROM conversations WHERE id IN (?)', [ids]);
    }
    await conn.commit();
    return { conversations: ids.length, messages, resolutions };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Deletes conversations whose archive expiry has passed (chat_messages and proposal_resolutions
 * have no foreign key to conversations). Active chats (archived_at NULL) are never touched.
 */
async function deleteExpiredArchivedChats(pool, now) {
  const out = await deleteConversationsWhere(
    pool,
    `archived_at IS NOT NULL AND COALESCE(expires_at, DATE_ADD(archived_at, INTERVAL ? DAY)) < COALESCE(?, NOW())`,
    [ARCHIVE_EXPIRY_DAYS, cutoffParam(now)],
  );
  console.log(`[maintenance] archived chats: deleted ${out.conversations} conversations, ${out.messages} messages, ${out.resolutions} resolutions`);
  return out;
}

// A deleted chat stays restorable for this long.
const DELETED_CHAT_RETENTION_DAYS = 1;

async function purgeDeletedChats(pool, now) {
  const out = await deleteConversationsWhere(
    pool,
    'deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)',
    [cutoffParam(now), DELETED_CHAT_RETENTION_DAYS],
  );
  console.log(`[maintenance] deleted chats: purged ${out.conversations} conversations, ${out.messages} messages, ${out.resolutions} resolutions`);
  return out;
}

/**
 * Deletes refresh tokens past their expires_at (routes/auth.ts rejects them already; a used
 * token slides its expiry forward, so this only removes abandoned ones). Feedback attachment
 * public tokens have no expiry and are kept.
 */
async function purgeExpiredTokens(pool, now) {
  const [result] = await pool.query('DELETE FROM tokens WHERE expires_at < COALESCE(?, NOW())', [cutoffParam(now)]);
  console.log(`[maintenance] tokens: deleted ${result.affectedRows} expired refresh tokens`);
  return { refreshTokens: result.affectedRows };
}

/** Deletes login sessions past their sliding expires_at (the auth middleware already rejects them). */
async function purgeExpiredSessions(pool, now) {
  const [result] = await pool.query('DELETE FROM sessions WHERE expires_at < COALESCE(?, NOW())', [cutoffParam(now)]);
  console.log(`[maintenance] sessions: deleted ${result.affectedRows} expired sessions`);
  return { sessions: result.affectedRows };
}

/** Deletes Google sign-ups still waiting for an invite code past their 15 minute window. */
async function purgeExpiredPendingGoogleSignups(pool, now) {
  const [result] = await pool.query('DELETE FROM pending_google_signups WHERE expires_at < COALESCE(?, NOW())', [cutoffParam(now)]);
  console.log(`[maintenance] pending google sign-ups: deleted ${result.affectedRows} expired rows`);
  return { pendingGoogleSignups: result.affectedRows };
}

/** Deletes emailed verification and reset tokens past their expiry (used ones included). */
async function purgeExpiredEmailTokens(pool, now) {
  const [result] = await pool.query('DELETE FROM email_tokens WHERE expires_at < COALESCE(?, NOW())', [cutoffParam(now)]);
  console.log(`[maintenance] email tokens: deleted ${result.affectedRows} expired rows`);
  return { emailTokens: result.affectedRows };
}

/** Redacts old chat images and tool payloads, then reclaims space (see redactOldChatImages.js). */
async function redactChatImages(pool, now) {
  const result = await runChatRetention(pool, now instanceof Date ? now : new Date());
  return { images: result.images, toolPayloads: result.toolPayloads };
}

/** Fails assistant runs still marked running whose process stopped heartbeating (a crash or a missed SIGTERM). */
async function failStaleAssistantRuns(pool, now) {
  const [result] = await pool.query(
    `UPDATE assistant_runs
     SET status = 'failed', error = 'server restarted', finished_at = COALESCE(?, NOW(3))
     WHERE status = 'running' AND heartbeat_at < DATE_SUB(COALESCE(?, NOW(3)), INTERVAL 2 MINUTE)`,
    [cutoffParam(now), cutoffParam(now)],
  );
  console.log(`[maintenance] assistant runs: failed ${result.affectedRows} stale running runs`);
  return { assistantRuns: result.affectedRows };
}

/**
 * Hard-deletes muscle groups, exercises and variations soft-deleted more than 30 days ago; their
 * children cascade through the foreign keys, so a row deleted with its parent goes with it. Manual
 * history points go first (workout sets are detached instead and keep their exercise's names).
 */
async function purgeSoftDeletedWorkouts(pool, now) {
  const cutoff = cutoffParam(now);
  const out = {};
  // Hard-deleting a variation detaches its workout sets (variation_id becomes NULL; the workout
  // exercise keeps the names) but would leave its manual points ownerless, so those go first. The
  // variation, its exercise or its muscle group may be the expired row.
  const [manual] = await pool.query(
    `DELETE h FROM variation_history h
     JOIN variations v ON v.variation_id = h.variation_id
     JOIN movements m ON m.movement_id = v.movement_id
     JOIN sections s ON s.section_id = m.section_id
     WHERE h.workout_id IS NULL
       AND (v.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)
         OR m.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)
         OR s.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY))`,
    [cutoff, SOFT_DELETE_RETENTION_DAYS, cutoff, SOFT_DELETE_RETENTION_DAYS, cutoff, SOFT_DELETE_RETENTION_DAYS],
  );
  out.manualPoints = manual.affectedRows;
  // Workout exercises keep the names of a variation that is about to go; refresh them first so they
  // carry its latest names (workout writes refresh them too, but a rename alone does not).
  await pool.query(
    `UPDATE workout_exercises we
     JOIN variations v ON v.variation_id = we.variation_id
     JOIN movements m ON m.movement_id = v.movement_id
     JOIN sections s ON s.section_id = m.section_id
     SET we.variation_label = v.label, we.movement_label = m.label, we.section_label = s.label
     WHERE v.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)
        OR m.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)
        OR s.deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)`,
    [cutoff, SOFT_DELETE_RETENTION_DAYS, cutoff, SOFT_DELETE_RETENTION_DAYS, cutoff, SOFT_DELETE_RETENTION_DAYS],
  );
  for (const [key, table] of [['sections', 'sections'], ['movements', 'movements'], ['variations', 'variations']]) {
    const [result] = await pool.query(
      `DELETE FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)`,
      [cutoff, SOFT_DELETE_RETENTION_DAYS],
    );
    out[key] = result.affectedRows;
  }
  // Soft-deleted workout sessions: sets and exercise cards go with their workout; a set or card deleted
  // on its own goes after the same window, and splits too.
  for (const [key, table, idCol] of [
    ['workouts', 'workouts', 'workout_id'],
    ['workoutExercises', 'workout_exercises', 'workout_exercise_id'],
    ['sets', 'variation_history', 'history_id'],
    ['splits', 'splits', 'split_id'],
  ]) {
    const [result] = await pool.query(
      `DELETE FROM ${table} WHERE ${idCol} IN (
         SELECT id FROM (SELECT ${idCol} AS id FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)) expired
       )`,
      [cutoff, SOFT_DELETE_RETENTION_DAYS],
    );
    out[key] = result.affectedRows;
  }
  console.log(`[maintenance] soft-deleted workouts: purged ${out.sections} muscle groups, ${out.movements} exercises, ${out.variations} variations, ${out.manualPoints} manual points, ${out.workouts} workouts, ${out.sets} sets, ${out.splits} splits`);
  return out;
}

/** Hard-deletes food entries, custom foods and pins soft-deleted more than 30 days ago, with their child rows. */
async function purgeSoftDeletedNutrition(pool, now) {
  const cutoff = cutoffParam(now);
  const expired = 'deleted_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)';
  const params = [cutoff, SOFT_DELETE_RETENTION_DAYS];
  const purge = async (sql) => (await pool.query(sql, params))[0].affectedRows;
  // Children go first, so an interrupted run leaves no orphans behind.
  await purge(`DELETE i FROM food_entry_ingredients i JOIN food_entries e ON e.id = i.entry_id WHERE e.${expired}`);
  const entries = await purge(`DELETE FROM food_entries WHERE ${expired}`);
  await purge(`DELETE i FROM custom_food_ingredients i JOIN custom_foods f ON f.id = i.custom_food_id WHERE f.${expired}`);
  await purge(`DELETE s FROM custom_food_servings s JOIN custom_foods f ON f.id = s.custom_food_id WHERE f.${expired}`);
  const customFoods = await purge(`DELETE FROM custom_foods WHERE ${expired}`);
  const pins = await purge(`DELETE FROM food_pins WHERE ${expired}`);
  console.log(`[maintenance] soft-deleted nutrition: purged ${entries} entries, ${customFoods} custom foods, ${pins} pins`);
  return { entries, customFoods, pins };
}

// Public API request IDs only need to outlive a client's retry window.
const API_REQUEST_ID_RETENTION_DAYS = 7;

/** Deletes public API request IDs older than the retention window, so a late repeat is treated as new. */
async function purgeOldApiRequestIds(pool, now) {
  const [result] = await pool.query(
    'DELETE FROM api_request_ids WHERE created_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)',
    [cutoffParam(now), API_REQUEST_ID_RETENTION_DAYS],
  );
  console.log(`[maintenance] api request ids: deleted ${result.affectedRows} rows older than ${API_REQUEST_ID_RETENTION_DAYS} days`);
  return { apiRequestIds: result.affectedRows };
}

// Applied proposal plans are kept for repeat detection and Undo, then dropped.
const APPLIED_PLAN_RETENTION_DAYS = 30;

/** Deletes applied proposal plans older than the retention window. */
async function purgeOldAppliedPlans(pool, now) {
  const [result] = await pool.query(
    'DELETE FROM applied_plans WHERE applied_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? DAY)',
    [cutoffParam(now), APPLIED_PLAN_RETENTION_DAYS],
  );
  console.log(`[maintenance] applied plans: deleted ${result.affectedRows} rows older than ${APPLIED_PLAN_RETENTION_DAYS} days`);
  return { appliedPlans: result.affectedRows };
}

// A workout left running this long is finished automatically (services/workouts/sessions.ts applies
// the same rule lazily on reads and starts; this covers users who never open the app again).
const AUTO_FINISH_HOURS = 6;

/** Finishes running workouts that started over 6 hours ago, ending them at their last set (or start). */
async function autoFinishForgottenWorkouts(pool, now) {
  const at = cutoffParam(now);
  const [result] = await pool.query(
    `UPDATE workouts w
     SET w.ended_at = GREATEST(w.started_at, COALESCE((
           SELECT MAX(h.date) FROM variation_history h
           JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
           WHERE h.workout_id = w.workout_id AND h.deleted_at IS NULL AND we.deleted_at IS NULL
         ), w.started_at)),
         w.auto_finished_at = COALESCE(?, NOW())
     WHERE w.ended_at IS NULL AND w.deleted_at IS NULL
       AND w.started_at < DATE_SUB(COALESCE(?, NOW()), INTERVAL ? HOUR)`,
    [at, at, AUTO_FINISH_HOURS],
  );
  console.log(`[maintenance] workouts: auto-finished ${result.affectedRows} forgotten running workouts`);
  return { workouts: result.affectedRows };
}

const JOBS = [
  ['deleteExpiredArchivedChats', deleteExpiredArchivedChats],
  ['purgeDeletedChats', purgeDeletedChats],
  ['purgeExpiredTokens', purgeExpiredTokens],
  ['purgeExpiredSessions', purgeExpiredSessions],
  ['purgeExpiredPendingGoogleSignups', purgeExpiredPendingGoogleSignups],
  ['purgeExpiredEmailTokens', purgeExpiredEmailTokens],
  ['redactChatImages', redactChatImages],
  ['failStaleAssistantRuns', failStaleAssistantRuns],
  ['purgeSoftDeletedWorkouts', purgeSoftDeletedWorkouts],
  ['purgeSoftDeletedNutrition', purgeSoftDeletedNutrition],
  ['autoFinishForgottenWorkouts', autoFinishForgottenWorkouts],
  ['purgeOldApiRequestIds', purgeOldApiRequestIds],
  ['purgeOldAppliedPlans', purgeOldAppliedPlans],
];

/** Runs every job in order and returns one { name, ok, result | error } entry per job. */
async function runAll(pool, now) {
  const outcomes = [];
  for (const [name, job] of JOBS) {
    try {
      outcomes.push({ name, ok: true, result: await job(pool, now) });
    } catch (error) {
      console.error(`[maintenance] ${name} failed:`, error);
      outcomes.push({ name, ok: false, error });
    }
  }
  return outcomes;
}

async function main() {
  const pool = await connect();
  try {
    const outcomes = await runAll(pool);
    const failed = outcomes.filter((o) => !o.ok).map((o) => o.name);
    if (failed.length > 0) {
      console.error(`[maintenance] failed jobs: ${failed.join(', ')}`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[maintenance] fatal:', err);
    process.exit(1);
  });
}

module.exports = { deleteExpiredArchivedChats, purgeDeletedChats, purgeExpiredTokens, purgeExpiredSessions, purgeExpiredPendingGoogleSignups, purgeExpiredEmailTokens, redactChatImages, failStaleAssistantRuns, purgeSoftDeletedWorkouts, purgeSoftDeletedNutrition, autoFinishForgottenWorkouts, purgeOldApiRequestIds, purgeOldAppliedPlans, runAll, JOBS };
