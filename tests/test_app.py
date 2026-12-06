"""Route, API, and content-integrity tests for fivebigthings.app.

These guard the promises the app makes: every page route answers, the daily
round can never be served from a cache, the service worker is root-scoped,
and the question calendar is complete and gap-free.
"""
import hashlib
import json
import re
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import app as app_module  # noqa: E402

app = app_module.app

client = app.test_client()


def test_pages_return_200():
    for path in ["/", "/junior", "/globe", "/offline.html"]:
        resp = client.get(path)
        assert resp.status_code == 200, path
        assert b"</html>" in resp.data, path


def test_service_worker_is_root_scoped_and_uncached():
    resp = client.get("/sw.js")
    assert resp.status_code == 200
    assert resp.headers.get("Service-Worker-Allowed") == "/"
    assert "no-cache" in resp.headers.get("Cache-Control", "")


def test_manifest_is_valid_and_icons_exist():
    resp = client.get("/manifest.webmanifest")
    assert resp.status_code == 200
    assert resp.headers["Content-Type"].startswith("application/manifest+json")
    manifest = json.loads(resp.data)
    assert manifest["name"]
    for icon in manifest["icons"]:
        assert (ROOT / icon["src"].split("?")[0].lstrip("/")).exists(), icon["src"]


def test_daily_api_shape_and_no_store(monkeypatch):
    class ScheduledDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 10, 22)

    monkeypatch.setattr(app_module, "date", ScheduledDate)
    resp = client.get("/api/daily")
    assert resp.status_code == 200
    assert resp.headers.get("Cache-Control") == "no-store"
    payload = resp.get_json()
    assert payload["date"]
    assert len(payload["questions"]) == 5


def _pin_today(monkeypatch, year=2026, month=10, day=22):
    class PinnedDate(date):
        @classmethod
        def today(cls):
            return cls(year, month, day)

    monkeypatch.setattr(app_module, "date", PinnedDate)


def test_daily_serves_client_local_date_within_one_day(monkeypatch):
    _pin_today(monkeypatch, day=15, month=11)  # server (UTC) day: 2026-11-15
    for client_day in ["2026-11-14", "2026-11-15", "2026-11-16"]:
        resp = client.get(f"/api/daily?date={client_day}")
        assert resp.status_code == 200, client_day
        payload = resp.get_json()
        assert payload["date"] == client_day
        assert len(payload["questions"]) == 5


def test_daily_rejects_dates_outside_the_timezone_window(monkeypatch):
    _pin_today(monkeypatch, day=15, month=11)
    # All of these are real scheduled rounds — they must still be refused,
    # so a moved device clock cannot peek at future questions.
    for client_day in ["2026-11-13", "2026-11-17", "2026-12-25", "2027-01-19"]:
        resp = client.get(f"/api/daily?date={client_day}")
        assert resp.status_code == 400, client_day


def test_daily_rejects_malformed_date(monkeypatch):
    _pin_today(monkeypatch)
    for bad in ["banana", "2026-13-01", "10/22/2026", ""]:
        resp = client.get(f"/api/daily?date={bad}")
        assert resp.status_code == 400, bad


def test_junior_echoes_client_local_date(monkeypatch):
    _pin_today(monkeypatch, day=15, month=11)
    resp = client.get("/api/junior?date=2026-11-14")
    assert resp.status_code == 200
    assert resp.get_json()["date"] == "2026-11-14"
    resp = client.get("/api/junior?date=2026-12-25")
    assert resp.status_code == 400


def test_practice_and_junior_apis_return_five():
    for path in ["/api/practice", "/api/junior", "/api/junior-practice"]:
        resp = client.get(path)
        assert resp.status_code == 200, path
        assert len(resp.get_json()["questions"]) == 5, path


