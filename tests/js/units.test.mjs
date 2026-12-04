import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { lengthUnit, convertLength, areaUnit, convertArea, measureUnit, unitTableFor, convertMeasure, LENGTH_UNITS, AREA_UNITS, formatGuess, parseGuess } = require('../../static/units.js');

test('lengthUnit recognizes the bank spellings and rejects non-lengths', () => {
  assert.equal(lengthUnit('km'), 'kilometers');
  assert.equal(lengthUnit('Kilometers'), 'kilometers');
  assert.equal(lengthUnit('feet'), 'feet');
  assert.equal(lengthUnit('meters'), 'meters');
  assert.equal(lengthUnit('miles'), 'miles');
  assert.equal(lengthUnit('days'), null);
  assert.equal(lengthUnit('light-years'), null);
});

test('convertLength converts through meters', () => {
  assert.ok(Math.abs(convertLength(1, 'miles', 'meters') - 1609.344) < 1e-9);
  assert.ok(Math.abs(convertLength(1000, 'meters', 'kilometers') - 1) < 1e-12);
  assert.ok(Math.abs(convertLength(12, 'inches', 'feet') - 1) < 1e-9);
  assert.ok(Math.abs(convertLength(1, 'kilometers', 'miles') - 0.621371) < 1e-6);
  assert.equal(convertLength(5, 'days', 'meters'), null);
});

test('areaUnit recognizes the bank spellings and rejects non-areas', () => {
  assert.equal(areaUnit('square kilometers'), 'square kilometers');
  assert.equal(areaUnit('Square Miles'), 'square miles');
  assert.equal(areaUnit('sq km'), 'square kilometers');
  assert.equal(areaUnit('square meters'), 'square meters');
  assert.equal(areaUnit('hectares'), 'hectares');
  assert.equal(areaUnit('acres'), 'acres');
  assert.equal(areaUnit('miles'), null); // a length, not an area
  assert.equal(areaUnit('days'), null);
});

test('convertArea converts through square meters', () => {
  assert.ok(Math.abs(convertArea(1, 'square miles', 'square kilometers') - 2.589988) < 1e-6);
  // Beijing: 16,410 km2 is the 6,336 sq mi everyone can check on a map.
  assert.ok(Math.abs(convertArea(16410, 'square kilometers', 'square miles') - 6335.9) < 0.1);
  assert.ok(Math.abs(convertArea(7500, 'square meters', 'square feet') - 80729) < 1);
  assert.equal(convertArea(5, 'days', 'square miles'), null);
});

test('measure dispatch gives every measurement question a picker table', () => {
  // The picker renders iff measureUnit recognizes the unit, and offers
  // the whole dimension — imperial and metric alike.
  assert.equal(measureUnit('square kilometers'), 'square kilometers');
  assert.equal(measureUnit('miles'), 'miles');
  assert.equal(measureUnit('days'), null);
  assert.equal(unitTableFor('square miles'), AREA_UNITS);
  assert.equal(unitTableFor('kilometers'), LENGTH_UNITS);
  assert.equal(unitTableFor('days'), null);
  for (const table of [AREA_UNITS, LENGTH_UNITS]) assert.ok(Object.keys(table).length >= 2);
  assert.ok('square miles' in unitTableFor('square kilometers') && 'square kilometers' in unitTableFor('square kilometers'));
});

test('convertMeasure converts within a dimension and refuses across', () => {
  assert.ok(Math.abs(convertMeasure(16410, 'square kilometers', 'square miles') - 6335.9) < 0.1);
  assert.ok(Math.abs(convertMeasure(1, 'miles', 'kilometers') - 1.609344) < 1e-9);
  assert.equal(convertMeasure(1, 'miles', 'square miles'), null);
  assert.equal(convertMeasure(1, 'square miles', 'feet'), null);
  assert.equal(convertMeasure(1, 'days', 'square miles'), null);
});

test('formatGuess adds thousands separators as you type', () => {
  assert.equal(formatGuess(''), '');
  assert.equal(formatGuess('100'), '100');
  assert.equal(formatGuess('1000000'), '1,000,000');
  assert.equal(formatGuess('1234.56'), '1,234.56');
  assert.equal(formatGuess('.5'), '0.5');
  assert.equal(formatGuess('12,34'), '1,234');
});

test('parseGuess reads formatted input back', () => {
  assert.equal(parseGuess('1,000,000'), 1000000);
  assert.equal(parseGuess('1,234.56'), 1234.56);
  assert.equal(parseGuess(''), '');
  assert.ok(Number.isNaN(parseGuess('abc')));
  assert.equal(parseGuess(formatGuess('7926')), 7926);
});
