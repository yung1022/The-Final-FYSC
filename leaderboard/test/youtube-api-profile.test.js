const test = require("node:test");
const assert = require("node:assert/strict");
const {
  fetchYouTubeChannelProfile,
  fetchYouTubeChannelProfileFromApi,
} = require("../../lib/youtube-channel");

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

test("uses the official YouTube Data API v3 when YOUTUBE_API_KEY is configured", async () => {
  const originalFetch = global.fetch;
  const urls = [];
  global.fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    assert.match(
      url,
      /^https:\/\/www\.googleapis\.com\/youtube\/v3\/channels\?/,
    );
    assert.match(url, /part=snippet/);
    assert.match(url, /id=UC123/);
    assert.match(url, /key=test-key/);
    return {
      ok: true,
      json: async () => ({
        items: [
          {
            snippet: {
              title: "Example Channel",
              thumbnails: {
                default: { url: "https://yt3.ggpht.com/example=s88" },
                high: {
                  url: "https://yt3.ggpht.com/example=s800-c-k-c0x00ffffff-no-rj",
                },
              },
            },
          },
        ],
      }),
    };
  };

  try {
    await withEnv("YOUTUBE_API_KEY", "test-key", async () => {
      const profile = await fetchYouTubeChannelProfile("UC123");
      assert.deepEqual(profile, {
        name: "Example Channel",
        image: "https://yt3.ggpht.com/example=s176-c-k-k",
      });
    });
    assert.equal(urls.length, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("returns null from the API helper when no key is set", async () => {
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async () => {
    called = true;
    throw new Error("should not fetch without a key");
  };
  try {
    await withEnv("YOUTUBE_API_KEY", undefined, async () => {
      assert.equal(await fetchYouTubeChannelProfileFromApi("UC123"), null);
    });
    assert.equal(called, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("falls back to scraping the channel page when the API fails", async () => {
  const originalFetch = global.fetch;
  const urls = [];
  global.fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith("https://www.googleapis.com/")) {
      return { ok: false, status: 403 };
    }
    return {
      ok: true,
      text: async () =>
        '<meta content="Fallback Channel - YouTube" property="og:title">' +
        '<meta content="https://yt3.ggpht.com/fallback=s88-c-k-k" property="og:image">',
    };
  };

  try {
    await withEnv("YOUTUBE_API_KEY", "test-key", async () => {
      const profile = await fetchYouTubeChannelProfile("UC123");
      assert.deepEqual(profile, {
        name: "Fallback Channel",
        image: "https://yt3.ggpht.com/fallback=s176-c-k-k",
      });
    });
    assert.equal(urls.length, 2);
    assert.match(urls[1], /^https:\/\/www\.youtube\.com\/channel\/UC123$/);
  } finally {
    global.fetch = originalFetch;
  }
});
