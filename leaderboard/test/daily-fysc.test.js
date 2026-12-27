const test = require("node:test");
const assert = require("node:assert/strict");
const dailyFysc = require("../../server-handlers/daily-fysc.js");
const store = require("../../server-handlers/lib/daily-fysc-store.js");
const {
  getSessionExchangeToken,
} = require("../../server-handlers/lib/discord-auth.js");

/**
 * Minimal in-memory stand-in for Cloudflare D1. Only the SQL the store uses is
 * supported: periods, period_entries and settings.
 */
function createFakeD1() {
  const periods = new Map();
  const entries = new Map(); // key: `${periodId}:${channelId}`
  const settings = new Map();

  function run(sql, params) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    // Schema statements from ensureSchema: treat as a no-op in the fake DB.
    if (/^CREATE TABLE IF NOT EXISTS/i.test(text) || /^CREATE INDEX IF NOT EXISTS/i.test(text)) {
      return;
    }
    if (/^ALTER TABLE periods ADD COLUMN/i.test(text)) {
      // Column already exists in the fake schema (it is created inline).
      throw new Error("duplicate column name");
    }
    if (/^INSERT INTO settings/i.test(text)) {
      settings.set(params[0], params[1]);
      return;
    }
    if (/^INSERT INTO periods/i.test(text)) {
      const [id, name, createdAt, startsAt, endsAt, notes] = params;
      periods.set(id, {
        id,
        name,
        status: "scheduled",
        created_at: createdAt,
        starts_at: startsAt,
        ends_at: endsAt,
        ended_at: null,
        stream_started_at: null,
        stream_url: null,
        notes,
      });
      return;
    }
    if (
      /^UPDATE periods SET status = 'ended', ended_at = \? WHERE status = 'active' AND id != \?/i.test(
        text,
      )
    ) {
      for (const row of periods.values()) {
        if (row.status === "active" && row.id !== params[1]) {
          row.status = "ended";
          row.ended_at = params[0];
        }
      }
      return;
    }
    if (/^UPDATE periods SET status = 'active'/i.test(text)) {
      const row = periods.get(params[0]);
      if (row) row.status = "active";
      return;
    }
    if (
      /^UPDATE periods SET status = 'ended', ended_at = \? WHERE id = \?/i.test(
        text,
      )
    ) {
      const row = periods.get(params[1]);
      if (row) {
        row.status = "ended";
        row.ended_at = params[0];
      }
      return;
    }
    if (
      /^UPDATE periods SET stream_started_at = \?, stream_url = \?, stream_duration_hours = \?, stream_ends_at = \? WHERE id = \?/i.test(
        text,
      )
    ) {
      const row = periods.get(params[4]);
      if (row) {
        row.stream_started_at = params[0];
        row.stream_url = params[1];
        row.stream_duration_hours = params[2];
        row.stream_ends_at = params[3];
      }
      return;
    }
    if (
      /^UPDATE periods SET stream_started_at = NULL, stream_ends_at = NULL WHERE id = \?/i.test(
        text,
      )
    ) {
      const row = periods.get(params[0]);
      if (row) {
        row.stream_started_at = null;
        row.stream_ends_at = null;
      }
      return;
    }
    if (/^DELETE FROM period_entries WHERE period_id = \?/i.test(text)) {
      for (const key of [...entries.keys()]) {
        if (key.startsWith(`${params[0]}:`)) entries.delete(key);
      }
      return;
    }
    if (/^DELETE FROM periods WHERE id = \?/i.test(text)) {
      periods.delete(params[0]);
      return;
    }
    if (/^INSERT INTO period_entries/i.test(text)) {
      const [
        periodId,
        channelId,
        userId,
        name,
        image,
        subscribers,
        growth,
        ytgrowth,
        tempsub,
        ytofflineduration,
        offlineduration,
        video,
        short,
        lastPostAt,
        updatedAt,
      ] = params;
      entries.set(`${periodId}:${channelId}`, {
        period_id: periodId,
        channel_id: channelId,
        user_id: userId,
        name,
        image,
        subscribers,
        growth,
        ytgrowth,
        tempsub,
        ytofflineduration,
        offlineduration,
        video,
        short,
        last_post_at: lastPostAt,
        updated_at: updatedAt,
      });
      return;
    }
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }

  function all(sql, params) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    if (/^SELECT (?:key, value|\*)?\s*FROM settings/i.test(text)) {
      return [...settings.entries()].map(([key, value]) => ({ key, value }));
    }
    if (/^SELECT \* FROM periods ORDER BY starts_at DESC/i.test(text)) {
      return [...periods.values()].sort((a, b) =>
        String(b.starts_at).localeCompare(String(a.starts_at)),
      );
    }
    if (
      /^SELECT \* FROM period_entries WHERE period_id = \? ORDER BY subscribers DESC/i.test(
        text,
      )
    ) {
      return [...entries.values()]
        .filter((row) => row.period_id === params[0])
        .sort((a, b) => Number(b.subscribers) - Number(a.subscribers));
    }
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }

  function first(sql, params) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    if (/^SELECT \* FROM periods WHERE id = \?/i.test(text)) {
      return periods.get(params[0]) || null;
    }
    if (/^SELECT \* FROM periods WHERE status = 'active'/i.test(text)) {
      return (
        [...periods.values()].find((row) => row.status === "active") || null
      );
    }
    if (/^SELECT \* FROM periods ORDER BY starts_at DESC LIMIT 1/i.test(text)) {
      return (
        [...periods.values()].sort((a, b) =>
          String(b.starts_at).localeCompare(String(a.starts_at)),
        )[0] || null
      );
    }
    if (
      /^SELECT \* FROM period_entries WHERE period_id = \? AND channel_id = \?/i.test(
        text,
      )
    ) {
      return entries.get(`${params[0]}:${params[1]}`) || null;
    }
    throw new Error(`Unsupported SQL in fake D1: ${text}`);
  }

  return {
    prepare(sql) {
      let bound = [];
      return {
        __sql: sql,
        bind(...params) {
          bound = params;
          return this;
        },
        async run() {
          run(sql, bound);
          return { success: true };
        },
        async all() {
          return { results: all(sql, bound) };
        },
        async first() {
          return first(sql, bound);
        },
      };
    },
    async batch(statements) {
      for (const statement of statements) {
        await statement.run();
      }
    },
  };
}

