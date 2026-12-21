import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { multiplierFor, maxPointsFor, haversineKm, scoreNumberGuess, scorePinGuess, defaultChoices, createSession, imperializeQuestion, isAntipode, unitLabel, singularUnit } = require('../../static/engine.js');

test('the ladder is x1 x1 x2 x3 x3 = 100/100/200/300/300', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(multiplierFor), [1, 1, 2, 3, 3]);
  assert.deepEqual([0, 1, 2, 3, 4].map(maxPointsFor), [100, 100, 200, 300, 300]);
});

test('number scoring: exact answer earns full base, error decays it', () => {
  assert.equal(scoreNumberGuess(88, 88).base, 100);
  assert.equal(scoreNumberGuess(100, 150).base, Math.round(100 * Math.exp(-2.1 * 0.5)));
  assert.equal(scoreNumberGuess(100, -5), null);
  assert.equal(scoreNumberGuess(100, 'abc'), null);
  assert.equal(scoreNumberGuess(100, '50').base, Math.round(100 * Math.exp(-2.1 * 0.5)));
});

test('pin scoring: <=22 km is (near) full marks, distance decays', () => {
  const paris = { lat: 48.8566, lng: 2.3522 };
  assert.equal(scorePinGuess(paris, paris).base, 100);
  assert.equal(scorePinGuess(paris, paris).distanceKm, 0);
  const near = scorePinGuess(paris, { lat: 48.9, lng: 2.4 });
  assert.ok(near.distanceKm < 22 && near.base === 100);
  // The recalibrated curve, pinned (1° of latitude = 111.195 km):
  // 1,000 km → 90, 5,000 km → 61, 10,000 km → 37.
  assert.equal(scorePinGuess(paris, { lat: 48.8566 + 8.9932, lng: 2.3522 }).base, 90);
  assert.equal(scorePinGuess(paris, { lat: 48.8566 + 44.9661, lng: 2.3522 }).base, 61);
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 89.9321, lng: 0 }).base, 37);
  // The tail: hard cutoff past 15,000 km — except the antipode.
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 0, lng: 134.7 }).base, 22); // ~14,979 km, still on the curve
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 0, lng: 143.9 }).base, 0); // ~16,001 km, cut off
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 0, lng: 177 }).base, 0); // 19,681 km — dead zone, not antipode enough
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 0, lng: 179 }).base, 50); // 19,904 km — inside the antipode window
  assert.equal(scorePinGuess({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }).base, 50); // the exact antipode
  assert.ok(isAntipode(20015) && !isAntipode(19000));
  // On Q5's x3 slot the session rounds the base first, then scales:
  // 1,000 km -> 90 x 3 = 270, the antipode -> 50 x 3 = 150.
  const q5 = (pin) => { const s = createSession({ questions: [0, 1, 2, 3, 4].map(() => ({ type: 'map', answer: { lat: 0, lng: 0 } })) }); for (let i = 0; i < 4; i++) { s.submit({ lat: 0, lng: 0 }); s.advance(); } return s.submit(pin); };
  assert.equal(q5({ lat: 8.9932, lng: 0 }).points, 270);
  assert.equal(q5({ lat: 0, lng: 180 }).points, 150);
  assert.equal(q5({ lat: 0, lng: 0 }).points, 300);
  assert.equal(scorePinGuess(paris, null), null);
  assert.ok(Math.abs(haversineKm(paris, { lat: 51.5074, lng: -0.1278 }) - 343) < 5);
});

test('defaultChoices builds the 0.5/0.8/1/1.3 ladder with unit labels', () => {
  const cs = defaultChoices({ answer: 100, unit: 'keys', type: 'number', id: 'x' }); // id hash shift 0
  assert.deepEqual(cs.map((c) => c.value), [50, 80, 100, 130]);
  assert.equal(cs[2].label, '100 keys');
  assert.deepEqual(cs.map((c) => c.marker), ['A', 'B', 'C', 'D']);
  const pct = defaultChoices({ answer: 90, unit: '%', type: 'percent', id: 'x' });
  assert.ok(pct.every((c) => c.value <= 100));
});

test('defaultChoices pads deduped values back to four cards', () => {
  const cs = defaultChoices({ answer: 2, unit: 'legs', type: 'number', id: 'x' });
  assert.equal(cs.length, 4);
  assert.ok(cs.some((c) => c.value === 2));
  assert.equal(new Set(cs.map((c) => c.value)).size, 4);
});

