/**
 * Generates leaderboard/sample-data.json for the local demo server (host.js).
 *
 * Each entry has real pending growth: `offlineduration` is set far enough in
 * the past that most of `growth` has accrued by the time the page loads, so the
 * counters roll, the fire tiers fill in, the "fastest growing" row ranks
 * properly and the battle bar gets a real sub gap.
 *
 *   node leaderboard/generate-sample-data.js
 */
const fs = require('fs');
const path = require('path');

const FILLER = [
  'Lunar', 'Pixel', 'Turbo', 'Nova', 'Echo', 'Blaze', 'Orbit', 'Vortex', 'Crimson', 'Frost',
  'Neon', 'Apex', 'Rogue', 'Zenith', 'Quasar', 'Comet', 'Drift', 'Helix', 'Pulse', 'Storm',
  'Vibe', 'Glitch', 'Cosmo', 'Nebula', 'Rocket', 'Shadow', 'Vector', 'Chroma', 'Skyline', 'Titan',
];
const SUFFIX = ['Plays', 'Gaming', 'TV', 'Live', 'HQ', 'Club', 'Studio', 'Zone', 'World', 'GG'];

// Deterministic PRNG so re-running gives the same board.
let seed = 0x9e3779b9;
function rand() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0xffffffff;
}
function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }

// offlineduration: ~2 hours ago. With growth up to 8,000,000 the formula
//   growth * (1 - 0.9999^(0.2 * elapsed))
// has long since acceded almost all of it, so the display barely moves.
const nowSec = Math.floor(Date.now() / 1000);
const OFFLINE = nowSec - 2 * 60 * 60;

// Growth ladder spanning the effect tiers defined in index.html:
// ice (<1k), quarter/half/three-quarter/full bars, then the fire tiers.
const GROWTHS = [
  850, 6500, 30000, 45000, 62000, 78000,                      // bars / ice
  120000, 180000, 260000, 480000, 900000, 1200000, 1900000,   // fires
  2200000, 3100000, 5500000, 8200000, 12500000, 20000000, 32000000,
];

const entries = [];
const ROWS = 50;

for (let i = 0; i < ROWS; i++) {
  // Top of the board has the most subscribers and, deliberately, the widest
  // growth spread so the fastest-growing row and battle bar both have content.
  const name = `${pick(FILLER)}${pick(SUFFIX)}${rand() > 0.6 ? Math.floor(rand() * 90) : ''}`;
  const rankBias = i / (ROWS - 1); // 0 at #1 -> 1 at #50
  const subscribers = Math.round(24_000_000 * Math.pow(1 - rankBias, 1.6) + 150_000 + rand() * 400_000);

  // Growth: use the ladder, shuffled but leaning high near the top so a few
  // big-growth channels sit close together (good for the "fastest growing" row).
  let growth;
  if (i < 6) growth = GROWTHS[GROWTHS.length - 1 - i];            // biggest fires at the top
  else if (i < 20) growth = GROWTHS[Math.floor(rand() * 12) + 4];
  else growth = Math.floor(1000 + rand() * 70000);

  entries.push({
    id: `sample-${i + 1}`,
    userId: `sample-${i + 1}`,
    name,
    image: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
    subscribers,
    growth,
    video: Math.floor(rand() * 40),
    short: Math.floor(rand() * 120),
    // A little stagger so counters don't all tick on the same frame.
    offlineduration: OFFLINE - Math.floor(rand() * 5400),
    guildId: null,
    createdAt: new Date().toISOString(),
  });
}

const outPath = path.join(__dirname, 'sample-data.json');
fs.writeFileSync(outPath, JSON.stringify(entries, null, 2) + '\n', 'utf8');
console.log(`Wrote ${entries.length} sample entries to ${outPath}`);
console.log(`Offline anchor: ${OFFLINE} (${new Date(OFFLINE * 1000).toISOString()}), growth shown already accrued.`);
