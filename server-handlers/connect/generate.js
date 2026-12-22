const { requireDiscordSession, makeConnectId, formatConnectId, normalizeConnectId } = require('../lib/discord-auth');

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
    const session = requireDiscordSession(req);
    const connectId = makeConnectId();
    const displayId = formatConnectId(connectId);
    const firebasePath = `youtube-connections/${encodeURIComponent(connectId)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONNECT_TTL_MS).toISOString();

    const record = {
      connectId,
      discordUserId: session.discordUserId,
      discordUsername: session.discordUsername || null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt,
    };

    await writeFirebaseRecord(firebasePath, record);

    res.writeHead(200);
    res.end(JSON.stringify({
      message: 'Connect code generated',
      connectId,
      connectCode: displayId,
      discordUserId: session.discordUserId,
      command: `connect code ${displayId}`, // no "!" prefix: YouTube live chat auto-holds "!cmd arg" messages as bot-command spam
      apiUrl: `/api/connect/${connectId}?channel=YOUTUBE_CHANNEL_ID`,
      expiresAt,
      expiresInMinutes: 10,
    }));
  } catch (error) {
    res.writeHead(error.statusCode || 400);
    res.end(JSON.stringify({ error: error.message || 'Failed to generate connect code' }));
  }
};
