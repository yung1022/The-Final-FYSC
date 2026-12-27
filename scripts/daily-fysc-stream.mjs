#!/usr/bin/env node
/**
 * Daily FYSC livestream renderer.
 *
 * Builds an engaging scene playlist for the active Daily FYSC period and pushes
 * it to YouTube over RTMP (via ffmpeg) for the admin-set duration:
 *
 *   - "leaderboard":  the top 20 channels by displayed subscribers
 *   - "fastest":      the top 5 fastest-growing channels (by yt growth)
 *   - "recent":       the top 5 most recently added channels
 *
 * The data list is re-fetched every REFRESH_SECONDS (default 15s) and the
 * scene rotates each cycle so newly added channels appear quickly.
 *
 * A single persistent ffmpeg reads raw RGB frames from stdin (pipe:0) and keeps
 * ONE RTMP connection open for the whole admin-set duration; Node writes the
 * frames at real time and swaps the scene image whenever the data refreshes.
 * This avoids the earlier reconnects (which left YouTube at "Preparing
 * stream") and the concat-playlist re-read quirks (where the data vanished).
 *
 * Usage: node scripts/daily-fysc-stream.mjs
 * Env:
 *   RTMP_URL            rtmp://a.rtmp.youtube.com/live2/<key>
 *   STREAM_DURATION     total seconds to stream (default from streamEndsAt)
 *   REFRESH_SECONDS     data-refresh interval in seconds (default 15)
 *   SCENE_SECONDS       override the per-scene duration (optional)
 *   OUTPUT_WIDTH/HEIGHT default 1080x1920 (9:16 Shorts)
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

// YouTube Shorts use a 9:16 vertical frame. Default to 1080x1920 so the
// stream plays as a Short (Shorts live).
const WIDTH = Number(process.env.OUTPUT_WIDTH || 1080);
const HEIGHT = Number(process.env.OUTPUT_HEIGHT || 1920);
const FPS = Number(process.env.FPS || 30);
// How often the leaderboard data is re-fetched from the API (default 15s).
// One cycle = one data fetch, split across all scenes, so the list refreshes
// every REFRESH_SECONDS. SCENE_SECONDS can still force a fixed per-scene time.
const REFRESH_SECONDS = Number(process.env.REFRESH_SECONDS || 15);
const SCENE_SECONDS = Number(process.env.SCENE_SECONDS || 0);
const DURATION = Number(process.env.STREAM_DURATION || 3600);
const RTMP_URL = process.env.RTMP_URL || "";

function fail(message) {
  console.error(`daily-fysc-stream: ${message}`);
  process.exit(1);
}

if (!RTMP_URL) fail("RTMP_URL is required");

// ---------------------------------------------------------------------------
// Palette / shared SVG helpers
// ---------------------------------------------------------------------------
const COLORS = {
  bg0: "#07111a",
  bg1: "#0f1d2b",
  panel: "#0d1d2b",
  line: "#1d3447",
  ink: "#f4f9fc",
  muted: "#9ab1c6",
  cyan: "#65dbff",
  green: "#79e7ad",
  gold: "#ffd479",
  red: "#ff8989",
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmt(n) {
  const num = Number(n);
  return Number.isFinite(num) ? Math.round(num).toLocaleString("en-US") : "0";
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("en-US", { timeZone: "UTC", hour12: false }) + " UTC";
}

// A tiny in-memory SVG "font renderer" isn't needed: we build the SVG scene
// markup and let ffmpeg/rsvg rasterize it. Each scene is a complete SVG.
// YouTube Shorts UI overlays a large part of the frame: the channel handle /
// back button at the top (~0-380px) and chat + input bar + like/share column
// at the bottom (~1240-1920px). Content must live inside the safe band below so
// nothing is covered by the Shorts chrome.
const SAFE_TOP = 420;
const SAFE_BOTTOM = 1840;
const SAFE_LEFT = 64;
const SAFE_RIGHT = 1016; // leaves room for the like/comment column on the right
const SAFE_WIDTH = SAFE_RIGHT - SAFE_LEFT;

function frameShell(title, subtitle, body, accent = COLORS.cyan, footer = "") {
  const padX = SAFE_LEFT;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${COLORS.bg0}"/>
      <stop offset="0.55" stop-color="${COLORS.bg1}"/>
      <stop offset="1" stop-color="${COLORS.bg0}"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${accent}"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0.15"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
  <rect x="${SAFE_LEFT - 16}" y="${SAFE_TOP - 16}" width="${SAFE_WIDTH + 32}" height="${SAFE_BOTTOM - SAFE_TOP + 32}" rx="26" fill="none" stroke="${COLORS.line}" stroke-width="3"/>
  <rect x="${SAFE_LEFT - 16}" y="${SAFE_TOP - 16}" width="14" height="${SAFE_BOTTOM - SAFE_TOP + 32}" fill="url(#accent)"/>
  <text x="${padX}" y="${SAFE_TOP + 54}" font-family="Manrope, Inter, Arial, sans-serif" font-size="52" font-weight="800" fill="${COLORS.ink}">${esc(title)}</text>
  <text x="${padX}" y="${SAFE_TOP + 96}" font-family="Manrope, Inter, Arial, sans-serif" font-size="24" fill="${COLORS.muted}">${esc(subtitle)}</text>
  <rect x="${padX}" y="${SAFE_TOP + 114}" width="${SAFE_WIDTH}" height="3" fill="${COLORS.line}"/>
  ${body}
  <text x="${padX}" y="${SAFE_BOTTOM - 16}" font-family="Manrope, Inter, Arial, sans-serif" font-size="20" fill="${COLORS.muted}">${esc(footer)}</text>
</svg>`;
}

// ---------------------------------------------------------------------------
// Avatar handling: download each avatar once and embed it in the SVG as a
// base64 data URI. rsvg-convert / frugal librsvg cannot reliably load remote
// images OR file:// URLs, so a data URI is the only dependable way to show the
// user's profile picture in the live.
// ---------------------------------------------------------------------------
const avatarCache = new Map(); // url -> data URI (or null)

async function downloadAvatar(url) {
  if (!url) return null;
  if (avatarCache.has(url)) return avatarCache.get(url);
  try {
    const response = await fetch(url);
    if (!response.ok) {
      avatarCache.set(url, null);
      return null;
    }
    const contentType = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const mime = /^image\//.test(contentType) ? contentType : 'image/jpeg';
    const bytes = Buffer.from(await response.arrayBuffer());
    const dataUri = `data:${mime};base64,${bytes.toString('base64')}`;
    avatarCache.set(url, dataUri);
    return dataUri;
  } catch (_) {
    avatarCache.set(url, null);
    return null;
  }
}

async function prefetchAvatars(entries) {
  const top = entries.slice(0, 20);
  for (const entry of top) {
    if (entry.image) await downloadAvatar(entry.image);
  }
}

function avatar(x, y, size, url, label) {
  // Circular avatar; if the URL is missing, show the initial letter.
  const initial = label
    ? esc(String(label).trim().charAt(0).toUpperCase() || '?')
    : '?';
  const dataUri = url ? avatarCache.get(url) : null;
  if (!dataUri) {
    return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}" fill="#16304a" stroke="${COLORS.cyan}" stroke-width="3"/>
      <text x="${x + size / 2}" y="${y + size / 2 + size * 0.14}" text-anchor="middle" font-family="Manrope, Arial, sans-serif" font-size="${size * 0.5}" font-weight="800" fill="${COLORS.ink}">${initial}</text>`;
  }
  const id = `av${Math.abs(hash(String(url)))}${x}${y}`;
  return `<defs><clipPath id="${id}"><circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}"/></clipPath></defs>
    <circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}" fill="#16304a" stroke="${COLORS.cyan}" stroke-width="3"/>
    <image href="${esc(dataUri)}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
}

function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------
function leaderboardScene(period, entries, footer) {
  // 20 rows inside the safe band (below the title block).
  const top = entries.slice(0, 20);
  const contentTop = SAFE_TOP + 150; // below title + divider
  const contentBottom = SAFE_BOTTOM - 56; // above footer
  const rowH = Math.floor((contentBottom - contentTop) / 20);
  const leftX = SAFE_LEFT;
  const rows = top
    .map((entry, index) => {
      const y = contentTop + index * rowH;
      const rank = index + 1;
      const name = esc(entry.name || entry.channelId || "Unknown");
      return `<g>
      <rect x="${leftX}" y="${y}" width="${SAFE_WIDTH}" height="${rowH - 6}" rx="12" fill="${rank <= 3 ? "rgba(101,219,255,0.10)" : "rgba(255,255,255,0.03)"}"/>
      <text x="${leftX + 16}" y="${y + rowH / 2 + 10}" font-family="Manrope, Arial, sans-serif" font-size="30" font-weight="800" fill="${rank === 1 ? COLORS.gold : rank <= 3 ? COLORS.cyan : COLORS.muted}">#${rank}</text>
      ${avatar(leftX + 74, y + 4, rowH - 14, entry.image, entry.name)}
      <text x="${leftX + 130}" y="${y + rowH / 2 + 10}" font-family="Manrope, Arial, sans-serif" font-size="26" font-weight="700" fill="${COLORS.ink}">${name.slice(0, 18)}</text>
      <text x="${SAFE_LEFT + SAFE_WIDTH - 16}" y="${y + rowH / 2 + 10}" text-anchor="end" font-family="Manrope, Arial, sans-serif" font-size="26" font-weight="800" fill="${COLORS.green}">${fmt(entry.subscribers)}</text>
    </g>`;
    })
    .join("\n");

  const body = `<text x="${SAFE_LEFT}" y="${contentTop - 14}" font-family="Manrope, Arial, sans-serif" font-size="20" font-weight="700" fill="${COLORS.muted}" letter-spacing="4">TOP 20 LEADERBOARD</text>\n${rows}`;
  return frameShell(
    period?.name || "Daily FYSC",
    `${period?.status || "active"} · ${entries.length} channels`,
    body,
    COLORS.cyan,
    footer,
  );
}

function fastestScene(period, entries, footer) {
  // 5 cards inside the safe band.
  const fastest = [...entries]
    .filter((entry) => Number(entry.ytgrowth ?? 0) > 0)
    .sort((a, b) => Number(b.ytgrowth ?? 0) - Number(a.ytgrowth ?? 0))
    .slice(0, 5);
  const contentTop = SAFE_TOP + 150;
  const contentBottom = SAFE_BOTTOM - 56;
  const gap = 18;
  const cardH = Math.floor((contentBottom - contentTop - gap * 4) / 5);
  const cards = fastest
    .map((entry, index) => {
      const y = contentTop + index * (cardH + gap);
      const name = esc(entry.name || entry.channelId || "Unknown");
      return `<g>
      <rect x="${SAFE_LEFT}" y="${y}" width="${SAFE_WIDTH}" height="${cardH}" rx="20" fill="${COLORS.panel}" stroke="${index === 0 ? COLORS.gold : COLORS.line}" stroke-width="4"/>
      <text x="${SAFE_LEFT + 34}" y="${y + cardH / 2 + 16}" font-family="Manrope, Arial, sans-serif" font-size="38" font-weight="800" fill="${index === 0 ? COLORS.gold : COLORS.cyan}">#${index + 1}</text>
      ${avatar(SAFE_LEFT + 96, y + cardH / 2 - 44, 88, entry.image, entry.name)}
      <text x="${SAFE_LEFT + 216}" y="${y + cardH / 2 - 6}" font-family="Manrope, Arial, sans-serif" font-size="30" font-weight="700" fill="${COLORS.ink}">${name.slice(0, 18)}</text>
      <text x="${SAFE_LEFT + 216}" y="${y + cardH / 2 + 30}" font-family="Manrope, Arial, sans-serif" font-size="20" fill="${COLORS.muted}">${fmt(entry.subscribers)} subs</text>
      <text x="${SAFE_LEFT + SAFE_WIDTH - 30}" y="${y + cardH / 2 + 26}" text-anchor="end" font-family="Manrope, Arial, sans-serif" font-size="44" font-weight="800" fill="${COLORS.green}">+${fmt(entry.ytgrowth)}</text>
    </g>`;
    })
    .join("\n");
  const empty = fastest.length
    ? ""
    : `<text x="${SAFE_LEFT + SAFE_WIDTH / 2}" y="${SAFE_TOP + 620}" text-anchor="middle" font-family="Manrope, Arial, sans-serif" font-size="34" fill="${COLORS.muted}">No growth recorded yet</text>`;
  return frameShell(
    "Fastest Growing",
    "Top 5 by YouTube growth",
    `${cards}${empty}`,
    COLORS.gold,
    footer,
  );
}

function recentScene(period, entries, footer) {
  // 5 newest channels inside the safe band.
  const recent = [...entries]
    .filter((entry) => entry.lastPostAt || entry.updatedAt)
    .sort(
      (a, b) =>
        new Date(b.lastPostAt || b.updatedAt).getTime() -
        new Date(a.lastPostAt || a.updatedAt).getTime(),
    )
    .slice(0, 5);
  const contentTop = SAFE_TOP + 150;
  const contentBottom = SAFE_BOTTOM - 56;
  const gap = 18;
  const cardH = Math.floor((contentBottom - contentTop - gap * 4) / 5);
  const rows = recent
    .map((entry, index) => {
      const y = contentTop + index * (cardH + gap);
      const name = esc(entry.name || entry.channelId || "Unknown");
      return `<g>
      <rect x="${SAFE_LEFT}" y="${y}" width="${SAFE_WIDTH}" height="${cardH}" rx="20" fill="${COLORS.panel}" stroke="${COLORS.line}" stroke-width="3"/>
      <text x="${SAFE_LEFT + 34}" y="${y + cardH / 2 + 16}" font-family="Manrope, Arial, sans-serif" font-size="38" font-weight="800" fill="${COLORS.cyan}">#${index + 1}</text>
      ${avatar(SAFE_LEFT + 96, y + cardH / 2 - 44, 88, entry.image, entry.name)}
      <text x="${SAFE_LEFT + 216}" y="${y + cardH / 2 - 6}" font-family="Manrope, Arial, sans-serif" font-size="30" font-weight="700" fill="${COLORS.ink}">${name.slice(0, 18)}</text>
      <text x="${SAFE_LEFT + 216}" y="${y + cardH / 2 + 30}" font-family="Manrope, Arial, sans-serif" font-size="20" fill="${COLORS.muted}">added ${fmtTime(entry.lastPostAt || entry.updatedAt)}</text>
    </g>`;
    })
    .join("\n");
  const empty = recent.length
    ? ""
    : `<text x="${SAFE_LEFT + SAFE_WIDTH / 2}" y="${SAFE_TOP + 620}" text-anchor="middle" font-family="Manrope, Arial, sans-serif" font-size="34" fill="${COLORS.muted}">No recently added channels yet</text>`;
  return frameShell(
    "Recently Added",
    "Top 5 newest channels",
    `${rows}${empty}`,
    COLORS.cyan,
    footer,
  );
}

// ---------------------------------------------------------------------------
// Scene playlist + ffmpeg
// ---------------------------------------------------------------------------
async function loadPeriodData() {
  const apiUrl = (
    process.env.API_URL ||
    "https://the-final-fysc-api.curtisyung1022.workers.dev"
  ).replace(/\/$/, "");
  const token = process.env.DAILY_FYSC_STREAM_TOKEN || "";
  const response = await fetch(
    `${apiUrl}/api/daily-fysc/stream?token=${encodeURIComponent(token)}`,
  );
  if (!response.ok) fail(`stream API returned HTTP ${response.status}`);
  return response.json();
}

function writeScene(dir, name, svg) {
  const file = path.join(dir, `${name}.svg`);
  fs.writeFileSync(file, svg);
  return file;
}

function runSync(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${code}): ${stderr.slice(-2000)}`));
    });
  });
}

/** Rasterize an SVG to a PNG with rsvg-convert (from librsvg2-bin). */
async function rasterize(svgFile, pngFile) {
  try {
    await runSync('rsvg-convert', ['-w', String(WIDTH), '-h', String(HEIGHT), '-o', pngFile, svgFile]);
    return true;
  } catch (error) {
    console.error(`daily-fysc-stream: rsvg-convert failed for ${svgFile}: ${error.message}`);
    return false;
  }
}

