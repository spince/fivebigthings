"""Tests for tools/calendar_check.py (MB-071), the question-calendar validator."""
import copy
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


def test_catches_missing_fields():
    cal = copy.deepcopy(LIVE)
    del cal[_first_day(cal)][2]["explanation"]
    assert any("missing field" in e for e in _errors(cal))


def test_choice_cards_match_engine_examples():
    # The worked example in static/engine.js: 26.2 -> 13.1 / 21 / 34.1.
    assert cc.number_choices(26.2) == [13.1, 21.0, 26.2, 34.1]
    for answer in [1, 2, 7, 88, 0.5, 1e9]:
        cards = cc.number_choices(answer)
        assert len(cards) == 4 and answer in cards and len(set(cards)) == 4, answer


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
