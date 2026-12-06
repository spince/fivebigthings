"""End-to-end Playwright smoke tests for fivebigthings.app (MB-107).

Runs the real Flask app in-process on an ephemeral localhost port and drives
real Chromium sessions across /, /globe, and /junior. External third-party
hosts (NASA texture, Google Fonts, jsDelivr globe.gl) are intercepted so CI
never flakes on external network availability; every same-origin route and
asset goes through Flask untouched.
"""

from __future__ import annotations

import base64
import re
import struct
import sys
import threading
import zlib
from datetime import date, timedelta
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT))

import app as app_module  # noqa: E402

# Minimal valid 2x1 opaque PNG used to satisfy the Earth texture request fast
# and deterministically without hitting assets.science.nasa.gov.
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGNQcEgAIgAExwGBY25zKgAAAABJRU5ErkJggg=="
)

def test_tiny_png_is_complete():
    # Regression (Copilot, PR #69): the first TINY_PNG declared 2x1 RGB but
    # its IDAT decompressed to 4 bytes, short of the 7 a scanline needs
    # (1 filter byte + 2 pixels x 3 bytes), so the texture probe failed.
    assert TINY_PNG.startswith(b"\x89PNG\r\n\x1a\n")
    pos, idat, ihdr = 8, b"", None
    while pos < len(TINY_PNG):
        (length,) = struct.unpack(">I", TINY_PNG[pos : pos + 4])
        kind, data = TINY_PNG[pos + 4 : pos + 8], TINY_PNG[pos + 8 : pos + 8 + length]
        if kind == b"IHDR":
            ihdr = struct.unpack(">IIBB", data[:10])
        elif kind == b"IDAT":
            idat += data
        pos += 12 + length
    width, height, bit_depth, color_type = ihdr
    assert (bit_depth, color_type) == (8, 2), "expected 8-bit RGB"
    raw = zlib.decompress(idat)
    assert len(raw) == height * (1 + width * 3), "truncated PNG scanline data"


# Minimal globe.gl stub for headless Chromium without GPU acceleration.
# Implements the chainable API mountMap uses and exposes __fireGlobeClick so
# tests can place pins on the 3D globe path deterministically.
GLOBE_STUB_JS = """
window.Globe = function GlobeFactory() {
  return function mountGlobe(el) {
    let readyCb = null;
    let clickCb = null;
    let interactive = true;
    const canvas = document.createElement('canvas');
    canvas.width = el.clientWidth || 600;
    canvas.height = el.clientHeight || 326;
    el.appendChild(canvas);
    window.__fireGlobeClick = function(lat, lng) {
      if (interactive && clickCb) clickCb({ lat: lat, lng: lng });
    };
    const inst = {
      width: () => inst,
      height: () => inst,
      globeImageUrl: () => inst,
      backgroundColor: () => inst,
      showAtmosphere: () => inst,
      atmosphereColor: () => inst,
      atmosphereAltitude: () => inst,
      enablePointerInteraction: (v) => { interactive = !!v; return inst; },
      onGlobeReady: (cb) => {
        readyCb = cb;
        queueMicrotask(() => { if (readyCb) readyCb(); });
        return inst;
      },
      onGlobeClick: (cb) => { clickCb = cb; return inst; },
      pointAltitude: () => inst,
      pointRadius: () => inst,
      pointColor: () => inst,
      pointsMerge: () => inst,
      pointsData: () => inst,
      ringLat: () => inst,
      ringLng: () => inst,
      ringColor: () => inst,
      ringMaxRadius: () => inst,
      ringPropagationSpeed: () => inst,
      ringRepeatPeriod: () => inst,
      ringsData: () => inst,
      arcsData: () => inst,
      arcStartLat: () => inst,
      arcStartLng: () => inst,
      arcEndLat: () => inst,
      arcEndLng: () => inst,
      arcColor: () => inst,
      arcStroke: () => inst,
      arcDashLength: () => inst,
      arcDashGap: () => inst,
      arcDashAnimateTime: () => inst,
      pointOfView: () => inst,
      controls: () => ({}),
    };
    return inst;
  };
};
"""

