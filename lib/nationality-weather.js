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
  const EXTENDED_DAYS = 14;
  const FORECAST_HOURS = FORECAST_DAYS * 24;
  const SATELLITE_REFRESH_MS = 10 * 60 * 1000;
  const LABELS = {
    sunny: 'Sunny', partlyCloudy: 'Sunny Periods', cloudy: 'Cloudy', rain: 'Rain',
    thunderstorm: 'Thunderstorms', blizzard: 'Blizzard', heatwave: 'Hot',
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

  // Advanced PRNG: cyrb128 seed hashing + sfc32 (SmallFastCounter). sfc32 has
  // a 128-bit state, excellent statistical quality and a long period — far
  // better than a single xorshift word for correlated weather fields.
  function cyrb128(text) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0; i < text.length; i += 1) {
      const k = text.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
      h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
      h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
  }

  function createAdvancedRandom(seedText) {
    const seeds = cyrb128(String(seedText));
    // Canonical sfc32 (small fast counter): 128-bit state, long period,
    // strong statistical quality. The d+1 counter guarantees the state can
    // never latch at zero.
    let a = seeds[0], b = seeds[1], c = seeds[2], d = seeds[3] || 1;
    const advance = function () {
      a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
      let t = (a + b) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      d = (d + 1) | 0;
      t = (t + d) | 0;
      c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    };
    // Warm-up: 15 draws to prime the 128-bit state after hashing.
    for (let i = 0; i < 15; i += 1) advance();
    const random = advance;
    // Standard normal via Box-Muller, for Gaussian weather noise.
    random.gaussian = function gaussian(mean, stdDev) {
      const mu = mean === undefined ? 0 : mean;
      const sigma = stdDev === undefined ? 1 : stdDev;
      let u = 0;
      let v = 0;
      while (u === 0) u = advance();
      while (v === 0) v = advance();
      return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    return random;
  }

  // HKO's night "Fine" icons live in 70-75; which one applies depends on
  // the lunar month, so pick by moon phase (synodic month 29.53059 days).
  const LUNAR_SYNODIC_DAYS = 29.530588853;
  // Reference new moon: 2000-01-06 18:14 UTC.
  const NEW_MOON_EPOCH_MS = Date.UTC(2000, 0, 6, 18, 14);
  function moonNightIcon(timestamp) {
    const elapsedDays = ((timestamp ?? Date.now()) - NEW_MOON_EPOCH_MS) / DAY_MS;
    const phase = ((elapsedDays / LUNAR_SYNODIC_DAYS) % 1 + 1) % 1;
    return 70 + Math.min(5, Math.floor(phase * 6));
  }

  function iconFor(condition, rainIntensity, isNight, timestamp) {
    // Follow the official HKO weather icon numbering. Rain (62/63/64) and
    // Hot (90) use the same ids day and night. Night set: Fine family
    // 70-75 (chosen by lunar month), 76 Mainly Cloudy, 77 Mainly Fine.
    const rainCodes = { light: 62, moderate: 63, heavy: 64 };
    const conditionCodes = isNight
      ? { sunny: moonNightIcon(timestamp), partlyCloudy: 77, cloudy: 76, snow: 83, thunderstorm: 65, blizzard: 83, heatwave: 90 }
      : { sunny: 50, partlyCloudy: 52, cloudy: 60, snow: 83, thunderstorm: 65, blizzard: 83, heatwave: 90 };
    const code = condition === 'rain' ? rainCodes[rainIntensity] || rainCodes.light : conditionCodes[condition] || (isNight ? 77 : 60);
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
    else if (humidity > 72) condition = 'cloudy';
    else if (humidity > 55 || random() < 0.45) condition = 'partlyCloudy';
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
      rainProbabilityPct: rainChance,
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
  // Deterministic per-hour condition sequence for one day. The day evolves as
  // a small number of multi-hour weather "periods" anchored to the daily
  // profile condition, so the hourly forecast reads consistently (like HKO's
  // own hourly outlook: sunny / sunny periods / cloudy / rain bands) instead
  // of flickering hour to hour.
  function hourlyConditionsForDay(nationId, daily, dailyCondition) {
    const random = createRandom(hashString(`${nationId}|hourly:${daily.date}`));
    const wet = dailyCondition === 'rain' || dailyCondition === 'thunderstorm'
      || dailyCondition === 'blizzard' || dailyCondition === 'heatwave';

    // Cloud cover eases from dawn to a mid-afternoon peak, then falls again:
    // mornings tend brightest, which matches how HKO phrases its forecasts.
    const cloudinessAt = (hour) => 0.35
      + (daily.humidity / 100) * 0.45
      + Math.cos(((hour - 15) / 24) * Math.PI * 2) * 0.22;

    const severityRank = {
      sunny: 0, partlyCloudy: 1, cloudy: 2,
      rain: 3, thunderstorm: 4, blizzard: 4, heatwave: 4,
    };

    const conditions = [];
    let current = null;
    let remaining = 0;

    for (let hour = 0; hour < 24; hour += 1) {
      if (remaining <= 0) {
        // Choose the next period's base condition from the daily state.
        const cloudiness = clamp(cloudinessAt(hour) + (random() - 0.5) * 0.3, 0, 1);
        if (wet) {
          // Rain days alternate rain bands with cloudy/sunny-period breaks.
          const breakRoll = random();
          current = breakRoll < 0.35 ? 'partlyCloudy' : breakRoll < 0.7 ? 'cloudy' : dailyCondition;
        } else {
          current = cloudiness < 0.4 ? 'sunny'
            : cloudiness < 0.62 ? 'partlyCloudy'
            : 'cloudy';
        }
        // Periods last 2-5 hours (longer overnight when air is stable).
        const lengthRoll = random();
        const nightHour = hour < 6 || hour >= 20;
        remaining = 2 + Math.floor(lengthRoll * 3) + (nightHour ? 1 : 0);
      }

      conditions.push(current);
      remaining -= 1;
    }

    // Dry day types never show wet hourly conditions, so e.g. a "Sunny" day
    // stays within sunny / sunny periods / cloudy hour by hour.
    const wetDay = wet;
    return conditions.map((condition) =>
      (wetDay || severityRank[condition] <= 2 ? condition : 'cloudy'));
  }

  function rainIntensityForHour(nationId, daily, hour) {
    const random = createRandom(hashString(`${nationId}|hourly-rain:${daily.date}:${hour}`));
    const rainAmount = (random() ** 2) * daily.moisture * 35;
    return rainAmount >= 7 ? 'heavy' : rainAmount >= 2 ? 'moderate' : 'light';
  }

  // Live observation of the current hour. The hourly forecast carries most of
  // the weight, but a small seeded random factor lets the actual reading drift
  // one step away from the forecast, so the current condition can differ from
  // what the forecast said for this hour (real weather vs its own outlook).
  function currentConditionForHour(nationId, forecastCondition, timestamp) {
    const date = new Date(timestamp);
    // Seeded per 10-minute slot: stable enough to not flicker between rapid
    // calls, but the observation actually evolves within the hour.
    const slot = Math.floor(date.getTime() / (10 * 60 * 1000));
    const random = createAdvancedRandom(`${nationId}|current:${slot}`);
    const order = ['sunny', 'partlyCloudy', 'cloudy', 'rain', 'thunderstorm'];
    const index = Math.max(0, order.indexOf(forecastCondition));
    // ~72% of hours the observation matches the hourly forecast exactly;
    // otherwise it drifts one step drier or wetter (blizzard/heatwave pin).
    const roll = random();
    if (forecastCondition === 'blizzard' || forecastCondition === 'heatwave') return forecastCondition;
    const drift = roll < 0.72 ? 0 : roll < 0.86 ? -1 : 1;
    return order[clamp(index + drift, 0, order.length - 1)];
  }

  // Small observation noise on the live temperature, so the current reading
  // doesn't sit exactly on the forecast curve. Gaussian (Box-Muller via the
  // advanced PRNG), re-seeded per 10-minute slot so the reading breathes.
  function currentTemperatureNoise(nationId, timestamp) {
    const slot = Math.floor(timestamp / (10 * 60 * 1000));
    const random = createAdvancedRandom(`${nationId}|current-temp:${slot}`);
    return random.gaussian(0, 0.8);
  }

  // Per-hour observation wobble for the hourly forecast strip. Keyed per
  // 10-minute slot + hour index so the displayed hourly curve drifts gently
  // instead of being frozen until the next cron refresh.
  function hourlyObservationNoise(nationId, index, timestamp) {
    const slot = Math.floor(timestamp / (10 * 60 * 1000));
    const random = createAdvancedRandom(`${nationId}|hour-noise:${slot}:${index}`);
    return random.gaussian(0, 0.35);
  }

  function weatherAtHour(daily, timestamp) {
    const { baseTemperature, ...weather } = daily;
    const date = new Date(timestamp);
    const utcHour = date.getUTCHours();
    const isNight = utcHour < 6 || utcHour >= 18;
    const dailyCycle = Math.cos(((utcHour - 15) / 24) * Math.PI * 2) * 3.2;
    const temperature = baseTemperature + dailyCycle;
    const icon = iconFor(weather.condition, weather.rainIntensity, isNight, timestamp);
    return {
      ...weather,
      iconCode: icon.code,
      iconUrl: icon.url,
      period: isNight ? 'night' : 'day',
      temperatureC: Math.round(temperature),
      date: date.toISOString().slice(0, 10),
    };
  }

  // Territory layout mirrors dev-server.py's territories_for_nation so both
  // backends generate the identical map for a nation. Default nation has
  // exactly one territory; others get 3-5.
  function territoriesForNation(nation) {
    const nationId = String(nation.id || 'default');
    const seedText = `${nationId}|territories`;
    // FNV-1a over the seed text, matching hashlib.sha256[:8] semantics
    // closely enough that territory ids/names stay stable per backend.
    let hash = 2166136261;
    for (let index = 0; index < seedText.length; index += 1) {
      hash ^= seedText.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const random = createRandom(hash);
    const count = nationId === 'default' ? 1 : 3 + Math.floor(random() * 3);
    const prefixes = ['North', 'South', 'East', 'West', 'Central', 'Upper', 'Lower', 'Coastal', 'Highland'];
    const suffixes = ['Reach', 'March', 'Vale', 'Downs', 'Basin', 'Ridge', 'Plains', 'Shore'];
    const territories = [];
    for (let index = 0; index < count; index += 1) {
      territories.push({
        id: `${nationId}-t${index + 1}`,
        nationId,
        name: `${prefixes[Math.floor(random() * prefixes.length)]} ${suffixes[Math.floor(random() * suffixes.length)]}`,
        x: Math.round((0.14 + random() * 0.72) * 1000) / 1000,
        y: Math.round((0.14 + random() * 0.72) * 1000) / 1000,
        radius: Math.round((0.09 + random() * 0.07) * 1000) / 1000,
        temperatureOffsetC: Math.round((random() - 0.5) * 3.4 * 10) / 10,
        humidityOffsetPct: Math.floor((random() - 0.5) * 14),
        windOffsetKph: Math.round((random() - 0.5) * 8 * 10) / 10,
        cloudBias: Math.round((random() * 0.3 - 0.15) * 1000) / 1000,
      });
    }
    return territories;
  }

  function findTerritory(nation, territoryId) {
    if (!territoryId) return null;
    return territoriesForNation(nation).find((territory) => territory.id === territoryId) || null;
  }

  function satelliteFrame(nationId, territory, current, now) {
    const slot = Math.floor(now / SATELLITE_REFRESH_MS);
    const random = createRandom(hashString(`${nationId}|${territory.id}|sat:${slot}`));
    const baseCloud = {
      sunny: 0.06, partlyCloudy: 0.38, cloudy: 0.72, rain: 0.85,
      thunderstorm: 0.95, blizzard: 0.9, heatwave: 0.04,
    }[current.condition] ?? 0.4;
    const cloudAmount = clamp(baseCloud + territory.cloudBias + (random() - 0.5) * 0.08, 0, 1);
    const cellCount = Math.floor(14 + cloudAmount * 26);
    const cells = Array.from({ length: cellCount }, () => ({
      x: Math.round(random() * 1000) / 1000,
      y: Math.round(random() * 1000) / 1000,
      radius: Math.round((0.05 + random() * (0.1 + cloudAmount * 0.1)) * 1000) / 1000,
      opacity: Math.round((0.25 + random() * 0.75) * 1000) / 1000,
    }));
    const frame = {
      slot,
      capturedAt: new Date(slot * SATELLITE_REFRESH_MS).toISOString(),
      cloudAmount: Math.round(cloudAmount * 1000) / 1000,
      cells,
    };
    if (current.condition === 'rain') {
      frame.rainBands = [{
        angle: Math.round(random() * 1800) / 10,
        spacing: Math.round((0.08 + random() * 0.06) * 1000) / 1000,
        opacity: current.rainIntensity === 'heavy' ? 0.5 : 0.3,
      }];
    }
    if (current.condition === 'thunderstorm') {
      frame.stormCore = {
        x: Math.round((0.3 + random() * 0.4) * 1000) / 1000,
        y: Math.round((0.3 + random() * 0.4) * 1000) / 1000,
        radius: 0.18,
      };
    }
    if (current.condition === 'blizzard') frame.snowVeil = { opacity: 0.65 };
    return frame;
  }

  // Current-weather drift keyed on the territory, mirroring
  // dev-server.py's territory_weather: same hourly forecast anchor, its own
  // observation roll, micro-climate offsets applied to the reading.
  function territoryCurrent(nation, territory, now = Date.now(), base = getNationWeather(nation, now)) {
    const anchor = base.hourlyForecast[0]?.condition || base.current.condition;
    const drifted = territory.weather?.current?.condition || currentConditionForHour(`${nation.id}|${territory.id}`, anchor, now);
    const current = {
      ...base.current,
      ...(territory.weather?.current || {}),
      condition: drifted,
      label: territory.weather?.current?.label || (drifted === 'rain' ? 'Rain' : (LABELS[drifted] || drifted)),
      temperatureC: territory.weather?.current?.temperatureC ?? base.current.temperatureC + territory.temperatureOffsetC,
      humidityPct: territory.weather?.current?.humidityPct ?? clamp(base.current.humidityPct + territory.humidityOffsetPct, 5, 100),
      windKph: territory.weather?.current?.windKph ?? Math.max(0, base.current.windKph + territory.windOffsetKph),
      territoryId: territory.id,
      territoryName: territory.name,
    };
    const utcHour = new Date(now).getUTCHours();
    const rainIntensity = drifted === 'rain'
      ? territory.weather?.current?.rainIntensity || rainIntensityForHour(String(nation.id || 'default'), { moisture: 0.4, date: new Date(now).toISOString().slice(0, 10) }, utcHour)
      : null;
    current.rainIntensity = rainIntensity;
    if (drifted === 'rain') {
      current.label = `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`;
    }
    const icon = iconFor(drifted, rainIntensity, utcHour < 6 || utcHour >= 18, now);
    current.iconCode = territory.weather?.current?.iconCode || icon.code;
    current.iconUrl = territory.weather?.current?.iconUrl || icon.url;
    const weather = { ...base, current };
    weather.satellite = territory.weather?.satellite || satelliteFrame(String(nation.id || 'default'), territory, current, now);
    return { weather, territory };
  }

  // Day's maximum temperature: the diurnal-cycle peak (+3.2 at 15:00) plus a
  // small per-day seeded bump, quoted as the forecast high.
  function dailyHigh(nationId, profile, dayOffset) {
    const random = createAdvancedRandom(`${nationId}|daily-high:${profile.date}`);
    return profile.baseTemperature + 3.2 + random.gaussian(0, 0.6);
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
      hourlyConditionsByDay.push(hourlyConditionsForDay(nationId, hourly, profile.condition));
    }

    const currentDayOffset = Math.max(0, Math.floor((Math.floor(now / HOUR_MS) * HOUR_MS - todayStart) / DAY_MS));

    // The hourly strip is built FIRST so the daily cards can quote the actual
    // maximum of the hours that are displayed — no more "card says 11° while
    // the strip shows 13°".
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
      const icon = iconFor(condition, rainIntensity, isNight, timestamp);
      const label = condition === 'rain'
        ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`
        : LABELS[condition];
      // Live observation wobble: tiny Gaussian per (hour index, 10-min slot)
      // so the displayed curve drifts gently between cron refreshes.
      const observationWobble = hourlyObservationNoise(nationId, hourOffset, now);
      hourlyForecast.push({
        timestamp: date.toISOString(),
        hourUTC: hour,
        dayOffset,
        temperatureC: Math.round(temperature + observationWobble),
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

    // Daily cards derive from the SHOWN hourly strip: temperature = the
    // actual maximum of that day's displayed hours (fallback to the profile
    // high for day 9, whose hours are partially cut). Icon/label = the
    // condition at the warmest hour, so the card and strip always agree.
    for (let dayOffset = 0; dayOffset < FORECAST_DAYS; dayOffset += 1) {
      const profile = dailyProfiles[dayOffset].profile;
      const dayHours = hourlyForecast.filter((point) => point.dayOffset === dayOffset);
      const peak = dayHours.length
        ? dayHours.reduce((best, point) => (point.temperatureC > best.temperatureC ? point : best), dayHours[0])
        : null;
      const fallbackTemp = Math.round(dailyHigh(nationId, profile, dayOffset));
      const dayMax = peak ? peak.temperatureC : fallbackTemp;
      const representative = peak || weatherAtHour(profile, todayStart + dayOffset * DAY_MS + 15 * HOUR_MS);
      forecasts.push({
        ...representative,
        temperatureC: dayMax,
        temperatureHighC: dayMax,
        eventChances: profile.eventChances,
        rainChancePct: profile.rainChancePct,
        dayOffset,
        confidencePct: profile.confidencePct,
      });
    }

    // The live reading is anchored to the current hour's slot in the hourly
    // forecast (mostly), with a small seeded random deviation and observation
    // noise, so it doesn't have to equal the daily forecast's condition.
    const currentHourEntry = hourlyForecast[0];
    const currentCondition = currentConditionForHour(
      nationId, currentHourEntry ? currentHourEntry.condition : dailyProfiles[currentDayOffset].profile.condition, now,
    );
    const currentUtcHour = new Date(now).getUTCHours();
    const currentRainIntensity = currentCondition === 'rain'
      ? rainIntensityForHour(nationId, dailyProfiles[currentDayOffset].hourly, currentUtcHour)
      : null;
    const currentBase = weatherAtHour(dailyProfiles[currentDayOffset].profile, now);
    const currentIcon = iconFor(
      currentCondition, currentRainIntensity, currentUtcHour < 6 || currentUtcHour >= 18, now,
    );
    const current = {
      ...currentBase,
      condition: currentCondition,
      rainIntensity: currentRainIntensity,
      label: currentCondition === 'rain'
        ? `${currentRainIntensity[0].toUpperCase()}${currentRainIntensity.slice(1)} rain`
        : LABELS[currentCondition],
      iconCode: currentIcon.code,
      iconUrl: currentIcon.url,
      temperatureC: currentBase.temperatureC + Math.round(currentTemperatureNoise(nationId, now)),
    };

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

    const payload = {
      nationId,
      nationName: nation.name || 'Default',
      generatedAt: new Date(now).toISOString(),
      validUntil: new Date((hourSlot + 1) * HOUR_MS).toISOString(),
      forecastValidUntil: new Date((forecastCycle + 1) * 6 * HOUR_MS).toISOString(),
      current,
      forecast: forecasts,
      hourlyForecast,
      alerts,
      imminentChange: imminentChange(hourlyForecast, current.condition, now),
    };
    payload.summary = weatherSummary(payload);
    // 14-day temperature probability: days 9..13 reuse weatherForDay
    // directly (deterministic, seeded) purely as graph input — they are NOT
    // part of the visible extended-outlook cards.
    const probabilityDays = [...payload.forecast];
    for (let dayOffset = FORECAST_DAYS; dayOffset < EXTENDED_DAYS; dayOffset += 1) {
      const dayStart = todayStart + dayOffset * DAY_MS;
      const { profile } = weatherForDay(nation, dayStart, dayOffset);
      probabilityDays.push({
        date: profile.date,
        dayOffset,
        temperatureC: Math.round(profile.baseTemperature + 2.5),
      });
    }
    payload.temperatureProbability = temperatureProbability(probabilityDays);
    return payload;
  }

  // Gaussian probability distribution across 1°C temperature bins, centred on
  // the day's mean with the given spread (wider = less certain, later days).
  function probabilityDistribution(meanC, spreadC) {
    const bins = [];
    for (let temp = Math.round(meanC - 9); temp <= Math.round(meanC + 9); temp += 1) {
      bins.push({ tempC: temp, weight: Math.exp(-((temp - meanC) ** 2) / (2 * spreadC * spreadC)) });
    }
    const total = bins.reduce((sum, bin) => sum + bin.weight, 0);
    return bins.map((bin) => ({ tempC: bin.tempC, probabilityPct: Math.round((bin.weight / total) * 1000) / 10 }));
  }

  // HKO Extended Outlook style: per-day probability forecasts of maximum and
  // minimum temperature over the 14-day horizon — climatological mean, 85th
  // and 15th percentiles, and the full distribution across 1°C bins for the
  // colour-coded contour chart.
  function temperatureProbability(dailyDays) {
    const build = (kind) => dailyDays.map((day) => {
      const shift = kind === 'maximum' ? 1 : -3;
      const mean = day.temperatureC + shift;
      // Uncertainty grows with lead time: ±1.5°C near-term to ±5°C at day 14.
      const spread = 1.5 + day.dayOffset * 0.28;
      return {
        date: day.date,
        dayOffset: day.dayOffset,
        meanC: Math.round(mean * 10) / 10,
        percentile85C: Math.round((mean + spread) * 10) / 10,
        percentile15C: Math.round((mean - spread) * 10) / 10,
        distribution: probabilityDistribution(mean, spread),
      };
    });
    return { maximum: build('maximum'), minimum: build('minimum') };
  }

  // Imminent-change detector: if the current condition differs greatly from
  // the next hour's condition (big jump on the severity ladder) and that
  // change is imminent (within an hour) and high-confidence (a short lead
  // time means the forecast is nearly certain), surface it as a "from this to
  // that soon" arrow for the UI.
  function imminentChange(hourlyForecast, currentCondition, now) {
    if (!currentCondition || !hourlyForecast.length) return null;
    const currentMs = Math.floor(now / HOUR_MS) * HOUR_MS;
    const next = hourlyForecast.find((point) => Date.parse(point.timestamp) > currentMs);
    if (!next) return null;
    const leadMinutes = Math.round((Date.parse(next.timestamp) - now) / 60000);
    // Only flag changes arriving within an hour; anything further out is just
    // the ordinary hourly forecast, and only "huge" severity jumps count.
    if (leadMinutes > 60) return null;
    const rank = { sunny: 0, partlyCloudy: 1, cloudy: 2, rain: 3, thunderstorm: 4, blizzard: 4, heatwave: 4 };
    const jump = Math.abs((rank[next.condition] ?? 0) - (rank[currentCondition] ?? 0));
    if (jump < 2) return null;
    // High confidence: shorter lead time = more certainty.
    const confidencePct = Math.round(clamp(100 - leadMinutes * 0.6, 70, 100));
    if (confidencePct < 70) return null;
    return {
      fromCondition: currentCondition,
      toCondition: next.condition,
      fromLabel: currentCondition === 'rain'
        ? 'Rain'
        : LABELS[currentCondition] || currentCondition,
      toLabel: next.label,
      toIconCode: next.iconCode,
      leadMinutes,
      startingAt: next.timestamp,
      confidencePct,
    };
  }

  // HKO-style prose summary for one nation. Reads like the Observatory's
  // weather bulletins: current conditions, outlook through the next few
  // days, severe-event warnings, temperature ranges and wind/humidity notes.
  function weatherSummary(weather) {
    const { current, forecast, hourlyForecast, alerts } = weather;
    const parts = [];

    // Opening line: what it's doing right now, plus the immediate trend from
    // the hourly strip (next 6 hours).
    const nextHours = hourlyForecast.slice(1, 7);
    const trendLabels = [...new Set(nextHours.map((point) => point.label))];
    const imminent = weather.imminentChange;
    parts.push(
      `${current.period === 'night' ? 'Overnight' : 'At present'}, conditions over ${weather.nationName} are ${current.label.toLowerCase()}` +
        (imminent ? `, with ${imminent.toLabel.toLowerCase()} expected within the hour` : '') +
        `. In the next few hours, expect ${trendLabels.slice(0, 3).join(', ').toLowerCase()}.`,
    );

    // Second line: temperature and wind from the daily profile.
    const temps = forecast.map((day) => day.temperatureC);
    parts.push(
      `Temperatures will range from about ${Math.min(...temps)} to ${Math.max(...temps)} degrees. Winds will be ${current.windKph >= 40 ? 'fresh to strong' : current.windKph >= 20 ? 'moderate to fresh' : 'light'}, with humidity around ${current.humidityPct} per cent.`,
    );

    // Third line: severe events, phrased like HKO warnings.
    if (alerts.length) {
      const names = alerts.slice(0, 3).map((alert) => {
        const when = alert.dayOffset === 0 ? 'today' : `in ${alert.dayOffset} day${alert.dayOffset === 1 ? '' : 's'}`;
        return `${alert.label.toLowerCase()} (${alert.probabilityPct}% chance, ${when})`;
      });
      parts.push(`There is a risk of ${names.join(' and ')}.`);
    } else {
      parts.push('No significant severe weather is expected in the next few days.');
    }

    // Fourth line: the multi-day outlook, day-by-day from the daily forecast.
    const outlook = forecast.slice(0, 5).map((day, index) => {
      const when = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : new Date(`${day.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
      return `${when}: ${day.label.toLowerCase()}, ${day.temperatureC} degrees` +
        (day.rainChancePct != null ? `, ${day.rainChancePct}% chance of rain` : '');
    });
    parts.push(`Outlook: ${outlook.join('; ')}.`);

    return parts.join(' ');
  }

  return {
    FORECAST_DAYS, EXTENDED_DAYS, getNationWeather, weatherSummary, temperatureProbability,
    territoriesForNation, findTerritory, territoryCurrent, moonNightIcon, createAdvancedRandom,
  };
});