test('session: submit locks, scales by the ladder, advance walks the round', () => {
  const qs = [
    { type: 'number', answer: 10, unit: 'x' }, { type: 'number', answer: 20, unit: 'x' },
    { type: 'number', answer: 30, unit: 'x' }, { type: 'number', answer: 40, unit: 'x' },
    { type: 'map', answer: { lat: 0, lng: 0 }, unit: 'km' },
  ];
  const s = createSession({ questions: qs });
  assert.equal(s.submit(10).points, 100);          // slot 1: base 100 x1
  assert.equal(s.submit(10), null);                // locked — no double submit
  assert.equal(s.advance(), true);
  assert.equal(s.submit(999).points, 0);           // way off
  s.advance();
  assert.equal(s.submit(30).points, 200);          // slot 3: base 100 x2
  s.advance();
  assert.equal(s.submit(20).points, Math.round(Math.round(100 * Math.exp(-2.1 * 0.5)) * 3));
  s.advance();
  assert.equal(s.submit({ lat: 0, lng: 0 }).points, 300); // slot 5 pin, exact
  assert.equal(s.total(), 100 + 0 + 200 + Math.round(Math.round(100 * Math.exp(-2.1 * 0.5)) * 3) + 300);
  assert.equal(s.advance(), false);
  assert.equal(s.done, true);
});

test('session: a custom score strategy replaces the default law', () => {
  const s = createSession({ questions: [{ type: 'choice' }, { type: 'choice' }], score: (q, v) => ({ base: v === 'right' ? 100 : 0, distanceKm: null }) });
  assert.equal(s.submit('right').points, 100);
  s.advance();
  assert.equal(s.submit('wrong').points, 0);
});

test('country borders: inside scores 0 km, holes and distance outside', () => {
  const { inPolygons, kmToPolygons, kmOutside } = require('../../static/engine.js');
  // A 10°x10° square at the equator with a 2°x2° hole in the middle.
  const square = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]];
  const polys = [square];
  assert.equal(inPolygons({ lat: 2, lng: 2 }, polys), true);
  assert.equal(inPolygons({ lat: 5, lng: 5 }, polys), false); // in the hole
  assert.equal(inPolygons({ lat: 2, lng: 12 }, polys), false);
  assert.equal(kmOutside({ lat: 2, lng: 2 }, polys), 0);
  // 1° of longitude east of the edge at lat 2 is ~111 km.
  const km = kmToPolygons({ lat: 2, lng: 11 }, polys);
  assert.ok(km > 105 && km < 115, `got ${km}`);
  assert.equal(kmOutside({ lat: 2, lng: 10.1 }, polys, 15), 0); // within the grace band
  assert.ok(kmOutside({ lat: 2, lng: 11 }, polys, 15) > 100);
});

test('imperializeQuestion asks in feet/miles/inches (Spencer rule)', () => {
  const everestM = imperializeQuestion({ type: 'number', answer: 8849, unit: 'meters', prompt: 'About how many meters tall is Everest?', explanation: 'It stands 8,849 meters.' });
  assert.equal(everestM.unit, 'feet');
  assert.equal(everestM.answer, 29032); // the number everyone knows
  assert.ok(everestM.prompt.includes('feet') && !everestM.prompt.includes('meters'));
  assert.ok(everestM.explanation.includes('29,032 feet'));
  const everestKm = imperializeQuestion({ type: 'number', answer: 8.849, unit: 'kilometers', prompt: 'How many kilometers?', explanation: '' });
  assert.equal(everestKm.unit, 'feet'); // km-authored Everest still lands in feet
  const orbit = imperializeQuestion({ type: 'number', answer: 2400000, unit: 'kilometers', prompt: 'How many kilometers?', explanation: '' });
  assert.equal(orbit.unit, 'miles');
  // the title converts too, keeping its capital letter
  const saturn = imperializeQuestion({ type: 'number', answer: 120536, unit: 'kilometers', title: 'Kilometers wide is Saturn', prompt: 'About how many kilometers wide is Saturn?', explanation: 'About 120,536 kilometers, roughly 9 times Earth (12,742 kilometers).' });
  assert.equal(saturn.title, 'Miles wide is Saturn');
  assert.ok(saturn.explanation.includes('74,898 miles') && saturn.explanation.includes('12,742 kilometers')); // other figures stay true
  const noFigure = imperializeQuestion({ type: 'number', answer: 8849, unit: 'meters', prompt: 'How many meters?', explanation: 'It is the tallest mountain above sea level.' });
  assert.equal(noFigure.explanation, "It is the tallest mountain above sea level. That's about 29,032 feet.");
  assert.ok(Math.abs(orbit.answer - 1491290) / 1491290 < 0.001);
  const ruler = imperializeQuestion({ type: 'number', answer: 30, unit: 'centimeters', prompt: 'How many centimeters?', explanation: '' });
  assert.equal(ruler.unit, 'inches');
  // already imperial, non-length, and map questions pass through untouched
  const whale = { type: 'number', answer: 80, unit: 'feet', prompt: 'How many feet?', explanation: '' };
  assert.equal(imperializeQuestion(whale), whale);
  const keys = { type: 'number', answer: 88, unit: 'keys', prompt: 'How many keys?', explanation: '' };
  assert.equal(imperializeQuestion(keys), keys);
  const pin = { type: 'map', answer: { lat: 0, lng: 0 }, unit: 'km' };
  assert.equal(imperializeQuestion(pin), pin);
});