ENABLE_FAKE_WEBGL_JS = """
if (!window.WebGLRenderingContext) {
  window.WebGLRenderingContext = function WebGLRenderingContext() {};
}
const _origGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(type, ...args) {
  if (type === 'webgl' || type === 'experimental-webgl') {
    return { getExtension: () => ({ loseContext() {} }) };
  }
  return _origGetContext.call(this, type, ...args);
};
"""

DISABLE_WEBGL_JS = """
const _origGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(type, ...args) {
  if (type === 'webgl' || type === 'experimental-webgl') return null;
  return _origGetContext.call(this, type, ...args);
};
"""


@pytest.fixture(scope="module")
def live_server():
    # Ensure today (±1 day for any timezone) is scheduled even after the banked
    # calendar horizon so this smoke suite never expires on a future date.
    added_days = []
    sample_round = next(iter(app_module.QUESTION_CALENDAR.values()))
    today = date.today()
    for offset in (-1, 0, 1):
        key = (today + timedelta(days=offset)).isoformat()
        if key not in app_module.QUESTION_CALENDAR:
            app_module.QUESTION_CALENDAR[key] = sample_round
            added_days.append(key)

    server = make_server("127.0.0.1", 0, app_module.app)
    port = server.server_port
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        thread.join(timeout=5)
        for key in added_days:
            app_module.QUESTION_CALENDAR.pop(key, None)


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        try:
            yield b
        finally:
            b.close()


def _wire_external_routes(page, *, abort_texture: bool = False, stub_globe: bool = True):
    """Stub third-party hosts so tests exercise real Flask code deterministically."""
    page.route(
        "https://fonts.googleapis.com/**",
        lambda route: route.fulfill(status=200, content_type="text/css", body=""),
    )
    page.route(
        "https://fonts.gstatic.com/**",
        lambda route: route.fulfill(status=200, content_type="font/woff2", body=b""),
    )
    if abort_texture:
        page.route("https://assets.science.nasa.gov/**", lambda route: route.abort("failed"))
    else:
        page.route(
            "https://assets.science.nasa.gov/**",
            lambda route: route.fulfill(
                status=200,
                content_type="image/png",
                headers={"Access-Control-Allow-Origin": "*"},
                body=TINY_PNG,
            ),
        )
    if stub_globe:
        page.route(
            "https://cdn.jsdelivr.net/**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/javascript",
                body=GLOBE_STUB_JS,
            ),
        )


def _new_page(browser, *, viewport=None, init_script: str | None = None, abort_texture: bool = False, stub_globe: bool = True):
    context = browser.new_context(
        viewport=viewport or {"width": 1280, "height": 800},
        permissions=["clipboard-read", "clipboard-write"],
        # The app registers a service worker that claims the page and fetches
        # through itself; those requests bypass page.route(), so the stubs
        # above would leak to the real NASA/Fonts hosts. Block SWs entirely.
        service_workers="block",
    )
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("dialog", lambda dialog: dialog.dismiss())
    if init_script:
        page.add_init_script(init_script)
    _wire_external_routes(page, abort_texture=abort_texture, stub_globe=stub_globe)
    return context, page, errors