def test_junior_country_pins_are_wired():
    # Junior country pins score by the border, not the center (the Globe
    # trainer's law, PR #41): the APIs must carry each map question's
    # GLOBE_BORDERS id, the ids must exist in the shipped border data,
    # and the Junior page must load the borders before its script scores
    # with the country-aware strategy.
    daily = client.get("/api/junior").get_json()["questions"]
    practice = client.get("/api/junior-practice").get_json()["questions"]
    by_id = {q["id"]: q for q in daily + practice}
    assert by_id["jr-kangaroo"]["country"] == "aus"
    assert by_id["jr-panda"]["country"] == "chn"
    borders = (ROOT / "static" / "globe-borders.js").read_text()
    for cid in ("aus", "chn"):
        assert f'"{cid}"' in borders
    html = (ROOT / "static" / "junior.html").read_text()
    assert html.index("/static/globe-borders.js") < html.index("/static/junior.js")
    junior = (ROOT / "static" / "junior.js").read_text()
    assert "scoreJuniorQuestion" in junior


def test_static_assets_are_immutable():
    resp = client.get("/static/style.css")
    assert resp.status_code == 200
    assert "immutable" in resp.headers.get("Cache-Control", "")


STATIC_SOURCES = ["index.html", "junior.html", "globe.html", "offline.html", "sw.js", "manifest.webmanifest"]
SERVED = {"/": "index.html", "/junior": "junior.html", "/globe": "globe.html", "/offline.html": "offline.html",
          "/sw.js": "sw.js", "/manifest.webmanifest": "manifest.webmanifest"}


def test_sources_never_hand_version_static_urls():
    # app.py stamps ?v=<content hash> at startup; a hand-written ?v= would go stale.
    for name in STATIC_SOURCES:
        text = (ROOT / "static" / name).read_text()
        assert not re.search(r"/static/[\w./-]+\?v=", text), f"remove the hand-written ?v= in static/{name}"


def test_served_static_urls_carry_their_content_hash():
    for path, name in SERVED.items():
        body = client.get(path).get_data(as_text=True)
        refs = re.findall(r"/(static/[\w./-]+)\?v=(\w+)", body)
        source_refs = re.findall(r"/(static/[\w./-]+)", (ROOT / "static" / name).read_text())
        assert len(refs) == len([r for r in source_refs if (ROOT / r).is_file()]), path
        for asset, version in refs:
            assert version == hashlib.sha256((ROOT / asset).read_bytes()).hexdigest()[:10], (path, asset)


def test_service_worker_version_tracks_the_shell(monkeypatch):
    body = client.get("/sw.js").get_data(as_text=True)
    version = re.search(r"const VERSION = 'fbt-(\w+)'", body).group(1)
    assert version != "__ASSET_VERSION__" and "__ASSET_VERSION__" not in body
    # Changing any shell file must change the service worker's VERSION.
    monkeypatch.setitem(app_module.ASSET_HASH, "static/engine.js", "changed000")
    changed = app_module.render_service_worker().decode("utf-8")
    assert re.search(r"const VERSION = 'fbt-(\w+)'", changed).group(1) != version


def test_question_calendar_is_complete():
    # Contiguous from launch day with five questions a day. The length is a
    # floor, not an exact count, so banking the next runway (Apr 20, 2027 on)
    # does not break this test; the calendar may grow but never shrink below
    # the 180 days banked through 2027-04-19.
    calendar = json.loads((ROOT / "data" / "question-calendar.json").read_text())
    days = sorted(calendar)
    assert len(days) >= 180, f"calendar shrank to {len(days)} days"
    start = date(2026, 10, 22)
    for i, day in enumerate(days):
        expected = (start + timedelta(days=i)).isoformat()
        assert day == expected, f"gap or drift at {day}, expected {expected}"
    for day in days:
        assert len(calendar[day]) == 5, f"{day} does not have 5 questions"
    prompts = [q["prompt"] for day in days for q in calendar[day]]
    assert len(prompts) == 5 * len(days)
    assert len(set(prompts)) == len(prompts), "duplicate questions in the calendar"


