const { getSessionFromRequest, requireDiscordSession, makeConnectId, formatConnectId, normalizeConnectId } = require('../lib/discord-auth');

const CONNECT_TTL_MS = 10 * 60 * 1000;

function firebaseUrl(path = '') {
  const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, '');
  if (!FIREBASE_URL) {
    throw new Error('FIREBASE_DB_URL is not configured');
  }

  const cleanPath = String(path || '').replace(/^\/+/, '');
  return `${FIREBASE_URL}/${cleanPath}.json`;
}

async function writeFirebaseRecord(path, value) {
  const response = await fetch(firebaseUrl(path), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `Firebase write failed with HTTP ${response.status}`);
  }

  return value;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405);
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  try {
    const session = getSessionFromRequest(req);
    const youtubeOnly = Boolean(req.body?.youtubeOnly || req.query?.youtubeOnly);

    // YouTube-only mode: no Discord required. The generated code carries no
    // identity; when Nightbot redeems it with ?channel=..., the CHANNEL ID
    // itself becomes the leaderboard identity.
    if (youtubeOnly) {
      const connectId = makeConnectId();
      const displayId = formatConnectId(connectId);
      const canonicalId = normalizeConnectId(connectId);
      const firebasePath = `youtube-connections/${encodeURIComponent(canonicalId)}`;
      const now = new Date();
      const expiresAt = new Date(now.getTime() + CONNECT_TTL_MS).toISOString();

      const record = {
        connectId: canonicalId,
        discordUserId: null,
        discordUsername: null,
        youtubeOnly: true,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt,
      };
      await writeFirebaseRecord(firebasePath, record);

      res.writeHead(200);
      res.end(JSON.stringify({
        message: 'YouTube-only connect code generated',
        connectId: canonicalId,
        connectCode: displayId,
        youtubeOnly: true,
        command: `!connect ${displayId}`,
        apiUrl: `/api/connect/${canonicalId}?channel=YOUTUBE_CHANNEL_ID`,
        expiresAt,
        expiresInMinutes: 10,
      }));
      return;
    }

    const authSession = requireDiscordSession(req);
    const connectId = makeConnectId();
    const displayId = formatConnectId(connectId);
    // Store under the CANONICAL id (spaces stripped, uppercased) — the same
    // form normalizeConnectId produces on lookup. The spaced display form
    // must never become the storage key, or lookups won't find the record.
    const canonicalId = normalizeConnectId(connectId);
    const firebasePath = `youtube-connections/${encodeURIComponent(canonicalId)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONNECT_TTL_MS).toISOString();

    const record = {
      connectId: canonicalId,
      discordUserId: authSession.discordUserId,
      discordUsername: authSession.discordUsername || null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt,
    };

    await writeFirebaseRecord(firebasePath, record);

    res.writeHead(200);
    res.end(JSON.stringify({
      message: 'Connect code generated',
      connectId: canonicalId,
      connectCode: displayId,
      discordUserId: session.discordUserId,
      command: `!connect ${displayId}`,
      apiUrl: `/api/connect/${connectId}?channel=YOUTUBE_CHANNEL_ID`,
      expiresAt,
      expiresInMinutes: 10,
    }));
  } catch (error) {
    res.writeHead(error.statusCode || 400);
    res.end(JSON.stringify({ error: error.message || 'Failed to generate connect code' }));
  }
};
