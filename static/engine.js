// Five Big Things — core game engine, shared by every mode.
// Pure logic, no DOM: the scoring law, choice generation, and the
// session state machine. Each mode (daily/practice, junior, globe
// trainer, and future variations) supplies its questions and, when its
// scoring genuinely differs, a score strategy — everything else is
// inherited from here. Loaded before the mode scripts in the browser;
// exported for the node --test suite in tests/js/.

// The 1,000-point ladder: slots pay x1 x1 x2 x3 x3 of a 100-point base.
function multiplierFor(index) { return index < 2 ? 1 : index === 2 ? 2 : 3; }
function maxPointsFor(index) { return 100 * multiplierFor(index); }

function haversineKm(a, b) {
  const r = (x) => x * Math.PI / 180;
  const h = Math.sin(r(a.lat - b.lat) / 2) ** 2 + Math.cos(r(b.lat)) * Math.cos(r(a.lat)) * Math.sin(r(a.lng - b.lng) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// Base scores are 0-100; the session scales them by the slot's ladder
// multiplier. Number guesses decay with relative error; pins decay
// with distance (full marks at <=22 km falls out of the curve).
function scoreNumberGuess(answer, guess) {
  const n = Number(guess);
  if (!Number.isFinite(n) || n < 0) return null;
  const err = Math.abs(n - answer) / Math.max(answer, 1);
  return { base: Math.max(0, Math.round(100 * Math.exp(-2.1 * err))), distanceKm: null };
}
// Pin decay (recalibrated 2026-11-26, legacy #27): the old 900 km
// constant scored a 1,000 km miss at 33 and anything past ~4,000 km
// at zero — near misses felt like total misses. At 10,000 km the
// curve reads: 22 km → 100 (the scoring law's full-marks zone),
// 1,000 km → 90, 5,000 km → 61, 10,000 km → 37. The tail is cut
// hard at 15,000 km (0 points) — with one cheeky exception, Spencer's
// call: a pin within 250 km of the exact antipode scores 50,
// because nailing the precise opposite of the answer is its own
// kind of achievement. ("You were so bad it is impressive.")
const PIN_CUTOFF_KM = 15000;
const ANTIPODE_WINDOW_KM = 250;
const MAX_PIN_KM = 6371 * Math.PI; // ~20,015 km, the farthest a pin can be
function isAntipode(distanceKm) { return distanceKm >= MAX_PIN_KM - ANTIPODE_WINDOW_KM; }
function scorePinGuess(answer, pin) {
  if (!pin) return null;
  const km = haversineKm(answer, pin);
  if (isAntipode(km)) return { base: 50, distanceKm: km };
  if (km > PIN_CUTOFF_KM) return { base: 0, distanceKm: km };
  return { base: Math.max(0, Math.round(100 * Math.exp(-km / 10000))), distanceKm: km };
}
// Geo: is a point inside a country outline, and how far outside is it?
// polys = [polygon, ...], polygon = [outer ring, ...holes], ring = [[lng, lat], ...]
// (the shape of GLOBE_BORDERS in globe-borders.js).
// A ring's longitudes in a frame centered on frameLng, unwrapped
// continuously: each vertex shifts by whole turns so its step from
// the previous vertex stays within ±180°. Wrapping vertices
// independently instead streaks any ring that crosses the frame's
// antimeridian into a false edge through the pin — a South Atlantic
// pin scored "inside Australia" that way (Copilot, PR #61). With the
// unwrap, a ring stays whole wherever the pin sits.
function unwrapRing(ring, frameLng) {
  const rel = (lng) => ((lng - frameLng + 540) % 360) - 180;
  const out = new Array(ring.length);
  let prev = null;
  for (let i = 0; i < ring.length; i++) {
    let r = rel(ring[i][0]);
    if (prev !== null) r = prev + (((r - prev + 540) % 360) - 180);
    out[i] = r;
    prev = r;
  }
  return out;
}
function inRing(pt, ring) { // ray casting, in the pin's unwrapped frame (pin at 0)
  const lngs = unwrapRing(ring, pt.lng);
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = lngs[i], yi = ring[i][1], xj = lngs[j], yj = ring[j][1];
    if ((yi > pt.lat) !== (yj > pt.lat) && 0 < (xj - xi) * (pt.lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inPolygons(pt, polys) {
  return polys.some(([outer, ...holes]) => inRing(pt, outer) && !holes.some((h) => inRing(pt, h)));
}
function kmToPolygons(pt, polys) {
  // Local equirectangular projection around the point: accurate enough for scoring.
  const kx = 111.32 * Math.cos(pt.lat * Math.PI / 180), ky = 110.57;
  let best = Infinity;
  for (const poly of polys) for (const ring of poly) {
    const lngs = unwrapRing(ring, pt.lng);
    // The unwrapped ring is one of three neighboring longitude copies;
    // which copy it lands on depends on the ring's starting vertex, so
    // measure against all three and keep the nearest — the distance is
    // then the same however the ring happens to be rotated in the data
    // (Copilot review, PR #61).
    for (const shift of [-360, 0, 360]) {
      const ox = shift * kx;
      for (let i = 1; i < ring.length; i++) {
        const ax = lngs[i - 1] * kx + ox, ay = (ring[i - 1][1] - pt.lat) * ky;
        const bx = lngs[i] * kx + ox, by = (ring[i][1] - pt.lat) * ky;
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return best;
}
// km from a country: 0 anywhere inside it (or within graceKm of the line,
// since simplified outlines sit off the real coast), else km to the nearest border.
function kmOutside(pt, polys, graceKm = 0) {
  if (inPolygons(pt, polys)) return 0;
  const km = kmToPolygons(pt, polys);
  return km <= graceKm ? 0 : km;
}

function scoreQuestion(q, value) { return q.type === 'map' ? scorePinGuess(q.answer, value) : scoreNumberGuess(q.answer, value); }

// Junior country pins: the Globe trainer's border law (PR #41) brought
// to Junior. A "drop a pin on the country" question names its country
// by GLOBE_BORDERS id (q.country), and any pin inside the outline — or
// within the grace band below, since the simplified Natural Earth
// borders sit off the real coast — earns full marks with distanceKm 0.
// A pin outside falls back to the ordinary distance-to-center curve
// unchanged, so near misses still score like pins do. Borders are
// passed in (not read from a global) so this stays node-testable;
// callers without the border data get the plain distance law.
const COUNTRY_BORDER_GRACE_KM = 15;
function scoreJuniorQuestion(q, value, borders) {
  if (q.type === 'map' && value && q.country && borders && borders[q.country]
      && kmOutside(value, borders[q.country], COUNTRY_BORDER_GRACE_KM) === 0) {
    return { base: 100, distanceKm: 0 };
  }
  return scoreQuestion(q, value);
}

// Default choice cards for number/percent questions (MB-006). The 1x card
// is the exact answer, decimals and all, so it can always be picked. The
// fillers are 0.5x / 0.8x / 1.3x, rounded to the answer's own precision
// (26.2 -> 13.1 / 21 / 34.1), never negative (percent clamped to 0-100),
// deduped, and padded back to four with answer +/- whole steps at that
// precision. Rotated by a hash of the question id so the right card is not
// always in the same seat. A mode with its own choice strategy (the
// trainer uses strings) builds the same {value, label, marker} shape itself.
function decimalsOf(n) {
  const m = String(n).match(/\.(\d+)$/);
  return m ? Math.min(m[1].length, 6) : 0;
}

function numberChoices(q) {
  const answer = Number(q.answer);
  const dp = decimalsOf(answer), step = Math.pow(10, -dp);
  // Calendar percentage questions are authored as type 'number' with
  // unit 'percent' (not type 'percent'), so cap on the unit as well.
  const unit = String(q.unit || '').trim().toLowerCase();
  const max = q.type === 'percent' || unit === 'percent' || unit === '%' ? 100 : Infinity;
  const fix = (v) => Number(Math.min(max, Math.max(0, v)).toFixed(dp));
  const values = [answer];
  const add = (v) => { if (v >= 0 && v <= max && !values.includes(v)) values.push(v); };
  for (const f of [0.5, 0.8, 1.3]) add(fix(answer * f));
  for (let k = 1; values.length < 4 && k <= 8; k++) {
    add(fix(answer + k * step));
    if (values.length < 4) add(fix(answer - k * step));
  }
  // Keep the ladder's low-to-high order, then rotate the seats.
  values.sort((a, b) => a - b);
  const shift = [...String(q.id)].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4;
  return values.slice(shift).concat(values.slice(0, shift)).slice(0, 4);
}

function defaultChoices(q) {
  return numberChoices(q).map((value, i) => ({ value, label: unitLabel(value, q.unit), marker: String.fromCharCode(65 + i) }));
}

// "1 island", not "1 islands". Units are authored plural; a value of
// exactly 1 takes the singular. The plural word is the first one that
// has a singular form — "miles per hour" -> "mile per hour", "degrees
// Fahrenheit" -> "degree Fahrenheit", "square miles" -> "square mile",
// "light-years" -> "light-year" — and a unit led by a magnitude
// ("1 million years") stays plural, as English has it.
const SINGULAR = { feet: 'foot', teeth: 'tooth', people: 'person', men: 'man', women: 'woman', children: 'child', mice: 'mouse', geese: 'goose', vertices: 'vertex', vertebrae: 'vertebra', dominoes: 'domino', volcanoes: 'volcano', tornadoes: 'tornado', potatoes: 'potato', tomatoes: 'tomato', heroes: 'hero', echoes: 'echo', species: 'species', series: 'series', aircraft: 'aircraft', sheep: 'sheep', fish: 'fish', deer: 'deer' };
const MAGNITUDES = new Set(['hundred', 'thousand', 'million', 'billion', 'trillion', 'quadrillion']);
function singularWord(word) {
  const lower = word.toLowerCase();
  if (lower in SINGULAR) return SINGULAR[lower] === lower ? null : word.slice(0, 1) + SINGULAR[lower].slice(1);
  const hyphen = word.lastIndexOf('-');
  if (hyphen > 0) { const tail = singularWord(word.slice(hyphen + 1)); return tail ? word.slice(0, hyphen + 1) + tail : null; }
  if (word.length < 3 || !/s$/i.test(word) || /(ss|us|is)$/i.test(word)) return null;
  if (/[^aeiou]ies$/i.test(word)) return word.slice(0, -3) + 'y';
  if (/(ch|sh|x|z)es$/i.test(word)) return word.slice(0, -2); // -oes plurals are listed above: toes -> toe, not to
  return word.slice(0, -1);
}
function singularUnit(unit) {
  const words = String(unit || '').split(' ');
  if (MAGNITUDES.has(words[0].toLowerCase())) return unit;
  for (let i = 0; i < words.length; i++) {
    const one = singularWord(words[i]);
    if (one) { words[i] = one; return words.join(' '); }
  }
  return unit;
}
function unitLabel(value, unit) {
  const n = Number(value);
  return `${Number.isFinite(n) ? n.toLocaleString() : value} ${n === 1 ? singularUnit(unit) : unit}`;
}

// The session state machine. score(q, value, index) must return
// {base, distanceKm} or null for "no valid answer yet". Submitted
// entries are {value, base, points, maxPoints, distanceKm} where
// points = round(base x ladder multiplier for the slot).
function createSession({ questions = [], score = scoreQuestion } = {}) {
  return {
    questions, index: 0, answers: [], locked: false,
    current() { return this.questions[this.index]; },
    get done() { return this.index >= this.questions.length; },
    submit(value) {
      if (this.locked) return null;
      const q = this.current(); if (!q) return null;
      const r = score(q, value, this.index); if (!r) return null;
      const maxPoints = maxPointsFor(this.index);
      const points = Math.round(r.base * maxPoints / 100);
      this.locked = true;
      const entry = { value, base: r.base, points, maxPoints, distanceKm: r.distanceKm ?? null };
      this.answers.push(entry);
      return entry;
    },
    advance() {
      if (!this.locked) return false;
      this.index += 1; this.locked = false;
      return !this.done;
    },
    total() { return this.answers.reduce((n, a) => n + a.points, 0); },
    reset(qs) { this.questions = qs || []; this.index = 0; this.answers = []; this.locked = false; },
  };
}

// Spencer's rule: measurement questions are ASKED in imperial units —
// feet, miles, inches for length; square miles, square feet, acres
// for area — the numbers people actually carry in their heads
// (Everest is 29,032 feet, not 8,849 meters). The bank stays as
// authored; this converts at presentation time, and the unit picker
// still lets a player switch to any unit they think in. Scoring is
// relative-error, so converting changes nothing about fairness.
// Kilometers become feet below 50,000 ft (heights and human-scale
// distances are quoted in feet — Everest included) and miles above.
// The conversion factors themselves come from units.js (LENGTH_UNITS in
// meters, AREA_UNITS in square meters), the one table the unit picker
// also uses. Resolved at call time: in the browser units.js is loaded
// before this file on every page that converts; in node it is required.
function unitTables() {
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') return require('./units.js');
  return { LENGTH_UNITS, AREA_UNITS };
}
// Each metric area unit's imperial ask.
const AREA_IMPERIAL = { 'square kilometers': 'square miles', 'square meters': 'square feet', hectares: 'acres' };
function roundSig(n, sig = 5) {
  if (n === 0) return 0;
  const p = Math.pow(10, sig - Math.ceil(Math.log10(Math.abs(n))));
  return Math.round(n * p) / p;
}
function imperializeQuestion(q) {
  if (!q || q.type === 'map') return q;
  const { LENGTH_UNITS: METERS_PER, AREA_UNITS: SQUARE_METERS_PER } = unitTables();
  const from = String(q.unit || '').trim().toLowerCase();
  let per = null, to = null;
  if (from in AREA_IMPERIAL) {
    per = SQUARE_METERS_PER; to = AREA_IMPERIAL[from];
  } else if (from in METERS_PER && from !== 'feet' && from !== 'miles' && from !== 'inches') {
    per = METERS_PER;
    const meters = Number(q.answer) * per[from];
    to = from === 'centimeters' ? 'inches' : (meters / per.feet >= 50000 ? 'miles' : 'feet');
  }
  if (!per) return q;
  let answer = roundSig(Number(q.answer) * per[from] / per[to]);
  // Small areas step down a unit (Copilot review, PR #55):
  // scoreNumberGuess floors its error denominator at max(answer, 1),
  // so an answer that lands below 1 in the target unit scores more
  // generously than the same answer as authored — Uxmal's 2 square
  // kilometers became 0.77 square miles and a zero guess earned 20
  // base instead of 12. Walk down square miles -> acres -> square
  // feet until the answer is at least 1 (2 km2 asks as 494 acres),
  // the area analogue of length's feet-vs-miles scale choice.
  if (per === SQUARE_METERS_PER && answer < 1) {
    const ladder = ['square miles', 'acres', 'square feet'];
    let i = ladder.indexOf(to);
    while (answer < 1 && i < ladder.length - 1) {
      i += 1; to = ladder[i];
      answer = roundSig(Number(q.answer) * per[from] / per[to]);
    }
  }
  // Swap the unit word in the title and prompt, keeping its case
  // ("Kilometers wide is Saturn" -> "Miles wide is Saturn").
  const swapUnit = (text) => text ? text.replace(new RegExp(`\\b${from}\\b`, 'gi'), (w) => w[0] === w[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to) : text;
  // In the explanation, convert only the answer's own figure; any other
  // metric numbers stay true as written. If the figure isn't there,
  // keep the text and add the converted answer.
  let explanation = q.explanation;
  const newFigure = `${answer.toLocaleString('en-US')} ${to}`;
  if (explanation) {
    const oldFigure = `${Number(q.answer).toLocaleString('en-US')} ${from}`;
    explanation = explanation.includes(oldFigure) ? explanation.split(oldFigure).join(newFigure) : `${explanation} That's about ${newFigure}.`;
  }
  return { ...q, answer, unit: to, title: swapUnit(q.title), prompt: swapUnit(q.prompt), explanation };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { multiplierFor, maxPointsFor, haversineKm, inPolygons, kmToPolygons, kmOutside, scoreNumberGuess, scorePinGuess, scoreQuestion, scoreJuniorQuestion, COUNTRY_BORDER_GRACE_KM, defaultChoices, numberChoices, unitLabel, singularUnit, createSession, imperializeQuestion, isAntipode };
