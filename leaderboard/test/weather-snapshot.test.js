const test = require('node:test');
const assert = require('node:assert/strict');
const weatherApi = require('../../server-handlers/leaderboard');
const {
  getNationWeather,
  territoriesForNation,
  territoryCurrent,
} = require('../../lib/nationality-weather');

const nation = { id: 'default', name: 'Default' };
const generatedAtMs = Date.UTC(2025, 0, 1, 12);

function buildSnapshot() {
  const base = getNationWeather(nation, generatedAtMs);
  const territories = territoriesForNation(nation).map((territory) => ({
    ...territory,
    weather: territoryCurrent(nation, territory, generatedAtMs, base).weather,
  }));
  return {
    nationId: nation.id,
    nationName: nation.name,
    version: 11,
    generatedAt: base.generatedAt,
    currentGeneratedAt: base.generatedAt,
    validUntil: base.forecastValidUntil,
    forecast: base.forecast,
    hourlyForecast: base.hourlyForecast,
    alerts: base.alerts,
    current: base.current,
    territories,
  };
}

test('weather reads return the last refreshed current observation without writing', async () => {
  const snapshot = buildSnapshot();
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.FIREBASE_DB_URL;
  const requests = [];
  process.env.FIREBASE_DB_URL = 'https://weather-test.example';
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), method: options.method || 'GET' });
    return { ok: true, status: 200, json: async () => snapshot };
  };

  try {
    const result = await weatherApi.getWeatherForNation(nation, generatedAtMs + 5 * 60 * 1000);
    assert.equal(result.currentGeneratedAt, snapshot.currentGeneratedAt);
    assert.deepEqual(result.current, snapshot.current);
    assert.deepEqual(result.territories, snapshot.territories);
    assert.ok(requests.every((request) => request.method === 'GET'));
    assert.equal(requests.length, 1);
  } finally {
    global.fetch = originalFetch;
    if (originalDbUrl === undefined) delete process.env.FIREBASE_DB_URL;
    else process.env.FIREBASE_DB_URL = originalDbUrl;
  }
});

test('territory weather used for a post matches the last refreshed weather-page area', async () => {
  const snapshot = buildSnapshot();
  const area = snapshot.territories[0];
  const base = getNationWeather(nation, generatedAtMs + 20 * 60 * 1000);
  const postWeather = territoryCurrent(nation, area, generatedAtMs + 20 * 60 * 1000, base).weather;

  assert.equal(postWeather.current.condition, area.weather.current.condition);
  assert.equal(postWeather.current.label, area.weather.current.label);
  assert.equal(postWeather.current.temperatureC, area.weather.current.temperatureC);
  assert.equal(postWeather.current.humidityPct, area.weather.current.humidityPct);
  assert.equal(postWeather.current.windKph, area.weather.current.windKph);
  assert.deepEqual(postWeather.satellite, area.weather.satellite);
});



test('current refresh changes only the current-hour weather image and remains stable within the hour', () => {
  const previousAt = Date.UTC(2025, 0, 1, 12, 10);
  const refreshedAt = Date.UTC(2025, 0, 1, 13, 10);
  const previous = buildSnapshot();
  previous.currentGeneratedAt = new Date(previousAt).toISOString();
  previous.current = {
    ...previous.current,
    condition: 'cloudy',
    iconCode: 60,
    iconUrl: 'https://www.hko.gov.hk/images/HKOWxIconOutline/pic60.png',
    temperatureC: 24,
    label: 'Cloudy',
  };

  const next = getNationWeather(nation, refreshedAt);
  weatherApi.perturbCurrentHour(next, nation.id, refreshedAt, previous);

  assert.notEqual(next.current.condition, previous.current.condition);
  assert.notEqual(next.current.iconCode, previous.current.iconCode);
  assert.equal(next.hourlyForecast[0].condition, next.current.condition);
  assert.equal(next.hourlyForecast[0].iconCode, next.current.iconCode);
  assert.equal(next.hourlyForecast[0].iconUrl, next.current.iconUrl);
  assert.equal(next.hourlyForecast[0].temperatureC, next.current.temperatureC);

  const repeated = getNationWeather(nation, refreshedAt + 20 * 60 * 1000);
  weatherApi.perturbCurrentHour(repeated, nation.id, refreshedAt + 20 * 60 * 1000, {
    ...previous,
    current: next.current,
    currentGeneratedAt: new Date(refreshedAt).toISOString(),
  });
  assert.equal(repeated.current.condition, next.current.condition);
  assert.equal(repeated.current.iconCode, next.current.iconCode);
  assert.equal(repeated.hourlyForecast[0].condition, next.hourlyForecast[0].condition);
  assert.equal(repeated.hourlyForecast[0].temperatureC, next.hourlyForecast[0].temperatureC);
});