test('imperializeQuestion asks area in square miles/feet/acres (Spencer rule)', () => {
  // The Dec 4, 2026 regression: this question shipped asked in square
  // kilometers with no unit picker, because neither imperialize nor
  // the picker knew area units at all.
  const beijing = imperializeQuestion({ type: 'number', answer: 16410, unit: 'square kilometers', title: 'Square kilometers does Beijing cover', prompt: 'About how many square kilometers does Beijing cover?', explanation: 'A commonly cited estimate is about 16,410 square kilometers.' });
  assert.equal(beijing.unit, 'square miles');
  assert.ok(Math.abs(beijing.answer - 6336) / 6336 < 0.001, `answer ${beijing.answer}`);
  assert.equal(beijing.title, 'Square miles does Beijing cover');
  assert.ok(beijing.prompt.includes('square miles') && !beijing.prompt.includes('kilometers'));
  assert.ok(beijing.explanation.includes('6,335.9 square miles'));
  const hagia = imperializeQuestion({ type: 'number', answer: 7500, unit: 'square meters', prompt: 'About how many square meters?', explanation: '' });
  assert.equal(hagia.unit, 'square feet');
  assert.ok(Math.abs(hagia.answer - 80729) / 80729 < 0.001, `answer ${hagia.answer}`);
  const himeji = imperializeQuestion({ type: 'number', answer: 23, unit: 'hectares', prompt: 'About how many hectares?', explanation: '' });
  assert.equal(himeji.unit, 'acres');
  assert.ok(Math.abs(himeji.answer - 56.834) / 56.834 < 0.001, `answer ${himeji.answer}`);
  // already-imperial area passes through untouched
  const pacific = { type: 'number', answer: 63800000, unit: 'square miles', prompt: 'How many square miles?', explanation: '' };
  assert.equal(imperializeQuestion(pacific), pacific);
});

const { measureUnit, unitTableFor, convertMeasure } = require('../../static/units.js');

test('a guess typed in metric area scores like the same guess in imperial', () => {
  const q = imperializeQuestion({ type: 'number', answer: 16410, unit: 'square kilometers', prompt: 'About how many square kilometers?', explanation: '' });
  // The player picks "square kilometers" in the picker and types the
  // metric figure; mountInput converts it to the question's unit.
  const converted = convertMeasure(16410, 'square kilometers', q.unit);
  assert.equal(scoreNumberGuess(q.answer, converted).base, 100);
  const halfOff = convertMeasure(8210, 'square kilometers', q.unit);
  assert.equal(scoreNumberGuess(q.answer, halfOff).base, scoreNumberGuess(q.answer, q.answer / 2).base);
});