def test_map_variant_note_is_cornered_and_dismissible():
    # The variant pill (PR #53) shipped centered over the flat map —
    # on the Pacific-centred map it sat on Asia, where pins land —
    # with no way to move it. Contract: the note lives in a corner,
    # never intercepts taps itself, and carries a wired dismiss button.
    view = (ROOT / "static" / "question-view.js").read_text()
    assert 'data-role="variant-close"' in view, "variant note has no dismiss button"
    assert "variantNoteEl.remove()" in view, "dismiss button is not wired to remove the note"
    css = (ROOT / "static" / "globe.css").read_text()
    note_rule = re.search(r"\.map-variant-note\{([^}]*)\}", css).group(1)
    assert "left:50%" not in note_rule and "translateX(-50%)" not in note_rule, "variant note is centered over the map again"
    assert "pointer-events:none" in note_rule, "variant note would intercept pin taps"
    close_rule = re.search(r"\.map-variant-close\{([^}]*)\}", css).group(1)
    assert "pointer-events:auto" in close_rule, "dismiss button cannot be tapped"
    # On narrow phones the note wraps to nearly full width; it must sit
    # on its own row above the NASA credit (bottom:8px), not cover it.
    mobile = css[css.index("@media"):]
    mobile_note = re.search(r"\.map-variant-note\{([^}]*)\}", mobile).group(1)
    bottom = int(re.search(r"bottom:(\d+)px", mobile_note).group(1))
    assert bottom >= 24, "mobile variant note would cover the NASA credit"


def test_globe_mount_falls_back_when_the_globe_never_becomes_ready():
    # globe.gl keeps its scene invisible until the globe layer reports
    # ready (texture loaded). When that signal never arrives, nothing
    # throws, so the mount's synchronous fallbacks (no WebGL, no Globe
    # global, zero-size canvas) never fire and the player gets an
    # empty dark shell — the Dec 4, 2026 trainer report. Contract:
    # mountMap hooks the readiness signal and stands a timed watch
    # that drops to the flat tier if readiness never comes.
    view = (ROOT / "static" / "question-view.js").read_text()
    assert ".onGlobeReady(" in view, "globe readiness is not hooked"
    assert "if (!globeReady" in view and "enableFlat()" in view, "no readiness watchdog falls back to flat"
    assert "clearTimeout(readyTimer)" in view, "readiness watch is not stood down on ready/destroy"


def test_slow_globe_texture_waits_instead_of_going_flat():
    # Dec 5, 2026: on a cold cache the multi-MB NASA texture took longer
    # than the readiness watch, so trainer step 1 dropped to the flat
    # map while steps 3 and 5 (warm cache) got the globe. The flat tier
    # draws the same image, so falling back mid-download gains nothing.
    # Contract: fall back only once the texture has downloaded (a
    # resource-timing entry) or a hard cap passes; show a loading state
    # meanwhile; and preload the texture on the trainer page.
    view = (ROOT / "static" / "question-view.js").read_text()
    assert "performance.getEntriesByName(texture)" in view, "watch no longer checks whether the texture is still downloading"
    assert "GLOBE_READY_CAP_MS" in view, "no hard cap on waiting for the globe"
    assert "classList.add('globe-loading')" in view and "classList.remove('globe-loading')" in view, "no globe loading state"
    page = (ROOT / "static" / "globe.html").read_text()
    globe_js = (ROOT / "static" / "globe.js").read_text()
    texture = re.search(r"const EARTH = '([^']+)'", globe_js).group(1)
    assert f'rel="preload" as="image" crossorigin="anonymous" href="{texture}"' in page, "trainer page does not preload the globe texture"

def test_late_globe_ready_does_not_overwrite_flat_instructions():
    # Copilot review on PR #63: if the texture finishes after the
    # 25-second cap, enableFlat() has already hidden the globe, but
    # globe.gl can still fire onGlobeReady afterwards — without a
    # guard that callback replaced the flat instructions with the
    # globe caption. Contract: the readiness callback returns early
    # when the view is destroyed or the tier is no longer 'globe',
    # before any UI update.
    view = (ROOT / "static" / "question-view.js").read_text()
    ready = view[view.index(".onGlobeReady("):]
    ready = ready[:ready.index("});")]
    guard = ready.index("if (viewDestroyed || tier !== 'globe') return;")
    assert guard < ready.index("setInstruction(caption)"), "late-ready guard runs after the caption overwrite"
    assert guard < ready.index("classList.remove('globe-loading')"), "late-ready guard runs after the loading-state update"


