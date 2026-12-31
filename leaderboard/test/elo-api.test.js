const test = require("node:test");
const assert = require("node:assert/strict");
const eloHandler = require("../../server-handlers/elo.js");

function createFakeD1() {
  const rows = new Map(); // key: `${channelId}:${snappedAt}` -> row
  const norm = (s) => String(s).replace(/\s+/g, " ").trim();
  return {
    _rows: rows,
    prepare(sql) {
      let bound = [];
      const text = norm(sql);
      return {
        bind(...params) {
          bound = params;
          return this;
        },
        async run() {
          if (
            /^CREATE TABLE IF NOT EXISTS/i.test(text) ||
            /^CREATE INDEX IF NOT EXISTS/i.test(text)
          )
            return { success: true };
          if (/^INSERT (?:OR IGNORE )?INTO sub_history \(/i.test(text)) {
            const [channelId, snappedAt, subscribers, name, image] = bound;
            const key = `${channelId}:${snappedAt}`;
            // INSERT OR IGNORE keeps an existing row.
            if (/^INSERT OR IGNORE/i.test(text) && rows.has(key)) {
              return { success: true };
            }
            rows.set(key, {
              channel_id: channelId,
              snapped_at: snappedAt,
              subscribers,
              name,
              image,
            });
            return { success: true };
          }
          if (/^INSERT INTO sub_history_meta/i.test(text))
            return { success: true };
          if (/^DELETE FROM sub_history WHERE snapped_at = \?/i.test(text)) {
            const bucket = bound[0];
            for (const [key, row] of [...rows.entries()]) {
              if (row.snapped_at === bucket) rows.delete(key);
            }
            return { success: true };
          }
          throw new Error(`Unsupported run SQL: ${text}`);
        },
        async all() {
          if (
            /^SELECT channel_id, snapped_at, subscribers, name, image FROM sub_history ORDER BY/i.test(
              text,
            )
          ) {
            return {
              results: [...rows.values()].sort(
                (a, b) =>
                  a.snapped_at.localeCompare(b.snapped_at) ||
                  a.channel_id.localeCompare(b.channel_id),
              ),
            };
          }
          throw new Error(`Unsupported all SQL: ${text}`);
        },
        async first() {
          return null;
        },
      };
    },
    async batch(statements) {
      for (const s of statements) await s.run();
    },
  };
}

function callHandler(reqObj, env) {
  return new Promise((resolve) => {
    const result = { statusCode: 200, body: null, headers: {} };
    const req = { method: "GET", url: "/api/elo", headers: {}, env, ...reqObj };
    const res = {
      setHeader(name, value) {
        result.headers[String(name).toLowerCase()] = value;
      },
      writeHead(code, fields) {
        result.statusCode = code;
        if (fields && typeof fields === "object") {
          for (const [k, v] of Object.entries(fields)) {
            result.headers[k.toLowerCase()] = v;
          }
        }
      },
      end(payload) {
        if (!payload) {
          result.body = null;
        } else {
          try {
            result.body = JSON.parse(payload);
          } catch (_) {
            result.body = payload; // non-JSON (e.g. CSV)
          }
        }
        resolve(result);
      },
    };
    eloHandler(req, res);
  });
}

test("snapshotFromLeaderboard writes hours and /api/elo returns the strict zero-sum leaderboard", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: {
            userId: "a",
            ytid: "UC_A",
            name: "Alpha",
            subscribers: 1000,
            youtubeName: "Alpha",
          },
          b: {
            userId: "b",
            ytid: "UC_B",
            name: "Beta",
            subscribers: 2000,
            youtubeName: "Beta",
          },
        }),
      };
    }
    return { ok: false, status: 404 };
  };

  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(
      env,
      new Date("2026-01-01T13:10:00.000Z"),
    );
    await eloHandler.snapshotFromLeaderboard(
      env,
      new Date("2026-01-01T14:05:00.000Z"),
    );

    const res = await callHandler({ method: "GET", url: "/api/elo" }, env);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.poolMode, "zerosum");
    assert.equal(res.body.entries.length, 2);
    const pool = res.body.entries.reduce((s, e) => s + e.elo, 0);
    assert.ok(Math.abs(pool - 2400) < 0.5, `pool ${pool}`);
    assert.equal(res.body.entries[0].rank, 1);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("snapshot records the DISPLAYED subscribers (offline growth + yt subs), not just stored", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-test.example";
  const snapDate = new Date("2026-01-01T13:00:00.000Z");
  const nowUnix = Math.floor(snapDate.getTime() / 1000);
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: {
            userId: "a",
            ytid: "UC_A",
            name: "Alpha",
            youtubeName: "Alpha",
            // stored 1000 + tempsub 250 + yt pending (fully accrued -> 500)
            // + offline growth fully accrued (-> 300) = 2050
            subscribers: 1000,
            tempsub: 250,
            ytgrowth: 500,
            ytofflineduration: nowUnix - 10000000, // long ago => fully accrued
            growth: 300,
            offlineduration: nowUnix - 10000000,
          },
        }),
      };
    }
    return { ok: false, status: 404 };
  };

  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, snapDate);
    const res = await callHandler({ method: "GET", url: "/api/elo" }, env);
    assert.equal(res.statusCode, 200);
    const entry = res.body.entries[0];
    // Displayed subscribers (2050), NOT the raw stored 1000.
    assert.equal(entry.subscribers, 2050);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("snapshot uses the Discord name/avatar like the stats panel (falls back to YouTube when missing)", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: {
            userId: "a",
            ytid: "UC_A",
            // Discord identity present
            name: "Discord Alpha",
            image: "https://cdn.discordapp.com/avatars/a.png",
            youtubeName: "YT Alpha",
            youtubeImage: "https://yt3.ggpht.com/alpha=s176",
            subscribers: 1000,
          },
          b: {
            userId: "b",
            ytid: "UC_B",
            // No Discord name/image -> falls back to YouTube
            youtubeName: "YT Beta",
            youtubeImage: "https://yt3.ggpht.com/beta=s176",
            subscribers: 2000,
          },
        }),
      };
    }
    return { ok: false, status: 404 };
  };

  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:10:00.000Z"));
    const res = await callHandler({ method: "GET", url: "/api/elo" }, env);
    assert.equal(res.statusCode, 200);
    const a = res.body.entries.find((e) => e.channelId === "UC_A");
    const b = res.body.entries.find((e) => e.channelId === "UC_B");
    // Discord wins for A
    assert.equal(a.name, "Discord Alpha");
    assert.equal(a.image, "https://cdn.discordapp.com/avatars/a.png");
    // Falls back to YouTube for B
    assert.equal(b.name, "YT Beta");
    assert.equal(b.image, "https://yt3.ggpht.com/beta=s176");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("snapshot endpoint is protected by token", async () => {
  const env = { DB: createFakeD1(), DAILY_FYSC_STREAM_TOKEN: "tok" };
  const denied = await callHandler(
    { method: "POST", url: "/api/elo/snapshot" },
    env,
  );
  assert.equal(denied.statusCode, 403);
});

