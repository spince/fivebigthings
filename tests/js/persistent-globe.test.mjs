import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const QUESTION_VIEW_SRC = fs.readFileSync(new URL('../../static/question-view.js', import.meta.url), 'utf8');
const UNITS_SRC = fs.readFileSync(new URL('../../static/units.js', import.meta.url), 'utf8');
const GLOBE_HTML = fs.readFileSync(new URL('../../static/globe.html', import.meta.url), 'utf8');
const GLOBE_JS = fs.readFileSync(new URL('../../static/globe.js', import.meta.url), 'utf8');

class FakeClassList {
  constructor(initial = []) { this._set = new Set(initial); }
  add(...names) { for (const n of names) this._set.add(n); }
  remove(...names) { for (const n of names) this._set.delete(n); }
  contains(name) { return this._set.has(name); }
}

class FakeElement {
  constructor({ tag = 'div', classes = [], role = null, parent = null, width = 600, height = 326 } = {}) {
    this.tag = tag;
    this.classList = new FakeClassList(classes);
    this.role = role;
    this.parent = parent;
    this.children = [];
    this.style = {};
    this.textContent = '';
    this.value = '';
    this.clientWidth = width;
    this.clientHeight = height;
    this._listeners = new Map();
  }
  get isConnected() { return true; }
  append(child) { child.parent = this; this.children.push(child); return child; }
  addEventListener(type, fn, opts) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, once: !!(opts && opts.once) });
  }
  listenerCount(type) { return (this._listeners.get(type) || []).length; }
  dispatch(type, event = {}) {
    const list = this._listeners.get(type) || [];
    const remaining = [];
    for (const entry of list) {
      entry.fn(event);
      if (!entry.once) remaining.push(entry);
    }
    this._listeners.set(type, remaining);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight };
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const matches = [];
    const roleMatch = selector.match(/^\[data-role="([^"]+)"\]$/);
    const classMatch = selector.match(/^\.([\w-]+)$/);
    const walk = (node) => {
      for (const child of node.children) {
        if (roleMatch && child.role === roleMatch[1]) matches.push(child);
        else if (classMatch && child.classList.contains(classMatch[1])) matches.push(child);
        walk(child);
      }
    };
    walk(this);
    return matches;
  }
}

function createMapRoot() {
  const root = new FakeElement({ tag: 'div', role: 'root' });
  let rawHtml = '';
  Object.defineProperty(root, 'innerHTML', {
    get: () => rawHtml,
    set: (html) => {
      rawHtml = html;
      root.children = [];
      const shell = root.append(new FakeElement({ classes: ['globe-shell'] }));
      shell.append(new FakeElement({ classes: ['globe-canvas'], role: 'canvas' }));
      const flat = shell.append(new FakeElement({ classes: ['flat-map', 'hidden'], role: 'flat' }));
      const surface = flat.append(new FakeElement({ classes: ['flat-surface'], role: 'surface', width: 600, height: 300 }));
      surface.append(new FakeElement({ classes: ['flat-pin', 'guess-pin', 'hidden'] }));
      surface.append(new FakeElement({ classes: ['flat-pin', 'target-pin', 'hidden'] }));
      if (html.includes('data-role="coords"')) {
        const coords = shell.append(new FakeElement({ classes: ['coordinate-entry', 'hidden'], role: 'coords' }));
        coords.append(new FakeElement({ tag: 'input', role: 'lat' }));
        coords.append(new FakeElement({ tag: 'input', role: 'lng' }));
        coords.append(new FakeElement({ tag: 'button', role: 'coord-submit' }));
      }
      if (html.includes('data-role="instruction"')) {
        const prompt = shell.append(new FakeElement({ classes: ['globe-prompt'] }));
        const ins = prompt.append(new FakeElement({ tag: 'span', role: 'instruction' }));
        const m = html.match(/data-role="instruction">([^<]*)</);
        if (m) ins.textContent = m[1];
      }
    },
  });
  return root;
}

