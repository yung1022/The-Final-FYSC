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
