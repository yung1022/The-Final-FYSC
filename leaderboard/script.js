// An explicit override always wins (e.g. window.LEADERBOARD_API_URL in the HTML).
// Otherwise fetch the API from the same origin the page was served from -- so
// hosting the folder (leaderboard/host.js) needs no configuration. Opened as a
// bare file:// page, fall back to the usual local API port.
const DEFAULT_API_URL =
  window.LEADERBOARD_API_URL ||
  (location.protocol === 'file:'
    ? 'http://localhost:3000/api/leaderboard/top50'
    : '/api/leaderboard/top50');

const offlineGrowth = window.OfflineGrowth;
const battleBoard = window.BattleBoard;

if (!offlineGrowth || !battleBoard) {
  throw new Error('offline-growth.js and battle-board.js must be loaded before script.js');
}

const frameEl = document.getElementById('frame');
const gridWrapEl = document.getElementById('grid-wrap');
const grid = document.getElementById('grid');
const errorEl = document.getElementById('error');
const tickerTrackEl = document.getElementById('ticker-track');
const statChannelsEl = document.getElementById('stat-channels');
const statTotalEl = document.getElementById('stat-total');
// Fastest-growing row (bottom-stage panel 1).
const growthListEl = document.getElementById('growth-list');
// Battle bar (bottom-stage panel 2).
const panelFastestEl = document.getElementById('panel-fastest');
const panelBattleEl = document.getElementById('panel-battle');
const battleUpperEl = document.getElementById('battle-upper');
const battleLowerEl = document.getElementById('battle-lower');
const gapCountEl = document.getElementById('gap-count');
const gapRankUpperEl = document.getElementById('gap-rank-upper');
const gapRankLowerEl = document.getElementById('gap-rank-lower');
const etaDEl = document.getElementById('eta-d');
const etaHEl = document.getElementById('eta-h');
const etaMEl = document.getElementById('eta-m');
const etaSEl = document.getElementById('eta-s');
// Fits the fixed 1920x1080 frame into the window (scene_main.html fitFrame).
function fitFrame(){
  if (!frameEl) return;
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  frameEl.style.transform = `scale(${scale})`;
  frameEl.style.left = `${Math.max(0, (window.innerWidth - 1920 * scale) / 2)}px`;
  frameEl.style.top = `${Math.max(0, (window.innerHeight - 1080 * scale) / 2)}px`;
}
// Scales the 1935px-wide chart down to the room the header and bottom stage
// leave, and centers it (scene_main.html's fitGrid).
function fitGrid(){
  if (!grid || !gridWrapEl) return;
  const availW = gridWrapEl.clientWidth;
  const availH = gridWrapEl.clientHeight;
  if (!availW || !availH) return;
  const scale = Math.min(availW / grid.offsetWidth, availH / grid.offsetHeight);
  const x = (availW - grid.offsetWidth * scale) / 2;
  const y = (availH - grid.offsetHeight * scale) / 2;
  grid.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
}
let previousRanks = new Map();
let previousDisplayedValues = new Map();
let hasLoadedOnce = false;
let latestEntries = [];
const playerTimers = new Map();
const playerCards = new Map();
const subscriberHistory = new Map();
const GRAPH_MAX_POINTS = 200;
const TOP_CELL_COUNT = 50;
const BATTLE_REFRESH_MS = 1000;
const BATTLE_FOCUS_CLASS = 'battle-focus';
const ACCELERATING_CLASS = 'accelerating';
const PANEL_ROTATE_MS = 12000;
let activePanel = 'fastest';
// Previous header totals, so the header odometers roll from the last value.
let previousHeaderTotal = null;
let previousHeaderChannels = null;

/**
 * Minimum trend sample count and the minimum required acceleration rate before
 * the single "gaining faster and faster" highlight is awarded.
 *
 * The requirement: a player needs at least 5 trend samples and their growth
 * must be accelerating by at least 20% between consecutive samples, on average.
 * Only the single fastest-accelerating player that meets the requirement gets
 * highlighted.
 */