function createHarness({ webgl = true } = {}) {
  let globeMounts = 0;
  let disposed = 0;
  let readyCallback = null;
  let clickCallback = null;
  let rafQueue = [];
  const images = [];
  const log = { pointer: [], points: [], rings: [], arcs: [], pov: [] };

  function makeGlobeInstance() {
    globeMounts += 1;
    const inst = {
      width() { return inst; },
      height() { return inst; },
      globeImageUrl() { return inst; },
      backgroundColor() { return inst; },
      showAtmosphere() { return inst; },
      atmosphereColor() { return inst; },
      atmosphereAltitude() { return inst; },
      enablePointerInteraction(v) { log.pointer.push(v); return inst; },
      onGlobeReady(cb) { readyCallback = cb; return inst; },
      onGlobeClick(cb) { clickCallback = cb; return inst; },
      pointAltitude() { return inst; },
      pointRadius() { return inst; },
      pointColor() { return inst; },
      pointsMerge() { return inst; },
      pointsData(d) { log.points.push(d); return inst; },
      ringLat() { return inst; },
      ringLng() { return inst; },
      ringColor() { return inst; },
      ringMaxRadius() { return inst; },
      ringPropagationSpeed() { return inst; },
      ringRepeatPeriod() { return inst; },
      ringsData(d) { log.rings.push(d); return inst; },
      arcsData(d) { log.arcs.push(d); return inst; },
      arcStartLat() { return inst; },
      arcStartLng() { return inst; },
      arcEndLat() { return inst; },
      arcEndLng() { return inst; },
      arcColor() { return inst; },
      arcStroke() { return inst; },
      arcDashLength() { return inst; },
      arcDashGap() { return inst; },
      arcDashAnimateTime() { return inst; },
      pointOfView(v, ms) { log.pov.push({ v, ms }); return inst; },
      controls() { return {}; },
      renderer() { return { dispose() { disposed += 1; }, forceContextLoss() {} }; },
      _destructor() {},
    };
    return inst;
  }

  class FakeImage {
    constructor() { this._listeners = new Map(); images.push(this); }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    trigger(type) { for (const fn of this._listeners.get(type) || []) fn(); }
  }

  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }

  const requestAnimationFrameFake = (cb) => { rafQueue.push(cb); };
  const sandbox = {
    window: {
      WebGLRenderingContext: webgl ? function WebGLRenderingContext() {} : undefined,
      Globe: webgl ? () => () => makeGlobeInstance() : undefined,
      requestAnimationFrame: requestAnimationFrameFake,
    },
    document: { createElement: () => ({ getContext: () => (webgl ? { getExtension: () => ({ loseContext() {} }) } : null) }) },
    performance: { now: () => 0, getEntriesByName: () => [] },
    Image: FakeImage,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: requestAnimationFrameFake,
    setTimeout: () => 1,
    clearTimeout: () => {},
    Math, Number, String, Array, Object, Date, Map, Set, RegExp, console,
  };

  vm.createContext(sandbox);
  vm.runInContext(UNITS_SRC, sandbox);
  vm.runInContext(QUESTION_VIEW_SRC, sandbox);

  function flushRaf() {
    let guard = 0;
    while (rafQueue.length && guard++ < 10) {
      const batch = rafQueue;
      rafQueue = [];
      for (const cb of batch) cb();
    }
  }

  return {
    mountMap: sandbox.mountMap,
    flushRaf,
    fireGlobeReady: () => { if (readyCallback) readyCallback(); },
    fireGlobeClick: (coords) => { if (clickCallback) clickCallback(coords); },
    globeMounts: () => globeMounts,
    disposed: () => disposed,
    images,
    log,
  };
}

