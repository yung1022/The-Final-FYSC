/**
 * Fetch a YouTube channel's public profile (avatar URL and @handle) without
 * an API key by scraping the public channel page's embedded metadata.
 * Returns { name, image } with nulls when anything can't be resolved — the
 * caller keeps whatever it already had in that case.
 */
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

    // Handle: the page embeds "canonicalBaseUrl":"/@handle" (and headerLinks).
    const handleMatch = /"canonicalBaseUrl":"\/(@[^"]+)"/.exec(html)
      || /"href":"\/(@[^"]+)"/.exec(html);
    // Avatar: og:image on the channel page is the channel's profile picture.
    const avatarMatch = /<meta\s+property="og:image"\s+content="([^"]+)"/.exec(html)
      || /<meta\s+content="([^"]+)"\s+property="og:image"/.exec(html);

    let name = handleMatch ? handleMatch[1] : null;
    // Handles come URL-escaped inside the JSON (\u0026 etc.) — unescape via JSON.
    if (name) {
      try { name = JSON.parse(`"${name}"`); } catch (_) { /* keep raw */ }
    }

    let image = avatarMatch ? avatarMatch[1] : null;
    if (image) {
      try { image = JSON.parse(`"${image}"`); } catch (_) { /* keep raw */ }
      // og:image may be a tiny default; upscale to a reasonable size.
      image = image.replace(/=s\d+-c-k-k+/, '=s176-c-k-k').replace(/=s\d+(-c)?$/, '=s176$1');
    }

    return { name: name || null, image: image || null };
  } catch (error) {
    return { name: null, image: null };
  }
}

module.exports = { fetchYouTubeChannelProfile };
