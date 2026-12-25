const test = require("node:test");
const assert = require("node:assert/strict");
const leaderboard = require("../../server-handlers/leaderboard.js");

function withEnv(name, value, fn) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
}

test("refreshes entries whose YouTube profile came from the scrape fallback via the Data API", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://backfill-test.example";
  const patched = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          "fallback-user": {
            userId: "fallback-user",
            name: "Scraped Name",
            image: "https://yt3.ggpht.com/old=s176",
            youtubeName: "Scraped Name",
            youtubeImage: "https://yt3.ggpht.com/old=s176",
            youtubeChannelId: "UC_OLD",
            ytid: "UC_OLD",
          },
          "api-user": {
            userId: "api-user",
            name: "API Name",
            youtubeName: "API Name",
            youtubeProfileSource: "api",
            youtubeChannelId: "UC_NEW",
            ytid: "UC_NEW",
          },
          "no-channel": { userId: "no-channel", name: "Nobody" },
        }),
      };
    }
    if (url.includes("/youtube/v3/channels") && url.includes("id=UC_OLD")) {
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              snippet: {
                title: "Official Name",
                thumbnails: {
                  high: {
                    url: "https://yt3.ggpht.com/official=s800-c-k-c0x00ffffff-no-rj",
                  },
                },
              },
            },
          ],
        }),
      };
    }
    if (
      url.endsWith("/leaderboard/fallback-user.json") &&
      options.method === "PATCH"
    ) {
      patched.push(JSON.parse(options.body));
      return { ok: true };
    }
    throw new Error(`Unexpected fetch ${options.method || "GET"} ${url}`);
  };

  try {
    await withEnv("YOUTUBE_API_KEY", "test-key", async () => {
      const refreshed = await leaderboard.refreshFallbackYouTubeProfiles();
      assert.deepEqual(refreshed, ["UC_OLD"]);
    });
    assert.equal(patched.length, 1);
    assert.equal(patched[0].youtubeName, "Official Name");
    assert.equal(
      patched[0].youtubeImage,
      "https://yt3.ggpht.com/official=s176-c-k-k",
    );
    assert.equal(patched[0].youtubeProfileSource, "api");
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test("does not overwrite a Discord display name when backfilling a YouTube profile", async () => {
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  process.env.FIREBASE_DB_URL = "https://backfill-test.example";
  const patched = [];
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.endsWith("/leaderboard.json")) {
      return {
        ok: true,
        json: async () => ({
          "discord-user": {
            userId: "discord-user",
            name: "DiscordDisplayName",
            image: "https://cdn.discordapp.com/avatar.png",
            youtubeName: "Scraped Name",
            youtubeImage: "https://yt3.ggpht.com/old=s176",
            youtubeChannelId: "UC_OLD",
            ytid: "UC_OLD",
          },
        }),
      };
    }
    if (url.includes("/youtube/v3/channels")) {
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              snippet: {
                title: "Official Name",
                thumbnails: {
                  high: { url: "https://yt3.ggpht.com/official=s800" },
                },
              },
            },
          ],
        }),
      };
    }
    if (
      url.endsWith("/leaderboard/discord-user.json") &&
      options.method === "PATCH"
    ) {
      patched.push(JSON.parse(options.body));
      return { ok: true };
    }
    throw new Error(`Unexpected fetch ${options.method || "GET"} ${url}`);
  };

  try {
    await withEnv("YOUTUBE_API_KEY", "test-key", async () => {
      await leaderboard.refreshFallbackYouTubeProfiles();
    });
    assert.equal(patched[0].youtubeName, "Official Name");
    assert.equal(patched[0].name, undefined);
    assert.equal(patched[0].image, undefined);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});