function createD1Env(extra = {}) {
  return { DB: createFakeD1(), ...extra };
}

function callHandler(
  handler,
  {
    method = "GET",
    url = "/api/daily-fysc",
    headers = {},
    body,
    env = {},
  } = {},
) {
  return new Promise((resolve) => {
    const result = { statusCode: 200, headers: {}, body: null };
    const req = {
      method,
      url,
      headers: headers || {},
      env,
      body: body !== undefined ? body : {},
    };
    const res = {
      setHeader(name, value) {
        result.headers[name.toLowerCase()] = value;
      },
      writeHead(code) {
        result.statusCode = code;
      },
      end(payload) {
        result.body = payload ? JSON.parse(payload) : null;
        resolve(result);
      },
    };
    handler(req, res);
  });
}

test("period lifecycle: create, activate, end, roll", async () => {
  const env = createD1Env();
  const period = await store.createPeriod(env, {
    name: "Test Period",
    durationHours: 1,
  });
  assert.equal(period.status, "scheduled");
  const active = await store.activatePeriod(env, period.id);
  assert.equal(active.status, "active");

  const ended = await store.endPeriod(env, period.id);
  assert.equal(ended.status, "ended");

  // rollPeriods should open a new period once the previous one ended.
  const rolled = await store.rollPeriods(
    env,
    new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
  );
  assert.equal(rolled.created, true);
  assert.equal(rolled.period.status, "active");
  assert.equal(rolled.frequency, "daily");
});

test("host frequency blocks rolling until its interval elapses", async () => {
  const env = createD1Env();
  const period = await store.createPeriod(env, {
    name: "Freq",
    durationHours: 1,
  });
  await store.activatePeriod(env, period.id);
  await store.endPeriod(env, period.id);

  const soon = await store.rollPeriods(env, new Date(Date.now() + 60 * 1000));
  assert.equal(soon.created, false);
  assert.equal(soon.period, null);

  const later = await store.rollPeriods(
    env,
    new Date(Date.now() + 25 * 60 * 60 * 1000),
  );
  assert.equal(later.created, true);
});

test("setHostFrequency validates and persists", async () => {
  const env = createD1Env();
  const settings = await store.setHostFrequency(env, "8hours");
  assert.equal(settings.host_frequency, "8hours");
  await assert.rejects(
    () => store.setHostFrequency(env, "5minutes"),
    /hostFrequency/,
  );
});

