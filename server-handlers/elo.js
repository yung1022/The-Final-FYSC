const store = require("./lib/elo-store");
const leaderboard = require("./leaderboard");
const { displayedSubscribers } = require("../lib/offline-growth");

/**
 * Snapshot every channel's subscriber count from the main leaderboard into
 * D1 sub_history. The recorded number is the *displayed* subscriber count
 * (stored subscribers + tempsub + pending YouTube growth + offline growth),
 * exactly what the stats (Select user) page shows — not only the stored value.
 * Called by the Worker cron every hour, and also available via
 * POST /api/elo/snapshot (admin/token).
 */
async function snapshotFromLeaderboard(env, date = new Date()) {
  const entries = await leaderboard.readEntries();
  const nowUnix = Math.floor(date.getTime() / 1000);
  const mapped = entries
    .map((entry) => ({
      channelId: String(
        entry?.ytid ??
          entry?.youtubeChannelId ??
          entry?.channelId ??
          entry?.userId ??
          "",
      ).trim(),
      // Displayed subscribers = stored + tempsub + pending yt growth + offline growth
      subscribers: Math.round(displayedSubscribers(entry, nowUnix)),
      // Same identity the stats panel (Select user) shows: Discord name/avatar
      // first, falling back to the YouTube channel name/avatar.
      name:
        entry?.name ||
        entry?.displayName ||
        entry?.username ||
        entry?.youtubeName ||
        null,
      image:
        entry?.image ||
        entry?.imageUrl ||
        entry?.avatarUrl ||
        entry?.youtubeImage ||
        null,
    }))
    .filter((entry) => entry.channelId);
  const written = await store.recordSnapshot(env, mapped, date);
  return { written, at: store.hourBucket(date), channels: mapped.length };
}

