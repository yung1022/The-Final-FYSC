var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node-built-in-modules:crypto
import libDefault from "crypto";
var require_crypto = __commonJS({
  "node-built-in-modules:crypto"(exports, module) {
    module.exports = libDefault;
  }
});

// ../lib/offline-growth.js
var require_offline_growth = __commonJS({
  "../lib/offline-growth.js"(exports, module) {
    var OFFLINE_GROWTH_DECAY_BASE = 0.9999;
    var OFFLINE_GROWTH_TIME_SCALE = 0.2;
    var DEFAULT_TOP_LIMIT = 50;
    function toFiniteNumber(value, fallback = 0) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    }
    __name(toFiniteNumber, "toFiniteNumber");
    function readSubscribers(entry) {
      const value = Number(
        entry?.subscribers ?? entry?.subscriberCount ?? entry?.subs ?? entry?.sub_count ?? entry?.subscriber_count ?? 0
      );
      const tempSub = Number(entry?.tempsub ?? 0);
      return (Number.isFinite(value) ? value : 0) + (Number.isFinite(tempSub) ? tempSub : 0);
    }
    __name(readSubscribers, "readSubscribers");
    function offlineGrowthAt(growth, offlineTimestamp, currentUnixTime2 = currentUnixTime2()) {
      const growthValue = Number(growth);
      const offlineAt = Number(offlineTimestamp);
      const now = Number(currentUnixTime2);
      if (!Number.isFinite(growthValue) || growthValue === 0) return 0;
      if (!Number.isFinite(offlineAt) || offlineAt <= 0) return 0;
      if (!Number.isFinite(now)) return 0;
      const elapsedSeconds = Math.max(0, now - offlineAt);
      return growthValue * (1 - OFFLINE_GROWTH_DECAY_BASE ** (OFFLINE_GROWTH_TIME_SCALE * elapsedSeconds));
    }
    __name(offlineGrowthAt, "offlineGrowthAt");
    function currentUnixTime() {
      return Math.floor(Date.now() / 1e3);
    }
    __name(currentUnixTime, "currentUnixTime");
    function offlineGrowth(growth, offlineTimestamp, currentUnixTimeValue = currentUnixTime()) {
      return offlineGrowthAt(growth, offlineTimestamp, currentUnixTimeValue);
    }
    __name(offlineGrowth, "offlineGrowth");
    function displayedSubscribers(entry, currentUnixTimeValue = currentUnixTime()) {
      const ytPendingGrowth = offlineGrowthAt(
        toFiniteNumber(entry?.ytgrowth, 0),
        toFiniteNumber(entry?.ytofflineduration, 0),
        currentUnixTimeValue
      );
      return readSubscribers(entry) + ytPendingGrowth + offlineGrowthAt(
        entry?.growth,
        entry?.offlineduration,
        currentUnixTimeValue
      );
    }
    __name(displayedSubscribers, "displayedSubscribers");
    function sortByDisplayedSubscribers(entries, currentUnixTimeValue = currentUnixTime()) {
      return [...entries].sort(
        (a, b) => displayedSubscribers(b, currentUnixTimeValue) - displayedSubscribers(a, currentUnixTimeValue)
      );
    }
    __name(sortByDisplayedSubscribers, "sortByDisplayedSubscribers");
    function topByDisplayedSubscribers(entries, limit = DEFAULT_TOP_LIMIT, currentUnixTimeValue = currentUnixTime()) {
      return sortByDisplayedSubscribers(entries, currentUnixTimeValue).slice(0, limit);
    }
    __name(topByDisplayedSubscribers, "topByDisplayedSubscribers");
    module.exports = {
      OFFLINE_GROWTH_DECAY_BASE,
      OFFLINE_GROWTH_TIME_SCALE,
      DEFAULT_TOP_LIMIT,
      readSubscribers,
      toFiniteNumber,
      offlineGrowthAt,
      offlineGrowth,
      displayedSubscribers,
      sortByDisplayedSubscribers,
      topByDisplayedSubscribers,
      currentUnixTime
    };
  }
});