test('MB-101: persistent globe serves all 5 trainer steps on a single WebGL context', () => {
  const h = createHarness({ webgl: true });
  const root = createMapRoot();
  const pins = [];

  // Step 1: non-interactive study view zoomed on France.
  const mv = h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Study the globe — it is zoomed in on one country',
    interactive: false,
    view: { lat: 46, lng: 2, altitude: 1.15 },
    studyTarget: { lat: 46, lng: 2 },
    coordinates: true,
  });
  h.flushRaf();
  h.fireGlobeReady();
  assert.equal(h.globeMounts(), 1);
  assert.equal(h.log.pointer.at(-1), false);
  assert.equal(h.log.rings.at(-1).length, 1);
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Study the globe — it is zoomed in on one country');

  // Clicks are ignored during study steps.
  h.fireGlobeClick({ lat: 10, lng: 10 });
  assert.equal(mv.read(), null);

  // Step 2: still non-interactive, updated caption.
  mv.update({ caption: 'Same view — the country from step 1', interactive: false, view: { lat: 46, lng: 2, altitude: 1.15 }, studyTarget: { lat: 46, lng: 2 }, onPin: null });
  assert.equal(h.globeMounts(), 1);
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Same view — the country from step 1');

  // Step 3: flips interactive, clears study ring, accepts pin, locks, reveals.
  mv.update({ interactive: true, view: { lat: 46, lng: 2, altitude: 1.15 }, studyTarget: null, onPin: (c) => pins.push(c) });
  assert.equal(h.globeMounts(), 1);
  assert.equal(h.log.pointer.at(-1), true);
  assert.equal(h.log.rings.at(-1).length, 0);
  h.fireGlobeClick({ lat: 48.85, lng: 2.35 });
  assert.deepEqual({ ...mv.read() }, { lat: 48.85, lng: 2.35 });
  assert.equal(pins.length, 1);
  mv.lock();
  h.fireGlobeClick({ lat: 0, lng: 0 });
  assert.deepEqual({ ...mv.read() }, { lat: 48.85, lng: 2.35 }, 'locked step ignores further clicks');
  mv.reveal({ lat: 48.85, lng: 2.35 }, { lat: 48.86, lng: 2.35 }, { arc: true });
  assert.equal(h.log.arcs.at(-1).length, 1);

  // Step 4: zooms out to full globe, unlocks, clears old pin/arcs.
  mv.update({ interactive: true, view: { lat: 18, lng: 8, altitude: 2.5 }, studyTarget: null, onPin: (c) => pins.push(c) });
  assert.equal(h.globeMounts(), 1);
  assert.equal(h.disposed(), 0);
  assert.equal(mv.read(), null);
  assert.equal(h.log.arcs.at(-1).length, 0);
  assert.equal(h.log.points.at(-1).length, 0);
  assert.equal(h.log.pov.at(-1).v.altitude, 2.5);
  h.fireGlobeClick({ lat: 46, lng: 2 });
  assert.deepEqual({ ...mv.read() }, { lat: 46, lng: 2 });

  // Step 5 -> Next country Step 1: still the exact same single Globe instance.
  mv.update({ interactive: true, view: { lat: 18, lng: 8, altitude: 2.5 }, studyTarget: null, onPin: (c) => pins.push(c) });
  mv.update({ caption: 'Study the globe — it is zoomed in on one country', interactive: false, view: { lat: 36, lng: 138, altitude: 1.2 }, studyTarget: { lat: 36, lng: 138 }, onPin: null });
  assert.equal(h.globeMounts(), 1);
  assert.equal(h.disposed(), 0);
  assert.equal(h.log.pointer.at(-1), false);
  assert.equal(h.log.rings.at(-1).length, 1);

  // Page unload disposes the one WebGL context cleanly.
  mv.destroy();
  assert.equal(h.disposed(), 1);
});

test('MB-101: updating caption before onGlobeReady keeps loading state and applies latest caption on ready', () => {
  const h = createHarness({ webgl: true });
  const root = createMapRoot();
  const mv = h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Step 1 caption',
    interactive: false,
    view: { lat: 46, lng: 2, altitude: 1.15 },
  });
  h.flushRaf();
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Loading Earth imagery…');

  mv.update({ caption: 'Step 2 caption', interactive: false, view: { lat: 46, lng: 2, altitude: 1.15 } });
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Loading Earth imagery…');

  h.fireGlobeReady();
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Step 2 caption');
});

test('MB-101: flat fallback stays flat across steps without duplicate click handlers', () => {
  const h = createHarness({ webgl: false });
  const root = createMapRoot();
  const step1Tiers = [];
  const step3Tiers = [];
  const pins = [];

  const mv = h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    interactive: false,
    studyTarget: { lat: 46, lng: 2 },
    coordinates: true,
    onTier: (t) => step1Tiers.push(t),
  });
  assert.deepEqual(step1Tiers, ['flat']);
  assert.equal(mv.tier(), 'flat');
  assert.equal(root.querySelector('.target-pin').classList.contains('hidden'), false);

  // Step 3: interactive flat map; notifies step3 onTier('flat') and hides study pin.
  mv.update({ interactive: true, studyTarget: null, onPin: (c) => pins.push(c), onTier: (t) => step3Tiers.push(t) });
  assert.deepEqual(step3Tiers, ['flat']);
  assert.equal(root.querySelector('.target-pin').classList.contains('hidden'), true);
  const surface = root.querySelector('[data-role="surface"]');
  assert.equal(surface.listenerCount('click'), 1);

  // Step 4 & Step 5: listener is never duplicated; clicks work once per step.
  mv.update({ interactive: true, studyTarget: null, onPin: (c) => pins.push(c), onTier: null });
  mv.update({ interactive: true, studyTarget: null, onPin: (c) => pins.push(c), onTier: null });
  assert.equal(surface.listenerCount('click'), 1);
  surface.dispatch('click', { clientX: 300, clientY: 150 });
  assert.equal(pins.length, 1);

  // New country Step 1: non-interactive study view ignores surface clicks.
  mv.update({ interactive: false, studyTarget: { lat: 36, lng: 138 }, onPin: null, onTier: null });
  assert.equal(mv.read(), null);
  surface.dispatch('click', { clientX: 300, clientY: 150 });
  assert.equal(mv.read(), null);
  assert.equal(root.querySelector('.target-pin').classList.contains('hidden'), false);
});

