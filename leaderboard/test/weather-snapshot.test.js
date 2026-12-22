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