// ../lib/nationality-weather.js
var require_nationality_weather = __commonJS({
  "../lib/nationality-weather.js"(exports, module) {
    (function(root, factory) {
      const api2 = factory();
      if (typeof module === "object" && module.exports) {
        module.exports = api2;
      } else {
        root.NationalityWeather = api2;
      }
    })(typeof globalThis !== "undefined" ? globalThis : exports, function() {
      "use strict";
      const DAY_MS = 24 * 60 * 60 * 1e3;
      const HOUR_MS = 60 * 60 * 1e3;
      const FORECAST_DAYS = 9;
      const EXTENDED_DAYS = 14;
      const FORECAST_HOURS = FORECAST_DAYS * 24;
      const LABELS = {
        sunny: "Sunny",
        partlyCloudy: "Sunny Periods",
        cloudy: "Cloudy",
        rain: "Rain",
        thunderstorm: "Thunderstorms",
        blizzard: "Blizzard",
        heatwave: "Hot"
      };
      function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
      }
      __name(clamp, "clamp");
      function hashString(value) {
        let hash = 2166136261;
        const text = String(value);
        for (let index = 0; index < text.length; index += 1) {
          hash ^= text.charCodeAt(index);
          hash = Math.imul(hash, 16777619) >>> 0;
        }
        return hash >>> 0;
      }
      __name(hashString, "hashString");
      function createRandom(seed) {
        let state = seed >>> 0 || 1831565813;
        return /* @__PURE__ */ __name(function random() {
          state ^= state << 13;
          state ^= state >>> 17;
          state ^= state << 5;
          return (state >>> 0) / 4294967296;
        }, "random");
      }
      __name(createRandom, "createRandom");
      const LUNAR_SYNODIC_DAYS = 29.530588853;
      const NEW_MOON_EPOCH_MS = Date.UTC(2e3, 0, 6, 18, 14);
      function moonNightIcon(timestamp) {
        const elapsedDays = ((timestamp ?? Date.now()) - NEW_MOON_EPOCH_MS) / DAY_MS;
        const phase = (elapsedDays / LUNAR_SYNODIC_DAYS % 1 + 1) % 1;
        return 70 + Math.min(5, Math.floor(phase * 6));
      }
      __name(moonNightIcon, "moonNightIcon");
      function iconFor(condition, rainIntensity, isNight, timestamp) {
        const rainCodes = isNight ? { light: 80, moderate: 81, heavy: 82 } : { light: 62, moderate: 63, heavy: 64 };
        const conditionCodes = isNight ? { sunny: moonNightIcon(timestamp), partlyCloudy: 77, cloudy: 76, snow: 83, thunderstorm: 65, blizzard: 83, heatwave: 92 } : { sunny: 50, partlyCloudy: 52, cloudy: 60, snow: 83, thunderstorm: 65, blizzard: 83, heatwave: 90 };
        const code = condition === "rain" ? rainCodes[rainIntensity] || rainCodes.light : conditionCodes[condition] || (isNight ? 77 : 60);
        return {
          code,
          url: `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${code}.png`
        };
      }
      __name(iconFor, "iconFor");
      function dateParts(timestamp) {
        const date = new Date(timestamp);
        const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 0);
        const dayOfYear = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - startOfYear) / DAY_MS);
        return { date, dayOfYear };
      }
      __name(dateParts, "dateParts");
      function smoothstep(t) {
        const x = clamp(t, 0, 1);
        return x * x * (3 - 2 * x);
      }
      __name(smoothstep, "smoothstep");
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
          floorTemperature: 29 + random() * 2
        };
      }
      __name(heatwaveWindow, "heatwaveWindow");
      function heatwaveAt(nationId, timestamp) {
        const weekMs = 7 * DAY_MS;
        const ramp = DAY_MS;
        const week = Math.floor(timestamp / weekMs);
        let intensity = 0;
        let window = null;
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
      __name(heatwaveAt, "heatwaveAt");
      function weatherForDay(nation, dayStart, dayOffset) {
        const nationId = String(nation.id || "default");
        const nationSeed = hashString(nationId);
        const climate = {
          name: "Temperate",
          base: 16 + (nationSeed % 7 - 3) * 0.55,
          amplitude: 6 + (nationSeed >>> 8) % 5 * 0.8,
          rain: 0.24 + (nationSeed >>> 12) % 8 * 0.01
        };
        const southernHemisphere = Boolean(nationSeed >>> 4 & 1);
        const { date, dayOfYear } = dateParts(dayStart + 12 * HOUR_MS);
        const seasonal = Math.cos(2 * Math.PI * (dayOfYear - 172) / 365) * (southernHemisphere ? -1 : 1);
        const random = createRandom(hashString(`${nationId}|daily:${date.toISOString().slice(0, 10)}`));
        let baseTemperature = climate.base + climate.amplitude * seasonal + (random() - 0.5) * 3;
        const humidity = Math.round(clamp(30 + random() * 65, 20, 98));
        const windKph = Math.round(5 + random() * 58);
        const moisture = clamp(climate.rain + (humidity - 50) / 100 * 0.35 + random() * 0.18 - 0.07, 0.02, 0.88);
        const thunderstormProbability = baseTemperature > 10 ? clamp((baseTemperature - 10) / 20 * (humidity / 100) * moisture * 1.6, 0, 0.3) : 0;
        const blizzardProbability = baseTemperature < 8 ? clamp((8 - baseTemperature) / 14 * (windKph / 65) * moisture * 1.6, 0, 0.12) : 0;
        const heatwaveForecastProbability = baseTemperature > 20 ? clamp((baseTemperature - 20) / 10 * (humidity / 100) * 0.35, 0, 0.15) : 0;
        const heatwave = heatwaveAt(nationId, dayStart + 12 * HOUR_MS);
        const heatwaveActive = heatwave.intensity >= 0.999;
        const rainChance = Math.round(clamp(moisture * 100, 0, 95));
        const thunderstormChance = Math.round(thunderstormProbability * 100);
        const blizzardChance = Math.round(blizzardProbability * 100);
        const roll = random();
        let condition;
        let rainIntensity = null;
        if (heatwaveActive) condition = "heatwave";
        else if (roll < blizzardProbability) condition = "blizzard";
        else if (roll < blizzardProbability + thunderstormProbability) condition = "thunderstorm";
        else if (roll < blizzardProbability + thunderstormProbability + moisture) condition = "rain";
        else if (humidity > 72) condition = "cloudy";
        else if (humidity > 55 || random() < 0.45) condition = "partlyCloudy";
        else condition = "sunny";
        if (heatwave.intensity > 0) {
          baseTemperature += heatwave.intensity * heatwave.window.peakBoost;
          if (heatwaveActive) baseTemperature = Math.max(baseTemperature, heatwave.window.floorTemperature);
        }
        if (condition === "blizzard") baseTemperature = Math.min(baseTemperature, -2 - random() * 3);
        if (condition === "rain") {
          const rainAmount = random() ** 2 * moisture * 35;
          rainIntensity = rainAmount >= 7 ? "heavy" : rainAmount >= 2 ? "moderate" : "light";
        }
        const label = condition === "rain" ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain` : LABELS[condition];
        const profile = {
          condition,
          label,
          rainIntensity,
          baseTemperature,
          windKph,
          humidityPct: humidity,
          rainChancePct: rainChance,
          rainProbabilityPct: rainChance,
          rainChanceSource: "Simulated weather forecast",
          eventChances: {
            thunderstorm: thunderstormChance,
            blizzard: blizzardChance,
            heatwave: heatwaveActive ? Math.max(55, 88 - dayOffset * 4) : Math.round(heatwaveForecastProbability * 100)
          },
          climate: climate.name,
          date: date.toISOString().slice(0, 10),
          dayOffset,
          confidencePct: Math.round(clamp(91 - dayOffset * 5.5, 42, 91))
        };
        return {
          profile,
          hourly: {
            moisture,
            humidity,
            windKph,
            baseTemperature,
            heatwaveActive
          }
        };
      }
      __name(weatherForDay, "weatherForDay");
      function blendAcrossDays(dailyProfiles, todayStart, timestamp, selector) {
        const dayIndex = clamp(Math.floor((timestamp - todayStart) / DAY_MS), 0, dailyProfiles.length - 1);
        const center = todayStart + dayIndex * DAY_MS + 12 * HOUR_MS;
        const frac = (timestamp - center) / DAY_MS;
        const otherIndex = frac < 0 ? dayIndex - 1 : dayIndex + 1;
        if (otherIndex < 0 || otherIndex >= dailyProfiles.length) return selector(dailyProfiles[dayIndex].hourly);
        const t = 0.5 * (1 - Math.cos(Math.PI * Math.abs(frac)));
        return selector(dailyProfiles[dayIndex].hourly) * (1 - t) + selector(dailyProfiles[otherIndex].hourly) * t;
      }
      __name(blendAcrossDays, "blendAcrossDays");
      function hourlyConditionsForDay(nationId, daily, dailyCondition) {
        const random = createRandom(hashString(`${nationId}|hourly:${daily.date}`));
        const wet = dailyCondition === "rain" || dailyCondition === "thunderstorm" || dailyCondition === "blizzard" || dailyCondition === "heatwave";
        const cloudinessAt = /* @__PURE__ */ __name((hour) => 0.35 + daily.humidity / 100 * 0.45 + Math.cos((hour - 15) / 24 * Math.PI * 2) * 0.22, "cloudinessAt");
        const severityRank = {
          sunny: 0,
          partlyCloudy: 1,
          cloudy: 2,
          rain: 3,
          thunderstorm: 4,
          blizzard: 4,
          heatwave: 4
        };
        const conditions = [];
        let current = null;
        let remaining = 0;
        for (let hour = 0; hour < 24; hour += 1) {
          if (remaining <= 0) {
            const cloudiness = clamp(cloudinessAt(hour) + (random() - 0.5) * 0.3, 0, 1);
            if (wet) {
              const breakRoll = random();
              current = breakRoll < 0.35 ? "partlyCloudy" : breakRoll < 0.7 ? "cloudy" : dailyCondition;
            } else {
              current = cloudiness < 0.4 ? "sunny" : cloudiness < 0.62 ? "partlyCloudy" : "cloudy";
            }
            const lengthRoll = random();
            const nightHour = hour < 6 || hour >= 20;
            remaining = 2 + Math.floor(lengthRoll * 3) + (nightHour ? 1 : 0);
          }
          conditions.push(current);
          remaining -= 1;
        }
        const wetDay = wet;
        return conditions.map((condition) => wetDay || severityRank[condition] <= 2 ? condition : "cloudy");
      }
      __name(hourlyConditionsForDay, "hourlyConditionsForDay");
      function rainIntensityForHour(nationId, daily, hour) {
        const random = createRandom(hashString(`${nationId}|hourly-rain:${daily.date}:${hour}`));
        const rainAmount = random() ** 2 * daily.moisture * 35;
        return rainAmount >= 7 ? "heavy" : rainAmount >= 2 ? "moderate" : "light";
      }
      __name(rainIntensityForHour, "rainIntensityForHour");
      function currentConditionForHour(nationId, forecastCondition, timestamp) {
        const date = new Date(timestamp);
        const random = createRandom(hashString(
          `${nationId}|current:${date.toISOString().slice(0, 13)}`
        ));
        const order = ["sunny", "partlyCloudy", "cloudy", "rain", "thunderstorm"];
        const index = Math.max(0, order.indexOf(forecastCondition));
        const roll = random();
        if (forecastCondition === "blizzard" || forecastCondition === "heatwave") return forecastCondition;
        const drift = roll < 0.72 ? 0 : roll < 0.86 ? -1 : 1;
        return order[clamp(index + drift, 0, order.length - 1)];
      }
      __name(currentConditionForHour, "currentConditionForHour");
      function currentTemperatureNoise(nationId, timestamp) {
        const date = new Date(timestamp);
        const random = createRandom(hashString(
          `${nationId}|current-temp:${date.toISOString().slice(0, 13)}`
        ));
        return (random() - 0.5) * 2.4;
      }
      __name(currentTemperatureNoise, "currentTemperatureNoise");
      function weatherAtHour(daily, timestamp) {
        const { baseTemperature, ...weather } = daily;
        const date = new Date(timestamp);
        const utcHour = date.getUTCHours();
        const isNight = utcHour < 6 || utcHour >= 18;
        const dailyCycle = Math.cos((utcHour - 15) / 24 * Math.PI * 2) * 3.2;
        const temperature = baseTemperature + dailyCycle;
        const icon = iconFor(weather.condition, weather.rainIntensity, isNight, timestamp);
        return {
          ...weather,
          iconCode: icon.code,
          iconUrl: icon.url,
          period: isNight ? "night" : "day",
          temperatureC: Math.round(temperature),
          date: date.toISOString().slice(0, 10)
        };
      }
      __name(weatherAtHour, "weatherAtHour");
      function territoriesForNation(nation) {
        const nationId = String(nation.id || "default");
        const seedText = `${nationId}|territories`;
        let hash = 2166136261;
        for (let index = 0; index < seedText.length; index += 1) {
          hash ^= seedText.charCodeAt(index);
          hash = Math.imul(hash, 16777619) >>> 0;
        }
        const random = createRandom(hash);
        const count = nationId === "default" ? 1 : 3 + Math.floor(random() * 3);
        const prefixes = ["North", "South", "East", "West", "Central", "Upper", "Lower", "Coastal", "Highland"];
        const suffixes = ["Reach", "March", "Vale", "Downs", "Basin", "Ridge", "Plains", "Shore"];
        const territories = [];
        for (let index = 0; index < count; index += 1) {
          territories.push({
            id: `${nationId}-t${index + 1}`,
            nationId,
            name: `${prefixes[Math.floor(random() * prefixes.length)]} ${suffixes[Math.floor(random() * suffixes.length)]}`,
            x: Math.round((0.14 + random() * 0.72) * 1e3) / 1e3,
            y: Math.round((0.14 + random() * 0.72) * 1e3) / 1e3,
            radius: Math.round((0.09 + random() * 0.07) * 1e3) / 1e3,
            temperatureOffsetC: Math.round((random() - 0.5) * 3.4 * 10) / 10,
            humidityOffsetPct: Math.floor((random() - 0.5) * 14),
            windOffsetKph: Math.round((random() - 0.5) * 8 * 10) / 10,
            cloudBias: Math.round((random() * 0.3 - 0.15) * 1e3) / 1e3
          });
        }
        return territories;
      }
      __name(territoriesForNation, "territoriesForNation");
      function findTerritory(nation, territoryId) {
        if (!territoryId) return null;
        return territoriesForNation(nation).find((territory) => territory.id === territoryId) || null;
      }
      __name(findTerritory, "findTerritory");
      function territoryCurrent(nation, territory, now = Date.now()) {
        const base = getNationWeather(nation, now);
        const anchor = base.hourlyForecast[0]?.condition || base.current.condition;
        const drifted = currentConditionForHour(`${nation.id}|${territory.id}`, anchor, now);
        const current = {
          ...base.current,
          condition: drifted,
          label: drifted === "rain" ? "Rain" : LABELS[drifted] || drifted,
          temperatureC: base.current.temperatureC + territory.temperatureOffsetC,
          humidityPct: clamp(base.current.humidityPct + territory.humidityOffsetPct, 5, 100),
          windKph: Math.max(0, base.current.windKph + territory.windOffsetKph),
          territoryId: territory.id,
          territoryName: territory.name
        };
        const utcHour = new Date(now).getUTCHours();
        const rainIntensity = drifted === "rain" ? rainIntensityForHour(String(nation.id || "default"), { moisture: 0.4, date: new Date(now).toISOString().slice(0, 10) }, utcHour) : null;
        current.rainIntensity = rainIntensity;
        if (drifted === "rain") {
          current.label = `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain`;
        }
        const icon = iconFor(drifted, rainIntensity, utcHour < 6 || utcHour >= 18, now);
        current.iconCode = icon.code;
        current.iconUrl = icon.url;
        return { weather: { ...base, current }, territory };
      }
      __name(territoryCurrent, "territoryCurrent");
      function getNationWeather(nation, now = Date.now()) {
        const nationId = String(nation.id || "default");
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
          forecasts.push({
            ...weatherAtHour(profile, dayStart + 15 * HOUR_MS),
            dayOffset,
            confidencePct: profile.confidencePct
          });
        }
        const currentDayOffset = Math.max(0, Math.floor((Math.floor(now / HOUR_MS) * HOUR_MS - todayStart) / DAY_MS));
        const hourlyForecast = [];
        const firstForecastHour = Math.floor(now / HOUR_MS) * HOUR_MS;
        const hourlyCount = FORECAST_HOURS - new Date(now).getUTCHours();
        for (let hourOffset = 0; hourOffset < hourlyCount; hourOffset += 1) {
          const timestamp = firstForecastHour + hourOffset * HOUR_MS;
          const date = new Date(timestamp);
          const dayOffset = Math.floor((timestamp - todayStart) / DAY_MS);
          const daily = dailyProfiles[clamp(dayOffset, 0, dailyProfiles.length - 1)];
          const hour = date.getUTCHours();
          const temperature = blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.baseTemperature) + Math.cos((hour - 15) / 24 * Math.PI * 2) * 3.2;
          const humidity = Math.round(blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.humidity));
          const windKph = Math.round(blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.windKph));
          const moisture = blendAcrossDays(dailyProfiles, todayStart, timestamp, (h) => h.moisture);
          const condition = hourlyConditionsByDay[clamp(dayOffset, 0, hourlyConditionsByDay.length - 1)][hour];
          const rainIntensity = condition === "rain" ? rainIntensityForHour(nationId, daily.hourly, hour) : null;
          const isNight = hour < 6 || hour >= 18;
          const icon = iconFor(condition, rainIntensity, isNight, timestamp);
          const label = condition === "rain" ? `${rainIntensity[0].toUpperCase()}${rainIntensity.slice(1)} rain` : LABELS[condition];
          hourlyForecast.push({
            timestamp: date.toISOString(),
            hourUTC: hour,
            dayOffset,
            temperatureC: Math.round(temperature),
            condition,
            label,
            iconCode: icon.code,
            iconUrl: icon.url,
            period: isNight ? "night" : "day",
            windKph,
            humidityPct: humidity,
            rainChancePct: Math.round(clamp(moisture * 100, 0, 95)),
            rainChanceSource: "Simulated weather forecast"
          });
        }
        const currentHourEntry = hourlyForecast[0];
        const currentCondition = currentConditionForHour(
          nationId,
          currentHourEntry ? currentHourEntry.condition : dailyProfiles[currentDayOffset].profile.condition,
          now
        );
        const currentUtcHour = new Date(now).getUTCHours();
        const currentRainIntensity = currentCondition === "rain" ? rainIntensityForHour(nationId, dailyProfiles[currentDayOffset].hourly, currentUtcHour) : null;
        const currentBase = weatherAtHour(dailyProfiles[currentDayOffset].profile, now);
        const currentIcon = iconFor(
          currentCondition,
          currentRainIntensity,
          currentUtcHour < 6 || currentUtcHour >= 18,
          now
        );
        const current = {
          ...currentBase,
          condition: currentCondition,
          rainIntensity: currentRainIntensity,
          label: currentCondition === "rain" ? `${currentRainIntensity[0].toUpperCase()}${currentRainIntensity.slice(1)} rain` : LABELS[currentCondition],
          iconCode: currentIcon.code,
          iconUrl: currentIcon.url,
          temperatureC: currentBase.temperatureC + Math.round(currentTemperatureNoise(nationId, now))
        };
        const alerts = [];
        for (const forecast of forecasts) {
          if (forecast.dayOffset > 2) continue;
          for (const [event, probability] of Object.entries(forecast.eventChances)) {
            if (probability < 10) continue;
            alerts.push({
              event,
              label: event === "blizzard" ? "Blizzard" : event === "heatwave" ? "Heatwave" : "Thunderstorm",
              probabilityPct: probability,
              date: forecast.date,
              dayOffset: forecast.dayOffset
            });
          }
        }
        alerts.sort((a, b) => a.dayOffset - b.dayOffset || b.probabilityPct - a.probabilityPct);
        const payload = {
          nationId,
          nationName: nation.name || "Default",
          generatedAt: new Date(now).toISOString(),
          validUntil: new Date((hourSlot + 1) * HOUR_MS).toISOString(),
          forecastValidUntil: new Date((forecastCycle + 1) * 6 * HOUR_MS).toISOString(),
          current,
          forecast: forecasts,
          hourlyForecast,
          alerts,
          imminentChange: imminentChange(hourlyForecast, current.condition, now)
        };
        payload.summary = weatherSummary(payload);
        const probabilityDays = [...payload.forecast];
        for (let dayOffset = FORECAST_DAYS; dayOffset < EXTENDED_DAYS; dayOffset += 1) {
          const dayStart = todayStart + dayOffset * DAY_MS;
          const { profile } = weatherForDay(nation, dayStart, dayOffset);
          probabilityDays.push({
            date: profile.date,
            dayOffset,
            temperatureC: Math.round(profile.baseTemperature + 2.5)
          });
        }
        payload.temperatureProbability = temperatureProbability(probabilityDays);
        return payload;
      }
      __name(getNationWeather, "getNationWeather");
      function probabilityDistribution(meanC, spreadC) {
        const bins = [];
        for (let temp = Math.round(meanC - 9); temp <= Math.round(meanC + 9); temp += 1) {
          bins.push({ tempC: temp, weight: Math.exp(-((temp - meanC) ** 2) / (2 * spreadC * spreadC)) });
        }
        const total = bins.reduce((sum, bin) => sum + bin.weight, 0);
        return bins.map((bin) => ({ tempC: bin.tempC, probabilityPct: Math.round(bin.weight / total * 1e3) / 10 }));
      }
      __name(probabilityDistribution, "probabilityDistribution");
      function temperatureProbability(dailyDays) {
        const build = /* @__PURE__ */ __name((kind) => dailyDays.map((day) => {
          const shift = kind === "maximum" ? 1 : -3;
          const mean = day.temperatureC + shift;
          const spread = 1.5 + day.dayOffset * 0.28;
          return {
            date: day.date,
            dayOffset: day.dayOffset,
            meanC: Math.round(mean * 10) / 10,
            percentile85C: Math.round((mean + spread) * 10) / 10,
            percentile15C: Math.round((mean - spread) * 10) / 10,
            distribution: probabilityDistribution(mean, spread)
          };
        }), "build");
        return { maximum: build("maximum"), minimum: build("minimum") };
      }
      __name(temperatureProbability, "temperatureProbability");
      function imminentChange(hourlyForecast, currentCondition, now) {
        if (!currentCondition || !hourlyForecast.length) return null;
        const currentMs = Math.floor(now / HOUR_MS) * HOUR_MS;
        const next = hourlyForecast.find((point) => Date.parse(point.timestamp) > currentMs);
        if (!next) return null;
        const leadMinutes = Math.round((Date.parse(next.timestamp) - now) / 6e4);
        if (leadMinutes > 60) return null;
        const rank = { sunny: 0, partlyCloudy: 1, cloudy: 2, rain: 3, thunderstorm: 4, blizzard: 4, heatwave: 4 };
        const jump = Math.abs((rank[next.condition] ?? 0) - (rank[currentCondition] ?? 0));
        if (jump < 2) return null;
        const confidencePct = Math.round(clamp(100 - leadMinutes * 0.6, 70, 100));
        if (confidencePct < 70) return null;
        return {
          fromCondition: currentCondition,
          toCondition: next.condition,
          fromLabel: currentCondition === "rain" ? "Rain" : LABELS[currentCondition] || currentCondition,
          toLabel: next.label,
          toIconCode: next.iconCode,
          leadMinutes,
          startingAt: next.timestamp,
          confidencePct
        };
      }
      __name(imminentChange, "imminentChange");
      function weatherSummary(weather) {
        const { current, forecast, hourlyForecast, alerts } = weather;
        const parts = [];
        const nextHours = hourlyForecast.slice(1, 7);
        const trendLabels = [...new Set(nextHours.map((point) => point.label))];
        const imminent = weather.imminentChange;
        parts.push(
          `${current.period === "night" ? "Overnight" : "At present"}, conditions over ${weather.nationName} are ${current.label.toLowerCase()}` + (imminent ? `, with ${imminent.toLabel.toLowerCase()} expected within the hour` : "") + `. In the next few hours, expect ${trendLabels.slice(0, 3).join(", ").toLowerCase()}.`
        );
        const temps = forecast.map((day) => day.temperatureC);
        parts.push(
          `Temperatures will range from about ${Math.min(...temps)} to ${Math.max(...temps)} degrees. Winds will be ${current.windKph >= 40 ? "fresh to strong" : current.windKph >= 20 ? "moderate to fresh" : "light"}, with humidity around ${current.humidityPct} per cent.`
        );
        if (alerts.length) {
          const names = alerts.slice(0, 3).map((alert) => {
            const when = alert.dayOffset === 0 ? "today" : `in ${alert.dayOffset} day${alert.dayOffset === 1 ? "" : "s"}`;
            return `${alert.label.toLowerCase()} (${alert.probabilityPct}% chance, ${when})`;
          });
          parts.push(`There is a risk of ${names.join(" and ")}.`);
        } else {
          parts.push("No significant severe weather is expected in the next few days.");
        }
        const outlook = forecast.slice(0, 5).map((day, index) => {
          const when = index === 0 ? "Today" : index === 1 ? "Tomorrow" : (/* @__PURE__ */ new Date(`${day.date}T12:00:00Z`)).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
          return `${when}: ${day.label.toLowerCase()}, ${day.temperatureC} degrees` + (day.rainChancePct != null ? `, ${day.rainChancePct}% chance of rain` : "");
        });
        parts.push(`Outlook: ${outlook.join("; ")}.`);
        return parts.join(" ");
      }
      __name(weatherSummary, "weatherSummary");
      return { FORECAST_DAYS, EXTENDED_DAYS, getNationWeather, weatherSummary, temperatureProbability, territoriesForNation, findTerritory, territoryCurrent, moonNightIcon };
    });
  }
});

// ../api/lib/discord-auth.js
var require_discord_auth = __commonJS({
  "../api/lib/discord-auth.js"(exports, module) {
    var crypto2 = require_crypto();
    var isHttpsLike = /* @__PURE__ */ __name((req) => Boolean(
      req?.headers?.["x-forwarded-proto"] === "https" || process.env.VERCEL || process.env.CF_PAGES || true
    ), "isHttpsLike");
    var FRONTEND_ORIGIN = /* @__PURE__ */ __name(() => String(process.env.FRONTEND_ORIGIN || "").replace(/\/$/, ""), "FRONTEND_ORIGIN");
    function base64UrlEncode(value) {
      return Buffer.from(value).toString("base64url");
    }
    __name(base64UrlEncode, "base64UrlEncode");
    function base64UrlDecode(value) {
      return Buffer.from(value, "base64url").toString("utf8");
    }
    __name(base64UrlDecode, "base64UrlDecode");
    function getSessionSecret() {
      return process.env.DISCORD_SESSION_SECRET || "dev-discord-session-secret";
    }
    __name(getSessionSecret, "getSessionSecret");
    function signValue(value) {
      return crypto2.createHmac("sha256", getSessionSecret()).update(value).digest("hex");
    }
    __name(signValue, "signValue");
    function signValueWithSecret(value, secret) {
      return crypto2.createHmac("sha256", secret || getSessionSecret()).update(value).digest("hex");
    }
    __name(signValueWithSecret, "signValueWithSecret");
    function serializeSession(session) {
      const payload = base64UrlEncode(JSON.stringify(session));
      const signature = signValue(payload);
      return `${payload}.${signature}`;
    }
    __name(serializeSession, "serializeSession");
    function deserializeSession(rawValue, secret) {
      if (!rawValue) return null;
      try {
        const [payload, signature] = String(rawValue).split(".");
        if (!payload || !signature) return null;
        const expected = signValueWithSecret(payload, secret);
        if (signature.length !== expected.length || !crypto2.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
        const decoded = base64UrlDecode(payload);
        const parsed = JSON.parse(decoded);
        if (!parsed || typeof parsed !== "object") return null;
        return parsed;
      } catch (error) {
        return null;
      }
    }
    __name(deserializeSession, "deserializeSession");
    function parseCookies(rawCookieHeader = "") {
      const cookies = {};
      const pairs = String(rawCookieHeader).split(";");
      for (const pair of pairs) {
        const index = pair.indexOf("=");
        if (index === -1) continue;
        const key = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        if (key) {
          try {
            cookies[key] = decodeURIComponent(value);
          } catch (error) {
            cookies[key] = value;
          }
        }
      }
      return cookies;
    }
    __name(parseCookies, "parseCookies");
    function setCookie(name, value, options = {}) {
      const secure = options.secure ?? isHttpsLike();
      const parts = [
        `${name}=${encodeURIComponent(value)}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax"
      ];
      if (secure) parts.push("Secure");
      if (options.maxAge != null) parts.push(`Max-Age=${options.maxAge}`);
      return parts.join("; ");
    }
    __name(setCookie, "setCookie");
    function getSessionFromRequest(req) {
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
      if (bearer) return deserializeSession(bearer[1], req.env?.DISCORD_SESSION_SECRET);
      const cookies = parseCookies(req.headers.cookie || "");
      const raw = cookies.discord_session;
      return deserializeSession(raw, req.env?.DISCORD_SESSION_SECRET);
    }
    __name(getSessionFromRequest, "getSessionFromRequest");
    function requireDiscordSession(req) {
      const session = getSessionFromRequest(req);
      if (!session || !session.discordUserId) {
        const error = new Error("Discord login required");
        error.statusCode = 401;
        throw error;
      }
      return session;
    }
    __name(requireDiscordSession, "requireDiscordSession");
    function setSessionCookie(session, secret, req) {
      const value = serializeSignedSession(session, secret);
      const secure = isHttpsLike(req);
      return setCookie("discord_session", value, { secure });
    }
    __name(setSessionCookie, "setSessionCookie");
    function serializeSignedSession(session, secret) {
      const payload = base64UrlEncode(JSON.stringify(session));
      return `${payload}.${signValueWithSecret(payload, secret)}`;
    }
    __name(serializeSignedSession, "serializeSignedSession");
    function getSessionExchangeToken(session, secret, expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1e3) {
      return serializeSignedSession({ ...session, exchangeExpiresAt: expiresAt }, secret);
    }
    __name(getSessionExchangeToken, "getSessionExchangeToken");
    function consumeSessionExchangeToken(token, secret) {
      const session = deserializeSession(token, secret);
      if (!session || !Number.isFinite(Number(session.exchangeExpiresAt)) || Date.now() > Number(session.exchangeExpiresAt)) return null;
      const { exchangeExpiresAt, ...userSession } = session;
      return userSession;
    }
    __name(consumeSessionExchangeToken, "consumeSessionExchangeToken");
    function setStateCookieForRequest(value, req) {
      return setCookie("discord_oauth_state", value, { secure: isHttpsLike(req) });
    }
    __name(setStateCookieForRequest, "setStateCookieForRequest");
    function setRedirectCookieForRequest(value, req) {
      return setCookie("discord_oauth_redirect", String(value || "connect"), {
        secure: isHttpsLike(req),
        maxAge: 60 * 5
      });
    }
    __name(setRedirectCookieForRequest, "setRedirectCookieForRequest");
    function setReturnToCookie(value, req) {
      const returnTo = String(value || "/connect/");
      const safeReturnTo = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/connect/";
      return setCookie("discord_oauth_return_to", safeReturnTo, { secure: isHttpsLike(req), maxAge: 60 * 5 });
    }
    __name(setReturnToCookie, "setReturnToCookie");
    function getReturnToFromRequest(req) {
      return parseCookies(req.headers.cookie || "").discord_oauth_return_to || "/connect/";
    }
    __name(getReturnToFromRequest, "getReturnToFromRequest");
    function setStateCookie(value, req) {
      return req ? setStateCookieForRequest(value, req) : setCookie("discord_oauth_state", value, { secure: isHttpsLike() });
    }
    __name(setStateCookie, "setStateCookie");
    function setRedirectCookie(value, req) {
      return req ? setRedirectCookieForRequest(value, req) : setCookie("discord_oauth_redirect", String(value || "connect"), { secure: isHttpsLike(), maxAge: 60 * 5 });
    }
    __name(setRedirectCookie, "setRedirectCookie");
    function getStateFromRequest(req) {
      const cookies = parseCookies(req.headers.cookie || "");
      return cookies.discord_oauth_state || null;
    }
    __name(getStateFromRequest, "getStateFromRequest");
    function getRedirectFromRequest(req) {
      const cookies = parseCookies(req.headers.cookie || "");
      return cookies.discord_oauth_redirect || null;
    }
    __name(getRedirectFromRequest, "getRedirectFromRequest");
    function clearRedirectCookie(req) {
      return clearCookie("discord_oauth_redirect", req);
    }
    __name(clearRedirectCookie, "clearRedirectCookie");
    function clearCookie(name, req) {
      return setCookie(name, "", { maxAge: 0, secure: req ? isHttpsLike(req) : isHttpsLike() });
    }
    __name(clearCookie, "clearCookie");
    function makeConnectId() {
      return crypto2.randomBytes(6).toString("hex").toUpperCase();
    }
    __name(makeConnectId, "makeConnectId");
    function formatConnectId(connectId) {
      const clean = String(connectId ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
      return clean.replace(/(.{4})(?=.)/g, "$1-");
    }
    __name(formatConnectId, "formatConnectId");
    function normalizeConnectId(connectId) {
      return String(connectId ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    }
    __name(normalizeConnectId, "normalizeConnectId");
    module.exports = {
      parseCookies,
      setCookie,
      clearCookie,
      getSessionFromRequest,
      requireDiscordSession,
      setSessionCookie,
      setStateCookie,
      setRedirectCookie,
      setReturnToCookie,
      getReturnToFromRequest,
      getStateFromRequest,
      getRedirectFromRequest,
      clearRedirectCookie,
      makeConnectId,
      formatConnectId,
      normalizeConnectId,
      serializeSession,
      deserializeSession,
      getSessionExchangeToken,
      consumeSessionExchangeToken,
      FRONTEND_ORIGIN
    };
  }
});

