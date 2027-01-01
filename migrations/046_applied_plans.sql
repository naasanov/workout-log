-- One row per applied proposal plan. The unique (user_uuid, plan_id) makes a plan apply at most once;
-- inverse holds the row changes Undo reverses. scripts/maintenance.js purges rows after 30 days.
CREATE TABLE IF NOT EXISTS applied_plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_uuid BINARY(16) NOT NULL,
  plan_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  conversation_id INT NULL,
  tool_call_id VARCHAR(128) NULL,
  operations JSON NOT NULL,
  results JSON NOT NULL,
  inverse JSON NOT NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_at DATETIME NULL,
  UNIQUE KEY uq_applied_plans_user_plan (user_uuid, plan_id),
  INDEX idx_applied_plans_applied_at (applied_at),
  FOREIGN KEY (user_uuid) REFERENCES users(user_uuid) ON DELETE CASCADE
);
