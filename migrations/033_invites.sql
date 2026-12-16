-- Invite-only sign-up (task 2.1b). Each user owns one 8-character invite code (stored bare, uppercase).
-- invited_by records whose code a user signed up with; it goes NULL if the inviter deletes their account.
-- Each ALTER is a single statement so a re-run hits one tolerated duplicate-column error.
ALTER TABLE users ADD COLUMN created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE users
  ADD COLUMN invite_code CHAR(8) NULL,
  ADD UNIQUE KEY uq_users_invite_code (invite_code);

ALTER TABLE users
  ADD COLUMN invited_by BINARY(16) NULL,
  ADD CONSTRAINT fk_users_invited_by FOREIGN KEY (invited_by) REFERENCES users(user_uuid) ON DELETE SET NULL;

-- Random backfill from the unambiguous alphabet (no 0, O, 1, I, L); a no-op once every row has a code.
UPDATE users SET invite_code = CONCAT(
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1),
  SUBSTRING('23456789ABCDEFGHJKMNPQRSTUVWXYZ', FLOOR(1 + RAND() * 31), 1)
) WHERE invite_code IS NULL;

-- invite_code stays NULL-able while pre-overhaul staging code shares this database and inserts users
-- without one; those users get a code on first load. Cutover (8.1) makes it NOT NULL.

-- Deleting an account anonymizes its AI usage rows (user_uuid NULL) so past cost totals stay correct.
ALTER TABLE ai_usage MODIFY COLUMN user_uuid BINARY(16) NULL;