// ../lib/nationality-store.js
var require_nationality_store = __commonJS({
  "../lib/nationality-store.js"(exports, module) {
    var crypto2 = require_crypto();
    var STATE_PATH = "nationality-state";
    var DEFAULT_NATION_ID = "default";
    var CAS_ATTEMPTS = 6;
    function stateUrl() {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        throw new Error("FIREBASE_DB_URL is not configured");
      }
      return `${FIREBASE_URL}/${STATE_PATH}.json`;
    }
    __name(stateUrl, "stateUrl");
    function createDefaultNation() {
      return {
        id: DEFAULT_NATION_ID,
        name: "Default",
        ownerId: null,
        ownerName: null,
        createdAt: null
      };
    }
    __name(createDefaultNation, "createDefaultNation");
    function normalizeState(value) {
      const state = value && typeof value === "object" && !Array.isArray(value) ? value : {};
      if (!state.nations || typeof state.nations !== "object" || Array.isArray(state.nations)) state.nations = {};
      if (!state.memberships || typeof state.memberships !== "object" || Array.isArray(state.memberships)) state.memberships = {};
      if (!state.residences || typeof state.residences !== "object" || Array.isArray(state.residences)) state.residences = {};
      if (!state.requests || typeof state.requests !== "object" || Array.isArray(state.requests)) state.requests = {};
      state.nations[DEFAULT_NATION_ID] = {
        ...createDefaultNation(),
        ...state.nations[DEFAULT_NATION_ID],
        id: DEFAULT_NATION_ID,
        name: "Default",
        ownerId: null
      };
      return state;
    }
    __name(normalizeState, "normalizeState");
    async function readState() {
      const response = await fetch(stateUrl());
      if (!response.ok) {
        throw new Error(`Nationality state read failed with HTTP ${response.status}`);
      }
      return normalizeState(await response.json());
    }
    __name(readState, "readState");
    async function mutateState(mutator) {
      for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
        const readResponse = await fetch(stateUrl(), {
          headers: { "X-Firebase-ETag": "true" }
        });
        if (!readResponse.ok) {
          throw new Error(`Nationality state read failed with HTTP ${readResponse.status}`);
        }
        const etag = readResponse.headers.get("etag");
        if (!etag) throw new Error("Firebase did not return an ETag for nationality state");
        const state = normalizeState(await readResponse.json());
        const previousState = JSON.stringify(state);
        const result = mutator(state);
        if (result && typeof result.then === "function") {
          throw new Error("Nationality state mutations must be synchronous");
        }
        if (JSON.stringify(state) === previousState) return { state, result };
        const writeResponse = await fetch(stateUrl(), {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "if-match": etag
          },
          body: JSON.stringify(state)
        });
        if (writeResponse.status === 412) continue;
        if (!writeResponse.ok) {
          throw new Error(`Nationality state write failed with HTTP ${writeResponse.status}`);
        }
        return { state, result };
      }
      const error = new Error("Nationality state changed too often; please retry");
      error.statusCode = 409;
      throw error;
    }
    __name(mutateState, "mutateState");
    async function ensureDefaultMembership(userId) {
      const { state } = await mutateState((current) => {
        const membership = current.memberships[userId];
        if (!membership || !current.nations[membership]) {
          current.memberships[userId] = DEFAULT_NATION_ID;
        }
        const nationId = current.memberships[userId];
        if (nationId === DEFAULT_NATION_ID && !current.residences[userId]) {
          current.residences[userId] = {
            territoryId: `${DEFAULT_NATION_ID}-t1`,
            nationId: DEFAULT_NATION_ID,
            setAt: (/* @__PURE__ */ new Date()).toISOString(),
            automatic: true
          };
        }
      });
      return state.memberships[userId];
    }
    __name(ensureDefaultMembership, "ensureDefaultMembership");
    function createHttpError(statusCode, message) {
      const error = new Error(message);
      error.statusCode = statusCode;
      return error;
    }
    __name(createHttpError, "createHttpError");
    function getNationMemberCount(state, nationId) {
      return Object.values(state.memberships).filter((membership) => membership === nationId).length;
    }
    __name(getNationMemberCount, "getNationMemberCount");
    module.exports = {
      DEFAULT_NATION_ID,
      createHttpError,
      ensureDefaultMembership,
      getNationMemberCount,
      mutateState,
      readState
    };
  }
});

