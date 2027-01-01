-- Chat history: titles, soft delete, background quick adds, proposal statuses and notes, and the
-- What's New marker. Additive only: code that knows none of these keeps working on this schema.

ALTER TABLE conversations
  ADD COLUMN title_source ENUM('derived', 'auto', 'user', 'template') NOT NULL DEFAULT 'derived',
  ADD COLUMN deleted_at DATETIME NULL,
  ADD COLUMN deleted_was_active TINYINT(1) NOT NULL DEFAULT 0;

ALTER TABLE conversations
  MODIFY COLUMN source ENUM('chat', 'shortcut', 'quick_add') NOT NULL DEFAULT 'chat';

ALTER TABLE proposal_resolutions
  MODIFY COLUMN status ENUM('confirmed', 'denied', 'dismissed', 'replaced', 'expired') NOT NULL;

ALTER TABLE proposal_resolutions
  ADD COLUMN note VARCHAR(1000) NULL,
  ADD COLUMN note_pending TINYINT(1) NOT NULL DEFAULT 0;

-- What each background food run wrote, so one send can be listed and undone.
CREATE TABLE IF NOT EXISTS assistant_run_entries (
  run_id        BIGINT       NOT NULL,
  entry_id      INT          NOT NULL,
  tool_call_id  VARCHAR(64)  NOT NULL,
  removed_at    DATETIME     NULL,
  PRIMARY KEY (run_id, entry_id),
  FOREIGN KEY (run_id) REFERENCES assistant_runs(id) ON DELETE CASCADE
);

ALTER TABLE users ADD COLUMN whats_new_seen_at DATETIME NULL;

-- Set after the column exists so accounts created before it stay NULL and new ones start as seen.
ALTER TABLE users MODIFY COLUMN whats_new_seen_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP;