def test_globe_watch_allows_grace_after_texture_download_completes():
    # Copilot re-review on PR #63: a resource-timing entry marks
    # download completion, not decoding or globe initialisation. The
    # old watch fell back at its first 6 s check if the texture had
    # finished at 5.9 s, even though onGlobeReady at 6.1 s was a
    # healthy load. Contract: the watch records when it first sees
    # the completed download and only falls back once a stall grace
    # period has elapsed since then (the 25 s hard cap still applies).
    view = (ROOT / "static" / "question-view.js").read_text()
    assert "GLOBE_READY_STALL_MS" in view, "no post-download stall grace period"
    watch = view[view.index("const watchReady"):]
    watch = watch[:watch.index("if (!globeReady)")]
    assert "downloadedAt" in watch, "watch does not record when the download was first seen complete"
    assert "now - downloadedAt >= GLOBE_READY_STALL_MS) { enableFlat();" in watch, "watch falls back on the first completed-download sample, not after the stall grace"


def test_trainer_copy_follows_the_mounted_tier():
    # The trainer's step copy is written for the 3D globe ("turned to
    # the country and zoomed in", "Still zoomed in on …"), but when
    # the mount falls back to the flat tier the player sees the whole
    # world with the country marked — the copy must not claim a zoom
    # that isn't there (verified live Dec 4, 2026, after PR #57 made
    # the fallback reachable). Contract: mountMap reports the flat
    # tier through onTier, and the zoom steps rewrite their subs.
    view = (ROOT / "static" / "question-view.js").read_text()
    assert "onTier = null" in view, "mountMap has no tier callback"
    flat = view[view.index("function enableFlat()"):]
    assert "onTier('flat')" in flat, "the flat fallback does not report its tier"
    # The caption bar already speaks for the flat study view itself.
    assert "Study the view — the country is in this region" in flat, "flat study caption regressed"
    # One tier further down (Copilot review): if the map image itself
    # fails, enableCoordinates hides the flat map — it must report
    # that too, or the flat wording claims a map that isn't there.
    coords = view[view.index("function enableCoordinates()"):]
    assert "onTier('coords')" in coords, "the coordinate fallback does not report its tier"
    globe = (ROOT / "static" / "globe.js").read_text()
    assert "The globe is turned to the country and zoomed in" in globe, "globe-tier step 1 copy changed"
    assert "The country is marked on the map. Where in the world are we?" in globe, "no flat-tier step 1 copy"
    assert "Still zoomed in on" in globe, "globe-tier step 3 copy changed"
    assert "The whole world is on the map — no zoom." in globe, "no flat-tier step 3 copy"
    assert "The map won't load on this device — enter the coordinates of" in globe, "no coordinate-tier step 3 copy"
    assert globe.count("onTier: (tier)") == 2, "both zoom steps must follow the mounted tier"


def test_question_data_is_not_publicly_downloadable():
    # The calendar holds every future round with its answers; serving it
    # would let anyone skip the /api/daily date window and read ahead.
    for path in ["/static/question-calendar.json", "/static/junior-questions.json"]:
        assert client.get(path).status_code == 404, path
    for key in app_module.ASSETS:
        assert not key.endswith(("question-calendar.json", "junior-questions.json")), key


def test_junior_hints_show_only_on_request():
    # The "Think of it like this" comparison used to render under every
    # Junior prompt and often gave the answer away; hints now appear
    # only from the Hint button. Contract: the question markup carries
    # no comparison, and the comparison is the first rung of the ladder.
    js = (ROOT / "static" / "junior.js").read_text()
    render = js[js.index("$('#question-area').innerHTML"):js.index("const area = $('#answer-area')")]
    assert "comparison" not in render, "the comparison renders with the question again"
    ladder = js[js.index("const ladder = ["):]
    assert ladder.index("q.junior.comparison") < ladder.index("q.hint"), "comparison is not the first hint"
    assert 'class="hint-box hidden"' in js, "the hint box is visible before a hint is asked for"


# ---- MB-099: client bug fixes from Issue #65 Phase 1a ----

def test_share_confirms_on_the_pressed_button():
    # The lock screen's button is #resume-share; shareScore() used to read
    # only #share-button, so a successful share threw on null and showed
    # "Could not share just now". Contract: callers pass the pressed
    # button, and the fallback lookup includes #resume-share.
    js = (ROOT / "static" / "app.js").read_text()
    share = js[js.index("async function shareScore("):js.index("function mapReveal(")]
    assert "const button = $('#share-button')" not in share, "shareScore reads only #share-button again"
    assert "$('#resume-share')" in share, "lock-screen button is not a share target"
    assert "button.textContent" not in share, "share writes to a button that may be null"
    assert "shareScore(saved.score, saved.breakdown, 'daily', e.currentTarget)" in js, "lock screen does not pass its button"