// ../api/leaderboard.js
var require_leaderboard = __commonJS({
  "../api/leaderboard.js"(exports, module) {
    var crypto2 = require_crypto();
    var { displayedSubscribers, sortByDisplayedSubscribers } = require_offline_growth();
    var { getNationWeather, territoriesForNation, moonNightIcon } = require_nationality_weather();
    var { getSessionFromRequest, requireDiscordSession } = require_discord_auth();
    var {
      DEFAULT_NATION_ID,
      createHttpError,
      ensureDefaultMembership,
      getNationMemberCount,
      mutateState,
      readState
    } = require_nationality_store();
    var FIREBASE_PATH = "leaderboard";
    var COUNTER_PATH = "counter";
    var TOP_LIMIT = 50;
    var WEATHER_SNAPSHOT_VERSION = 10;
    function databaseUrl(path) {
      const base = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!base) throw new Error("FIREBASE_DB_URL is not configured");
      return `${base}/${path}.json`;
    }
    __name(databaseUrl, "databaseUrl");
    function sortEntries(entries) {
      return sortByDisplayedSubscribers(entries);
    }
    __name(sortEntries, "sortEntries");
    function firebaseUrl(key = "") {
      const suffix = key ? `/${encodeURIComponent(key)}` : "";
      return databaseUrl(`${FIREBASE_PATH}${suffix}`);
    }
    __name(firebaseUrl, "firebaseUrl");
    function counterUrl(key = "") {
      const suffix = key ? `/${encodeURIComponent(key)}` : "";
      return databaseUrl(`${COUNTER_PATH}${suffix}`);
    }
    __name(counterUrl, "counterUrl");
    function weatherForecastUrl(nationId) {
      return databaseUrl(`nationality-weather/${encodeURIComponent(nationId)}`);
    }
    __name(weatherForecastUrl, "weatherForecastUrl");
    var WEATHER_COOLDOWN_BYPASS_PATH = "nationality-weather-cooldown-bypass";
    function cooldownBypassUrl() {
      return databaseUrl(WEATHER_COOLDOWN_BYPASS_PATH);
    }
    __name(cooldownBypassUrl, "cooldownBypassUrl");
    async function readCooldownBypass() {
      const response = await fetch(cooldownBypassUrl());
      if (!response.ok) return null;
      return response.json();
    }
    __name(readCooldownBypass, "readCooldownBypass");
    async function writeCooldownBypass(value) {
      const response = await fetch(cooldownBypassUrl(), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value)
      });
      if (!response.ok) throw new Error("Weather cooldown bypass write failed with HTTP " + response.status);
      return value;
    }
    __name(writeCooldownBypass, "writeCooldownBypass");
    function describeForecastChange(previous, next) {
      const previousByDate = new Map((previous && Array.isArray(previous.forecast) ? previous.forecast : []).map((day) => [day.date, day]));
      const forecastChanges = [];
      let temperatureDeltaSum = 0;
      let temperatureCompared = 0;
      for (const day of next.forecast) {
        const before = previousByDate.get(day.date);
        if (!before) {
          forecastChanges.push({ date: day.date, dayOffset: day.dayOffset, type: "new", condition: day.condition, temperatureC: day.temperatureC });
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
            type: "changed",
            condition: before.condition === day.condition ? day.condition : `${before.condition} \u2192 ${day.condition}`,
            previousTemperatureC: before.temperatureC,
            temperatureC: day.temperatureC,
            temperatureDeltaC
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
      const averageTemperatureDeltaC = temperatureCompared ? Math.round(temperatureDeltaSum / temperatureCompared * 10) / 10 : 0;
      const changed = forecastChanges.length > 0 || alertsAdded.length > 0 || alertsRemoved.length > 0 || hourlyConditionChanges > 0;
      return {
        changed,
        summary: changed ? `${forecastChanges.length} daily change(s), avg temp shift ${averageTemperatureDeltaC > 0 ? "+" : ""}${averageTemperatureDeltaC}\xB0C, ${hourlyConditionChanges} hourly condition change(s)` : "No changes since the previous forecast",
        averageTemperatureDeltaC,
        forecastChanges,
        alertsAdded,
        alertsRemoved,
        hourly: { conditionChanges: hourlyConditionChanges, maxTemperatureDeltaC: Math.round(hourlyMaxTemperatureDeltaC * 10) / 10 }
      };
    }
    __name(describeForecastChange, "describeForecastChange");
    async function readWeatherForecast(nationId) {
      const response = await fetch(weatherForecastUrl(nationId));
      if (!response.ok) throw new Error(`Weather forecast read failed with HTTP ${response.status}`);
      return response.json();
    }
    __name(readWeatherForecast, "readWeatherForecast");
    async function writeWeatherForecast(nationId, weather) {
      const snapshot = {
        nationId,
        nationName: weather.nationName,
        version: WEATHER_SNAPSHOT_VERSION,
        generatedAt: weather.generatedAt,
        validUntil: weather.forecastValidUntil,
        forecast: weather.forecast,
        hourlyForecast: weather.hourlyForecast,
        alerts: weather.alerts,
        current: weather.current,
        currentGeneratedAt: weather.generatedAt
      };
      const response = await fetch(weatherForecastUrl(nationId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshot)
      });
      if (!response.ok) throw new Error(`Weather forecast write failed with HTTP ${response.status}`);
      return snapshot;
    }
    __name(writeWeatherForecast, "writeWeatherForecast");
    async function weatherForNation(nation, now = Date.now()) {
      const generated = getNationWeather(nation, now);
      const snapshot = await readWeatherForecast(nation.id);
      const snapshotUsable = snapshot && snapshot.version === WEATHER_SNAPSHOT_VERSION && Date.parse(snapshot.validUntil) > now;
      if (snapshotUsable) {
        const bypass = await readCooldownBypass();
        if (bypass && bypass.active) {
          await writeCooldownBypass(null);
          return { ...generated, cooldownBypassed: true };
        }
        return {
          ...generated,
          currentGeneratedAt: snapshot.currentGeneratedAt || snapshot.generatedAt,
          forecastGeneratedAt: snapshot.generatedAt,
          forecastValidUntil: snapshot.validUntil,
          current: snapshot.current,
          forecast: snapshot.forecast,
          hourlyForecast: snapshot.hourlyForecast,
          alerts: snapshot.alerts
        };
      }
      return generated;
    }
    __name(weatherForNation, "weatherForNation");
    async function readCounter() {
      const response = await fetch(counterUrl());
      if (!response.ok) {
        throw new Error(`Counter read failed with HTTP ${response.status}`);
      }
      const data = await response.json();
      return {
        value: Number(data?.value) || 0,
        history: Array.isArray(data?.history) ? data.history : data?.history && typeof data.history === "object" ? Object.values(data.history) : []
      };
    }
    __name(readCounter, "readCounter");
    async function incrementCounter() {
      const response = await fetch(counterUrl("value"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ".sv": { increment: 1 } })
      });
      if (!response.ok) {
        throw new Error(`Counter increment failed with HTTP ${response.status}`);
      }
      const committedValue = Number(await response.json()) || 0;
      const point = { value: committedValue, timestamp: (/* @__PURE__ */ new Date()).toISOString() };
      const historyResponse = await fetch(counterUrl("history"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(point)
      });
      if (!historyResponse.ok) {
        throw new Error(`Counter history write failed with HTTP ${historyResponse.status}`);
      }
      const current = await readCounter();
      return { value: committedValue, history: current.history };
    }
    __name(incrementCounter, "incrementCounter");
    async function readEntries() {
      const response = await fetch(firebaseUrl());
      if (!response.ok) {
        throw new Error(`Database read failed with HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data) return [];
      return Array.isArray(data) ? data.filter(Boolean) : Object.values(data);
    }
    __name(readEntries, "readEntries");
    async function writeEntry(entry, key) {
      const response = await fetch(firebaseUrl(key), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry)
      });
      if (!response.ok) {
        throw new Error(`Database write failed with HTTP ${response.status}`);
      }
      return entry;
    }
    __name(writeEntry, "writeEntry");
    async function patchEntry(entry, key) {
      const response = await fetch(firebaseUrl(key), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry)
      });
      if (!response.ok) {
        throw new Error(`Database write failed with HTTP ${response.status}`);
      }
      return entry;
    }
    __name(patchEntry, "patchEntry");
    async function readEntry(userId) {
      const response = await fetch(firebaseUrl(userId));
      if (!response.ok) {
        throw new Error(`Database read failed with HTTP ${response.status}`);
      }
      const data = await response.json();
      return data && typeof data === "object" ? data : null;
    }
    __name(readEntry, "readEntry");
    async function addEntry(entry) {
      return writeEntry({ ...entry, id: entry.userId }, entry.userId);
    }
    __name(addEntry, "addEntry");
    function readBody(req) {
      if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
      return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (chunk) => {
          chunks.push(chunk);
        });
        req.on("end", () => {
          try {
            const text = Buffer.concat(chunks).toString("utf8");
            if (!text.trim()) {
              resolve({});
              return;
            }
            if (req.body && typeof req.body === "object") {
              resolve(req.body);
              return;
            }
            resolve(JSON.parse(text));
          } catch (error) {
            reject(new Error("Invalid JSON body"));
          }
        });
        req.on("error", reject);
      });
    }
    __name(readBody, "readBody");
    function sendJson(res, status, payload) {
      res.writeHead(status);
      res.end(JSON.stringify(payload));
    }
    __name(sendJson, "sendJson");
    function getNationForOwner(state, ownerId) {
      return Object.values(state.nations).find((nation) => nation?.ownerId === ownerId) || null;
    }
    __name(getNationForOwner, "getNationForOwner");
    function perturbForecast(weather, seed) {
      let hash = 2166136261;
      for (let i = 0; i < seed.length; i += 1) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      let state = hash >>> 0 || 1;
      const next = /* @__PURE__ */ __name(() => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 4294967296;
      }, "next");
      const ladder = ["sunny", "partlyCloudy", "cloudy", "rain"];
      for (const day of weather.forecast || []) {
        day.temperatureC += Math.round((next() - 0.5) * 1.6 * 10) / 10;
        if (next() < 0.33 && ["sunny", "partlyCloudy", "cloudy"].includes(day.condition)) {
          const drift = next() < 0.5 ? -1 : 1;
          const index = clampIndex(ladder.indexOf(day.condition) + drift, 0, ladder.length - 1);
          const from = day.condition;
          day.condition = ladder[index];
          day.label = day.condition === "rain" ? "Rain" : { sunny: "Sunny", partlyCloudy: "Sunny Periods", cloudy: "Cloudy" }[day.condition];
          const isNight = day.period === "night";
          day.iconCode = (isNight ? { sunny: moonNightIcon(Date.now()), partlyCloudy: 77, cloudy: 76, rain: 80 } : { sunny: 50, partlyCloudy: 52, cloudy: 60, rain: 62 })[day.condition];
          day.iconUrl = `https://www.hko.gov.hk/images/HKOWxIconOutline/pic${day.iconCode}.png`;
          day.rainChancePct = Math.max(0, Math.min(95, day.rainChancePct + (day.condition === "rain" ? 15 : -8)));
          day.perturbedFrom = from;
        }
        day.rainChancePct = Math.max(0, Math.min(95, day.rainChancePct + Math.round((next() - 0.5) * 8)));
      }
      for (const point of weather.hourlyForecast || []) {
        point.temperatureC += Math.round((next() - 0.5) * 1.2);
        point.rainChancePct = Math.max(0, Math.min(95, point.rainChancePct + Math.round((next() - 0.5) * 6)));
      }
      const current = weather.current;
      if (current) {
        current.temperatureC += Math.round((next() - 0.5) * 1.4);
      }
    }
    __name(perturbForecast, "perturbForecast");
    function clampIndex(value, min, max) {
      return Math.max(min, Math.min(max, value));
    }
    __name(clampIndex, "clampIndex");
    async function handleNationality(req, res) {
      if (req.method === "GET") {
        const session2 = getSessionFromRequest(req);
        const userId2 = session2?.discordUserId ? String(session2.discordUserId) : null;
        if (userId2) await ensureDefaultMembership(userId2);
        const state = await readState();
        const nations = Object.values(state.nations).map((nation) => ({
          id: nation.id,
          name: nation.name,
          ownerName: nation.ownerName || null,
          memberCount: getNationMemberCount(state, nation.id),
          isDefault: nation.id === DEFAULT_NATION_ID
        }));
        let account = null;
        if (userId2) {
          const membership = state.memberships[userId2] || DEFAULT_NATION_ID;
          const ownedNation = getNationForOwner(state, userId2);
          const entry = await readEntry(userId2);
          const subscriberCount = entry ? displayedSubscribers(entry) : 0;
          const pendingRequest = state.requests[userId2] || null;
          const ownerRequests = ownedNation ? Object.values(state.requests).filter((request) => request?.nationId === ownedNation.id) : [];
          account = {
            userId: userId2,
            username: session2.discordUsername || null,
            membership,
            residence: state.residences?.[userId2] || null,
            ownedNationId: ownedNation?.id || null,
            subscriberCount,
            canCreate: subscriberCount > 1e6 && membership === DEFAULT_NATION_ID && !ownedNation,
            pendingRequest,
            ownerRequests
          };
        }
        sendJson(res, 200, { nations, account });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      let session;
      let body;
      try {
        session = requireDiscordSession(req);
        body = req.body && typeof req.body === "object" ? req.body : await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw createHttpError(400, "Invalid JSON body");
        }
      } catch (error) {
        sendJson(res, error.statusCode || 400, { error: error.message || "Invalid request" });
        return;
      }
      const userId = String(session.discordUserId);
      const username = String(session.discordUsername || "Discord user");
      try {
        await ensureDefaultMembership(userId);
        if (body.action === "create") {
          const name = String(body.name || "").trim().replace(/\s+/g, " ");
          if (name.length < 2 || name.length > 32 || /[\u0000-\u001f]/.test(name)) {
            throw createHttpError(400, "Nationality name must be 2 to 32 characters");
          }
          const entry = await readEntry(userId);
          const subscriberCount = entry ? displayedSubscribers(entry) : 0;
          if (subscriberCount <= 1e6) {
            throw createHttpError(403, "You need more than 1,000,000 displayed subscribers to create a nationality");
          }
          const { result } = await mutateState((state) => {
            const membership = state.memberships[userId] || DEFAULT_NATION_ID;
            if (membership !== DEFAULT_NATION_ID || getNationForOwner(state, userId)) {
              throw createHttpError(409, "You already belong to or own a nationality");
            }
            const duplicate = Object.values(state.nations).some((nation) => nation.name.toLowerCase() === name.toLowerCase());
            if (duplicate) throw createHttpError(409, "That nationality name is already in use");
            const id = `nation_${crypto2.randomBytes(8).toString("hex")}`;
            state.nations[id] = {
              id,
              name,
              ownerId: userId,
              ownerName: username,
              createdAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            state.memberships[userId] = id;
            delete state.requests[userId];
            return state.nations[id];
          });
          sendJson(res, 201, { nation: result });
          return;
        }
        if (body.action === "request") {
          const nationId = String(body.nationId || "");
          const { result } = await mutateState((state) => {
            const nation = state.nations[nationId];
            if (!nation || nationId === DEFAULT_NATION_ID) throw createHttpError(404, "Nationality not found");
            if (state.memberships[userId] === nationId) throw createHttpError(409, "You already belong to this nationality");
            if (getNationForOwner(state, userId)) throw createHttpError(409, "A nationality owner cannot request membership in another nationality");
            if (state.requests[userId]) throw createHttpError(409, "You already have a pending nationality request");
            const request = {
              userId,
              username,
              nationId,
              requestedAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            state.requests[userId] = request;
            return request;
          });
          sendJson(res, 201, { request: result });
          return;
        }
        if (body.action === "approve" || body.action === "reject") {
          const requesterId = String(body.userId || "");
          if (!requesterId) throw createHttpError(400, "Requesting user ID is required");
          const { result } = await mutateState((state) => {
            const nation = getNationForOwner(state, userId);
            if (!nation) throw createHttpError(403, "Only a nationality owner can review requests");
            const request = state.requests[requesterId];
            if (!request || request.nationId !== nation.id) throw createHttpError(404, "Pending request not found");
            if (body.action === "approve") {
              if (getNationForOwner(state, requesterId)) {
                throw createHttpError(409, "A nationality owner cannot join another nationality");
              }
              state.memberships[requesterId] = nation.id;
              delete state.residences[requesterId];
            }
            delete state.requests[requesterId];
            return { userId: requesterId, nationId: nation.id, action: body.action };
          });
          sendJson(res, 200, result);
          return;
        }
        if (body.action === "leave") {
          const { result } = await mutateState((state) => {
            const membership = state.memberships[userId] || DEFAULT_NATION_ID;
            if (membership === DEFAULT_NATION_ID) throw createHttpError(409, "You are already in the default nationality");
            if (getNationForOwner(state, userId)) throw createHttpError(409, "Nationality owners cannot leave their own nationality");
            state.memberships[userId] = DEFAULT_NATION_ID;
            delete state.requests[userId];
            state.residences[userId] = {
              territoryId: `${DEFAULT_NATION_ID}-t1`,
              nationId: DEFAULT_NATION_ID,
              setAt: (/* @__PURE__ */ new Date()).toISOString(),
              automatic: true
            };
            return { membership: DEFAULT_NATION_ID };
          });
          sendJson(res, 200, result);
          return;
        }
        if (body.action === "cancel-request") {
          await mutateState((state) => {
            if (!state.requests[userId]) throw createHttpError(404, "Pending request not found");
            delete state.requests[userId];
          });
          sendJson(res, 200, { cancelled: true });
          return;
        }
        if (body.action === "set-residence" || body.action === "move-residence") {
          const territoryId = String(body.territoryId || "");
          const { result } = await mutateState((state) => {
            const nationId = state.memberships[userId] || DEFAULT_NATION_ID;
            const nation = state.nations[nationId] || state.nations[DEFAULT_NATION_ID];
            const territory = territoriesForNation(nation).find((item) => item.id === territoryId);
            if (!territory || territory.nationId !== nationId) {
              throw createHttpError(403, "You can only live in an area owned by your nationality. Join that nation first.");
            }
            state.residences[userId] = {
              territoryId,
              nationId,
              setAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            return state.residences[userId];
          });
          sendJson(res, 200, { residence: result });
          return;
        }
        throw createHttpError(400, "Unknown nationality action");
      } catch (error) {
        sendJson(res, error.statusCode || 400, { error: error.message || "Nationality request failed" });
      }
    }
    __name(handleNationality, "handleNationality");
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      const url = new URL(req.url, "https://example.com");
      if (url.pathname === "/api/leaderboard/nationality") {
        try {
          await handleNationality(req, res);
        } catch (error) {
          sendJson(res, error.statusCode || 502, { error: error.message || "Nationality service unavailable" });
        }
        return;
      }
      if (url.pathname === "/api/leaderboard/weather/cooldown") {
        if (req.method === "POST") {
          try {
            const bypass = await writeCooldownBypass({ active: true, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
            sendJson(res, 200, {
              cooldownBypassArmed: true,
              note: "The next weather read will ignore the forecast cooldown once, then this bypass is consumed.",
              bypass
            });
          } catch (error) {
            sendJson(res, 502, { error: error.message || "Cooldown bypass unavailable" });
          }
          return;
        }
        if (req.method === "GET") {
          try {
            const bypass = await readCooldownBypass();
            sendJson(res, 200, { cooldownBypassArmed: Boolean(bypass && bypass.active), bypass });
          } catch (error) {
            sendJson(res, 502, { error: error.message || "Cooldown bypass unavailable" });
          }
          return;
        }
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      if (url.pathname === "/api/leaderboard/weather") {
        if (req.method !== "GET") {
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        try {
          if (url.searchParams.get("refresh") === "forecast" || url.searchParams.get("refresh") === "current") {
            const mode = url.searchParams.get("refresh");
            const state2 = await readState();
            const refreshedAt = Date.now();
            const nations = Object.values(state2.nations);
            const results = await Promise.all(nations.map(async (nation) => {
              let previous = null;
              try {
                previous = await readWeatherForecast(nation.id);
              } catch (previousError) {
                previous = null;
              }
              const weather = getNationWeather(nation, refreshedAt);
              const cycle = Math.floor(refreshedAt / (6 * 3600 * 1e3));
              perturbForecast(weather, `${nation.id}|cycle:${cycle}`);
              await writeWeatherForecast(nation.id, weather);
              return {
                nationId: nation.id,
                nationName: nation.name,
                mode,
                previousGeneratedAt: previous ? previous.generatedAt : null,
                currentConditionChanged: Boolean(previous && previous.current && previous.current.condition !== weather.current.condition),
                currentCondition: weather.current.condition,
                ...describeForecastChange(previous, weather)
              };
            }));
            sendJson(res, 200, {
              refreshed: nations.length,
              mode,
              refreshedAt: new Date(refreshedAt).toISOString(),
              nations: results
            });
            return;
          }
          const state = await readState();
          const userId = url.searchParams.get("userId");
          const requestedNationId = url.searchParams.get("nationId");
          const nationDirectory = Object.values(state.nations).map((nation) => ({ id: nation.id, name: nation.name }));
          if (userId) {
            const nationId = state.memberships[userId] || DEFAULT_NATION_ID;
            const nation = state.nations[nationId] || state.nations[DEFAULT_NATION_ID];
            sendJson(res, 200, {
              userId,
              nation: { id: nation.id, name: nation.name },
              weather: await weatherForNation(nation),
              nations: nationDirectory
            });
            return;
          }
          if (requestedNationId) {
            const nation = state.nations[requestedNationId];
            if (!nation) {
              sendJson(res, 404, { error: "Nationality not found" });
              return;
            }
            sendJson(res, 200, {
              nation: { id: nation.id, name: nation.name },
              weather: await weatherForNation(nation),
              nations: nationDirectory
            });
            return;
          }
          sendJson(res, 200, {
            nations: Object.values(state.nations).map((nation) => ({
              id: nation.id,
              name: nation.name
            }))
          });
        } catch (error) {
          sendJson(res, 502, { error: error.message || "Weather service unavailable" });
        }
        return;
      }
      const isTop50 = url.pathname.endsWith("/top50") || url.pathname === "/api/leaderboard/top50";
      const pathParts = url.pathname.split("/").filter(Boolean);
      const pathUserId = pathParts[0] === "api" && pathParts[1] === "leaderboard" && pathParts[2] !== "top50" ? pathParts[2] : null;
      const isCounter = url.pathname.endsWith("/counter") || url.pathname === "/api/leaderboard/counter";
      if (req.method === "GET" && isCounter) {
        try {
          res.writeHead(200);
          res.end(JSON.stringify(await readCounter()));
        } catch (error) {
          res.writeHead(502);
          res.end(JSON.stringify({ error: error.message || "Counter unavailable" }));
        }
        return;
      }
      if (req.method === "GET") {
        try {
          const data = sortEntries(await readEntries());
          let payload = isTop50 ? data.slice(0, TOP_LIMIT) : data;
          if (pathUserId) {
            const entry = await readEntry(pathUserId);
            if (!entry) {
              res.writeHead(404);
              res.end(JSON.stringify({ error: "Leaderboard user not found" }));
              return;
            }
            payload = entry;
          }
          res.writeHead(200);
          res.end(JSON.stringify(payload));
        } catch (error) {
          res.writeHead(502);
          res.end(JSON.stringify({ error: error.message || "Database unavailable" }));
        }
        return;
      }
      if (req.method === "POST" || req.method === "PUT") {
        try {
          const body = await readBody(req);
          const userId = pathUserId || body.userId;
          const updating = req.method === "PUT" && Boolean(pathUserId);
          if (req.method === "POST" && pathUserId) {
            const counter = await incrementCounter();
            res.writeHead(200);
            res.end(JSON.stringify({ message: "Media counter incremented", counter }));
            return;
          }
          if (req.method === "PUT" && !pathUserId) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "PUT updates require /api/leaderboard/:userId" }));
            return;
          }
          if (!userId) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "userId is required" }));
            return;
          }
          if (typeof userId !== "string" || body.guildId != null && typeof body.guildId !== "string") {
            res.writeHead(400);
            res.end(JSON.stringify({
              error: "userId and guildId must be JSON strings. Put Discord IDs in double quotes to prevent rounding."
            }));
            return;
          }
          const name = body.name || body.displayName || body.username || "Unknown";
          const image = body.image || body.imageUrl || body.avatarUrl || null;
          const subscribers = Number(body.subscribers ?? body.subscriberCount ?? body.subs ?? 0);
          const offlineDuration = Number(body.offlineduration ?? 0);
          if (!Number.isFinite(subscribers) || !Number.isFinite(offlineDuration) || offlineDuration < 0) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "Invalid subscribers or offlineduration value" }));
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
            userId
          };
          if (updating) {
            const existing = await readEntry(userId);
            const updatedEntry = {
              ...existing,
              ...entryData,
              tempsub: body.tempsub != null ? Number(body.tempsub) : Number(existing?.tempsub ?? 0),
              ytgrowth: body.ytgrowth != null ? Number(body.ytgrowth) : Number(existing?.ytgrowth ?? 0),
              ytofflineduration: body.ytofflineduration != null ? Number(body.ytofflineduration) : Number(existing?.ytofflineduration ?? 0),
              id: userId,
              updatedAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            await patchEntry(updatedEntry, userId);
            res.writeHead(200);
            res.end(JSON.stringify({ message: "Leaderboard entry updated", entry: updatedEntry }));
            return;
          }
          const entry = {
            id: userId,
            createdAt: (/* @__PURE__ */ new Date()).toISOString(),
            ...entryData
          };
          await addEntry(entry);
          await ensureDefaultMembership(userId);
          res.writeHead(200);
          res.end(JSON.stringify({ message: "Leaderboard entry added", entry }));
        } catch (error) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: error.message || "Bad request" }));
        }
        return;
      }
      res.writeHead(405);
      res.end(JSON.stringify({ error: "Method not allowed" }));
    }, "handler");
  }
});

