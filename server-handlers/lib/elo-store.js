/**
 * FYSC Elo + subscriber history (Cloudflare D1).
 *
 * Every hour a cron snapshots every channel's subscriber count into
 * `sub_history`. From that history we compute:
 *   - the user Elo leaderboard (strict zero-sum mode from the FYSC S1 Daily
 *     Elo Tracker: pairwise multi-player Elo, no pool drift)
 *   - hourly sub gain (current hour minus previous hour)
 *   - daily sub gain (today's latest minus the same hour yesterday / day start)
 *
 * Strict zero-sum mode: the pairwise Elo deltas are exactly balanced so the
 * total Elo pool is conserved (no per-player pool shift).
 */

const { currentUnixTime } = require("../../lib/offline-growth");

const BASE_ELO = 1200;
const K_FACTOR = 32;
// Strict zero-sum is the only pool mode used here.
const POOL_MODE = "zerosum";

function getDb(env) {
  const db = env?.DB || env?.DAILY_FYSC_DB || null;
  if (!db || typeof db.prepare !== "function") {
    const error = new Error(
      "Elo database binding (DB) is not configured",
    );
    error.statusCode = 500;
    throw error;
  }
  return db;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS sub_history (
    channel_id TEXT NOT NULL,
    snapped_at TEXT NOT NULL,      -- ISO hour bucket, e.g. 2026-12-27T13:00:00.000Z
    subscribers REAL NOT NULL DEFAULT 0,
    name TEXT,
    image TEXT,
    PRIMARY KEY (channel_id, snapped_at)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sub_history_time ON sub_history(snapped_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sub_history_channel ON sub_history(channel_id, snapped_at)`,
  `CREATE TABLE IF NOT EXISTS sub_history_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

const schemaReady = new WeakSet();

// Computed Elo data cache. sub_history only changes when the hourly snapshot
// lands (or an admin repair runs), but every public Elo/gains/user/CSV request
// used to re-read the WHOLE sub_history table via listHistory() to recompute
// ratings. The stats pages poll every 60s, so one open tab cost
// (rows in sub_history) D1 rows-read per minute -- enough to burn the
// account-wide free-tier daily row-read limit on its own, and it grows by
// ~95 rows/hour forever. Cache the computed result in the isolate, keyed by
// the latest snapshot bucket: a cheap indexed MAX(snapped_at) check per
// request, and the full scan happens at most once per bucket per isolate.
let eloDataCache = { bucket: null, data: null };

function invalidateEloDataCache() {
  eloDataCache = { bucket: null, data: null };
}

async function latestSnapshotBucket(db) {
  const row = await db
    .prepare("SELECT MAX(snapped_at) AS latest FROM sub_history")
    .first();
  return row?.latest || null;
}

async function ensureSchema(env) {
  const db = getDb(env);
  if (typeof db.batch === "function") {
    await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of SCHEMA_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
}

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

/** Round an ISO time to the top of the hour (the snapshot bucket). */
function hourBucket(date = new Date()) {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function sanitizeNumber(value, fallback = 0) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function sanitizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

/**
 * Snapshot every channel's displayed subscriber count into sub_history.
 * `entries` is an array of { channelId, subscribers, name, image }.
 *
 * The write for one hour bucket is a single atomic D1 batch (delete-then-insert
 * for that bucket) so a crash/timeout can never leave a partial snapshot; and
 * any previously glitched partial buckets + skipped hours are repaired by
 * interpolating linearly between the last known value and the next recorded one.
 *
 * Returns { written, at, channels, repaired, backfilled }.
 */
async function recordSnapshot(env, entries, date = new Date()) {
  const db = await withSchema(env);
  const bucket = hourBucket(date);
  const clean = [];
  const seen = new Set();
  for (const entry of entries) {
    const channelId = sanitizeString(entry?.channelId);
    if (!channelId || seen.has(channelId)) continue;
    seen.add(channelId);
    clean.push({
      channelId,
      subscribers: sanitizeNumber(entry?.subscribers ?? entry?.subscribersCount ?? 0, 0),
      name: sanitizeString(entry?.name),
      image: sanitizeString(entry?.image),
    });
  }
  if (clean.length === 0) {
    return { written: 0, at: bucket, channels: 0, repaired: 0, backfilled: 0 };
  }

  const before = await listHistory(env);
  const { repaired, backfilled } = await repairHistory(env, db, before, bucket, clean);

  // Atomic replace of the current bucket: delete + all inserts in ONE batch.
  const statements = [
    db.prepare("DELETE FROM sub_history WHERE snapped_at = ?").bind(bucket),
  ];
  for (const entry of clean) {
    statements.push(
      db
        .prepare(
          `INSERT INTO sub_history (channel_id, snapped_at, subscribers, name, image)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(entry.channelId, bucket, entry.subscribers, entry.name, entry.image),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO sub_history_meta (key, value, updated_at) VALUES ('last_snapshot', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(bucket, nowIso()),
  );
  statements.push(
    db
      .prepare(
        `INSERT INTO sub_history_meta (key, value, updated_at) VALUES ('channels_count', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(String(clean.length), nowIso()),
  );

  if (typeof db.batch === "function") {
    await db.batch(statements);
  } else {
    for (const s of statements) await s.run();
  }
  invalidateEloDataCache();
  return {
    written: clean.length,
    at: bucket,
    channels: clean.length,
    repaired,
    backfilled,
  };
}

/**
 * Repair the stored history in place:
 *  - Incomplete buckets (fewer channels than the full roster — caused by a
 *    glitched partial write) get the missing channels filled by linear
 *    interpolation between that channel's nearest earlier and later values.
 *  - Skipped hours (e.g. snapshots lost while D1 was over its daily limit)
 *    are re-created the same way once a new snapshot lands: each missing
 *    hour is interpolated between the last recorded value before the gap
 *    and the first value after it, instead of staying flat then jumping.
 *
 * Runs against the existing rows before the current bucket is written. Returns
 * { repaired, backfilled } counts.
 */
async function repairHistory(env, db, rows, currentBucket, nextEntries = []) {
  // Group into buckets and keep the latest identity per channel.
  const byBucket = new Map();
  const channelMeta = new Map(); // channelId -> { name, image }
  for (const row of rows) {
    if (!byBucket.has(row.snappedAt)) byBucket.set(row.snappedAt, new Map());
    byBucket.get(row.snappedAt).set(row.channelId, row);
    const meta = channelMeta.get(row.channelId) || { name: null, image: null };
    channelMeta.set(row.channelId, {
      name: row.name || meta.name || null,
      image: row.image || meta.image || null,
    });
  }

  const existingBuckets = [...byBucket.keys()].sort();
  if (existingBuckets.length === 0) return { repaired: 0, backfilled: 0 };

  const roster = [...channelMeta.keys()]; // full set of channels ever seen
  const HOUR_MS = 60 * 60 * 1000;

  // Known points per channel, including the snapshot about to be written at
  // currentBucket — that is the "after" end a gap interpolates towards.
  const knownPoints = new Map(); // channelId -> [{ ms, subscribers }] sorted
  const addPoint = (channelId, snappedAt, subscribers) => {
    const ms = Date.parse(snappedAt);
    if (!Number.isFinite(ms)) return;
    if (!knownPoints.has(channelId)) knownPoints.set(channelId, []);
    knownPoints.get(channelId).push({ ms, subscribers: sanitizeNumber(subscribers, 0) });
  };
  for (const row of rows) addPoint(row.channelId, row.snappedAt, row.subscribers);
  for (const entry of nextEntries) addPoint(entry.channelId, currentBucket, entry.subscribers);
  for (const points of knownPoints.values()) points.sort((a, b) => a.ms - b.ms);

  // Value for a channel at a missing time: linear interpolation between the
  // nearest known points either side; carry-forward only when there is no
  // later point yet (gap at the very end of history).
  function interpolatedValue(channelId, snappedAt) {
    const points = knownPoints.get(channelId) || [];
    const ms = Date.parse(snappedAt);
    let prev = null;
    let next = null;
    for (const point of points) {
      if (point.ms < ms) prev = point;
      else if (point.ms > ms) { next = point; break; }
    }
    if (!prev) return null;
    if (!next || next.ms === prev.ms) return prev.subscribers;
    const fraction = (ms - prev.ms) / (next.ms - prev.ms);
    return Math.round(prev.subscribers + (next.subscribers - prev.subscribers) * fraction);
  }
  const inserts = [];

  // 1) Repair incomplete buckets (fill missing channels from earlier values).
  let repaired = 0;
  const carry = new Map(); // channelId -> latest row seen so far
  for (const bucket of existingBuckets) {
    const bucketRows = byBucket.get(bucket);
    for (const channelId of roster) {
      const row = bucketRows.get(channelId);
      if (row) {
        carry.set(channelId, row);
      } else if (carry.has(channelId)) {
        const prev = carry.get(channelId);
        const meta = channelMeta.get(channelId) || {};
        const filled = {
          channelId,
          snappedAt: bucket,
          subscribers: interpolatedValue(channelId, bucket) ?? sanitizeNumber(prev.subscribers, 0),
          name: prev.name || meta.name || null,
          image: prev.image || meta.image || null,
        };
        inserts.push(filled);
        bucketRows.set(channelId, filled);
        repaired += 1;
      }
    }
  }

  // 2) Backfill skipped hours between consecutive buckets (carry forward).
  let backfilled = 0;
  let prevBucket = existingBuckets[0];
  const gapBuckets = [];
  for (let i = 1; i <= existingBuckets.length; i += 1) {
    const nextBucket =
      i < existingBuckets.length ? existingBuckets[i] : currentBucket;
    const prevMs = Date.parse(prevBucket);
    const nextMs = Date.parse(nextBucket);
    if (Number.isFinite(prevMs) && Number.isFinite(nextMs)) {
      let cursor = prevMs + HOUR_MS;
      while (cursor < nextMs) {
        const iso = new Date(cursor).toISOString();
        if (!byBucket.has(iso)) gapBuckets.push(iso);
        cursor += HOUR_MS;
      }
    }
    prevBucket = existingBuckets[i] ?? nextBucket;
  }
  // Fill each gap bucket by interpolating towards the next recorded value.
  for (const gap of gapBuckets) {
    const state = new Map();
    for (const bucket of existingBuckets) {
      if (bucket >= gap) break;
      for (const [cid, row] of byBucket.get(bucket).entries()) state.set(cid, row);
    }
    for (const channelId of roster) {
      const prev = state.get(channelId);
      if (!prev) continue;
      const meta = channelMeta.get(channelId) || {};
      const filled = {
        channelId,
        snappedAt: gap,
        subscribers: interpolatedValue(channelId, gap) ?? sanitizeNumber(prev.subscribers, 0),
        name: prev.name || meta.name || null,
        image: prev.image || meta.image || null,
      };
      inserts.push(filled);
      if (!byBucket.has(gap)) byBucket.set(gap, new Map());
      byBucket.get(gap).set(channelId, filled);
      backfilled += 1;
    }
    existingBuckets.push(gap);
    existingBuckets.sort();
  }

  if (inserts.length > 0) {
    const statements = inserts.map((r) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO sub_history (channel_id, snapped_at, subscribers, name, image)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(r.channelId, r.snappedAt, r.subscribers, r.name, r.image),
    );
    if (typeof db.batch === "function") {
      await db.batch(statements);
    } else {
      for (const s of statements) await s.run();
    }
  }

  return { repaired, backfilled };
}

/**
 * Delete the earliest snapshot bucket (the first snapshot was recorded with an
 * inaccurate subscriber count — the tracking starts from the second bucket).
 * Returns the deleted bucket ISO string (or null if there was nothing to
 * delete).
 */
async function deleteFirstSnapshot(env) {
  const db = await withSchema(env);
  const rows = await listHistory(env);
  if (rows.length === 0) return null;
  const firstBucket = rows[0].snappedAt;
  await db
    .prepare("DELETE FROM sub_history WHERE snapped_at = ?")
    .bind(firstBucket)
    .run();
  invalidateEloDataCache();
  return firstBucket;
}

/** Read all history rows (ordered by time then channel). */
async function listHistory(env) {
  const db = await withSchema(env);
  const result = await db
    .prepare(
      "SELECT channel_id, snapped_at, subscribers, name, image FROM sub_history ORDER BY snapped_at ASC, channel_id ASC",
    )
    .all();
  return (result?.results || []).map((row) => ({
    channelId: row.channel_id,
    snappedAt: row.snapped_at,
    subscribers: sanitizeNumber(row.subscribers, 0),
    name: row.name || null,
    image: row.image || null,
  }));
}

/**
 * Build per-hour series from the history: buckets sorted ascending, each with
 * a Map(channelId -> entry).
 */
function groupHistory(rows) {
  const byBucket = new Map();
  const channelMeta = new Map();
  for (const row of rows) {
    if (!byBucket.has(row.snappedAt)) byBucket.set(row.snappedAt, new Map());
    byBucket.get(row.snappedAt).set(row.channelId, row);
    if (!channelMeta.has(row.channelId)) {
      channelMeta.set(row.channelId, {
        channelId: row.channelId,
        name: row.name || null,
        image: row.image || null,
      });
    } else {
      const meta = channelMeta.get(row.channelId);
      if (!meta.name && row.name) meta.name = row.name;
      if (!meta.image && row.image) meta.image = row.image;
    }
  }
  const buckets = [...byBucket.keys()].sort();
  return { buckets, byBucket, channelMeta };
}

/**
 * Strict Zero-Sum Elo.
 *
 * For each hour bucket after the first, every active pair (A, B) computes the
 * standard Elo expectation from their current ratings and an "actual" score
 * derived from the performance gap (subscriber gain + growth%). Deltas are
 * summed per player and then re-centered so the sum of all deltas is exactly
 * zero (strict zero-sum). No pool drift is added.
 *
 * Returns an array of hourly snapshots:
 *   { snappedAt, entries: [{ channelId, name, image, subscribers, gain, growthPct, elo, eloDelta, rank, prevRank }] }
 */
function computeStrictZeroSumElo(rows, options = {}) {
  const baseElo = Number(options.baseElo) > 0 ? Number(options.baseElo) : BASE_ELO;
  const kFactor = Number(options.kFactor) > 0 ? Number(options.kFactor) : K_FACTOR;
  const { buckets, byBucket } = groupHistory(rows);
  if (buckets.length === 0) return [];

  const state = new Map(); // channelId -> { elo, lastSubs, recentGains, prevRank }
  const snapshots = [];

  buckets.forEach((bucket, dayIdx) => {
    const dayMap = byBucket.get(bucket);
    const active = [];

    for (const [channelId, row] of dayMap.entries()) {
      if (!state.has(channelId)) {
        state.set(channelId, { elo: baseElo, lastSubs: null, recentGains: [], prevRank: null });
      }
      const st = state.get(channelId);
      const subs = sanitizeNumber(row.subscribers, 0);
      const gain = st.lastSubs !== null ? subs - st.lastSubs : 0;
      const growthPct = st.lastSubs !== null && st.lastSubs > 0 ? (gain / st.lastSubs) * 100 : 0;

      if (st.lastSubs !== null) {
        st.recentGains.push(gain);
        if (st.recentGains.length > 3) st.recentGains.shift();
      }
      const momentum = st.recentGains.length
        ? st.recentGains.reduce((a, b) => a + b, 0) / st.recentGains.length
        : 0;

      active.push({
        channelId,
        name: row.name || null,
        image: row.image || null,
        subscribers: subs,
        gain,
        growthPct,
        momentum,
        prevElo: st.elo,
        perfScore: 0,
        elo: st.elo,
        eloDelta: 0,
      });
      st.lastSubs = subs;
    }

    if (active.length === 0) return;

    // Global benchmarks (same as the FYSC S1 tracker).
    const gains = active.map((e) => e.gain);
    const growthPcts = active.map((e) => e.growthPct);
    const logSubsArr = active.map((e) => Math.log10(Math.max(e.subscribers, 1)));
    const moms = active.map((e) => e.momentum);

    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
    const globalAvgGain = avg(gains);
    const globalMaxGain = Math.max(...gains, 1);
    const globalGainSpan = Math.max(globalMaxGain - globalAvgGain, 1);

    const globalAvgGrowthPct = avg(growthPcts);
    const globalMaxGrowthPct = Math.max(...growthPcts, 0.01);
    const globalGrowthSpan = Math.max(globalMaxGrowthPct - globalAvgGrowthPct, 0.01);

    const globalAvgLogSubs = avg(logSubsArr);
    const globalMaxLogSubs = Math.max(...logSubsArr, 1);
    const globalLogSubsSpan = Math.max(globalMaxLogSubs - globalAvgLogSubs, 0.1);

    const globalAvgMom = avg(moms);
    const globalMaxMom = Math.max(...moms, 1);
    const globalMomSpan = Math.max(globalMaxMom - globalAvgMom, 1);

    const benchmark = (val, avgVal, span) => {
      const ratio = (val - avgVal) / span;
      return ratio >= 0 ? Math.pow(ratio, 1.15) : -Math.pow(Math.abs(ratio), 1.15);
    };

    const gainWeight = 0.5;
    const subWeight = (1 - gainWeight) * 0.65;
    const momWeight = (1 - gainWeight) * 0.35;
    const rawGainWeight = gainWeight * 0.6;
    const pctGainWeight = gainWeight * 0.4;

    active.forEach((entry, idx) => {
      const relLogSubs = benchmark(logSubsArr[idx], globalAvgLogSubs, globalLogSubsSpan);
      if (dayIdx === 0) {
        entry.perfScore = relLogSubs * 1.5;
      } else {
        const relGain = benchmark(entry.gain, globalAvgGain, globalGainSpan);
        const relGrowthPct = benchmark(entry.growthPct, globalAvgGrowthPct, globalGrowthSpan);
        const relMom = benchmark(entry.momentum, globalAvgMom, globalMomSpan);
        entry.perfScore = (
          subWeight * relLogSubs +
          rawGainWeight * relGain +
          pctGainWeight * relGrowthPct +
          momWeight * relMom
        ) * 2.2;
      }
    });

    const n = active.length;
    if (n > 1) {
      active.forEach((playerA, i) => {
        let totalDelta = 0;
        active.forEach((playerB, j) => {
          if (i === j) return;
          const expectedA = 1 / (1 + Math.pow(10, (playerB.prevElo - playerA.prevElo) / 400));
          const perfDiff = playerA.perfScore - playerB.perfScore;
          const actualA = 1 / (1 + Math.exp(-1.5 * perfDiff));
          totalDelta += (kFactor / (n - 1)) * (actualA - expectedA);
        });
        playerA.eloDelta = totalDelta;
      });

      // Strict zero-sum: re-center the deltas so the pool is conserved exactly.
      const deltaSum = active.reduce((sum, e) => sum + e.eloDelta, 0);
      if (deltaSum !== 0) {
        const correction = deltaSum / n;
        active.forEach((entry) => {
          entry.eloDelta -= correction;
        });
      }
    } else {
      // Single channel: no opponent, strict zero-sum means no delta.
      active.forEach((entry) => {
        entry.eloDelta = 0;
      });
    }

    active.forEach((entry) => {
      entry.elo = entry.prevElo + entry.eloDelta;
      state.get(entry.channelId).elo = entry.elo;
    });

    active.sort((a, b) => b.elo - a.elo);
    active.forEach((entry, rankIdx) => {
      const rank = rankIdx + 1;
      entry.rank = rank;
      entry.prevRank = state.get(entry.channelId).prevRank;
      state.get(entry.channelId).prevRank = rank;
    });

    // Displayed-subscriber rank (separate from Elo rank): rank by the
    // displayed subscriber count for this hour.
    [...active]
      .sort((a, b) => b.subscribers - a.subscribers)
      .forEach((entry, idx) => {
        entry.subscribersRank = idx + 1;
      });

    snapshots.push({ snappedAt: bucket, entries: active });
  });

  return snapshots;
}

/**
 * Hourly sub gain: for each channel, the change between the latest bucket and
 * the previous hour bucket.
 */
function computeHourlyGains(snapshots) {
  if (!snapshots || snapshots.length === 0) return [];
  const latest = snapshots[snapshots.length - 1];
  const prev = snapshots[snapshots.length - 2] || null;
  const prevByChannel = new Map((prev?.entries || []).map((e) => [e.channelId, e]));
  return latest.entries
    .map((entry) => {
      const before = prevByChannel.get(entry.channelId);
      const gain = before ? entry.subscribers - before.subscribers : 0;
      return {
        channelId: entry.channelId,
        name: entry.name,
        image: entry.image,
        subscribers: entry.subscribers,
        gain: Math.round(gain),
        at: latest.snappedAt,
      };
    })
    .sort((a, b) => b.gain - a.gain);
}

/**
 * Daily sub gain: for each channel, today's latest subscriber count minus the
 * earliest snapshot of the current UTC day (or the previous day's last value).
 */
function computeDailyGains(snapshots) {
  if (!snapshots || snapshots.length === 0) return [];
  const latest = snapshots[snapshots.length - 1];
  const dayStartIso = `${latest.snappedAt.slice(0, 10)}T00:00:00.000Z`;
  // Find the first snapshot on the latest day, otherwise fall back to earliest.
  const firstOfDay =
    snapshots.find((s) => s.snappedAt >= dayStartIso) || snapshots[0];
  const beforeByChannel = new Map((firstOfDay?.entries || []).map((e) => [e.channelId, e]));
  return latest.entries
    .map((entry) => {
      const before = beforeByChannel.get(entry.channelId);
      const gain = before ? entry.subscribers - before.subscribers : 0;
      return {
        channelId: entry.channelId,
        name: entry.name,
        image: entry.image,
        subscribers: entry.subscribers,
        gain: Math.round(gain),
        at: latest.snappedAt,
      };
    })
    .sort((a, b) => b.gain - a.gain);
}

/** Latest Elo snapshot + deltas for the response. */
function summarizeElo(snapshots) {
  if (!snapshots || snapshots.length === 0) return { snappedAt: null, entries: [] };
  const latest = snapshots[snapshots.length - 1];
  const totalPool = latest.entries.reduce((s, e) => s + e.elo, 0);
  return {
    snappedAt: latest.snappedAt,
    poolMode: POOL_MODE,
    totalPool: Math.round(totalPool),
    entries: latest.entries.map((e) => ({
      channelId: e.channelId,
      name: e.name,
      image: e.image,
      subscribers: Math.round(e.subscribers),
      gain: Math.round(e.gain),
      growthPct: e.growthPct,
      elo: Math.round(e.elo * 10) / 10,
      eloDelta: Math.round(e.eloDelta * 10) / 10,
      rank: e.rank,
      prevRank: e.prevRank,
      subscribersRank: e.subscribersRank ?? null,
    })),
  };
}

/**
 * Per-channel history from the snapshots: hourly series of displayed
 * subscribers, Elo and Elo rank for one channel.
 * Returns { channelId, name, image, points: [{ at, subscribers, elo, eloDelta, rank }] }
 */
function computeChannelHistory(snapshots, channelId) {
  const id = String(channelId ?? "").trim();
  const points = [];
  let name = null;
  let image = null;
  for (const snap of snapshots || []) {
    const entry = snap.entries.find((e) => String(e.channelId) === id);
    if (!entry) continue;
    if (!name && entry.name) name = entry.name;
    if (!image && entry.image) image = entry.image;
    points.push({
      at: snap.snappedAt,
      subscribers: Math.round(entry.subscribers),
      elo: Math.round(entry.elo * 10) / 10,
      eloDelta: Math.round(entry.eloDelta * 10) / 10,
      rank: entry.rank,
      subscribersRank: entry.subscribersRank ?? null,
    });
  }
  return { channelId: id, name, image, points };
}

/** Per-channel summary + history + latest rank for the public user page. */
function summarizeChannel(snapshots, channelId) {
  const history = computeChannelHistory(snapshots, channelId);
  const latestPoint = history.points[history.points.length - 1] || null;
  if (!latestPoint) {
    return {
      channelId: history.channelId,
      name: history.name,
      image: history.image,
      found: false,
      latest: null,
      history: history.points,
    };
  }
  return {
    channelId: history.channelId,
    name: history.name,
    image: history.image,
    found: true,
    latest: latestPoint,
    history: history.points,
  };
}

/** Compute everything from the stored history (cached per snapshot bucket). */
async function getEloData(env) {
  const db = await withSchema(env);
  const bucket = await latestSnapshotBucket(db);
  if (bucket && eloDataCache.bucket === bucket && eloDataCache.data) {
    return eloDataCache.data;
  }
  const rows = await listHistory(env);
  const snapshots = computeStrictZeroSumElo(rows);
  const data = {
    snapshots,
    elo: summarizeElo(snapshots),
    hourlyGains: computeHourlyGains(snapshots),
    dailyGains: computeDailyGains(snapshots),
  };
  if (bucket) eloDataCache = { bucket, data };
  return data;
}

/** Per-user data (for the public user stats page). */
async function getUserEloData(env, channelId) {
  const data = await getEloData(env);
  return summarizeChannel(data.snapshots, channelId);
}

/**
 * Merge `sub_history` rows recorded under one channel key into another.
 * Used when a YouTube-only channel (keyed by its channel id as the userId)
 * connects to Discord: any Elo/subscriber history that ended up under the old
 * key is moved to the canonical channel key so nothing is lost.
 * Rows that already exist at the destination are kept (INSERT OR IGNORE).
 * Returns the number of rows relocated.
 */
async function relocateChannelHistory(env, fromId, toId) {
  const from = sanitizeString(fromId);
  const to = sanitizeString(toId);
  if (!from || !to || from === to) return 0;
  const db = await withSchema(env);
  // SQL-only move. The previous version loaded the ENTIRE sub_history table
  // (listHistory) and built one statement per row; on the live table that
  // full scan is exactly what exhausts the D1 daily read limit, so the move
  // failed (silently, behind the connect handler's catch) and history stayed
  // split across the old and new ids.
  const countRow = await db
    .prepare("SELECT COUNT(*) AS c FROM sub_history WHERE channel_id = ?")
    .bind(from)
    .first();
  const count = sanitizeNumber(countRow?.c, 0);
  if (count === 0) return 0;
  const statements = [
    db
      .prepare(
        `INSERT OR IGNORE INTO sub_history (channel_id, snapped_at, subscribers, name, image)
         SELECT ?, snapped_at, subscribers, name, image FROM sub_history WHERE channel_id = ?`,
      )
      .bind(to, from),
    db.prepare("DELETE FROM sub_history WHERE channel_id = ?").bind(from),
  ];
  if (typeof db.batch === "function") {
    await db.batch(statements);
  } else {
    for (const stmt of statements) await stmt.run();
  }
  invalidateEloDataCache();
  return count;
}

/** Repair existing history in place (partial buckets + missing hours). */
async function repairHistoryNow(env) {
  const db = await withSchema(env);
  const rows = await listHistory(env);
  const buckets = [...new Set(rows.map((r) => r.snappedAt))].sort();
  const last = buckets[buckets.length - 1] || hourBucket();
  const result = await repairHistory(env, db, rows, last);
  invalidateEloDataCache();
  return result;
}

module.exports = {
  BASE_ELO,
  K_FACTOR,
  POOL_MODE,
  getDb,
  ensureSchema,
  withSchema,
  hourBucket,
  recordSnapshot,
  repairHistory,
  repairHistoryNow,
  relocateChannelHistory,
  deleteFirstSnapshot,
  listHistory,
  groupHistory,
  computeStrictZeroSumElo,
  computeHourlyGains,
  computeDailyGains,
  summarizeElo,
  computeChannelHistory,
  summarizeChannel,
  getEloData,
  getUserEloData,
};
