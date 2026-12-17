import leaderboard from '../api/leaderboard.js';
import connect from '../api/connect/[connectId].js';
import generateConnectCode from '../api/connect/generate.js';
import discordLogin from '../api/discord/login.js';
import discordCallback from '../api/discord/callback.js';
import discordMe from '../api/discord/me.js';
import youtubePost from '../api/yt/post/[channelId].js';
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
]);

function matchRoute(path) {
  return routes.get(path)
    ?? (/^\/api\/leaderboard\/[^/]+$/.test(path) ? api(leaderboard) : null)
    ?? (/^\/api\/connect\/[^/]+$/.test(path) ? api(connect) : null)
    ?? (/^\/api\/yt\/post\/[^/]+$/.test(path) ? api(youtubePost) : null);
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
  if (origin && allowed.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return headers;
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path !== '/api' && !path.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'API only' }), {
        status: 404,
        headers: corsHeaders(request, env),
      });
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
    // Call the handler directly rather than making a request back to this Worker.
    const request = new Request('https://fysc.internal/api/leaderboard?refresh=forecast');
    const response = await runHandler(api(leaderboard), request, env, '/api/leaderboard/weather');
    if (!response.ok) throw new Error(`Scheduled forecast refresh failed: HTTP ${response.status}`);
    const { refreshed } = await response.json();
    console.log(`Refreshed forecasts for ${refreshed} nationalities`);
  },
};