// ../api/connect/[connectId].js
var require_connectId = __commonJS({
  "../api/connect/[connectId].js"(exports, module) {
    var { normalizeConnectId } = require_discord_auth();
    var { ensureDefaultMembership } = require_nationality_store();
    function firebaseUrl(path = "") {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        throw new Error("FIREBASE_DB_URL is not configured");
      }
      const cleanPath = String(path || "").replace(/^\/+/, "");
      return `${FIREBASE_URL}/${cleanPath}.json`;
    }
    __name(firebaseUrl, "firebaseUrl");
    function sanitizeString(value) {
      if (value == null) return null;
      const text = String(value).trim();
      return text || null;
    }
    __name(sanitizeString, "sanitizeString");
    function isExpiredRecord(record) {
      if (!record || typeof record !== "object") return false;
      if (!record.expiresAt) return false;
      const expiresAt = Date.parse(record.expiresAt);
      if (Number.isNaN(expiresAt)) return false;
      return Date.now() > expiresAt;
    }
    __name(isExpiredRecord, "isExpiredRecord");
    async function readFirebaseRecord(path) {
      try {
        const response = await fetch(firebaseUrl(path));
        if (!response.ok) return {};
        const text = await response.text();
        if (!text.trim()) return {};
        const data = JSON.parse(text);
        return data && typeof data === "object" ? data : {};
      } catch (error) {
        return {};
      }
    }
    __name(readFirebaseRecord, "readFirebaseRecord");
    async function writeFirebaseRecord(path, value) {
      const response = await fetch(firebaseUrl(path), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text || `Firebase write failed with HTTP ${response.status}`);
      }
      return value;
    }
    __name(writeFirebaseRecord, "writeFirebaseRecord");
    async function deleteFirebaseRecord(path) {
      return writeFirebaseRecord(path, null);
    }
    __name(deleteFirebaseRecord, "deleteFirebaseRecord");
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      const url = new URL(req.url, "https://example.com");
      const pathParts = url.pathname.split("/").filter(Boolean);
      const connectId = pathParts.length >= 2 && pathParts[0] === "api" && pathParts[1] === "connect" ? sanitizeString(normalizeConnectId(pathParts[2])) : null;
      if (!connectId) {
        res.writeHead(400);
        res.end(JSON.stringify({
          error: "connectId is required. Example: /api/connect/ABC123?channel=UC1234567890"
        }));
        return;
      }
      const firebasePath = `youtube-connections/${encodeURIComponent(connectId)}`;
      if (req.method === "GET") {
        try {
          const existing = await readFirebaseRecord(firebasePath);
          if (!existing || Object.keys(existing).length === 0) {
            res.writeHead(404);
            res.end(JSON.stringify({ error: "connectId not found" }));
            return;
          }
          if (isExpiredRecord(existing)) {
            await deleteFirebaseRecord(firebasePath);
            res.writeHead(410);
            res.end(JSON.stringify({
              error: "connectId expired",
              connectId,
              expiredAt: existing.expiresAt
            }));
            return;
          }
          const channel = sanitizeString(
            url.searchParams.get("channel") ?? url.searchParams.get("youtubeChannelId") ?? url.searchParams.get("channelId")
          );
          if (channel) {
            const userId = sanitizeString(existing.discordUserId);
            if (!userId) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: "discordUserId is required on the connection record" }));
              return;
            }
            const userPath = `leaderboard/${encodeURIComponent(userId)}`;
            const userRecord = await readFirebaseRecord(userPath);
            const updatedUserRecord = {
              ...userRecord && typeof userRecord === "object" ? userRecord : {},
              userId,
              ytid: channel,
              updatedAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            await writeFirebaseRecord(userPath, updatedUserRecord);
            await ensureDefaultMembership(userId);
            await deleteFirebaseRecord(firebasePath);
            res.writeHead(200);
            res.end(JSON.stringify({
              message: "YouTube channel connected",
              connectId,
              discordUserId: userId,
              ytid: channel,
              command: `!connect ${connectId}`
            }));
            return;
          }
          res.writeHead(200);
          res.end(JSON.stringify(existing));
          return;
        } catch (error) {
          res.writeHead(502);
          res.end(JSON.stringify({ error: error.message || "Connection lookup failed" }));
          return;
        }
      }
      if (req.method === "DELETE") {
        try {
          const existing = await readFirebaseRecord(firebasePath);
          if (existing && existing.discordUserId) {
            const userPath = `leaderboard/${encodeURIComponent(existing.discordUserId)}`;
            const userRecord = await readFirebaseRecord(userPath);
            if (userRecord && typeof userRecord === "object") {
              const nextUserRecord = { ...userRecord };
              delete nextUserRecord.ytid;
              await writeFirebaseRecord(userPath, nextUserRecord);
            }
          }
          await deleteFirebaseRecord(firebasePath);
          res.writeHead(200);
          res.end(JSON.stringify({ message: "Connection removed", connectId }));
          return;
        } catch (error) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: error.message || "Delete failed" }));
          return;
        }
      }
      if (req.method === "POST" || req.method === "PUT") {
        try {
          const body = req.body && typeof req.body === "object" ? req.body : {};
          const existing = await readFirebaseRecord(firebasePath);
          if (!existing || Object.keys(existing).length === 0) {
            res.writeHead(404);
            res.end(JSON.stringify({ error: "connectId not found" }));
            return;
          }
          if (isExpiredRecord(existing)) {
            await deleteFirebaseRecord(firebasePath);
            res.writeHead(410);
            res.end(JSON.stringify({
              error: "connectId expired",
              connectId,
              expiredAt: existing.expiresAt
            }));
            return;
          }
          const channel = sanitizeString(
            body.channel ?? body.youtubeChannelId ?? body.channelId ?? url.searchParams.get("channel") ?? url.searchParams.get("youtubeChannelId") ?? url.searchParams.get("channelId")
          );
          if (!channel) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "channel is required. Use ?channel=YOUTUBE_CHANNEL_ID or body.channel" }));
            return;
          }
          const userId = sanitizeString(existing.discordUserId || body.discordUserId || url.searchParams.get("discordUserId"));
          if (!userId) {
            res.writeHead(400);
            res.end(JSON.stringify({ error: "discordUserId is required on the connection record" }));
            return;
          }
          const userPath = `leaderboard/${encodeURIComponent(userId)}`;
          const userRecord = await readFirebaseRecord(userPath);
          const updatedUserRecord = {
            ...userRecord && typeof userRecord === "object" ? userRecord : {},
            userId,
            ytid: channel,
            updatedAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          await writeFirebaseRecord(userPath, updatedUserRecord);
          await ensureDefaultMembership(userId);
          await deleteFirebaseRecord(firebasePath);
          res.writeHead(200);
          res.end(JSON.stringify({
            message: "YouTube channel connected",
            connectId,
            discordUserId: userId,
            command: `!connect ${connectId}`
          }));
          return;
        } catch (error) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: error.message || "Bad request" }));
          return;
        }
      }
      res.writeHead(405);
      res.end(JSON.stringify({ error: "Method not allowed" }));
    }, "handler");
  }
});

