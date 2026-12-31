import leaderboard from '../server-handlers/leaderboard.js';
import connect from '../server-handlers/connect/[connectId].js';
import generateConnectCode from '../server-handlers/connect/generate.js';
import discordLogin from '../server-handlers/discord/login.js';
import discordCallback from '../server-handlers/discord/callback.js';
import discordMe from '../server-handlers/discord/me.js';
import youtubePost from '../server-handlers/yt/post/[channelId].js';
import dailyFysc from '../server-handlers/daily-fysc.js';
import elo from '../server-handlers/elo.js';
import { rollPeriods } from '../server-handlers/lib/daily-fysc-store.js';
import { runHandler } from './node-handler.js';

// Vercel route files are CommonJS modules; under nodejs_compat their require
// exports are available on the imported namespace's default member.
const api = (handler) => handler.default || handler;

// These are the concrete Vercel API routes in this repository. Dynamic routes
// are resolved below using the same path shapes as their Vercel filenames.
const routes = new Map([
  ['/api/leaderboard', api(leaderboard)],
  ['/api/leaderboard/top50', api(leaderboard)],
  ['/api/leaderboard/update', api(leaderboard)],
  ['/api/leaderboard/weather/cooldown', api(leaderboard)],
  ['/api/leaderboard/nationality', api(leaderboard)],
  ['/api/leaderboard/weather', api(leaderboard)],
  ['/api/leaderboard/counter', api(leaderboard)],
  ['/api/connect/generate', api(generateConnectCode)],
  ['/api/discord/login', api(discordLogin)],
  ['/api/discord/callback', api(discordCallback)],
  ['/api/discord/me', api(discordMe)],
  ['/api/daily-fysc', api(dailyFysc)],
  ['/api/daily-fysc/add', api(dailyFysc)],
  ['/api/daily-fysc/admin', api(dailyFysc)],
  ['/api/daily-fysc/stream', api(dailyFysc)],
  ['/api/daily-fysc/stream-status', api(dailyFysc)],
  ['/api/elo', api(elo)],
  ['/api/elo/csv', api(elo)],
  ['/api/elo/elo.csv', api(elo)],
  ['/api/elo/subs.csv', api(elo)],
  ['/api/elo/subscribers.csv', api(elo)],
  ['/api/elo/history', api(elo)],
  ['/api/elo/gains', api(elo)],
  ['/api/elo/hourly-gain', api(elo)],
  ['/api/elo/daily-gain', api(elo)],
  ['/api/elo/snapshot', api(elo)],
  ['/api/elo/purge-first', api(elo)],
  ['/api/elo/repair', api(elo)],
  ['/api/elo/user', api(elo)],
  ['/api/elo/user/csv', api(elo)],
  ['/api/elo/user/elo.csv', api(elo)],
  ['/api/elo/user/subs.csv', api(elo)],
  ['/api/elo/user/subscribers.csv', api(elo)],
]);

function matchRoute(path) {
  return routes.get(path)
    ?? (/^\/api\/leaderboard\/[^/]+$/.test(path) ? api(leaderboard) : null)
    ?? (/^\/api\/connect\/[^/]+$/.test(path) ? api(connect) : null)
    ?? (/^\/api\/yt\/post\/[^/]+$/.test(path) ? api(youtubePost) : null)
    ?? (/^\/api\/daily-fysc\/add\/[^/]+$/.test(path) ? api(dailyFysc) : null)
    ?? (/^\/api\/daily-fysc\/post\/[^/]+$/.test(path) ? api(dailyFysc) : null)
    ?? (/^\/api\/elo\/user\/[^/]+$/.test(path) ? api(elo) : null);
}