test('imperializeQuestion never lets an answer drop below 1 (Uxmal scoring parity)', () => {
  // Copilot review, PR #55: scoreNumberGuess floors its denominator
  // at max(answer, 1), so 2 km2 -> 0.77 sq mi paid a zero guess 20
  // base instead of the authored 12. Small areas step down a unit.
  const uxmal = imperializeQuestion({ type: 'number', answer: 2, unit: 'square kilometers', prompt: 'About how many square kilometers does the Uxmal archaeological zone cover?', explanation: 'The zone covers about 2 square kilometers.' });
  assert.equal(uxmal.unit, 'acres');
  assert.ok(Math.abs(uxmal.answer - 494.21) / 494.21 < 0.001, `answer ${uxmal.answer}`);
  assert.ok(uxmal.prompt.includes('acres') && !uxmal.prompt.includes('kilometers'));
  assert.equal(scoreNumberGuess(uxmal.answer, 0).base, scoreNumberGuess(2, 0).base);
  // the real bank entry behaves the same way
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  const raw = calendar['2026-12-15'].find((q) => q.id === '20261216-q4');
  const played = imperializeQuestion(raw);
  assert.equal(played.unit, 'acres');
  assert.equal(scoreNumberGuess(played.answer, 0).base, scoreNumberGuess(raw.answer, 0).base);
});

test('every scheduled area question keeps its zero-guess score after imperializing', () => {
  const { areaUnit } = require('../../static/units.js');
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  let checked = 0;
  for (const [day, questions] of Object.entries(calendar)) {
    for (const raw of questions) {
      if (raw.type === 'map' || !areaUnit(raw.unit)) continue;
      const played = imperializeQuestion(raw);
      assert.equal(scoreNumberGuess(played.answer, 0).base, scoreNumberGuess(raw.answer, 0).base, `${day} ${raw.id}: zero-guess score changed by conversion`);
      checked++;
    }
  }
  assert.ok(checked > 50, `only ${checked} area questions checked`);
});

test('every scheduled measurement question is asked in imperial with a working picker', () => {
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  const IMPERIAL = new Set(['feet', 'miles', 'inches', 'square feet', 'square miles', 'acres']);
  let checked = 0;
  for (const [day, questions] of Object.entries(calendar)) {
    for (const raw of questions) {
      if (raw.type === 'map' || !measureUnit(raw.unit)) continue;
      const q = imperializeQuestion(raw);
      assert.ok(IMPERIAL.has(q.unit), `${day} ${raw.id}: asked in "${q.unit}", not imperial`);
      const table = unitTableFor(q.unit);
      assert.ok(table && Object.keys(table).length >= 2, `${day} ${raw.id}: no unit picker for "${q.unit}"`);
      checked++;
    }
  }
  assert.ok(checked > 100, `only ${checked} measurement questions checked`);
});

// MB-006: the exact answer is always a card; fillers are distinct, non-negative,
// and rounded to the answer's own precision.
const fs = require('node:fs');
function assertGoodChoices(q, where) {
  const values = defaultChoices(q).map((c) => c.value);
  assert.equal(values.length, 4, `${where}: four cards`);
  assert.equal(new Set(values).size, 4, `${where}: distinct cards ${values}`);
  assert.ok(values.includes(Number(q.answer)), `${where}: exact answer ${q.answer} in ${values}`);
  assert.ok(values.every((v) => Number.isFinite(v) && v >= 0), `${where}: non-negative ${values}`);
  if (q.type === 'percent' || q.unit === 'percent' || q.unit === '%') assert.ok(values.every((v) => v <= 100), `${where}: percent <= 100`);
}

test('defaultChoices keeps a decimal answer exact (marathon 26.2 miles)', () => {
  const cs = defaultChoices({ answer: 26.2, unit: 'miles', type: 'number', id: 'x' });
  assert.deepEqual(cs.map((c) => c.value), [13.1, 21, 26.2, 34.1]);
  assert.equal(cs[2].label, '26.2 miles');
});

test('defaultChoices never offers a negative filler (1 moon)', () => {
  const cs = defaultChoices({ answer: 1, unit: 'moons', type: 'number', id: 'x' });
  assert.deepEqual(cs.map((c) => c.value), [0, 1, 2, 3]);
});

test('defaultChoices rounds small decimals at the answer precision (Burj Khalifa 0.828 km)', () => {
  const cs = defaultChoices({ answer: 0.828, unit: 'km', type: 'number', id: 'x' });
  assert.deepEqual(cs.map((c) => c.value), [0.414, 0.662, 0.828, 1.076]);
});

test('defaultChoices clamps percent fillers and still finds four (99%)', () => {
  assertGoodChoices({ answer: 99, unit: '%', type: 'percent', id: 'x' }, '99%');
  assertGoodChoices({ answer: 100, unit: '%', type: 'percent', id: 'x' }, '100%');
  assertGoodChoices({ answer: 0, unit: '%', type: 'percent', id: 'x' }, '0%');
});