// ../api/connect/generate.js
var require_generate = __commonJS({
  "../api/connect/generate.js"(exports, module) {
    var { requireDiscordSession, makeConnectId, formatConnectId, normalizeConnectId } = require_discord_auth();
    var CONNECT_TTL_MS = 10 * 60 * 1e3;
    function firebaseUrl(path = "") {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        throw new Error("FIREBASE_DB_URL is not configured");
      }
      const cleanPath = String(path || "").replace(/^\/+/, "");
      return `${FIREBASE_URL}/${cleanPath}.json`;
    }
    __name(firebaseUrl, "firebaseUrl");
    async function writeFirebaseRecord(path, value) {
      const response = await fetch(firebaseUrl(path), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text || `Firebase write failed with HTTP ${response.status}`);
      }
      return value;
    }
    __name(writeFirebaseRecord, "writeFirebaseRecord");
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      try {
        const session = requireDiscordSession(req);
        const connectId = makeConnectId();
        const displayId = formatConnectId(connectId);
        const firebasePath = `youtube-connections/${encodeURIComponent(connectId)}`;
        const now = /* @__PURE__ */ new Date();
        const expiresAt = new Date(now.getTime() + CONNECT_TTL_MS).toISOString();
        const record = {
          connectId,
          discordUserId: session.discordUserId,
          discordUsername: session.discordUsername || null,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          expiresAt
        };
        await writeFirebaseRecord(firebasePath, record);
        res.writeHead(200);
        res.end(JSON.stringify({
          message: "Connect code generated",
          connectId,
          connectCode: displayId,
          discordUserId: session.discordUserId,
          command: `!connect ${displayId}`,
          apiUrl: `/api/connect/${connectId}?channel=YOUTUBE_CHANNEL_ID`,
          expiresAt,
          expiresInMinutes: 10
        }));
      } catch (error) {
        res.writeHead(error.statusCode || 400);
        res.end(JSON.stringify({ error: error.message || "Failed to generate connect code" }));
      }
    }, "handler");
  }
});

