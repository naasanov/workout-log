-- Names of muscle groups, exercises and variations may be up to 150 characters (was 50), and each
-- level carries a display position: sections per user, movements per section, variations per movement.
ALTER TABLE sections MODIFY COLUMN label VARCHAR(150) NOT NULL;
ALTER TABLE movements MODIFY COLUMN label VARCHAR(150) NOT NULL;
ALTER TABLE variations MODIFY COLUMN label VARCHAR(150) NOT NULL DEFAULT '';
ALTER TABLE sections ADD COLUMN position INT NOT NULL DEFAULT 0;
ALTER TABLE movements ADD COLUMN position INT NOT NULL DEFAULT 0;
ALTER TABLE variations ADD COLUMN position INT NOT NULL DEFAULT 0;
-- Backfill keeps the current display order (id order); ordering by the existing position first makes a re-run harmless.
UPDATE sections s JOIN (
  SELECT section_id, ROW_NUMBER() OVER (PARTITION BY user_uuid ORDER BY position, section_id) - 1 AS pos FROM sections
) r ON r.section_id = s.section_id SET s.position = r.pos;
UPDATE movements m JOIN (
  SELECT movement_id, ROW_NUMBER() OVER (PARTITION BY section_id ORDER BY position, movement_id) - 1 AS pos FROM movements
) r ON r.movement_id = m.movement_id SET m.position = r.pos;
UPDATE variations v JOIN (
  SELECT variation_id, ROW_NUMBER() OVER (PARTITION BY movement_id ORDER BY position, variation_id) - 1 AS pos FROM variations
) r ON r.variation_id = v.variation_id SET v.position = r.pos;
