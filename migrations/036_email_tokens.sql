-- Single-use email links (task 2.1): address verification and password reset. Only the SHA-256
-- of the emailed token is stored. A new token of a kind replaces the user's older ones, and
-- used_at keeps a consumed row until it expires so a repeat click can be told apart from garbage.
CREATE TABLE IF NOT EXISTS email_tokens (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_uuid  BINARY(16)  NOT NULL,
  kind       VARCHAR(16) NOT NULL,
  token_hash CHAR(64)    NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME    NOT NULL,
  used_at    DATETIME    NULL,
  UNIQUE KEY uq_email_tokens_hash (token_hash),
  KEY idx_email_tokens_user_kind (user_uuid, kind),
  KEY idx_email_tokens_expires (expires_at),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE
);