test('defaultChoices caps calendar-style percent questions (type number, unit percent) at 100', () => {
  // Regression (PR #74 Copilot): calendar percentages use type 'number'
  // with unit 'percent', which the old type-only cap missed — a 92%
  // watermelon offered 120 percent.
  assertGoodChoices({ answer: 92, unit: 'percent', type: 'number', id: '20270511-q3' }, '92 percent (number/percent)');
  assertGoodChoices({ answer: 95, unit: 'percent', type: 'number', id: '20270513-q1' }, '95 percent (number/percent)');
  assertGoodChoices({ answer: 98, unit: 'percent', type: 'number', id: '20270513-q2' }, '98 percent (number/percent)');
  const cs = defaultChoices({ answer: 92, unit: 'percent', type: 'number', id: '20270511-q3' });
  assert.ok(cs.every((c) => c.value <= 100), `choices ${cs.map((c) => c.value)}`);
});

test('every scheduled number question gets four good cards, as played (imperialized)', () => {
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  let checked = 0;
  for (const [day, questions] of Object.entries(calendar)) {
    questions.map(imperializeQuestion).forEach((q, i) => {
      if (q.type === 'map') return;
      assertGoodChoices(q, `${day} #${i + 1} ${q.id}`);
      checked++;
    });
  }
  assert.ok(checked > 0);
});

test('every junior number question gets four good cards', () => {
  const junior = JSON.parse(fs.readFileSync(new URL('../../data/junior-questions.json', import.meta.url), 'utf8'));
  for (const set of ['daily', 'practice']) {
    junior[set].forEach((q, i) => { if (q.type !== 'map') assertGoodChoices(q, `junior ${set} #${i + 1} ${q.id}`); });
  }
});

// Junior country pins: the trainer's border law (PR #41) — a pin
// anywhere inside the country earns full marks, where the old
// center-distance law docked an on-country pin (a kangaroo pin on
// Australia scored 291/300, "343 km away").
function loadBorders() {
  return new Function(fs.readFileSync(new URL('../../static/globe-borders.js', import.meta.url), 'utf8') + '; return GLOBE_BORDERS;')();
}
function juniorQuestions() {
  return JSON.parse(fs.readFileSync(new URL('../../data/junior-questions.json', import.meta.url), 'utf8'));
}

test('junior country pins: anywhere inside the country earns full marks', () => {
  const { scoreJuniorQuestion, COUNTRY_BORDER_GRACE_KM } = require('../../static/engine.js');
  const borders = loadBorders();
  const junior = juniorQuestions();
  const kangaroo = junior.daily.find((q) => q.id === 'jr-kangaroo');
  const panda = junior.practice.find((q) => q.id === 'jr-panda');
  assert.equal(kangaroo.country, 'aus');
  assert.equal(panda.country, 'chn');
  assert.equal(COUNTRY_BORDER_GRACE_KM, 15); // the trainer's grace band
  // Interior Australia (near Alice Springs) and coastal Sydney both
  // sit inside the outline: base 100, distance 0 — not the old curve.
  for (const pin of [{ lat: -23.8, lng: 133.88 }, { lat: -33.87, lng: 151.21 }]) {
    assert.deepEqual(scoreJuniorQuestion(kangaroo, pin, borders), { base: 100, distanceKm: 0 });
  }
  // Chengdu, deep inside China, for the panda question.
  assert.deepEqual(scoreJuniorQuestion(panda, { lat: 30.67, lng: 104.06 }, borders), { base: 100, distanceKm: 0 });
  // End to end through a session on the Junior strategy: the kangaroo
  // slot is Q5 (x3), and an in-country pin pays the full 300.
  const s = createSession({ questions: junior.daily, score: (q, v) => scoreJuniorQuestion(q, v, borders) });
  for (const q of junior.daily.slice(0, 4)) { s.submit(q.answer); s.advance(); }
  const entry = s.submit({ lat: -23.8, lng: 133.88 });
  assert.equal(entry.points, 300);
  assert.equal(entry.distanceKm, 0);
});

