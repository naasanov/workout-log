import type { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { formatInviteCode } from './inviteCodes';
import { activePoint } from '../workouts/records';

const byUser = 'user_uuid = UUID_TO_BIN(?)';

/**
 * Erases everything a user owns in one transaction. Tables with an ON DELETE CASCADE chain from
 * users (sections tree, habits, sessions, tokens, tab_preferences) go with the final users delete;
 * the rest have no foreign key and are deleted explicitly. AI usage rows are kept with a NULL user.
 */
export async function deleteAccount(uuid: string): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `DELETE i FROM food_entry_ingredients i JOIN food_entries e ON e.id = i.entry_id WHERE e.${byUser}`,
      [uuid],
    );
    await conn.query(`DELETE FROM food_entries WHERE ${byUser}`, [uuid]);
    await conn.query(
      `DELETE i FROM custom_food_ingredients i JOIN custom_foods f ON f.id = i.custom_food_id WHERE f.${byUser}`,
      [uuid],
    );
    await conn.query(
      `DELETE s FROM custom_food_servings s JOIN custom_foods f ON f.id = s.custom_food_id WHERE f.${byUser}`,
      [uuid],
    );
    await conn.query(`DELETE FROM custom_foods WHERE ${byUser}`, [uuid]);
    await conn.query(
      `DELETE a FROM feedback_attachments a JOIN feedback f ON f.id = a.feedback_id WHERE f.${byUser}`,
      [uuid],
    );
    for (const table of [
      'feedback', 'food_pins', 'food_pin_dismissals', 'nutrition_goals', 'habit_tallies', 'chat_messages', 'proposal_resolutions',
      'conversations', 'body_weight', 'api_keys',
    ]) {
      await conn.query(`DELETE FROM ${table} WHERE ${byUser}`, [uuid]);
    }
    // Sets go with their workouts. Manual points sit under the sections tree, whose deletion would only
    // detach them (variation_id SET NULL) and leave them behind, so they are deleted first.
    await conn.query(
      `DELETE h FROM variation_history h
       JOIN variations v ON v.variation_id = h.variation_id
       JOIN movements m ON m.movement_id = v.movement_id
       JOIN sections s ON s.section_id = m.section_id
       WHERE h.workout_id IS NULL AND s.${byUser}`,
      [uuid],
    );
    await conn.query(`UPDATE ai_usage SET user_uuid = NULL WHERE ${byUser}`, [uuid]);
    await conn.query(`DELETE FROM users WHERE ${byUser}`, [uuid]);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function rows(sql: string, uuid: string): Promise<RowDataPacket[]> {
  const [result] = await pool.query<RowDataPacket[]>(sql, [uuid]);
  return result;
}

