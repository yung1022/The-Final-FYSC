const { normalizeConnectId } = require('../lib/discord-auth');
const { ensureDefaultMembership } = require('../../lib/nationality-store');
const { fetchYouTubeChannelProfileWithSource } = require('../../lib/youtube-channel');
const eloStore = require('../lib/elo-store');

function firebaseUrl(path = '') {
  const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, '');
  if (!FIREBASE_URL) {
    throw new Error('FIREBASE_DB_URL is not configured');
  }

  const cleanPath = String(path || '').replace(/^\/+/, '');
  return `${FIREBASE_URL}/${cleanPath}.json`;
}

function sanitizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function isExpiredRecord(record) {
  if (!record || typeof record !== 'object') return false;
  if (!record.expiresAt) return false;
  const expiresAt = Date.parse(record.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  return Date.now() > expiresAt;
}

async function readFirebaseRecord(path) {
  try {
    const response = await fetch(firebaseUrl(path));
    if (!response.ok) return {};
    const text = await response.text();
    if (!text.trim()) return {};
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    return {};
  }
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

async function deleteFirebaseRecord(path) {
  return writeFirebaseRecord(path, null);
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const url = new URL(req.url, 'https://example.com');
  const pathParts = url.pathname.split('/').filter(Boolean);
  // Codes may contain spaces (word-based ids) which arrive percent-encoded and
  // get split across path segments, so decode the full tail after /api/connect
  // and normalize (strip spaces/dashes, uppercase) to the canonical key.
  const connectId = pathParts.length >= 3 && pathParts[0] === 'api' && pathParts[1] === 'connect'
    ? sanitizeString(normalizeConnectId(decodeURIComponent(pathParts.slice(2).join('/'))))
    : null;

  if (!connectId) {
    res.writeHead(400);
    res.end(JSON.stringify({
      error: 'connectId is required. Example: /api/connect/ABC123?channel=UC1234567890',
    }));
    return;
  }

  const firebasePath = `youtube-connections/${encodeURIComponent(connectId)}`;

  if (req.method === 'GET') {
    try {
      const existing = await readFirebaseRecord(firebasePath);
      if (!existing || Object.keys(existing).length === 0) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'connectId not found' }));
        return;
      }

      if (isExpiredRecord(existing)) {
        await deleteFirebaseRecord(firebasePath);
        res.writeHead(410);
        res.end(JSON.stringify({
          error: 'connectId expired',
          connectId,
          expiredAt: existing.expiresAt,
        }));
        return;
      }

      const channel = sanitizeString(
        url.searchParams.get('channel') ??
        url.searchParams.get('youtubeChannelId') ??
        url.searchParams.get('channelId')
      );

      if (channel) {
        const record = await readFirebaseRecord(firebasePath);
        const userId = sanitizeString(record.discordUserId);

        if (!userId) {
          // YouTube-only connect (no Discord): the CHANNEL ID itself becomes the
          // leaderboard identity. The entry is created keyed by the channel ID,
          // so the yt/post feed and leaderboard read it with no Discord involved.
          const channelKey = encodeURIComponent(channel);
          const existingEntry = await readFirebaseRecord(`leaderboard/${channelKey}`);
          // Already in the database? Abort the connection (don't overwrite).
          if (existingEntry && Object.keys(existingEntry).length > 0) {
            await deleteFirebaseRecord(firebasePath);
            res.writeHead(409);
            res.end(JSON.stringify({
              error: 'This YouTube channel is already connected',
              connectId,
              youtubeChannelId: channel,
              alreadyConnected: true,
            }));
            return;
          }
          const { profile, source: youtubeProfileSource } = await fetchYouTubeChannelProfileWithSource(channel);
          const now = new Date().toISOString();
          const entry = {
            id: channel,
            userId: channel,
            ytid: channel,
            youtubeChannelId: channel,
            discordUserId: null,
            youtubeName: profile.name || null,
            youtubeImage: profile.image || null,
            youtubeProfileSource,
            // Name = @handle, image = channel avatar (YouTube page metadata);
            // fall back to a generic label.
            name: profile.name || `Channel ${channel}`,
            image: profile.image || null,
            subscribers: 0,
            createdAt: now,
            updatedAt: now,
          };
          await writeFirebaseRecord(`leaderboard/${channelKey}`, entry);
          await deleteFirebaseRecord(firebasePath);

          res.writeHead(200);
          res.end(JSON.stringify({
            message: 'YouTube channel connected (no Discord)',
            connectId,
            userId: channel,
            youtubeChannelId: channel,
            ytid: channel,
            youtubeOnly: true,
          }));
          return;
        }

        const userPath = `leaderboard/${encodeURIComponent(userId)}`;
        const userRecord = await readFirebaseRecord(userPath);
        const existingChannel = sanitizeString(
          userRecord?.ytid ?? userRecord?.youtubeChannelId ?? null,
        );
        // Already in the database? Abort the connection:
        //  - the Discord user already has a (different) YouTube channel linked, or
        //  - this channel is already linked to a different leaderboard entry.
        if (existingChannel && existingChannel !== channel) {
          await deleteFirebaseRecord(firebasePath);
          res.writeHead(409);
          res.end(JSON.stringify({
            error: 'This Discord user is already connected to a YouTube channel',
            connectId,
            existingChannel,
            alreadyConnected: true,
          }));
          return;
        }
        const legacyChannelPath = `leaderboard/${encodeURIComponent(channel)}`;
        const legacyEntry = await readFirebaseRecord(legacyChannelPath);
        const legacyLinkedToOther = legacyEntry && legacyEntry.discordUserId && legacyEntry.discordUserId !== userId;
        if (legacyLinkedToOther) {
          await deleteFirebaseRecord(firebasePath);
          res.writeHead(409);
          res.end(JSON.stringify({
            error: 'This YouTube channel is already connected to another user',
            connectId,
            youtubeChannelId: channel,
            alreadyConnected: true,
          }));
          return;
        }
        const { profile, source: youtubeProfileSource } = await fetchYouTubeChannelProfileWithSource(channel);
        const updatedUserRecord = {
          ...(userRecord && typeof userRecord === 'object' ? userRecord : {}),
          userId,
          ytid: channel,
          youtubeProfileSource,
          updatedAt: new Date().toISOString(),
        };

        // If the channel previously connected YouTube-only (entry keyed by the
        // channel ID), migrate it to this Discord identity so no history is lost.
        const migrated = legacyEntry && !legacyEntry.discordUserId &&
          (legacyEntry.youtubeChannelId === channel || legacyEntry.ytid === channel);
        if (migrated) {
          await writeFirebaseRecord(userPath, {
            ...legacyEntry,
            ...updatedUserRecord,
            // The existing Discord record may contain default/empty YouTube fields.
            // Keep the channel-keyed history authoritative during this migration.
            ytid: channel,
            youtubeChannelId: channel,
            youtubeName: profile.name || legacyEntry.youtubeName || legacyEntry.name || null,
            youtubeImage: profile.image || legacyEntry.youtubeImage || legacyEntry.image || null,
            ytgrowth: legacyEntry.ytgrowth ?? updatedUserRecord.ytgrowth ?? 0,
            tempsub: legacyEntry.tempsub ?? updatedUserRecord.tempsub ?? 0,
            ytofflineduration: legacyEntry.ytofflineduration ?? updatedUserRecord.ytofflineduration ?? 0,
            id: userId,
            userId,
            discordUserId: userId,
            name: profile.name || legacyEntry.youtubeName || legacyEntry.name || userRecord?.name || userRecord?.username || null,
            // Discord identity keeps its own avatar; the YouTube avatar is stored
            // separately in youtubeImage.
            image: userRecord?.image || legacyEntry.image || profile.image || null,
          });
          await deleteFirebaseRecord(legacyChannelPath);
        } else {
          // Fresh Discord connect: fill in the channel's @handle so the
          // leaderboard shows the real identity even before the first yt/post.
          // Keep the Discord avatar as `image` — the YouTube avatar stays in
          // `youtubeImage`.
          await writeFirebaseRecord(userPath, {
            ...updatedUserRecord,
            name: profile.name || userRecord?.youtubeName || userRecord?.name || userRecord?.username || null,
            image: userRecord?.image || profile.image || null,
            youtubeName: profile.name || userRecord?.youtubeName || null,
            youtubeImage: profile.image || userRecord?.youtubeImage || null,
            youtubeChannelId: channel,
          });
        }
        // Merge any Elo/subscriber history recorded under the old identity keys
        // (the Discord userId, or the yt-only channel-as-userId) into the
        // canonical channel key so the history is never split or lost.
        try {
          await eloStore.relocateChannelHistory(req.env, userId, channel);
          await eloStore.relocateChannelHistory(req.env, legacyEntry?.userId, channel);
        } catch (error) {
          // Best-effort: never block the connect if the Elo DB is unavailable,
          // but do not fail silently -- a split history is invisible otherwise.
          console.error('Elo history relocate failed', error);
        }
        await ensureDefaultMembership(userId);
        await deleteFirebaseRecord(firebasePath);

        res.writeHead(200);
        res.end(JSON.stringify({
          message: 'YouTube channel connected',
          connectId,
          discordUserId: userId,
          ytid: channel,
          migratedFromYouTubeOnly: migrated || undefined,
          command: `!connect ${connectId}`,
        }));
        return;
      }

      res.writeHead(200);
      res.end(JSON.stringify(existing));
      return;
    } catch (error) {
      res.writeHead(502);
      res.end(JSON.stringify({ error: error.message || 'Connection lookup failed' }));
      return;
    }
  }

  if (req.method === 'DELETE') {
    try {
      const existing = await readFirebaseRecord(firebasePath);
      if (existing && existing.discordUserId) {
        const userPath = `leaderboard/${encodeURIComponent(existing.discordUserId)}`;
        const userRecord = await readFirebaseRecord(userPath);
        if (userRecord && typeof userRecord === 'object') {
          const nextUserRecord = { ...userRecord };
          delete nextUserRecord.ytid;
          await writeFirebaseRecord(userPath, nextUserRecord);
        }
      }
      await deleteFirebaseRecord(firebasePath);
      res.writeHead(200);
      res.end(JSON.stringify({ message: 'Connection removed', connectId }));
      return;
    } catch (error) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: error.message || 'Delete failed' }));
      return;
    }
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const existing = await readFirebaseRecord(firebasePath);

      if (!existing || Object.keys(existing).length === 0) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'connectId not found' }));
        return;
      }

      if (isExpiredRecord(existing)) {
        await deleteFirebaseRecord(firebasePath);
        res.writeHead(410);
        res.end(JSON.stringify({
          error: 'connectId expired',
          connectId,
          expiredAt: existing.expiresAt,
        }));
        return;
      }

      const channel = sanitizeString(
        body.channel ??
        body.youtubeChannelId ??
        body.channelId ??
        url.searchParams.get('channel') ??
        url.searchParams.get('youtubeChannelId') ??
        url.searchParams.get('channelId')
      );

      if (!channel) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'channel is required. Use ?channel=YOUTUBE_CHANNEL_ID or body.channel' }));
        return;
      }

      const record = await readFirebaseRecord(firebasePath);
      const userId = sanitizeString(record.discordUserId || body.discordUserId || url.searchParams.get('discordUserId'));

      if (!userId) {
        // YouTube-only connect via POST (no Discord) — same channel-keyed entry.
        const channelKey = encodeURIComponent(channel);
        const existingEntry = await readFirebaseRecord(`leaderboard/${channelKey}`);
        // Already in the database? Abort the connection (don't overwrite).
        if (existingEntry && Object.keys(existingEntry).length > 0) {
          await deleteFirebaseRecord(firebasePath);
          res.writeHead(409);
          res.end(JSON.stringify({
            error: 'This YouTube channel is already connected',
            connectId,
            youtubeChannelId: channel,
            alreadyConnected: true,
          }));
          return;
        }
        const { profile, source: youtubeProfileSource } = await fetchYouTubeChannelProfileWithSource(channel);
        const now = new Date().toISOString();
        const entry = {
          id: channel,
          userId: channel,
          ytid: channel,
          youtubeChannelId: channel,
          discordUserId: null,
          youtubeName: profile.name || null,
          youtubeImage: profile.image || null,
          youtubeProfileSource,
          name: profile.name || `Channel ${channel}`,
          image: profile.image || null,
          subscribers: 0,
          createdAt: now,
          updatedAt: now,
        };
        await writeFirebaseRecord(`leaderboard/${channelKey}`, entry);
        await deleteFirebaseRecord(firebasePath);

        res.writeHead(200);
        res.end(JSON.stringify({
          message: 'YouTube channel connected (no Discord)',
          connectId,
          userId: channel,
          youtubeChannelId: channel,
          ytid: channel,
          youtubeOnly: true,
        }));
        return;
      }

      const userPath = `leaderboard/${encodeURIComponent(userId)}`;
      const userRecord = await readFirebaseRecord(userPath);
      const existingChannel = sanitizeString(
        userRecord?.ytid ?? userRecord?.youtubeChannelId ?? null,
      );
      // Already in the database? Abort the connection.
      if (existingChannel && existingChannel !== channel) {
        await deleteFirebaseRecord(firebasePath);
        res.writeHead(409);
        res.end(JSON.stringify({
          error: 'This Discord user is already connected to a YouTube channel',
          connectId,
          existingChannel,
          alreadyConnected: true,
        }));
        return;
      }
      const legacyChannelPath = `leaderboard/${encodeURIComponent(channel)}`;
      const legacyEntry = await readFirebaseRecord(legacyChannelPath);
      if (legacyEntry && legacyEntry.discordUserId && legacyEntry.discordUserId !== userId) {
        await deleteFirebaseRecord(firebasePath);
        res.writeHead(409);
        res.end(JSON.stringify({
          error: 'This YouTube channel is already connected to another user',
          connectId,
          youtubeChannelId: channel,
          alreadyConnected: true,
        }));
        return;
      }
      const { profile, source: youtubeProfileSource } = await fetchYouTubeChannelProfileWithSource(channel);
      const updatedUserRecord = {
        ...(userRecord && typeof userRecord === 'object' ? userRecord : {}),
        userId,
        ytid: channel,
        youtubeProfileSource,
        updatedAt: new Date().toISOString(),
      };
      // Migrate a YouTube-only entry to the Discord identity when one exists.
      const migrated = legacyEntry && !legacyEntry.discordUserId &&
        (legacyEntry.youtubeChannelId === channel || legacyEntry.ytid === channel);
      if (migrated) {
        await writeFirebaseRecord(userPath, {
          ...legacyEntry,
          ...updatedUserRecord,
          // The existing Discord record may contain default/empty YouTube fields.
          // Keep the channel-keyed history authoritative during this migration.
          ytid: channel,
          youtubeChannelId: channel,
          youtubeName: profile.name || legacyEntry.youtubeName || legacyEntry.name || null,
          youtubeImage: profile.image || legacyEntry.youtubeImage || legacyEntry.image || null,
          ytgrowth: legacyEntry.ytgrowth ?? updatedUserRecord.ytgrowth ?? 0,
          tempsub: legacyEntry.tempsub ?? updatedUserRecord.tempsub ?? 0,
          ytofflineduration: legacyEntry.ytofflineduration ?? updatedUserRecord.ytofflineduration ?? 0,
          id: userId,
          userId,
          discordUserId: userId,
          name: profile.name || legacyEntry.youtubeName || legacyEntry.name || userRecord?.name || userRecord?.username || null,
          // Discord identity keeps its own avatar; the YouTube avatar stays in youtubeImage.
          image: userRecord?.image || legacyEntry.image || profile.image || null,
        });
        await deleteFirebaseRecord(legacyChannelPath);
      } else {
        await writeFirebaseRecord(userPath, {
          ...updatedUserRecord,
          name: profile.name || userRecord?.youtubeName || userRecord?.name || userRecord?.username || null,
          image: userRecord?.image || profile.image || null,
          youtubeName: profile.name || userRecord?.youtubeName || null,
          youtubeImage: profile.image || userRecord?.youtubeImage || null,
          youtubeChannelId: channel,
        });
      }
      // Merge any Elo/subscriber history recorded under the old identity keys into
      // the canonical channel key so the history is never split or lost.
      try {
        await eloStore.relocateChannelHistory(req.env, userId, channel);
        await eloStore.relocateChannelHistory(req.env, legacyEntry?.userId, channel);
      } catch (error) {
        // Best-effort: never block the connect if the Elo DB is unavailable,
        // but do not fail silently -- a split history is invisible otherwise.
        console.error('Elo history relocate failed', error);
      }
      await ensureDefaultMembership(userId);
      await deleteFirebaseRecord(firebasePath);

      res.writeHead(200);
      res.end(JSON.stringify({
        message: 'YouTube channel connected',
        connectId,
        discordUserId: userId,
        migratedFromYouTubeOnly: migrated || undefined,
        command: `!connect ${connectId}`,
      }));
      return;
    } catch (error) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: error.message || 'Bad request' }));
      return;
    }
  }

  res.writeHead(405);
  res.end(JSON.stringify({ error: 'Method not allowed' }));
};