/**
 * Decode a scene image (PNG or SVG) to one raw RGB24 frame (WIDTH*HEIGHT*3 bytes)
 * using a short-lived ffmpeg. Returns a Buffer.
 */
function decodeFrameToRgb(imageFile) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-i', imageFile,
      '-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,format=rgb24`,
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      'pipe:1',
    ];
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('exit', (code) => {
      const buf = Buffer.concat(chunks);
      const expected = WIDTH * HEIGHT * 3;
      if (code === 0 && buf.length >= expected) {
        resolve(buf.subarray(0, expected));
      } else {
        reject(new Error(`decode failed (${code}): ${stderr.slice(-500)}`));
      }
    });
  });
}

/**
 * Resolve the background-music file for the stream, if any.
 * - BGM_FILE: path to a local audio file.
 * - BGM_URL: an audio URL to download (e.g. a royalty-free track).
 * - assets/daily-fysc-bgm.mp3 in the repo (if present).
 * Returns the path to a local audio file, or null to fall back to silence.
 */
async function resolveBgmFile(tmpDir) {
  const explicit = process.env.BGM_FILE || process.env.DAILY_FYSC_BGM_FILE || '';
  if (explicit && fs.existsSync(explicit)) return explicit;

  const bundled = path.join(process.cwd(), 'assets', 'daily-fysc-bgm.mp3');
  if (fs.existsSync(bundled)) return bundled;

  const url = process.env.BGM_URL || process.env.DAILY_FYSC_BGM_URL || '';
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      console.error(`daily-fysc-stream: BGM download failed (HTTP ${response.status})`);
      return null;
    }
    const contentType = response.headers.get('content-type') || '';
    const ext = /ogg/i.test(contentType) ? 'ogg' : /wav/i.test(contentType) ? 'wav' : 'mp3';
    const file = path.join(tmpDir, `bgm.${ext}`);
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return file;
  } catch (error) {
    console.error(`daily-fysc-stream: BGM download failed: ${error.message}`);
    return null;
  }
}

