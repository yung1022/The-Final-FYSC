const {
  getSessionFromRequest,
  requireDiscordSession,
} = require("./lib/discord-auth");
const {
  displayedSubscribers: mainDisplayedSubscribers,
} = require("../lib/offline-growth");
const {
  fetchYouTubeChannelProfileWithSource,
} = require("../lib/youtube-channel");
const store = require("./lib/daily-fysc-store");
const configuredPostCommands = require("./yt/post/commands.json");

function readBody(req) {
  if (req.body && typeof req.body === "object")
    return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text.trim()) {
          resolve({});
          return;
        }
        resolve(JSON.parse(text));
      } catch (error) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

function sanitizeString(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function sanitizeNumber(value, fallback = 0) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function getPostCommands(commands = configuredPostCommands) {
  if (!Array.isArray(commands) || commands.length === 0) {
    throw new Error("Post commands JSON must contain a non-empty array");
  }
  const seenIds = new Set();
  return commands.map((command) => {
    const id = String(command?.id ?? "").trim();
    const name = String(command?.name ?? "").trim();
    const multiplier = Number(command?.multiplier);
    if (
      !id ||
      !name ||
      !Number.isFinite(multiplier) ||
      multiplier <= 0 ||
      seenIds.has(id)
    ) {
      throw new Error(
        "Each post command needs a unique id, name, and positive multiplier",
      );
    }
    seenIds.add(id);
    return { id, name, multiplier };
  });
}

async function readMainLeaderboardEntries() {
  const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
  if (!FIREBASE_URL) return [];
  try {
    const response = await fetch(`${FIREBASE_URL}/leaderboard.json`);
    if (!response.ok) return [];
    const data = await response.json();
    if (!data) return [];
    return Object.entries(data).map(([key, value]) => {
      const entry = value && typeof value === "object" ? value : {};
      return { ...entry, userId: entry.userId || key };
    });
  } catch (_) {
    return [];
  }
}

async function findMainEntryByChannelId(channelId) {
  const entries = await readMainLeaderboardEntries();
  const clean = String(channelId ?? "").trim();
  if (!clean) return null;
  return (
    entries.find((entry) => {
      const storedId = String(
        entry?.ytid ?? entry?.youtubeChannelId ?? entry?.channelId ?? "",
      ).trim();
      return storedId === clean;
    }) || null
  );
}

function publicEntryView(entry) {
  if (!entry) return null;
  return {
    channelId: entry.channelId,
    name: entry.name || null,
    image: entry.image || null,
    // A normal user only ever sees their own subscriber count.
    subscribers: Math.round(store.displayedSubscribers(entry)),
  };
}

function adminEntryView(entry) {
  return {
    channelId: entry.channelId,
    userId: entry.userId,
    name: entry.name || null,
    image: entry.image || null,
    subscribers: Math.round(store.displayedSubscribers(entry)),
    storedSubscribers: Math.round(sanitizeNumber(entry.subscribers, 0)),
    tempsub: Math.round(sanitizeNumber(entry.tempsub, 0)),
    ytgrowth: sanitizeNumber(entry.ytgrowth, 0),
    video: sanitizeNumber(entry.video, 0),
    short: sanitizeNumber(entry.short, 0),
    lastPostAt: entry.lastPostAt || null,
    updatedAt: entry.updatedAt,
  };
}

function sortByDisplayed(entries) {
  return [...entries].sort(
    (a, b) => store.displayedSubscribers(b) - store.displayedSubscribers(a),
  );
}

function isAdmin(req) {
  const session = getSessionFromRequest(req);
  return Boolean(
    session &&
    session.discordUserId &&
    store.isAdminUser(req.env, session.discordUserId),
  );
}

function requireAdmin(req) {
  const session = requireDiscordSession(req);
  if (!store.isAdminUser(req.env, session.discordUserId)) {
    const error = new Error("Admin access required");
    error.statusCode = 403;
    throw error;
  }
  return session;
}

async function resolvePeriodForDisplay(req, url) {
  const requestedId = sanitizeString(url.searchParams.get("periodId"));
  if (requestedId) {
    const period = await store.getPeriod(req.env, requestedId);
    return { period, active: period?.status === "active" };
  }
  const active = await store.getActivePeriod(req.env);
  if (active) return { period: active, active: true };
  const periods = await store.listPeriods(req.env);
  return { period: periods[0] || null, active: false };
}

async function handleGet(req, res, url) {
  const { period, active } = await resolvePeriodForDisplay(req, url);
  const session = getSessionFromRequest(req);
  const admin = isAdmin(req);

  if (!period) {
    sendJson(res, 200, {
      period: null,
      active: false,
      entry: null,
      entries: admin ? [] : undefined,
      admin,
    });
    return;
  }

  const entries = await store.listEntries(req.env, period.id);

  if (admin) {
    sendJson(res, 200, {
      period,
      active,
      admin: true,
      settings: await store.readSettings(req.env),
      entries: sortByDisplayed(entries).map(adminEntryView),
    });
    return;
  }

  // Normal users only see their own subscriber count for the period.
  let ownEntry = null;
  if (session?.discordUserId) {
    ownEntry =
      entries.find(
        (entry) => String(entry.userId) === String(session.discordUserId),
      ) || null;
  }

  sendJson(res, 200, {
    period,
    active,
    admin: false,
    entry: publicEntryView(ownEntry),
  });
}

async function handleAdd(req, res, url, channelIdFromPath) {
  const body = req.method === "GET" ? {} : await readBody(req);
  const channelId = sanitizeString(
    channelIdFromPath ??
      body.channelId ??
      body.channel ??
      body.youtubeChannelId ??
      url.searchParams.get("channelId") ??
      url.searchParams.get("channel") ??
      url.searchParams.get("youtubeChannelId"),
  );
  if (!channelId) {
    sendJson(res, 400, { error: "channelId is required" });
    return;
  }

  const period = await store.getActivePeriod(req.env);
  if (!period) {
    sendJson(res, 409, { error: "No active Daily FYSC period" });
    return;
  }

  const session = getSessionFromRequest(req);
  const existing = await store.getEntry(req.env, period.id, channelId);
  const mainEntry = await findMainEntryByChannelId(channelId);

  let name =
    sanitizeString(body.name) ||
    existing?.name ||
    mainEntry?.youtubeName ||
    mainEntry?.name ||
    null;
  let image =
    sanitizeString(body.image) ||
    existing?.image ||
    mainEntry?.youtubeImage ||
    mainEntry?.image ||
    null;
  if (!name || !image) {
    const { profile } = await fetchYouTubeChannelProfileWithSource(channelId);
    name = name || profile.name || null;
    image = image || profile.image || null;
  }

  let subscribers;
  if (body.subscribers != null) {
    subscribers = sanitizeNumber(body.subscribers, 0);
  } else if (existing) {
    subscribers = existing.subscribers;
  } else if (mainEntry) {
    subscribers = mainDisplayedSubscribers(mainEntry);
  } else {
    subscribers = 0;
  }

  const entry = await store.saveUserEntry(req.env, period.id, {
    channelId,
    userId:
      sanitizeString(body.discordUserId) ||
      session?.discordUserId ||
      existing?.userId ||
      channelId,
    name,
    image,
    subscribers,
  });

  sendJson(res, 200, {
    message: "Added to Daily FYSC",
    periodId: period.id,
    entry: publicEntryView(entry),
  });
}

async function handlePost(req, res, url, channelIdFromPath) {
  const body = req.method === "GET" ? {} : await readBody(req);
  const channelId = sanitizeString(
    channelIdFromPath ?? body.channelId ?? url.searchParams.get("channelId"),
  );
  if (!channelId) {
    sendJson(res, 400, { error: "channelId is required" });
    return;
  }

  const period = await store.getActivePeriod(req.env);
  if (!period) {
    sendJson(res, 409, { error: "No active Daily FYSC period" });
    return;
  }

  const existing = await store.getEntry(req.env, period.id, channelId);
  if (!existing) {
    sendJson(res, 404, {
      error: "channelId is not part of the active Daily FYSC period",
      message: "Add your channel with POST /api/daily-fysc/add first",
    });
    return;
  }

  const commands = getPostCommands();
  const commandId = String(
    body.commandId || url.searchParams.get("commandId") || "default",
  ).trim();
  const command = commands.find((item) => item.id === commandId);
  if (!command) {
    sendJson(res, 400, {
      error: "Unknown commandId",
      commandId,
      availableCommands: commands,
    });
    return;
  }

  // Same posting growth logic as the main YouTube post, without nation/weather.
  const result = await store.applyPost(req.env, period.id, channelId, {
    commandId: command.id,
    commandMultiplier: command.multiplier,
  });

  sendJson(res, 200, {
    channelId,
    periodId: period.id,
    commandId: command.id,
    commandName: command.name,
    commandMultiplier: command.multiplier,
    availableCommands: commands,
    addedGrowth: result.addedGrowth,
    subGain: Number(result.tempSubGain),
    currentYtGrowth: result.entry.ytgrowth,
    tempsub: Number(result.entry.tempsub),
    ytofflineduration: Number(result.entry.ytofflineduration),
    subscribers: Math.round(store.displayedSubscribers(result.entry)),
    message: `Post successful, gained ${Number(result.addedGrowth).toFixed(2)} growth!`,
  });
}

async function handleAdmin(req, res, url) {
  const session = requireAdmin(req);

  if (req.method === "GET") {
    const periods = await store.listPeriods(req.env);
    const activePeriod = await store.getActivePeriod(req.env);
    const entries = activePeriod
      ? sortByDisplayed(await store.listEntries(req.env, activePeriod.id))
      : [];
    sendJson(res, 200, {
      admin: true,
      discordUserId: session.discordUserId,
      settings: await store.readSettings(req.env),
      periods,
      activePeriod,
      entries: entries.map(adminEntryView),
    });
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const body = await readBody(req);
  const action = sanitizeString(body.action);

  if (action === "create-period") {
    const period = await store.createPeriod(req.env, {
      name: body.name,
      startsAt: body.startsAt,
      durationHours: body.durationHours,
      notes: body.notes,
    });
    const activated =
      body.activate === false
        ? period
        : await store.activatePeriod(req.env, period.id);
    sendJson(res, 201, { period: activated });
    return;
  }

  if (action === "activate") {
    const periodId = sanitizeString(body.periodId);
    if (!periodId)
      throw Object.assign(new Error("periodId is required"), {
        statusCode: 400,
      });
    sendJson(res, 200, {
      period: await store.activatePeriod(req.env, periodId),
    });
    return;
  }

  if (action === "end") {
    const periodId = sanitizeString(body.periodId);
    if (!periodId)
      throw Object.assign(new Error("periodId is required"), {
        statusCode: 400,
      });
    sendJson(res, 200, { period: await store.endPeriod(req.env, periodId) });
    return;
  }

  if (action === "delete") {
    const periodId = sanitizeString(body.periodId);
    if (!periodId)
      throw Object.assign(new Error("periodId is required"), {
        statusCode: 400,
      });
    await store.deletePeriod(req.env, periodId);
    sendJson(res, 200, { deleted: true, periodId });
    return;
  }

  if (action === "set-frequency") {
    const settings = await store.setHostFrequency(
      req.env,
      sanitizeString(body.hostFrequency),
    );
    sendJson(res, 200, { settings });
    return;
  }

  if (action === "ensure-schema") {
    // Creates the Daily FYSC tables if they are missing — a no-CLI path for
    // mobile / dashboard-only deploys.
    await store.ensureSchema(req.env);
    sendJson(res, 200, { schemaReady: true });
    return;
  }

  if (action === "start-stream") {
    const periodId =
      sanitizeString(body.periodId) ||
      (await store.getActivePeriod(req.env))?.id;
    if (!periodId)
      throw Object.assign(new Error("periodId is required"), {
        statusCode: 400,
      });
    const period = await store.setPeriodStream(req.env, periodId, {
      url: body.streamUrl,
      durationHours: body.durationHours,
    });
    sendJson(res, 200, {
      period,
      stream: {
        shouldStream: store.isStreamLive(period),
        periodId,
        streamStartedAt: period.streamStartedAt,
        streamDurationHours: period.streamDurationHours,
        streamEndsAt: period.streamEndsAt,
      },
    });
    return;
  }

  if (action === "stop-stream") {
    const periodId =
      sanitizeString(body.periodId) ||
      (await store.getActivePeriod(req.env))?.id;
    if (!periodId)
      throw Object.assign(new Error("periodId is required"), {
        statusCode: 400,
      });
    const period = await store.stopPeriodStream(req.env, periodId);
    sendJson(res, 200, { period, stream: { shouldStream: false, periodId } });
    return;
  }

  sendJson(res, 400, { error: "Unknown admin action" });
}

function hasStreamToken(req, url) {
  const expected =
    sanitizeString(req.env?.DAILY_FYSC_STREAM_TOKEN) ||
    sanitizeString(process.env.DAILY_FYSC_STREAM_TOKEN);
  if (!expected) return false;
  const provided =
    sanitizeString(req.headers?.["x-daily-fysc-token"]) ||
    sanitizeString(url.searchParams.get("token"));
  return Boolean(provided) && provided === expected;
}

async function handleStream(req, res, url) {
  const authorized = hasStreamToken(req, url) || isAdmin(req);
  if (!authorized) {
    sendJson(res, 403, { error: "Stream token or admin access required" });
    return;
  }

  if (url.pathname.endsWith("/stream-status")) {
    const period = await store.getActivePeriod(req.env);
    const shouldStream = store.isStreamLive(period);
    sendJson(res, 200, {
      shouldStream,
      periodId: period?.id || null,
      periodName: period?.name || null,
      streamStartedAt: period?.streamStartedAt || null,
      streamDurationHours: period?.streamDurationHours || null,
      streamEndsAt: period?.streamEndsAt || null,
      streamUrl: period?.streamUrl || null,
    });
    return;
  }

  const period = await store.getActivePeriod(req.env);
  if (!period) {
    sendJson(res, 200, { period: null, entries: [] });
    return;
  }
  const entries = sortByDisplayed(await store.listEntries(req.env, period.id));
  sendJson(res, 200, {
    period,
    entries: entries.map((entry, index) => ({
      rank: index + 1,
      ...adminEntryView(entry),
    })),
  });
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
    if (pathname === "/api/daily-fysc" || pathname === "/api/daily-fysc/") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      await handleGet(req, res, url);
      return;
    }

    const addMatch = /^\/api\/daily-fysc\/add(?:\/([^/]+))?$/.exec(pathname);
    if (addMatch) {
      if (req.method !== "POST" && req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      await handleAdd(
        req,
        res,
        url,
        addMatch[1] ? decodeURIComponent(addMatch[1]) : null,
      );
      return;
    }

    const postMatch = /^\/api\/daily-fysc\/post\/([^/]+)$/.exec(pathname);
    if (postMatch) {
      if (req.method !== "POST" && req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      await handlePost(req, res, url, decodeURIComponent(postMatch[1]));
      return;
    }

    if (pathname === "/api/daily-fysc/admin") {
      await handleAdmin(req, res, url);
      return;
    }

    if (
      pathname === "/api/daily-fysc/stream" ||
      pathname === "/api/daily-fysc/stream-status"
    ) {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      await handleStream(req, res, url);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      error: error.message || "Daily FYSC request failed",
    });
  }
};

module.exports.getPostCommands = getPostCommands;
module.exports.isAdmin = isAdmin;
