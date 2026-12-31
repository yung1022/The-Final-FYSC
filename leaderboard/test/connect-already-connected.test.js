const test = require("node:test");
const assert = require("node:assert/strict");
const connectHandler = require("../../server-handlers/connect/[connectId]");

function createFakeFirebase(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    fetch: async (input, options = {}) => {
      const url = String(input);
      const match =
        /\/(leaderboard|youtube-connections)\/([^/.]+?)\.json(?:\?.*)?$/.exec(
          url,
        );
      const pathKey = match
        ? `${match[1]}/${decodeURIComponent(match[2])}`
        : null;
      if (url.endsWith("/leaderboard.json")) {
        const out = {};
        for (const [k, v] of store.entries()) {
          if (k.startsWith("leaderboard/")) out[k.slice(12)] = v;
        }
        return {
          ok: true,
          text: async () => JSON.stringify(out),
          json: async () => out,
        };
      }
      if (!pathKey) {
        return { ok: true, text: async () => "", json: async () => null };
      }
      const method = (options.method || "GET").toUpperCase();
      if (method === "PUT") {
        const body = options.body ? JSON.parse(options.body) : null;
        if (body === null) store.delete(pathKey);
        else store.set(pathKey, body);
        return { ok: true, text: async () => "", json: async () => body };
      }
      const value = store.get(pathKey) ?? null;
      return {
        ok: true,
        text: async () => (value == null ? "" : JSON.stringify(value)),
        json: async () => value,
      };
    },
  };
}

function callConnect(env, { method = "GET", url, body, headers = {} } = {}) {
  const prev = process.env.FIREBASE_DB_URL;
  if (env?.FIREBASE_DB_URL) process.env.FIREBASE_DB_URL = env.FIREBASE_DB_URL;
  return new Promise((resolve) => {
    const result = { statusCode: 200, body: null };
    const req = { method, url, headers, env, body: body ?? {} };
    const res = {
      setHeader() {},
      writeHead(code) {
        result.statusCode = code;
      },
      end(payload) {
        result.body = payload ? JSON.parse(payload) : null;
        if (prev === undefined) delete process.env.FIREBASE_DB_URL;
        else process.env.FIREBASE_DB_URL = prev;
        resolve(result);
      },
    };
    connectHandler(req, res);
  });
}

test("youtube-only connect aborts when the channel is already in the database", async () => {
  const fb = createFakeFirebase({
    "leaderboard/UC_EXISTING": {
      userId: "UC_EXISTING",
      ytid: "UC_EXISTING",
      discordUserId: null,
      subscribers: 5000,
    },
    "youtube-connections/CONNECT1": {
      connectId: "CONNECT1",
      discordUserId: null,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    },
  });
  const originalFetch = global.fetch;
  global.fetch = fb.fetch;
  try {
    const res = await callConnect(
      { FIREBASE_DB_URL: "https://fb.test" },
      { method: "GET", url: "/api/connect/CONNECT1?channel=UC_EXISTING" },
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.alreadyConnected, true);
    // The existing entry must be left untouched.
    assert.equal(fb._store.get("leaderboard/UC_EXISTING").subscribers, 5000);
  } finally {
    global.fetch = originalFetch;
  }
});

test("discord connect aborts when the Discord user already has a channel linked", async () => {
  const fb = createFakeFirebase({
    "leaderboard/discord-user": {
      userId: "discord-user",
      ytid: "UC_OLD",
      youtubeChannelId: "UC_OLD",
      subscribers: 100,
    },
    "youtube-connections/CONNECT2": {
      connectId: "CONNECT2",
      discordUserId: "discord-user",
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    },
  });
  const originalFetch = global.fetch;
  global.fetch = fb.fetch;
  try {
    const res = await callConnect(
      { FIREBASE_DB_URL: "https://fb.test" },
      { method: "GET", url: "/api/connect/CONNECT2?channel=UC_NEW" },
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.alreadyConnected, true);
    assert.equal(res.body.existingChannel, "UC_OLD");
    // Old channel unchanged.
    assert.equal(fb._store.get("leaderboard/discord-user").ytid, "UC_OLD");
  } finally {
    global.fetch = originalFetch;
  }
});

