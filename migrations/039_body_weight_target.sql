-- Target weight (task 3.1), stored in pounds on the user. target_start_weight is the latest weigh-in
-- when the target was set (NULL if none) and fixes the goal's direction; target_celebrated_at is when
-- the one-time "Goal reached" celebration was acknowledged, cleared whenever a new target is set.
ALTER TABLE users ADD COLUMN target_weight DOUBLE NULL;
ALTER TABLE users ADD COLUMN target_start_weight DOUBLE NULL;
ALTER TABLE users ADD COLUMN target_set_at DATETIME NULL;
ALTER TABLE users ADD COLUMN target_celebrated_at DATETIME NULL;
