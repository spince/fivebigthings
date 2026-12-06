import base64
import binascii
import hashlib
import json
import mimetypes
import os
import random
import re
from datetime import date, timedelta
from pathlib import Path

from flask import Flask, Response, jsonify, request

ROOT = Path(__file__).parent
STATIC_ROOT = ROOT / "static"
ASSETS = {
    path.relative_to(ROOT).as_posix(): path.read_bytes()
    for path in STATIC_ROOT.rglob("*") if path.is_file()
}
app = Flask(__name__, static_folder=None)

# Cache-busting, automatically. /static/* is served immutable for a year, so a
# changed file needs a new URL. Pages and sw.js reference plain /static/...
# paths; at startup every such reference gets ?v=<hash of that file's bytes>,
# and the service worker's VERSION becomes a hash of its own rewritten shell.
# Edit a file and its URL changes on the next deploy — never write ?v= by hand.
ASSET_HASH = {key: hashlib.sha256(body).hexdigest()[:10] for key, body in ASSETS.items()}
STATIC_REF = re.compile(r"/(static/[\w./-]+)(?![\w./-]|\?)")


def versioned(text):
    return STATIC_REF.sub(
        lambda m: f"{m.group(0)}?v={ASSET_HASH[m.group(1)]}" if m.group(1) in ASSET_HASH else m.group(0),
        text,
    )


def render_service_worker():
    body = versioned(ASSETS["static/sw.js"].decode("utf-8"))
    build = hashlib.sha256(body.encode("utf-8")).hexdigest()[:10]
    return body.replace("__ASSET_VERSION__", build).encode("utf-8")


PAGES = {
    key: versioned(ASSETS[key].decode("utf-8")).encode("utf-8")
    for key in ("static/index.html", "static/junior.html", "static/globe.html", "static/offline.html", "static/manifest.webmanifest")
}
PAGES["static/sw.js"] = render_service_worker()

# Question data lives in data/, never static/: everything under static/ is
# public at /static/..., and the calendar holds every future round with its
# answers. The APIs below serve one day at a time instead.
DATA_ROOT = ROOT / "data"
QUESTION_CALENDAR = json.loads((DATA_ROOT / "question-calendar.json").read_bytes())
JUNIOR_QUESTIONS = json.loads((DATA_ROOT / "junior-questions.json").read_bytes())

PRACTICE_QUESTIONS = [
    {"id":"moon","type":"number","title":"The long way to the Moon","prompt":"About how many miles away is the Moon on average?","unit":"miles","answer":238855,"explanation":"The average Earth–Moon distance is about 238,855 miles."},
    {"id":"everest","type":"number","title":"Above the clouds","prompt":"How many feet tall is Mount Everest?","unit":"feet","answer":29032,"explanation":"Mount Everest is about 29,032 feet above sea level."},
    {"id":"speedlight","type":"number","title":"Speed of light","prompt":"About how many miles per second does light travel in a vacuum?","unit":"miles per second","answer":186282,"explanation":"Light travels about 186,282 miles per second in a vacuum."},
    {"id":"amazon","type":"percent","title":"A river basin","prompt":"About what percentage of the world's known species are found in the Amazon rainforest?","unit":"%","answer":10,"explanation":"The Amazon is home to an estimated 10% of known species."},
    {"id":"practice-coordinates","type":"map","title":"Pinpoint the place","prompt":"Drop a pin near the Great Pyramid of Giza, Egypt.","unit":"km","answer":{"lat":29.9792,"lng":31.1342},"explanation":"The Great Pyramid is at about 29.979° N, 31.134° E."},
]

@app.get("/")
def index():
    return Response(PAGES["static/index.html"], mimetype="text/html")

@app.get("/static/<path:asset_path>")
def static_asset(asset_path):
    key = f"static/{asset_path}"
    content = ASSETS.get(key)
    if content is None:
        return "Not found", 404
    response = Response(content, mimetype=mimetypes.guess_type(key)[0] or "application/octet-stream")
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response

@app.after_request
def prevent_api_caching(response):
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    elif request.path in {"/", "/junior", "/globe", "/sw.js", "/manifest.webmanifest", "/offline.html"}:
        response.headers["Cache-Control"] = "no-cache"
    return response

def requested_day():
    """Resolve which day's round to serve.

    The client passes its local calendar date as ?date=YYYY-MM-DD so the
    daily round rolls over at the player's local midnight, not UTC
    midnight. Real timezones run UTC-12 to UTC+14, so a genuine local date
    is always within one day of the server's UTC date; anything further
    out is a moved clock, and it is rejected rather than served so future
    rounds can't be peeked at by changing the device date.
    Returns (day, None) on success or (None, error_response).
    """
    raw = request.args.get("date")
    if raw is None:
        return date.today(), None
    try:
        day = date.fromisoformat(raw)
    except ValueError:
        return None, (jsonify({"error": "Invalid date."}), 400)
    today = date.today()
    if day < today - timedelta(days=1) or day > today + timedelta(days=1):
        return None, (jsonify({"error": "Date out of range."}), 400)
    return day, None


