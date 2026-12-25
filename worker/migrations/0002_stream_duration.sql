-- Admin-set livestream duration for Daily FYSC periods.
--
-- 0001_daily_fysc.sql already creates these columns for a fresh database. This
-- migration only matters for a database created before the stream-duration
-- change was added. The Worker's ensureSchema() also adds them on first use, so
-- this migration is optional; apply it only on an older database, and ignore a
-- "duplicate column name" error if the columns already exist.
ALTER TABLE periods ADD COLUMN stream_duration_hours REAL;
ALTER TABLE periods ADD COLUMN stream_ends_at TEXT;
