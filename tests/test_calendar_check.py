"""Tests for tools/calendar_check.py (MB-071), the question-calendar validator."""
import copy
import re
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import calendar_check as cc  # noqa: E402

LIVE = json.loads((ROOT / "data" / "question-calendar.json").read_text())


def _errors(calendar):
    return cc.validate(calendar).errors


def _first_day(cal):
    return next(iter(cal))


def test_live_calendar_has_no_errors():
    assert _errors(LIVE) == []


def test_catches_a_gap():
    cal = copy.deepcopy(LIVE)
    del cal[sorted(cal)[10]]
    assert any("gap between" in e for e in _errors(cal))


def test_catches_wrong_question_count_and_slot_order():
    cal = copy.deepcopy(LIVE)
    day = _first_day(cal)
    cal[day] = cal[day][:4]
    assert any("exactly 5 questions" in e for e in _errors(cal))

    cal = copy.deepcopy(LIVE)
    cal[day][0], cal[day][4] = cal[day][4], cal[day][0]
    assert any("must be a number question" in e for e in _errors(cal))


def test_catches_a_pasted_question():
    # Copying a whole question from another day duplicates its id and prompt.
    cal = copy.deepcopy(LIVE)
    days = sorted(cal)
    cal[days[1]][0] = copy.deepcopy(cal[days[0]][0])
    errs = _errors(cal)
    assert any("duplicate id" in e for e in errs)
    assert any("duplicate prompt" in e for e in errs)
    assert any("id should be" in e for e in errs)


def test_catches_unscorable_answers():
    for bad in ["88", None, 0, -5, True, float("nan")]:
        cal = copy.deepcopy(LIVE)
        cal[_first_day(cal)][0]["answer"] = bad
        assert any("answer must be" in e for e in _errors(cal)), bad


def test_catches_bad_map_answers():
    for bad in [{"lat": 91, "lng": 0}, {"lat": 0, "lng": 181}, {"lat": "51", "lng": 0}, [51, 0]]:
        cal = copy.deepcopy(LIVE)
        cal[_first_day(cal)][4]["answer"] = bad
        assert any("map answer" in e for e in _errors(cal)), bad


def test_distance_checks_survive_antipodal_and_out_of_range_pins():
    cal = copy.deepcopy(LIVE)
    days = sorted(cal)
    cal[days[0]][4]["answer"] = {"lat": 8, "lng": 0}
    cal[days[1]][4]["answer"] = {"lat": -8, "lng": 180}  # exact antipode: h rounds past 1
    cal[days[2]][4]["answer"] = {"lat": 91, "lng": 0}
    cal[days[3]][4]["answer"] = {"lat": 89, "lng": 180}
    errs = _errors(cal)  # must report, not raise
    assert any("map answer out of range" in e for e in errs)


def test_rejects_non_finite_cards():
    cal = copy.deepcopy(LIVE)
    q = cal[_first_day(cal)][0]
    q["answer"], q["unit"] = 1.7e308, "things"  # 1.3x overflows to Infinity in JS
    q["explanation"] = "About 1.7e+308 things."
    assert any("non-finite" in e for e in _errors(cal))


def test_rejects_cards_that_read_the_same_on_screen():
    cal = copy.deepcopy(LIVE)
    q = cal[_first_day(cal)][0]
    q["answer"], q["unit"], q["explanation"] = 0.000001, "things", "About 0.000001 things."
    assert any("look identical on screen" in e for e in _errors(cal))


def test_card_checks_only_apply_to_card_slots():
    # 0.000001 makes cards that read the same on screen: an error in slot 1,
    # fine in slot 3, where the player types the number.
    cal = copy.deepcopy(LIVE)
    q = cal[_first_day(cal)][2]
    q["answer"], q["unit"], q["explanation"] = 0.000001, "things", "About 0.000001 things."
    assert not any("look identical" in e or "choice cards" in e for e in _errors(cal))