def test_daily_round_end_to_end(live_server, browser):
    context, page, errors = _new_page(browser)
    try:
        page.goto(f"{live_server}/", wait_until="domcontentloaded")
        asked_titles = []

        # Q1 & Q2: choice cards
        for _ in range(2):
            page.locator(".choice-card").first.wait_for(state="visible")
            asked_titles.append(page.locator(".question-title").text_content().strip())
            page.locator(".choice-card").first.click()
            page.locator("#submit-button").click()
            page.locator("#answer-feedback").wait_for(state="visible")
            page.locator("#submit-button").click()

        # Q3 & Q4: typed estimates (verify live comma formatting)
        for _ in range(2):
            inp = page.locator(".answer-input")
            inp.wait_for(state="visible")
            asked_titles.append(page.locator(".question-title").text_content().strip())
            inp.fill("1000")
            assert inp.input_value() == "1,000"
            page.locator("#submit-button").click()
            page.locator("#answer-feedback").wait_for(state="visible")
            page.locator("#submit-button").click()

        # Q5: flat world map pin
        surface = page.locator('[data-role="surface"]')
        surface.wait_for(state="visible")
        asked_titles.append(page.locator(".question-title").text_content().strip())
        box = surface.bounding_box()
        assert box is not None and box["width"] > 0
        page.mouse.click(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        # Results card lists the exact 5 served questions and sums their scores.
        # (Asked titles are read via text_content(): inner_text() applies the
        # heading's CSS text-transform: uppercase, result rows keep raw case.)
        panel = page.locator("#result-panel")
        panel.wait_for(state="visible")
        result_titles = [t.strip() for t in panel.locator(".result-line span").all_inner_texts()]
        assert result_titles == asked_titles
        row_scores = [
            int(re.match(r"(\d+)\s*/", text.strip()).group(1))
            for text in panel.locator(".result-line b").all_inner_texts()
        ]
        assert len(row_scores) == 5
        total_text = panel.locator(".result-score").inner_text()
        displayed_total = int(re.match(r"(\d+)", total_text.strip()).group(1))
        assert displayed_total == sum(row_scores)

        # Reloading shows the lock screen and lets the player review their answers.
        page.reload(wait_until="domcontentloaded")
        page.locator("#resume-review").wait_for(state="visible")
        assert f"You scored {displayed_total} out of 1,000." in page.locator("#question-area").inner_text()
        page.locator("#resume-review").click()
        assert page.locator("#mode-label").inner_text().strip() == "REVIEW"
        assert errors == []
    finally:
        context.close()


def test_map_variant_note_layout_and_dismiss(live_server, browser):
    """Behavioral replacement for test_map_variant_note_is_cornered_and_dismissible."""
    for viewport_name, viewport in [("desktop", {"width": 1280, "height": 800}), ("mobile", {"width": 390, "height": 844})]:
        context, page, errors = _new_page(browser, viewport=viewport)
        try:
            page.goto(f"{live_server}/", wait_until="domcontentloaded")
            # Advance to Q5 (the flat map with the daily variant note).
            for i in range(4):
                if i < 2:
                    page.locator(".choice-card").first.click()
                else:
                    page.locator(".answer-input").fill("50")
                page.locator("#submit-button").click()
                page.locator("#answer-feedback").wait_for(state="visible")
                page.locator("#submit-button").click()

            note = page.locator('[data-role="variant-note"]')
            close_btn = page.locator('[data-role="variant-close"]')
            credit = page.locator(".globe-credit")
            shell = page.locator(".globe-shell")
            note.wait_for(state="visible")

            note_pe = note.evaluate("el => getComputedStyle(el).pointerEvents")
            close_pe = close_btn.evaluate("el => getComputedStyle(el).pointerEvents")
            assert note_pe == "none", f"{viewport_name}: variant note must not intercept pin taps"
            assert close_pe == "auto", f"{viewport_name}: dismiss button must be clickable"

            note_box = note.bounding_box()
            shell_box = shell.bounding_box()
            credit_box = credit.bounding_box()
            assert note_box and shell_box and credit_box

            # Note must sit near the bottom corner, not centered over the middle of the map.
            shell_mid_y = shell_box["y"] + shell_box["height"] / 2
            assert note_box["y"] > shell_mid_y, f"{viewport_name}: variant note should sit in lower corner"
            if viewport_name == "desktop":
                note_cx = note_box["x"] + note_box["width"] / 2
                shell_cx = shell_box["x"] + shell_box["width"] / 2
                assert abs(note_cx - shell_cx) > 20, "desktop variant note must not be centered over the map"
            else:
                assert note_box["y"] + note_box["height"] <= credit_box["y"] + 1, (
                    "mobile variant note must sit above the NASA credit without overlapping it"
                )

            close_btn.click()
            assert note.count() == 0, f"{viewport_name}: clicking close must remove the variant note"
            assert errors == []
        finally:
            context.close()


def test_globe_trainer_steps_end_to_end(live_server, browser):
    """Plays all 5 /globe trainer steps on the 3D globe tier and verifies texture preload."""
    context, page, errors = _new_page(browser, init_script=ENABLE_FAKE_WEBGL_JS, stub_globe=True)
    try:
        page.goto(f"{live_server}/globe", wait_until="domcontentloaded")

        # Step 1: continent choice on zoomed globe
        page.locator(".choice-card").first.wait_for(state="visible")
        # Verify the preload tag matches the exact runtime Earth texture URL.
        preload_href = page.locator('link[rel="preload"][as="image"][crossorigin="anonymous"]').get_attribute("href")
        runtime_earth = page.evaluate("() => EARTH")
        assert preload_href == runtime_earth
        assert "zoomed in" in page.locator(".step-sub").inner_text()
        page.locator(".choice-card").first.click()
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        # Step 2: capital choice
        page.locator(".choice-card").first.wait_for(state="visible")
        page.locator(".choice-card").first.click()
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        def wait_globe_step(step_num: int):
            expected_label = f"STEP 0{step_num} OF 05"
            page.wait_for_function(
                "(expected) => {"
                "  const mode = document.querySelector('#mode-label')?.textContent?.trim();"
                "  const ins = document.querySelector('[data-role=\"instruction\"]')?.textContent || '';"
                "  return mode === expected && typeof window.__fireGlobeClick === 'function' && !ins.includes('Loading Earth');"
                "}",
                arg=expected_label,
            )

        # Step 3: pin the capital on zoomed globe
        wait_globe_step(3)
        assert "Still zoomed in on" in page.locator(".step-sub").inner_text()
        page.evaluate("() => window.__fireGlobeClick(48.85, 2.35)")
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        # Step 4: find the country on full globe
        wait_globe_step(4)
        page.evaluate("() => window.__fireGlobeClick(46.0, 2.0)")
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        # Step 5: find the second city on full globe
        page.locator(".bare-prompt .city").wait_for(state="visible")
        wait_globe_step(5)
        page.evaluate("() => window.__fireGlobeClick(45.76, 4.83)")
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        page.locator("#submit-button").click()

        page.locator("#result-panel").wait_for(state="visible")
        assert page.locator("#result-panel .result-line").count() == 5
        assert "1 of 19 countries learned" in page.locator("#learned-label").inner_text()
        assert errors == []
    finally:
        context.close()


def test_globe_trainer_forced_flat_and_coords_fallback(live_server, browser):
    """Behavioral replacement for test_trainer_copy_follows_the_mounted_tier."""
    # Part 1: WebGL disabled -> flat tier fallback across steps 1 and 3.
    context, page, errors = _new_page(browser, init_script=DISABLE_WEBGL_JS, stub_globe=True)
    try:
        page.goto(f"{live_server}/globe", wait_until="domcontentloaded")
        page.locator('[data-role="flat"]').wait_for(state="visible")
        assert page.locator(".step-sub").inner_text().strip() == "The country is marked on the map. Where in the world are we?"
        assert page.locator('[data-role="instruction"]').inner_text().strip() == "Study the view — the country is in this region"
        assert page.locator(".target-pin").is_visible()

        # Finish steps 1 and 2 to reach step 3 (pin capital).
        for _ in range(2):
            page.locator(".choice-card").first.click()
            page.locator("#submit-button").click()
            page.locator("#answer-feedback").wait_for(state="visible")
            page.locator("#submit-button").click()

        page.locator('[data-role="flat"]').wait_for(state="visible")
        assert "The whole world is on the map — no zoom." in page.locator(".step-sub").inner_text()
        surface = page.locator('[data-role="surface"]')
        box = surface.bounding_box()
        assert box is not None
        page.mouse.click(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        assert errors == []
    finally:
        context.close()

    # Part 2: WebGL disabled + Earth texture blocked -> coordinate-entry tier on step 3.
    context, page, errors = _new_page(browser, init_script=DISABLE_WEBGL_JS, abort_texture=True, stub_globe=True)
    try:
        page.goto(f"{live_server}/globe", wait_until="domcontentloaded")
        for _ in range(2):
            page.locator(".choice-card").first.click()
            page.locator("#submit-button").click()
            page.locator("#answer-feedback").wait_for(state="visible")
            page.locator("#submit-button").click()

        coords = page.locator('[data-role="coords"]')
        coords.wait_for(state="visible")
        assert "The map won't load on this device — enter the coordinates of" in page.locator(".step-sub").inner_text()
        coords.locator('[data-role="lat"]').fill("48.85")
        coords.locator('[data-role="lng"]').fill("2.35")
        coords.locator('[data-role="coord-submit"]').click()
        page.locator("#submit-button").click()
        page.locator("#answer-feedback").wait_for(state="visible")
        assert errors == []
    finally:
        context.close()


def test_junior_hint_ladder_and_country_pin(live_server, browser):
    """Behavioral replacement for test_junior_hints_show_only_on_request + country pin e2e."""
    context, page, errors = _new_page(browser)
    try:
        page.goto(f"{live_server}/junior", wait_until="domcontentloaded")
        page.locator(".choice-card").first.wait_for(state="visible")

        # Hints and the comparison text must stay hidden until the Hint button is pressed.
        first_comparison = app_module.JUNIOR_QUESTIONS["daily"][0]["junior"]["comparison"]
        hint_box = page.locator("#hint-box")
        assert not hint_box.is_visible()
        question_text = page.locator("#question-area").inner_text()
        assert "Think of it like this" not in question_text
        assert first_comparison not in question_text

        hint_btn = page.locator("#btn-hint")
        q1 = app_module.JUNIOR_QUESTIONS["daily"][0]
        expected_rungs = [
            ("Think of it like this:", q1["junior"]["comparison"], "Another hint"),
            ("Nudge:", q1["hint"], "Bigger hint"),
            ("Bigger hint:", q1["junior"]["hint2"], "Super hint"),
            ("Super hint:", q1["junior"]["superHint"], "All hints used"),
        ]
        for expected_label, expected_content, expected_next_label in expected_rungs:
            hint_btn.click()
            hint_box.wait_for(state="visible")
            box_text = hint_box.inner_text()
            assert expected_label in box_text
            assert expected_content in box_text
            assert expected_next_label in hint_btn.inner_text()
        assert hint_btn.is_disabled()

        # Make it easier dims 2 wrong choices on Q1.
        page.locator("#btn-easier").click()
        assert page.locator(".choice-card.dimmed").count() == 2

        # Finish Q1 & Q2 (choices) and Q3 & Q4 (typed inputs).
        for i in range(4):
            if i < 2:
                page.locator(".choice-card:not(.dimmed)").first.click()
            else:
                page.locator(".answer-input").fill("20")
            page.locator("#submit-button").click()
            page.locator("#answer-feedback").wait_for(state="visible")
            page.locator("#submit-button").click()

        # Q5 (jr-kangaroo): drop a pin inside Australia -> full 300/300 border credit.
        surface = page.locator('[data-role="surface"]')
        surface.wait_for(state="visible")
        box = surface.bounding_box()
        assert box is not None
        # Australia center: lat -25.27, lng 133.77 -> fx = (133.77+180)/360, fy = (90+25.27)/180
        page.mouse.click(box["x"] + box["width"] * 0.8716, box["y"] + box["height"] * 0.6404)
        page.locator("#submit-button").click()
        fb = page.locator("#answer-feedback")
        fb.wait_for(state="visible")
        assert "inside Australia" in fb.inner_text()
        assert "300 of 300 points" in fb.inner_text()

        page.locator("#submit-button").click()
        panel = page.locator("#result-panel")
        panel.wait_for(state="visible")
        assert panel.locator(".result-line").count() == 5
        assert errors == []
    finally:
        context.close()