test("gains endpoints return hourly and daily arrays", async () => {
  const env = { DB: createFakeD1() };
  const hourly = await callHandler(
    { method: "GET", url: "/api/elo/hourly-gain" },
    env,
  );
  assert.equal(hourly.statusCode, 200);
  assert.ok(Array.isArray(hourly.body.gains));
  const daily = await callHandler(
    { method: "GET", url: "/api/elo/daily-gain" },
    env,
  );
  assert.equal(daily.statusCode, 200);
  assert.ok(Array.isArray(daily.body.gains));
  const gains = await callHandler(
    { method: "GET", url: "/api/elo/gains" },
    env,
  );
  assert.equal(gains.statusCode, 200);
  assert.ok(Array.isArray(gains.body.hourly));
  assert.ok(Array.isArray(gains.body.daily));
});

test("per-user endpoint returns displayed subs, rank, rank/subs/elo hourly history", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-user-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "discord-a", ytid: "UC_A", name: "Alpha", image: "https://cdn.discordapp.com/a.png", subscribers: 1000 },
          b: { userId: "discord-b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };

  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    // After first snapshot mutate B's subscribers so the 14:00 snapshot differs.
    global.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/leaderboard.json")) {
        return {
          ok: true,
          json: async () => ({
            a: { userId: "discord-a", ytid: "UC_A", name: "Alpha", image: "https://cdn.discordapp.com/a.png", subscribers: 1000 },
            b: { userId: "discord-b", ytid: "UC_B", name: "Beta", subscribers: 3500 },
          }),
        };
      }
      return { ok: false, status: 404 };
    };
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T14:00:00.000Z"));

    const res = await callHandler({ method: "GET", url: "/api/elo/user?channelId=UC_A" }, env);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.found, true);
    assert.equal(res.body.name, "Alpha");
    assert.equal(res.body.image, "https://cdn.discordapp.com/a.png");
    assert.equal(res.body.latest.subscribers, 1000);
    assert.equal(typeof res.body.latest.rank, "number");
    assert.equal(typeof res.body.latest.elo, "number");
    assert.equal(res.body.history.length, 2);
    for (const p of res.body.history) {
      assert.ok(p.at && typeof p.subscribers === "number" && typeof p.elo === "number" && typeof p.rank === "number");
    }

    // Also resolvable via /api/elo/user/UC_A
    const res2 = await callHandler({ method: "GET", url: "/api/elo/user/UC_A" }, env);
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.channelId, "UC_A");

    // Unknown channel -> 404
    const missing = await callHandler({ method: "GET", url: "/api/elo/user/NOPE" }, env);
    assert.equal(missing.statusCode, 404);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("per-user endpoint accepts a Discord userId and resolves to its channel id", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-user-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "discord-a", ytid: "UC_A", name: "Alpha", subscribers: 1000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    const res = await callHandler({ method: "GET", url: "/api/elo/user?userId=discord-a" }, env);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.channelId, "UC_A");
    assert.equal(res.body.found, true);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("per-user endpoint returns both ranks and refreshes name/avatar from the current Discord identity", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-user-test.example";
  const originalRead = global.fetch;

  // First snapshot: old Discord name/avatar.
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: {
            userId: "discord-a",
            ytid: "UC_A",
            name: "Old Discord Name",
            image: "https://cdn.discordapp.com/old.png",
            youtubeName: "YT Name",
            youtubeImage: "https://yt3.ggpht.com/yt.png",
            subscribers: 1000,
          },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));

    // Now the Discord user renames + changes avatar AFTER the snapshot.
    global.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/leaderboard.json")) {
        return {
          ok: true,
          json: async () => ({
            a: {
              userId: "discord-a",
              ytid: "UC_A",
              name: "New Discord Name",
              image: "https://cdn.discordapp.com/new.png",
              youtubeName: "YT Name",
              youtubeImage: "https://yt3.ggpht.com/yt.png",
              subscribers: 1000,
            },
          }),
        };
      }
      return { ok: false, status: 404 };
    };

    const res = await callHandler({ method: "GET", url: "/api/elo/user?channelId=UC_A" }, env);
    assert.equal(res.statusCode, 200);
    // Current Discord identity wins over the stale snapshot.
    assert.equal(res.body.name, "New Discord Name");
    assert.equal(res.body.image, "https://cdn.discordapp.com/new.png");
    // Both ranks are present.
    assert.equal(typeof res.body.latest.rank, "number");
    assert.equal(typeof res.body.latest.subscribersRank, "number");
    assert.equal(typeof res.body.history[0].subscribersRank, "number");
  } finally {
    global.fetch = originalRead;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("CSV export returns a per-user hourly elo + subscriber history with header row", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-csv-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "discord-a", ytid: "UC_A", name: "Alpha", subscribers: 1000 },
          b: { userId: "discord-b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    global.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/leaderboard.json")) {
        return {
          ok: true,
          json: async () => ({
            a: { userId: "discord-a", ytid: "UC_A", name: "Alpha", subscribers: 1500 },
            b: { userId: "discord-b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
          }),
        };
      }
      return { ok: false, status: 404 };
    };
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T14:00:00.000Z"));

    const res = await callHandler(
      { method: "GET", url: "/api/elo/user/elo.csv?channelId=UC_A" },
      env,
    );
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/csv/);
    const lines = String(res.body).trim().split("\n");
    // Matrix layout: date column + one column named after the channel.
    assert.equal(lines[0], "date,Alpha");
    assert.equal(lines.length, 3);
    assert.ok(lines[1].startsWith("2026-01-01T13:00:00.000Z,"));
    assert.ok(lines[2].startsWith("2026-01-01T14:00:00.000Z,"));

    // Separate subscriber-history CSV for the same channel.
    const subsRes = await callHandler(
      { method: "GET", url: "/api/elo/user/subs.csv?channelId=UC_A" },
      env,
    );
    assert.equal(subsRes.statusCode, 200);
    const subsLines = String(subsRes.body).trim().split("\n");
    assert.equal(subsLines[0], "date,Alpha");
    assert.equal(subsLines[1], "2026-01-01T13:00:00.000Z,1000");
    assert.equal(subsLines[2], "2026-01-01T14:00:00.000Z,1500");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("purge-first endpoint deletes the earliest snapshot bucket (token protected)", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-purge-test.example";
  global.fetch = async (input) => {
    if (String(input).endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "a", ytid: "UC_A", subscribers: 1000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1(), DAILY_FYSC_STREAM_TOKEN: "tok" };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T14:00:00.000Z"));
    assert.equal(env.DB._rows.size, 2);

    const denied = await callHandler({ method: "POST", url: "/api/elo/purge-first" }, env);
    assert.equal(denied.statusCode, 403);

    const res = await callHandler(
      { method: "POST", url: "/api/elo/purge-first?token=tok" },
      env,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.deletedFirstSnapshot, "2026-01-01T13:00:00.000Z");
    // Only the 14:00 bucket remains.
    const remaining = [...env.DB._rows.values()].map((r) => r.snapped_at);
    assert.deepEqual(remaining, ["2026-01-01T14:00:00.000Z"]);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("all-users CSV returns every channel's hourly elo + subscriber history", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-allcsv-test.example";
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "a", ytid: "UC_A", name: "Alpha, Inc", subscribers: 1000 },
          b: { userId: "b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    // Second snapshot: Alpha grows to 1500.
    global.fetch = async (input) => {
      if (String(input).endsWith("/leaderboard.json")) {
        return {
          ok: true,
          json: async () => ({
            a: { userId: "a", ytid: "UC_A", name: "Alpha, Inc", subscribers: 1500 },
            b: { userId: "b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
          }),
        };
      }
      return { ok: false, status: 404 };
    };
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T14:00:00.000Z"));

    // Elo CSV (all users): channel names across the top, dates down the left.
    const res = await callHandler({ method: "GET", url: "/api/elo/elo.csv" }, env);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/csv/);
    const lines = String(res.body).trim().split("\n");
    // Channel columns appear in the order they first appear (Elo-sorted first
    // snapshot: Beta first, then "Alpha, Inc" quoted because of the comma).
    assert.equal(lines[0], 'date,Beta,"Alpha, Inc"');
    // 2 snapshots + header row.
    assert.equal(lines.length, 3);
    assert.ok(lines[1].startsWith("2026-01-01T13:00:00.000Z,"));
    assert.ok(lines[2].startsWith("2026-01-01T14:00:00.000Z,"));

    // Subscriber-history CSV (all users) is a separate file, same matrix layout.
    const subsRes = await callHandler({ method: "GET", url: "/api/elo/subs.csv" }, env);
    assert.equal(subsRes.statusCode, 200);
    const subsLines = String(subsRes.body).trim().split("\n");
    assert.equal(subsLines[0], 'date,Beta,"Alpha, Inc"');
    // Beta is 2000 both hours; Alpha, Inc is 1000 then 1500.
    assert.equal(subsLines[1], "2026-01-01T13:00:00.000Z,2000,1000");
    assert.equal(subsLines[2], "2026-01-01T14:00:00.000Z,2000,1500");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
test("snapshot repairs a previously glitched partial bucket by carrying channels forward", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-repair-test.example";
  global.fetch = async (input) => {
    if (String(input).endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "a", ytid: "UC_A", name: "Alpha", subscribers: 1000 },
          b: { userId: "b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
          c: { userId: "c", ytid: "UC_C", name: "Gamma", subscribers: 3000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    // Seed a full 13:00 bucket ...
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    // ... then simulate a glitched 14:00 bucket with only ONE channel recorded.
    env.DB._rows.set("UC_A:2026-01-01T14:00:00.000Z", {
      channel_id: "UC_A",
      snapped_at: "2026-01-01T14:00:00.000Z",
      subscribers: 1500,
      name: "Alpha",
      image: null,
    });
    // Next snapshot at 15:00 should repair the partial 14:00 bucket.
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T15:00:00.000Z"));

    const at14 = [...env.DB._rows.values()].filter(
      (r) => r.snapped_at === "2026-01-01T14:00:00.000Z",
    );
    // All 3 channels now present in the 14:00 bucket (2 were filled in).
    assert.equal(at14.length, 3);
    const missingBeta = at14.find((r) => r.channel_id === "UC_B");
    assert.ok(missingBeta, "UC_B should be filled in the repaired bucket");
    // Carried forward from 13:00 (2000).
    assert.equal(missingBeta.subscribers, 2000);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("snapshot backfills skipped (missing) hours by carrying values forward", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-backfill-test.example";
  global.fetch = async (input) => {
    if (String(input).endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "a", ytid: "UC_A", name: "Alpha", subscribers: 1000 },
          b: { userId: "b", ytid: "UC_B", name: "Beta", subscribers: 2000 },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    // Snapshot at 13:00, then at 16:00 (missing 14:00 and 15:00 — the cron was skipped).
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T16:00:00.000Z"));

    const buckets = [...new Set([...env.DB._rows.values()].map((r) => r.snapped_at))].sort();
    assert.deepEqual(buckets, [
      "2026-01-01T13:00:00.000Z",
      "2026-01-01T14:00:00.000Z",
      "2026-01-01T15:00:00.000Z",
      "2026-01-01T16:00:00.000Z",
    ]);
    for (const missing of ["2026-01-01T14:00:00.000Z", "2026-01-01T15:00:00.000Z"]) {
      const rows = [...env.DB._rows.values()].filter((r) => r.snapped_at === missing);
      assert.equal(rows.length, 2, `both channels backfilled at ${missing}`);
      const a = rows.find((r) => r.channel_id === "UC_A");
      assert.equal(a.subscribers, 1000); // carried forward
    }
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
test("snapshot interpolates missing hours once a new value is recorded", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://elo-interpolate-test.example";
  let alphaSubs = 1000;
  global.fetch = async (input) => {
    if (String(input).endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          a: { userId: "a", ytid: "UC_A", name: "Alpha", subscribers: alphaSubs },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  const env = { DB: createFakeD1() };
  try {
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T13:00:00.000Z"));
    // 14:00 and 15:00 missing (e.g. D1 limit); next recorded value at 16:00.
    alphaSubs = 1600;
    await eloHandler.snapshotFromLeaderboard(env, new Date("2026-01-01T16:00:00.000Z"));
    const at = (iso) => [...env.DB._rows.values()].find((r) => r.snapped_at === iso);
    assert.equal(at("2026-01-01T14:00:00.000Z").subscribers, 1200);
    assert.equal(at("2026-01-01T15:00:00.000Z").subscribers, 1400);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