test("admin access list gates the admin endpoint", async () => {
  const adminId = "admin-1";
  const env = createD1Env({ ADMIN_DISCORD_IDS: adminId });
  const session = {
    discordUserId: adminId,
    discordUsername: "Admin",
    connectedAt: new Date().toISOString(),
  };
  const token = getSessionExchangeToken(session, "test-secret");
  env.DISCORD_SESSION_SECRET = "test-secret";

  const ok = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/admin",
    headers: { authorization: `Bearer ${token}` },
    env,
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.admin, true);

  const forbidden = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/admin",
    headers: {
      authorization: `Bearer ${getSessionExchangeToken(
        { discordUserId: "someone-else", discordUsername: "Other" },
        "test-secret",
      )}`,
    },
    env,
  });
  assert.equal(forbidden.statusCode, 403);

  const unauthorized = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/admin",
    env,
  });
  assert.equal(unauthorized.statusCode, 401);
});

test("normal users only see their own subscriber count, admins see all", async () => {
  const adminId = "admin-1";
  const env = createD1Env({
    ADMIN_DISCORD_IDS: adminId,
    DISCORD_SESSION_SECRET: "test-secret",
  });
  const period = await store.createPeriod(env, {
    name: "Show",
    durationHours: 24,
  });
  await store.activatePeriod(env, period.id);

  // Two channels added through the simple endpoint.
  await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/add",
    body: { channelId: "UC_A", name: "Alpha", subscribers: 500 },
    env,
  });
  await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/add",
    body: { channelId: "UC_B", name: "Beta", subscribers: 900 },
    env,
  });

  const userToken = getSessionExchangeToken(
    { discordUserId: "UC_A", discordUsername: "User A" },
    "test-secret",
  );
  const userResponse = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc",
    headers: { authorization: `Bearer ${userToken}` },
    env,
  });
  assert.equal(userResponse.statusCode, 200);
  assert.equal(userResponse.body.admin, false);
  assert.equal(userResponse.body.entry.channelId, "UC_A");
  assert.equal(userResponse.body.entries, undefined);
  assert.equal("subscribers" in userResponse.body, false);

  const adminToken = getSessionExchangeToken(
    { discordUserId: adminId, discordUsername: "Admin" },
    "test-secret",
  );
  const adminResponse = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc",
    headers: { authorization: `Bearer ${adminToken}` },
    env,
  });
  assert.equal(adminResponse.body.admin, true);
  assert.equal(adminResponse.body.entries.length, 2);
});

test("post endpoint applies growth without weather or nation boosts", async () => {
  const env = createD1Env();
  const period = await store.createPeriod(env, {
    name: "Post",
    durationHours: 24,
  });
  await store.activatePeriod(env, period.id);
  await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/add",
    body: { channelId: "UC_POST", name: "Poster", subscribers: 100 },
    env,
  });

  const post = await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/post/UC_POST?commandId=short",
    env,
  });
  assert.equal(post.statusCode, 200);
  assert.equal(post.body.commandId, "short");
  assert.equal(post.body.commandMultiplier, 1.1);
  assert.equal(post.body.weatherBoost, undefined);
  assert.ok(
    post.body.addedGrowth >= 1000 * 1.1 && post.body.addedGrowth <= 5000 * 1.1,
  );
  assert.ok(post.body.subscribers >= 100);
});

test("add endpoint rejects unknown command/period states cleanly and works via query", async () => {
  const env = createD1Env();
  const noPeriod = await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/add",
    body: { channelId: "UC_X" },
    env,
  });
  assert.equal(noPeriod.statusCode, 409);

  await store.activatePeriod(
    env,
    (await store.createPeriod(env, { name: "Q", durationHours: 24 })).id,
  );
  const added = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/add?channelId=UC_QUERY&name=Query",
    env,
  });
  assert.equal(added.statusCode, 200);
  assert.equal(added.body.entry.channelId, "UC_QUERY");
});

