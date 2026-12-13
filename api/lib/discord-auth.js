const crypto = require('crypto');

// Deployed on Vercel or Netlify (but not the local `netlify dev` server) means HTTPS,
// so cookies get the Secure flag.
const isHttpsLike = () => Boolean(
  !process.env.NETLIFY_DEV && (
    process.env.VERCEL ||
    process.env.NETLIFY ||
    process.env.SITE_ID ||
    process.env.NODE_ENV === 'production'
  )
);

function base64UrlEncode(value) {
  return Buffer.from(value).toString('base64url');
}

function base64UrlDecode(value) {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function getSessionSecret() {
  return process.env.DISCORD_SESSION_SECRET || 'dev-discord-session-secret';
}

function signValue(value) {
  return crypto.createHmac('sha256', getSessionSecret()).update(value).digest('hex');
}

function serializeSession(session) {
  const payload = base64UrlEncode(JSON.stringify(session));
  const signature = signValue(payload);
  return `${payload}.${signature}`;
}

function deserializeSession(rawValue) {
  if (!rawValue) return null;

  try {
    const [payload, signature] = String(rawValue).split('.');
    if (!payload || !signature) return null;
    if (signature !== signValue(payload)) return null;

    const decoded = base64UrlDecode(payload);
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (error) {
    return null;
  }
}

function parseCookies(rawCookieHeader = '') {
  const cookies = {};
  const pairs = String(rawCookieHeader).split(';');

  for (const pair of pairs) {
    const index = pair.indexOf('=');
    if (index === -1) continue;
    const key = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(value);
      } catch (error) {
        cookies[key] = value;
      }
    }
  }

  return cookies;
}

function setCookie(name, value, options = {}) {
  const secure = options.secure ?? isHttpsLike();
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];

  if (secure) parts.push('Secure');
  if (options.maxAge != null) parts.push(`Max-Age=${options.maxAge}`);

  return parts.join('; ');
}

function clearCookie(name) {
  return setCookie(name, '', { maxAge: 0, secure: isHttpsLike() });
}

function getSessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const raw = cookies.discord_session;
  return deserializeSession(raw);
}

function requireDiscordSession(req) {
  const session = getSessionFromRequest(req);
  if (!session || !session.discordUserId) {
    const error = new Error('Discord login required');
    error.statusCode = 401;
    throw error;
  }

  return session;
}

function setSessionCookie(session) {
  const value = serializeSession(session);
  return setCookie('discord_session', value, { secure: isHttpsLike() });
}

function setStateCookie(value) {
  return setCookie('discord_oauth_state', value, { secure: isHttpsLike() });
}

function setRedirectCookie(value) {
  return setCookie('discord_oauth_redirect', String(value || 'connect'), { secure: isHttpsLike(), maxAge: 60 * 5 });
}

function getStateFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies.discord_oauth_state || null;
}

function getRedirectFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies.discord_oauth_redirect || null;
}

function clearRedirectCookie() {
  return clearCookie('discord_oauth_redirect');
}

/**
 * The Discord OAuth redirect URI. Uses DISCORD_REDIRECT_URI when it is set;
 * otherwise falls back to this deployment's own /api/discord/callback URL.
 * Whatever value is used must also be registered in the Discord developer portal.
 */
function getDiscordRedirectUri(req) {
  if (process.env.DISCORD_REDIRECT_URI) return process.env.DISCORD_REDIRECT_URI;

  const headers = req?.headers || {};
  const host = headers['x-forwarded-host'] || headers.host;
  if (!host) return null;
  const forwardedProto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || (isHttpsLike() ? 'https' : 'http');
  return `${proto}://${host}/api/discord/callback`;
}

function makeConnectId() {
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

/**
 * YouTube chat treats a bare 12-character alphanumeric blob as spam/links and
 * eats it, so the command shown to users groups the code with dashes
 * (e.g. A1B2-C3D4-E5F6). The canonical Firebase id stays dash-free; lookups
 * strip the delimiters back out.
 */
function formatConnectId(connectId) {
  const clean = String(connectId ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, '$1-');
}

/** Turn any user-typed variant (with dashes, spaces, lowercase) back into the canonical id. */
function normalizeConnectId(connectId) {
  return String(connectId ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

module.exports = {
  parseCookies,
  setCookie,
  clearCookie,
  getSessionFromRequest,
  requireDiscordSession,
  setSessionCookie,
  setStateCookie,
  setRedirectCookie,
  getStateFromRequest,
  getRedirectFromRequest,
  clearRedirectCookie,
  getDiscordRedirectUri,
  makeConnectId,
  formatConnectId,
  normalizeConnectId,
  serializeSession,
  deserializeSession,
};
