const crypto = require('crypto');
const { displayedSubscribers, sortByDisplayedSubscribers } = require('../lib/offline-growth');
const { getNationWeather, territoriesForNation, territoryCurrent, moonNightIcon, createAdvancedRandom } = require('../lib/nationality-weather');
const { getSessionFromRequest, requireDiscordSession } = require('./lib/discord-auth');
const { fetchYouTubeChannelProfileWithSource } = require('../lib/youtube-channel');
const {
  DEFAULT_NATION_ID,
  createHttpError,
  ensureDefaultMembership,
  getNationMemberCount,
  mutateState,
  readState,
} = require('../lib/nationality-store');

const FIREBASE_PATH = 'leaderboard';
const COUNTER_PATH = 'counter';
const TOP_LIMIT = 50;
const WEATHER_SNAPSHOT_VERSION = 11;

function databaseUrl(path) {
  const base = process.env.FIREBASE_DB_URL?.replace(/\/$/, '');
  if (!base) throw new Error('FIREBASE_DB_URL is not configured');
  return `${base}/${path}.json`;
}

/**
 * Rank every entry by its *displayed* subscriber count: the stored count plus
 * the offline growth accrued since `offlineduration`. The growth formula has to
 * run before the top 50 is sliced, otherwise players whose pending growth would
 * push them into the top 50 are dropped by the raw-count ranking.
 */
function sortEntries(entries) {
  return sortByDisplayedSubscribers(entries);
}

function firebaseUrl(key = '') {
  const suffix = key ? `/${encodeURIComponent(key)}` : '';
  return databaseUrl(`${FIREBASE_PATH}${suffix}`);
}

function counterUrl(key = '') {
  const suffix = key ? `/${encodeURIComponent(key)}` : '';
  return databaseUrl(`${COUNTER_PATH}${suffix}`);
}

function weatherForecastUrl(nationId) {
  return databaseUrl(`nationality-weather/${encodeURIComponent(nationId)}`);
}

const WEATHER_COOLDOWN_BYPASS_PATH = 'nationality-weather-cooldown-bypass';

function cooldownBypassUrl() {
  return databaseUrl(WEATHER_COOLDOWN_BYPASS_PATH);
}

async function readCooldownBypass() {
  const response = await fetch(cooldownBypassUrl());
  if (!response.ok) return null;
  return response.json();
}

