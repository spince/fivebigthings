"""Validate and preview the daily question calendar (MB-071).

    python tools/calendar_check.py                     # validate data/question-calendar.json
    python tools/calendar_check.py --strict            # warnings fail too
    python tools/calendar_check.py preview 2027-01-20  # print one day's round as players see it
    python tools/calendar_check.py preview 2027-01-20 2027-01-26

Errors break the game or its promises (gaps, wrong shape, duplicate ids,
answers the engine cannot score or build choice cards for) and exit 1, so
CI blocks the PR. Warnings are editorial smells worth a look (near-duplicate
prompts, an explanation that never states the answer, a pin repeated within
a kilometre) and are printed without failing unless --strict is set.

Choice cards and unit conversion come from the game itself: questions are
run through static/engine.js with node (tools/engine_eval.cjs), so what is
checked and previewed is exactly what the daily client shows. Node is
required; CI already has it for the JavaScript tests.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import subprocess
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CALENDAR = ROOT / "data" / "question-calendar.json"
ENGINE_BRIDGE = ROOT / "tools" / "engine_eval.cjs"

# A round is four number questions then the map pin — the scoring ladder
# (x1 x1 x2 x3 x3) and the daily screen both assume this order.
SLOTS = ["q1", "q2", "q3", "q4", "map"]
SLOT_TYPES = ["number", "number", "number", "number", "map"]
# The daily client shows MB-006 choice cards for the first two slots and a
# typed number box for slots 3 and 4 (static/app.js: session.index < 2).
CARD_SLOTS = 2
REQUIRED = ["id", "type", "title", "prompt", "unit", "answer", "explanation"]
STRING_FIELDS = ["id", "type", "title", "prompt", "unit", "explanation"]

NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
                "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
                "nineteen", "twenty"]


class EngineUnavailable(RuntimeError):
    pass


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def error(self, where: str, msg: str) -> None:
        self.errors.append(f"{where}: {msg}")

    def warn(self, where: str, msg: str) -> None:
        self.warnings.append(f"{where}: {msg}")


def run_engine(questions: list[dict]) -> list[dict]:
    """Run questions through static/engine.js; one {played, choices} (or
    {error}) per question, in order."""
    if not questions:
        return []
    node = shutil.which("node")
    if not node:
        raise EngineUnavailable("node is required to check choice cards and unit conversion (install Node.js)")
    proc = subprocess.run([node, str(ENGINE_BRIDGE)], input=json.dumps(questions),
                          capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise EngineUnavailable(f"engine bridge failed: {proc.stderr.strip()}")
    return json.loads(proc.stdout)


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _normalize_prompt(p: str) -> str:
    p = p.lower()
    p = re.sub(r"^(about|roughly|approximately)\s+", "", p)
    return re.sub(r"[^a-z0-9]+", " ", p).strip()


def _answer_strings(a: float) -> set[str]:
    out = {str(a)}
    if float(a).is_integer():
        out |= {str(int(a)), f"{int(a):,}"}
        if 0 <= a < len(NUMBER_WORDS):
            out.add(NUMBER_WORDS[int(a)])
    else:
        out.add(f"{a:,}")
    for scale, word in ((1e12, "trillion"), (1e9, "billion"), (1e6, "million")):
        if a >= scale:
            out.add(f"{a / scale:g} {word}")
    return out


def _km(a: dict, b: dict) -> float:
    r = math.radians
    h = math.sin(r(a["lat"] - b["lat"]) / 2) ** 2 + math.cos(r(a["lat"])) * math.cos(r(b["lat"])) * math.sin(r(a["lng"] - b["lng"]) / 2) ** 2
    h = min(1.0, max(0.0, h))  # antipodal pins can round to 1.0000000000000002
    return 6371 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def check_question(day: str, pos: int, q: dict, rep: Report) -> bool:
    """Structural checks. Returns True when the question is sound enough to
    hand to the engine (number questions only)."""
    where = f"{day} #{pos + 1} ({q.get('id', '?')})"
    missing = [k for k in REQUIRED if k not in q]
    if missing:
        rep.error(where, f"missing field(s): {', '.join(missing)}")
        return False
    bad = [k for k in STRING_FIELDS if not isinstance(q[k], str) or not q[k].strip()]
    if bad:
        # Later checks assume strings; stop here rather than crash on them.
        rep.error(where, f"must be non-empty string(s): {', '.join(bad)}")
        return False
    if q["type"] != SLOT_TYPES[pos]:
        rep.error(where, f"slot {pos + 1} must be a {SLOT_TYPES[pos]} question, got '{q['type']}'")
        return False

    # ids read <day after the calendar key>-<slot>; the one-day offset is
    # historic and kept stable because results and bug reports cite ids.
    expected_id = f"{(date.fromisoformat(day) + timedelta(days=1)):%Y%m%d}-{SLOTS[pos]}"
    if q["id"] != expected_id:
        rep.error(where, f"id should be '{expected_id}' (pasted or misplaced question?)")

    a = q["answer"]
    if q["type"] == "number":
        if not _is_number(a):
            rep.error(where, f"answer must be a number, got {a!r}")
            return False
        if a <= 0:
            rep.error(where, f"answer must be positive, got {a}")
            return False
        expl = q["explanation"].replace(" ", " ").replace(" ", " ").lower()
        if not any(re.search(rf"(?<![\w.,]){re.escape(s)}(?![\w]|[.,]\d)", expl) for s in _answer_strings(a)):
            rep.warn(where, "explanation never states the answer as a number")
        return True

    if not isinstance(a, dict) or not _is_number(a.get("lat")) or not _is_number(a.get("lng")):
        rep.error(where, f"map answer must be {{lat, lng}} numbers, got {a!r}")
        return False
    if not -90 <= a["lat"] <= 90 or not -180 <= a["lng"] <= 180:
        rep.error(where, f"map answer out of range: {a}")
    if q["unit"] != "km":
        rep.error(where, f"map unit must be 'km', got '{q['unit']}'")
    return False


def check_with_engine(items: list[tuple[str, int, dict]], rep: Report) -> None:
    """Choice cards and played-unit checks, using the game's own engine."""
    results = run_engine([q for _, _, q in items])
    for (day, pos, q), res in zip(items, results):
        where = f"{day} #{pos + 1} ({q['id']})"
        if "error" in res:
            rep.error(where, f"engine.js could not prepare this question: {res['error']}")
            continue
        played = res["played"]
        cards = res["choices"] if pos < CARD_SLOTS else []
        # JSON turns Infinity/NaN into null, so check every value is a real number.
        if not _is_number(played.get("answer")) or not all(_is_number(c) for c in cards):
            rep.error(where, f"engine produced a non-finite answer or card: {played.get('answer')} / {cards}")
            continue
        if pos >= CARD_SLOTS:
            pass
        elif len(cards) != 4 or len(set(cards)) != 4 or played["answer"] not in cards:
            rep.error(where, f"MB-006 choice cards are broken for answer {played['answer']} {played['unit']}: {cards}")
        elif len(set(res["labels"])) != 4:
            # Values can differ while their on-screen text (toLocaleString,
            # 3 decimals max) reads the same, e.g. 0.0000011 vs 0.000001.
            rep.error(where, f"choice cards look identical on screen: {res['labels']}")
        if played["answer"] < 1:
            rep.warn(where, f"plays as {played['answer']} {played['unit']}, below 1; scoring floors the error denominator at 1, so this plays easy — consider a smaller unit")