@app.get("/api/daily")
def daily():
    day, error = requested_day()
    if error is not None:
        return error
    day = day.isoformat()
    questions = QUESTION_CALENDAR.get(day)
    if questions is None:
        return jsonify({"error": "That round is not scheduled yet.", "date": day}), 503
    return jsonify({"date": day, "questions": questions})

# Practice serves whole past daily rounds (MB-109), so it grows by a round
# a day instead of replaying one fixed set. Only rounds that are past for
# every player qualify: /api/daily accepts a client date up to a day either
# side of the server's UTC date, so a round is safely past only once it is
# two days behind. Whole rounds keep the slot structure (four number
# questions, then a map pin; the first two shown as choice cards).
PRACTICE_MIN_AGE_DAYS = 2
# The rounds a browser has played this cycle travel as a compact token: a
# bitmask of day offsets from PRACTICE_EPOCH, base64url-encoded (about one
# character per six days of calendar). The server builds it; the client only
# stores it and sends it back, so the whole cycle is tracked however long the
# calendar grows.
PRACTICE_EPOCH = date(2026, 10, 22)  # the calendar's first day; never move it
PRACTICE_TOKEN_MAX = 4096  # characters: ~24,000 days, far beyond the calendar


def practice_dates(today):
    cutoff = (today - timedelta(days=PRACTICE_MIN_AGE_DAYS)).isoformat()
    return [day for day in QUESTION_CALENDAR if day <= cutoff]


def decode_seen(token):
    token = token[:PRACTICE_TOKEN_MAX]
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
    except (ValueError, binascii.Error):
        return set()
    return {
        (PRACTICE_EPOCH + timedelta(days=i)).isoformat()
        for i in range(len(raw) * 8)
        if raw[i >> 3] >> (i & 7) & 1
    }


def encode_seen(days):
    offsets = [(date.fromisoformat(day) - PRACTICE_EPOCH).days for day in days]
    offsets = [i for i in offsets if i >= 0]
    if not offsets:
        return ""
    bits = bytearray(max(offsets) // 8 + 1)
    for i in offsets:
        bits[i >> 3] |= 1 << (i & 7)
    return base64.urlsafe_b64encode(bytes(bits)).decode().rstrip("=")


@app.get("/api/practice")
def practice():
    # ?seen=<token> is this browser's current cycle and ?last= the round it
    # just played. A fresh round comes from the unseen ones; once all are
    # seen, a new cycle starts (never with the round just played) and the
    # returned token holds only that round.
    eligible = practice_dates(date.today())
    seen = decode_seen(request.args.get("seen", "")) & set(eligible)
    last = request.args.get("last")
    unseen = [day for day in eligible if day not in seen]
    pool = unseen or [day for day in eligible if day != last] or eligible
    if not pool:
        return jsonify({"questions": PRACTICE_QUESTIONS, "date": None, "seen": ""})
    day = random.choice(pool)
    cycle = (seen if unseen else set()) | {day}
    return jsonify({"questions": QUESTION_CALENDAR[day], "date": day, "seen": encode_seen(cycle)})


@app.get("/junior")
def junior():
    return Response(PAGES["static/junior.html"], mimetype="text/html")


@app.get("/globe")
def globe():
    return Response(PAGES["static/globe.html"], mimetype="text/html")


@app.get("/sw.js")
def service_worker():
    # Served from the root so its scope is the whole origin; static files are
    # loaded into ASSETS at startup, so the bytes live under static/sw.js.
    response = Response(PAGES["static/sw.js"], mimetype="application/javascript")
    response.headers["Service-Worker-Allowed"] = "/"
    return response


@app.get("/manifest.webmanifest")
def manifest():
    return Response(PAGES["static/manifest.webmanifest"], mimetype="application/manifest+json")


@app.get("/offline.html")
def offline():
    return Response(PAGES["static/offline.html"], mimetype="text/html")


@app.get("/api/junior")
def junior_daily():
    day, error = requested_day()
    if error is not None:
        return error
    return jsonify({"date": day.isoformat(), "questions": JUNIOR_QUESTIONS["daily"]})


@app.get("/api/junior-practice")
def junior_practice():
    return jsonify({"questions": JUNIOR_QUESTIONS["practice"]})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8000")), debug=os.environ.get("DEBUG") == "1")
