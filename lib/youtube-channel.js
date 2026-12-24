/**
 * Fetch a YouTube channel's public profile (avatar URL and @handle) without
 * an API key by scraping the public channel page's embedded metadata.
 * Returns { name, image } with nulls when anything can't be resolved — the
 * caller keeps whatever it already had in that case.
 */
function parseYouTubeChannelProfile(html) {
  const decodeEntities = (value) => String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  const handleMatch = /"canonicalBaseUrl"\s*:\s*"\/(\@[^"\\]+)"/.exec(html)
    || /"vanityChannelUrl"\s*:\s*"\/(\@[^"\\]+)"/.exec(html);
  const nameMatch = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i.exec(html);
  const avatarMatch = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html)
    || /"avatar"\s*:\s*\{[^}]*"thumbnails"\s*:\s*\[\s*\{[^}]*"url"\s*:\s*"([^"\\]+)"/i.exec(html);

  // Use YouTube's channel title when available; the @handle is a stable fallback.
  let name = nameMatch ? nameMatch[1] : handleMatch ? handleMatch[1] : null;
  if (name) {
    try { name = JSON.parse(`"${name}"`); } catch (_) { /* keep raw */ }
    name = decodeEntities(name).replace(/\s+-\s+YouTube$/, '').trim();
  }

  let image = avatarMatch ? avatarMatch[1] : null;
  if (image) {
    try { image = JSON.parse(`"${image}"`); } catch (_) { /* keep raw */ }
    image = decodeEntities(image);
    image = image.replace(/=s\d+-c-k-k+/, '=s176-c-k-k').replace(/=s\d+(-c)?$/, '=s176$1');
  }
  return { name: name || null, image: image || null };
}

async function fetchYouTubeChannelProfile(channelId) {
  const cleanId = String(channelId ?? '').trim();
  if (!cleanId) return { name: null, image: null };

  try {
    const response = await fetch(`https://www.youtube.com/channel/${encodeURIComponent(cleanId)}`, {
      headers: {
        // YouTube serves a consent/bot page to some UAs; a desktop UA gets the
        // full HTML with the metadata we need.
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'en',
      },
    });
    if (!response.ok) return { name: null, image: null };
    const html = await response.text();

    return parseYouTubeChannelProfile(html);
  } catch (error) {
    return { name: null, image: null };
  }
}

module.exports = { fetchYouTubeChannelProfile, parseYouTubeChannelProfile };
