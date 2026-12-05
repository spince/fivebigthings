"""Validate and preview the daily question calendar (MB-071).

    python tools/calendar_check.py                     # validate data/question-calendar.json
    python tools/calendar_check.py --strict            # warnings fail too
    python tools/calendar_check.py preview 2027-01-20  # print one day's round
    python tools/calendar_check.py preview 2027-01-20 2027-01-26

Errors break the game or its promises (gaps, wrong shape, duplicate ids,
answers the engine cannot score or build choice cards for) and exit 1, so
CI blocks the PR. Warnings are editorial smells worth a look (near-duplicate
prompts, an explanation that never states the answer, a pin repeated within
a kilometre) and are printed without failing unless --strict is set.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CALENDAR = ROOT / "data" / "question-calendar.json"

# A round is four number questions then the map pin — the scoring ladder
# (x1 x1 x2 x3 x3) and the daily screen both assume this order.
SLOTS = ["q1", "q2", "q3", "q4", "map"]
SLOT_TYPES = ["number", "number", "number", "number", "map"]
REQUIRED = ["id", "type", "title", "prompt", "unit", "answer", "explanation"]


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def error(self, where: str, msg: str) -> None:
        self.errors.append(f"{where}: {msg}")

    def warn(self, where: str, msg: str) -> None:
        self.warnings.append(f"{where}: {msg}")


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _decimals(n: float) -> int:
    m = re.search(r"\.(\d+)$", repr(n) if isinstance(n, float) else str(n))
    return min(len(m.group(1)), 6) if m else 0


def number_choices(answer: float) -> list[float]:
    """Python port of numberChoices() in static/engine.js (MB-006), minus the
    seat rotation: the exact answer plus 0.5x / 0.8x / 1.3x fillers at the
    answer's precision, deduped, padded with +/- whole steps."""
    dp = _decimals(answer)
    step = 10 ** -dp

    def fix(v: float) -> float:
        # Number.prototype.toFixed rounds the exact binary value half-up;
        # Python's round() is half-even, so go through Decimal to match.
        q = Decimal(max(0.0, v)).quantize(Decimal(1).scaleb(-dp), rounding=ROUND_HALF_UP)
        return int(q) if dp == 0 else float(q)

    values = [answer]

    def add(v: float) -> None:
        if v >= 0 and v not in values:
            values.append(v)

    for f in (0.5, 0.8, 1.3):
        add(fix(answer * f))
    k = 1
    while len(values) < 4 and k <= 8:
        add(fix(answer + k * step))
        if len(values) < 4:
            add(fix(answer - k * step))
        k += 1
    return sorted(values)


def _normalize_prompt(p: str) -> str:
    p = p.lower()
    p = re.sub(r"^(about|roughly|approximately)\s+", "", p)
    return re.sub(r"[^a-z0-9]+", " ", p).strip()


NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
                "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
                "nineteen", "twenty"]

# Units the engine converts at presentation time (imperializeQuestion in
# static/engine.js), so a small authored answer is not small when asked.
CONVERTED_UNITS = {"centimeters", "meters", "kilometers", "square meters", "square kilometers", "hectares"}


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
    return 6371 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def check_question(day: str, pos: int, q: dict, rep: Report) -> None:
    where = f"{day} #{pos + 1} ({q.get('id', '?')})"
    missing = [k for k in REQUIRED if k not in q]
    if missing:
        rep.error(where, f"missing field(s): {', '.join(missing)}")
        return
    for k in ("id", "type", "title", "prompt", "unit", "explanation"):
        if not isinstance(q[k], str) or not q[k].strip():
            rep.error(where, f"'{k}' must be a non-empty string")
    if q["type"] != SLOT_TYPES[pos]:
        rep.error(where, f"slot {pos + 1} must be a {SLOT_TYPES[pos]} question, got '{q['type']}'")
        return

    # ids read <day after the calendar key>-<slot>; the one-day offset is
    # historic and kept stable because results and bug reports cite ids.
    expected_id = f"{(date.fromisoformat(day) + timedelta(days=1)):%Y%m%d}-{SLOTS[pos]}"
    if q["id"] != expected_id:
        rep.error(where, f"id should be '{expected_id}' (pasted or misplaced question?)")

    a = q["answer"]
    if q["type"] == "number":
        if not _is_number(a):
            rep.error(where, f"answer must be a number, got {a!r}")
            return
        if a <= 0:
            rep.error(where, f"answer must be positive, got {a}")
            return
        choices = number_choices(a)
        if len(choices) < 4 or a not in choices:
            rep.error(where, f"MB-006 choice cards cannot be built for answer {a}: {choices}")
        if a < 1 and q["unit"].strip().lower() not in CONVERTED_UNITS:
            rep.warn(where, f"answer {a} {q['unit']} is below 1; scoring floors the error denominator at 1, so this plays easy — consider a smaller unit")
        expl = q["explanation"].replace("\u202f", " ").replace("\u00a0", " ").lower()
        if not any(re.search(rf"(?<![\w.,]){re.escape(s)}(?![\w]|[.,]\d)", expl) for s in _answer_strings(a)):
            rep.warn(where, "explanation never states the answer as a number")
    else:  # map
        if not isinstance(a, dict) or not _is_number(a.get("lat")) or not _is_number(a.get("lng")):
            rep.error(where, f"map answer must be {{lat, lng}} numbers, got {a!r}")
            return
        if not -90 <= a["lat"] <= 90 or not -180 <= a["lng"] <= 180:
            rep.error(where, f"map answer out of range: {a}")
        if q["unit"] != "km":
            rep.error(where, f"map unit must be 'km', got '{q['unit']}'")


