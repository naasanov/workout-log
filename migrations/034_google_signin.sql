-- Sign in with Google (task 2.1c). Google-only users have no password. Existing accounts are
-- grandfathered as email-verified: adding the column with a DEFAULT NOW() backfills every row,
-- then the default is reset to NULL so later email signups start unverified. One change per ALTER so a
-- re-run hits a single tolerated duplicate-column error (the later statements are idempotent).
ALTER TABLE users MODIFY COLUMN password VARCHAR(60) NULL;

ALTER TABLE users
  ADD COLUMN google_sub VARCHAR(255) NULL,
  ADD UNIQUE KEY uq_users_google_sub (google_sub);

ALTER TABLE users ADD COLUMN email_verified_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE users ALTER COLUMN email_verified_at SET DEFAULT NULL;

-- Set when the user re-confirms through Google; account deletion for Google-only users needs it fresh.
ALTER TABLE sessions ADD COLUMN reauthenticated_at DATETIME NULL;

-- A verified Google identity waiting for an invite code (new users on an invite-only app).
-- Keyed by the SHA-256 of an opaque token held in an httpOnly cookie, like sessions.
CREATE TABLE IF NOT EXISTS pending_google_signups (
  token_hash CHAR(64)     NOT NULL PRIMARY KEY,
  google_sub VARCHAR(255) NOT NULL,
  email      VARCHAR(254) NOT NULL,
  name       VARCHAR(255) NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME     NOT NULL,
  KEY idx_pending_google_expires (expires_at)
);
