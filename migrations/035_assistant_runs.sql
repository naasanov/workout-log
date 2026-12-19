-- Assistant runs (task 4.0): one server-owned run per assistant turn, detached from the HTTP request,
-- with per-step timing rows. instance_id names the process that owns a running row, and heartbeat_at
-- lets a later boot or the maintenance job fail runs whose process died.
CREATE TABLE IF NOT EXISTS assistant_runs (
  id                        BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_uuid                 BINARY(16)   NOT NULL,
  conversation_id           INT          NOT NULL,
  kind                      ENUM('chat', 'quick_add', 'shortcut') NOT NULL DEFAULT 'chat',
  status                    ENUM('running', 'completed', 'cancelled', 'failed') NOT NULL DEFAULT 'running',
  error                     TEXT         NULL,
  model                     VARCHAR(100) NOT NULL,
  effort                    VARCHAR(20)  NULL,
  instance_id               CHAR(16)     NOT NULL,
  started_at                DATETIME(3)  NOT NULL,
  first_token_ms            INT          NULL,
  finished_at               DATETIME(3)  NULL,
  total_ms                  INT          NULL,
  heartbeat_at              DATETIME(3)  NOT NULL,
  assistant_message_row_id  INT          NULL,
  KEY idx_assistant_runs_conversation_status (conversation_id, status),
  KEY idx_assistant_runs_status_heartbeat (status, heartbeat_at),
  KEY idx_assistant_runs_user (user_uuid),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS assistant_run_steps (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id         BIGINT       NOT NULL,
  seq            INT          NOT NULL,
  kind           ENUM('model', 'tool') NOT NULL,
  tool_name      VARCHAR(100) NULL,
  started_at     DATETIME(3)  NOT NULL,
  duration_ms    INT          NOT NULL,
  input_tokens   INT          NULL,
  output_tokens  INT          NULL,
  ok             TINYINT      NOT NULL DEFAULT 1,
  error          TEXT         NULL,
  KEY idx_assistant_run_steps_run (run_id, seq),
  FOREIGN KEY (run_id) REFERENCES assistant_runs(id) ON DELETE CASCADE
);