def validate(calendar: dict) -> Report:
    rep = Report()
    if not isinstance(calendar, dict) or not calendar:
        rep.error("calendar", "must be a non-empty object keyed by YYYY-MM-DD")
        return rep

    days = list(calendar)
    try:
        parsed = [date.fromisoformat(d) for d in days]
    except ValueError as exc:
        rep.error("calendar", f"bad date key: {exc}")
        return rep
    if days != sorted(days):
        rep.error("calendar", "date keys are out of order")
    for prev, cur in zip(sorted(parsed), sorted(parsed)[1:]):
        if cur - prev != timedelta(days=1):
            rep.error("calendar", f"gap between {prev} and {cur}")

    ids: dict[str, str] = {}
    prompts: dict[str, str] = {}
    loose: dict[str, list[str]] = defaultdict(list)
    pins: list[tuple[str, dict, str]] = []
    for day in days:
        qs = calendar[day]
        if not isinstance(qs, list) or len(qs) != 5:
            rep.error(day, f"must have exactly 5 questions, has {len(qs) if isinstance(qs, list) else type(qs).__name__}")
            continue
        for pos, q in enumerate(qs):
            if not isinstance(q, dict):
                rep.error(f"{day} #{pos + 1}", "question must be an object")
                continue
            check_question(day, pos, q, rep)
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
            if q.get("type") == "map" and isinstance(q.get("answer"), dict) and _is_number(q["answer"].get("lat")) and _is_number(q["answer"].get("lng")):
                pins.append((day, q["answer"], q.get("prompt", "")))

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


def preview(calendar: dict, start: str, end: str | None) -> int:
    first, last = date.fromisoformat(start), date.fromisoformat(end or start)
    shown = 0
    day = first
    while day <= last:
        key = day.isoformat()
        qs = calendar.get(key)
        print(f"\n== {key} ({day:%A}) ==")
        if not qs:
            print("  (no round scheduled)")
        else:
            for pos, q in enumerate(qs):
                a = q.get("answer")
                shown_answer = f"{a['lat']}, {a['lng']}" if isinstance(a, dict) else f"{a:,} {q.get('unit', '')}"
                print(f"  {pos + 1}. [{q.get('type')}] {q.get('prompt')}")
                print(f"     answer: {shown_answer}")
                if q.get("type") == "number" and _is_number(a):
                    print(f"     cards:  {' / '.join(f'{c:,}' for c in number_choices(a))}")
                print(f"     why:    {q.get('explanation')}")
            shown += 1
        day += timedelta(days=1)
    return 0 if shown else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--file", type=Path, default=CALENDAR)
    ap.add_argument("--strict", action="store_true", help="treat warnings as failures")
    sub = ap.add_subparsers(dest="cmd")
    pv = sub.add_parser("preview", help="print a day (or range) of rounds with answers")
    pv.add_argument("start")
    pv.add_argument("end", nargs="?")
    args = ap.parse_args(argv)

    calendar = json.loads(args.file.read_text())
    if args.cmd == "preview":
        return preview(calendar, args.start, args.end)

    rep = validate(calendar)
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