test('junior country pins: outside pins and borderless play keep the distance law', () => {
  const { scoreJuniorQuestion, scoreQuestion } = require('../../static/engine.js');
  const borders = loadBorders();
  const kangaroo = juniorQuestions().daily.find((q) => q.id === 'jr-kangaroo');
  // Tasman Sea, ~155 km off the Brisbane coast: outside the grace
  // band, so the ordinary center-distance curve scores it, untouched.
  const sea = { lat: -27.5, lng: 155.0 };
  assert.deepEqual(scoreJuniorQuestion(kangaroo, sea, borders), scorePinGuess(kangaroo.answer, sea));
  assert.ok(scoreJuniorQuestion(kangaroo, sea, borders).distanceKm > 0);
  // No border data loaded (e.g. the asset failed): same distance law.
  const interior = { lat: -23.8, lng: 133.88 };
  assert.deepEqual(scoreJuniorQuestion(kangaroo, interior, null), scorePinGuess(kangaroo.answer, interior));
  // A map question with no country keeps distance scoring under Junior.
  const plain = { type: 'map', answer: { lat: 0, lng: 0 }, unit: 'km' };
  assert.deepEqual(scoreJuniorQuestion(plain, { lat: 1, lng: 1 }, borders), scorePinGuess(plain.answer, { lat: 1, lng: 1 }));
  // Number questions pass straight through the Junior strategy.
  assert.deepEqual(scoreJuniorQuestion({ type: 'number', answer: 8, unit: 'legs' }, 8, borders), scoreNumberGuess(8, 8));
  // No pin yet is still "no answer yet".
  assert.equal(scoreJuniorQuestion(kangaroo, null, borders), null);
  // Regular mode never learned the border law: the same in-country pin
  // still scores by distance through the default strategy.
  const regular = scoreQuestion(kangaroo, interior);
  assert.ok(regular.distanceKm > 100 && regular.base < 100, `regular scored ${JSON.stringify(regular)}`);
});

test('country borders: antimeridian-safe projection (Copilot, PR #61)', () => {
  const { inPolygons, kmOutside, scoreJuniorQuestion } = require('../../static/engine.js');
  const borders = loadBorders();
  const junior = juniorQuestions();
  const kangaroo = junior.daily.find((q) => q.id === 'jr-kangaroo');
  const panda = junior.practice.find((q) => q.id === 'jr-panda');
  // The two pins Copilot showed scoring a false 100: independently
  // wrapped vertices streaked the far country's outline through them.
  const atlantic = { lat: -33.7, lng: -45 }; // South Atlantic, for Australia
  assert.ok(kmOutside(atlantic, borders.aus, 15) > 1000, `aus from Atlantic: ${kmOutside(atlantic, borders.aus, 15)}`);
  assert.notDeepEqual(scoreJuniorQuestion(kangaroo, atlantic, borders), { base: 100, distanceKm: 0 });
  const bahamas = { lat: 23, lng: -75 }; // near the Bahamas, for China
  assert.ok(kmOutside(bahamas, borders.chn, 15) > 1000, `chn from Bahamas: ${kmOutside(bahamas, borders.chn, 15)}`);
  assert.notDeepEqual(scoreJuniorQuestion(panda, bahamas, borders), { base: 100, distanceKm: 0 });
  // A ring stored across the antimeridian stays one piece: pins just
  // either side of the dateline are inside it, a pin half a world
  // away is thousands of km from it, not zero.
  const dateline = [[[[170, 0], [-170, 0], [-170, 10], [170, 10], [170, 0]]]];
  assert.equal(inPolygons({ lat: 5, lng: 179 }, dateline), true);
  assert.equal(inPolygons({ lat: 5, lng: -179 }, dateline), true);
  assert.equal(kmOutside({ lat: 5, lng: 180 }, dateline, 15), 0);
  assert.ok(kmOutside({ lat: 5, lng: 0 }, dateline, 15) > 5000);
  // Sanity across the strait: just off Alaska is close to the USA outline.
  const bering = kmOutside({ lat: 64, lng: -170 }, borders.usa, 15);
  assert.ok(bering > 0 && bering < 200, `usa from Bering Strait: ${bering}`);
});

