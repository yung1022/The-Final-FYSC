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
  const FORECAST_HOURS = FORECAST_DAYS * 24;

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

  function iconFor(condition, rainIntensity, isNight) {
    const rainCodes = { light: 62, moderate: 63, heavy: 64 };
    const conditionCodes = {
      sunny: isNight ? 51 : 50,
      cloudy: isNight ? 61 : 60,
      snow: 83,
      thunderstorm: 65,
      blizzard: 83,
      heatwave: 80,
    };
    const code = condition === 'rain' ? rainCodes[rainIntensity] || rainCodes.light : conditionCodes[condition] || 60;
    return {
      code,
      url: `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${code}.png`,
    };
  }

  function dateParts(timestamp) {
    const date = new Date(timestamp);
    const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 0);
    const dayOfYear = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - startOfYear) / DAY_MS);
    return { date, dayOfYear };
  }

  function isHeatwaveDay(nationId, timestamp) {
    const weekMs = 7 * DAY_MS;
    const day = Math.floor(timestamp / DAY_MS) * DAY_MS;
    const currentWeek = Math.floor(day / weekMs);

    for (let weekOffset = -1; weekOffset <= 0; weekOffset += 1) {
      const week = currentWeek + weekOffset;
      const random = createRandom(hashString(`${nationId}|heatwave-week:${week}`));
      if (random() >= 0.12) continue;

      const start = week * weekMs + Math.floor(random() * 7) * DAY_MS;
      const duration = (3 + Math.floor(random() * 3)) * DAY_MS;
      if (day >= start && day < start + duration) return true;
    }

    return false;
  }

  function weatherForDay(nation, dayStart, dayOffset) {
    const nationId = String(nation.id || 'default');
    const nationSeed = hashString(nationId);
    const climate = {
      name: 'Temperate',
      base: 16 + ((nationSeed % 7) - 3) * 0.55,
      amplitude: 6 + ((nationSeed >>> 8) % 5) * 0.8,
      rain: 0.24 + ((nationSeed >>> 12) % 8) * 0.01,
    };
    const southernHemisphere = Boolean((nationSeed >>> 4) & 1);
    const { date, dayOfYear } = dateParts(dayStart + 12 * HOUR_MS);
    const seasonal = Math.cos((2 * Math.PI * (dayOfYear - 172)) / 365) * (southernHemisphere ? -1 : 1);
    const random = createRandom(hashString(`${nationId}|daily:${date.toISOString().slice(0, 10)}`));
    let baseTemperature = climate.base + climate.amplitude * seasonal + (random() - 0.5) * 3;
    const humidity = Math.round(clamp(30 + random() * 65, 20, 98));
    const windKph = Math.round(5 + random() * 58);
    const moisture = clamp(climate.rain + ((humidity - 50) / 100) * 0.35 + random() * 0.18 - 0.07, 0.02, 0.88);
    const thunderstormProbability = baseTemperature > 10
      ? clamp(((baseTemperature - 10) / 20) * (humidity / 100) * moisture * 1.6, 0, 0.3)
      : 0;
    const blizzardProbability = baseTemperature < 8
      ? clamp(((8 - baseTemperature) / 14) * (windKph / 65) * moisture * 1.6, 0, 0.12)
      : 0;
    const heatwaveForecastProbability = baseTemperature > 20
      ? clamp(((baseTemperature - 20) / 10) * (humidity / 100) * 0.35, 0, 0.15)
      : 0;
    const rainChance = Math.round(clamp(moisture * 100, 0, 95));
    const thunderstormChance = Math.round(thunderstormProbability * 100);
    const blizzardChance = Math.round(blizzardProbability * 100);
    const heatwave = isHeatwaveDay(nationId, dayStart);
    const roll = random();
    let condition;
    let rainIntensity = null;

    if (heatwave) condition = 'heatwave';
    else if (roll < blizzardProbability) condition = 'blizzard';
    else if (roll < blizzardProbability + thunderstormProbability) condition = 'thunderstorm';
    else if (roll < blizzardProbability + thunderstormProbability + moisture) condition = 'rain';
    else if (humidity > 68 || random() < 0.55) condition = 'cloudy';
    else condition = 'sunny';

    if (condition === 'heatwave') baseTemperature = Math.max(baseTemperature, 29 + random() * 2);
    if (condition === 'blizzard') baseTemperature = Math.min(baseTemperature, -2 - random() * 3);

    if (condition === 'rain') {
      const rainAmount = (random() ** 2) * moisture * 35;
      rainIntensity = rainAmount >= 7 ? 'heavy' : rainAmount >= 2 ? 'moderate' : 'light';
    }

    const labels = {
      sunny: 'Sunny', cloudy: 'Cloudy', rain: 'Rain',
      thunderstorm: 'Thunderstorm', blizzard: 'Blizzard', heatwave: 'Heatwave',
    };
    const label = condition === 'rain'
      ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`
      : labels[condition];

    return {
      condition,
      label,
      rainIntensity,
      baseTemperature,
      windKph,
      humidityPct: humidity,
      rainChancePct: rainChance,
      rainChanceSource: 'Simulated weather forecast',
      eventChances: {
        thunderstorm: thunderstormChance,
        blizzard: blizzardChance,
        heatwave: heatwave ? Math.max(55, 88 - dayOffset * 4) : Math.round(heatwaveForecastProbability * 100),
      },
      climate: climate.name,
      date: date.toISOString().slice(0, 10),
      dayOffset,
      confidencePct: Math.round(clamp(91 - dayOffset * 5.5, 42, 91)),
    };
  }

  function weatherAtHour(daily, timestamp) {
    const { baseTemperature, ...weather } = daily;
    const date = new Date(timestamp);
    const utcHour = date.getUTCHours();
    const isNight = utcHour < 6 || utcHour >= 18;
    const dailyCycle = Math.cos(((utcHour - 15) / 24) * Math.PI * 2) * 3.2;
    const temperature = baseTemperature + dailyCycle;
    const icon = iconFor(weather.condition, weather.rainIntensity, isNight);
    return {
      ...weather,
      iconCode: icon.code,
      iconUrl: icon.url,
      period: isNight ? 'night' : 'day',
      temperatureC: Math.round(temperature),
      date: date.toISOString().slice(0, 10),
    };
  }

  function getNationWeather(nation, now = Date.now()) {
    const nationId = String(nation.id || 'default');
    const hourSlot = Math.floor(now / HOUR_MS);
    const forecasts = [];
    const currentDate = new Date(now);
    const todayStart = Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth(), currentDate.getUTCDate());
    const forecastCycle = Math.floor(now / (6 * HOUR_MS));
    const dailyProfiles = [];

    for (let dayOffset = 0; dayOffset < FORECAST_DAYS; dayOffset += 1) {
      const dayStart = todayStart + dayOffset * DAY_MS;
      const profile = weatherForDay(nation, dayStart, dayOffset);
      dailyProfiles.push(profile);
      forecasts.push({
        ...weatherAtHour(profile, dayStart + 15 * HOUR_MS),
        dayOffset,
        confidencePct: profile.confidencePct,
      });
    }

    const currentDayOffset = Math.max(0, Math.floor((Math.floor(now / HOUR_MS) * HOUR_MS - todayStart) / DAY_MS));
    const currentProfile = dailyProfiles[Math.min(currentDayOffset, dailyProfiles.length - 1)];
    const current = weatherAtHour(currentProfile, now);

    const hourlyForecast = [];
    const firstForecastHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const hourlyCount = FORECAST_HOURS - new Date(now).getUTCHours();
    for (let hourOffset = 0; hourOffset < hourlyCount; hourOffset += 1) {
      const timestamp = firstForecastHour + hourOffset * HOUR_MS;
      const dayOffset = Math.floor((timestamp - todayStart) / DAY_MS);
      const profile = dailyProfiles[clamp(dayOffset, 0, dailyProfiles.length - 1)];
      const point = weatherAtHour(profile, timestamp);
      hourlyForecast.push({
        timestamp: new Date(timestamp).toISOString(),
        hourUTC: new Date(timestamp).getUTCHours(),
        dayOffset,
        temperatureC: point.temperatureC,
        condition: point.condition,
        label: point.label,
        iconCode: point.iconCode,
        iconUrl: point.iconUrl,
        period: point.period,
        rainChancePct: point.rainChancePct,
        rainChanceSource: point.rainChanceSource,
      });
    }

    const alerts = [];
    for (const forecast of forecasts) {
      if (forecast.dayOffset > 2) continue;
      for (const [event, probability] of Object.entries(forecast.eventChances)) {
        if (probability < 10) continue;
        alerts.push({
          event,
          label: event === 'blizzard' ? 'Blizzard' : event === 'heatwave' ? 'Heatwave' : 'Thunderstorm',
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
      forecastValidUntil: new Date((forecastCycle + 1) * 6 * HOUR_MS).toISOString(),
      current,
      forecast: forecasts,
      hourlyForecast,
      alerts,
    };
  }

  return { FORECAST_DAYS, getNationWeather };
});
