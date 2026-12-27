-- Elo + subscriber history (Cloudflare D1).
-- Every hour the Worker cron snapshots each channel's subscriber count here.
-- Used by the Elo page (strict zero-sum mode) and the hourly/daily sub gain
-- pages.

CREATE TABLE IF NOT EXISTS sub_history (
  channel_id TEXT NOT NULL,
  snapped_at TEXT NOT NULL,      -- ISO hour bucket, e.g. 2026-12-27T13:00:00.000Z
  subscribers REAL NOT NULL DEFAULT 0,
  name TEXT,
  image TEXT,
  PRIMARY KEY (channel_id, snapped_at)
);

CREATE INDEX IF NOT EXISTS idx_sub_history_time ON sub_history(snapped_at);

CREATE TABLE IF NOT EXISTS sub_history_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
