/**
 * Self-contained demo host for the leaderboard.
 *
 * One process serves BOTH the static board (index.html, style.css, script.js,
 * the effect GIFs) and the API the page fetches, so opening
 * http://localhost:3333/ shows the full leaderboard with data.
 *
 *   node leaderboard/host.js            # http://localhost:3333
 *   PORT=8080 node leaderboard/host.js
 *
 * Data comes from leaderboard/sample-data.json if present (generate it with
 * `node leaderboard/generate-sample-data.js`), otherwise leaderboard/data.json.
 * Growth is recomputed per request against the current time, exactly like the
 * real API, so the counters keep rolling while the page is open.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { displayedSubscribers, sortByDisplayedSubscribers, DEFAULT_TOP_LIMIT } = require('./offline-growth');

const PORT = Number(process.env.PORT) || 3333;
const ROOT = __dirname;
const DATA_CANDIDATES = ['sample-data.json', 'data.json'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function readEntries() {
  for (const name of DATA_CANDIDATES) {
    const file = path.join(ROOT, name);
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {
      // try the next candidate
    }
  }
  return [];
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  // Resolve inside ROOT only.
  const file = path.normalize(path.join(ROOT, decodeURIComponent(rel)));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  // API the board fetches. Ranking uses displayed subscribers (stored count +
  // offline growth), computed now so the page always shows fresh growth.
  if (pathname === '/api/leaderboard/top50' || pathname === '/api/leaderboard') {
    const sorted = sortByDisplayedSubscribers(readEntries());
    const data = pathname.endsWith('/top50') ? sorted.slice(0, DEFAULT_TOP_LIMIT) : sorted;
    sendJson(res, 200, data.map((entry) => ({
      ...entry,
      displayedSubscribers: displayedSubscribers(entry),
    })));
    return;
  }

  serveStatic(res, pathname);
});

server.listen(PORT, () => {
  const using = DATA_CANDIDATES.find((n) => fs.existsSync(path.join(ROOT, n))) || 'none';
  console.log(`Leaderboard hosted at http://localhost:${PORT}/`);
  console.log(`Serving data from: ${using}  (API: /api/leaderboard/top50)`);
});
