import json
import hashlib
import math
import mimetypes
import os
import random
import re
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
LEADERBOARD_DIR = os.path.join(ROOT, "leaderboard")
PORT = int(os.environ.get("PORT", "4173"))


def leaderboard_file():
    for name in ("sample-data.json", "data.json"):
        path = os.path.join(LEADERBOARD_DIR, name)
        if os.path.isfile(path):
            return path
    return None


def read_entries():
    path = leaderboard_file()
    if not path:
        return []
    with open(path, "r", encoding="utf-8") as source:
        entries = json.load(source)
    return entries if isinstance(entries, list) else []


def write_entries(entries):
    path = leaderboard_file()
    if not path:
        path = os.path.join(LEADERBOARD_DIR, "data.json")
    with open(path, "w", encoding="utf-8") as destination:
        json.dump(entries, destination, ensure_ascii=False, indent=2)


def displayed_subscribers(entry):
    now = datetime.now(timezone.utc).timestamp()
    subscribers = float(entry.get("subscribers", entry.get("subscriberCount", entry.get("subs", 0))) or 0)
    tempsub = float(entry.get("tempsub", 0) or 0)
    pending = 0
    for growth_key, timestamp_key in (("growth", "offlineduration"), ("ytgrowth", "ytofflineduration")):
        growth = float(entry.get(growth_key, 0) or 0)
        timestamp = float(entry.get(timestamp_key, 0) or 0)
        if growth and timestamp:
            elapsed = max(0, now - timestamp)
            pending += growth * (1 - (0.9999 ** (0.2 * elapsed)))
    return subscribers + tempsub + pending


SAMPLE_NATIONS = {
    "nations": {
        "default": {"id": "default", "name": "Default", "ownerId": None, "ownerName": None, "createdAt": None},
    },
    "memberships": {},
    "requests": {},
}
SAMPLE_FORECASTS = {}
SAMPLE_WEATHER_SNAPSHOT_VERSION = 11
SAMPLE_COOLDOWN_BYPASS = {"active": False}
SATELLITE_REFRESH_MS = 10 * 60  # satellite frame cadence, matches the cron


def territories_for_nation(nation):
    """Deterministic per-nation territory set: a handful of named areas laid
    out on the shared map canvas. Default nation deliberately has exactly
    one, so its map is a single contiguous holding."""
    nation_id = str(nation.get("id") or "default")
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|territories".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    if nation_id == "default":
        count = 1
    else:
        count = 3 + int(rng.random() * 3)  # 3..5 territories
    prefixes = ["North", "South", "East", "West", "Central", "Upper", "Lower", "Coastal", "Highland"]
    suffixes = ["Reach", "March", "Vale", "Downs", "Basin", "Ridge", "Plains", "Shore"]
    territories = []
    # Laid out on a unit square, jittered so shapes never overlap exactly.
    for index in range(count):
        name = f"{prefixes[int(rng.random() * len(prefixes))]} {suffixes[int(rng.random() * len(suffixes))]}"
        territories.append({
            "id": f"{nation_id}-t{index + 1}",
            "nationId": nation_id,
            "name": name,
            # Normalised 0..1 map coordinates for the selector map.
            "x": round(0.14 + rng.random() * 0.72, 3),
            "y": round(0.14 + rng.random() * 0.72, 3),
            "radius": round(0.09 + rng.random() * 0.07, 3),
            # Per-territory micro-climate offsets applied on top of the
            # nation weather: coastal/lowland vs highland variation.
            "temperatureOffsetC": round((rng.random() - 0.5) * 3.4, 1),
            "humidityOffsetPct": int((rng.random() - 0.5) * 14),
            "windOffsetKph": round((rng.random() - 0.5) * 8, 1),
            "cloudBias": round(rng.random() * 0.3 - 0.15, 3),
        })
    return territories


