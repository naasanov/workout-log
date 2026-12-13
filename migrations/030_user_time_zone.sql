-- Per-user IANA time zone (e.g. America/New_York). NULL means UTC behavior.
ALTER TABLE users ADD COLUMN time_zone VARCHAR(64) NULL;