test('country borders: distance does not depend on the ring starting vertex', () => {
  const { kmToPolygons, kmOutside } = require('../../static/engine.js');
  // The dateline rectangle above, measured from {5, -5}: the near edge
  // is 165° of longitude away (~18,298 km). The unwrapped ring lands on
  // a different longitude copy depending on which vertex the data
  // starts at; minimizing across copies must make every rotation of
  // the same closed ring measure the same.
  const ring = [[170, 0], [-170, 0], [-170, 10], [170, 10]];
  const pin = { lat: 5, lng: -5 };
  const distances = ring.map((_, k) => {
    const r = ring.slice(k).concat(ring.slice(0, k)); r.push(r[0]);
    return kmToPolygons(pin, [[r]]);
  });
  for (const d of distances) assert.ok(Math.abs(d - 18298) < 5, `rotation measured ${d}`);
  assert.ok(Math.max(...distances) - Math.min(...distances) < 0.001, `rotations disagree: ${distances}`);
  assert.ok(kmOutside(pin, [[[...ring, ring[0]]]], 15) > 18000);
});

// "1 island", not "1 islands": a value of exactly 1 takes the singular unit.
test('unitLabel singularizes the unit for exactly 1', () => {
  assert.equal(unitLabel(1, 'islands'), '1 island');
  assert.equal(unitLabel(2, 'islands'), '2 islands');
  assert.equal(unitLabel(1.5, 'miles'), '1.5 miles');
  assert.equal(unitLabel(1000, 'feet'), '1,000 feet');
  assert.equal(unitLabel(1, 'million years'), '1 million years'); // magnitude units stay plural
});

test('singularUnit handles the units the calendar actually uses', () => {
  const cases = {
    feet: 'foot', teeth: 'tooth', people: 'person', vertices: 'vertex', vertebrae: 'vertebra', species: 'species',
    'miles per hour': 'mile per hour', 'degrees Fahrenheit': 'degree Fahrenheit', 'square miles': 'square mile',
    'cubic feet': 'cubic foot', 'light-years': 'light-year', 'dwarf planets': 'dwarf planet', 'capital cities': 'capital city',
    countries: 'country', inches: 'inch', branches: 'branch', toes: 'toe', dominoes: 'domino', muses: 'muse',
    innings: 'inning', 'times its body length': 'time its body length', 'main keep': 'main keep', moon: 'moon', '%': '%',
  };
  for (const [plural, one] of Object.entries(cases)) assert.equal(singularUnit(plural), one, plural);
});

test('Amazon question labels read countries or territories, not just countries (PR #72)', () => {
  // Copilot review, PR #72: the prompt was broadened to count French Guiana,
  // but unit stayed "countries", so choice cards and the answer reveal still
  // displayed "9 countries", contradicting the explanation.
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  const q = Object.values(calendar).flat().find((entry) => entry.id === '20261208-q1');
  assert.ok(q, '20261208-q1 exists');
  assert.equal(q.unit, 'countries or territories');
  assert.equal(unitLabel(q.answer, q.unit), '9 countries or territories');
  for (const c of defaultChoices(q)) assert.ok(c.label.endsWith('countries or territories'), c.label);
});

test('Dec 14 sweep fixes hold: two REDs and five YELLOWs stay corrected', () => {
  // Set Builder sweep, 2026-12-14: Big Ben counted all bells but answered
  // quarter bells; the Thames was 21,500 feet (wrong — 215 miles total);
  // Uxmal's area depended on conflicting boundaries (central ruins: 60 ha);
  // Panama's 33.5 m is the ORIGINAL locks; Yellowstone's unit lagged its
  // answer fix; the Alhambra courtyard count was indefensible (replaced by
  // the Court of the Lions' 12 lions) and its 738 m is Granada, not the
  // Sabika hill (790 m). Pin every corrected entry so a future calendar
  // edit cannot quietly reintroduce them.
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  const byId = new Map(Object.values(calendar).flat().map((entry) => [entry.id, entry]));
  const expected = [
    ['20261223-q1', 'How many quarter bells are in Big Ben’s clock tower?', 'quarter bells', 4],
    ['20261223-q4', 'About how many miles long is the River Thames in total?', 'miles', 215],
    ['20261216-q4', 'About how many hectares do the central ruins of Uxmal cover?', 'hectares', 60],
    ['20261217-q3', 'About how many meters wide is an original Panama Canal lock chamber?', 'meters', 33.5],
    ['20261218-q1', 'How many geyser basins are in Yellowstone National Park?', 'geyser basins', 9],
    ['20261224-q1', 'How many marble lions support the fountain in the Alhambra’s Court of the Lions?', 'marble lions', 12],
    ['20261224-q3', 'About how many meters high is the Sabika hill, where the Alhambra stands?', 'meters', 790],
    // Dec 21 sweep YELLOWs: Singapore's 300 km was the 2015 figure (URA now
    // ~390 km); Prambanan's 42 panels had no defensible source (the Shiva
    // balustrade's Ramayana panels are 24); Shwedagon's gold tonnage has no
    // single defensible figure, replaced by the hti's 5,448 diamonds.
    ['20261230-q4', 'About how many kilometers of park connectors are in Singapore?', 'kilometers', 390],
    ['20270101-q4', "How many Ramayana relief panels line the Shiva temple's balustrade at Prambanan?", 'panels', 24],
    ['20270103-q4', 'About how many diamonds are set in the crown (hti) of the Shwedagon Pagoda?', 'diamonds', 5448],
  ];
  for (const [id, prompt, unit, answer] of expected) {
    const q = byId.get(id);
    assert.ok(q, `${id} exists`);
    assert.equal(q.prompt, prompt, id);
    assert.equal(q.unit, unit, id);
    assert.equal(q.answer, answer, id);
    assert.equal(unitLabel(q.answer, q.unit), `${answer.toLocaleString('en-US')} ${unit}`, id);
  }
  const allPrompts = [...byId.values()].map((entry) => entry.prompt);
  assert.ok(!allPrompts.some((p) => p.includes('feet long is the River Thames')), 'Thames feet prompt is gone');
  assert.ok(!allPrompts.some((p) => p.includes('courtyards are in the Alhambra')), 'Alhambra courtyards prompt is gone');
});