// ../api/discord/login.js
var require_login = __commonJS({
  "../api/discord/login.js"(exports, module) {
    var crypto2 = require_crypto();
    var { setStateCookie, setRedirectCookie, setReturnToCookie, FRONTEND_ORIGIN } = require_discord_auth();
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405);
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      const clientId = process.env.DISCORD_CLIENT_ID;
      const redirectUri = process.env.DISCORD_REDIRECT_URI;
      const authRedirect = String(req.query?.authredirect || "connect");
      const frontendOrigin = FRONTEND_ORIGIN();
      if (!clientId || !redirectUri) {
        res.writeHead(500);
        res.end(JSON.stringify({
          error: "Missing DISCORD_CLIENT_ID or DISCORD_REDIRECT_URI environment variables"
        }));
        return;
      }
      const state = typeof crypto2.randomUUID === "function" ? crypto2.randomUUID() : require_crypto().randomBytes(16).toString("hex");
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "identify",
        state
      });
      const redirectCookie = setRedirectCookie(authRedirect, req);
      const stateCookie = setStateCookie(state, req);
      const returnToCookie = frontendOrigin ? setReturnToCookie(req.query?.returnTo || "/connect/", req) : null;
      res.writeHead(302, {
        Location: `https://discord.com/api/oauth2/authorize?${params.toString()}`,
        "Set-Cookie": [stateCookie, redirectCookie, ...returnToCookie ? [returnToCookie] : []]
      });
      res.end();
    }, "handler");
  }
});

// ../api/discord/callback.js
var require_callback = __commonJS({
  "../api/discord/callback.js"(exports, module) {
    var {
      clearCookie,
      clearRedirectCookie,
      getSessionExchangeToken,
      getRedirectFromRequest,
      getReturnToFromRequest,
      getStateFromRequest,
      setSessionCookie,
      FRONTEND_ORIGIN
    } = require_discord_auth();
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Content-Type", "application/json");
      if (req.method !== "GET") {
        res.writeHead(405);
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      const url = new URL(req.url, "https://example.com");
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const savedState = getStateFromRequest(req);
      const redirectTarget = getRedirectFromRequest(req) || "connect";
      if (!code || !state || !savedState || state !== savedState) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "Invalid OAuth callback state" }));
        return;
      }
      const clientId = process.env.DISCORD_CLIENT_ID;
      const clientSecret = process.env.DISCORD_CLIENT_SECRET;
      const redirectUri = process.env.DISCORD_REDIRECT_URI;
      if (!clientId || !clientSecret || !redirectUri) {
        res.writeHead(500);
        res.end(JSON.stringify({
          error: "Missing DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, or DISCORD_REDIRECT_URI environment variables"
        }));
        return;
      }
      try {
        const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri
          })
        });
        const tokenData = await tokenResponse.json();
        if (!tokenResponse.ok || !tokenData.access_token) {
          throw new Error(tokenData.error_description || tokenData.error || "Failed to exchange Discord code");
        }
        const userResponse = await fetch("https://discord.com/api/users/@me", {
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`
          }
        });
        const userData = await userResponse.json();
        if (!userResponse.ok || !userData.id) {
          throw new Error(userData.message || "Failed to fetch Discord user");
        }
        const session = {
          discordUserId: userData.id,
          discordUsername: userData.username,
          avatar: userData.avatar || null,
          connectedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        const cookies = [
          clearCookie("discord_oauth_state", req),
          clearRedirectCookie(req),
          setSessionCookie(session, req.env?.DISCORD_SESSION_SECRET, req)
        ];
        const frontendOrigin = FRONTEND_ORIGIN();
        if (frontendOrigin && redirectTarget !== "market") {
          const token = getSessionExchangeToken(session, req.env?.DISCORD_SESSION_SECRET);
          const returnTo = getReturnToFromRequest(req);
          const fragment = new URLSearchParams({ fysc_session: token, returnTo });
          res.writeHead(302, {
            Location: `${frontendOrigin}${returnTo}#${fragment.toString()}`,
            "Set-Cookie": [...cookies.slice(0, 2), clearCookie("discord_oauth_return_to", req)]
          });
          res.end();
          return;
        }
        if (redirectTarget === "market") {
          const params = new URLSearchParams({
            discordUserId: session.discordUserId,
            discordUsername: session.discordUsername,
            avatar: session.avatar || "",
            connectedAt: session.connectedAt
          });
          res.writeHead(302, {
            Location: `https://dcfyscmarket.vercel.app/?${params.toString()}`,
            "Set-Cookie": cookies
          });
          res.end();
          return;
        }
        res.writeHead(302, {
          Location: "/connect",
          "Set-Cookie": cookies
        });
        res.end();
      } catch (error) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: error.message || "Discord login failed" }));
      }
    }, "handler");
  }
});

// ../api/discord/me.js
var require_me = __commonJS({
  "../api/discord/me.js"(exports, module) {
    var { getSessionFromRequest } = require_discord_auth();
    var { displayedSubscribers, offlineGrowthAt } = require_offline_growth();
    function firebaseUrl(path = "") {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        return null;
      }
      const cleanPath = String(path || "").replace(/^\/+/, "");
      return `${FIREBASE_URL}/${cleanPath}.json`;
    }
    __name(firebaseUrl, "firebaseUrl");
    function normalizeStats(data) {
      if (!data || typeof data !== "object") return null;
      const subscribers = Number(data.subscribers ?? data.subscriberCount ?? data.subs ?? 0);
      const growth = Number(data.growth ?? data.growthCount ?? data.growthValue ?? 0);
      const video = Number(data.video ?? data.videoCount ?? 0);
      const short = Number(data.short ?? data.shortCount ?? 0);
      const offlineDuration = Number(data.offlineduration ?? 0);
      const now = Math.floor(Date.now() / 1e3);
      const tempSub = Number(data.tempsub ?? 0);
      const ytPending = offlineGrowthAt(
        Number(data.ytgrowth ?? 0),
        Number(data.ytofflineduration ?? 0),
        now
      );
      return {
        subscribers: Number.isFinite(subscribers) ? Math.round(displayedSubscribers({ ...data, subscribers, growth, offlineduration: offlineDuration, tempsub: tempSub }, now) + ytPending) : 0,
        growth: Number.isFinite(growth) ? Math.round(offlineGrowthAt(growth, offlineDuration, now)) : 0,
        video: Number.isFinite(video) ? video : 0,
        short: Number.isFinite(short) ? short : 0
      };
    }
    __name(normalizeStats, "normalizeStats");
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      try {
        if (req.method !== "GET") {
          res.writeHead(405);
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }
        const session = getSessionFromRequest(req);
        if (!session || !session.discordUserId) {
          res.writeHead(200);
          res.end(JSON.stringify({ session: null, stats: null }));
          return;
        }
        let stats = null;
        const path = firebaseUrl(`leaderboard/${encodeURIComponent(session.discordUserId)}`);
        if (path) {
          try {
            const response = await fetch(path);
            if (response.ok) {
              const data = await response.json();
              stats = normalizeStats(data);
            }
          } catch (error) {
            stats = null;
          }
        }
        res.writeHead(200);
        res.end(JSON.stringify({
          session: {
            discordUserId: session.discordUserId,
            discordUsername: session.discordUsername || null,
            avatar: session.avatar || null,
            connectedAt: session.connectedAt || null
          },
          stats
        }));
      } catch (error) {
        res.writeHead(200);
        res.end(JSON.stringify({ session: null, stats: null, error: "Discord session unavailable" }));
      }
    }, "handler");
  }
});

