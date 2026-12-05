import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// app.js is a browser script (DOM at the bottom), so extract just the
// saved-result validation + reader and run them against a stub
// localStorage — the same source-extraction pattern engine.test.mjs
// uses for globe-borders.js.
const src = fs.readFileSync(new URL('../../static/app.js', import.meta.url), 'utf8');
const start = src.indexOf('function isValidSavedDaily');
const end = src.indexOf('// ---------- review');
assert.ok(start >= 0 && end > start, 'saved-daily functions found in app.js');
const factory = new Function('localStorage', 'localKey', `${src.slice(start, end)}; return readSavedDaily;`);

function readWith(raw) {
  const store = { 'fivebigthings-daily-v3': raw };
  return factory({ getItem: (k) => (k in store ? store[k] : null) }, 'fivebigthings-daily-v3')();
}

function validSave() {
  return {
    date: '2026-12-04',
    score: 640,
    breakdown: [
      { title: 'A', points: 100, maxPoints: 100 },
      { title: 'B', points: 240, maxPoints: 300 },
      { title: 'C', points: 300, maxPoints: 300 },
    ],
    answers: [
      { value: 10, points: 100, maxPoints: 100, distanceKm: null, entered: null },
      { value: 42, points: 240, maxPoints: 300, distanceKm: null, entered: { amount: 42, unit: 'feet' } },
      { value: { lat: 1, lng: 2 }, points: 300, maxPoints: 300, distanceKm: 12, entered: null },
    ],
    questions: [
      { type: 'number', title: 'A', prompt: 'How many?', explanation: 'Because.', answer: 10, unit: 'keys' },
      { type: 'number', title: 'B', prompt: 'How many?', explanation: 'Because.', answer: 50, unit: 'feet' },
      { type: 'map', title: 'C', prompt: 'Where?', explanation: 'There.', answer: { lat: 1, lng: 2 }, unit: 'km' },
    ],
  };
}

test('readSavedDaily returns a well-formed save untouched', () => {
  const save = validSave();
  assert.deepEqual(readWith(JSON.stringify(save)), save);
});

test('readSavedDaily rejects malformed JSON and missing saves', () => {
  assert.equal(readWith('{not json'), null);
  assert.equal(readWith(null), null);
  assert.equal(readWith('null'), null);
  assert.equal(readWith('"just a string"'), null);
});

// Copilot review, PR #62: a save with today's date and empty
// questions/answers arrays locked the round and offered Review,
// which then threw in questionHeader() on the undefined question.
test('readSavedDaily rejects structurally corrupted saves (PR #62)', () => {
  const empty = { ...validSave(), questions: [], answers: [], breakdown: [] };
  assert.equal(readWith(JSON.stringify(empty)), null);

  const mismatched = validSave();
  mismatched.answers = mismatched.answers.slice(0, 2);
  assert.equal(readWith(JSON.stringify(mismatched)), null);

  const noBreakdown = validSave();
  delete noBreakdown.breakdown;
  assert.equal(readWith(JSON.stringify(noBreakdown)), null);

  const noScore = validSave();
  noScore.score = '640';
  assert.equal(readWith(JSON.stringify(noScore)), null);

  const badQuestion = validSave();
  delete badQuestion.questions[0].answer;
  assert.equal(readWith(JSON.stringify(badQuestion)), null);

  const badMapAnswer = validSave();
  badMapAnswer.answers[2] = { ...badMapAnswer.answers[2], value: 5, distanceKm: null };
  assert.equal(readWith(JSON.stringify(badMapAnswer)), null);

  const badEntered = validSave();
  badEntered.answers[1] = { ...badEntered.answers[1], entered: { amount: '42' } };
  assert.equal(readWith(JSON.stringify(badEntered)), null);
});
