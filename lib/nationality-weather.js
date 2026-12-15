(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.NationalityWeather = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const HOUR_MS = 60 * 60 * 1000;
  const FORECAST_DAYS = 9;
  const CLIMATES = [
    { name: 'Tropical', base: 27, amplitude: 3, rain: 0.44 },
    { name: 'Arid', base: 29, amplitude: 11, rain: 0.08 },
    { name: 'Temperate', base: 14, amplitude: 14, rain: 0.29 },
    { name: 'Continental', base: 8, amplitude: 22, rain: 0.31 },
    { name: 'Polar', base: -8, amplitude: 18, rain: 0.35 },
  ];

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function hashString(value) {
    let hash = 2166136261;
    const text = String(value);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash >>> 0;
  }

  function createRandom(seed) {
    let state = seed >>> 0 || 0x6d2b79f5;
    return function random() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }

  function dateParts(timestamp) {
    const date = new Date(timestamp);
    const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 0);
    const dayOfYear = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - startOfYear) / DAY_MS);
    return { date, dayOfYear };
  }

  function weatherForMoment(nation, timestamp, seedKey) {
    const nationId = String(nation.id || 'default');
    const nationSeed = hashString(nationId);
    const climate = CLIMATES[nationSeed % CLIMATES.length];
    const southernHemisphere = Boolean((nationSeed >>> 4) & 1);
    const { date, dayOfYear } = dateParts(timestamp);
    const seasonal = Math.cos((2 * Math.PI * (dayOfYear - 172)) / 365) * (southernHemisphere ? -1 : 1);
    const random = createRandom(hashString(`${nationId}|${seedKey}`));
    const temperature = climate.base + climate.amplitude * seasonal + (random() - 0.5) * 9;
    const humidity = Math.round(clamp(30 + random() * 65, 20, 98));
    const windKph = Math.round(5 + random() * 58);
    const moisture = clamp(climate.rain + ((humidity - 50) / 100) * 0.35 + random() * 0.18 - 0.07, 0.02, 0.88);
    const thunderstormProbability = temperature > 12
      ? clamp(((temperature - 12) / 25) * (humidity / 100) * moisture * 1.8, 0, 0.88)
      : 0;
    const blizzardProbability = temperature < -1
      ? clamp(((-temperature - 1) / 18) * (windKph / 65) * moisture * 2.2, 0, 0.9)
      : 0;
    const rainChance = Math.round(moisture * 100);
    const thunderstormChance = Math.round(thunderstormProbability * 100);
    const blizzardChance = Math.round(blizzardProbability * 100);
    const roll = random();
    let condition;

    if (temperature < -1 && roll < blizzardProbability) condition = 'blizzard';
    else if (temperature > 12 && roll < thunderstormProbability) condition = 'thunderstorm';
    else if (roll < moisture) condition = temperature < 1 ? 'snow' : 'rain';
    else if (humidity > 83 && random() < 0.45) condition = 'fog';
    else if (humidity > 68 || random() < 0.48) condition = 'cloudy';
    else condition = 'sunny';

    const labels = {
      sunny: 'Sunny', cloudy: 'Cloudy', rain: 'Rain', snow: 'Snow',
      fog: 'Fog', thunderstorm: 'Thunderstorm', blizzard: 'Blizzard',
    };

    return {
      condition,
      label: labels[condition],
      temperatureC: Math.round(temperature),
      windKph,
      humidityPct: humidity,
      rainChancePct: rainChance,
      eventChances: {
        thunderstorm: thunderstormChance,
        blizzard: blizzardChance,
      },
      climate: climate.name,
      date: date.toISOString().slice(0, 10),
    };
  }

  function getNationWeather(nation, now = Date.now()) {
    const nationId = String(nation.id || 'default');
    const hourSlot = Math.floor(now / HOUR_MS);
    const current = weatherForMoment(nation, now, `hour:${hourSlot}`);
    const forecasts = [];
    const currentDate = new Date(now);
    const todayStart = Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth(), currentDate.getUTCDate());
    const forecastCycle = Math.floor(now / (6 * HOUR_MS));

    for (let dayOffset = 0; dayOffset < FORECAST_DAYS; dayOffset += 1) {
      const forecastTime = todayStart + dayOffset * DAY_MS + 12 * HOUR_MS;
      const forecastDate = new Date(forecastTime);
      const forecast = weatherForMoment(nation, forecastTime, `forecast:${forecastDate.toISOString().slice(0, 10)}:${forecastCycle}`);
      forecast.dayOffset = dayOffset;
      forecast.confidencePct = Math.round(clamp(91 - dayOffset * 5.5, 42, 91));
      forecasts.push(forecast);
    }

    const alerts = [];
    for (const forecast of forecasts) {
      if (forecast.dayOffset > 2) continue;
      for (const [event, probability] of Object.entries(forecast.eventChances)) {
        if (probability < 20) continue;
        alerts.push({
          event,
          label: event === 'blizzard' ? 'Blizzard' : 'Thunderstorm',
          probabilityPct: probability,
          date: forecast.date,
          dayOffset: forecast.dayOffset,
        });
      }
    }
    alerts.sort((a, b) => a.dayOffset - b.dayOffset || b.probabilityPct - a.probabilityPct);

    return {
      nationId,
      nationName: nation.name || 'Default',
      generatedAt: new Date(now).toISOString(),
      validUntil: new Date((hourSlot + 1) * HOUR_MS).toISOString(),
      current,
      forecast: forecasts,
      alerts,
    };
  }

  return { FORECAST_DAYS, getNationWeather };
});