// ../api/yt/post/[channelId].js
var require_channelId = __commonJS({
  "../api/yt/post/[channelId].js"(exports, module) {
    var { offlineGrowthAt, currentUnixTime } = require_offline_growth();
    var { getNationWeather, findTerritory, territoryCurrent } = require_nationality_weather();
    var { readState } = require_nationality_store();
    var MIN_YT_GROWTH = 1e3;
    var MAX_YT_GROWTH = 5e3;
    var WEATHER_GROWTH_MULTIPLIERS = {
      sunny: 1,
      cloudy: 1.05,
      fog: 1.08,
      rain: 1.12,
      snow: 1.18,
      thunderstorm: 1.25,
      blizzard: 1.4
    };
    function sanitizeNumber(value, fallback = 0) {
      const numeric = Number(value ?? fallback);
      return Number.isFinite(numeric) ? numeric : fallback;
    }
    __name(sanitizeNumber, "sanitizeNumber");
    async function readLeaderboard() {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        throw new Error("FIREBASE_DB_URL is not configured in Vercel");
      }
      const response = await fetch(`${FIREBASE_URL}/leaderboard.json`);
      if (!response.ok) {
        throw new Error(`Leaderboard lookup failed with HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data) return [];
      return Object.entries(data).map(([key, value]) => {
        const entry = value && typeof value === "object" ? value : {};
        return { ...entry, userId: entry.userId || key };
      });
    }
    __name(readLeaderboard, "readLeaderboard");
    async function findUserByChannelId(channelId) {
      const cleanChannelId = String(channelId ?? "").trim();
      if (!cleanChannelId) return null;
      const entries = await readLeaderboard();
      const match = entries.find((entry) => {
        const storedId = String(entry?.ytid ?? entry?.youtubeChannelId ?? entry?.channelId ?? "").trim();
        return storedId === cleanChannelId;
      });
      if (!match) return null;
      return {
        ...match,
        ytgrowth: sanitizeNumber(match.ytgrowth, 0),
        tempsub: sanitizeNumber(match.tempsub, 0),
        ytofflineduration: sanitizeNumber(match.ytofflineduration, currentUnixTime()),
        userId: match.userId || null
      };
    }
    __name(findUserByChannelId, "findUserByChannelId");
    async function saveUser(userId, entry) {
      const FIREBASE_URL = process.env.FIREBASE_DB_URL?.replace(/\/$/, "");
      if (!FIREBASE_URL) {
        throw new Error("FIREBASE_DB_URL is not configured in Vercel");
      }
      const response = await fetch(`${FIREBASE_URL}/leaderboard/${encodeURIComponent(userId)}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry)
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text || `Update failed with HTTP ${response.status}`);
      }
      return entry;
    }
    __name(saveUser, "saveUser");
    async function weatherGrowthMultiplier(userId) {
      try {
        const state = await readState();
        const nationId = state.memberships[userId] || "default";
        const nation = state.nations[nationId] || state.nations.default;
        const residence = state.residences?.[userId];
        if (!residence) return { multiplier: 1, reason: "no-residence" };
        const territory = findTerritory(nation, residence.territoryId);
        if (!territory) return { multiplier: 1, reason: "invalid-residence" };
        const weather = territoryCurrent(nation, territory).weather;
        return { multiplier: WEATHER_GROWTH_MULTIPLIERS[weather.current.condition] || 1, condition: weather.current.condition, territory: territory.name };
      } catch (error) {
        return { multiplier: 1, reason: "error" };
      }
    }
    __name(weatherGrowthMultiplier, "weatherGrowthMultiplier");
    module.exports = /* @__PURE__ */ __name(async function handler(req, res) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Content-Type", "application/json");
      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405);
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      const url = new URL(req.url, "https://example.com");
      const channelId = url.pathname.split("/").filter(Boolean).pop();
      if (!channelId) {
        res.writeHead(400);
        res.end(JSON.stringify({
          error: "channelId is required",
          message: "channelId is required"
        }));
        return;
      }
      try {
        const user = await findUserByChannelId(channelId);
        if (!user || !user.userId) {
          res.writeHead(404);
          res.end(JSON.stringify({
            error: "channelId not found for any Discord-linked user",
            message: "channelId not found for any Discord-linked user"
          }));
          return;
        }
        const now = currentUnixTime();
        const previousYtGrowth = sanitizeNumber(user.ytgrowth, 0);
        const previousTempsub = sanitizeNumber(user.tempsub, 0);
        const previousOfflineduration = sanitizeNumber(user.ytofflineduration, now);
        const baseGrowth = MIN_YT_GROWTH + Math.random() * (MAX_YT_GROWTH - MIN_YT_GROWTH);
        const weatherBoost = await weatherGrowthMultiplier(user.userId);
        const addedGrowth = Math.round(baseGrowth * weatherBoost.multiplier * 100) / 100;
        const tempSubGain = offlineGrowthAt(previousYtGrowth, previousOfflineduration, now);
        const next = {
          ...user,
          userId: user.userId,
          ytid: channelId,
          ytgrowth: previousYtGrowth - tempSubGain + addedGrowth,
          tempsub: previousTempsub + tempSubGain,
          ytofflineduration: now,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        const saved = await saveUser(user.userId, next);
        res.writeHead(200);
        res.end(JSON.stringify({
          channelId,
          userId: user.userId,
          addedGrowth,
          weatherBoost: weatherBoost.multiplier !== 1 ? { multiplier: weatherBoost.multiplier, condition: weatherBoost.condition, territory: weatherBoost.territory } : null,
          boostNote: weatherBoost.reason === "no-residence" ? "No boost: you have not chosen a residence. Pick an area on the weather map first." : weatherBoost.reason === "invalid-residence" ? "No boost: your residence no longer exists. Pick a new area on the weather map." : null,
          currentYtGrowth: saved.ytgrowth,
          subGain: Number(tempSubGain),
          tempsub: Number(saved.tempsub),
          ytofflineduration: Number(saved.ytofflineduration),
          message: `Post successful, gained ${Number(addedGrowth).toFixed(2)} growth!`
        }));
      } catch (error) {
        res.writeHead(400);
        res.end(JSON.stringify({
          error: error.message || "Failed to process yt post",
          message: error.message || "Failed to process yt post"
        }));
      }
    }, "handler");
  }
});

// index.js
var import_leaderboard = __toESM(require_leaderboard(), 1);
var import_connectId = __toESM(require_connectId(), 1);
var import_generate = __toESM(require_generate(), 1);
var import_login = __toESM(require_login(), 1);
var import_callback = __toESM(require_callback(), 1);
var import_me = __toESM(require_me(), 1);
var import_channelId = __toESM(require_channelId(), 1);

// node-handler.js
async function runHandler(handler, request, env, path = new URL(request.url).pathname) {
  const url = new URL(request.url);
  const req = {
    method: request.method,
    url: path + url.search,
    headers: {
      ...Object.fromEntries(request.headers),
      "x-forwarded-proto": request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "")
    },
    query: Object.fromEntries(url.searchParams),
    env,
    body: {}
  };
  if (request.body) {
    try {
      const text = await request.text();
      req.body = text.trim() ? JSON.parse(text) : {};
      if (req.body === null || typeof req.body !== "object") throw new Error("Expected JSON object");
    } catch {
      return Response.json({ error: "Invalid JSON body" }, {
        status: 400,
        headers: { "Access-Control-Allow-Origin": "*" }
      });
    }
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  let status = 200;
  let response;
  function setHeader(name, value) {
    if (name.toLowerCase() === "set-cookie") {
      for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
      return;
    }
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  __name(setHeader, "setHeader");
  const res = {
    setHeader,
    writeHead(code, fields = {}) {
      status = code;
      for (const [name, value] of Object.entries(fields)) setHeader(name, value);
    },
    end(body = null) {
      response = new Response(body, { status, headers });
    },
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      headers.set("Content-Type", "application/json; charset=utf-8");
      response = new Response(JSON.stringify(payload), { status, headers });
      return this;
    }
  };
  await handler(req, res);
  if (!response) throw new Error("API handler did not send a response");
  return response;
}
__name(runHandler, "runHandler");

// index.js
var api = /* @__PURE__ */ __name((handler) => handler.default || handler, "api");
var routes = /* @__PURE__ */ new Map([
  ["/api/leaderboard", api(import_leaderboard.default)],
  ["/api/leaderboard/top50", api(import_leaderboard.default)],
  ["/api/leaderboard/update", api(import_leaderboard.default)],
  ["/api/leaderboard/weather/cooldown", api(import_leaderboard.default)],
  ["/api/leaderboard/nationality", api(import_leaderboard.default)],
  ["/api/leaderboard/weather", api(import_leaderboard.default)],
  ["/api/leaderboard/counter", api(import_leaderboard.default)],
  ["/api/connect/generate", api(import_generate.default)],
  ["/api/discord/login", api(import_login.default)],
  ["/api/discord/callback", api(import_callback.default)],
  ["/api/discord/me", api(import_me.default)]
]);
function matchRoute(path) {
  return routes.get(path) ?? (/^\/api\/leaderboard\/[^/]+$/.test(path) ? api(import_leaderboard.default) : null) ?? (/^\/api\/connect\/[^/]+$/.test(path) ? api(import_connectId.default) : null) ?? (/^\/api\/yt\/post\/[^/]+$/.test(path) ? api(import_channelId.default) : null);
}
__name(matchRoute, "matchRoute");
async function applyBearerSession(request, env, path) {
  const authorization = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match || !String(path).startsWith("/api/")) return null;
  const secret = env.DISCORD_SESSION_SECRET;
  if (!secret) return null;
  const token = match[1];
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signatureBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  const expected = Array.from(signatureBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (signature.length !== expected.length) return null;
  let difference = 0;
  for (let index = 0; index < signature.length; index++) difference |= signature.charCodeAt(index) ^ expected.charCodeAt(index);
  if (difference !== 0) return null;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    const decoded = atob(padded);
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    const session = JSON.parse(new TextDecoder().decode(bytes));
    if (!session || !session.discordUserId || Date.now() > Number(session.exchangeExpiresAt || 0)) return null;
    return {
      token,
      discordUserId: String(session.discordUserId),
      discordUsername: session.discordUsername || null,
      avatar: session.avatar || null,
      connectedAt: session.connectedAt || null
    };
  } catch (_) {
    return null;
  }
}
__name(applyBearerSession, "applyBearerSession");
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = String(env.CORS_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean);
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  });
  if (origin && (allowed.includes("*") || allowed.includes(origin))) headers.set("Access-Control-Allow-Origin", origin);
  else if (!origin) headers.set("Access-Control-Allow-Origin", "*");
  return headers;
}
__name(corsHeaders, "corsHeaders");
var index_default = {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (path !== "/api" && !path.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "API only" }), {
        status: 404,
        headers: corsHeaders(request, env)
      });
    }
    const handler = matchRoute(path);
    if (!handler) {
      return new Response(JSON.stringify({ error: "Route not found" }), {
        status: 404,
        headers: corsHeaders(request, env)
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    const bearerSession = await applyBearerSession(request, env, path);
    if (request.method !== "OPTIONS" && request.headers.has("Authorization") && !bearerSession) {
      return Response.json({ error: "Invalid or expired session" }, {
        status: 401,
        headers: corsHeaders(request, env)
      });
    }
    if (bearerSession) {
      if (path === "/api/discord/me" && request.method === "GET") {
        const response2 = new Response(JSON.stringify({ session: bearerSession, stats: null }), {
          status: 200,
          headers: corsHeaders(request, env)
        });
        response2.headers.set("Content-Type", "application/json");
        return response2;
      }
      const headers = new Headers(request.headers);
      headers.set("Cookie", `discord_session=${encodeURIComponent(bearerSession.token)}`);
      const authenticated = new Request(request, { headers });
      const response = await runHandler(handler, authenticated, env, path);
      const responseHeaders = new Headers(response.headers);
      for (const [key, value] of corsHeaders(request, env)) responseHeaders.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
    }
    try {
      const response = await runHandler(handler, request, env, path);
      const headers = new Headers(response.headers);
      const cors = corsHeaders(request, env);
      for (const [key, value] of cors) headers.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      console.error("API request failed", error);
      return Response.json({ error: "Internal server error" }, {
        status: 500,
        headers: corsHeaders(request, env)
      });
    }
  },
  async scheduled(controller, env) {
    const request = new Request("https://fysc.internal/api/leaderboard?refresh=forecast");
    const response = await runHandler(api(import_leaderboard.default), request, env, "/api/leaderboard/weather");
    if (!response.ok) throw new Error(`Scheduled forecast refresh failed: HTTP ${response.status}`);
    const { refreshed } = await response.json();
    console.log(`Refreshed forecasts for ${refreshed} nationalities`);
  }
};
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