const ACCELERATING_MIN_SAMPLES = 5;
const ACCELERATING_MIN_RATE = 0.20;

function getConfiguredGrowthEffects() {
  const configured = Array.isArray(window.LEADERBOARD_GROWTH_EFFECTS)
    ? window.LEADERBOARD_GROWTH_EFFECTS
    : [];

  if (!configured.length) {
    return [];
  }

  return configured
    .map((effect, index) => ({
      minGrowth: Number(effect.minGrowth ?? effect.min ?? effect.at ?? 0),
      maxGrowth: Number(effect.maxGrowth ?? effect.max ?? Number.POSITIVE_INFINITY),
      type: effect.type || effect.kind || 'emoji',
      value: effect.value || effect.emoji || effect.character || '🔥',
      src: effect.src || effect.image || effect.video || effect.url || '',
      className: effect.className || effect.class || effect.level || '',
      label: effect.label || effect.name || `growth effect ${index + 1}`,
      autoplay: effect.autoplay !== undefined ? Boolean(effect.autoplay) : true,
      loop: effect.loop !== undefined ? Boolean(effect.loop) : true,
      muted: effect.muted !== undefined ? Boolean(effect.muted) : true,
      poster: effect.poster || '',
      fit: effect.fit || 'cover',
    }))
    .filter((effect) => Number.isFinite(effect.minGrowth) && (effect.type === 'emoji' || effect.src));
}

function getActiveGrowthEffect(gain) {
  const growth = Number(gain) || 0;
  const effects = getConfiguredGrowthEffects();

  if (!effects.length) return null;

  return effects
    .filter((effect) => growth >= effect.minGrowth && growth < effect.maxGrowth)
    .sort((a, b) => b.minGrowth - a.minGrowth)[0] || null;
}

function fmtNumber(n){
  if(n==null) return '0';
  return Math.round(Number(n)).toLocaleString();
}

/**
 * The subscriber count shown on each card: the stored count plus the remaining
 * offline growth (the snapshot growth minus what has decayed away). The growth
 * value minus the accrued offline growth only decides which fire tier a cell
 * earns (`getMdmGain`).
 */
function getDisplayedSubscribers(item){
  return offlineGrowth.displayedSubscribers(item);
}

function calculateOfflineGrowthPerSecond(growth, offlineTimestamp){
  return offlineGrowth.offlineGrowthPerSecond(growth, offlineTimestamp);
}

