-- Revocable login sessions (task 2.1). Only the SHA-256 of the opaque cookie token is stored.
-- previous_token_hash keeps the token from before the last rotation valid for a short grace window.
CREATE TABLE IF NOT EXISTS sessions (
  id                  BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_uuid           BINARY(16)  NOT NULL,
  token_hash          CHAR(64)    NOT NULL,
  previous_token_hash CHAR(64)    NULL,
  rotated_at          DATETIME    NULL,
  created_at          DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at        DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at          DATETIME    NOT NULL,
  user_agent          VARCHAR(255) NULL,
  UNIQUE KEY uq_sessions_token_hash (token_hash),
  KEY idx_sessions_previous_token_hash (previous_token_hash),
  KEY idx_sessions_user (user_uuid),
  KEY idx_sessions_expires (expires_at),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE
);
