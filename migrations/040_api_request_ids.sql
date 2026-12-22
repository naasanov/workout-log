-- Public API (task 5.3). api_request_ids remembers each write request ID per user so a repeat returns
-- the stored response without writing again; the maintenance job purges old rows. api_keys.scope limits
-- a key to one Shortcut template (NULL is full access), at most one key per user and scope. conversations.source
-- marks chats a Shortcut started so Chat History can tell them apart.
CREATE TABLE IF NOT EXISTS api_request_ids (
  user_uuid     BINARY(16)    NOT NULL,
  request_id    VARCHAR(128)  NOT NULL,
  method        VARCHAR(10)   NOT NULL,
  path          VARCHAR(255)  NOT NULL,
  state         ENUM('pending', 'done') NOT NULL DEFAULT 'pending',
  status_code   SMALLINT      NULL,
  response_body MEDIUMTEXT    NULL,
  created_at    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_uuid, request_id),
  KEY idx_api_request_ids_created (created_at),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE
);

ALTER TABLE api_keys
  ADD COLUMN scope VARCHAR(20) NULL AFTER label,
  ADD UNIQUE KEY uniq_api_keys_user_scope (user_uuid, scope);

ALTER TABLE conversations
  ADD COLUMN source ENUM('chat', 'shortcut') NOT NULL DEFAULT 'chat';
