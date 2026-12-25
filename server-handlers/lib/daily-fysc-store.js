/**
 * Daily FYSC storage (Cloudflare D1).
 *
 * A period is a competition window. Only YouTube channels take part: there are
 * no nations and no weather multipliers. Each user sees only their own
 * subscriber count. The admin panel controls when a period is hosted (host
 * frequency: every day, every 3 days, or every 8 hours at the lowest) and can
 * start a livestream for the current period.
 */

const {
  offlineGrowthAt,
  currentUnixTime,
} = require("../../lib/offline-growth");

const MIN_YT_GROWTH = 1000;
const MAX_YT_GROWTH = 5000;
const ALLOWED_HOST_FREQUENCIES = ["daily", "3days", "8hours"];
const DEFAULT_HOST_FREQUENCY = "daily";
const DEFAULT_ADMIN_IDS = [];

function getDb(env) {
  const db = env?.DB || env?.DAILY_FYSC_DB || null;
  if (!db || typeof db.prepare !== "function") {
    const error = new Error(
      "Daily FYSC database binding (DB) is not configured",
    );
    error.statusCode = 500;
    throw error;
  }
  return db;
}

/**
 * Idempotent schema creation. Lets the tables be created on first use (e.g.
 * from a phone, with no `wrangler d1 migrations apply`) without a separate
 * migration step. Each statement is IF NOT EXISTS so it is safe to re-run.
 */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS periods (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled',
    created_at TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    ends_at TEXT,
    ended_at TEXT,
    stream_started_at TEXT,
    stream_url TEXT,
    stream_duration_hours REAL,
    stream_ends_at TEXT,
    notes TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS period_entries (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_period_entries_period ON period_entries(period_id)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

async function ensureSchema(env) {
  const db = getDb(env);
  if (typeof db.batch === "function") {
    await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of SCHEMA_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
  // Databases created before the stream-duration columns were added: add the
  // columns if they are missing (ALTER TABLE ADD COLUMN has no IF NOT EXISTS).
  for (const [column, type] of [
    ["stream_duration_hours", "REAL"],
    ["stream_ends_at", "TEXT"],
  ]) {
    try {
      await db.prepare(`ALTER TABLE periods ADD COLUMN ${column} ${type}`).run();
    } catch (_) {
      // Column already exists.
    }
  }
}

const schemaReady = new WeakSet();

/** Run ensureSchema once per D1 binding instance (per Worker isolate). */
async function withSchema(env) {
  const db = getDb(env);
  if (!schemaReady.has(db)) {
    await ensureSchema(env);
    schemaReady.add(db);
  }
  return db;
}

function nowIso() {
  return new Date().toISOString();
}

function sanitizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function sanitizeNumber(value, fallback = 0) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function slugifyPeriodName(name) {
  return (
    String(name || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "period"
  );
}

function newPeriodId(name, now = new Date()) {
  const datePart = now.toISOString().slice(0, 10);
  return `${slugifyPeriodName(name)}-${datePart}-${Math.random().toString(36).slice(2, 8)}`;
}

function readHostFrequency(settings) {
  const value =
    settings && typeof settings.host_frequency === "string"
      ? settings.host_frequency
      : DEFAULT_HOST_FREQUENCY;
  return ALLOWED_HOST_FREQUENCIES.includes(value)
    ? value
    : DEFAULT_HOST_FREQUENCY;
}

/** Return the milliseconds between hosts for a scheduling frequency. */
function hostIntervalMs(frequency = DEFAULT_HOST_FREQUENCY) {
  switch (frequency) {
    case "8hours":
      return 8 * 60 * 60 * 1000;
    case "3days":
      return 3 * 24 * 60 * 60 * 1000;
    case "daily":
    default:
      return 24 * 60 * 60 * 1000;
  }
}

async function readSettings(env) {
  const db = await withSchema(env);
  const result = await db.prepare("SELECT key, value FROM settings").all();
  const settings = {};
  for (const row of result?.results || []) {
    settings[row.key] = row.value;
  }
  settings.host_frequency = readHostFrequency(settings);
  return settings;
}

async function writeSetting(env, key, value) {
  const db = await withSchema(env);
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, String(value), nowIso())
    .run();
}

async function setHostFrequency(env, frequency) {
  if (!ALLOWED_HOST_FREQUENCIES.includes(frequency)) {
    const error = new Error(
      `hostFrequency must be one of: ${ALLOWED_HOST_FREQUENCIES.join(", ")}`,
    );
    error.statusCode = 400;
    throw error;
  }
  await writeSetting(env, "host_frequency", frequency);
  return readSettings(env);
}

async function listPeriods(env) {
  const db = await withSchema(env);
  const result = await db
    .prepare("SELECT * FROM periods ORDER BY starts_at DESC")
    .all();
  return (result?.results || []).map(mapPeriod);
}

async function getPeriod(env, periodId) {
  const db = await withSchema(env);
  const row = await db
    .prepare("SELECT * FROM periods WHERE id = ?")
    .bind(periodId)
    .first();
  return row ? mapPeriod(row) : null;
}

async function getActivePeriod(env) {
  const db = await withSchema(env);
  const row = await db
    .prepare(
      "SELECT * FROM periods WHERE status = 'active' ORDER BY starts_at DESC LIMIT 1",
    )
    .first();
  return row ? mapPeriod(row) : null;
}

function mapPeriod(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    startsAt: row.starts_at,
    endsAt: row.ends_at || null,
    endedAt: row.ended_at || null,
    streamStartedAt: row.stream_started_at || null,
    streamUrl: row.stream_url || null,
    streamDurationHours:
      row.stream_duration_hours != null ? Number(row.stream_duration_hours) : null,
    streamEndsAt: row.stream_ends_at || null,
    notes: row.notes || null,
  };
}

async function createPeriod(
  env,
  { name, startsAt, durationHours, notes } = {},
) {
  const db = await withSchema(env);
  const cleanName =
    sanitizeString(name) ||
    `Daily FYSC ${new Date().toISOString().slice(0, 10)}`;
  const start = startsAt ? new Date(startsAt) : new Date();
  if (Number.isNaN(start.getTime())) {
    const error = new Error("startsAt must be an ISO date string");
    error.statusCode = 400;
    throw error;
  }
  const hours = Number(durationHours) > 0 ? Number(durationHours) : 24;
  const id = newPeriodId(cleanName, start);
  const endsAt = new Date(
    start.getTime() + hours * 60 * 60 * 1000,
  ).toISOString();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO periods (id, name, status, created_at, starts_at, ends_at, notes)
     VALUES (?, ?, 'scheduled', ?, ?, ?, ?)`,
    )
    .bind(
      id,
      cleanName,
      now,
      start.toISOString(),
      endsAt,
      sanitizeString(notes),
    )
    .run();
  return getPeriod(env, id);
}

async function activatePeriod(env, periodId) {
  const db = await withSchema(env);
  const period = await getPeriod(env, periodId);
  if (!period) {
    const error = new Error("Period not found");
    error.statusCode = 404;
    throw error;
  }
  // Only one active period at a time.
  await db
    .prepare(
      "UPDATE periods SET status = 'ended', ended_at = ? WHERE status = 'active' AND id != ?",
    )
    .bind(nowIso(), periodId)
    .run();
  await db
    .prepare("UPDATE periods SET status = 'active' WHERE id = ?")
    .bind(periodId)
    .run();
  return getPeriod(env, periodId);
}

async function endPeriod(env, periodId) {
  const db = await withSchema(env);
  const period = await getPeriod(env, periodId);
  if (!period) {
    const error = new Error("Period not found");
    error.statusCode = 404;
    throw error;
  }
  await db
    .prepare("UPDATE periods SET status = 'ended', ended_at = ? WHERE id = ?")
    .bind(nowIso(), periodId)
    .run();
  return getPeriod(env, periodId);
}

async function deletePeriod(env, periodId) {
  const db = await withSchema(env);
  await db
    .prepare("DELETE FROM period_entries WHERE period_id = ?")
    .bind(periodId)
    .run();
  await db.prepare("DELETE FROM periods WHERE id = ?").bind(periodId).run();
}

const DEFAULT_STREAM_DURATION_HOURS = 2;

async function setPeriodStream(env, periodId, { url, durationHours } = {}) {
  const db = await withSchema(env);
  const period = await getPeriod(env, periodId);
  if (!period) {
    const error = new Error("Period not found");
    error.statusCode = 404;
    throw error;
  }
  const streamUrl = sanitizeString(url);
  const hours = Number(durationHours) > 0
    ? Number(durationHours)
    : (period.streamDurationHours || DEFAULT_STREAM_DURATION_HOURS);
  const startedAt = new Date();
  const endsAt = new Date(
    startedAt.getTime() + hours * 60 * 60 * 1000,
  ).toISOString();
  await db
    .prepare(
      "UPDATE periods SET stream_started_at = ?, stream_url = ?, stream_duration_hours = ?, stream_ends_at = ? WHERE id = ?",
    )
    .bind(startedAt.toISOString(), streamUrl, hours, endsAt, periodId)
    .run();
  return getPeriod(env, periodId);
}

async function stopPeriodStream(env, periodId) {
  const db = await withSchema(env);
  const period = await getPeriod(env, periodId);
  if (!period) {
    const error = new Error("Period not found");
    error.statusCode = 404;
    throw error;
  }
  await db
    .prepare(
      "UPDATE periods SET stream_started_at = NULL, stream_ends_at = NULL WHERE id = ?",
    )
    .bind(periodId)
    .run();
  return getPeriod(env, periodId);
}

/**
 * Whether the active period's stream should be running right now. A stream
 * stops automatically once the admin-set duration has elapsed.
 */
function isStreamLive(period, now = new Date()) {
  if (!period?.streamStartedAt) return false;
  if (period.streamEndsAt) {
    const endsAt = new Date(period.streamEndsAt).getTime();
    if (Number.isFinite(endsAt) && now.getTime() >= endsAt) return false;
  }
  return true;
}

/**
 * Ensure there is an active period. Called from the cron handler: if the
 * active period has expired (or none exists) and enough time has passed since
 * the last period per the configured host frequency, open the next one.
 */
async function rollPeriods(env, now = new Date()) {
  const db = await withSchema(env);
  const settings = await readSettings(env);
  const frequency = settings.host_frequency;
  const active = await getActivePeriod(env);

  if (active) {
    if (!active.endsAt || new Date(active.endsAt).getTime() > now.getTime()) {
      return { period: active, created: false, frequency };
    }
    await endPeriod(env, active.id);
  }

  const latest = await db
    .prepare("SELECT * FROM periods ORDER BY starts_at DESC LIMIT 1")
    .first();
  if (latest) {
    const lastStart = new Date(latest.starts_at).getTime();
    if (
      Number.isFinite(lastStart) &&
      now.getTime() - lastStart < hostIntervalMs(frequency)
    ) {
      return {
        period: null,
        created: false,
        frequency,
        nextHostAt: new Date(
          lastStart + hostIntervalMs(frequency),
        ).toISOString(),
      };
    }
  }

  const period = await createPeriod(env, {
    name: `Daily FYSC ${now.toISOString().slice(0, 10)}`,
    startsAt: now.toISOString(),
    durationHours: 24,
  });
  const activated = await activatePeriod(env, period.id);
  return { period: activated, created: true, frequency };
}

async function listEntries(env, periodId) {
  const db = await withSchema(env);
  const result = await db
    .prepare(
      "SELECT * FROM period_entries WHERE period_id = ? ORDER BY subscribers DESC",
    )
    .bind(periodId)
    .all();
  return (result?.results || []).map(mapEntry);
}

async function getEntry(env, periodId, channelId) {
  const db = await withSchema(env);
  const row = await db
    .prepare(
      "SELECT * FROM period_entries WHERE period_id = ? AND channel_id = ?",
    )
    .bind(periodId, channelId)
    .first();
  return row ? mapEntry(row) : null;
}

function mapEntry(row) {
  if (!row) return null;
  const entry = {
    periodId: row.period_id,
    channelId: row.channel_id,
    userId: row.user_id || row.channel_id,
    name: row.name || null,
    image: row.image || null,
    subscribers: sanitizeNumber(row.subscribers, 0),
    growth: sanitizeNumber(row.growth, 0),
    ytgrowth: sanitizeNumber(row.ytgrowth, 0),
    tempsub: sanitizeNumber(row.tempsub, 0),
    ytofflineduration: sanitizeNumber(row.ytofflineduration, 0),
    offlineduration: sanitizeNumber(row.offlineduration, 0),
    video: sanitizeNumber(row.video, 0),
    short: sanitizeNumber(row.short, 0),
    lastPostAt: row.last_post_at || null,
    updatedAt: row.updated_at,
  };
  return entry;
}

/** Displayed subscriber count for a Daily FYSC entry (stored + offline growth). */
function displayedSubscribers(entry, currentUnixTimeValue = currentUnixTime()) {
  const base =
    sanitizeNumber(entry?.subscribers, 0) + sanitizeNumber(entry?.tempsub, 0);
  const ytPending = offlineGrowthAt(
    sanitizeNumber(entry?.ytgrowth, 0),
    sanitizeNumber(entry?.ytofflineduration, 0),
    currentUnixTimeValue,
  );
  return base + ytPending;
}

async function upsertEntry(env, periodId, channelId, patch = {}) {
  const db = await withSchema(env);
  const existing = await getEntry(env, periodId, channelId);
  const now = nowIso();
  const next = {
    periodId,
    channelId,
    userId: sanitizeString(patch.userId) || existing?.userId || channelId,
    name: sanitizeString(patch.name) || existing?.name || null,
    image: sanitizeString(patch.image) || existing?.image || null,
    subscribers:
      patch.subscribers != null
        ? sanitizeNumber(patch.subscribers, 0)
        : sanitizeNumber(existing?.subscribers, 0),
    growth:
      patch.growth != null
        ? sanitizeNumber(patch.growth, 0)
        : sanitizeNumber(existing?.growth, 0),
    ytgrowth:
      patch.ytgrowth != null
        ? sanitizeNumber(patch.ytgrowth, 0)
        : sanitizeNumber(existing?.ytgrowth, 0),
    tempsub:
      patch.tempsub != null
        ? sanitizeNumber(patch.tempsub, 0)
        : sanitizeNumber(existing?.tempsub, 0),
    ytofflineduration:
      patch.ytofflineduration != null
        ? sanitizeNumber(patch.ytofflineduration, 0)
        : sanitizeNumber(existing?.ytofflineduration, 0),
    offlineduration:
      patch.offlineduration != null
        ? sanitizeNumber(patch.offlineduration, 0)
        : sanitizeNumber(existing?.offlineduration, 0),
    video:
      patch.video != null
        ? sanitizeNumber(patch.video, 0)
        : sanitizeNumber(existing?.video, 0),
    short:
      patch.short != null
        ? sanitizeNumber(patch.short, 0)
        : sanitizeNumber(existing?.short, 0),
    lastPostAt: patch.lastPostAt || existing?.lastPostAt || null,
    updatedAt: now,
  };

  await db
    .prepare(
      `INSERT INTO period_entries (
      period_id, channel_id, user_id, name, image, subscribers, growth, ytgrowth, tempsub,
      ytofflineduration, offlineduration, video, short, last_post_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(period_id, channel_id) DO UPDATE SET
      user_id = excluded.user_id,
      name = excluded.name,
      image = excluded.image,
      subscribers = excluded.subscribers,
      growth = excluded.growth,
      ytgrowth = excluded.ytgrowth,
      tempsub = excluded.tempsub,
      ytofflineduration = excluded.ytofflineduration,
      offlineduration = excluded.offlineduration,
      video = excluded.video,
      short = excluded.short,
      last_post_at = excluded.last_post_at,
      updated_at = excluded.updated_at`,
    )
    .bind(
      next.periodId,
      next.channelId,
      next.userId,
      next.name,
      next.image,
      next.subscribers,
      next.growth,
      next.ytgrowth,
      next.tempsub,
      next.ytofflineduration,
      next.offlineduration,
      next.video,
      next.short,
      next.lastPostAt,
      next.updatedAt,
    )
    .run();

  return getEntry(env, periodId, channelId);
}

/** Read the admin access list: ADMIN_DISCORD_IDS + ADMIN_ACCESS_LIST (comma separated). */
function readAdminAccessList(env) {
  const raw = [env?.ADMIN_DISCORD_IDS, env?.ADMIN_ACCESS_LIST]
    .filter(Boolean)
    .join(",");
  const ids = raw
    .split(",")
    .map((value) => String(value).trim())
    .filter(Boolean);
  return ids.length ? ids : DEFAULT_ADMIN_IDS;
}

function isAdminUser(env, discordUserId) {
  const id = sanitizeString(discordUserId);
  if (!id) return false;
  return readAdminAccessList(env).includes(id);
}

/** Add or update a user's own subscriber count / profile in their period entry. */
async function saveUserEntry(
  env,
  periodId,
  { channelId, name, image, subscribers, userId } = {},
) {
  const cleanChannelId = sanitizeString(channelId);
  if (!cleanChannelId) {
    const error = new Error("channelId is required");
    error.statusCode = 400;
    throw error;
  }
  return upsertEntry(env, periodId, cleanChannelId, {
    userId: sanitizeString(userId),
    name: sanitizeString(name),
    image: sanitizeString(image),
    subscribers:
      subscribers != null ? sanitizeNumber(subscribers, 0) : undefined,
  });
}

/**
 * Simulate a "post" (video/short) in a Daily FYSC period: the same growth
 * logic as the main yt post, but without weather/nation boosts.
 */
async function applyPost(
  env,
  periodId,
  channelId,
  { commandMultiplier = 1, commandId = "video" } = {},
) {
  const existing = await getEntry(env, periodId, channelId);
  const now = currentUnixTime();
  const previousYtGrowth = sanitizeNumber(existing?.ytgrowth, 0);
  const previousTempsub = sanitizeNumber(existing?.tempsub, 0);
  const previousOfflineduration = sanitizeNumber(
    existing?.ytofflineduration,
    now,
  );
  const baseGrowth =
    MIN_YT_GROWTH + Math.random() * (MAX_YT_GROWTH - MIN_YT_GROWTH);
  const multiplier =
    Number.isFinite(Number(commandMultiplier)) && Number(commandMultiplier) > 0
      ? Number(commandMultiplier)
      : 1;
  const addedGrowth = Math.round(baseGrowth * multiplier * 100) / 100;
  const tempSubGain = offlineGrowthAt(
    previousYtGrowth,
    previousOfflineduration,
    now,
  );

  const saved = await upsertEntry(env, periodId, channelId, {
    ytgrowth: previousYtGrowth - tempSubGain + addedGrowth,
    tempsub: previousTempsub + tempSubGain,
    ytofflineduration: now,
    lastPostAt: nowIso(),
  });

  return { entry: saved, addedGrowth, tempSubGain, commandId };
}

module.exports = {
  MIN_YT_GROWTH,
  MAX_YT_GROWTH,
  ALLOWED_HOST_FREQUENCIES,
  DEFAULT_HOST_FREQUENCY,
  getDb,
  ensureSchema,
  withSchema,
  slugifyPeriodName,
  newPeriodId,
  hostIntervalMs,
  readHostFrequency,
  readSettings,
  writeSetting,
  setHostFrequency,
  listPeriods,
  getPeriod,
  getActivePeriod,
  createPeriod,
  activatePeriod,
  endPeriod,
  deletePeriod,
  setPeriodStream,
  stopPeriodStream,
  isStreamLive,
  DEFAULT_STREAM_DURATION_HOURS,
  rollPeriods,
  listEntries,
  getEntry,
  upsertEntry,
  displayedSubscribers,
  readAdminAccessList,
  isAdminUser,
  saveUserEntry,
  applyPost,
};