def test_only_mode_buttons_switch_modes():
    # The Junior/Globe nav links are anchors without data-mode; a listener
    # on every .nav-link fired loadMode(undefined) and /api/practice.
    js = (ROOT / "static" / "app.js").read_text()
    assert "querySelectorAll('button.nav-link[data-mode]').forEach((b) => b.onclick" in js
    assert "querySelectorAll('.nav-link').forEach((b) => b.onclick" not in js, "nav listener is unscoped again"


def test_load_mode_handles_failures_and_stale_responses():
    # A failed /api/daily or /api/practice left the question area blank,
    # and a slow response could overwrite a newer mode switch.
    js = (ROOT / "static" / "app.js").read_text()
    load = js[js.index("async function loadMode("):]
    assert "try {" in load and "showLoadError(mode, error)" in load, "no error UI on a failed load"
    assert "const seq = ++loadSeq" in load and "if (seq !== loadSeq) return" in load, "no stale-response guard"
    err = js[js.index("function showLoadError("):js.index("async function loadMode(")]
    assert "onclick = () => loadMode(mode)" in err, "error UI has no retry"
    assert "textContent = error && error.message" in err, "server error text is not inserted as plain text"
    assert "$('#mode-label').textContent" in err, "the error screen keeps the previous mode's header"
    # Practice keeps a past round's map variant: the round's own date reaches state.date.
    after = load[load.index("if (seq !== loadSeq) return"):]
    assert after.index("state.date = data.date") < after.index("if (mode === 'daily')"), "practice rounds inherit the last Daily's date"
    # A body that fails to decode, or decodes without questions, must hit the same error UI.
    api = js[js.index("async function api("):js.index("function renderQuestion(")]
    assert "response.json().catch" not in api, "api() swallows body-read failures"
    guarded = load[load.index("try {"):load.index("} catch (error)")]
    assert "Array.isArray(data.questions)" in guarded, "a body without questions escapes the error UI"
    # The previous round's input is dropped before the next one loads.
    assert load.index("view.destroy()") < load.index("await api("), "stale input stays live while loading"
    assert load.index("$('#submit-button').onclick = null") < load.index("await api("), "a stale retry stays live while loading"
    assert load.index("$('#question-area').innerHTML") < load.index("await api("), "the old question stays clickable while loading"


def test_enter_submits_a_typed_guess():
    view = (ROOT / "static" / "question-view.js").read_text()
    assert "onEnter = null" in view and "event.key !== 'Enter'" in view and "event.isComposing" in view
    for page in ("app.js", "junior.js"):
        js = (ROOT / "static" / page).read_text()
        assert "onEnter: () => { if (!session.locked) submitAnswer(); }" in js, f"{page} does not submit on Enter"
        submit = js[js.index("function submitAnswer() {"):]
        assert "if (!q || !view) return;" in submit[:300], f"{page} submits with no question on screen"


# ---- MB-109: Practice serves whole past daily rounds ----

def test_practice_serves_a_whole_past_round(monkeypatch):
    _pin_today(monkeypatch, 2026, 12, 5)
    seen = set()
    for _ in range(25):
        payload = client.get("/api/practice").get_json()
        day = payload["date"]
        # past for every timezone: at least two days behind the server's UTC date
        assert day <= "2026-12-03", day
        assert payload["questions"] == app_module.QUESTION_CALENDAR[day], "practice altered or mixed a round"
        assert [q["type"] for q in payload["questions"]][-1] == "map" and len(payload["questions"]) == 5
        seen.add(day)
    assert len(seen) > 1, "practice keeps serving the same round"


def _practice(seen="", last=""):
    query = "&".join(f"{k}={v}" for k, v in (("seen", seen), ("last", last)) if v)
    return client.get("/api/practice" + ("?" + query if query else "")).get_json()


def test_practice_seen_token_round_trips():
    days = {"2026-10-22", "2026-10-29", "2027-04-19"}
    assert app_module.decode_seen(app_module.encode_seen(days)) == days
    assert app_module.encode_seen([]) == ""
    for junk in ("", "!!!", "a", "%%%%"):
        assert app_module.decode_seen(junk) == set(), junk


