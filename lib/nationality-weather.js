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
  const LABELS = {
    sunny: 'Sunny', cloudy: 'Cloudy', rain: 'Rain',
    thunderstorm: 'Thunderstorm', blizzard: 'Blizzard', heatwave: 'Heatwave',
  };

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

  function smoothstep(t) {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
  }

  function heatwaveWindow(nationId, week) {
    const weekMs = 7 * DAY_MS;
    const random = createRandom(hashString(`${nationId}|heatwave-week:${week}`));
    if (random() >= 0.12) return null;

    const start = week * weekMs + Math.floor(random() * 7) * DAY_MS;
    const duration = (3 + Math.floor(random() * 3)) * DAY_MS;
    return {
      start,
      end: start + duration,
      // Deterministic per-event strength so the whole ramp shares one shape.
      peakBoost: 6 + random() * 4,
      floorTemperature: 29 + random() * 2,
    };
  }

  // Smooth 0..1 heatwave intensity: fully intense inside the event window and
  // ramping up/down over one day on each side, so temperatures form a smooth
  // bulge instead of a square spike.
  function heatwaveAt(nationId, timestamp) {
    const weekMs = 7 * DAY_MS;
    const ramp = DAY_MS;
    const week = Math.floor(timestamp / weekMs);
    let intensity = 0;
    let window = null;

    // Durations can spill across week boundaries, so scan neighbouring weeks.
    for (let weekOffset = -2; weekOffset <= 1; weekOffset += 1) {
      const candidate = heatwaveWindow(nationId, week + weekOffset);
      if (!candidate) continue;
      const rampedStart = candidate.start - ramp;
      const rampedEnd = candidate.end + ramp;
      if (timestamp < rampedStart || timestamp > rampedEnd) continue;

      let t;
      if (timestamp < candidate.start) t = (timestamp - rampedStart) / ramp;
      else if (timestamp >= candidate.end) t = (rampedEnd - timestamp) / ramp;
      else t = 1;
      const value = smoothstep(t);
      if (value > intensity) {
        intensity = value;
        window = candidate;
      }
    }

    return { intensity, window };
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
    const heatwave = heatwaveAt(nationId, dayStart + 12 * HOUR_MS);
    const heatwaveActive = heatwave.intensity >= 0.999;
    const rainChance = Math.round(clamp(moisture * 100, 0, 95));
    const thunderstormChance = Math.round(thunderstormProbability * 100);
    const blizzardChance = Math.round(blizzardProbability * 100);
    const roll = random();
    let condition;
    let rainIntensity = null;

    if (heatwaveActive) condition = 'heatwave';
    else if (roll < blizzardProbability) condition = 'blizzard';
    else if (roll < blizzardProbability + thunderstormProbability) condition = 'thunderstorm';
    else if (roll < blizzardProbability + thunderstormProbability + moisture) condition = 'rain';
    else if (humidity > 68 || random() < 0.55) condition = 'cloudy';
    else condition = 'sunny';

    // Apply the heatwave as a smooth anomaly across the ramp instead of a
    // hard clamp, so adjacent days blend into the peak temperature.
    if (heatwave.intensity > 0) {
      baseTemperature += heatwave.intensity * heatwave.window.peakBoost;
      if (heatwaveActive) baseTemperature = Math.max(baseTemperature, heatwave.window.floorTemperature);
    }
    if (condition === 'blizzard') baseTemperature = Math.min(baseTemperature, -2 - random() * 3);

    if (condition === 'rain') {
      const rainAmount = (random() ** 2) * moisture * 35;
      rainIntensity = rainAmount >= 7 ? 'heavy' : rainAmount >= 2 ? 'moderate' : 'light';
    }

    const label = condition === 'rain'
      ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`
      : LABELS[condition];

    const profile = {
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
        heatwave: heatwaveActive ? Math.max(55, 88 - dayOffset * 4) : Math.round(heatwaveForecastProbability * 100),
      },
      climate: climate.name,
      date: date.toISOString().slice(0, 10),
      dayOffset,
      confidencePct: Math.round(clamp(91 - dayOffset * 5.5, 42, 91)),
    };

    // Hourly refinement context: the continuous fields the hourly forecast
    // interpolates between days, plus the raw ingredients for per-hour
    // probability calculations.
    return {
      profile,
      hourly: {
        moisture,
        humidity,
        windKph,
        baseTemperature,
        heatwaveActive,
      },
    };
  }

  // Interpolate a per-day value across time so hourly points blend smoothly
  // between neighbouring days (each day's profile is anchored at local noon).
  function blendAcrossDays(dailyProfiles, todayStart, timestamp, selector) {
    const dayIndex = clamp(Math.floor((timestamp - todayStart) / DAY_MS), 0, dailyProfiles.length - 1);
    const center = todayStart + dayIndex * DAY_MS + 12 * HOUR_MS;
    const frac = (timestamp - center) / DAY_MS;
    const otherIndex = frac < 0 ? dayIndex - 1 : dayIndex + 1;
    if (otherIndex < 0 || otherIndex >= dailyProfiles.length) return selector(dailyProfiles[dayIndex].hourly);
    const t = 0.5 * (1 - Math.cos(Math.PI * Math.abs(frac)));
    return selector(dailyProfiles[dayIndex].hourly) * (1 - t) + selector(dailyProfiles[otherIndex].hourly) * t;
  }

  // Deterministic per-hour condition sequence for one day. Weather evolves
  // hour by hour (rain can build and clear) but is fully derived from seeds,
  // so it never flickers between calls and stays stable once issued.
  function hourlyConditionsForDay(nationId, daily) {
    const random = createRandom(hashString(`${nationId}|hourly:${daily.date}`));
    const conditions = [];
    let previous = null;

    for (let hour = 0; hour < 24; hour += 1) {
      const temperature = daily.baseTemperature + Math.cos(((hour - 15) / 24) * Math.PI * 2) * 3.2;
      const weights = {
        blizzard: temperature < 8
          ? clamp(((8 - temperature) / 14) * (daily.windKph / 65) * daily.moisture * 1.6, 0, 0.12)
          : 0,
        thunderstorm: temperature > 10
          ? clamp(((temperature - 10) / 20) * (daily.humidity / 100) * daily.moisture * 1.6, 0, 0.3)
          : 0,
        rain: clamp(daily.moisture, 0.02, 0.88),
        cloudy: clamp(0.2 + (daily.humidity / 100) * 0.3, 0.2, 0.5),
        sunny: 0.35,
        heatwave: daily.heatwaveActive ? 10 : 0,
      };
      // Persistence: weather systems last several hours instead of flickering.
      if (previous && previous !== 'heatwave') weights[previous] *= 2.2;

      const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
      let roll = random() * total;
      let condition = 'sunny';
      for (const [name, weight] of Object.entries(weights)) {
        if (roll < weight) { condition = name; break; }
        roll -= weight;
      }
      conditions.push(condition);
      previous = condition;
    }

    return conditions;
  }

  function rainIntensityForHour(nationId, daily, hour) {
    const random = createRandom(hashString(`${nationId}|hourly-rain:${daily.date}:${hour}`));
    const rainAmount = (random() ** 2) * daily.moisture * 35;
    return rainAmount >= 7 ? 'heavy' : rainAmount >= 2 ? 'moderate' : 'light';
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
    const hourlyConditionsByDay = [];

    for (let dayOffset = 0; dayOffset < FORECAST_DAYS; dayOffset += 1) {
      const dayStart = todayStart + dayOffset * DAY_MS;
      const { profile, hourly } = weatherForDay(nation, dayStart, dayOffset);
      dailyProfiles.push({ profile, hourly });
      hourlyConditionsByDay.push(hourlyConditionsForDay(nationId, hourly));
      forecasts.push({
        ...weatherAtHour(profile, dayStart + 15 * HOUR_MS),
        dayOffset,
        confidencePct: profile.confidencePct,
      });
    }

    const currentDayOffset = Math.max(0, Math.floor((Math.floor(now / HOUR_MS) * HOUR_MS - todayStart) / DAY_MS));
    const current = weatherAtHour(dailyProfiles[currentDayOffset].profile, now);

    const hourlyForecast = [];
    const firstForecastHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const hourlyCount = FORECAST_HOURS - new Date(now).getUTCHours();
    for (let hourOffset = 0; hourOffset < hourlyCount; hourOffset += 1) {
      const timestamp = firstForecastHour + hourOffset * HOUR_MS;
      const date = new Date(timestamp);
      const dayOffset = Math.floor((timestamp - todayStart) / DAY_MS);
      const daily = dailyProfiles[clamp(dayOffset, 0, dailyProfiles.length - 1)];
      const hour = date.getUTCHours();

      // Smoothly blended continuous fields (each day anchored at noon).
      const temperature = blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.baseTemperature)
        + Math.cos(((hour - 15) / 24) * Math.PI * 2) * 3.2;
      const humidity = Math.round(blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.humidity));
      const windKph = Math.round(blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.windKph));
      const moisture = blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.moisture);

      // Hourly-refined condition from the day's deterministic sequence.
      const condition = hourlyConditionsByDay[clamp(dayOffset, 0, hourlyConditionsByDay.length - 1)][hour];
      const rainIntensity = condition === 'rain' ? rainIntensityForHour(nationId, daily.hourly, hour) : null;
      const isNight = hour < 6 || hour >= 18;
      const icon = iconFor(condition, rainIntensity, isNight);
      const label = condition === 'rain'
        ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`
        : LABELS[condition];

      hourlyForecast.push({
        timestamp: date.toISOString(),
        hourUTC: hour,
        dayOffset,
        temperatureC: Math.round(temperature),
        condition,
        label,
        iconCode: icon.code,
        iconUrl: icon.url,
        period: isNight ? 'night' : 'day',
        windKph,
        humidityPct: humidity,
        rainChancePct: Math.round(clamp(moisture * 100, 0, 95)),
        rainChanceSource: 'Simulated weather forecast',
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