async function writeCooldownBypass(value) {
  const response = await fetch(cooldownBypassUrl(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error('Weather cooldown bypass write failed with HTTP ' + response.status);
  return value;
}

function describeForecastChange(previous, next) {
  const previousByDate = new Map((previous && Array.isArray(previous.forecast) ? previous.forecast : []).map((day) => [day.date, day]));
  const forecastChanges = [];
  let temperatureDeltaSum = 0;
  let temperatureCompared = 0;

  for (const day of next.forecast) {
    const before = previousByDate.get(day.date);
    if (!before) {
      forecastChanges.push({ date: day.date, dayOffset: day.dayOffset, type: 'new', condition: day.condition, temperatureC: day.temperatureC });
      continue;
    }
    const temperatureDeltaC = Math.round((day.temperatureC - before.temperatureC) * 10) / 10;
    if (temperatureDeltaC) {
      temperatureDeltaSum += temperatureDeltaC;
      temperatureCompared += 1;
    }
    if (before.condition !== day.condition || temperatureDeltaC) {
      forecastChanges.push({
        date: day.date,
        dayOffset: day.dayOffset,
        type: 'changed',
        condition: before.condition === day.condition ? day.condition : `${before.condition} → ${day.condition}`,
        previousTemperatureC: before.temperatureC,
        temperatureC: day.temperatureC,
        temperatureDeltaC,
      });
    }
  }

  const nextAlerts = new Map(next.alerts.map((alert) => [`${alert.event}:${alert.date}`, alert]));
  const previousAlerts = new Map((previous && Array.isArray(previous.alerts) ? previous.alerts : []).map((alert) => [`${alert.event}:${alert.date}`, alert]));
  const alertsAdded = [...nextAlerts.keys()].filter((key) => !previousAlerts.has(key)).map((key) => nextAlerts.get(key));
  const alertsRemoved = [...previousAlerts.keys()].filter((key) => !nextAlerts.has(key)).map((key) => previousAlerts.get(key));

  const previousHourly = new Map((previous && Array.isArray(previous.hourlyForecast) ? previous.hourlyForecast : []).map((point) => [point.timestamp, point]));
  let hourlyConditionChanges = 0;
  let hourlyMaxTemperatureDeltaC = 0;
  for (const point of next.hourlyForecast) {
    const before = previousHourly.get(point.timestamp);
    if (!before) continue;
    if (before.condition !== point.condition) hourlyConditionChanges += 1;
    hourlyMaxTemperatureDeltaC = Math.max(hourlyMaxTemperatureDeltaC, Math.abs(point.temperatureC - before.temperatureC));
  }

  const averageTemperatureDeltaC = temperatureCompared
    ? Math.round((temperatureDeltaSum / temperatureCompared) * 10) / 10
    : 0;
  const changed = forecastChanges.length > 0 || alertsAdded.length > 0 || alertsRemoved.length > 0 || hourlyConditionChanges > 0;

  return {
    changed,
    summary: changed
      ? `${forecastChanges.length} daily change(s), avg temp shift ${averageTemperatureDeltaC > 0 ? '+' : ''}${averageTemperatureDeltaC}°C, ${hourlyConditionChanges} hourly condition change(s)`
      : 'No changes since the previous forecast',
    averageTemperatureDeltaC,
    forecastChanges,
    alertsAdded,
    alertsRemoved,
    hourly: { conditionChanges: hourlyConditionChanges, maxTemperatureDeltaC: Math.round(hourlyMaxTemperatureDeltaC * 10) / 10 },
  };
}

async function readWeatherForecast(nationId) {
  const response = await fetch(weatherForecastUrl(nationId));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Weather forecast read failed with HTTP ${response.status}`);
  return response.json();
}

async function writeWeatherForecast(nationId, weather) {
  const snapshot = {
    nationId,
    nationName: weather.nationName,
    version: WEATHER_SNAPSHOT_VERSION,
    generatedAt: weather.forecastGeneratedAt || weather.generatedAt,
    validUntil: weather.forecastValidUntil || weather.validUntil,
    forecast: weather.forecast,
    hourlyForecast: weather.hourlyForecast,
    alerts: weather.alerts,
    current: weather.current,
    territories: weather.territories,
    currentGeneratedAt: weather.currentGeneratedAt || weather.generatedAt,
  };
  const response = await fetch(weatherForecastUrl(nationId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  if (!response.ok) throw new Error(`Weather forecast write failed with HTTP ${response.status}`);
  return snapshot;
}

async function weatherForNation(nation, now = Date.now()) {
  let snapshot;
  try {
    snapshot = await readWeatherForecast(nation.id);
  } catch (error) {
    throw new Error(`Saved weather is unavailable: ${error.message}`);
  }
  if (!snapshot || snapshot.version !== WEATHER_SNAPSHOT_VERSION || !snapshot.current) {
    throw new Error('No saved current weather. Run the weather refresh API first.');
  }

  const currentGeneratedAt = snapshot.currentGeneratedAt || snapshot.generatedAt;
  const observationTime = Date.parse(currentGeneratedAt);
  if (!Number.isFinite(observationTime)) {
    throw new Error('Saved current weather has an invalid timestamp. Run the weather refresh API again.');
  }

  // Rebuild only the forecast view at request time. The current observation
  // and territory conditions always come from the last explicit refresh.
  const generated = getNationWeather(nation, now);
  const observation = getNationWeather(nation, observationTime);
  const current = snapshot.current;
  const territories = Array.isArray(snapshot.territories) && snapshot.territories.length
    ? snapshot.territories
    : attachTerritories(nation, { ...observation, current, currentGeneratedAt }, observationTime).territories;
  const snapshotUsable = Date.parse(snapshot.validUntil) > now;
  const merged = {
    ...generated,
    generatedAt: currentGeneratedAt,
    currentGeneratedAt,
    current,
    territories,
    forecastGeneratedAt: snapshot.generatedAt,
    forecastValidUntil: snapshot.validUntil,
    validUntil: snapshotUsable ? snapshot.validUntil : generated.validUntil,
  };
  if (snapshotUsable) {
    merged.forecast = snapshot.forecast;
    merged.hourlyForecast = mergeCurrentHourForecast(
      generated.hourlyForecast,
      snapshot.hourlyForecast,
      current,
    );
    merged.alerts = snapshot.alerts || generated.alerts;
  }
  return merged;
}

function attachTerritories(nation, weather, now) {
  if (Array.isArray(weather.territories) && weather.territories.length) return weather;
  const observationTime = Number.isFinite(now)
    ? now
    : Date.parse(weather.currentGeneratedAt || weather.generatedAt) || Date.now();
  return {
    ...weather,
    territories: territoriesForNation(nation).map((territory) => ({
      ...territory,
      weather: territoryCurrent(nation, territory, observationTime, weather).weather,
    })),
  };
}

// Live hourly points include per-hour observation noise on top of the smooth
// forecast curve. Recompute the smooth curve for this index so the noise can
// be transferred onto the snapshot's (perturbed) curve.
function blendHourlyBaseline(generated, index) {
  const live = generated.hourlyForecast && generated.hourlyForecast[index];
  if (!live) return 0;
  const liveAll = generated.hourlyForecast;
  // Smooth = 3-point moving average of the live hourly (noise is roughly
  // zero-mean, so this recovers the underlying curve well enough).
  const window = [liveAll[index - 1], live, liveAll[index + 1]].filter(Boolean);
  return window.reduce((sum, point) => sum + point.temperatureC, 0) / window.length;
}

async function readCounter() {
  const response = await fetch(counterUrl());
  if (!response.ok) {
    throw new Error(`Counter read failed with HTTP ${response.status}`);
  }

  const data = await response.json();
  return {
    value: Number(data?.value) || 0,
    history: Array.isArray(data?.history)
      ? data.history
      : data?.history && typeof data.history === 'object'
        ? Object.values(data.history)
        : [],
  };
}

async function incrementCounter() {
  const response = await fetch(counterUrl('value'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ '.sv': { increment: 1 } }),
  });

  if (!response.ok) {
    throw new Error(`Counter increment failed with HTTP ${response.status}`);
  }

  const committedValue = Number(await response.json()) || 0;
  const point = { value: committedValue, timestamp: new Date().toISOString() };
  const historyResponse = await fetch(counterUrl('history'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(point),
  });

  if (!historyResponse.ok) {
    throw new Error(`Counter history write failed with HTTP ${historyResponse.status}`);
  }

  const current = await readCounter();
  return { value: committedValue, history: current.history };
}

async function readEntries() {
  const response = await fetch(firebaseUrl());
  if (!response.ok) {
    throw new Error(`Database read failed with HTTP ${response.status}`);
  }

  const data = await response.json();
  if (!data) return [];
  if (Array.isArray(data)) return data.filter(Boolean);
  // Attach the Firebase key as `userId` when the entry has none, so callers
  // that match by userId (e.g. the Elo snapshot / per-user lookup) find it.
  return Object.entries(data).map(([key, value]) => {
    const entry = value && typeof value === 'object' ? value : {};
    return { ...entry, userId: entry.userId || key };
  });
}

async function writeEntry(entry, key) {
  const response = await fetch(firebaseUrl(key), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });

  if (!response.ok) {
    throw new Error(`Database write failed with HTTP ${response.status}`);
  }

  return entry;
}

async function patchEntry(entry, key) {
  const response = await fetch(firebaseUrl(key), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });

  if (!response.ok) {
    throw new Error(`Database write failed with HTTP ${response.status}`);
  }

  return entry;
}

async function readEntry(userId) {
  const response = await fetch(firebaseUrl(userId));
  if (!response.ok) {
    throw new Error(`Database read failed with HTTP ${response.status}`);
  }

  const data = await response.json();
  return data && typeof data === 'object' ? data : null;
}

async function addEntry(entry) {
  return writeEntry({ ...entry, id: entry.userId }, entry.userId);
}

const YT_PROFILE_REFRESH_CONCURRENCY = 5;

/**
 * Entries written before the YouTube Data API existed (or while scraping) carry
 * the page-scraped name/avatar. Re-fetch those through the Data API in the
 * background so the stored profile stops depending on the fallback scrape.
 * Returns the list of channel IDs that were refreshed.
 */
async function refreshFallbackYouTubeProfiles(options = {}) {
  const { onlyFallback = true } = options;
  const entries = await readEntries();
  const targets = entries.filter((entry) => {
    const channelId = String(entry?.ytid || entry?.youtubeChannelId || '').trim();
    if (!channelId) return false;
    if (!onlyFallback) return true;
    // An entry with no recorded source was produced by the scrape fallback; an
    // entry explicitly recorded as "api" already has authoritative metadata.
    return entry.youtubeProfileSource !== 'api';
  });

  const refreshed = [];
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const entry = targets[cursor++];
      const channelId = String(entry?.ytid || entry?.youtubeChannelId || '').trim();
      try {
        const { profile, source } = await fetchYouTubeChannelProfileWithSource(channelId);
        if (source !== 'api' || (!profile.name && !profile.image)) continue;
        const userId = String(entry.userId || entry.id || '').trim();
        if (!userId) continue;
        const patch = {
          youtubeName: profile.name || entry.youtubeName || null,
          youtubeImage: profile.image || entry.youtubeImage || null,
          youtubeProfileSource: 'api',
          updatedAt: new Date().toISOString(),
        };
        // Only overwrite the display name when it was the old YouTube name (or
        // missing); a Discord rename must not be clobbered by the YouTube title.
        if (!entry.name || entry.name === entry.youtubeName || entry.name === entry.youtubeImage) {
          patch.name = entry.youtubeName ? profile.name || entry.name : entry.name || profile.name;
        }
        if (!entry.image || entry.image === entry.youtubeImage) {
          patch.image = entry.youtubeImage ? profile.image || entry.image : entry.image || profile.image;
        }
        await patchEntry(patch, userId);
        refreshed.push(channelId);
      } catch (_) {
        // Ignore individual failures; the next pass retries them.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(YT_PROFILE_REFRESH_CONCURRENCY, targets.length) }, worker));
  return refreshed;
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    const chunks = [];

    req.on('data', (chunk) => {
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.trim()) {
          resolve({});
          return;
        }

        if (req.body && typeof req.body === 'object') {
          resolve(req.body);
          return;
        }

        resolve(JSON.parse(text));
      } catch (error) {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

function getNationForOwner(state, ownerId) {
  return Object.values(state.nations).find((nation) => nation?.ownerId === ownerId) || null;
}

// Adjust the freshly generated forecast by a small seeded amount so each
// refresh produces a slightly different outlook than the previous cycle:
// temperatures shift ±0.8°C, and roughly a third of days drift one
// condition step. Deterministic per (nation, cycle) so replaying is stable.
function perturbForecast(weather, seed) {
  // Advanced PRNG: sfc32 with cyrb128 seed hashing + Box-Muller Gaussian
  // noise, instead of the old xorshift — temperatures follow a proper normal
  // distribution and the long 128-bit state avoids repeat patterns between
  // nearby refresh cycles.
  const random = createAdvancedRandom(seed);
  const ladder = ['sunny', 'partlyCloudy', 'cloudy', 'rain'];
  for (const day of weather.forecast || []) {
    day.temperatureC = Math.round((day.temperatureC + random.gaussian(0, 0.5)) * 10) / 10;
    if (random() < 0.33 && ['sunny', 'partlyCloudy', 'cloudy'].includes(day.condition)) {
      const drift = random() < 0.5 ? -1 : 1;
      const index = clampIndex(ladder.indexOf(day.condition) + drift, 0, ladder.length - 1);
      const from = day.condition;
      day.condition = ladder[index];
      day.label = day.condition === 'rain' ? 'Rain'
        : { sunny: 'Sunny', partlyCloudy: 'Sunny Periods', cloudy: 'Cloudy' }[day.condition];
      const isNight = day.period === 'night';
      day.iconCode = (isNight
        ? { sunny: moonNightIcon(Date.now()), partlyCloudy: 77, cloudy: 76, rain: 62 }
        : { sunny: 50, partlyCloudy: 52, cloudy: 60, rain: 62 })[day.condition];
      day.iconUrl = `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${day.iconCode}.png`;
      day.rainChancePct = clampIndex(day.rainChancePct + (day.condition === 'rain' ? 15 : -8), 0, 95);
      day.perturbedFrom = from;
    }
    day.rainChancePct = clampIndex(day.rainChancePct + Math.round(random.gaussian(0, 2.5)), 0, 95);
  }
  for (const [hourIndex, point] of (weather.hourlyForecast || []).entries()) {
    point.temperatureC += Math.round(random.gaussian(0, 0.4));
    point.rainChancePct = clampIndex(point.rainChancePct + Math.round(random.gaussian(0, 2)), 0, 95);
    // Keep later hours' icons/conditions intact; the current hour receives
    // deterministic visible weather drift only through refresh=current.
    if (hourIndex > 0 && random() < 0.15 && ['sunny', 'partlyCloudy', 'cloudy'].includes(point.condition)) {
      const drift = random() < 0.5 ? -1 : 1;
      const newIndex = clampIndex(ladder.indexOf(point.condition) + drift, 0, ladder.length - 1);
      point.condition = ladder[newIndex];
      point.label = point.condition === 'rain' ? 'Rain'
        : { sunny: 'Sunny', partlyCloudy: 'Sunny Periods', cloudy: 'Cloudy' }[point.condition];
      const isNightPoint = point.period === 'night';
      point.iconCode = (isNightPoint
        ? { sunny: moonNightIcon(Date.now()), partlyCloudy: 77, cloudy: 76, rain: 62 }
        : { sunny: 50, partlyCloudy: 52, cloudy: 60, rain: 62 })[point.condition];
      point.iconUrl = `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${point.iconCode}.png`;
      point.perturbedFrom = point.condition;
    }
  }
  const current = weather.current;
  if (current) {
    current.temperatureC = Math.round(current.temperatureC + random.gaussian(0, 0.5));
  }
  // The daily cards and hourly points were perturbed independently above, so
  // re-quote each day's high as the actual maximum of its SHOWN hourly points.
  syncDailyHighsWithHourly(weather);
}

// Nudge the live observation once per UTC hour. On an hour boundary, advance
// the condition by one step from the previous observation so its HKO icon has
// a visible, small change. Repeated refreshes within that hour keep the same
// condition; later hourly forecast points remain untouched.
function perturbCurrentHour(weather, nationId, now, previous = null) {
  const current = weather.current;
  const point = weather.hourlyForecast && weather.hourlyForecast[0];
  if (!current || !point) return weather;

  const hourStart = Math.floor(now / 3600000) * 3600000;
  // Change the current value from the underlying hourly baseline, not from the
  // previously nudged snapshot; this prevents drift on repeated refreshes.
  const random = createAdvancedRandom(`${nationId}|current-hour:${hourStart}`);
  const ladder = ['sunny', 'partlyCloudy', 'cloudy', 'rain'];
  const previousCurrent = previous && previous.current;
  const previousHour = Date.parse(previous && (previous.currentGeneratedAt || previous.generatedAt));
  const sameHour = Number.isFinite(previousHour)
    && Math.floor(previousHour / 3600000) === Math.floor(now / 3600000);
  if (sameHour && previousCurrent && ladder.includes(previousCurrent.condition)) {
    // Duplicate refreshes in an hour must be idempotent.
    current.condition = previousCurrent.condition;
  } else {
    // Advance from the last saved observation at each hour boundary. This
    // guarantees a small visible current-hour icon change instead of hoping
    // the generated forecast happens to differ.
    const priorCondition = previousCurrent && ladder.includes(previousCurrent.condition)
      ? previousCurrent.condition
      : point.condition;
    if (ladder.includes(priorCondition)) {
      const direction = random() < 0.5 ? -1 : 1;
      let nextIndex = clampIndex(ladder.indexOf(priorCondition) + direction, 0, ladder.length - 1);
      if (nextIndex === ladder.indexOf(priorCondition)) {
        nextIndex = clampIndex(ladder.indexOf(priorCondition) - direction, 0, ladder.length - 1);
      }
      current.condition = ladder[nextIndex];
    }
  }

  const baselineTemperature = Number(point.temperatureC);
  if (sameHour && Number.isFinite(Number(previousCurrent && previousCurrent.temperatureC))) {
    current.temperatureC = Math.round(Number(previousCurrent.temperatureC));
  } else if (Number.isFinite(baselineTemperature)) {
    // Also guarantee a small hourly temperature change while keeping refreshes
    // within the same UTC hour stable.
    current.temperatureC = Math.round(baselineTemperature + (random() < 0.5 ? -1 : 1));
  }

  const labels = { sunny: 'Sunny', partlyCloudy: 'Sunny Periods', cloudy: 'Cloudy', rain: 'Rain' };
  const isNight = current.period === 'night' || (new Date(now).getUTCHours() < 6 || new Date(now).getUTCHours() >= 18);
  current.label = current.condition === 'rain'
    ? `${(current.rainIntensity || 'light')[0].toUpperCase()}${(current.rainIntensity || 'light').slice(1)} rain`
    : labels[current.condition] || current.label;
  if (current.condition !== 'rain') current.rainIntensity = null;
  current.iconCode = current.condition === 'rain'
    ? ({ light: 62, moderate: 63, heavy: 64 }[current.rainIntensity || 'light'])
    : (isNight
      ? { sunny: moonNightIcon(now), partlyCloudy: 77, cloudy: 76 }
      : { sunny: 50, partlyCloudy: 52, cloudy: 60 })[current.condition] || current.iconCode;
  current.iconUrl = `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${current.iconCode}.png`;

  Object.assign(point, {
    condition: current.condition,
    label: current.label,
    iconCode: current.iconCode,
    iconUrl: current.iconUrl,
    temperatureC: current.temperatureC,
  });
  return weather;
}

// Recompute every daily card's temperature as the maximum of the hourly
// points displayed for that day (grouped by dayOffset).
function mergeCurrentHourForecast(generatedHourly, savedHourly, current) {
  const savedByTimestamp = new Map(
    (Array.isArray(savedHourly) ? savedHourly : []).map((point) => [point.timestamp, point]),
  );
  return generatedHourly.map((point, index) => {
    if (index === 0 && current) {
      return {
        ...point,
        condition: current.condition || point.condition,
        label: current.label || point.label,
        iconCode: current.iconCode || point.iconCode,
        iconUrl: current.iconUrl || point.iconUrl,
        temperatureC: Number.isFinite(Number(current.temperatureC))
          ? Math.round(Number(current.temperatureC))
          : point.temperatureC,
      };
    }
    return savedByTimestamp.get(point.timestamp) || point;
  });
}

function syncDailyHighsWithHourly(weather) {
  const hourly = Array.isArray(weather.hourlyForecast) ? weather.hourlyForecast : [];
  if (!hourly.length) return;
  for (const day of weather.forecast || []) {
    const dayHours = hourly.filter((point) => point.dayOffset === day.dayOffset);
    if (!dayHours.length) continue;
    const dayMax = Math.max(...dayHours.map((point) => point.temperatureC));
    day.temperatureC = dayMax;
  }
}

function clampIndex(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

async function handleNationality(req, res) {
  if (req.method === 'GET') {
    const session = getSessionFromRequest(req);
    const userId = session?.discordUserId ? String(session.discordUserId) : null;
    if (userId) await ensureDefaultMembership(userId);
    const state = await readState();
    const ownerNation = userId ? getNationForOwner(state, userId) : null;
    const nations = Object.values(state.nations).map((nation) => ({
      id: nation.id,
      name: nation.name,
      ownerName: nation.ownerName || null,
      memberCount: getNationMemberCount(state, nation.id),
      isDefault: nation.id === DEFAULT_NATION_ID,
    }));

    let account = null;
    if (userId) {
      const membership = state.memberships[userId] || DEFAULT_NATION_ID;
      const ownedNation = getNationForOwner(state, userId);
      const entry = await readEntry(userId);
      const subscriberCount = entry ? displayedSubscribers(entry) : 0;
      const pendingRequest = state.requests[userId] || null;
      const ownerRequests = ownedNation
        ? Object.values(state.requests).filter((request) => request?.nationId === ownedNation.id)
        : [];

      account = {
        userId,
        username: session.discordUsername || null,
        // Nation owners are treated as members of their own nation for
        // residence/weather controls, even if their stored membership is default.
        membership: ownedNation?.id || membership,
        residence: state.residences?.[userId] || null,
        ownedNationId: ownedNation?.id || null,
        subscriberCount,
        canCreate: subscriberCount > 1_000_000 && membership === DEFAULT_NATION_ID && !ownedNation,
        pendingRequest,
        ownerRequests,
      };
    }

    sendJson(res, 200, { nations, account });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  let session;
  let body;
  try {
    session = requireDiscordSession(req);
    body = req.body && typeof req.body === 'object' ? req.body : await readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createHttpError(400, 'Invalid JSON body');
    }
  } catch (error) {
    sendJson(res, error.statusCode || 400, { error: error.message || 'Invalid request' });
    return;
  }

  const userId = String(session.discordUserId);
  const username = String(session.discordUsername || 'Discord user');

  try {
    await ensureDefaultMembership(userId);

    if (body.action === 'create') {
      const name = String(body.name || '').trim().replace(/\s+/g, ' ');
      if (name.length < 2 || name.length > 32 || /[\u0000-\u001f]/.test(name)) {
        throw createHttpError(400, 'Nationality name must be 2 to 32 characters');
      }

      const entry = await readEntry(userId);
      const subscriberCount = entry ? displayedSubscribers(entry) : 0;
      if (subscriberCount <= 1_000_000) {
        throw createHttpError(403, 'You need more than 1,000,000 displayed subscribers to create a nationality');
      }

      const { result } = await mutateState((state) => {
        const membership = state.memberships[userId] || DEFAULT_NATION_ID;
        if (membership !== DEFAULT_NATION_ID || getNationForOwner(state, userId)) {
          throw createHttpError(409, 'You already belong to or own a nationality');
        }
        const duplicate = Object.values(state.nations).some((nation) => nation.name.toLowerCase() === name.toLowerCase());
        if (duplicate) throw createHttpError(409, 'That nationality name is already in use');

        const id = `nation_${crypto.randomBytes(8).toString('hex')}`;
        state.nations[id] = {
          id,
          name,
          ownerId: userId,
          ownerName: username,
          createdAt: new Date().toISOString(),
        };
        state.memberships[userId] = id;
        delete state.requests[userId];
        return state.nations[id];
      });
      sendJson(res, 201, { nation: result });
      return;
    }

    if (body.action === 'request') {
      const nationId = String(body.nationId || '');
      const { result } = await mutateState((state) => {
        const nation = state.nations[nationId];
        if (!nation || nationId === DEFAULT_NATION_ID) throw createHttpError(404, 'Nationality not found');
        if (state.memberships[userId] === nationId) throw createHttpError(409, 'You already belong to this nationality');
        if (getNationForOwner(state, userId)) throw createHttpError(409, 'A nationality owner cannot request membership in another nationality');
        if (state.requests[userId]) throw createHttpError(409, 'You already have a pending nationality request');

        const request = {
          userId,
          username,
          nationId,
          requestedAt: new Date().toISOString(),
        };
        state.requests[userId] = request;
        return request;
      });
      sendJson(res, 201, { request: result });
      return;
    }

    if (body.action === 'approve' || body.action === 'reject') {
      const requesterId = String(body.userId || '');
      if (!requesterId) throw createHttpError(400, 'Requesting user ID is required');

      const { result } = await mutateState((state) => {
        const nation = getNationForOwner(state, userId);
        if (!nation) throw createHttpError(403, 'Only a nationality owner can review requests');
        const request = state.requests[requesterId];
        if (!request || request.nationId !== nation.id) throw createHttpError(404, 'Pending request not found');

        if (body.action === 'approve') {
          if (getNationForOwner(state, requesterId)) {
            throw createHttpError(409, 'A nationality owner cannot join another nationality');
          }
          state.memberships[requesterId] = nation.id;
          // Moving nations invalidates the old residence: it belonged to the
          // previous nation. Re-pick an area in the new one.
          delete state.residences[requesterId];
        }
        delete state.requests[requesterId];
        return { userId: requesterId, nationId: nation.id, action: body.action };
      });
      sendJson(res, 200, result);
      return;
    }

    if (body.action === 'leave') {
      const { result } = await mutateState((state) => {
        const membership = state.memberships[userId] || DEFAULT_NATION_ID;
        if (membership === DEFAULT_NATION_ID) throw createHttpError(409, 'You are already in the default nationality');
        if (getNationForOwner(state, userId)) throw createHttpError(409, 'Nationality owners cannot leave their own nationality');
        state.memberships[userId] = DEFAULT_NATION_ID;
        delete state.requests[userId];
        // Back in the default nation: auto-assign its single area again.
        state.residences[userId] = {
          territoryId: `${DEFAULT_NATION_ID}-t1`,
          nationId: DEFAULT_NATION_ID,
          setAt: new Date().toISOString(),
          automatic: true,
        };
        return { membership: DEFAULT_NATION_ID };
      });
      sendJson(res, 200, result);
      return;
    }

    if (body.action === 'cancel-request') {
      await mutateState((state) => {
        if (!state.requests[userId]) throw createHttpError(404, 'Pending request not found');
        delete state.requests[userId];
      });
      sendJson(res, 200, { cancelled: true });
      return;
    }

    if (body.action === 'set-residence' || body.action === 'move-residence') {
      const territoryId = String(body.territoryId || '');
      const { result } = await mutateState((state) => {
        const membership = state.memberships[userId] || DEFAULT_NATION_ID;
        const ownerNation = getNationForOwner(state, userId);
        const nationId = ownerNation?.id || membership;
        const nation = state.nations[nationId] || state.nations[DEFAULT_NATION_ID];
        // Validate the territory belongs to the user's OWN nation — you can
        // only live in an area of a nation you are a member of.
        const territory = territoriesForNation(nation).find((item) => item.id === territoryId);
        if (!territory || territory.nationId !== nationId) {
          throw createHttpError(403, 'You can only live in an area owned by your nationality. Join that nation first.');
        }
        state.residences[userId] = {
          territoryId,
          nationId,
          setAt: new Date().toISOString(),
        };
        return state.residences[userId];
      });
      sendJson(res, 200, { residence: result });
      return;
    }

    throw createHttpError(400, 'Unknown nationality action');
  } catch (error) {
    sendJson(res, error.statusCode || 400, { error: error.message || 'Nationality request failed' });
  }
}

// Vercel deployments are retired — production routes everything to the
// Cloudflare Worker (see vercel.json rewrites and api-config.js). If a
// request still lands on the Vercel function itself (direct hit, stale
// client, or a deployment where the rewrite is missing), return 410 Gone
// pointing at the Worker so nothing is ever served or cached on the Vercel
// side. The same module is bundled into the Cloudflare Worker, which never
// sets VERCEL, so it keeps serving real responses there.
function vercelRetired(req, res) {
  if (!process.env.VERCEL) return false;
  res.statusCode = 410;
  res.setHeader('X-FYSC-Backend', 'vercel-retired');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    error: 'This API has moved to Cloudflare Workers.',
    worker: 'https://the-final-fysc-api.curtisyung1022.workers.dev',
  }));
  return true;
}

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  // Vercel must never cache or serve this route from its CDN — all API
  // traffic is proxied to the Cloudflare Worker (see vercel.json).
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (vercelRetired(req, res)) return;

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/leaderboard/nationality') {
    try {
      await handleNationality(req, res);
    } catch (error) {
      sendJson(res, error.statusCode || 502, { error: error.message || 'Nationality service unavailable' });
    }
    return;
  }

  if (url.pathname === '/api/leaderboard/weather/cooldown') {
    if (req.method === 'POST') {
      try {
        const bypass = await writeCooldownBypass({ active: true, createdAt: new Date().toISOString() });
        sendJson(res, 200, {
          cooldownBypassArmed: true,
          note: 'The next weather read will ignore the forecast cooldown once, then this bypass is consumed.',
          bypass,
        });
      } catch (error) {
        sendJson(res, 502, { error: error.message || 'Cooldown bypass unavailable' });
      }
      return;
    }
    if (req.method === 'GET') {
      try {
        const bypass = await readCooldownBypass();
        sendJson(res, 200, { cooldownBypassArmed: Boolean(bypass && bypass.active), bypass });
      } catch (error) {
        sendJson(res, 502, { error: error.message || 'Cooldown bypass unavailable' });
      }
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (url.pathname === '/api/leaderboard/weather') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    try {
      if (url.searchParams.get('refresh') === 'forecast' || url.searchParams.get('refresh') === 'current') {
        const mode = url.searchParams.get('refresh');
        const state = await readState();
        const refreshedAt = Date.now();
        const nations = Object.values(state.nations);
        const results = await Promise.all(nations.map(async (nation) => {
          let previous = null;
          try {
            previous = await readWeatherForecast(nation.id);
          } catch (previousError) {
            previous = null;
          }
          const weather = getNationWeather(nation, refreshedAt);
          if (mode === 'current') {
            perturbCurrentHour(weather, nation.id, refreshedAt, previous);
            weather.currentGeneratedAt = weather.generatedAt;
            weather.forecastGeneratedAt = previous ? previous.generatedAt : weather.generatedAt;
            weather.forecastValidUntil = previous ? previous.validUntil : weather.forecastValidUntil;
            // current-mode: ONLY refresh the live observation. The forecast
            // timeline (daily + hourly) stays exactly as the last forecast
            // refresh left it. Territory conditions use this same observation.
            const refreshedTerritories = attachTerritories(nation, weather, refreshedAt).territories;
            const carried = {
              version: WEATHER_SNAPSHOT_VERSION,
              generatedAt: previous ? previous.generatedAt : weather.generatedAt,
              forecastGeneratedAt: previous ? previous.generatedAt : weather.generatedAt,
              forecastValidUntil: previous ? previous.validUntil : weather.forecastValidUntil,
              forecast: previous ? previous.forecast : weather.forecast,
              // Refresh only the current-hour point; later forecast hours remain
              // byte-for-byte as saved until the next forecast refresh.
              hourlyForecast: mergeCurrentHourForecast(
                weather.hourlyForecast,
                previous && previous.hourlyForecast,
                weather.current,
              ),
              alerts: previous ? previous.alerts : weather.alerts,
              current: weather.current,
              territories: refreshedTerritories,
              currentGeneratedAt: weather.generatedAt,
            };
            await writeWeatherForecast(nation.id, { ...weather, ...carried });
            return {
              nationId: nation.id,
              nationName: nation.name,
              mode,
              previousGeneratedAt: previous ? previous.generatedAt : null,
              currentConditionChanged: Boolean(previous && previous.current && previous.current.condition !== weather.current.condition),
              currentCondition: weather.current.condition,
              summary: 'Current weather refreshed (forecast untouched)',
              changed: Boolean(previous && previous.current && previous.current.condition !== weather.current.condition),
            };
          }
          // forecast-mode: refresh the full outlook — daily AND hourly. The
          // perturbation seed includes the previous snapshot's generatedAt,
          // so every refresh differs even within one 6-hour cycle or right
          // after a bypass.
          const cycle = Math.floor(refreshedAt / (6 * 3600 * 1000));
          const refreshIndex = previous ? Math.floor(Date.parse(previous.generatedAt) / 1000) : 'first';
          perturbForecast(weather, `${nation.id}|cycle:${cycle}|prev:${refreshIndex}`);
          weather.currentGeneratedAt = weather.generatedAt;
          weather.forecastGeneratedAt = weather.generatedAt;
          await writeWeatherForecast(nation.id, attachTerritories(nation, weather, refreshedAt));
          return {
            nationId: nation.id,
            nationName: nation.name,
            mode,
            previousGeneratedAt: previous ? previous.generatedAt : null,
            currentConditionChanged: Boolean(previous && previous.current && previous.current.condition !== weather.current.condition),
            currentCondition: weather.current.condition,
            ...describeForecastChange(previous, weather),
          };
        }));
        sendJson(res, 200, {
          refreshed: nations.length,
          mode,
          refreshedAt: new Date(refreshedAt).toISOString(),
          nations: results,
        });
        return;
      }

      const state = await readState();
      const userId = url.searchParams.get('userId');
      const requestedNationId = url.searchParams.get('nationId');
      const nationDirectory = Object.values(state.nations).map((nation) => ({ id: nation.id, name: nation.name }));
      if (userId) {
        const membership = state.memberships[userId] || DEFAULT_NATION_ID;
        const ownerNation = getNationForOwner(state, userId);
        const nationId = ownerNation?.id || membership;
        const nation = state.nations[nationId] || state.nations[DEFAULT_NATION_ID];
        sendJson(res, 200, {
          userId,
          nation: { id: nation.id, name: nation.name },
          weather: attachTerritories(nation, await weatherForNation(nation)),
          nations: nationDirectory,
        });
        return;
      }

      if (requestedNationId) {
        const nation = state.nations[requestedNationId];
        if (!nation) {
          sendJson(res, 404, { error: 'Nationality not found' });
          return;
        }
        sendJson(res, 200, {
          nation: { id: nation.id, name: nation.name },
          weather: attachTerritories(nation, await weatherForNation(nation)),
          nations: nationDirectory,
        });
        return;
      }

      sendJson(res, 200, {
        nations: Object.values(state.nations).map((nation) => ({
          id: nation.id,
          name: nation.name,
        })),
      });
    } catch (error) {
      sendJson(res, 502, { error: error.message || 'Weather service unavailable' });
    }
    return;
  }

  const isTop50 = url.pathname.endsWith('/top50') || url.pathname === '/api/leaderboard/top50';
  const pathParts = url.pathname.split('/').filter(Boolean);
  const pathUserId = pathParts[0] === 'api' && pathParts[1] === 'leaderboard' && pathParts[2] !== 'top50'
    ? pathParts[2]
    : null;

  const isCounter = url.pathname.endsWith('/counter') || url.pathname === '/api/leaderboard/counter';

  if (req.method === 'GET' && isCounter) {
    try {
      res.writeHead(200);
      res.end(JSON.stringify(await readCounter()));
    } catch (error) {
      res.writeHead(502);
      res.end(JSON.stringify({ error: error.message || 'Counter unavailable' }));
    }
    return;
  }

  if (req.method === 'GET') {
    try {
      const data = sortEntries(await readEntries());
      let payload = isTop50 ? data.slice(0, TOP_LIMIT) : data;

      if (pathUserId) {
        const entry = await readEntry(pathUserId);
        if (!entry) {
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'Leaderboard user not found' }));
          return;
        }
        payload = entry;
      }

      res.writeHead(200);
      res.end(JSON.stringify(payload));
    } catch (error) {
      res.writeHead(502);
      res.end(JSON.stringify({ error: error.message || 'Database unavailable' }));
    }
    return;
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    try {
      const body = await readBody(req);
      const userId = pathUserId || body.userId;
      const updating = req.method === 'PUT' && Boolean(pathUserId);

      if (req.method === 'POST' && pathUserId) {
        const counter = await incrementCounter();
        res.writeHead(200);
        res.end(JSON.stringify({ message: 'Media counter incremented', counter }));
        return;
      }

      if (req.method === 'PUT' && !pathUserId) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'PUT updates require /api/leaderboard/:userId' }));
        return;
      }

      if (!userId) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'userId is required' }));
        return;
      }

      if (typeof userId !== 'string' || (body.guildId != null && typeof body.guildId !== 'string')) {
        res.writeHead(400);
        res.end(JSON.stringify({
          error: 'userId and guildId must be JSON strings. Put Discord IDs in double quotes to prevent rounding.',
        }));
        return;
      }

      const name = body.name || body.displayName || body.username || 'Unknown';
      const image = body.image || body.imageUrl || body.avatarUrl || null;
      const subscribers = Number(body.subscribers ?? body.subscriberCount ?? body.subs ?? 0);
      const offlineDuration = Number(body.offlineduration ?? 0);

      if (!Number.isFinite(subscribers) || !Number.isFinite(offlineDuration) || offlineDuration < 0) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Invalid subscribers or offlineduration value' }));
        return;
      }

      const entryData = {
        name,
        image,
        subscribers,
        growth: Number(body.growth ?? body.growthCount ?? body.growthValue ?? 0),
        video: Number(body.video ?? body.videoCount ?? 0),
        short: Number(body.short ?? body.shortCount ?? 0),
        eta: body.eta ?? body.etaSeconds ?? body.etaTime ?? null,
        gap: Number(body.gap ?? body.gapCount ?? body.subscriberGap ?? 0),
        offlineduration: offlineDuration,
        guildId: body.guildId || null,
        userId,
      };

      if (updating) {
        // Keep the accumulated YouTube `tempsub` (and yt growth fields) that the
        // regular update payload doesn't carry; without this the PATCH/PUT would
        // erase them from Firebase on every leaderboard refresh.
        const existing = await readEntry(userId);
        const hasYouTubeChannel = Boolean(existing?.ytid || existing?.youtubeChannelId || body.ytid || body.youtubeChannelId);
        // The name sent in the request is authoritative: a Discord rename arrives
        // as a new `name`/`username`, while the YouTube channel name stays in
        // `youtubeName` and must not mask it.
        const requestedName = body.name || body.displayName || body.username || null;
        // Same rule for the avatar: a Discord user's avatar (sent as `image`)
        // must win over the stored YouTube channel avatar. Only fall back to the
        // YouTube image when the request carries no avatar at all.
        const requestedImage = body.image || body.imageUrl || body.avatarUrl || null;
        const updatedEntry = {
          ...existing,
          ...entryData,
          // A normal stats refresh doesn't send YouTube profile fields; preserve
          // their channel metadata separately from the Discord identity fields.
          ytid: body.ytid ?? existing?.ytid,
          youtubeChannelId: body.youtubeChannelId ?? existing?.youtubeChannelId,
          name: requestedName || (hasYouTubeChannel
            ? (body.youtubeName || existing?.youtubeName || existing?.name || entryData.name)
            : entryData.name),
          image: requestedImage || (hasYouTubeChannel
            ? (body.youtubeImage || existing?.youtubeImage || existing?.image || entryData.image)
            : entryData.image),
          youtubeName: body.youtubeName ?? existing?.youtubeName,
          youtubeImage: body.youtubeImage ?? existing?.youtubeImage,
          tempsub: body.tempsub != null
            ? Number(body.tempsub)
            : Number(existing?.tempsub ?? 0),
          ytgrowth: body.ytgrowth != null
            ? Number(body.ytgrowth)
            : Number(existing?.ytgrowth ?? 0),
          ytofflineduration: body.ytofflineduration != null
            ? Number(body.ytofflineduration)
            : Number(existing?.ytofflineduration ?? 0),
          id: userId,
          updatedAt: new Date().toISOString(),
        };
        await patchEntry(updatedEntry, userId);
        res.writeHead(200);
        res.end(JSON.stringify({ message: 'Leaderboard entry updated', entry: updatedEntry }));
        return;
      }

      const entry = {
        id: userId,
        createdAt: new Date().toISOString(),
        ...entryData,
      };

      await addEntry(entry);
      await ensureDefaultMembership(userId);
      res.writeHead(200);
      res.end(JSON.stringify({ message: 'Leaderboard entry added', entry }));
    } catch (error) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: error.message || 'Bad request' }));
    }
    return;
  }

  res.writeHead(405);
  res.end(JSON.stringify({ error: 'Method not allowed' }));
}

module.exports = handler;
module.exports.getWeatherForNation = weatherForNation;
module.exports.attachTerritories = attachTerritories;
module.exports.perturbCurrentHour = perturbCurrentHour;
module.exports.refreshFallbackYouTubeProfiles = refreshFallbackYouTubeProfiles;
module.exports.readEntries = readEntries;