def test_practice_skips_rounds_already_seen(monkeypatch):
    _pin_today(monkeypatch, 2026, 10, 30)  # eligible: 2026-10-22 .. 2026-10-28
    eligible = app_module.practice_dates(app_module.date.today())
    assert eligible == [f"2026-10-{d}" for d in range(22, 29)]
    keep = "2026-10-25"
    token = app_module.encode_seen(d for d in eligible if d != keep)
    for _ in range(10):
        assert _practice(token)["date"] == keep


def test_practice_plays_every_round_once_per_cycle(monkeypatch):
    # The full calendar, well past any fixed cap: a whole cycle never
    # repeats, the next cycle never opens with the round just played, and
    # the second cycle is just as repeat-free as the first.
    _pin_today(monkeypatch, 2027, 4, 21)
    eligible = app_module.practice_dates(app_module.date.today())
    assert len(eligible) > 100
    seen, last = "", ""
    for cycle in range(2):
        played = []
        for _ in eligible:
            payload = _practice(seen, last)
            if played == [] and cycle:
                assert payload["date"] != last, "a new cycle opened with the round just played"
            played.append(payload["date"])
            seen, last = payload["seen"], payload["date"]
        assert sorted(played) == eligible, f"cycle {cycle} repeated a round before playing them all"


def test_practice_falls_back_when_no_round_is_old_enough(monkeypatch):
    _pin_today(monkeypatch, 2026, 10, 23)  # the calendar starts 10-22: nothing two days old yet
    payload = client.get("/api/practice").get_json()
    assert payload["date"] is None
    assert payload["questions"] == app_module.PRACTICE_QUESTIONS


def test_practice_cache_is_keyed_by_path_not_query():
    sw = (ROOT / "static" / "sw.js").read_text()
    block = sw[sw.index("// --- Practice APIs"):sw.index("// --- Navigations")]
    assert "c.put(url.pathname, copy)" in block and "caches.match(url.pathname)" in block
    js = (ROOT / "static" / "app.js").read_text()
    assert "practicePath())" in js and "rememberPractice(data)" in js


def test_globe_releases_its_webgl_context():
    # MB-100: /globe mounts a new globe per step (five per country) and
    # destroy() never released the renderer, so contexts piled up until
    # the browser's limit pushed later steps onto the flat map.
    # Contract: destroy() and the flat fallback both dispose the globe —
    # globe.gl teardown, renderer dispose, and an immediate context loss.
    view = (ROOT / "static" / "question-view.js").read_text()
    dispose = view[view.index("function disposeGlobe()"):]
    dispose = dispose[:dispose.index("\n  }\n") + 4]
    for call in ("g._destructor()", "renderer.dispose()", "renderer.forceContextLoss()"):
        assert call in dispose, f"disposeGlobe no longer calls {call}"
    destroy = view[view.index("destroy() {"):]
    assert "disposeGlobe();" in destroy[:destroy.index("},")], "destroy() does not release the globe"
    flat = view[view.index("function enableFlat()"):]
    assert "disposeGlobe();" in flat[:flat.index("tier = 'flat'")], "the flat fallback does not release the globe"
    # A throw while configuring must still leave the instance for disposeGlobe().
    create = view[view.index("function createGlobe()"):]
    create = create[:create.index("\n  }\n")]
    assert "globe = window.Globe()(canvasEl);" in create, "createGlobe configures before keeping the instance"
    assert "globe = null" not in create, "createGlobe clears the globe before the fallback can dispose it"
    # The WebGL probe runs once per page and releases its own context.
    probe = view[view.index("function hasWebGL()"):view.index("function mountMap(")]
    assert "if (webglSupported !== null) return webglSupported" in probe, "WebGL is probed on every mount"
    assert "loseContext()" in probe, "the WebGL probe keeps its context"
    assert view.count("getContext('webgl')") == 1, "a second, unreleased WebGL probe exists"
    # A view destroyed before its deferred frames run must stay quiet.
    mount = view[view.index("setInstruction('Loading Earth imagery"):]
    mount = mount[:mount.index("return {")]
    assert mount.count("if (viewDestroyed") == 2, "a deferred frame can act after destroy()"