def validate(calendar: dict) -> Report:
    rep = Report()
    if not isinstance(calendar, dict) or not calendar:
        rep.error("calendar", "must be a non-empty object keyed by YYYY-MM-DD")
        return rep

    days = list(calendar)
    parsed = []
    for d in days:
        # date.fromisoformat also takes 20261022 and week dates, but the daily
        # API looks rounds up by day.isoformat(), so only that spelling works.
        try:
            p = date.fromisoformat(d)
        except ValueError:
            p = None
        if p is None or p.isoformat() != d:
            rep.error("calendar", f"date key '{d}' must be written YYYY-MM-DD")
            return rep
        parsed.append(p)
    if days != sorted(days):
        rep.error("calendar", "date keys are out of order")
    for prev, cur in zip(sorted(parsed), sorted(parsed)[1:]):
        if cur - prev != timedelta(days=1):
            rep.error("calendar", f"gap between {prev} and {cur}")

    ids: dict[str, str] = {}
    prompts: dict[str, str] = {}
    loose: dict[str, list[str]] = defaultdict(list)
    pins: list[tuple[str, dict, str]] = []
    for_engine: list[tuple[str, int, dict]] = []
    for day in days:
        qs = calendar[day]
        if not isinstance(qs, list) or len(qs) != 5:
            rep.error(day, f"must have exactly 5 questions, has {len(qs) if isinstance(qs, list) else type(qs).__name__}")
            continue
        for pos, q in enumerate(qs):
            if not isinstance(q, dict):
                rep.error(f"{day} #{pos + 1}", "question must be an object")
                continue
            if check_question(day, pos, q, rep):
                for_engine.append((day, pos, q))
            qid, prompt = q.get("id"), q.get("prompt")
            if isinstance(qid, str):
                if qid in ids:
                    rep.error(day, f"duplicate id '{qid}' (also on {ids[qid]})")
                ids.setdefault(qid, day)
            if isinstance(prompt, str):
                if prompt in prompts:
                    rep.error(day, f"duplicate prompt (also on {prompts[prompt]}): {prompt}")
                prompts.setdefault(prompt, day)
                loose[_normalize_prompt(prompt)].append(day)
            ans = q.get("answer")
            if (q.get("type") == "map" and isinstance(ans, dict) and _is_number(ans.get("lat")) and _is_number(ans.get("lng"))
                    and -90 <= ans["lat"] <= 90 and -180 <= ans["lng"] <= 180):
                pins.append((day, ans, prompt if isinstance(prompt, str) else ""))

    check_with_engine(for_engine, rep)

    variants: dict[str, set[str]] = defaultdict(set)
    for p in prompts:
        variants[_normalize_prompt(p)].add(p)
    for norm, where in loose.items():
        if len(variants[norm]) > 1:
            rep.warn(", ".join(where), f"near-duplicate prompts: {' | '.join(sorted(variants[norm]))}")

    for i, (d1, a1, p1) in enumerate(pins):
        for d2, a2, p2 in pins[i + 1:]:
            if _km(a1, a2) < 1:
                rep.warn(f"{d1}, {d2}", f"pins within 1 km of each other: '{p1}' / '{p2}'")
    return rep