/** Everything the user owns, grouped by area. Never includes hashes, tokens or other users' rows. */
export async function buildExport(uuid: string) {
  const [user] = await rows(
    `SELECT email, created_at AS createdAt, time_zone AS timeZone, body_weight_unit AS bodyWeightUnit,
            lift_unit AS liftUnit, height_cm AS heightCm, gender, birth_year AS birthYear, agent_instructions AS agentInstructions, invite_code AS inviteCode,
            unc_dining_enabled AS uncDiningEnabled
     FROM users WHERE ${byUser}`,
    uuid,
  );
  const [tabs] = await rows(
    `SELECT enabled_tabs AS enabledTabs, known_tabs AS knownTabs FROM tab_preferences WHERE ${byUser}`,
    uuid,
  );

  const sections = await rows(
    `SELECT section_id AS sectionId, label, is_open AS isOpen FROM sections WHERE ${byUser} AND deleted_at IS NULL ORDER BY section_id`,
    uuid,
  );
  const movements = await rows(
    `SELECT m.movement_id AS movementId, m.section_id AS sectionId, m.label
     FROM movements m JOIN sections s ON s.section_id = m.section_id WHERE s.${byUser} AND s.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY m.movement_id`,
    uuid,
  );
  const variations = await rows(
    `SELECT v.variation_id AS variationId, v.movement_id AS movementId, v.label, v.weight, v.reps, v.date, v.notes, v.measure_type AS measureType,
            v.record_duration_s AS recordDurationS, v.record_distance_m AS recordDistanceM
     FROM variations v JOIN movements m ON m.movement_id = v.movement_id
     JOIN sections s ON s.section_id = m.section_id WHERE s.${byUser} AND s.deleted_at IS NULL AND m.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY v.variation_id`,
    uuid,
  );
  const resets = await rows(
    `SELECT r.variation_id AS variationId, r.reset_at AS resetAt, r.reason
     FROM variation_record_resets r JOIN variations v ON v.variation_id = r.variation_id
     JOIN movements m ON m.movement_id = v.movement_id
     JOIN sections s ON s.section_id = m.section_id
     WHERE s.${byUser} AND s.deleted_at IS NULL AND m.deleted_at IS NULL AND v.deleted_at IS NULL ORDER BY r.reset_id`,
    uuid,
  );
  const activeHistory = activePoint('h');
  const history = await rows(
    `SELECT h.variation_id AS variationId, h.history_id AS historyId, h.weight, h.reps, h.duration_s AS durationS,
            h.distance_m AS distanceM, h.measure_type AS measureType, h.note, h.was_pr AS wasPr, h.date,
            h.workout_id AS workoutId, h.workout_exercise_id AS workoutExerciseId
     FROM variation_history h JOIN variations v ON v.variation_id = h.variation_id
     JOIN movements m ON m.movement_id = v.movement_id
     JOIN sections s ON s.section_id = m.section_id ${activeHistory.joins}
     WHERE s.${byUser} AND s.deleted_at IS NULL AND m.deleted_at IS NULL AND v.deleted_at IS NULL AND ${activeHistory.where} ORDER BY h.history_id`,
    uuid,
  );
  const historyByVariation = new Map<number, RowDataPacket[]>();
  const resetsByVariation = new Map<number, RowDataPacket[]>();
  for (const { variationId, ...entry } of resets) {
    if (!resetsByVariation.has(variationId)) resetsByVariation.set(variationId, []);
    resetsByVariation.get(variationId)!.push(entry as RowDataPacket);
  }
  for (const { variationId, ...entry } of history) {
    if (!historyByVariation.has(variationId)) historyByVariation.set(variationId, []);
    historyByVariation.get(variationId)!.push(entry as RowDataPacket);
  }
  const variationsByMovement = new Map<number, unknown[]>();
  for (const { movementId, ...v } of variations) {
    if (!variationsByMovement.has(movementId)) variationsByMovement.set(movementId, []);
    variationsByMovement.get(movementId)!.push({ ...v, history: historyByVariation.get(v.variationId) ?? [], resets: resetsByVariation.get(v.variationId) ?? [] });
  }
  const movementsBySection = new Map<number, unknown[]>();
  for (const { sectionId, ...m } of movements) {
    if (!movementsBySection.has(sectionId)) movementsBySection.set(sectionId, []);
    movementsBySection.get(sectionId)!.push({ ...m, variations: variationsByMovement.get(m.movementId) ?? [] });
  }
  const workouts = sections.map(({ sectionId, ...s }) => ({ ...s, movements: movementsBySection.get(sectionId) ?? [] }));

  const splits = await rows(
    `SELECT split_id AS splitId, label, position FROM splits WHERE ${byUser} AND deleted_at IS NULL ORDER BY position, split_id`,
    uuid,
  );
  const workoutSessions = await rows(
    `SELECT workout_id AS workoutId, split_id AS splitId, split_label AS splitLabel, started_at AS startedAt,
            ended_at AS endedAt, logged_past AS loggedPast, note
     FROM workouts WHERE ${byUser} AND deleted_at IS NULL ORDER BY workout_id`,
    uuid,
  );
  const workoutExercises = await rows(
    `SELECT we.workout_exercise_id AS workoutExerciseId, we.workout_id AS workoutId, we.variation_id AS variationId,
            we.section_label AS sectionLabel, we.movement_label AS movementLabel, we.variation_label AS variationLabel,
            we.measure_type AS measureType, we.position
     FROM workout_exercises we JOIN workouts w ON w.workout_id = we.workout_id
     WHERE w.${byUser} AND w.deleted_at IS NULL AND we.deleted_at IS NULL ORDER BY we.workout_exercise_id`,
    uuid,
  );
  // Sets of a deleted variation no longer appear under the tree; they are listed here with their workout.
  const detachedSets = await rows(
    `SELECT h.history_id AS historyId, h.workout_id AS workoutId, h.workout_exercise_id AS workoutExerciseId,
            h.weight, h.reps, h.duration_s AS durationS, h.distance_m AS distanceM, h.measure_type AS measureType,
            h.note, h.was_pr AS wasPr, h.date
     FROM variation_history h JOIN workouts w ON w.workout_id = h.workout_id
     JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
     WHERE h.variation_id IS NULL AND w.${byUser} AND w.deleted_at IS NULL AND we.deleted_at IS NULL AND h.deleted_at IS NULL
     ORDER BY h.history_id`,
    uuid,
  );

  const bodyWeight = await rows(`SELECT weight, date FROM body_weight WHERE ${byUser} ORDER BY date, id`, uuid);

  const entries = await rows(
    `SELECT id, DATE_FORMAT(date, '%Y-%m-%d') AS date, logged_at AS loggedAt, meal, name, source, calories,
            protein_g AS proteinG, carbs_g AS carbsG, fat_g AS fatG, fiber_g AS fiberG, sugar_g AS sugarG,
            sodium_mg AS sodiumMg, barcode, from_custom_food_id AS fromCustomFoodId
     FROM food_entries WHERE ${byUser} AND deleted_at IS NULL ORDER BY date, id`,
    uuid,
  );
  const ingredientColumns = `i.name, i.grams, i.source, i.source_ref AS sourceRef, i.calories,
            i.protein_g AS proteinG, i.carbs_g AS carbsG, i.fat_g AS fatG, i.fiber_g AS fiberG,
            i.sugar_g AS sugarG, i.sodium_mg AS sodiumMg, i.serving_qty AS servingQty,
            i.serving_label AS servingLabel`;
  const entryIngredients = await rows(
    `SELECT i.entry_id AS parentId, ${ingredientColumns}
     FROM food_entry_ingredients i JOIN food_entries e ON e.id = i.entry_id WHERE e.${byUser} AND e.deleted_at IS NULL ORDER BY i.id`,
    uuid,
  );
  const foods = await rows(
    `SELECT id, kind, status, name, notes, total_grams AS totalGrams, calories, protein_g AS proteinG,
            carbs_g AS carbsG, fat_g AS fatG, fiber_g AS fiberG, sugar_g AS sugarG, sodium_mg AS sodiumMg,
            created_at AS createdAt, updated_at AS updatedAt
     FROM custom_foods WHERE ${byUser} AND deleted_at IS NULL ORDER BY id`,
    uuid,
  );
  const foodIngredients = await rows(
    `SELECT i.custom_food_id AS parentId, ${ingredientColumns}
     FROM custom_food_ingredients i JOIN custom_foods f ON f.id = i.custom_food_id WHERE f.${byUser} AND f.deleted_at IS NULL ORDER BY i.id`,
    uuid,
  );
  const servings = await rows(
    `SELECT s.custom_food_id AS parentId, s.label, s.def_type AS defType, s.def_value AS defValue, s.grams,
            s.sort_order AS sortOrder
     FROM custom_food_servings s JOIN custom_foods f ON f.id = s.custom_food_id WHERE f.${byUser} AND f.deleted_at IS NULL ORDER BY s.sort_order, s.id`,
    uuid,
  );
  const [goals] = await rows(
    `SELECT calories, protein_g AS proteinG, carbs_g AS carbsG, fat_g AS fatG, fiber_g AS fiberG,
            sugar_g AS sugarG, sodium_mg AS sodiumMg
     FROM nutrition_goals WHERE ${byUser}`,
    uuid,
  );
  const pins = await rows(
    `SELECT name, ingredients, pinned_meal AS pinnedMeal, last_meal AS lastMeal, position, created_at AS createdAt
     FROM food_pins WHERE ${byUser} AND deleted_at IS NULL ORDER BY position, id`,
    uuid,
  );
  const pinDismissals = await rows(`SELECT name FROM food_pin_dismissals WHERE ${byUser} ORDER BY name`, uuid);

  const habits = await rows(
    `SELECT name, ordering, ignore_empty_days AS ignoreEmptyDays, created_at AS createdAt
     FROM habits WHERE ${byUser} ORDER BY ordering, id`,
    uuid,
  );
  const habitTallies = await rows(
    `SELECT habit_name AS habitName, DATE_FORMAT(date, '%Y-%m-%d') AS date, count,
            range_start AS rangeStart, range_end AS rangeEnd
     FROM habit_tallies WHERE ${byUser} ORDER BY date, id`,
    uuid,
  );

  const conversations = await rows(
    `SELECT id, title, archived_at AS archivedAt, created_at AS createdAt, updated_at AS updatedAt
     FROM conversations WHERE ${byUser} ORDER BY id`,
    uuid,
  );
  const messages = await rows(
    `SELECT conversation_id AS conversationId, DATE_FORMAT(date, '%Y-%m-%d') AS date, message_id AS messageId,
            role, parts, interrupted, created_at AS createdAt
     FROM chat_messages WHERE ${byUser} ORDER BY id`,
    uuid,
  );
  const resolutions = await rows(
    `SELECT conversation_id AS conversationId, tool_call_id AS toolCallId, kind, status,
            display_name AS displayName, result, created_at AS createdAt
     FROM proposal_resolutions WHERE ${byUser} ORDER BY id`,
    uuid,
  );

  const feedback = await rows(
    `SELECT id, category, tool, message, issue_number AS issueNumber, created_at AS createdAt
     FROM feedback WHERE ${byUser} ORDER BY id`,
    uuid,
  );
  const attachments = await rows(
    `SELECT a.feedback_id AS feedbackId, a.mime_type AS mimeType, a.created_at AS createdAt
     FROM feedback_attachments a JOIN feedback f ON f.id = a.feedback_id WHERE f.${byUser} ORDER BY a.id`,
    uuid,
  );
  const apiKeys = await rows(
    `SELECT label, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_keys WHERE ${byUser} ORDER BY id`,
    uuid,
  );

  const groupBy = (items: RowDataPacket[], key: string) => {
    const map = new Map<unknown, RowDataPacket[]>();
    for (const item of items) {
      const { [key]: k, ...rest } = item;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(rest as RowDataPacket);
    }
    return map;
  };
  const ingredientsByEntry = groupBy(entryIngredients, 'parentId');
  const ingredientsByFood = groupBy(foodIngredients, 'parentId');
  const servingsByFood = groupBy(servings, 'parentId');
  const messagesByConversation = groupBy(messages.map((m) => ({ ...m, parts: parseJson(m.parts) })), 'conversationId');
  const resolutionsByConversation = groupBy(resolutions.map((r) => ({ ...r, result: parseJson(r.result) })), 'conversationId');
  const attachmentsByFeedback = groupBy(attachments, 'feedbackId');

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    account: {
      email: user?.email ?? null,
      createdAt: user?.createdAt ?? null,
      inviteCode: user?.inviteCode ? formatInviteCode(user.inviteCode) : null,
      settings: {
        timeZone: user?.timeZone ?? null,
        bodyWeightUnit: user?.bodyWeightUnit,
        liftUnit: user?.liftUnit,
        heightCm: user?.heightCm ?? null,
        gender: user?.gender ?? null,
        birthYear: user?.birthYear ?? null,
        agentInstructions: user?.agentInstructions ?? null,
        uncDiningEnabled: Boolean(user?.uncDiningEnabled),
        tabPreferences: tabs ? { enabledTabs: tabs.enabledTabs, knownTabs: tabs.knownTabs } : null,
      },
    },
    workouts,
    workoutLog: { splits, workouts: workoutSessions, workoutExercises, detachedSets },
    bodyWeight,
    nutrition: {
      goals: goals ?? null,
      pins: pins.map((p) => ({ ...p, ingredients: parseJson(p.ingredients) })),
      dismissedPinSuggestions: pinDismissals.map((d) => d.name),
      entries: entries.map(({ id, ...e }) => ({ ...e, ingredients: ingredientsByEntry.get(id) ?? [] })),
      customFoods: foods.map(({ id, ...f }) => ({
        ...f,
        ingredients: ingredientsByFood.get(id) ?? [],
        servings: servingsByFood.get(id) ?? [],
      })),
    },
    habits: { habits, tallies: habitTallies },
    conversations: conversations.map(({ id, ...c }) => ({
      ...c,
      messages: messagesByConversation.get(id) ?? [],
      proposalResolutions: resolutionsByConversation.get(id) ?? [],
    })),
    feedback: feedback.map(({ id, ...f }) => ({ ...f, attachments: attachmentsByFeedback.get(id) ?? [] })),
    apiKeys,
  };
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
