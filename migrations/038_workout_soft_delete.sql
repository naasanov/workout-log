-- Deleting a muscle group, exercise or variation sets deleted_at instead of removing the row, so it can be
-- restored with its id, position and history. Children keep their own deleted_at NULL and are hidden by
-- their deleted parent; scripts/maintenance.js hard-deletes rows deleted over 30 days ago.
ALTER TABLE sections ADD COLUMN deleted_at DATETIME NULL, ADD INDEX idx_sections_user_deleted (user_uuid, deleted_at, position);
ALTER TABLE movements ADD COLUMN deleted_at DATETIME NULL, ADD INDEX idx_movements_section_deleted (section_id, deleted_at, position);
ALTER TABLE variations ADD COLUMN deleted_at DATETIME NULL, ADD INDEX idx_variations_movement_deleted (movement_id, deleted_at, position);
