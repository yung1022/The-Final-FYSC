/**
 * Fetch a YouTube channel's public profile (name + avatar URL).
 *
 * Primary source: YouTube Data API v3 channels.list (snippet.title / snippet.thumbnails),
 * which requires a server-side YOUTUBE_API_KEY. If the key is missing, the quota is
 * exhausted, or the request fails, fall back to scraping the public channel page's
 * embedded metadata so the endpoint keeps working without a key.
 *
 * Returns { name, image } with nulls when anything can't be resolved — the caller
 * keeps whatever it already had in that case.
 */
const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";

function getYouTubeApiKey() {
  return String(process.env.YOUTUBE_API_KEY || "").trim();
}

function parseYouTubeChannelProfile(html) {
  const decodeEntities = (value) =>
    String(value || "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
  const handleMatch =
    /"canonicalBaseUrl"\s*:\s*"\/(\@[^"\\]+)"/.exec(html) ||
    /"vanityChannelUrl"\s*:\s*"\/(\@[^"\\]+)"/.exec(html);
  const nameMatch =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    ) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i.exec(
      html,
    );
  const avatarMatch =
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    ) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(
      html,
    ) ||
    /"avatar"\s*:\s*\{[^}]*"thumbnails"\s*:\s*\[\s*\{[^}]*"url"\s*:\s*"([^"\\]+)"/i.exec(
      html,
    );

  // Use YouTube's channel title when available; the @handle is a stable fallback.
  let name = nameMatch ? nameMatch[1] : handleMatch ? handleMatch[1] : null;
  if (name) {
    try {
      name = JSON.parse(`"${name}"`);
    } catch (_) {
      /* keep raw */
    }
    name = decodeEntities(name)
      .replace(/\s+-\s+YouTube$/, "")
      .trim();
  }

  let image = avatarMatch ? avatarMatch[1] : null;
  if (image) {
    try {
      image = JSON.parse(`"${image}"`);
    } catch (_) {
      /* keep raw */
    }
    image = normalizeYouTubeImageUrl(decodeEntities(image));
  }
  return { name: name || null, image: image || null };
}

function normalizeYouTubeImageUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return null;
  // API thumbnails can carry crop metadata (e.g. =s800-c-k-c0x00ffffff-no-rj);
  // normalize every size variant to the same 176px square avatar.
  return raw
    .replace(/=s\d+-c-k-k+/, "=s176-c-k-k")
    .replace(/=s\d+-c-k.*$/, "=s176-c-k-k")
    .replace(/=s\d+(-c)?$/, "=s176$1");
}

/**
 * Query the official YouTube Data API v3 for a channel's title and avatar.
 * Returns null when the key is absent or the API gives no usable result, so the
 * caller can fall back to page scraping.
 */
async function fetchYouTubeChannelProfileFromApi(channelId) {
  const apiKey = getYouTubeApiKey();
  if (!apiKey) return null;

  try {
    const params = new URLSearchParams({
      part: "snippet",
      id: channelId,
      key: apiKey,
    });
    const response = await fetch(
      `${YOUTUBE_API_BASE}/channels?${params.toString()}`,
    );
    if (!response.ok) return null;
    const data = await response.json();
    const item = Array.isArray(data?.items) ? data.items[0] : null;
    if (!item) return null;

    const snippet = item.snippet || {};
    const thumbs = snippet.thumbnails || {};
    // Pick the highest-resolution avatar available, then normalize the size.
    const imageUrl =
      thumbs.high?.url || thumbs.medium?.url || thumbs.default?.url || null;

    return {
      name: String(snippet.title || "").trim() || null,
      image: normalizeYouTubeImageUrl(imageUrl),
    };
  } catch (_) {
    return null;
  }
}

async function fetchYouTubeChannelProfileFromPage(channelId) {
  try {
    const response = await fetch(
      `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`,
      {
        headers: {
          // YouTube serves a consent/bot page to some UAs; a desktop UA gets the
          // full HTML with the metadata we need.
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          "Accept-Language": "en",
        },
      },
    );
    if (!response.ok) return null;
    return parseYouTubeChannelProfile(await response.text());
  } catch (_) {
    return null;
  }
}

async function fetchYouTubeChannelProfileWithSource(channelId) {
  const cleanId = String(channelId ?? "").trim();
  if (!cleanId) return { profile: { name: null, image: null }, source: "none" };

  const fromApi = await fetchYouTubeChannelProfileFromApi(cleanId);
  if (fromApi && (fromApi.name || fromApi.image)) {
    return {
      profile: { name: fromApi.name || null, image: fromApi.image || null },
      source: "api",
    };
  }

  const fromPage = await fetchYouTubeChannelProfileFromPage(cleanId);
  return {
    profile: fromPage || { name: null, image: null },
    source: "page",
  };
}

async function fetchYouTubeChannelProfile(channelId) {
  const { profile } = await fetchYouTubeChannelProfileWithSource(channelId);
  return profile;
}

module.exports = {
  fetchYouTubeChannelProfile,
  fetchYouTubeChannelProfileFromApi,
  fetchYouTubeChannelProfileWithSource,
  parseYouTubeChannelProfile,
};
