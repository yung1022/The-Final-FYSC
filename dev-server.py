import json
import mimetypes
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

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
    return float(entry.get("subscribers", entry.get("subscriberCount", 0)) or 0)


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

    def do_POST(self):
        pathname = unquote(urlparse(self.path).path)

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

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), RepositoryHandler)
    print("Repository hosted at http://localhost:{}/".format(PORT), flush=True)
    print("Leaderboard API available at http://localhost:{}/api/leaderboard".format(PORT), flush=True)
    server.serve_forever()