test("daily FYSC subscriber count starts at 0 and does not inherit the main FYSC count", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://daily-fysc-test.example";
  // The main leaderboard has a huge subscriber count for this channel.
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          "discord-1": {
            userId: "discord-1",
            ytid: "UC_MAIN",
            youtubeChannelId: "UC_MAIN",
            name: "Main Name",
            youtubeName: "Main Name",
            image: "https://yt3.ggpht.com/main=s176",
            youtubeImage: "https://yt3.ggpht.com/main=s176",
            subscribers: 999999,
            growth: 5000,
            offlineduration: 0,
          },
        }),
      };
    }
    // YouTube profile fetch (name/avatar) — no subscriber count here.
    return { ok: false, status: 404 };
  };

  const env = createD1Env();
  await store.activatePeriod(
    env,
    (await store.createPeriod(env, { name: "Independent", durationHours: 24 })).id,
  );

  try {
    const added = await callHandler(dailyFysc, {
      method: "POST",
      url: "/api/daily-fysc/add",
      body: { channelId: "UC_MAIN" },
      env,
    });
    assert.equal(added.statusCode, 200);
    // Starts at 0 — NOT the 999,999 from the main leaderboard.
    assert.equal(added.body.entry.subscribers, 0);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("stream start/stop is reflected in stream-status and protected by token", async () => {
  const env = createD1Env({ DAILY_FYSC_STREAM_TOKEN: "stream-token" });
  const period = await store.createPeriod(env, {
    name: "Stream",
    durationHours: 24,
  });
  await store.activatePeriod(env, period.id);

  const denied = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/stream-status",
    env,
  });
  assert.equal(denied.statusCode, 403);

  await store.setPeriodStream(env, period.id, {
    url: "https://youtube.com/live/x",
  });
  const status = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/stream-status",
    headers: { "x-daily-fysc-token": "stream-token" },
    env,
  });
  assert.equal(status.statusCode, 200);
  assert.equal(status.body.shouldStream, true);
  assert.equal(status.body.streamUrl, "https://youtube.com/live/x");

  await store.stopPeriodStream(env, period.id);
  const stopped = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/stream-status",
    headers: { "x-daily-fysc-token": "stream-token" },
    env,
  });
  assert.equal(stopped.body.shouldStream, false);
});

test("stream data endpoint returns a channel that was just added", async () => {
  const env = createD1Env({ DAILY_FYSC_STREAM_TOKEN: "stream-token" });
  const period = await store.createPeriod(env, {
    name: "StreamData",
    durationHours: 24,
  });
  await store.activatePeriod(env, period.id);

  const added = await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/add",
    body: { channelId: "UC_ADDED", name: "Added Channel", subscribers: 1234 },
    env,
  });
  assert.equal(added.statusCode, 200);

  const stream = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/stream?token=stream-token",
    env,
  });
  assert.equal(stream.statusCode, 200);
  assert.equal(stream.body.period.id, period.id);
  const entry = stream.body.entries.find((item) => item.channelId === "UC_ADDED");
  assert.ok(entry, "added channel should appear in stream data");
  assert.equal(entry.name, "Added Channel");
});

test("stream lasts the admin-set duration and stops automatically when it elapses", async () => {
  const env = createD1Env();
  const period = await store.createPeriod(env, { name: "Timed", durationHours: 24 });
  await store.activatePeriod(env, period.id);

  const started = await store.setPeriodStream(env, period.id, {
    url: "https://youtube.com/live/timed",
    durationHours: 1.5,
  });
  assert.equal(started.streamDurationHours, 1.5);
  assert.ok(started.streamEndsAt);
  assert.equal(store.isStreamLive(started), true);

  // One minute before the end the stream is still live.
  const beforeEnd = new Date(new Date(started.streamEndsAt).getTime() - 60 * 1000);
  assert.equal(store.isStreamLive(started, beforeEnd), true);

  // At/after the end time it stops automatically.
  const atEnd = new Date(started.streamEndsAt);
  assert.equal(store.isStreamLive(started, atEnd), false);
  const afterEnd = new Date(new Date(started.streamEndsAt).getTime() + 1000);
  assert.equal(store.isStreamLive(started, afterEnd), false);
});

test("admin start-stream accepts durationHours and stream-status exposes the end time", async () => {
  const adminId = "admin-1";
  const env = createD1Env({
    ADMIN_DISCORD_IDS: adminId,
    DISCORD_SESSION_SECRET: "test-secret",
    DAILY_FYSC_STREAM_TOKEN: "stream-token",
  });
  const period = await store.createPeriod(env, { name: "AdminTimed", durationHours: 24 });
  await store.activatePeriod(env, period.id);

  const token = getSessionExchangeToken(
    { discordUserId: adminId, discordUsername: "Admin" },
    "test-secret",
  );
  const start = await callHandler(dailyFysc, {
    method: "POST",
    url: "/api/daily-fysc/admin",
    headers: { authorization: `Bearer ${token}` },
    body: { action: "start-stream", periodId: period.id, durationHours: 3, streamUrl: "https://youtube.com/live/a" },
    env,
  });
  assert.equal(start.statusCode, 200);
  assert.equal(start.body.stream.shouldStream, true);
  assert.equal(start.body.stream.streamDurationHours, 3);
  assert.ok(start.body.stream.streamEndsAt);

  const status = await callHandler(dailyFysc, {
    method: "GET",
    url: "/api/daily-fysc/stream-status",
    headers: { "x-daily-fysc-token": "stream-token" },
    env,
  });
  assert.equal(status.body.streamDurationHours, 3);
  assert.equal(status.body.streamEndsAt, start.body.stream.streamEndsAt);
  assert.equal(status.body.shouldStream, true);
});