async function applyBearerSession(request, env, path) {
  const authorization = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match || !String(path).startsWith('/api/')) return null;
  const secret = env.DISCORD_SESSION_SECRET;
  if (!secret) return null;

  const token = match[1];
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return { reason: 'bad_token' };
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signatureBytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
  const expected = Array.from(signatureBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (signature.length !== expected.length) return { reason: 'bad_signature' };
  let difference = 0;
  for (let index = 0; index < signature.length; index++) difference |= signature.charCodeAt(index) ^ expected.charCodeAt(index);
  if (difference !== 0) return null;

  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
    const decoded = atob(padded);
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    const session = JSON.parse(new TextDecoder().decode(bytes));
    if (!session || !session.discordUserId || Date.now() > Number(session.exchangeExpiresAt || 0)) return null;
    return {
      token,
      discordUserId: String(session.discordUserId),
      discordUsername: session.discordUsername || null,
      avatar: session.avatar || null,
      connectedAt: session.connectedAt || null,
    };
  } catch (_) {
    return null;
  }
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.CORS_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  });
  if (origin && allowed.includes('*')) headers.set('Access-Control-Allow-Origin', '*');
  else if (origin && allowed.includes(origin)) headers.set('Access-Control-Allow-Origin', origin);
  else if (!origin) headers.set('Access-Control-Allow-Origin', '*');
  return headers;
}


// --- API traffic counting -------------------------------------------------
// Requests are counted in memory per isolate and flushed to D1 in batches
// (every 50 requests or 30s), so counting itself costs almost no D1 writes.
// Counts are therefore approximate: an isolate that dies before flushing
// loses at most its unflushed batch.
const trafficPending = new Map(); // "minute|path" -> count
let trafficPendingTotal = 0;
let trafficLastFlush = Date.now();
let trafficTableReady = false;

function countTraffic(path) {
  const minute = new Date().toISOString().slice(0, 16) + ':00.000Z';
  const key = minute + '|' + path;
  trafficPending.set(key, (trafficPending.get(key) || 0) + 1);
  trafficPendingTotal += 1;
}

