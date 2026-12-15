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


def weather_for_moment(nation, timestamp, seed_key):
    nation_id = str(nation.get("id") or "default")
    nation_seed = int.from_bytes(hashlib.sha256(nation_id.encode()).digest()[:4], "big")
    climates = [
        {"name": "Tropical", "base": 27, "amplitude": 3, "rain": 0.44},
        {"name": "Arid", "base": 29, "amplitude": 11, "rain": 0.08},
        {"name": "Temperate", "base": 14, "amplitude": 14, "rain": 0.29},
        {"name": "Continental", "base": 8, "amplitude": 22, "rain": 0.31},
        {"name": "Polar", "base": -8, "amplitude": 18, "rain": 0.35},
    ]
    climate = climates[nation_seed % len(climates)]
    southern = bool((nation_seed >> 4) & 1)
    moment = datetime.fromtimestamp(timestamp, timezone.utc)
    seasonal = math.cos(2 * math.pi * (moment.timetuple().tm_yday - 172) / 365) * (-1 if southern else 1)
    seed = int.from_bytes(hashlib.sha256(f"{nation_id}|{seed_key}".encode()).digest()[:8], "big")
    rng = random.Random(seed)
    temperature = climate["base"] + climate["amplitude"] * seasonal + (rng.random() - 0.5) * 9
    humidity = round(max(20, min(98, 30 + rng.random() * 65)))
    wind = round(5 + rng.random() * 58)
    moisture = max(0.02, min(0.88, climate["rain"] + ((humidity - 50) / 100) * 0.35 + rng.random() * 0.18 - 0.07))
    thunder = max(0, min(0.88, ((temperature - 12) / 25) * (humidity / 100) * moisture * 1.8)) if temperature > 12 else 0
    blizzard = max(0, min(0.9, ((-temperature - 1) / 18) * (wind / 65) * moisture * 2.2)) if temperature < -1 else 0
    roll = rng.random()

    if temperature < -1 and roll < blizzard:
        condition = "blizzard"
    elif temperature > 12 and roll < thunder:
        condition = "thunderstorm"
    elif roll < moisture:
        condition = "snow" if temperature < 1 else "rain"
    elif humidity > 83 and rng.random() < 0.45:
        condition = "fog"
    elif humidity > 68 or rng.random() < 0.48:
        condition = "cloudy"
    else:
        condition = "sunny"

    labels = {"sunny": "Sunny", "cloudy": "Cloudy", "rain": "Rain", "snow": "Snow", "fog": "Fog", "thunderstorm": "Thunderstorm", "blizzard": "Blizzard"}
    return {
        "condition": condition, "label": labels[condition],
        "temperatureC": round(temperature), "windKph": wind,
        "humidityPct": humidity, "rainChancePct": round(moisture * 100),
        "eventChances": {"thunderstorm": round(thunder * 100), "blizzard": round(blizzard * 100)},
        "climate": climate["name"], "date": moment.date().isoformat(),
    }


def nation_weather(nation, now=None):
    now = now or datetime.now(timezone.utc).timestamp()
    nation_id = str(nation.get("id") or "default")
    hour_slot = int(now // 3600)
    current = weather_for_moment(nation, now, f"hour:{hour_slot}")
    now_date = datetime.fromtimestamp(now, timezone.utc).date()
    day_start = datetime.combine(now_date, datetime.min.time(), timezone.utc).timestamp()
    forecast = []
    alerts = []
    forecast_cycle = int(now // (6 * 3600))
    for day_offset in range(9):
        timestamp = day_start + day_offset * 86400 + 12 * 3600
        forecast_day = datetime.fromtimestamp(timestamp, timezone.utc).date().isoformat()
        item = weather_for_moment(nation, timestamp, f"forecast:{forecast_day}:{forecast_cycle}")
        item["dayOffset"] = day_offset
        item["confidencePct"] = round(max(42, min(91, 91 - day_offset * 5.5)))
        forecast.append(item)
        if day_offset <= 2:
            for event, probability in item["eventChances"].items():
                if probability >= 20:
                    alerts.append({
                        "event": event,
                        "label": "Blizzard" if event == "blizzard" else "Thunderstorm",
                        "probabilityPct": probability,
                        "date": item["date"],
                        "dayOffset": day_offset,
                    })
    alerts.sort(key=lambda alert: (alert["dayOffset"], -alert["probabilityPct"]))
    return {
        "nationId": nation_id, "nationName": nation.get("name") or "Default",
        "generatedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(),
        "validUntil": datetime.fromtimestamp((hour_slot + 1) * 3600, timezone.utc).isoformat(),
        "current": current, "forecast": forecast, "alerts": alerts,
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

    def handle_weather_get(self):
        entries = read_entries()
        seed_nations(entries)
        query = parse_qs(urlparse(self.path).query)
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
                "weather": nation_weather(nation),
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
                "weather": nation_weather(nation),
                "nations": directory,
            })
            return

        self.send_json(200, {
            "nations": [
                {"id": nation["id"], "name": nation["name"], "weather": nation_weather(nation)}
                for nation in nations
            ],
        })

    def do_POST(self):
        pathname = unquote(urlparse(self.path).path)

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
    print("Repository hosted at http://localhost:{}/".format(PORT), flush=True)
    print("Leaderboard API available at http://localhost:{}/api/leaderboard".format(PORT), flush=True)
    server.serve_forever()
