-- Daily FYSC storage (Cloudflare D1).
-- A "period" is one competition window; only YouTube channels participate and
-- there are no nations or weather in Daily FYSC.

CREATE TABLE IF NOT EXISTS periods (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | active | ended
  created_at TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  ended_at TEXT,
  stream_started_at TEXT,
  stream_url TEXT,
  stream_duration_hours REAL,
  stream_ends_at TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS period_entries (
  period_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  user_id TEXT,
  name TEXT,
  image TEXT,
  subscribers REAL NOT NULL DEFAULT 0,
  growth REAL NOT NULL DEFAULT 0,
  ytgrowth REAL NOT NULL DEFAULT 0,
  tempsub REAL NOT NULL DEFAULT 0,
  ytofflineduration INTEGER NOT NULL DEFAULT 0,
  offlineduration INTEGER NOT NULL DEFAULT 0,
  video INTEGER NOT NULL DEFAULT 0,
  short INTEGER NOT NULL DEFAULT 0,
  last_post_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (period_id, channel_id),
  FOREIGN KEY (period_id) REFERENCES periods(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_period_entries_period ON period_entries(period_id);

-- Tiny key/value settings store, e.g. the cron host schedule.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