def satellite_frame(nation_id, territory, weather, now):
    """Synthetic satellite frame for one territory that MUST agree with the
    reported current weather: cloud density follows the condition's cloud
    rank, rain shows streaky bands, thunderstorms add a bright core, clear
    skies show bare ground. Deterministic per 10-minute slot so repeated
    calls don't flicker, and seeded per territory so neighbouring areas
    differ but never contradict the weather."""
    slot = int(now // SATELLITE_REFRESH_MS)
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|{territory['id']}|sat:{slot}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    condition = weather["condition"]
    # Base cloud amount per condition, nudged by the territory's micro-climate.
    base_cloud = {
        "sunny": 0.06, "partlyCloudy": 0.38, "cloudy": 0.72,
        "rain": 0.85, "thunderstorm": 0.95, "blizzard": 0.9, "heatwave": 0.04,
    }.get(condition, 0.4)
    cloud_amount = max(0.0, min(1.0, base_cloud + territory["cloudBias"] + (rng.random() - 0.5) * 0.08))
    # Cloud cell field: irregular blobs, denser and lower when overcast.
    cells = []
    cell_count = int(14 + cloud_amount * 26)
    for _ in range(cell_count):
        cells.append({
            "x": round(rng.random(), 3),
            "y": round(rng.random(), 3),
            "radius": round(0.05 + rng.random() * (0.10 + cloud_amount * 0.10), 3),
            "opacity": round(0.25 + rng.random() * 0.75, 3),
        })
    frame = {
        "slot": slot,
        "capturedAt": datetime.fromtimestamp(slot * SATELLITE_REFRESH_MS, timezone.utc).isoformat(),
        "cloudAmount": round(cloud_amount, 3),
        "cells": cells,
    }
    if condition == "rain":
        # Streaky rain bands sweeping one direction.
        frame["rainBands"] = [{
            "angle": round(rng.random() * 180, 1),
            "spacing": round(0.08 + rng.random() * 0.06, 3),
            "opacity": 0.5 if (weather.get("rainIntensity") == "heavy") else 0.3,
        }]
    if condition == "thunderstorm":
        frame["stormCore"] = {"x": round(0.3 + rng.random() * 0.4, 3), "y": round(0.3 + rng.random() * 0.4, 3), "radius": 0.18}
    if condition == "blizzard":
        frame["snowVeil"] = {"opacity": 0.65}
    return frame


def perturb_forecast(weather, seed):
    """Adjust the freshly generated forecast by a small seeded amount so each
    refresh produces a slightly different outlook than the previous cycle:
    temperatures shift ±0.8°C, and roughly a third of days drift one
    condition step. Deterministic per (nation, cycle) so replaying is stable."""
    seed_bytes = int.from_bytes(hashlib.sha256(seed.encode()).digest()[:8], "big")
    rng = random.Random(seed_bytes)
    ladder = ["sunny", "partlyCloudy", "cloudy", "rain"]
    for day in weather.get("forecast", []):
        day["temperatureC"] = round(day["temperatureC"] + (rng.random() - 0.5) * 1.6, 1)
        if rng.random() < 0.33 and day["condition"] in ("sunny", "partlyCloudy", "cloudy"):
            drift = -1 if rng.random() < 0.5 else 1
            index = max(0, min(len(ladder) - 1, ladder.index(day["condition"]) + drift))
            day["condition"] = ladder[index]
            day["label"] = "Rain" if day["condition"] == "rain" else {"sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy"}[day["condition"]]
            is_night = day.get("period") == "night"
            day["iconCode"] = icon_for(day["condition"], None, is_night)
            day["iconUrl"] = f"https://www.hko.gov.hk/images/HKOWxIconOutline/pic{day['iconCode']}.png"
            day["rainChancePct"] = max(0, min(95, day["rainChancePct"] + (15 if day["condition"] == "rain" else -8)))
        day["rainChancePct"] = max(0, min(95, day["rainChancePct"] + round((rng.random() - 0.5) * 8)))
    for point in weather.get("hourlyForecast", []):
        point["temperatureC"] = point["temperatureC"] + round((rng.random() - 0.5) * 1.2)
        point["rainChancePct"] = max(0, min(95, point["rainChancePct"] + round((rng.random() - 0.5) * 6)))
        # Hourly condition drift: ~15% of hours shift one step along the
        # wet/dry ladder, and the icon + label follow so the displayed
        # weather image actually changes between refreshes.
        if rng.random() < 0.15 and point.get("condition") in ("sunny", "partlyCloudy", "cloudy"):
            drift = -1 if rng.random() < 0.5 else 1
            index = max(0, min(len(ladder) - 1, ladder.index(point["condition"]) + drift))
            point["condition"] = ladder[index]
            point["label"] = "Rain" if point["condition"] == "rain" else {"sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy"}[point["condition"]]
            is_night = point.get("period") == "night"
            point["iconCode"] = icon_for(point["condition"], None, is_night)
            point["iconUrl"] = f"https://www.hko.gov.hk/images/HKOWxIconOutline/pic{point['iconCode']}.png"
            point["rainChancePct"] = max(0, min(95, point["rainChancePct"] + (15 if point["condition"] == "rain" else -8)))
    current = weather.get("current")
    if current:
        current["temperatureC"] = current["temperatureC"] + round((rng.random() - 0.5) * 1.4)


def describe_forecast_change(previous, weather):
    previous = previous if isinstance(previous, dict) else {}
    previous_by_date = {day["date"]: day for day in previous.get("forecast", [])}
    forecast_changes = []
    temperature_delta_sum = 0.0
    temperature_compared = 0

    for day in weather["forecast"]:
        before = previous_by_date.get(day["date"])
        if not before:
            forecast_changes.append({
                "date": day["date"], "dayOffset": day["dayOffset"], "type": "new",
                "condition": day["condition"], "temperatureC": day["temperatureC"],
            })
            continue
        temperature_delta = round(day["temperatureC"] - before["temperatureC"], 1)
        if temperature_delta:
            temperature_delta_sum += temperature_delta
            temperature_compared += 1
        if before["condition"] != day["condition"] or temperature_delta:
            forecast_changes.append({
                "date": day["date"], "dayOffset": day["dayOffset"], "type": "changed",
                "condition": day["condition"] if before["condition"] == day["condition"] else f"{before['condition']} → {day['condition']}",
                "previousTemperatureC": before["temperatureC"],
                "temperatureC": day["temperatureC"],
                "temperatureDeltaC": temperature_delta,
            })

    next_alerts = {(alert["event"], alert["date"]): alert for alert in weather["alerts"]}
    previous_alerts = {(alert["event"], alert["date"]): alert for alert in (previous or {}).get("alerts", [])}
    alerts_added = [alert for key, alert in next_alerts.items() if key not in previous_alerts]
    alerts_removed = [alert for key, alert in previous_alerts.items() if key not in next_alerts]

    previous_hourly = {point["timestamp"]: point for point in (previous or {}).get("hourlyForecast", [])}
    hourly_condition_changes = 0
    hourly_max_temperature_delta = 0
    for point in weather["hourlyForecast"]:
        before = previous_hourly.get(point["timestamp"])
        if not before:
            continue
        if before["condition"] != point["condition"]:
            hourly_condition_changes += 1
        hourly_max_temperature_delta = max(hourly_max_temperature_delta, abs(point["temperatureC"] - before["temperatureC"]))

    average_temperature_delta = round(temperature_delta_sum / temperature_compared, 1) if temperature_compared else 0
    changed = bool(forecast_changes or alerts_added or alerts_removed or hourly_condition_changes)
    return {
        "changed": changed,
        "summary": (
            f"{len(forecast_changes)} daily change(s), avg temp shift {'+' if average_temperature_delta > 0 else ''}{average_temperature_delta}°C, "
            f"{hourly_condition_changes} hourly condition change(s)"
        ) if changed else "No changes since the previous forecast",
        "averageTemperatureDeltaC": average_temperature_delta,
        "forecastChanges": forecast_changes,
        "alertsAdded": alerts_added,
        "alertsRemoved": alerts_removed,
        "hourly": {
            "conditionChanges": hourly_condition_changes,
            "maxTemperatureDeltaC": round(hourly_max_temperature_delta, 1),
        },
    }
def nation_member_count(nation_id):
    return sum(1 for membership in SAMPLE_NATIONS["memberships"].values() if membership == nation_id)


def seed_nations(entries):
    if not entries:
        return
    ranked = sorted(entries, key=displayed_subscribers, reverse=True)
    if len(ranked) < 2:
        return

    first = ranked[0]
    second = ranked[1]
    first_id = str(first.get("userId") or first.get("id") or "sample-owner")
    second_id = str(second.get("userId") or second.get("id") or "sample-member")

    if "frost" not in SAMPLE_NATIONS["nations"]:
        SAMPLE_NATIONS["nations"]["frost"] = {
            "id": "frost", "name": "Frost Federation",
            "ownerId": first_id,
            "ownerName": first.get("name") or first.get("displayName") or "Sample Owner",
            "createdAt": "2026-12-15T00:00:00Z",
        }
    if "ember" not in SAMPLE_NATIONS["nations"]:
        SAMPLE_NATIONS["nations"]["ember"] = {
            "id": "ember", "name": "Ember Union",
            "ownerId": second_id,
            "ownerName": second.get("name") or second.get("displayName") or "Sample Member",
            "createdAt": "2026-12-15T00:00:00Z",
        }

    SAMPLE_NATIONS["memberships"].setdefault(first_id, "frost")
    SAMPLE_NATIONS["memberships"].setdefault(second_id, "ember")
    for entry in ranked:
        user_id = str(entry.get("userId") or entry.get("id") or "")
        if user_id:
            SAMPLE_NATIONS["memberships"].setdefault(user_id, "default")


# HKO's night "Fine" icons live in 70-75; which one applies depends on the
# lunar month, so pick by moon phase (synodic month 29.53059 days).
LUNAR_SYNODIC_DAYS = 29.530588853
# Reference new moon: 2000-01-06 18:14 UTC.
NEW_MOON_EPOCH = datetime(2000, 1, 6, 18, 14, tzinfo=timezone.utc).timestamp()


def moon_night_icon(timestamp):
    elapsed_days = (timestamp - NEW_MOON_EPOCH) / 86400
    phase = (elapsed_days / LUNAR_SYNODIC_DAYS) % 1
    return 70 + min(5, int(phase * 6))


def icon_for(condition, rain_intensity, is_night, timestamp=None):
    """Official HKO numbering. Rain (62/63/64) and Hot (90) use the same ids
    day and night. Night set: Fine family 70-75 (chosen by lunar month),
    76 Mainly Cloudy, 77 Mainly Fine."""
    rain_codes = {"light": 62, "moderate": 63, "heavy": 64}
    condition_codes = (
        {"sunny": moon_night_icon(timestamp), "partlyCloudy": 77, "cloudy": 76, "snow": 83, "thunderstorm": 65, "blizzard": 83, "heatwave": 90}
        if is_night else
        {"sunny": 50, "partlyCloudy": 52, "cloudy": 60, "snow": 83, "thunderstorm": 65, "blizzard": 83, "heatwave": 90}
    )
    code = rain_codes[rain_intensity or "light"] if condition == "rain" else condition_codes.get(condition, 77 if is_night else 60)
    return code


def cyrb128(text):
    """cyrb128 seed hashing: 4x32-bit words from an arbitrary string."""
    h1, h2, h3, h4 = 1779033703, 3144134277, 1013904242, 2773480762
    for ch in text:
        k = ord(ch)
        h1 = h2 ^ ((h1 ^ k) * 597399067 & 0xFFFFFFFF)
        h2 = h3 ^ ((h2 ^ k) * 2869860233 & 0xFFFFFFFF)
        h3 = h4 ^ ((h3 ^ k) * 951274213 & 0xFFFFFFFF)
        h4 = h1 ^ ((h4 ^ k) * 2716044179 & 0xFFFFFFFF)
    h1 = (h3 ^ (h1 >> 18)) * 597399067 & 0xFFFFFFFF
    h2 = (h4 ^ (h2 >> 22)) * 2869860233 & 0xFFFFFFFF
    h3 = (h1 ^ (h3 >> 17)) * 951274213 & 0xFFFFFFFF
    h4 = (h2 ^ (h4 >> 19)) * 2716044179 & 0xFFFFFFFF
    return [
        (h1 ^ h2 ^ h3 ^ h4) & 0xFFFFFFFF,
        (h2 ^ h1) & 0xFFFFFFFF,
        (h3 ^ h1) & 0xFFFFFFFF,
        (h4 ^ h1) & 0xFFFFFFFF,
    ]


def create_advanced_random(seed_text):
    """Canonical sfc32 (small fast counter) PRNG: 128-bit state, long period,
    strong statistical quality, with a Box-Muller Gaussian helper. Python
    mirror of the JS implementation in lib/nationality-weather.js."""
    a, b, c, d = cyrb128(str(seed_text))
    if d == 0:
        d = 1
    state = {"a": a, "b": b, "c": c, "d": d}

    def advance():
        s = state
        t = (s["a"] + s["b"]) & 0xFFFFFFFF
        s["a"] = s["b"] ^ (s["b"] >> 9)
        s["b"] = (s["c"] + ((s["c"] << 3) & 0xFFFFFFFF)) & 0xFFFFFFFF
        s["c"] = ((s["c"] << 21) | (s["c"] >> 11)) & 0xFFFFFFFF
        s["d"] = (s["d"] + 1) & 0xFFFFFFFF
        t = (t + s["d"]) & 0xFFFFFFFF
        s["c"] = (s["c"] + t) & 0xFFFFFFFF
        return t / 4294967296.0

    for _ in range(15):
        advance()

    def gaussian(mean=0.0, std_dev=1.0):
        import math as _m
        u = 0.0
        v = 0.0
        while u == 0.0:
            u = advance()
        while v == 0.0:
            v = advance()
        return mean + std_dev * _m.sqrt(-2 * _m.log(u)) * _m.cos(2 * _m.pi * v)

    rng = advance
    rng.gaussian = gaussian
    return rng


def daily_high(nation_id, profile):
    """Day's maximum temperature: diurnal-cycle peak (+3.2 at 15:00) plus a
    small seeded bump, quoted as the forecast high."""
    rng = create_advanced_random(f"{nation_id}|daily-high:{profile['date']}")
    return round(profile["baseTemperature"] + 3.2 + rng.gaussian(0, 0.6))


def _smoothstep(t):
    x = max(0.0, min(1.0, t))
    return x * x * (3 - 2 * x)


def heatwave_window(nation_id, week):
    week_seconds = 7 * 86400
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|heatwave-week:{week}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    if rng.random() >= 0.12:
        return None
    start = week * week_seconds + int(rng.random() * 7) * 86400
    duration = (3 + int(rng.random() * 3)) * 86400
    return {
        "start": start,
        "end": start + duration,
        # Deterministic per-event strength so the whole ramp shares one shape.
        "peakBoost": 6 + rng.random() * 4,
        "floorTemperature": 29 + rng.random() * 2,
    }


def heatwave_at(nation_id, timestamp):
    """Smooth 0..1 heatwave intensity: fully intense inside the event window
    and ramping up/down over one day on each side, so temperatures form a
    smooth bulge instead of a square spike."""
    week_seconds = 7 * 86400
    ramp = 86400
    week = int(timestamp // week_seconds)
    intensity = 0.0
    window = None
    # Durations can spill across week boundaries, so scan neighbouring weeks.
    for week_offset in (-2, -1, 0, 1):
        candidate = heatwave_window(nation_id, week + week_offset)
        if not candidate:
            continue
        ramped_start = candidate["start"] - ramp
        ramped_end = candidate["end"] + ramp
        if timestamp < ramped_start or timestamp > ramped_end:
            continue
        if timestamp < candidate["start"]:
            t = (timestamp - ramped_start) / ramp
        elif timestamp >= candidate["end"]:
            t = (ramped_end - timestamp) / ramp
        else:
            t = 1.0
        value = _smoothstep(t)
        if value > intensity:
            intensity = value
            window = candidate
    return {"intensity": intensity, "window": window}


def weather_for_day(nation, day_start, day_offset):
    nation_id = str(nation.get("id") or "default")
    nation_seed = int.from_bytes(hashlib.sha256(nation_id.encode()).digest()[:4], "big")
    climate = {
        "name": "Temperate",
        "base": 16 + ((nation_seed % 7) - 3) * 0.55,
        "amplitude": 6 + ((nation_seed >> 8) % 5) * 0.8,
        "rain": 0.24 + ((nation_seed >> 12) % 8) * 0.01,
    }
    southern = bool((nation_seed >> 4) & 1)
    moment = datetime.fromtimestamp(day_start + 12 * 3600, timezone.utc)
    seasonal = math.cos(2 * math.pi * (moment.timetuple().tm_yday - 172) / 365) * (-1 if southern else 1)
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|daily:{moment.date().isoformat()}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    base_temperature = climate["base"] + climate["amplitude"] * seasonal + (rng.random() - 0.5) * 3
    humidity = round(max(20, min(98, 30 + rng.random() * 65)))
    wind = round(5 + rng.random() * 58)
    moisture = max(0.02, min(0.88, climate["rain"] + ((humidity - 50) / 100) * 0.35 + rng.random() * 0.18 - 0.07))
    thunder = max(0, min(0.3, ((base_temperature - 10) / 20) * (humidity / 100) * moisture * 1.6)) if base_temperature > 10 else 0
    blizzard = max(0, min(0.12, ((8 - base_temperature) / 14) * (wind / 65) * moisture * 1.6)) if base_temperature < 8 else 0
    heatwave_probability = max(0, min(0.15, ((base_temperature - 20) / 10) * (humidity / 100) * 0.35)) if base_temperature > 20 else 0
    heatwave = heatwave_at(nation_id, day_start + 12 * 3600)
    heatwave_active = heatwave["intensity"] >= 0.999

    roll = rng.random()
    if heatwave_active:
        condition = "heatwave"
    elif roll < blizzard:
        condition = "blizzard"
    elif roll < blizzard + thunder:
        condition = "thunderstorm"
    elif roll < blizzard + thunder + moisture:
        condition = "rain"
    elif humidity > 72:
        condition = "cloudy"
    elif humidity > 55 or rng.random() < 0.45:
        condition = "partlyCloudy"
    else:
        condition = "sunny"

    rain_intensity = None
    if condition == "rain":
        rain_amount = (rng.random() ** 2) * moisture * 35
        rain_intensity = "heavy" if rain_amount >= 7 else "moderate" if rain_amount >= 2 else "light"
    # Apply the heatwave as a smooth anomaly across the ramp instead of a
    # hard clamp, so adjacent days blend into the peak temperature.
    if heatwave["intensity"] > 0:
        base_temperature += heatwave["intensity"] * heatwave["window"]["peakBoost"]
        if heatwave_active:
            base_temperature = max(base_temperature, heatwave["window"]["floorTemperature"])
    if condition == "blizzard":
        base_temperature = min(base_temperature, -2 - rng.random() * 3)

    labels = {"sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain", "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot"}
    rain_chance = round(max(0, min(95, moisture * 100)))
    profile = {
        "condition": condition,
        "label": f"{rain_intensity.title()} rain" if rain_intensity else labels[condition],
        "rainIntensity": rain_intensity,
        "baseTemperature": base_temperature,
        "windKph": wind,
        "humidityPct": humidity,
        "rainChancePct": rain_chance,
        "rainChanceSource": "Simulated weather forecast",
        "eventChances": {
            "thunderstorm": round(thunder * 100),
            "blizzard": round(blizzard * 100),
            "heatwave": max(55, 88 - day_offset * 4) if heatwave_active else round(heatwave_probability * 100),
        },
        "climate": climate["name"],
        "date": moment.date().isoformat(),
        "dayOffset": day_offset,
        "confidencePct": round(max(42, min(91, 91 - day_offset * 5.5))),
    }
    # Hourly refinement context: the continuous fields the hourly forecast
    # interpolates between days, plus the raw ingredients for per-hour
    # probability calculations.
    hourly_context = {
        "date": moment.date().isoformat(),
        "moisture": moisture,
        "humidity": humidity,
        "windKph": wind,
        "baseTemperature": base_temperature,
        "heatwaveActive": heatwave_active,
    }
    return profile, hourly_context


def blend_across_days(daily_profiles, day_start, timestamp, selector):
    """Interpolate a per-day value across time so hourly points blend smoothly
    between neighbouring days (each day's profile is anchored at local noon)."""
    count = len(daily_profiles)
    day_index = max(0, min(count - 1, int((timestamp - day_start) // 86400)))
    center = day_start + day_index * 86400 + 12 * 3600
    frac = (timestamp - center) / 86400
    other_index = day_index - 1 if frac < 0 else day_index + 1
    if other_index < 0 or other_index >= count:
        return selector(daily_profiles[day_index][1])
    t = 0.5 * (1 - math.cos(math.pi * abs(frac)))
    return selector(daily_profiles[day_index][1]) * (1 - t) + selector(daily_profiles[other_index][1]) * t


def hourly_conditions_for_day(nation_id, hourly, daily_condition):
    """Deterministic per-hour condition sequence for one day. The day evolves as
    a small number of multi-hour weather "periods" anchored to the daily
    profile condition, so the hourly forecast reads consistently (like HKO's
    own hourly outlook: sunny / sunny periods / cloudy / rain bands) instead
    of flickering hour to hour."""
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|hourly:{hourly['date']}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    wet = daily_condition in ("rain", "thunderstorm", "blizzard", "heatwave")

    # Cloud cover eases from dawn to a mid-afternoon peak, then falls again:
    # mornings tend brightest, which matches how HKO phrases its forecasts.
    def cloudiness_at(hour):
        return 0.35 + (hourly["humidity"] / 100) * 0.45 + math.cos(((hour - 15) / 24) * math.pi * 2) * 0.22

    conditions = []
    current = None
    remaining = 0

    for hour in range(24):
        if remaining <= 0:
            # Choose the next period's base condition from the daily state.
            cloudiness = max(0.0, min(1.0, cloudiness_at(hour) + (rng.random() - 0.5) * 0.3))
            if wet:
                # Rain days alternate rain bands with cloudy/sunny-period breaks.
                break_roll = rng.random()
                current = "partlyCloudy" if break_roll < 0.35 else "cloudy" if break_roll < 0.7 else daily_condition
            else:
                current = "sunny" if cloudiness < 0.4 else "partlyCloudy" if cloudiness < 0.62 else "cloudy"
            # Periods last 2-5 hours (longer overnight when air is stable).
            night_hour = hour < 6 or hour >= 20
            remaining = 2 + int(rng.random() * 3) + (1 if night_hour else 0)

        conditions.append(current)
        remaining -= 1

    # Dry day types never show wet hourly conditions, so e.g. a "Sunny" day
    # stays within sunny / sunny periods / cloudy hour by hour.
    return [condition if wet or condition in ("sunny", "partlyCloudy", "cloudy") else "cloudy" for condition in conditions]


def rain_intensity_for_hour(nation_id, hourly, hour):
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|hourly-rain:{hourly['date']}:{hour}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    rain_amount = (rng.random() ** 2) * hourly["moisture"] * 35
    return "heavy" if rain_amount >= 7 else "moderate" if rain_amount >= 2 else "light"


def current_condition_for_hour(nation_id, forecast_condition, timestamp):
    """Live observation of the current hour. The hourly forecast carries most
    of the weight, but a small seeded random factor lets the actual reading
    drift one step away from the forecast, so the current condition can differ
    from what the forecast said for this hour (real weather vs its own
    outlook)."""
    if forecast_condition in ("blizzard", "heatwave"):
        return forecast_condition
    stamp = datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%dT%H")
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|current:{stamp}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    order = ["sunny", "partlyCloudy", "cloudy", "rain", "thunderstorm"]
    index = max(0, order.index(forecast_condition) if forecast_condition in order else 0)
    # ~72% of hours the observation matches the hourly forecast exactly;
    # otherwise it drifts one step drier or wetter.
    roll = rng.random()
    drift = 0 if roll < 0.72 else -1 if roll < 0.86 else 1
    return order[max(0, min(len(order) - 1, index + drift))]


def current_temperature_noise(nation_id, timestamp):
    """Small observation noise on the live temperature, so the current reading
    doesn't sit exactly on the forecast curve."""
    stamp = datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%dT%H")
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|current-temp:{stamp}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    return round((rng.random() - 0.5) * 2.4)


def weather_at_hour(daily, timestamp):
    moment = datetime.fromtimestamp(timestamp, timezone.utc)
    is_night = moment.hour < 6 or moment.hour >= 18
    daily_cycle = math.cos(((moment.hour - 15) / 24) * math.pi * 2) * 3.2
    temperature = daily["baseTemperature"] + daily_cycle
    public_daily = {key: value for key, value in daily.items() if key != "baseTemperature"}
    if daily["condition"] == "rain":
        icon_code = ({"light": 80, "moderate": 81, "heavy": 82} if is_night else {"light": 62, "moderate": 63, "heavy": 64})[daily["rainIntensity"]]
    else:
        icon_code = icon_for(daily["condition"], daily.get("rainIntensity"), is_night, timestamp)
    return {
        **public_daily,
        "iconCode": icon_code,
        "iconUrl": f"https://www.hko.gov.hk/images/HKOWxIconOutline/pic{icon_code}.png",
        "period": "night" if is_night else "day",
        "temperatureC": round(temperature),
    }


def nation_weather(nation, now=None, territory=None, _is_core=False):
    """Nation weather payload. With _is_core=True the territories block is
    skipped, giving the shared base timeline used by territory_weather."""
    if territory is None and not _is_core:
        return _nation_weather_impl(nation, now, territory=None, _with_territories=True)
    return _nation_weather_impl(nation, now, territory=territory, _with_territories=False)


def nation_weather_core(nation, now=None):
    return _nation_weather_impl(nation, now, territory=None, _with_territories=False)


def _nation_weather_impl(nation, now=None, territory=None, _with_territories=False):
    now = now or datetime.now(timezone.utc).timestamp()
    nation_id = str(nation.get("id") or "default")
    territory = territory or None
    temp_offset = float(territory["temperatureOffsetC"]) if territory else 0.0
    humidity_offset = int(territory["humidityOffsetPct"]) if territory else 0
    wind_offset = float(territory["windOffsetKph"]) if territory else 0.0
    hour_slot = int(now // 3600)
    now_date = datetime.fromtimestamp(now, timezone.utc).date()
    day_start = datetime.combine(now_date, datetime.min.time(), timezone.utc).timestamp()
    forecast = []
    alerts = []
    forecast_cycle = int(now // (6 * 3600))
    daily_profiles = []
    hourly_conditions_by_day = []
    for day_offset in range(10):
        profile, hourly = weather_for_day(nation, day_start + day_offset * 86400, day_offset)
        daily_profiles.append((profile, hourly))
        hourly_conditions_by_day.append(hourly_conditions_for_day(nation_id, hourly, profile["condition"]))
        if day_offset >= 9:
            continue
        day_card = weather_at_hour(profile, day_start + day_offset * 86400 + 15 * 3600)
        # Daily temperature is the day's HIGH: diurnal peak (+3.2 at 15:00)
        # plus a small seeded bump, quoted like a real forecast maximum.
        day_high = daily_high(nation_id, profile)
        day_card["temperatureC"] = day_high
        day_card["temperatureHighC"] = day_high
        forecast.append(day_card)
        if day_offset <= 2:
            for event, probability in profile["eventChances"].items():
                if probability >= 10:
                    alerts.append({
                        "event": event,
                        "label": "Blizzard" if event == "blizzard" else "Heatwave" if event == "heatwave" else "Thunderstorm",
                        "probabilityPct": probability,
                        "date": profile["date"],
                        "dayOffset": day_offset,
                    })
    first_forecast_hour = int(now // 3600) * 3600
    hourly_forecast = []
    hourly_count = 9 * 24 - datetime.fromtimestamp(now, timezone.utc).hour
    for hour_offset in range(hourly_count):
        timestamp = first_forecast_hour + hour_offset * 3600
        moment = datetime.fromtimestamp(timestamp, timezone.utc)
        hour = moment.hour
        day_offset = int((timestamp - day_start) // 86400)
        index = max(0, min(9, day_offset))
        profile, hourly = daily_profiles[index]

        # Smoothly blended continuous fields (each day anchored at noon),
        # then shifted by the territory's micro-climate offsets.
        temperature = blend_across_days(daily_profiles, day_start, timestamp, lambda h: h["baseTemperature"]) \
            + math.cos(((hour - 15) / 24) * math.pi * 2) * 3.2 + temp_offset
        humidity = round(blend_across_days(daily_profiles, day_start, timestamp, lambda h: h["humidity"]) + humidity_offset)
        wind = round(blend_across_days(daily_profiles, day_start, timestamp, lambda h: h["windKph"]) + wind_offset)
        moisture = blend_across_days(daily_profiles, day_start, timestamp, lambda h: h["moisture"])

        # Hourly-refined condition from the day's deterministic sequence.
        condition = hourly_conditions_by_day[index][hour]
        rain_intensity = rain_intensity_for_hour(nation_id, hourly, hour) if condition == "rain" else None
        is_night = hour < 6 or hour >= 18
        if condition == "rain":
            icon_code = {"light": 62, "moderate": 63, "heavy": 64}[rain_intensity]
        else:
            icon_code = icon_for(condition, rain_intensity, is_night, timestamp)
        label = f"{rain_intensity.title()} rain" if rain_intensity else {
            "sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain",
            "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot",
        }[condition]

        hourly_forecast.append({
            "timestamp": moment.isoformat(),
            "hourUTC": hour,
            "dayOffset": day_offset,
            "temperatureC": round(temperature),
            "condition": condition,
            "label": label,
            "iconCode": icon_code,
            "iconUrl": f"https://www.hko.gov.hk/images/HKOWxIconOutline/pic{icon_code}.png",
            "period": "night" if is_night else "day",
            "windKph": wind,
            "humidityPct": humidity,
            "rainChancePct": round(max(0, min(95, moisture * 100))),
            "rainChanceSource": "Simulated weather forecast",
        })
    # The live reading is anchored to the current hour's slot in the hourly
    # forecast (mostly), with a small seeded random deviation and observation
    # noise, so it doesn't have to equal the daily forecast's condition.
    utc_hour = datetime.fromtimestamp(now, timezone.utc).hour
    current_condition = current_condition_for_hour(
        nation_id,
        hourly_forecast[0]["condition"] if hourly_forecast else daily_profiles[0][0]["condition"],
        now,
    )
    current_rain_intensity = rain_intensity_for_hour(nation_id, daily_profiles[0][1], utc_hour) if current_condition == "rain" else None
    if current_condition == "rain":
        current_icon_code = {"light": 62, "moderate": 63, "heavy": 64}[current_rain_intensity]
    else:
        current_icon_code = icon_for(current_condition, None, utc_hour < 6 or utc_hour >= 18, now)
    current = {
        **weather_at_hour(daily_profiles[0][0], now),
        "condition": current_condition,
        "rainIntensity": current_rain_intensity,
        "label": f"{current_rain_intensity.title()} rain" if current_rain_intensity else {
            "sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain",
            "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot",
        }[current_condition],
        "iconCode": current_icon_code,
        "iconUrl": f"https://www.hko.gov.hk/images/HKOWxIconOutline/pic{current_icon_code}.png",
        "temperatureC": weather_at_hour(daily_profiles[0][0], now)["temperatureC"] + current_temperature_noise(nation_id, now) + temp_offset,
    }
    if territory:
        current["humidityPct"] = max(5, min(100, current.get("humidityPct", 60) + humidity_offset))
        current["windKph"] = max(0, round(current.get("windKph", 10) + wind_offset))
        current["territoryId"] = territory["id"]
        current["territoryName"] = territory["name"]
    alerts.sort(key=lambda alert: (alert["dayOffset"], -alert["probabilityPct"]))
    payload = {
        "nationId": nation_id, "nationName": nation.get("name") or "Default",
        "generatedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(),
        "validUntil": datetime.fromtimestamp((hour_slot + 1) * 3600, timezone.utc).isoformat(),
        "forecastValidUntil": datetime.fromtimestamp((forecast_cycle + 1) * 6 * 3600, timezone.utc).isoformat(),
        "current": current, "forecast": forecast, "hourlyForecast": hourly_forecast, "alerts": alerts,
        "imminentChange": imminent_change(hourly_forecast, current["condition"], now),
    }
    payload["summary"] = weather_summary(payload)
    # 14-day temperature probability: days 9..13 reuse weather_for_day
    # directly (deterministic, seeded) purely as graph input — they are NOT
    # part of the visible extended-outlook cards.
    probability_days = list(payload["forecast"])
    for day_offset in range(9, 14):
        profile, _ = weather_for_day(nation, day_start + day_offset * 86400, day_offset)
        probability_days.append({
            "date": profile["date"],
            "dayOffset": day_offset,
            "temperatureC": round(profile["baseTemperature"] + 2.5),
        })
    payload["temperatureProbability"] = temperature_probability(probability_days)
    if _with_territories:
        payload["territories"] = [
            {**territory, "weather": territory_weather(nation, territory, now)}
            for territory in territories_for_nation(nation)
        ]
    return payload


def nation_weather_core(nation, now=None):
    return _nation_weather_impl(nation, now, territory=None, _with_territories=False)


def territory_weather(nation, territory, now):
    """Nation weather engine re-run for one territory: identical forecast
    timeline, live observation drifts per territory, offsets applied, plus
    the aligned satellite frame."""
    # Derive a pseudo-nation whose id drives only the observation rolls; the
    # daily/hourly forecast seeds stay tied to the parent nation id.
    pseudo = {"id": f"{nation.get('id')}|{territory['id']}", "name": nation.get("name")}
    observation_seed_key = pseudo["id"]
    # Temporarily swap the seed source used by the live-observation helpers.
    # Simplest correct approach: compute the nation weather once (shared
    # timeline), then re-run only the live observation part per territory.
    base = nation_weather_core(nation, now)
    current = dict(base["current"])
    # Per-territory live observation: drift the condition one step with its
    # own seed (hourly forecast still carries most of the weight).
    drift_condition = current_condition_for_hour(
        observation_seed_key,
        base["hourlyForecast"][0]["condition"] if base["hourlyForecast"] else current["condition"],
        now,
    )
    if drift_condition != current["condition"]:
        current["condition"] = drift_condition
        current["label"] = {
            "sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain",
            "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot",
        }[drift_condition]
    temp_offset = float(territory["temperatureOffsetC"])
    humidity_offset = int(territory["humidityOffsetPct"])
    wind_offset = float(territory["windOffsetKph"])
    current["temperatureC"] = current.get("temperatureC", 15) + temp_offset
    current["humidityPct"] = max(5, min(100, current.get("humidityPct", 60) + humidity_offset))
    current["windKph"] = max(0, round(current.get("windKph", 10) + wind_offset))
    current["territoryId"] = territory["id"]
    current["territoryName"] = territory["name"]
    weather = {**base, "current": current}
    weather["satellite"] = satellite_frame(nation.get("id") or "default", territory, current, now)
    return weather


LABEL_MAP = {
    "sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain",
    "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot",
}


def probability_distribution(mean_c, spread_c):
    """Gaussian probability distribution across 1°C temperature bins, centred
    on the day's mean with the given spread (wider = less certain, later
    days)."""
    bins = []
    for temp in range(round(mean_c - 9), round(mean_c + 9) + 1):
        weight = math.exp(-((temp - mean_c) ** 2) / (2 * spread_c * spread_c))
        bins.append({"tempC": temp, "weight": weight})
    total = sum(bin["weight"] for bin in bins)
    return [{"tempC": bin["tempC"], "probabilityPct": round(bin["weight"] / total * 1000) / 10} for bin in bins]


def temperature_probability(daily_days):
    """HKO Extended Outlook style: per-day probability forecasts of maximum
    and minimum temperature over the 14-day horizon — climatological mean,
    85th and 15th percentiles, and the full distribution across 1°C bins for
    the colour-coded contour chart."""
    def build(kind):
        rows = []
        for day in daily_days:
            shift = 1 if kind == "maximum" else -3
            mean = day["temperatureC"] + shift
            # Uncertainty grows with lead time: ±1.5°C near-term to ±5°C at day 14.
            spread = 1.5 + day["dayOffset"] * 0.28
            rows.append({
                "date": day["date"],
                "dayOffset": day["dayOffset"],
                "meanC": round(mean * 10) / 10,
                "percentile85C": round((mean + spread) * 10) / 10,
                "percentile15C": round((mean - spread) * 10) / 10,
                "distribution": probability_distribution(mean, spread),
            })
        return rows
    return {"maximum": build("maximum"), "minimum": build("minimum")}


def weather_summary(weather):
    """HKO-style prose summary for one nation. Reads like the Observatory's
    weather bulletins: current conditions, outlook through the next few days,
    severe-event warnings, temperature ranges and wind/humidity notes."""
    current, forecast, hourly_forecast = weather["current"], weather["forecast"], weather["hourlyForecast"]
    alerts, imminent = weather["alerts"], weather.get("imminentChange")
    parts = []

    # Opening line: what it's doing right now, plus the immediate trend from
    # the hourly strip (next 6 hours).
    trend_labels = list(dict.fromkeys(point["label"] for point in hourly_forecast[1:7]))
    opening = ("Overnight" if current["period"] == "night" else "At present") + f", conditions over {weather['nationName']} are {current['label'].lower()}"
    if imminent:
        opening += f", with {imminent['toLabel'].lower()} expected within the hour"
    parts.append(opening + f". In the next few hours, expect {', '.join(label.lower() for label in trend_labels[:3])}.")

    # Second line: temperature and wind from the daily profile.
    temps = [day["temperatureC"] for day in forecast]
    wind = current["windKph"]
    wind_text = "fresh to strong" if wind >= 40 else "moderate to fresh" if wind >= 20 else "light"
    parts.append(f"Temperatures will range from about {min(temps)} to {max(temps)} degrees. Winds will be {wind_text}, with humidity around {current['humidityPct']} per cent.")

    # Third line: severe events, phrased like HKO warnings.
    if alerts:
        names = [
            f"{alert['label'].lower()} ({alert['probabilityPct']}% chance, {'today' if alert['dayOffset'] == 0 else 'in ' + str(alert['dayOffset']) + ' day' + ('' if alert['dayOffset'] == 1 else 's')})"
            for alert in alerts[:3]
        ]
        parts.append(f"There is a risk of {' and '.join(names)}.")
    else:
        parts.append("No significant severe weather is expected in the next few days.")

    # Fourth line: the multi-day outlook, day-by-day from the daily forecast.
    outlook = []
    for index, day in enumerate(forecast[:5]):
        if index == 0:
            when = "Today"
        elif index == 1:
            when = "Tomorrow"
        else:
            when = datetime.fromisoformat(day["date"] + "T12:00:00+00:00").strftime("%A")
        rain = f", {day['rainChancePct']}% chance of rain" if day.get("rainChancePct") is not None else ""
        outlook.append(f"{when}: {day['label'].lower()}, {day['temperatureC']} degrees{rain}")
    parts.append("Outlook: " + "; ".join(outlook) + ".")

    return " ".join(parts)


def imminent_change(hourly_forecast, current_condition, now):
    """Imminent-change detector: if the current condition differs greatly from
    the next hour's condition (big jump on the severity ladder) and that change
    is imminent (within an hour) and high-confidence (a short lead time means
    the forecast is nearly certain), surface it as a "from this to that soon"
    arrow for the UI."""
    if not current_condition or not hourly_forecast:
        return None
    current_ms = int(now // 3600) * 3600
    next_point = None
    for point in hourly_forecast:
        stamp = datetime.fromisoformat(point["timestamp"])
        if stamp.timestamp() > current_ms:
            next_point = point
            break
    if next_point is None:
        return None
    lead_minutes = round((stamp.timestamp() - now) / 60)
    # Only flag changes arriving within an hour; anything further out is just
    # the ordinary hourly forecast, and only "huge" severity jumps count.
    if lead_minutes > 60:
        return None
    rank = {"sunny": 0, "partlyCloudy": 1, "cloudy": 2, "rain": 3,
            "thunderstorm": 4, "blizzard": 4, "heatwave": 4}
    jump = abs(rank.get(next_point["condition"], 0) - rank.get(current_condition, 0))
    if jump < 2:
        return None
    # High confidence: shorter lead time = more certainty.
    confidence_pct = round(max(70, min(100, 100 - lead_minutes * 0.6)))
    if confidence_pct < 70:
        return None
    return {
        "fromCondition": current_condition,
        "toCondition": next_point["condition"],
        "fromLabel": "Rain" if current_condition == "rain" else {
            "sunny": "Sunny", "partlyCloudy": "Sunny Periods", "cloudy": "Cloudy", "rain": "Rain",
            "thunderstorm": "Thunderstorms", "blizzard": "Blizzard", "heatwave": "Hot",
        }.get(current_condition, current_condition),
        "toLabel": next_point["label"],
        "toIconCode": next_point["iconCode"],
        "toIconUrl": next_point["iconUrl"],
        "leadMinutes": lead_minutes,
        "startingAt": next_point["timestamp"],
        "confidencePct": confidence_pct,
    }


def weather_with_snapshot(nation, now=None):
    now = now or datetime.now(timezone.utc).timestamp()
    generated = nation_weather(nation, now)
    snapshot = SAMPLE_FORECASTS.get(str(nation.get("id") or "default"))
    snapshot_usable = (
        snapshot
        and snapshot.get("version") == SAMPLE_WEATHER_SNAPSHOT_VERSION
        and datetime.fromisoformat(snapshot["validUntil"]).timestamp() > now
    )
    if snapshot_usable and SAMPLE_COOLDOWN_BYPASS.get("active"):
        # A one-time cooldown bypass ignores the cached snapshot once, serving
        # a freshly generated forecast, then the bypass is consumed.
        SAMPLE_COOLDOWN_BYPASS["active"] = False
        return {**generated, "cooldownBypassed": True}
    if not snapshot_usable:
        return generated
    # Snapshot current weather is served alongside the forecast, refreshed by
    # the external cron every 10 minutes — bad weather rarely appears
    # suddenly, so a 10-minute-old observation is still representative.
    return {
        **generated,
        "currentGeneratedAt": snapshot.get("currentGeneratedAt") or snapshot["generatedAt"],
        "forecastGeneratedAt": snapshot["generatedAt"],
        "forecastValidUntil": snapshot["validUntil"],
        "current": snapshot["current"],
        "forecast": snapshot["forecast"],
        "hourlyForecast": snapshot["hourlyForecast"],
        "alerts": snapshot["alerts"],
    }


class RepositoryHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_json(200, {"ok": True})

    def do_HEAD(self):
        pathname = unquote(urlparse(self.path).path)
        if pathname in ("/api/leaderboard/nationality", "/api/leaderboard/weather"):
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            return
        super().do_HEAD()

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except json.JSONDecodeError:
            return None

    def is_leaderboard_api(self, pathname):
        return pathname == "/api/leaderboard" or pathname.startswith("/api/leaderboard/")

    def do_GET(self):
        pathname = unquote(urlparse(self.path).path)

        # Sample-only probe: lets api-config.js detect that this origin is the
        # local sample host and route API calls here instead of the Worker.
        if pathname == "/api/sample-probe":
            self.send_json(200, {"sample": True, "host": "dev-server"})
            return

        if pathname == "/api/leaderboard/weather/cooldown":
            self.handle_weather_cooldown()
            return

        if pathname == "/api/leaderboard/weather":
            self.handle_weather_get()
            return

        if pathname == "/api/leaderboard/nationality":
            self.handle_nationality_get()
            return

        if self.is_leaderboard_api(pathname):
            entries = read_entries()
            entries.sort(key=displayed_subscribers, reverse=True)

            if pathname == "/api/leaderboard/top50":
                self.send_json(200, entries[:50])
                return

            if pathname == "/api/leaderboard":
                self.send_json(200, entries)
                return

            user_id = pathname.rsplit("/", 1)[-1]
            entry = next((item for item in entries if str(item.get("userId") or item.get("id") or "") == user_id), None)
            if entry is None:
                self.send_json(404, {"error": "Leaderboard user not found"})
            else:
                self.send_json(200, entry)
            return

        if pathname == "/api/discord/me":
            self.send_json(200, {"session": None, "stats": None})
            return

        super().do_GET()

    def handle_weather_cooldown(self):
        if self.command == "POST":
            bypass = {"active": True, "createdAt": datetime.now(timezone.utc).isoformat()}
            SAMPLE_COOLDOWN_BYPASS.update(bypass)
            self.send_json(200, {
                "cooldownBypassArmed": True,
                "note": "The next weather read will ignore the forecast cooldown once, then this bypass is consumed.",
                "bypass": bypass,
            })
            return
        self.send_json(200, {"cooldownBypassArmed": bool(SAMPLE_COOLDOWN_BYPASS.get("active")), "bypass": SAMPLE_COOLDOWN_BYPASS})

    def handle_weather_get(self):
        entries = read_entries()
        seed_nations(entries)
        query = parse_qs(urlparse(self.path).query)
        refresh_mode = query.get("refresh", [""])[0]
        if refresh_mode in ("forecast", "current"):
            refreshed_at = datetime.now(timezone.utc).timestamp()
            nations = list(SAMPLE_NATIONS["nations"].values())
            results = []
            for nation in nations:
                previous = SAMPLE_FORECASTS.get(nation["id"])
                weather = nation_weather(nation, refreshed_at)
                if refresh_mode == "current":
                    # current-mode: ONLY refresh the live observation. The
                    # forecast timeline (daily + hourly) stays exactly as the
                    # last forecast refresh left it.
                    SAMPLE_FORECASTS[nation["id"]] = {
                        "version": SAMPLE_WEATHER_SNAPSHOT_VERSION,
                        "generatedAt": previous["generatedAt"] if previous else weather["generatedAt"],
                        "validUntil": previous["validUntil"] if previous else weather["forecastValidUntil"],
                        "forecast": previous["forecast"] if previous else weather["forecast"],
                        "hourlyForecast": previous["hourlyForecast"] if previous else weather["hourlyForecast"],
                        "alerts": previous["alerts"] if previous else weather["alerts"],
                        "current": weather["current"],
                        "currentGeneratedAt": weather["generatedAt"],
                    }
                    results.append({
                        "nationId": nation["id"],
                        "nationName": nation["name"],
                        "mode": refresh_mode,
                        "previousGeneratedAt": previous["generatedAt"] if previous else None,
                        "currentConditionChanged": bool(previous and previous.get("current") and previous["current"].get("condition") != weather["current"]["condition"]),
                        "currentCondition": weather["current"]["condition"],
                        "summary": "Current weather refreshed (forecast untouched)",
                        "changed": bool(previous and previous["current"].get("condition") != weather["current"]["condition"]),
                    })
                    continue
                # forecast-mode: refresh the full outlook. Perturbation seed
                # includes the previous snapshot's generatedAt, so every
                # refresh differs even within one 6-hour cycle or right after
                # a bypass.
                cycle = int(refreshed_at // (6 * 3600))
                refresh_index = previous["generatedAt"] if previous else "first"
                perturb_forecast(weather, f"{nation['id']}|cycle:{cycle}|prev:{refresh_index}")
                SAMPLE_FORECASTS[nation["id"]] = {
                    "version": SAMPLE_WEATHER_SNAPSHOT_VERSION,
                    "generatedAt": weather["generatedAt"],
                    "validUntil": weather["forecastValidUntil"],
                    "forecast": weather["forecast"],
                    "hourlyForecast": weather["hourlyForecast"],
                    "alerts": weather["alerts"],
                    "current": weather["current"],
                    "currentGeneratedAt": weather["generatedAt"],
                }
                results.append({
                    "nationId": nation["id"],
                    "nationName": nation["name"],
                    "mode": refresh_mode,
                    "previousGeneratedAt": previous["generatedAt"] if previous else None,
                    "currentConditionChanged": bool(previous and previous.get("current") and previous["current"].get("condition") != weather["current"]["condition"]),
                    "currentCondition": weather["current"]["condition"],
                    **describe_forecast_change(previous, weather),
                })
            self.send_json(200, {
                "refreshed": len(nations),
                "mode": refresh_mode,
                "refreshedAt": datetime.fromtimestamp(refreshed_at, timezone.utc).isoformat(),
                "nations": results,
            })
            return

        user_id = query.get("userId", [""])[0]
        requested_nation_id = query.get("nationId", [""])[0]
        nations = list(SAMPLE_NATIONS["nations"].values())
        directory = [{"id": nation["id"], "name": nation["name"]} for nation in nations]

        if user_id:
            nation_id = SAMPLE_NATIONS["memberships"].get(user_id, "default")
            nation = SAMPLE_NATIONS["nations"].get(nation_id, SAMPLE_NATIONS["nations"]["default"])
            self.send_json(200, {
                "userId": user_id,
                "nation": {"id": nation["id"], "name": nation["name"]},
                "weather": weather_with_snapshot(nation),
                "nations": directory,
            })
            return

        if requested_nation_id:
            nation = SAMPLE_NATIONS["nations"].get(requested_nation_id)
            if not nation:
                self.send_json(404, {"error": "Nationality not found"})
                return
            self.send_json(200, {
                "nation": {"id": nation["id"], "name": nation["name"]},
                "weather": weather_with_snapshot(nation),
                "nations": directory,
            })
            return

        self.send_json(200, {"nations": directory})

    def do_POST(self):
        pathname = unquote(urlparse(self.path).path)

        if pathname == "/api/leaderboard/weather/cooldown":
            self.handle_weather_cooldown()
            return

        if pathname == "/api/leaderboard/nationality":
            self.handle_nationality_post()
            return

        if not self.is_leaderboard_api(pathname):
            self.send_json(404, {"error": "Route not found"})
            return

        if pathname.endswith("/counter") or (pathname != "/api/leaderboard" and pathname != "/api/leaderboard/top50"):
            self.send_json(200, {"message": "Media counter incremented", "counter": {"value": 0}})
            return

        body = self.read_json_body()
        if body is None:
            self.send_json(400, {"error": "Invalid JSON body"})
            return

        name = body.get("name") or body.get("displayName") or body.get("username") or "Unknown"
        subscribers = body.get("subscribers", body.get("subscriberCount", body.get("subs", 0)))
        try:
            subscribers = float(subscribers)
        except (TypeError, ValueError):
            self.send_json(400, {"error": "Invalid subscribers value"})
            return

        entry = {
            "name": name,
            "image": body.get("image") or body.get("imageUrl") or body.get("avatarUrl"),
            "subscribers": subscribers,
            "growth": float(body.get("growth") or body.get("growthCount") or 0),
            "offlineduration": float(body.get("offlineduration") or 0),
            "userId": body.get("userId"),
        }
        entries = read_entries()
        user_id = body.get("userId")
        if user_id:
            entries = [item for item in entries if item.get("userId") != user_id]
        entries.append(entry)
        write_entries(entries)
        self.send_json(200, {"message": "Leaderboard entry added", "entry": entry})

    def do_PUT(self):
        self.do_POST()

    def sample_account(self):
        entries = read_entries()
        seed_nations(entries)
        ranked = sorted(entries, key=displayed_subscribers, reverse=True)
        parsed = urlparse(self.path)
        requested_id = unquote(parsed.query)
        from urllib.parse import parse_qs
        requested_id = parse_qs(parsed.query).get("nationUserId", [""])[0]
        account_entry = next((entry for entry in ranked if str(entry.get("userId") or entry.get("id") or "") == requested_id), None)
        if account_entry is None:
            account_entry = ranked[0] if ranked else None
        if account_entry is None:
            account_entry = {"userId": "sample-user", "name": "Sample User", "subscribers": 0}

        user_id = str(account_entry.get("userId") or account_entry.get("id") or "sample-user")
        SAMPLE_NATIONS["memberships"].setdefault(user_id, "default")
        return user_id, account_entry

    def nation_payload(self):
        entries = read_entries()
        seed_nations(entries)
        nations = []
        for nation in SAMPLE_NATIONS["nations"].values():
            nations.append({
                "id": nation["id"], "name": nation["name"],
                "ownerName": nation.get("ownerName"), "memberCount": nation_member_count(nation["id"]),
                "isDefault": nation["id"] == "default",
            })
        return nations

    def handle_nationality_get(self):
        nations = self.nation_payload()
        user_id, entry = self.sample_account()
        membership = SAMPLE_NATIONS["memberships"].get(user_id, "default")
        owned = next((nation for nation in SAMPLE_NATIONS["nations"].values() if nation.get("ownerId") == user_id), None)
        pending = SAMPLE_NATIONS["requests"].get(user_id)
        owner_requests = []
        if owned:
            owner_requests = [request for request in SAMPLE_NATIONS["requests"].values() if request["nationId"] == owned["id"]]

        account = {
            "userId": user_id,
            "username": entry.get("name") or entry.get("displayName") or "Sample User",
            "membership": membership,
            "ownedNationId": owned["id"] if owned else None,
            "subscriberCount": displayed_subscribers(entry),
            "canCreate": displayed_subscribers(entry) > 1000000 and membership == "default" and owned is None,
            "pendingRequest": pending,
            "ownerRequests": owner_requests,
        }
        self.send_json(200, {"nations": nations, "account": account})

    def handle_nationality_post(self):
        body = self.read_json_body()
        if body is None:
            self.send_json(400, {"error": "Invalid JSON body"})
            return

        entries = read_entries()
        seed_nations(entries)
        action = body.get("action")
        self.path = self.path + ("&" if "?" in self.path else "?") + "nationUserId=" + str(body.get("nationUserId", ""))
        user_id, entry = self.sample_account()
        username = entry.get("name") or entry.get("displayName") or "Sample User"
        membership = SAMPLE_NATIONS["memberships"].get(user_id, "default")
        owned = next((nation for nation in SAMPLE_NATIONS["nations"].values() if nation.get("ownerId") == user_id), None)

        if action == "create":
            name = re.sub(r"\\s+", " ", str(body.get("name", "")).strip())
            if len(name) < 2 or len(name) > 32:
                self.send_json(400, {"error": "Nationality name must be 2 to 32 characters"})
                return
            if displayed_subscribers(entry) <= 1000000:
                self.send_json(403, {"error": "You need more than 1,000,000 displayed subscribers to create a nationality"})
                return
            if membership != "default" or owned:
                self.send_json(409, {"error": "You already belong to or own a nationality"})
                return
            if any(nation["name"].lower() == name.lower() for nation in SAMPLE_NATIONS["nations"].values()):
                self.send_json(409, {"error": "That nationality name is already in use"})
                return
            nation_id = "nation_" + uuid.uuid4().hex[:12]
            nation = {"id": nation_id, "name": name, "ownerId": user_id, "ownerName": username, "createdAt": datetime.now(timezone.utc).isoformat()}
            SAMPLE_NATIONS["nations"][nation_id] = nation
            SAMPLE_NATIONS["memberships"][user_id] = nation_id
            SAMPLE_NATIONS["requests"].pop(user_id, None)
            self.send_json(201, {"nation": nation})
            return

        if action == "request":
            nation_id = str(body.get("nationId", ""))
            nation = SAMPLE_NATIONS["nations"].get(nation_id)
            if not nation or nation_id == "default":
                self.send_json(404, {"error": "Nationality not found"})
                return
            if membership == nation_id:
                self.send_json(409, {"error": "You already belong to this nationality"})
                return
            if owned:
                self.send_json(409, {"error": "A nationality owner cannot request membership in another nationality"})
                return
            if user_id in SAMPLE_NATIONS["requests"]:
                self.send_json(409, {"error": "You already have a pending nationality request"})
                return
            request = {"userId": user_id, "username": username, "nationId": nation_id, "requestedAt": datetime.now(timezone.utc).isoformat()}
            SAMPLE_NATIONS["requests"][user_id] = request
            self.send_json(201, {"request": request})
            return

        if action in ("approve", "reject"):
            requester_id = str(body.get("userId", ""))
            if not owned:
                self.send_json(403, {"error": "Only a nationality owner can review requests"})
                return
            request = SAMPLE_NATIONS["requests"].get(requester_id)
            if not request or request["nationId"] != owned["id"]:
                self.send_json(404, {"error": "Pending request not found"})
                return
            if action == "approve":
                SAMPLE_NATIONS["memberships"][requester_id] = owned["id"]
            SAMPLE_NATIONS["requests"].pop(requester_id, None)
            self.send_json(200, {"userId": requester_id, "nationId": owned["id"], "action": action})
            return

        if action == "leave":
            if membership == "default":
                self.send_json(409, {"error": "You are already in the default nationality"})
                return
            if owned:
                self.send_json(409, {"error": "Nationality owners cannot leave their own nationality"})
                return
            SAMPLE_NATIONS["memberships"][user_id] = "default"
            SAMPLE_NATIONS["requests"].pop(user_id, None)
            self.send_json(200, {"membership": "default"})
            return

        if action == "cancel-request":
            if user_id not in SAMPLE_NATIONS["requests"]:
                self.send_json(404, {"error": "Pending request not found"})
                return
            SAMPLE_NATIONS["requests"].pop(user_id, None)
            self.send_json(200, {"cancelled": True})
            return

        self.send_json(400, {"error": "Unknown nationality action"})

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), RepositoryHandler)
    # Serve keep-alive HTTP/1.1 explicitly, and never let a request hang the
    # handler thread pool: SimpleHTTPRequestHandler on HTTP/1.0 closes each
    # connection, but a client (or the browser shim) holding a half-open
    # connection can stall a socket for minutes. A short timeout plus
    # protocol_version 1.1 keeps keep-alive working without freezes.
    server.timeout = 30
    RepositoryHandler.protocol_version = "HTTP/1.1"
    RepositoryHandler.timeout = 30
    print("Repository hosted at http://localhost:{}/".format(PORT), flush=True)
    print("Leaderboard API available at http://localhost:{}/api/leaderboard".format(PORT), flush=True)
    server.serve_forever()