test("youtube-only connect still works when not in the database yet", async () => {
  const fb = createFakeFirebase({
    "youtube-connections/CONNECT3": {
      connectId: "CONNECT3",
      discordUserId: null,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    },
  });
  const originalFetch = global.fetch;
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.includes("youtube.com/channel/")) {
      return {
        ok: true,
        text: async () =>
          '<meta content="New Channel - YouTube" property="og:title">',
      };
    }
    return fb.fetch(input, options);
  };
  try {
    const res = await callConnect(
      { FIREBASE_DB_URL: "https://fb.test" },
      { method: "GET", url: "/api/connect/CONNECT3?channel=UC_BRAND_NEW" },
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.youtubeOnly, true);
    assert.ok(fb._store.get("leaderboard/UC_BRAND_NEW"));
  } finally {
    global.fetch = originalFetch;
  }
});
test("migrating a YouTube-only channel to Discord keeps its history under the channel key", async () => {
  const eloStore = require("../../server-handlers/lib/elo-store.js");
  const rows = new Map();
  const db = {
    prepare(sql) {
      let bound = [];
      const text = String(sql).replace(/\s+/g, " ").trim();
      return {
        bind(...params) { bound = params; return this; },
        async run() {
          if (/^CREATE TABLE IF NOT EXISTS/i.test(text) || /^CREATE INDEX IF NOT EXISTS/i.test(text)) return { success: true };
          if (/^INSERT OR IGNORE INTO sub_history .* SELECT/i.test(text)) {
            for (const r of [...rows.values()]) {
              if (r.channel_id !== bound[1]) continue;
              const key = `${bound[0]}:${r.snapped_at}`;
              if (!rows.has(key)) rows.set(key, { ...r, channel_id: bound[0] });
            }
            return { success: true };
          }
          if (/^INSERT OR IGNORE INTO sub_history/i.test(text)) {
            const key = `${bound[0]}:${bound[1]}`;
            if (!rows.has(key)) rows.set(key, { channel_id: bound[0], snapped_at: bound[1], subscribers: bound[2], name: bound[3], image: bound[4] });
            return { success: true };
          }
          if (/^INSERT INTO sub_history/i.test(text)) {
            const key = `${bound[0]}:${bound[1]}`;
            rows.set(key, { channel_id: bound[0], snapped_at: bound[1], subscribers: bound[2], name: bound[3], image: bound[4] });
            return { success: true };
          }
          if (/^DELETE FROM sub_history WHERE channel_id = \?/i.test(text)) {
            for (const [k, r] of [...rows.entries()]) if (r.channel_id === bound[0]) rows.delete(k);
            return { success: true };
          }
          throw new Error(`Unsupported run SQL: ${text}`);
        },
        async all() {
          if (/^SELECT channel_id, snapped_at, subscribers, name, image FROM sub_history ORDER BY/i.test(text)) {
            return { results: [...rows.values()].sort((a, b) => a.snapped_at.localeCompare(b.snapped_at)) };
          }
          throw new Error(`Unsupported all SQL: ${text}`);
        },
        async first() {
          if (/^SELECT COUNT\(\*\) AS c FROM sub_history WHERE channel_id = \?/i.test(text)) {
            return { c: [...rows.values()].filter((r) => r.channel_id === bound[0]).length };
          }
          return null;
        },
      };
    },
    async batch(statements) { for (const s of statements) await s.run(); },
  };
  const env = { DB: db };

  // Elo history was recorded under the old identity (Discord userId) for this channel.
  rows.set("discord-user:2026-01-01T13:00:00.000Z", {
    channel_id: "discord-user",
    snapped_at: "2026-01-01T13:00:00.000Z",
    subscribers: 5000,
    name: "Old",
    image: null,
  });

  const moved = await eloStore.relocateChannelHistory(env, "discord-user", "UC_OLD");
  assert.equal(moved, 1);
  const after = [...rows.values()];
  assert.equal(after.length, 1);
  assert.equal(after[0].channel_id, "UC_OLD");
  assert.equal(after[0].subscribers, 5000);
});