test('extension sets are published through 2027-05-17 with convention-shaped days', () => {
  // The 1,000-day program's first published block: Chunk 0 (Apr 20–May 1)
  // plus the Dec 14 Set Builder block (May 2–17), appended 2026-12-21.
  // The set files originally named map slots -q5; the calendar convention
  // is -map, and the Apr 29 pin was swapped from Chichén Itzá (a repeat of
  // the Oct 31 pin) to Ulaanbaatar to fit the Borders & neighbours theme.
  const calendar = JSON.parse(fs.readFileSync(new URL('../../data/question-calendar.json', import.meta.url), 'utf8'));
  const days = Object.keys(calendar).sort();
  // May 17 must be present, not necessarily last: the calendar may grow
  // past it (same floor pattern as test_app.py's calendar test), so a
  // future extension append must not fail this test.
  assert.ok(days.includes('2027-05-17'), 'calendar includes 2027-05-17');
  assert.ok(days[days.length - 1] >= '2027-05-17', `calendar ends ${days[days.length - 1]}`);
  assert.ok(days.length >= 208, `calendar has ${days.length} days`);
  for (const day of days.filter((d) => d >= '2027-04-20')) {
    const qs = calendar[day];
    assert.equal(qs.length, 5, day);
    assert.deepEqual(qs.map((q) => q.type), ['number', 'number', 'number', 'number', 'map'], day);
    assert.ok(qs[4].id.endsWith('-map'), `${day} map id ${qs[4].id}`);
  }
  const apr29 = calendar['2027-04-29'];
  assert.equal(apr29[4].prompt, 'Drop a pin on Ulaanbaatar, Mongolia.');
  assert.deepEqual(apr29[4].answer, { lat: 47.922, lng: 106.915 });
  // PR #74 Copilot: the Scrabble answer (100) includes the 2 blanks, so
  // the prompt must ask for total tiles including blanks, not letter tiles.
  const scrabble = Object.values(calendar).flat().find((q) => q.id === '20270425-q4');
  assert.equal(scrabble.answer, 100);
  assert.match(scrabble.prompt, /including blanks/);
  assert.doesNotMatch(scrabble.prompt, /letter tiles/);
  // PR #74 Copilot: women's field lacrosse is 12 only under US (NCAA)
  // rules; World Lacrosse uses 10 — the explanation must qualify it.
  const lacrosse = Object.values(calendar).flat().find((q) => q.id === '20270504-q2');
  assert.match(lacrosse.explanation, /NCAA/);
  assert.match(lacrosse.explanation, /World Lacrosse women's field uses 10/);
});

test('choice cards for a 1 answer read singular', () => {
  const labels = defaultChoices({ id: 'x-1', type: 'number', unit: 'islands', answer: 2 }).map((c) => c.label);
  for (const label of labels) assert.ok(!/^1 islands$/.test(label), label);
});
