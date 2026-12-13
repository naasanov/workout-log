-- Per-user display units (storage stays pounds) and DOUBLE weight columns so kg round trips keep precision.
ALTER TABLE users ADD COLUMN body_weight_unit ENUM('lb','kg') NOT NULL DEFAULT 'lb';
ALTER TABLE users ADD COLUMN lift_unit ENUM('lb','kg') NOT NULL DEFAULT 'lb';
ALTER TABLE body_weight MODIFY COLUMN weight DOUBLE NOT NULL;
ALTER TABLE variations MODIFY COLUMN weight DOUBLE NULL;
ALTER TABLE variation_history MODIFY COLUMN weight DOUBLE NULL;
-- Widened FLOAT values carry binary noise (182.4 reads 182.399993896484); settle them to 3 decimals.
UPDATE body_weight SET weight = ROUND(weight, 3);
UPDATE variations SET weight = ROUND(weight, 3) WHERE weight IS NOT NULL;
UPDATE variation_history SET weight = ROUND(weight, 3) WHERE weight IS NOT NULL;
