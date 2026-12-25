-- Admin-set livestream duration for Daily FYSC periods.
-- stream_duration_hours: how long the stream should run once started.
-- stream_ends_at: computed end timestamp (stream_started_at + duration).
ALTER TABLE periods ADD COLUMN stream_duration_hours REAL;
ALTER TABLE periods ADD COLUMN stream_ends_at TEXT;
