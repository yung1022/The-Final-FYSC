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
  // Self-heal split histories: a yt-only channel that later connected to
  // Discord may still have rows under its old id (the connect-time relocate
  // is best-effort and failed silently in the past). Merge old -> canonical
  // before recording so the split cannot persist or reappear.
  for (const entry of entries) {
    const canonical = String(entry?.ytid ?? entry?.youtubeChannelId ?? "").trim();
    const oldId = String(entry?.userId ?? entry?.id ?? "").trim();
    if (canonical && oldId && canonical !== oldId) {
      try {
        await store.relocateChannelHistory(env, oldId, canonical);
      } catch (error) {
        console.error("Elo history self-heal relocate failed", error);
      }
    }
  }
  const result = await store.recordSnapshot(env, mapped, date);
  return {
    written: result.written,
    at: result.at || store.hourBucket(date),
    channels: mapped.length,
    repaired: result.repaired || 0,
    backfilled: result.backfilled || 0,
  };
}

function sendJson(res, status, payload) {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

/** CSV cell escaping (quote when needed, double inner quotes). */
function csvCell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/**
 * Build a matrix CSV: first row = `date` + every channel name (left→right),
 * following rows = one per hour (down the left column) with the value in the
 * matching channel column.
 * `valueFor(snapshot, entry)` returns the cell value.
 */
function buildMatrixCsv(snapshots, valueFor) {
  // Stable channel column order: the order they first appear.
  const channels = [];
  const seen = new Set();
  for (const snap of snapshots) {
    for (const e of snap.entries) {
      if (seen.has(e.channelId)) continue;
      seen.add(e.channelId);
      channels.push({
        channelId: e.channelId,
        label: e.name || e.channelId,
      });
    }
  }
  const header = ["date", ...channels.map((c) => c.label)].map(csvCell);
  const lines = [header.join(",")];
  for (const snap of snapshots) {
    const byChannel = new Map(snap.entries.map((e) => [e.channelId, e]));
    const cells = [snap.snappedAt];
    for (const c of channels) {
      const entry = byChannel.get(c.channelId);
      cells.push(entry ? valueFor(snap, entry) : "");
    }
    lines.push(cells.map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

function sendCsv(res, filename, csv) {
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
  });
  res.end(csv);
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

    // Repair the stored history: fill partial (glitched) buckets and missing
    // hours by carrying forward the last known subscriber values.
    if (pathname === "/api/elo/repair") {
      if (req.method !== "POST" && req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      const authorized = hasToken(req, url) || isAdmin(req);
      if (!authorized) {
        sendJson(res, 403, { error: "Repair token or admin access required" });
        return;
      }
      const result = await store.repairHistoryNow(req.env);
      sendJson(res, 200, result);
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

    // CSV export (matrix layout: channel names across the top row, dates down
    // the left column, values in the middle).
    //
    // All-users exports (split into two separate files):
    //   GET /api/elo/elo.csv  -> Elo history per channel per hour
    //   GET /api/elo/subs.csv -> hourly subscriber history per channel
    //   (also accepted as /api/elo/csv?type=elo|subs for convenience)
    const isEloCsv =
      pathname === "/api/elo/elo.csv" ||
      (pathname === "/api/elo/csv" && (url.searchParams.get("type") || "") !== "subs");
    const isSubsCsv =
      pathname === "/api/elo/subs.csv" ||
      pathname === "/api/elo/subscribers.csv" ||
      (pathname === "/api/elo/csv" && url.searchParams.get("type") === "subs");

    if (isEloCsv || isSubsCsv) {
      const data = await store.getEloData(req.env);
      const snapshots = data.snapshots || [];
      if (isSubsCsv) {
        sendCsv(
          res,
          "fysc-subscribers-history.csv",
          buildMatrixCsv(snapshots, (snap, e) => Math.round(e.subscribers)),
        );
      } else {
        sendCsv(
          res,
          "fysc-elo-history.csv",
          buildMatrixCsv(snapshots, (snap, e) => Math.round(e.elo * 10) / 10),
        );
      }
      return;
    }

    // Per-user CSV exports (same matrix layout, one column for that channel).
    if (
      pathname === "/api/elo/user/elo.csv" ||
      pathname === "/api/elo/user/subs.csv" ||
      pathname === "/api/elo/user/subscribers.csv" ||
      pathname === "/api/elo/user/csv"
    ) {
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
      const label = user.name || user.channelId;
      const type = (url.searchParams.get("type") || "").toLowerCase();
      const wantSubs =
        pathname.endsWith("/subs.csv") ||
        pathname.endsWith("/subscribers.csv") ||
        (pathname.endsWith("/user/csv") && type === "subs");
      const header = ["date", label].map(csvCell).join(",");
      const lines = [header];
      for (const p of user.history) {
        lines.push(
          [p.at, wantSubs ? p.subscribers : p.elo].map(csvCell).join(","),
        );
      }
      const csv = lines.join("\n") + "\n";
      sendCsv(
        res,
        wantSubs
          ? `fysc-subscribers-${user.channelId}.csv`
          : `fysc-elo-${user.channelId}.csv`,
        csv,
      );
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
