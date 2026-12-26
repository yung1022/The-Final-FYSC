const test = require("node:test");
const assert = require("node:assert/strict");
const leaderboard = require("../../server-handlers/leaderboard.js");

test("PUT /api/leaderboard/:userId applies the request name even when the entry belongs to a YouTube channel", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://leaderboard-name-test.example";
  const patched = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (
      url.endsWith("/leaderboard/user-1.json") &&
      (options.method || "GET") === "GET"
    ) {
      return {
        ok: true,
        json: async () => ({
          id: "user-1",
          userId: "user-1",
          name: "Old YouTube Name",
          youtubeName: "Old YouTube Name",
          youtubeChannelId: "UC123",
          ytid: "UC123",
          subscribers: 100,
        }),
      };
    }
    if (
      url.endsWith("/leaderboard/user-1.json") &&
      options.method === "PATCH"
    ) {
      patched.push(JSON.parse(options.body));
      return { ok: true };
    }
    throw new Error(`Unexpected fetch ${options.method || "GET"} ${url}`);
  };

  let statusCode;
  let body;
  const req = {
    method: "PUT",
    url: "/api/leaderboard/user-1",
    headers: {},
    body: {
      name: "New Discord Name",
      image: null,
      subscribers: 100,
      offlineduration: 0,
    },
  };
  const res = {
    setHeader() {},
    writeHead(code) {
      statusCode = code;
    },
    end(payload) {
      body = JSON.parse(payload);
    },
  };

  try {
    await leaderboard(req, res);
    assert.equal(statusCode, 200);
    assert.equal(patched.length, 1);
    assert.equal(patched[0].name, "New Discord Name");
    assert.equal(patched[0].youtubeName, "Old YouTube Name");
    assert.equal(body.entry.name, "New Discord Name");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("PUT /api/leaderboard/:userId keeps the stored YouTube name when the request omits a name", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://leaderboard-name-test.example";
  const patched = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (
      url.endsWith("/leaderboard/user-2.json") &&
      (options.method || "GET") === "GET"
    ) {
      return {
        ok: true,
        json: async () => ({
          id: "user-2",
          userId: "user-2",
          name: "Old YouTube Name",
          youtubeName: "Old YouTube Name",
          youtubeChannelId: "UC456",
          ytid: "UC456",
          subscribers: 100,
        }),
      };
    }
    if (
      url.endsWith("/leaderboard/user-2.json") &&
      options.method === "PATCH"
    ) {
      patched.push(JSON.parse(options.body));
      return { ok: true };
    }
    throw new Error(`Unexpected fetch ${options.method || "GET"} ${url}`);
  };

  const req = {
    method: "PUT",
    url: "/api/leaderboard/user-2",
    headers: {},
    body: { subscribers: 100, offlineduration: 0 },
  };
  const res = {
    setHeader() {},
    writeHead() {},
    end() {},
  };

  try {
    await leaderboard(req, res);
    assert.equal(patched.length, 1);
    assert.equal(patched[0].name, "Old YouTube Name");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("PUT /api/leaderboard/:userId keeps the Discord avatar instead of switching to the YouTube pfp", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://leaderboard-avatar-test.example";
  const patched = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (
      url.endsWith("/leaderboard/user-3.json") &&
      (options.method || "GET") === "GET"
    ) {
      return {
        ok: true,
        json: async () => ({
          id: "user-3",
          userId: "user-3",
          name: "Discord Name",
          image: "https://cdn.discordapp.com/avatars/user-3.png",
          youtubeName: "YT Channel",
          youtubeImage: "https://yt3.ggpht.com/channel=s176-c-k-k",
          youtubeChannelId: "UC789",
          ytid: "UC789",
          subscribers: 100,
        }),
      };
    }
    if (
      url.endsWith("/leaderboard/user-3.json") &&
      options.method === "PATCH"
    ) {
      patched.push(JSON.parse(options.body));
      return { ok: true };
    }
    throw new Error(`Unexpected fetch ${options.method || "GET"} ${url}`);
  };

  const req = {
    method: "PUT",
    url: "/api/leaderboard/user-3",
    headers: {},
    body: {
      name: "Discord Name",
      image: "https://cdn.discordapp.com/avatars/user-3.png",
      subscribers: 100,
      offlineduration: 0,
    },
  };
  const res = { setHeader() {}, writeHead() {}, end() {} };

  try {
    await leaderboard(req, res);
    assert.equal(patched.length, 1);
    assert.equal(
      patched[0].image,
      "https://cdn.discordapp.com/avatars/user-3.png",
    );
    assert.equal(patched[0].youtubeImage, "https://yt3.ggpht.com/channel=s176-c-k-k");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
