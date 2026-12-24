const test = require("node:test");
const assert = require("node:assert/strict");
const { parseYouTubeChannelProfile } = require("../../lib/youtube-channel");

test("parses YouTube channel title and avatar when meta attribute order varies", () => {
  const profile = parseYouTubeChannelProfile(`
    <meta content="Example Channel &amp; Friends - YouTube" property="og:title">
    <meta content="https://yt3.ggpht.com/example=s88-c-k-k" property="og:image">
  `);
  assert.deepEqual(profile, {
    name: "Example Channel & Friends",
    image: "https://yt3.ggpht.com/example=s176-c-k-k",
  });
});

test("falls back to the YouTube channel handle if no title tag is available", () => {
  assert.deepEqual(
    parseYouTubeChannelProfile('{"canonicalBaseUrl":"/@samplehandle"}'),
    { name: "@samplehandle", image: null },
  );
});

test("parses avatar image from initial response JSON if og:image is missing", () => {
  assert.deepEqual(
    parseYouTubeChannelProfile(
      '{"avatar":{"thumbnails":[{"url":"https://yt3.ggpht.com/avatar=s64"}]}}',
    ),
    { name: null, image: "https://yt3.ggpht.com/avatar=s176" },
  );
});