function fmtGrowth(n){
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function normalizeEntry(item){
  const entry = item && typeof item === 'object' ? item : {};
  const subs = Number(
    entry.subscribers ??
    entry.subscriberCount ??
    entry.subs ??
    entry.sub_count ??
    entry.subscriber_count ??
    entry.count ??
    0
  );
  // `tempsub` is added by offline-growth.readSubscribers(); keep it in the
  // normalized entry untouched.
  return {
    ...entry,
    name: entry.name || entry.displayName || entry.username || 'Unknown',
    // NOTE: `tempsub` is deliberately NOT folded into `subscribers` here.
    // `offline-growth.js` (readSubscribers) already adds it, and this function
    // runs on already-normalized entries too (renderLeaderboard), so adding it
    // again would double-count the temp subs on some counter updates.
    subscribers: Number.isFinite(subs) ? subs : 0,
    growth: Number(entry.growth ?? 0),
    offlineduration: Number(entry.offlineduration ?? 0),
  };
}

function createOdometer(value, previousValue){
  const odometer = document.createElement('span');
  odometer.className = 'odometer';
  odometer.setAttribute('aria-label', fmtNumber(value));

  const target = Math.max(0, Math.round(Number(value) || 0));
  const start = previousValue == null
    ? target
    : Math.max(0, Math.round(Number(previousValue) || 0));
  odometer.textContent = String(start);

  if (window.Odometer) {
    const counter = new window.Odometer({
      el: odometer,
      value: start,
      format: '(,ddd)',
      theme: 'default',
      duration: 1800,
    });
    if (start !== target) {
      window.setTimeout(() => counter.update(target), 30);
    }
  } else {
    odometer.textContent = fmtNumber(target);
  }

  return odometer;
}

// Records a count for the per-player trend history the accelerating
// highlight reads (recordHistory in updatePlayerCard / createCell callers).
function pushHistory(key, value){
  const history = subscriberHistory.get(key) || [];
  history.push(value);
  subscriberHistory.set(key, history.slice(-GRAPH_MAX_POINTS));
  return history;
}

function rankEntries(entries, limit = TOP_CELL_COUNT){
  return entries
    .map(normalizeEntry)
    .sort((a, b) => getDisplayedSubscribers(b) - getDisplayedSubscribers(a))
    .slice(0, limit);
}

/**
 * Paints one side of the battle bar: rank half-pill, round avatar, name and
 * rolling sub count. Empty when there is no duel yet.
 */
function renderBattleSide(sideEl, item, rank, value){
  const rankText = sideEl.querySelector('.rank-text');
  const avatar = sideEl.querySelector('.battle-avatar');
  const nameEl = sideEl.querySelector('.battle-name');
  const countEl = sideEl.querySelector('.battle-count');
  if (!rankText || !avatar || !nameEl || !countEl) return;

  if (!item){
    rankText.textContent = '#';
    avatar.hidden = true;
    avatar.removeAttribute('src');
    nameEl.textContent = 'Waiting for channels…';
    countEl.replaceChildren();
    return;
  }

  rankText.textContent = `#${rank}`;
  nameEl.textContent = item.name || 'Unknown';

  const imageUrl = item.image || item.imageUrl || item.avatarUrl;
  if (imageUrl){
    avatar.src = imageUrl;
    avatar.hidden = false;
  } else {
    avatar.hidden = true;
  }

  countEl.replaceChildren(createOdometer(value, null));
}

function renderEta(seconds){
  const finite = Number.isFinite(seconds) && seconds > 0;
  const total = finite ? Math.max(0, Math.round(seconds)) : 0;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => (finite ? String(n).padStart(2, '0') : '--');
  if (etaDEl) etaDEl.textContent = finite ? String(days) : '--';
  if (etaHEl) etaHEl.textContent = pad(hours);
  if (etaMEl) etaMEl.textContent = pad(minutes);
  if (etaSEl) etaSEl.textContent = pad(secs);
}

function renderBattlePanel(duel){
  if (!duel){
    renderBattleSide(battleUpperEl, null);
    renderBattleSide(battleLowerEl, null);
    if (gapCountEl) gapCountEl.replaceChildren();
    if (gapRankUpperEl) gapRankUpperEl.textContent = '';
    if (gapRankLowerEl) gapRankLowerEl.textContent = '';
    renderEta(Infinity);
    return;
  }

  renderBattleSide(battleUpperEl, duel.defender, duel.defenderRank, duel.defenderValue);
  renderBattleSide(battleLowerEl, duel.chaser, duel.chaserRank, duel.chaserValue);
  if (gapCountEl) gapCountEl.replaceChildren(createOdometer(duel.gap, null));
  if (gapRankUpperEl) gapRankUpperEl.textContent = `#${duel.defenderRank}`;
  if (gapRankLowerEl) gapRankLowerEl.textContent = `#${duel.chaserRank}`;
  renderEta(duel.etaSeconds);
}

function highlightBattleCells(duel){
  for (const card of playerCards.values()) card.classList.remove(BATTLE_FOCUS_CLASS);
  if (!duel) return;

  for (const item of [duel.defender, duel.chaser]) {
    const card = playerCards.get(getPlayerKey(item));
    if (card) card.classList.add(BATTLE_FOCUS_CLASS);
  }
}

/**
 * Channels only battle the channel in the rank connected to them: rank 1 owns
 * the top seat, then 2 battles 3, 4 battles 5, and so on. `battle-board.js`
 * works out which of those duels is closest to resolving; this only paints it.
 */
function renderBattleBoard(){
  if (!hasLoadedOnce && !latestEntries.length) return;

  const duel = battleBoard.selectBattleDuel(rankEntries(latestEntries));
  renderBattlePanel(duel);
  highlightBattleCells(duel);
}

/**
 * The fire tier is driven by the remaining growth: the stored growth value minus
 * what has already accrued since the offline snapshot, per the shared
 * offline-growth formula. This is the same quantity the "fastest growing" panel
 * ranks on, just not expressed per second.
 */
function getMdmGain(item){
  const growth = offlineGrowth.readGrowth(item);
  const gain = growth - offlineGrowth.offlineGrowthAt(
    growth,
    offlineGrowth.readOfflineTimestamp(item)
  );
  return Number.isFinite(gain) ? Math.max(0, Math.round(gain)) : 0;
}

function createMdmFire(item){
  const fire = document.createElement('span');
  const gain = getMdmGain(item);
  const effect = getActiveGrowthEffect(gain);
  if (!effect) return null;

  fire.className = 'mdm-fire';
  if (effect.className) fire.classList.add(effect.className);
  fire.setAttribute('aria-label', `${effect.label}: ${fmtNumber(gain)} subscribers gained`);
  fire.title = `${fmtNumber(gain)} subscriber${gain === 1 ? '' : 's'} gained`;

  if (effect.type === 'image' || effect.type === 'video') {
    const media = document.createElement(effect.type === 'video' ? 'video' : 'img');
    media.className = effect.type === 'video' ? 'mdm-fire-media mdm-fire-video' : 'mdm-fire-media mdm-fire-image';
    if (effect.className) media.classList.add(effect.className);

    media.src = effect.src;
    media.alt = effect.label;
    media.setAttribute('aria-hidden', 'true');
    if (effect.type === 'video') {
      media.autoplay = effect.autoplay;
      media.muted = effect.muted;
      media.loop = effect.loop;
      media.playsInline = true;
      media.preload = 'auto';
      if (effect.poster) media.poster = effect.poster;
    }
    if (effect.fit) media.style.objectFit = effect.fit;
    fire.appendChild(media);
    return fire;
  }

  const emoji = document.createElement('span');
  emoji.className = 'mdm-fire-emoji';
  if (effect.className) emoji.classList.add(effect.className);
  emoji.textContent = effect.value || '🔥';
  fire.appendChild(emoji);
  return fire;
}

/**
 * The top-3 fastest-growing players, by the same offline growth-per-second the
 * "fastest growing" panel ranks on. Returns their player keys in rank order.
 */
function getGrowthLeaderKeys(items){
  return items
    .map((item) => ({ key: getPlayerKey(item), growth: calculateOfflineGrowthPerSecond(item.growth, item.offlineduration) }))
    .sort((a, b) => b.growth - a.growth)
    .slice(0, 3)
    .map((leader) => leader.key);
}

/**
 * The one player whose growth is genuinely speeding up, or null.
 *
 * The requirement uses the per-player subscriber history the graph already
 * tracks: the player needs at least ACCELERATING_MIN_SAMPLES samples, every
 * measured interval must be growing (never shrinking or flat), and the growth
 * rate between consecutive intervals must rise by at least
 * ACCELERATING_MIN_RATE on average (e.g. +20% per interval). Of the players
 * that meet the bar only the most-accelerating one is highlighted.
 */
function getAcceleratingPlayerKey(items){
  let bestKey = null;
  let bestRate = 0;

  for (const item of items){
    const key = getPlayerKey(item);
    const history = subscriberHistory.get(key) || [];
    if (history.length < ACCELERATING_MIN_SAMPLES) continue;

    const gains = [];
    for (let i = 1; i < history.length; i++){
      const gain = history[i] - history[i - 1];
      if (gain <= 0) { gains.length = 0; continue; }
      gains.push(gain);
    }
    if (gains.length < ACCELERATING_MIN_SAMPLES - 1) continue;

    let totalRate = 0;
    let rates = 0;
    for (let i = 1; i < gains.length; i++){
      if (gains[i - 1] <= 0) continue;
      totalRate += (gains[i] - gains[i - 1]) / gains[i - 1];
      rates++;
    }
    if (rates === 0) continue;

    const avgRate = totalRate / rates;
    if (avgRate >= ACCELERATING_MIN_RATE && avgRate > bestRate){
      bestRate = avgRate;
      bestKey = key;
    }
  }

  return bestKey;
}

/**
 * One top-50 card, laid out like scene_main.html's .chart-card: tall rank
 * box (with the growth effect behind the number), square avatar, then the
 * name row (+ X/day gain) over the rolling subscriber count.
 */
function createCell(rank, item, previousValue, key){
  const el = document.createElement('div');
  el.className = 'chart-card';
  el.dataset.playerKey = key;

  const rankBox = document.createElement('div');
  rankBox.className = 'chart-rank-box';

  // The fire lives inside the rank-number box, not the whole card.
  const rankNumber = document.createElement('span');
  rankNumber.className = 'rank-number';
  const fire = createMdmFire(item);
  if (fire) rankNumber.appendChild(fire);
  const rankText = document.createElement('span');
  rankText.className = 'chart-rank-text';
  rankText.textContent = `#${rank}`;
  rankNumber.appendChild(rankText);
  rankBox.appendChild(rankNumber);
  el.appendChild(rankBox);

  const chan = document.createElement('div');
  chan.className = 'chart-chan';

  const avatarWrap = document.createElement('div');
  avatarWrap.className = 'chart-avatar-wrap';
  const imageUrl = item.image || item.imageUrl || item.avatarUrl;
  const imageEl = document.createElement(imageUrl ? 'img' : 'span');
  imageEl.className = 'chart-avatar';
  imageEl.textContent = imageUrl ? '' : '?';
  imageEl.alt = `${item.name || 'Unknown'} avatar`;
  if (imageUrl) {
    imageEl.loading = 'lazy';
    imageEl.src = imageUrl;
    imageEl.addEventListener('error', () => {
      const fallback = document.createElement('span');
      fallback.className = 'chart-avatar image-fallback';
      fallback.textContent = '?';
      imageEl.replaceWith(fallback);
    }, { once: true });
  }
  avatarWrap.appendChild(imageEl);
  chan.appendChild(avatarWrap);

  const info = document.createElement('div');
  info.className = 'chart-info';

  const nameEl = document.createElement('div');
  nameEl.className = 'chart-name';
  const nameText = document.createElement('span');
  nameText.className = 'chart-name-text';
  nameText.textContent = item.name || 'Unknown';
  nameEl.appendChild(nameText);
  const gainPerDay = Math.round(calculateOfflineGrowthPerSecond(item.growth, item.offlineduration) * 86400);
  const gainEl = document.createElement('span');
  gainEl.className = 'daily-gain' + (gainPerDay < 0 ? ' is-loss' : '');
  gainEl.textContent = gainPerDay < 0 ? `${fmtNumber(gainPerDay)}/day` : `+${fmtNumber(gainPerDay)}/day`;
  nameEl.appendChild(gainEl);

  const subsEl = document.createElement('div');
  subsEl.className = 'player-metrics';
  const displayedValue = getDisplayedSubscribers(item);
  pushHistory(key, displayedValue);
  subsEl.appendChild(createOdometer(displayedValue, previousValue));

  info.append(nameEl, subsEl);
  chan.appendChild(info);
  el.appendChild(chan);
  return el;
}

function updatePlayerCard(item){
  const key = getPlayerKey(item);
  const card = playerCards.get(key);
  if (!card) return;

  const previousValue = previousDisplayedValues.get(key);
  const displayedValue = getDisplayedSubscribers(item);
  const metrics = card.querySelector('.player-metrics');

  if (!metrics) return;

  pushHistory(key, displayedValue);
  metrics.replaceChildren(createOdometer(displayedValue, previousValue));
  previousDisplayedValues.set(key, displayedValue);
}

/**
 * The fastest-growing row (bottom stage, panel 1): the top five channels by
 * offline growth per second, in fast-card cards like scene_main.html.
 */
function renderGrowthLeaders(items){
  // Ranked the same way the chart is, so each fast-card shows its overall rank.
  const overall = items
    .map((item) => ({ item, value: getDisplayedSubscribers(item) }))
    .sort((a, b) => b.value - a.value);
  const rankByKey = new Map(overall.map(({ item }, index) => [getPlayerKey(item), index + 1]));

  const leaders = items
    .map((item) => ({ item, growth: calculateOfflineGrowthPerSecond(item.growth, item.offlineduration) }))
    .sort((a, b) => b.growth - a.growth)
    .slice(0, 5);

  growthListEl.replaceChildren();

  if (!leaders.length) {
    const empty = document.createElement('div');
    empty.className = 'fastest-empty';
    empty.textContent = 'Measuring growth…';
    growthListEl.appendChild(empty);
    return;
  }

  leaders.forEach(({ item, growth }, index) => {
    const card = document.createElement('div');
    card.className = `fast-card growth-tier-${index + 1}`;

    const rankBox = document.createElement('div');
    rankBox.className = 'chart-rank-box';
    // Same fire method as the top-50 rank slot: the offline-growth tier decides
    // which flame the card earns, drawn behind the rank number.
    const rankNumber = document.createElement('span');
    rankNumber.className = 'rank-number';
    const fire = createMdmFire(item);
    if (fire) rankNumber.appendChild(fire);
    const rankText = document.createElement('span');
    rankText.className = 'chart-rank-text';
    rankText.textContent = `#${rankByKey.get(getPlayerKey(item)) || index + 1}`;
    rankNumber.appendChild(rankText);
    rankBox.appendChild(rankNumber);

    const chan = document.createElement('div');
    chan.className = 'chart-chan';

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'chart-avatar-wrap';
    const imageUrl = item.image || item.imageUrl || item.avatarUrl;
    const avatar = document.createElement(imageUrl ? 'img' : 'span');
    avatar.className = 'chart-avatar';
    avatar.textContent = imageUrl ? '' : '?';
    avatar.alt = `${item.name || 'Unknown'} avatar`;
    if (imageUrl) { avatar.loading = 'lazy'; avatar.src = imageUrl; }
    avatarWrap.appendChild(avatar);
    chan.appendChild(avatarWrap);

    const info = document.createElement('div');
    info.className = 'chart-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'chart-name';
    const nameText = document.createElement('span');
    nameText.className = 'chart-name-text';
    nameText.textContent = item.name || 'Unknown';
    nameEl.appendChild(nameText);

    const subsEl = document.createElement('div');
    subsEl.className = 'player-metrics';
    subsEl.appendChild(createOdometer(getDisplayedSubscribers(item), null));
    const gainEl = document.createElement('span');
    gainEl.className = 'daily-gain';
    gainEl.textContent = `+${fmtGrowth(growth)}/s`;
    subsEl.appendChild(gainEl);

    info.append(nameEl, subsEl);
    chan.appendChild(info);
    card.append(rankBox, chan);
    growthListEl.appendChild(card);
  });
}

function showError(msg){
  errorEl.hidden = false;
  errorEl.textContent = msg;
}

async function fetchLeaderboardData(){
  const res = await fetch(DEFAULT_API_URL, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`API returned HTTP ${res.status}`);
  }
  return res.json();
}

