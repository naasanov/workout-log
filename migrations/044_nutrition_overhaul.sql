-- Nutrition overhaul. Every change is additive: staging runs master's code on this database,
-- and master's statements list their columns. migrate.js tolerates 1050 and 1060 on re-runs.
ALTER TABLE food_entries ADD COLUMN deleted_at DATETIME NULL;
ALTER TABLE custom_foods ADD COLUMN deleted_at DATETIME NULL;
ALTER TABLE custom_foods ADD COLUMN batch_grams FLOAT NULL;
ALTER TABLE custom_foods ADD COLUMN needs_check JSON NULL;
-- A portion built on another keeps its link here; def_type and def_value stay resolved to grams or a fraction.
ALTER TABLE custom_food_servings ADD COLUMN base_label VARCHAR(64) NULL;
ALTER TABLE custom_food_servings ADD COLUMN base_qty FLOAT NULL;
ALTER TABLE nutrition_goals ADD COLUMN sugar_g FLOAT NULL;
ALTER TABLE nutrition_goals ADD COLUMN sodium_mg FLOAT NULL;
ALTER TABLE users ADD COLUMN height_cm FLOAT NULL;
ALTER TABLE users ADD COLUMN gender ENUM('male','female','other') NULL;
ALTER TABLE users ADD COLUMN birth_year SMALLINT NULL;

CREATE TABLE IF NOT EXISTS food_pins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_uuid BINARY(16) NOT NULL,
  name VARCHAR(255) NOT NULL,
  source VARCHAR(16) NOT NULL,
  barcode VARCHAR(32) NULL,
  from_custom_food_id INT NULL,
  ingredients JSON NOT NULL,
  calories FLOAT NOT NULL DEFAULT 0,
  protein_g FLOAT NOT NULL DEFAULT 0,
  carbs_g FLOAT NOT NULL DEFAULT 0,
  fat_g FLOAT NOT NULL DEFAULT 0,
  fiber_g FLOAT NULL,
  sugar_g FLOAT NULL,
  sodium_mg FLOAT NULL,
  position INT NOT NULL DEFAULT 0,
  pinned_meal ENUM('breakfast','lunch','dinner','snack') NOT NULL,
  last_meal ENUM('breakfast','lunch','dinner','snack') NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_user (user_uuid)
);

CREATE TABLE IF NOT EXISTS food_pin_dismissals (
  user_uuid BINARY(16) NOT NULL,
  name VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_uuid, name)
);