function computeEffectiveDuration() {
  let effectiveDuration = DURATION;
  if (process.env.STREAM_ENDS_AT) {
    const endsAt = new Date(process.env.STREAM_ENDS_AT).getTime();
    if (Number.isFinite(endsAt)) {
      effectiveDuration = Math.max(30, Math.ceil((endsAt - Date.now()) / 1000));
    }
  }
  return effectiveDuration;
}

async function main() {
  let data = await loadPeriodData();
  if (!data.period) fail('No active Daily FYSC period');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-fysc-stream-'));
  let currentFfmpeg = null;
  let stopping = false;

  const shutdown = (code = 0) => {
    stopping = true;
    try { currentFfmpeg?.kill("SIGTERM"); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    process.exit(code);
  };
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => shutdown(0));
  }

  // Seconds each scene is shown. The data is refreshed every REFRESH_SECONDS,
  // so by default each scene lasts that long and a refresh happens every cycle.
  const perSceneSeconds = SCENE_SECONDS > 0 ? SCENE_SECONDS : Math.max(1, REFRESH_SECONDS);

  // ---------------------------------------------------------------------
  // ONE persistent ffmpeg / ONE RTMP connection for the whole duration.
  // ---------------------------------------------------------------------
  // We run a single ffmpeg that reads RAW RGB frames from stdin (pipe:0) and
  // push to YouTube. Node writes the frames at real time and can swap the
  // current scene image whenever the data refreshes every REFRESH_SECONDS —
  // no reconnect (which would keep YouTube at "Preparing stream"), and no
  // concat-playlist re-reading quirks (which made the data vanish).
  //
  // Background music: if BGM_FILE (a local audio file) or BGM_URL (an audio
  // URL the runner downloads) is set, loop it as the audio track; otherwise we
  // fall back to silent stereo audio so the stream always has an audio stream.
  const bgmFile = await resolveBgmFile(tmpDir);
  const audioArgs = bgmFile
    ? [
        "-stream_loop", "-1",
        "-i", bgmFile,
        "-filter_complex", "[1:a]volume=0.25,aresample=44100[aout]",
        "-map", "0:v:0",
        "-map", "[aout]",
      ]
    : [
        "-f", "lavfi",
        "-i", "anullsrc=r=44100:cl=stereo",
      ];
  console.log(`daily-fysc-stream: audio = ${bgmFile ? `BGM (${bgmFile})` : 'silent'}`);

  const streamArgs = [
    "-y",
    "-f", "rawvideo",
    "-pix_fmt", "rgb24",
    "-s", `${WIDTH}x${HEIGHT}`,
    "-r", String(FPS),
    "-i", "pipe:0",
    ...audioArgs,
    "-t", String(computeEffectiveDuration()),
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-profile:v", "high",
    "-pix_fmt", "yuv420p",
    "-b:v", "2500k",
    "-maxrate", "2500k",
    "-bufsize", "5000k",
    "-g", String(FPS * 2),
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "44100",
    "-f", "flv",
    RTMP_URL,
  ];

  console.log(
    `daily-fysc-stream: starting ONE RTMP connection for ${computeEffectiveDuration()}s -> ${RTMP_URL.replace(/live2\/.*/, "live2/<key>")}`,
  );
  const ffmpeg = spawn("ffmpeg", streamArgs, { stdio: ["pipe", "pipe", "pipe"] });
  currentFfmpeg = ffmpeg;
  fs.writeFileSync("stream.pid", String(ffmpeg.pid));
  ffmpeg.stdout.on("data", (chunk) => process.stdout.write(chunk));
  ffmpeg.stderr.on("data", (chunk) => process.stderr.write(chunk));

  const ffmpegExit = new Promise((resolve) => {
    ffmpeg.on("error", (error) => {
      console.error("daily-fysc-stream: failed to start ffmpeg", error);
      resolve(1);
    });
    ffmpeg.on("exit", (exitCode) => resolve(exitCode ?? 0));
  });

  // Hold the current frame buffer (and its scene index) so the writer loop and
  // the refresh loop can hand over new frames safely.
  let currentFrame = null;
  const sceneBuilders = (period, entries) => {
    const footer = `Daily FYSC · ${period.name || period.id} · top 20 only`;
    return [
      { id: "leaderboard", build: () => leaderboardScene(period, entries, footer) },
      { id: "fastest", build: () => fastestScene(period, entries, footer) },
      { id: "leaderboard2", build: () => leaderboardScene(period, entries, footer) },
      { id: "recent", build: () => recentScene(period, entries, footer) },
    ];
  };

  let cycle = 0;

  // Render a scene to a raw RGB frame for the given cycle, updating currentFrame.
  async function loadSceneFrame(sceneData, sceneCycle) {
    const period = sceneData.period;
    const entries = Array.isArray(sceneData.entries) ? sceneData.entries : [];
    await prefetchAvatars(entries);
    const builders = sceneBuilders(period, entries);
    const scene = builders[sceneCycle % builders.length];
    const svg = scene.build();
    const svgFile = writeScene(tmpDir, `c${sceneCycle}-${scene.id}`, svg);
    const pngFile = path.join(tmpDir, `c${sceneCycle}-${scene.id}.png`);
    const ok = await rasterize(svgFile, pngFile);
    const imageFile = ok ? pngFile : svgFile;
    const rgb = await decodeFrameToRgb(imageFile);
    currentFrame = rgb;
    console.log(`daily-fysc-stream: scene ${sceneCycle} (${scene.id}) loaded (${entries.length} entries)`);
  }

  // First scene before we start writing frames.
  await loadSceneFrame(data, cycle);

  // Write frames to ffmpeg's stdin at FPS until ffmpeg exits or we stop.
  const writeFrame = () =>
    new Promise((resolve) => {
      if (!ffmpeg.stdin.writable) { resolve(false); return; }
      const frame = currentFrame;
      ffmpeg.stdin.write(frame, (err) => resolve(!err));
    });

  const writer = (async () => {
    const frameMs = 1000 / FPS;
    let nextAt = Date.now();
    while (!stopping) {
      if (!currentFrame) break;
      const ok = await writeFrame();
      if (!ok) break;
      nextAt += frameMs;
      const delay = Math.max(0, nextAt - Date.now());
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      // If we fall far behind, resync the clock.
      if (Date.now() - nextAt > 1000) nextAt = Date.now();
    }
    try { ffmpeg.stdin.end(); } catch (_) {}
  })().catch((error) => {
    console.error(`daily-fysc-stream: writer failed: ${error.message}`);
  });

  // ---------------------------------------------------------------------
  // Refresh loop: every REFRESH_SECONDS fetch fresh data and swap the scene.
  // ---------------------------------------------------------------------
  const refreshMs = perSceneSeconds * 1000;
  const refresher = (async () => {
    while (!stopping && computeEffectiveDuration() > 0) {
      await new Promise((resolve) => setTimeout(resolve, refreshMs));
      if (stopping || computeEffectiveDuration() <= 0) break;

      try {
        const nextData = await loadPeriodData();
        if (nextData?.period) data = nextData;
      } catch (error) {
        console.error(`daily-fysc-stream: data refresh failed, reusing previous data: ${error.message}`);
      }

      cycle += 1;
      try {
        await loadSceneFrame(data, cycle);
      } catch (error) {
        console.error(`daily-fysc-stream: scene render failed: ${error.message}`);
      }
    }
  })().catch((error) => {
    console.error(`daily-fysc-stream: refresh loop failed: ${error.message}`);
  });

  // Wait for ffmpeg to finish (duration reached or it exited).
  const code = await ffmpegExit;
  stopping = true;
  await Promise.allSettled([writer, refresher]);
  currentFfmpeg = null;
  if (computeEffectiveDuration() <= 0) {
    console.log("daily-fysc-stream: admin-set duration reached; stream ended.");
    shutdown(0);
  }
  if (code === 0) {
    console.log("daily-fysc-stream: ffmpeg finished.");
    shutdown(0);
  }
  console.error(`daily-fysc-stream: ffmpeg exited with code ${code}; stopping.`);
  shutdown(1);
}

main().catch((error) => fail(error?.stack || String(error)));
