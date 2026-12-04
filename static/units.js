// Pure helpers for typed guesses: measurement-unit conversion (length
// and area) and thousands-separator formatting. Loaded before app.js
// in the browser; exported for the node --test suite in tests/js/.
const LENGTH_UNITS = { inches: 0.0254, centimeters: 0.01, feet: 0.3048, meters: 1, kilometers: 1000, miles: 1609.344 };
const UNIT_ALIASES = { inch: 'inches', inches: 'inches', cm: 'centimeters', centimeter: 'centimeters', centimeters: 'centimeters', foot: 'feet', feet: 'feet', ft: 'feet', meter: 'meters', meters: 'meters', metre: 'meters', metres: 'meters', kilometer: 'kilometers', kilometers: 'kilometers', km: 'kilometers', mile: 'miles', miles: 'miles' };
function lengthUnit(unit) { return UNIT_ALIASES[String(unit || '').trim().toLowerCase()] || null; }
function convertLength(value, fromUnit, toUnit) { const f = LENGTH_UNITS[lengthUnit(fromUnit)], t = LENGTH_UNITS[lengthUnit(toUnit)]; if (!f || !t) return null; return value * f / t; }
// Area units, keyed by square meters per unit (same shape as LENGTH_UNITS).
const AREA_UNITS = { 'square feet': 0.09290304, 'square meters': 1, acres: 4046.8564224, hectares: 10000, 'square kilometers': 1000000, 'square miles': 2589988.110336 };
const AREA_ALIASES = { 'square foot': 'square feet', 'square feet': 'square feet', 'sq ft': 'square feet', 'square meter': 'square meters', 'square meters': 'square meters', 'square metre': 'square meters', 'square metres': 'square meters', 'sq m': 'square meters', acre: 'acres', acres: 'acres', hectare: 'hectares', hectares: 'hectares', 'square kilometer': 'square kilometers', 'square kilometers': 'square kilometers', 'square kilometre': 'square kilometers', 'square kilometres': 'square kilometers', 'sq km': 'square kilometers', 'square mile': 'square miles', 'square miles': 'square miles', 'sq mi': 'square miles' };
function areaUnit(unit) { return AREA_ALIASES[String(unit || '').trim().toLowerCase()] || null; }
function convertArea(value, fromUnit, toUnit) { const f = AREA_UNITS[areaUnit(fromUnit)], t = AREA_UNITS[areaUnit(toUnit)]; if (!f || !t) return null; return value * f / t; }
// Dimension-agnostic dispatch for the unit picker: the canonical unit
// for a measurement question, the table of units its picker offers,
// and conversion within a dimension. Non-measurement units and
// cross-dimension conversions return null (no picker, no conversion).
function measureUnit(unit) { return lengthUnit(unit) || areaUnit(unit); }
function unitTableFor(unit) { if (lengthUnit(unit)) return LENGTH_UNITS; if (areaUnit(unit)) return AREA_UNITS; return null; }
function convertMeasure(value, fromUnit, toUnit) {
  if (lengthUnit(fromUnit) && lengthUnit(toUnit)) return convertLength(value, fromUnit, toUnit);
  if (areaUnit(fromUnit) && areaUnit(toUnit)) return convertArea(value, fromUnit, toUnit);
  return null;
}
function formatGuess(raw) { const c = String(raw).replace(/[^0-9.]/g, ''); const dot = c.indexOf('.'); const intPart = dot === -1 ? c : c.slice(0, dot); const decPart = dot === -1 ? '' : '.' + c.slice(dot + 1).replace(/\./g, ''); const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ','); if (grouped) return grouped + decPart; return decPart ? '0' + decPart : ''; }
function parseGuess(raw) { if (raw === null || raw === undefined) return raw; const t = String(raw).trim(); if (t === '') return ''; return Number(t.replace(/,/g, '')); }
if (typeof module !== 'undefined' && module.exports) module.exports = { LENGTH_UNITS, lengthUnit, convertLength, AREA_UNITS, areaUnit, convertArea, measureUnit, unitTableFor, convertMeasure, formatGuess, parseGuess };