def _fmt(n) -> str:
    return f"{n:,}" if _is_number(n) else str(n)


def preview(calendar: dict, start: str, end: str | None) -> int:
    first, last = date.fromisoformat(start), date.fromisoformat(end or start)
    keys = [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]
    rounds = {k: calendar.get(k) for k in keys}
    flat = [q for qs in rounds.values() if qs for q in qs]
    results = iter(run_engine(flat))
    shown = 0
    for key in keys:
        print(f"\n== {key} ({date.fromisoformat(key):%A}) ==")
        qs = rounds[key]
        if not qs:
            print("  (no round scheduled)")
            continue
        shown += 1
        for pos, q in enumerate(qs):
            res = next(results)
            if "error" in res:
                print(f"  {pos + 1}. [{q.get('type')}] {q.get('prompt')}\n     engine error: {res['error']}")
                continue
            p, a = res["played"], res["played"].get("answer")
            print(f"  {pos + 1}. [{p.get('type')}] {p.get('prompt')}")
            if isinstance(a, dict):
                print(f"     answer: {a.get('lat')}, {a.get('lng')}")
            else:
                print(f"     answer: {_fmt(a)} {p.get('unit', '')}")
                if p.get("unit") != q.get("unit"):
                    print(f"     authored as: {_fmt(q.get('answer'))} {q.get('unit')}")
                if pos < CARD_SLOTS:
                    print(f"     cards:  {' / '.join(res['labels'])}")
                else:
                    print("     input:  typed number")
            print(f"     why:    {p.get('explanation')}")
    return 0 if shown else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--file", type=Path, default=CALENDAR)
    ap.add_argument("--strict", action="store_true", help="treat warnings as failures")
    sub = ap.add_subparsers(dest="cmd")
    pv = sub.add_parser("preview", help="print a day (or range) of rounds as players see them")
    pv.add_argument("start")
    pv.add_argument("end", nargs="?")
    args = ap.parse_args(argv)

    calendar = json.loads(args.file.read_text())
    try:
        if args.cmd == "preview":
            return preview(calendar, args.start, args.end)
        rep = validate(calendar)
    except EngineUnavailable as exc:
        print(f"ERROR    {exc}")
        return 2

    days = sorted(calendar) if isinstance(calendar, dict) else []
    for w in rep.warnings:
        print(f"warning  {w}")
    for e in rep.errors:
        print(f"ERROR    {e}")
    span = f"{days[0]} to {days[-1]}" if days else "empty"
    print(f"\n{len(days)} days ({span}): {len(rep.errors)} error(s), {len(rep.warnings)} warning(s)")
    return 1 if rep.errors or (args.strict and rep.warnings) else 0


if __name__ == "__main__":
    sys.exit(main())