function getPlayerKey(item){
  return String(item.userId || item.id || item.name);
}

function schedulePlayerCalculation(item){
  const key = getPlayerKey(item);
  if (playerTimers.has(key)) return;
  playerTimers.set(key, setTimeout(() => {
    playerTimers.delete(key);
    const currentItem = latestEntries.map(normalizeEntry).find((entry) => getPlayerKey(entry) === key);
    if (currentItem) updatePlayerCard(currentItem);
    schedulePlayerCalculation(item);
  }, 5000 + Math.random() * 5000));
}

function syncPlayerTimers(items){
  const activeKeys = new Set(items.map(getPlayerKey));
  for (const [key, timer] of playerTimers) {
    if (!activeKeys.has(key)) {
      clearTimeout(timer);
      playerTimers.delete(key);
    }
  }
  for (const item of items) schedulePlayerCalculation(item);
}

function renderLeaderboard(){
  const normalized = latestEntries.map(normalizeEntry);
  renderGrowthLeaders(normalized);
  normalized.sort((a, b) => getDisplayedSubscribers(b) - getDisplayedSubscribers(a));
  const top = normalized.slice(0, TOP_CELL_COUNT);
  syncPlayerTimers(normalized);

  const currentRanks = new Map(top.map((item, index) => [getPlayerKey(item), index + 1]));
  const someonePassed = hasLoadedOnce && top.some((item, index) => {
    const key = getPlayerKey(item);
    return previousRanks.has(key) && previousRanks.get(key) !== index + 1;
  });

  previousRanks = currentRanks;
  hasLoadedOnce = true;

  grid.innerHTML = '';
  playerCards.clear();
  renderHeaderStats(normalized);

  if (!top.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No leaderboard entries yet.';
    grid.appendChild(empty);
    renderBattleBoard();
    return;
  }

  const growthLeaders = getGrowthLeaderKeys(normalized);
  const acceleratingKey = getAcceleratingPlayerKey(top);
  const currentDisplayedValues = new Map();
  for (let i = 0; i < TOP_CELL_COUNT; i++) {
    const item = top[i] || { name: '—', subscribers: 0 };
    const normalizedItem = normalizeEntry(item);
    const displayedValue = getDisplayedSubscribers(normalizedItem);
    const key = getPlayerKey(normalizedItem);
    currentDisplayedValues.set(key, displayedValue);
    const card = createCell(i + 1, normalizedItem, previousDisplayedValues.get(key), key);
    const leaderIndex = growthLeaders.indexOf(key);
    if (leaderIndex !== -1) card.classList.add(`growth-leader-${leaderIndex + 1}`);
    if (key === acceleratingKey) card.classList.add(ACCELERATING_CLASS);
    if (someonePassed) card.classList.add('rank-refresh');
    playerCards.set(key, card);
    grid.appendChild(card);
  }

  previousDisplayedValues = currentDisplayedValues;
  fitGrid();
  renderBattleBoard();
}