def test_catches_missing_fields():
    cal = copy.deepcopy(LIVE)
    del cal[_first_day(cal)][2]["explanation"]
    assert any("missing field" in e for e in _errors(cal))


def test_choice_cards_come_from_the_engine():
    # Worked example in static/engine.js, plus the two cases Copilot flagged
    # on PR #58 where a Python copy diverged from JavaScript number strings:
    # JSON 1.0 is the integer 1 in JS, and 0.000001 keeps six decimals.
    cases = {26.2: [13.1, 21, 26.2, 34.1], 1.0: [0, 1, 2, 3], 0.000001: [0, 0.000001, 0.000002, 0.000003]}
    qs = [{"id": "x", "type": "number", "title": "t", "prompt": "p?", "unit": "things", "answer": a, "explanation": "e"} for a in cases]
    for (answer, expected), res in zip(cases.items(), cc.run_engine(qs)):
        assert sorted(res["choices"]) == expected, (answer, res["choices"])


def test_invalid_string_fields_are_reported_not_crashed_on():
    for field in ["explanation", "unit", "prompt", "title"]:
        cal = copy.deepcopy(LIVE)
        cal[_first_day(cal)][2][field] = None
        errs = _errors(cal)
        assert any("must be non-empty string" in e and field in e for e in errs), field


def test_rejects_non_canonical_date_keys():
    # date.fromisoformat accepts these, but /api/daily looks up day.isoformat().
    for odd in ["20261022", "2026-W43-4"]:
        cal = copy.deepcopy(LIVE)
        first = _first_day(cal)
        cal = {(odd if k == first else k): v for k, v in cal.items()}
        assert any("must be written YYYY-MM-DD" in e for e in _errors(cal)), odd


def test_preview_shows_the_question_as_played(capsys):
    # A metric question is asked in imperial units (imperializeQuestion);
    # the preview must show that, not the authored text.
    day = next(d for d, qs in LIVE.items() if any(q["type"] == "number" and q["unit"] == "kilometers" for q in qs))
    assert cc.preview(LIVE, day, None) == 0
    out = capsys.readouterr().out
    assert "authored as:" in out and " kilometers" in out
    assert re.search(r"cards:  [\d,.]+ \w+ / ", out), "cards should be the on-screen labels"
    # Only slots 1-2 show cards; 3-4 are typed (static/app.js).
    assert out.count("cards:") == 2 and out.count("input:  typed number") == 2
    assert re.search(r"answer: [\d,.]+ (miles|feet)", out)


def test_warns_on_near_duplicates_and_silent_explanations():
    cal = copy.deepcopy(LIVE)
    days = sorted(cal)
    q = cal[days[0]][0]
    cal[days[1]][0]["prompt"] = "About " + q["prompt"][0].lower() + q["prompt"][1:] if not q["prompt"].startswith("About") else q["prompt"][6:].capitalize()
    cal[days[2]][1]["explanation"] = "Nobody is quite sure."
    warnings = cc.validate(cal).warnings
    assert any("near-duplicate prompts" in w for w in warnings)
    assert any("never states the answer" in w for w in warnings)


def test_cli_exit_codes(tmp_path):
    script = str(ROOT / "tools" / "calendar_check.py")
    ok = subprocess.run([sys.executable, script], capture_output=True, text=True, check=False)
    assert ok.returncode == 0, ok.stdout
    broken = copy.deepcopy(LIVE)
    del broken[sorted(broken)[5]]
    path = tmp_path / "cal.json"
    path.write_text(json.dumps(broken))
    bad = subprocess.run([sys.executable, script, "--file", str(path)], capture_output=True, text=True, check=False)
    assert bad.returncode == 1 and "ERROR" in bad.stdout
    pv = subprocess.run([sys.executable, script, "preview", _first_day(LIVE)], capture_output=True, text=True, check=False)
    assert pv.returncode == 0 and "answer:" in pv.stdout