test('MB-101: flat texture failure stays flat on study steps and promotes to coords on interactive steps', () => {
  const h = createHarness({ webgl: false });
  const root = createMapRoot();
  const step1Tiers = [];
  const step3Tiers = [];

  const mv = h.mountMap(root, {
    texture: 'https://example.test/missing.jpg',
    interactive: false,
    studyTarget: { lat: 46, lng: 2 },
    coordinates: true,
    onTier: (t) => step1Tiers.push(t),
  });
  assert.deepEqual(step1Tiers, ['flat']);
  assert.equal(h.images.length, 1);

  // Texture probe fails during Step 1 (non-interactive): coords UI must stay hidden.
  h.images[0].trigger('error');
  assert.equal(root.querySelector('[data-role="coords"]').classList.contains('hidden'), true);
  assert.deepEqual(step1Tiers, ['flat']);

  // Step 3 flips interactive: immediately promotes to coords and notifies step 3 onTier.
  mv.update({ interactive: true, studyTarget: null, onTier: (t) => step3Tiers.push(t) });
  assert.deepEqual(step3Tiers, ['coords']);
  assert.equal(mv.tier(), 'coords');
  assert.equal(root.querySelector('[data-role="coords"]').classList.contains('hidden'), false);

  // Enter coords on Step 3, then advance to Step 4: inputs clear cleanly.
  root.querySelector('[data-role="lat"]').value = '48.85';
  root.querySelector('[data-role="lng"]').value = '2.35';
  root.querySelector('[data-role="coord-submit"]').dispatch('click');
  assert.deepEqual({ ...mv.read() }, { lat: 48.85, lng: 2.35 });

  mv.update({ interactive: true, studyTarget: null, onTier: null });
  assert.equal(mv.read(), null);
  assert.equal(root.querySelector('[data-role="lat"]').value, '');
  assert.equal(root.querySelector('[data-role="lng"]').value, '');

  // Next country Step 1 (non-interactive): hides coords form and resets tier to flat.
  mv.update({ interactive: false, studyTarget: { lat: 36, lng: 138 }, onTier: null });
  assert.equal(mv.tier(), 'flat');
  assert.equal(root.querySelector('[data-role="coords"]').classList.contains('hidden'), true);
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), false);
});

test('MB-101: Copilot review — enabling coordinates after mount works, and disabling coordinates resets tier to flat', () => {
  const h = createHarness({ webgl: false });
  const root = createMapRoot();
  const tiers = [];

  // Mounted with coordinates: false (like a study-only step) — no probe runs yet.
  const mv = h.mountMap(root, {
    texture: 'https://example.test/missing.jpg',
    interactive: false,
    coordinates: false,
    studyTarget: { lat: 46, lng: 2 },
  });
  assert.equal(h.images.length, 0);

  // Later update enables coordinates: probe starts, failure promotes to coords, and submit works.
  mv.update({ interactive: true, coordinates: true, studyTarget: null, onTier: (t) => tiers.push(t) });
  assert.equal(h.images.length, 1);
  h.images[0].trigger('error');
  assert.equal(mv.tier(), 'coords');
  assert.equal(tiers.at(-1), 'coords');
  root.querySelector('[data-role="lat"]').value = '12.5';
  root.querySelector('[data-role="lng"]').value = '34.5';
  root.querySelector('[data-role="coord-submit"]').dispatch('click');
  assert.deepEqual({ ...mv.read() }, { lat: 12.5, lng: 34.5 });

  // Disabling coordinates returns to flat tier so guess markers and reveals render.
  mv.update({ interactive: true, coordinates: false, studyTarget: null, onTier: null });
  assert.equal(mv.tier(), 'flat');
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), false);
  const surface = root.querySelector('[data-role="surface"]');
  surface.dispatch('click', { clientX: 300, clientY: 150 });
  assert.equal(root.querySelector('.guess-pin').classList.contains('hidden'), false);
  mv.reveal({ lat: 0, lng: 0 }, { lat: 10, lng: 10 });
  assert.equal(root.querySelector('.target-pin').classList.contains('hidden'), false);
});

test('MB-101: globe.html fixes #map-area between #prompt-top and #prompt-bottom (no canvas reparenting)', () => {
  const topIdx = GLOBE_HTML.indexOf('id="prompt-top"');
  const mapIdx = GLOBE_HTML.indexOf('id="map-area"');
  const botIdx = GLOBE_HTML.indexOf('id="prompt-bottom"');
  assert.ok(topIdx > 0 && mapIdx > topIdx && botIdx > mapIdx, 'fixed slot order in globe.html');
  assert.ok(!GLOBE_JS.includes('qa.innerHTML'), 'globe.js must not wipe #question-area around #map-area');
});