function sendJson(res, status, payload) {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

function hasToken(req, url) {
  const expected =
    process.env.DAILY_FYSC_STREAM_TOKEN ||
    req.env?.DAILY_FYSC_STREAM_TOKEN ||
    "";
  if (!expected) return false;
  const provided =
    String(req.headers?.["x-daily-fysc-token"] || "") ||
    String(url.searchParams.get("token") || "");
  return Boolean(provided) && provided === expected;
}

function isAdmin(req) {
  const { getSessionFromRequest } = require("./lib/discord-auth");
  const session = getSessionFromRequest(req);
  if (!session || !session.discordUserId) return false;
  const { readAdminAccessList } = require("./lib/daily-fysc-store");
  return readAdminAccessList(req.env).includes(String(session.discordUserId));
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-daily-fysc-token",
  );
  res.setHeader("Content-Type", "application/json");

  if (req.method === "OPTIONS") {
    res.writeHead(200);
    res.end();
    return;
  }

  const url = new URL(req.url, "https://example.com");
  const pathname = url.pathname.replace(/\/+$/, "");

  try {
    if (pathname === "/api/elo/snapshot") {
      if (req.method !== "POST" && req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      const authorized = hasToken(req, url) || isAdmin(req);
      if (!authorized) {
        sendJson(res, 403, {
          error: "Snapshot token or admin access required",
        });
        return;
      }
      const result = await snapshotFromLeaderboard(req.env);
      sendJson(res, 200, result);
      return;
    }

    // Remove the earliest (inaccurate) snapshot bucket from D1.
    if (pathname === "/api/elo/purge-first") {
      if (req.method !== "POST" && req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      const authorized = hasToken(req, url) || isAdmin(req);
      if (!authorized) {
        sendJson(res, 403, {
          error: "Purge token or admin access required",
        });
        return;
      }
      const bucket = await store.deleteFirstSnapshot(req.env);
      sendJson(res, 200, { deletedFirstSnapshot: bucket });
      return;
    }

    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    if (pathname === "/api/elo") {
      const data = await store.getEloData(req.env);
      sendJson(res, 200, data.elo);
      return;
    }

    if (pathname === "/api/elo/history") {
      const data = await store.getEloData(req.env);
      sendJson(res, 200, { snapshots: data.snapshots });
      return;
    }

    if (pathname === "/api/elo/gains") {
      const data = await store.getEloData(req.env);
      sendJson(res, 200, {
        hourly: data.hourlyGains,
        daily: data.dailyGains,
        snappedAt: data.elo.snappedAt,
      });
      return;
    }

    if (pathname === "/api/elo/hourly-gain") {
      const data = await store.getEloData(req.env);
      sendJson(res, 200, {
        gains: data.hourlyGains,
        snappedAt: data.elo.snappedAt,
      });
      return;
    }

    if (pathname === "/api/elo/daily-gain") {
      const data = await store.getEloData(req.env);
      sendJson(res, 200, {
        gains: data.dailyGains,
        snappedAt: data.elo.snappedAt,
      });
      return;
    }

    // CSV export of a user's hourly history (for bar-chart tools).
    // GET /api/elo/user/csv?channelId=… (or ?userId=…) -> text/csv
    // Columns: hour,subscribers,elo,elo_delta,elo_rank,subscribers_rank
    if (pathname === "/api/elo/user/csv") {
      const queryId = (
        url.searchParams.get("channelId") ||
        url.searchParams.get("userId") ||
        ""
      ).trim();
      if (!queryId) {
        sendJson(res, 400, { error: "channelId or userId is required" });
        return;
      }
      let user = await store.getUserEloData(req.env, queryId);
      if (!user.found) {
        try {
          const entries = await leaderboard.readEntries();
          const idLike = (v) => String(v ?? "").trim();
          const entry = entries.find((e) =>
            [e?.userId, e?.ytid, e?.youtubeChannelId, e?.channelId].some(
              (v) => idLike(v) === queryId,
            ),
          );
          for (const alt of entry
            ? [entry.ytid, entry.youtubeChannelId, entry.channelId, entry.userId]
                .map(idLike)
                .filter((v) => v && v !== queryId)
            : []) {
            user = await store.getUserEloData(req.env, alt);
            if (user.found) break;
          }
        } catch (_) {}
      }
      if (!user.found) {
        sendJson(res, 404, { error: "Channel not found in Elo history" });
        return;
      }
      const rows = ["hour,subscribers,elo,elo_delta,elo_rank,subscribers_rank"];
      for (const p of user.history) {
        rows.push(
          [
            p.at,
            p.subscribers,
            p.elo,
            p.eloDelta,
            p.rank,
            p.subscribersRank ?? "",
          ].join(","),
        );
      }
      const csv = rows.join("\n") + "\n";
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="fysc-elo-${user.channelId}.csv"`,
      });
      res.end(csv);
      return;
    }

    // CSV export of ALL users' hourly Elo + subscriber history (for bar charts).
    // GET /api/elo/csv -> text/csv
    // Columns: hour,channel_id,name,subscribers,elo,elo_delta,elo_rank,subscribers_rank
    if (pathname === "/api/elo/csv") {
      const data = await store.getEloData(req.env);
      const lines = [
        "hour,channel_id,name,subscribers,elo,elo_delta,elo_rank,subscribers_rank",
      ];
      for (const snap of data.snapshots || []) {
        for (const e of snap.entries) {
          const name = String(e.name ?? "").replace(/"/g, '""');
          lines.push(
            [
              snap.snappedAt,
              e.channelId,
              `"${name}"`,
              Math.round(e.subscribers),
              Math.round(e.elo * 10) / 10,
              Math.round(e.eloDelta * 10) / 10,
              e.rank,
              e.subscribersRank ?? "",
            ].join(","),
          );
        }
      }
      const csv = lines.join("\n") + "\n";
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="fysc-elo-all-users.csv"',
      });
      res.end(csv);
      return;
    }

    // Per-user public stats: displayed subscribers, rank, rank history,
    // subscriber history (hourly), elo and elo history (hourly).
    const userMatch = /^\/api\/elo\/user\/([^/]+)$/.exec(pathname);
    if (pathname === "/api/elo/user" || userMatch) {
      const queryId = decodeURIComponent(
        userMatch
          ? userMatch[1]
          : url.searchParams.get("channelId") ||
            url.searchParams.get("userId") ||
            "",
      ).trim();
      if (!queryId) {
        sendJson(res, 400, { error: "channelId or userId is required" });
        return;
      }
      // The snapshot may be keyed by the YouTube channel id; the stats panel
      // links use the Discord userId. Try the given id, then resolve it through
      // the main leaderboard (match by userId, ytid, youtubeChannelId or
      // channelId) to find the snapshot key.
      let user = await store.getUserEloData(req.env, queryId);
      if (!user.found) {
        try {
          const entries = await leaderboard.readEntries();
          const idLike = (value) => String(value ?? "").trim();
          const candidateEntry = entries.find((entry) =>
            [
              entry?.userId,
              entry?.ytid,
              entry?.youtubeChannelId,
              entry?.channelId,
            ].some((v) => idLike(v) === queryId),
          );
          const candidates = candidateEntry
            ? [
                candidateEntry.ytid,
                candidateEntry.youtubeChannelId,
                candidateEntry.channelId,
                candidateEntry.userId,
              ]
                .map(idLike)
                .filter((v) => v && v !== queryId)
            : [];
          for (const alt of candidates) {
            user = await store.getUserEloData(req.env, alt);
            if (user.found) break;
          }
        } catch (_) {
          // ignore lookup failure; respond 404 below
        }
      }
      if (!user.found) {
        sendJson(res, 404, {
          error: "Channel not found in Elo history",
          ...user,
        });
        return;
      }

      // Same identity rule as the stats panel: Discord name/avatar if available,
      // falling back to the YouTube channel name/avatar. Read the *current*
      // leaderboard entry so a recent Discord rename/avatar shows up before the
      // next hourly snapshot.
      try {
        const entries = await leaderboard.readEntries();
        const idLike = (value) => String(value ?? "").trim();
        const ids = new Set(
          [user.channelId, queryId].map(idLike).filter(Boolean),
        );
        const entry = entries.find((e) =>
          [
            e?.userId,
            e?.ytid,
            e?.youtubeChannelId,
            e?.channelId,
          ].some((v) => ids.has(idLike(v))),
        );
        if (entry) {
          const freshName =
            entry.name ||
            entry.displayName ||
            entry.username ||
            entry.youtubeName ||
            null;
          const freshImage =
            entry.image ||
            entry.imageUrl ||
            entry.avatarUrl ||
            entry.youtubeImage ||
            null;
          if (freshName) user.name = freshName;
          if (freshImage) user.image = freshImage;
        }
      } catch (_) {
        // keep the snapshot's stored name/image if the leaderboard is unreachable
      }
      sendJson(res, 200, user);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      error: error.message || "Elo request failed",
    });
  }
};

module.exports.snapshotFromLeaderboard = snapshotFromLeaderboard;
