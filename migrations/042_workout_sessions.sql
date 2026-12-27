-- Workout sessions: splits, workouts, their exercises and sets. A set is a variation_history row with a
-- workout; one without is a manual point. variations.weight/reps/date and record_* cache the record,
-- which services/workouts/records.ts recomputes from the points.

CREATE TABLE IF NOT EXISTS splits (
  split_id INT AUTO_INCREMENT PRIMARY KEY,
  user_uuid BINARY(16) NOT NULL,
  label VARCHAR(150) NOT NULL,
  position INT NOT NULL DEFAULT 0,
  deleted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_splits_user_deleted (user_uuid, deleted_at, position),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE
);

-- running_user_uuid is the owner while the workout is running (not ended, not deleted) and NULL
-- otherwise; its UNIQUE index allows one running workout per user. It is VIRTUAL, not STORED, because
-- MySQL forbids a cascading foreign key on a base column of a stored generated column.
CREATE TABLE IF NOT EXISTS workouts (
  workout_id INT AUTO_INCREMENT PRIMARY KEY,
  user_uuid BINARY(16) NOT NULL,
  split_id INT NULL,
  split_label VARCHAR(150) NULL,
  started_at DATETIME NOT NULL,
  ended_at DATETIME NULL,
  logged_past TINYINT(1) NOT NULL DEFAULT 0,
  note TEXT NULL,
  auto_finished_at DATETIME NULL,
  auto_finish_dismissed TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  running_user_uuid BINARY(16) GENERATED ALWAYS AS (IF(ended_at IS NULL AND deleted_at IS NULL, user_uuid, NULL)) VIRTUAL,
  UNIQUE INDEX uq_workouts_one_running (running_user_uuid),
  INDEX idx_workouts_user_started (user_uuid, deleted_at, started_at),
  INDEX idx_workouts_split (split_id),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE,
  FOREIGN KEY (split_id) REFERENCES splits(split_id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS workout_exercises (
  workout_exercise_id INT AUTO_INCREMENT PRIMARY KEY,
  workout_id INT NOT NULL,
  variation_id INT NULL,
  section_label VARCHAR(150) NULL,
  movement_label VARCHAR(150) NULL,
  variation_label VARCHAR(150) NULL,
  measure_type ENUM('weight_reps','bodyweight_reps','time','distance') NOT NULL DEFAULT 'weight_reps',
  position INT NOT NULL DEFAULT 0,
  deleted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_workout_exercises_workout (workout_id, deleted_at, position),
  INDEX idx_workout_exercises_variation (variation_id),
  FOREIGN KEY (workout_id) REFERENCES workouts(workout_id) ON DELETE CASCADE,
  FOREIGN KEY (variation_id) REFERENCES variations(variation_id) ON DELETE SET NULL
);

ALTER TABLE variations
  MODIFY COLUMN reps DOUBLE NOT NULL DEFAULT 0,
  ADD COLUMN measure_type ENUM('weight_reps','bodyweight_reps','time','distance') NOT NULL DEFAULT 'weight_reps',
  ADD COLUMN record_duration_s DOUBLE NULL,
  ADD COLUMN record_distance_m DOUBLE NULL,
  ADD COLUMN record_history_id INT NULL;

-- Sets outlive a hard-deleted variation (variation_id becomes NULL and the workout exercise keeps the names).
ALTER TABLE variation_history DROP FOREIGN KEY variation_history_ibfk_1;

ALTER TABLE variation_history
  MODIFY COLUMN variation_id INT NULL,
  MODIFY COLUMN reps DOUBLE NULL,
  ADD COLUMN workout_id INT NULL,
  ADD COLUMN workout_exercise_id INT NULL,
  ADD COLUMN measure_type ENUM('weight_reps','bodyweight_reps','time','distance') NOT NULL DEFAULT 'weight_reps',
  ADD COLUMN duration_s DOUBLE NULL,
  ADD COLUMN distance_m DOUBLE NULL,
  ADD COLUMN note TEXT NULL,
  ADD COLUMN position INT NOT NULL DEFAULT 0,
  ADD COLUMN was_pr TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN deleted_at DATETIME NULL,
  ADD COLUMN created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD INDEX idx_vh_variation_deleted_date (variation_id, deleted_at, date),
  ADD INDEX idx_vh_exercise_position (workout_exercise_id, position),
  ADD INDEX idx_vh_workout (workout_id),
  ADD CONSTRAINT fk_vh_variation FOREIGN KEY (variation_id) REFERENCES variations(variation_id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_vh_workout FOREIGN KEY (workout_id) REFERENCES workouts(workout_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_vh_workout_exercise FOREIGN KEY (workout_exercise_id) REFERENCES workout_exercises(workout_exercise_id) ON DELETE CASCADE;

UPDATE variation_history SET created_at = date;

-- Backfill: every variation whose current numbers are not already a history point gets a manual point
-- dated variations.date, so the computed record never drops below what users see today. Variations
-- with no weight, or the 0 x 0 placeholder, have no record to preserve.
INSERT INTO variation_history (variation_id, weight, reps, date, created_at)
SELECT v.variation_id, v.weight, v.reps, v.date, v.date FROM variations v
WHERE v.weight IS NOT NULL AND NOT (v.weight = 0 AND v.reps = 0)
  AND NOT EXISTS (
    SELECT 1 FROM variation_history h
    WHERE h.variation_id = v.variation_id AND h.weight = v.weight AND COALESCE(h.reps, 0) = v.reps
  );

-- PR flags for weight x reps points (every existing point is that type): a point is a PR when it
-- strictly beats every earlier point of its variation, and the first point is only the baseline.
-- The LIMIT keeps the derived table materialized, which MySQL needs to update the table it reads.
UPDATE variation_history h
JOIN (
  SELECT r.history_id FROM variation_history r
  WHERE r.variation_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM variation_history e
      WHERE e.variation_id = r.variation_id AND (e.date < r.date OR (e.date = r.date AND e.history_id < r.history_id))
    )
    AND NOT EXISTS (
      SELECT 1 FROM variation_history e
      WHERE e.variation_id = r.variation_id AND (e.date < r.date OR (e.date = r.date AND e.history_id < r.history_id))
        AND (COALESCE(e.weight, 0) > COALESCE(r.weight, 0)
             OR (COALESCE(e.weight, 0) = COALESCE(r.weight, 0) AND COALESCE(e.reps, 0) >= COALESCE(r.reps, 0)))
    )
  ORDER BY r.history_id
  LIMIT 2147483647
) pr ON pr.history_id = h.history_id
SET h.was_pr = 1;

-- Recompute the cached record: the best point (more weight, then more reps; the earliest of equal points).
UPDATE variations v
JOIN (
  SELECT variation_id, history_id, weight, reps, date,
    ROW_NUMBER() OVER (
      PARTITION BY variation_id
      ORDER BY COALESCE(weight, 0) DESC, COALESCE(reps, 0) DESC, date ASC, history_id ASC
    ) AS rn
  FROM variation_history
  WHERE variation_id IS NOT NULL
) b ON b.variation_id = v.variation_id AND b.rn = 1
SET v.weight = b.weight, v.reps = COALESCE(b.reps, 0), v.date = b.date, v.record_history_id = b.history_id;
