-- When the user finished or skipped first-run setup; NULL means it still has to be shown.
-- Accounts that exist when the column is added count as done, and new ones start at NULL.
ALTER TABLE users ADD COLUMN setup_done_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE users MODIFY COLUMN setup_done_at DATETIME NULL DEFAULT NULL;