async function flushTraffic(env) {
  if (!env.DB || trafficPendingTotal === 0) return;
  const batch = [...trafficPending.entries()];
  trafficPending.clear();
  trafficPendingTotal = 0;
  trafficLastFlush = Date.now();
  try {
    if (!trafficTableReady) {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS api_traffic (
           minute TEXT NOT NULL, path TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (minute, path))`,
      ).run();
      trafficTableReady = true;
    }
    const statements = batch.map(([key, count]) => {
      const sep = key.indexOf('|');
      return env.DB.prepare(
        `INSERT INTO api_traffic (minute, path, requests) VALUES (?, ?, ?)
         ON CONFLICT(minute, path) DO UPDATE SET requests = requests + excluded.requests`,
      ).bind(key.slice(0, sep), key.slice(sep + 1), count);
    });
    // Keep 3 days of minute buckets; anything older is deleted.
    statements.push(env.DB.prepare(
      "DELETE FROM api_traffic WHERE minute < datetime('now', '-3 days')",
    ));
    await env.DB.batch(statements);
  } catch (error) {
    console.error('Traffic flush failed', error);
  }
}


function isTrafficAdmin(env, discordUserId) {
  if (!discordUserId) return false;
  // ADMIN_DISCORD_IDS secret holds the admin Discord ID(s); extract digit
  // runs so quotes/brackets/JSON formatting in the secret cannot break it.
  const ids = [env.ADMIN_DISCORD_IDS, env.ADMIN_ACCESS_LIST]
    .filter(Boolean).join(',').match(/\d{5,}/g) || [];
  return ids.includes(String(discordUserId).trim());
}

async function trafficAdminSession(request, env) { // returns {session} or {reason}
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') || '');
  const cookie = /(?:^|;\s*)discord_session=([^;]+)/.exec(request.headers.get('Cookie') || '');
  const token = bearer?.[1] || (cookie ? decodeURIComponent(cookie[1]) : null);
  if (!token) return { reason: 'no_token' };
  // Match discord-auth.js: sessions are signed with this fallback when the
  // DISCORD_SESSION_SECRET binding is not set on the Worker.
  const sessionSecret = env.DISCORD_SESSION_SECRET || 'dev-discord-session-secret';
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return { reason: 'bad_token' };
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(sessionSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
  const expected = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (signature.length !== expected.length) return { reason: 'bad_signature' };
  let diff = 0;
  for (let i = 0; i < signature.length; i++) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return { reason: 'bad_signature' };
  try {
    const session = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    return isTrafficAdmin(env, session?.discordUserId)
      ? { session }
      : { reason: 'not_admin', discordUserId: session?.discordUserId || null };
  } catch (_) { return { reason: 'bad_token' }; }
}

async function trafficReport(env) {
  const quota = 100000; // Workers free plan requests/day
  const now = new Date();
  const dayStart = now.toISOString().slice(0, 10) + 'T00:00:00.000Z';
  const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
  const dayAgo = new Date(now.getTime() - 86400_000).toISOString();
  const threeDaysAgo = new Date(now.getTime() - 3 * 86400_000).toISOString();
  let today = 0, lastHour = 0, last24h = 0, hourly = [], topPaths = [];
  if (env.DB) {
    try {
      const sums = await env.DB.prepare(
        `SELECT
           SUM(CASE WHEN minute >= ? THEN requests ELSE 0 END) AS today,
           SUM(CASE WHEN minute >= ? THEN requests ELSE 0 END) AS last_hour,
           SUM(requests) AS last_24h
         FROM api_traffic WHERE minute >= ?`,
      ).bind(dayStart, hourAgo, dayAgo).first();
      today = sums?.today || 0;
      lastHour = sums?.last_hour || 0;
      last24h = sums?.last_24h || 0;
      const hours = await env.DB.prepare(
        `SELECT substr(minute, 1, 13) || ':00:00.000Z' AS hour, SUM(requests) AS requests
         FROM api_traffic WHERE minute >= ? GROUP BY hour ORDER BY hour`,
      ).bind(threeDaysAgo).all();
      hourly = (hours.results || []).map((h) => ({
        ...h,
        percent: Math.round((h.requests / quota) * 10000) / 100,
      }));
      const paths = await env.DB.prepare(
        `SELECT path, SUM(requests) AS requests FROM api_traffic
         WHERE minute >= ? GROUP BY path ORDER BY requests DESC LIMIT 10`,
      ).bind(dayAgo).all();
      topPaths = paths.results || [];
    } catch (_) { /* table not created yet: report zeros */ }
  }
  // Include this isolate's unflushed requests in today's count.
  today += trafficPendingTotal;
  lastHour += trafficPendingTotal;
  const ratePerHour = lastHour;
  const projectedDay = Math.round(ratePerHour * 24);
  return {
    quota,
    today,
    todayPercent: Math.round((today / quota) * 1000) / 10,
    lastHour,
    last24h,
    ratePerHour,
    projectedDay,
    projectedPercent: Math.round((projectedDay / quota) * 1000) / 10,
    hourly,
    topPaths,
    generatedAt: now.toISOString(),
  };
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path !== '/api' && !path.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'API only' }), {
        status: 404,
        headers: corsHeaders(request, env),
      });
    }

    // Preflight must succeed for every API path (incl. /api/traffic, which
    // has no handler route) or browsers block the real request on CORS.
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (path === '/api/traffic' && request.method === 'GET') {
      // Traffic data (incl. endpoint breakdown) is admin-only.
      const adminCheck = await trafficAdminSession(request, env);
      if (!adminCheck.session) {
        return new Response(JSON.stringify({ error: 'Admin access required', reason: adminCheck.reason, discordUserId: adminCheck.discordUserId || null }), {
          status: 403,
          headers: { ...Object.fromEntries(corsHeaders(request, env)), 'Content-Type': 'application/json' },
        });
      }
      await flushTraffic(env);
      const report = await trafficReport(env);
      return new Response(JSON.stringify(report), {
        status: 200,
        headers: { ...Object.fromEntries(corsHeaders(request, env)), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    countTraffic(path);
    if (trafficPendingTotal >= 50 || Date.now() - trafficLastFlush >= 30000) {
      if (ctx?.waitUntil) ctx.waitUntil(flushTraffic(env));
      else flushTraffic(env);
    }

    const handler = matchRoute(path);
    if (!handler) {
      return new Response(JSON.stringify({ error: 'Route not found' }), {
        status: 404,
        headers: corsHeaders(request, env),
      });
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    // An invalid/expired Bearer token must NOT break the whole site: treat the
    // request as a guest. Public endpoints (leaderboard, nationality, odometer,
    // ...) keep working, and endpoints that genuinely need auth still return
    // 401 themselves via requireDiscordSession.
    const bearerSession = await applyBearerSession(request, env, path);
    if (bearerSession) {
      if (path === '/api/discord/me' && request.method === 'GET') {
        const response = new Response(JSON.stringify({ session: bearerSession, stats: null }), {
          status: 200,
          headers: corsHeaders(request, env),
        });
        response.headers.set('Content-Type', 'application/json');
        return response;
      }
      const headers = new Headers(request.headers);
      headers.set('Cookie', `discord_session=${encodeURIComponent(bearerSession.token)}`);
      const authenticated = new Request(request, { headers });
      const response = await runHandler(handler, authenticated, env, path);
      const responseHeaders = new Headers(response.headers);
      for (const [key, value] of corsHeaders(request, env)) responseHeaders.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
    }

    try {
      const response = await runHandler(handler, request, env, path);
      const headers = new Headers(response.headers);
      const cors = corsHeaders(request, env);
      for (const [key, value] of cors) headers.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      console.error('API request failed', error);
      return Response.json({ error: 'Internal server error' }, {
        status: 500,
        headers: corsHeaders(request, env),
      });
    }
  },

  async scheduled(controller, env) {
    // Recompute current conditions hourly; refresh the longer outlook every six
    // hours. Call the handler directly rather than making a request to Worker.
    const scheduledHour = new Date(controller.scheduledTime).getUTCHours();
    const refresh = scheduledHour % 6 === 0 ? 'forecast' : 'current';
    const request = new Request(`https://fysc.internal/api/leaderboard/weather?refresh=${refresh}`);
    const response = await runHandler(api(leaderboard), request, env, '/api/leaderboard/weather');
    if (!response.ok) throw new Error(`Scheduled ${refresh} refresh failed: HTTP ${response.status}`);
    const { refreshed } = await response.json();
    console.log(`Refreshed ${refresh} weather for ${refreshed} nationalities`);

    // Backfill YouTube channel profiles that were stored by the scrape fallback
    // so they get the authoritative name/avatar from the Data API.
    try {
      const backfilled = await leaderboard.refreshFallbackYouTubeProfiles();
      if (backfilled.length) console.log(`Refreshed ${backfilled.length} fallback YouTube profiles`);
    } catch (error) {
      console.error('YouTube profile backfill failed', error);
    }

    // Daily FYSC: open the next period when the current one has ended and the
    // configured host frequency (daily / 3 days / 8 hours) has elapsed.
    try {
      const rolled = await rollPeriods(env, new Date(controller.scheduledTime));
      if (rolled.created && rolled.period) console.log(`Started Daily FYSC period ${rolled.period.id}`);
    } catch (error) {
      console.error('Daily FYSC period roll failed', error);
    }

    // Elo: snapshot every channel's subscriber count each hour into D1 so the
    // Elo + hourly/daily sub gain pages have history to compute from.
    try {
      const snap = await elo.snapshotFromLeaderboard(env, new Date(controller.scheduledTime));
      console.log(
        `Elo snapshot: ${snap.written} channels at ${snap.at}` +
          (snap.repaired ? ` (repaired ${snap.repaired})` : "") +
          (snap.backfilled ? ` (backfilled ${snap.backfilled})` : ""),
      );
    } catch (error) {
      console.error('Elo hourly snapshot failed', error);
    }
  },
};
