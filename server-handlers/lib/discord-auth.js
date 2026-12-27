const crypto = require('crypto');

const isHttpsLike = (req) => Boolean(
  req?.headers?.['x-forwarded-proto'] === 'https' ||
  process.env.VERCEL ||
  process.env.CF_PAGES ||
  process.env.NODE_ENV === 'production'
);

const FRONTEND_ORIGIN = () => String(process.env.FRONTEND_ORIGIN || '').replace(/\/$/, '');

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

function signValueWithSecret(value, secret) {
  return crypto.createHmac('sha256', secret || getSessionSecret()).update(value).digest('hex');
}

function serializeSession(session) {
  const payload = base64UrlEncode(JSON.stringify(session));
  const signature = signValue(payload);
  return `${payload}.${signature}`;
}

function deserializeSession(rawValue, secret) {
  if (!rawValue) return null;

  try {
    const [payload, signature] = String(rawValue).split('.');
    if (!payload || !signature) return null;
    const expected = signValueWithSecret(payload, secret);
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;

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



function getSessionFromRequest(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (bearer) return deserializeSession(bearer[1], req.env?.DISCORD_SESSION_SECRET);
  const cookies = parseCookies(req.headers.cookie || '');
  const raw = cookies.discord_session;
  return deserializeSession(raw, req.env?.DISCORD_SESSION_SECRET);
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

function setSessionCookie(session, secret, req) {
  const value = serializeSignedSession(session, secret);
  const secure = isHttpsLike(req);
  return setCookie('discord_session', value, { secure });
}

function serializeSignedSession(session, secret) {
  const payload = base64UrlEncode(JSON.stringify(session));
  return `${payload}.${signValueWithSecret(payload, secret)}`;
}

function getSessionExchangeToken(session, secret, expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000) {
  return serializeSignedSession({ ...session, exchangeExpiresAt: expiresAt }, secret);
}

function consumeSessionExchangeToken(token, secret) {
  const session = deserializeSession(token, secret);
  if (!session || !Number.isFinite(Number(session.exchangeExpiresAt)) || Date.now() > Number(session.exchangeExpiresAt)) return null;
  const { exchangeExpiresAt, ...userSession } = session;
  return userSession;
}

function setStateCookieForRequest(value, req) {
  return setCookie('discord_oauth_state', value, { secure: isHttpsLike(req) });
}

function setRedirectCookieForRequest(value, req) {
  return setCookie('discord_oauth_redirect', String(value || 'connect'), {
    secure: isHttpsLike(req),
    maxAge: 60 * 5,
  });
}

function setReturnToCookie(value, req) {
  const returnTo = String(value || '/connect/');
  const safeReturnTo = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/connect/';
  return setCookie('discord_oauth_return_to', safeReturnTo, { secure: isHttpsLike(req), maxAge: 60 * 5 });
}

function getReturnToFromRequest(req) {
  return parseCookies(req.headers.cookie || '').discord_oauth_return_to || '/connect/';
}

function setStateCookie(value, req) {
  return req ? setStateCookieForRequest(value, req) : setCookie('discord_oauth_state', value, { secure: isHttpsLike() });
}

function setRedirectCookie(value, req) {
  return req ? setRedirectCookieForRequest(value, req) : setCookie('discord_oauth_redirect', String(value || 'connect'), { secure: isHttpsLike(), maxAge: 60 * 5 });
}

function getStateFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies.discord_oauth_state || null;
}

function getRedirectFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies.discord_oauth_redirect || null;
}

function clearRedirectCookie(req) {
  return clearCookie('discord_oauth_redirect', req);
}

function clearCookie(name, req) {
  return setCookie(name, '', { maxAge: 0, secure: req ? isHttpsLike(req) : isHttpsLike() });
}

// YouTube chat auto-holds messages whose payload looks like a token/key:
// ALL-CAPS words, hex blobs, or words glued to trailing digits all trip it
// (lowercase gibberish like "shfhen" passes). So codes are lowercase words
// only, separated by spaces, no digits — indistinguishable from ordinary
// chat text. Word space 40^4 ~ 2.5M combinations is ample for a 10-min TTL.
const CONNECT_WORDS = [
  'sun', 'moon', 'star', 'fire', 'ice', 'wind', 'rain', 'snow', 'leaf', 'oak',
  'wolf', 'bear', 'hawk', 'fish', 'deer', 'crow', 'dove', 'swan', 'frog', 'ant',
  'red', 'blue', 'gold', 'jade', 'onyx', 'ruby', 'teal', 'pink', 'lime', 'navy',
  'ace', 'gem', 'sky', 'bay', 'fog', 'dew', 'ash', 'elm', 'ivy', 'palm',
];

function makeConnectId() {
  const words = Array.from({ length: 4 }, () => CONNECT_WORDS[crypto.randomInt(CONNECT_WORDS.length)]);
  // Store the id with spaces between the words: a single long alphanumeric
  // token trips the filter, spaced lowercase words read as plain text.
  // normalizeConnectId strips spaces, so lookups and the canonical Firebase
  // key are unchanged.
  return words.join(' ');
}

/**
 * YouTube chat treats a bare 12-character alphanumeric blob as spam/links and
 * eats it, so the command shown to users groups the code with dashes
 * (e.g. A1B2-C3D4-E5F6). The canonical Firebase id stays dash-free; lookups
 * strip the delimiters back out.
 */
function formatConnectId(connectId) {
  // Word-based ids keep their spaces and stay lowercase: ALL-CAPS words or
  // glued digits read as a key/token and trip YouTube chat's filter, while
  // spaced lowercase words are ordinary chat text. Any legacy hex id
  // (e.g. A1B2C3D4E5F6) still gets dash-grouped instead.
  const raw = String(connectId ?? '');
  if (raw.includes(' ')) return raw.toLowerCase();
  const clean = raw.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (/^[0-9A-F]+$/.test(clean) && clean.length >= 8) return clean.replace(/(.{4})(?=.)/g, '$1-');
  return clean;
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
  setReturnToCookie,
  getReturnToFromRequest,
  getStateFromRequest,
  getRedirectFromRequest,
  clearRedirectCookie,
  makeConnectId,
  formatConnectId,
  normalizeConnectId,
  serializeSession,
  deserializeSession,
  getSessionExchangeToken,
  consumeSessionExchangeToken,
  FRONTEND_ORIGIN,
};
