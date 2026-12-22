-- Admin usage dashboard (task 6.1/6.3). ai_usage.feature tags each AI request with where it came from
-- (chat:<screen>, quick_add, shortcut_food, label_scan, chat_title); NULL on rows recorded before tagging.
-- users.exclude_from_stats keeps a user's spend and activity out of per-user averages and tool usage.
-- Each ALTER is a single statement so a re-run hits one tolerated duplicate-column error.
ALTER TABLE ai_usage ADD COLUMN feature VARCHAR(32) NULL;

ALTER TABLE users ADD COLUMN exclude_from_stats BOOLEAN NOT NULL DEFAULT FALSE;