/** Header totals + scrolling ticker (scene_main.html's header). */
function renderHeaderStats(items){
  const channelCount = items.length;
  const total = items.reduce((sum, item) => sum + getDisplayedSubscribers(item), 0);
  if (statChannelsEl){
    statChannelsEl.replaceChildren(createOdometer(channelCount, previousHeaderChannels));
    previousHeaderChannels = channelCount;
  }
  if (statTotalEl){
    statTotalEl.replaceChildren(createOdometer(total, previousHeaderTotal));
    previousHeaderTotal = total;
  }
  if (tickerTrackEl){
    const parts = items.slice(0, 20).map((item) => {
      const gain = Math.round(calculateOfflineGrowthPerSecond(item.growth, item.offlineduration) * 86400);
      return `<span class="ticker-item">${escapeHtml(item.name || 'Unknown')} <em>+${fmtNumber(Math.max(0, gain))}/day</em></span>`;
    });
    const copy = `<span class="ticker-copy">${parts.join('')}</span>`;
    tickerTrackEl.innerHTML = copy + copy;
  }
}

function escapeHtml(value){
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

/** The bottom stage alternates between the fastest row and the battle bar. */
function rotatePanels(){
  activePanel = activePanel === 'fastest' ? 'battle' : 'fastest';
  const showFastest = activePanel === 'fastest';
  panelFastestEl?.classList.toggle('is-active', showFastest);
  panelBattleEl?.classList.toggle('is-active', !showFastest);
}

async function load(){
  try {
    const data = await fetchLeaderboardData();
    latestEntries = Array.isArray(data)
      ? data
      : data && typeof data === 'object'
        ? Object.values(data)
        : [];
    renderLeaderboard();
  } catch (err) {
    console.error(err);
    showError('Failed to load leaderboard: ' + err.message);
  }
}

fitFrame();
fitGrid();
window.addEventListener('resize', () => { fitFrame(); fitGrid(); });

load();
setInterval(load, 15000);
setInterval(renderBattleBoard, BATTLE_REFRESH_MS);
setInterval(rotatePanels, PANEL_ROTATE_MS);
