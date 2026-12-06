import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const QUESTION_VIEW_SRC = fs.readFileSync(new URL('../../static/question-view.js', import.meta.url), 'utf8');
const UNITS_SRC = fs.readFileSync(new URL('../../static/units.js', import.meta.url), 'utf8');

class FakeClassList {
  constructor(initial = []) {
    this._set = new Set(initial);
  }
  add(...names) { for (const n of names) this._set.add(n); }
  remove(...names) { for (const n of names) this._set.delete(n); }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) { this._set.delete(name); return false; }
      this._set.add(name); return true;
    }
    if (force) { this._set.add(name); return true; }
    this._set.delete(name); return false;
  }
  contains(name) { return this._set.has(name); }
}

class FakeElement {
  constructor({ tag = 'div', classes = [], role = null, parent = null, width = 600, height = 300 } = {}) {
    this.tag = tag;
    this.classList = new FakeClassList(classes);
    this.role = role;
    this.parent = parent;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.clientWidth = width;
    this.clientHeight = height;
    this._listeners = new Map();
    this._removed = false;
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur._removed) return false;
      cur = cur.parent;
    }
    return true;
  }
  append(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove() {
    this._removed = true;
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
    }
  }
  addEventListener(type, fn, opts) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, once: !!(opts && opts.once) });
  }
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
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    const matches = [];
    const roleMatch = selector.match(/^\[data-role="([^"]+)"\]$/);
    const classMatch = selector.match(/^\.([\w-]+)$/);
    const walk = (node) => {
      for (const child of node.children) {
        if (child._removed) continue;
        if (roleMatch && child.role === roleMatch[1]) matches.push(child);
        else if (classMatch && child.classList.contains(classMatch[1])) matches.push(child);
        walk(child);
      }
    };
    walk(this);
    return matches;
  }
}

// Build the DOM subtree mountMap expects when root.innerHTML is assigned.
function createMapRoot({ canvasWidth = 600, canvasHeight = 326 } = {}) {
  const root = new FakeElement({ tag: 'div', role: 'root' });
  let rawHtml = '';
  Object.defineProperty(root, 'innerHTML', {
    get: () => rawHtml,
    set: (html) => {
      rawHtml = html;
      root.children = [];
      const shell = root.append(new FakeElement({ classes: ['globe-shell'], width: canvasWidth, height: canvasHeight }));
      shell.append(new FakeElement({ classes: ['globe-canvas'], role: 'canvas', width: canvasWidth, height: canvasHeight }));
      const flat = shell.append(new FakeElement({ classes: ['flat-map', 'hidden'], role: 'flat', width: canvasWidth, height: canvasHeight }));
      const surface = flat.append(new FakeElement({ classes: ['flat-surface'], role: 'surface', width: canvasWidth, height: canvasWidth / 2 }));
      surface.append(new FakeElement({ classes: ['flat-pin', 'guess-pin', 'hidden'] }));
      surface.append(new FakeElement({ classes: ['flat-pin', 'target-pin', 'hidden'] }));
      if (html.includes('data-role="coords"')) {
        const coords = shell.append(new FakeElement({ classes: ['coordinate-entry', 'hidden'], role: 'coords' }));
        coords.append(new FakeElement({ tag: 'input', role: 'lat' }));
        coords.append(new FakeElement({ tag: 'input', role: 'lng' }));
        coords.append(new FakeElement({ tag: 'button', role: 'coord-submit' }));
      }
      if (html.includes('data-role="variant-note"')) {
        const note = shell.append(new FakeElement({ classes: ['map-variant-note'], role: 'variant-note' }));
        note.append(new FakeElement({ tag: 'button', classes: ['map-variant-close'], role: 'variant-close' }));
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

function createHarness({ webgl = true, withGlobe = true, textureDownloadedInitially = false } = {}) {
  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let rafQueue = [];
  const images = [];
  let textureEntries = textureDownloadedInitially ? [{ name: 'earth' }] : [];
  let readyCallback = null;
  let clickCallback = null;
  const globeCalls = { points: [], rings: [], arcs: [], pov: [] };

  function makeGlobeInstance() {
    const inst = {
      width() { return inst; },
      height() { return inst; },
      globeImageUrl() { return inst; },
      backgroundColor() { return inst; },
      showAtmosphere() { return inst; },
      atmosphereColor() { return inst; },
      atmosphereAltitude() { return inst; },
      enablePointerInteraction() { return inst; },
      onGlobeReady(cb) { readyCallback = cb; return inst; },
      onGlobeClick(cb) { clickCallback = cb; return inst; },
      pointAltitude() { return inst; },
      pointRadius() { return inst; },
      pointColor() { return inst; },
      pointsMerge() { return inst; },
      pointsData(d) { globeCalls.points.push(d); return inst; },
      ringLat() { return inst; },
      ringLng() { return inst; },
      ringColor() { return inst; },
      ringMaxRadius() { return inst; },
      ringPropagationSpeed() { return inst; },
      ringRepeatPeriod() { return inst; },
      ringsData(d) { globeCalls.rings.push(d); return inst; },
      arcsData(d) { globeCalls.arcs.push(d); return inst; },
      arcStartLat() { return inst; },
      arcStartLng() { return inst; },
      arcEndLat() { return inst; },
      arcEndLng() { return inst; },
      arcColor() { return inst; },
      arcStroke() { return inst; },
      arcDashLength() { return inst; },
      arcDashGap() { return inst; },
      arcDashAnimateTime() { return inst; },
      pointOfView(v, ms) { globeCalls.pov.push({ v, ms }); return inst; },
      controls() { return {}; },
    };
    return inst;
  }

  class FakeImage {
    constructor() {
      this._listeners = new Map();
      this._src = '';
      images.push(this);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    set src(val) { this._src = val; }
    get src() { return this._src; }
    trigger(type) {
      for (const fn of this._listeners.get(type) || []) fn();
    }
  }

  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; }
    observe() {}
    disconnect() { this.disconnected = true; }
  }

  const setTimeoutFake = (fn, delay = 0) => {
    const id = nextTimerId++;
    timers.set(id, { id, fn, runAt: now + delay });
    return id;
  };
  const clearTimeoutFake = (id) => { timers.delete(id); };
  const requestAnimationFrameFake = (cb) => { rafQueue.push(cb); };

  const windowObj = {
    WebGLRenderingContext: webgl ? function WebGLRenderingContext() {} : undefined,
    Globe: withGlobe ? () => () => makeGlobeInstance() : undefined,
    requestAnimationFrame: requestAnimationFrameFake,
  };

  const sandbox = {
    window: windowObj,
    document: {
      createElement: () => ({ getContext: () => (webgl ? { getExtension: () => ({ loseContext() {} }) } : null) }),
    },
    performance: {
      now: () => now,
      getEntriesByName: () => textureEntries,
    },
    Image: FakeImage,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: requestAnimationFrameFake,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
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

  function advanceBy(ms) {
    const target = now + ms;
    while (true) {
      let earliest = null;
      for (const t of timers.values()) {
        if (t.runAt <= target && (!earliest || t.runAt < earliest.runAt)) earliest = t;
      }
      if (!earliest) break;
      now = earliest.runAt;
      timers.delete(earliest.id);
      earliest.fn();
    }
    now = target;
  }

  return {
    mountMap: sandbox.mountMap,
    mapVariantForDate: sandbox.mapVariantForDate,
    MAP_VARIANTS: vm.runInContext('MAP_VARIANTS', sandbox),
    GLOBE_READY_GRACE_MS: vm.runInContext('GLOBE_READY_GRACE_MS', sandbox),
    GLOBE_READY_STALL_MS: vm.runInContext('GLOBE_READY_STALL_MS', sandbox),
    GLOBE_READY_CAP_MS: vm.runInContext('GLOBE_READY_CAP_MS', sandbox),
    flushRaf,
    advanceBy,
    pendingTimers: () => timers.size,
    setTextureDownloaded: (done) => { textureEntries = done ? [{ name: 'earth' }] : []; },
    fireGlobeReady: () => { if (readyCallback) readyCallback(); },
    fireGlobeClick: (coords) => { if (clickCallback) clickCallback(coords); },
    images,
    globeCalls,
  };
}

test('variant note renders when variantLabel is given and clicking close removes it', () => {
  const h = createHarness({ webgl: false, withGlobe: false });
  const root = createMapRoot();
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    flatOnly: true,
    flatVariant: h.MAP_VARIANTS[2],
    variantLabel: 'Pacific-centred',
  });
  const note = root.querySelector('[data-role="variant-note"]');
  assert.ok(note, 'variant note should render');
  const closeBtn = root.querySelector('[data-role="variant-close"]');
  assert.ok(closeBtn, 'variant close button should render');
  closeBtn.dispatch('click');
  assert.equal(root.querySelector('[data-role="variant-note"]'), null, 'clicking close removes variant note');
});

test('globe shows loading state, clears it on ready, and cancels the watchdog', () => {
  const h = createHarness();
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Drag to turn the globe',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  const shell = root.querySelector('.globe-shell');
  const ins = root.querySelector('[data-role="instruction"]');
  assert.equal(shell.classList.contains('globe-loading'), true);
  assert.equal(ins.textContent, 'Loading Earth imagery…');
  assert.equal(h.pendingTimers(), 1);

  h.advanceBy(1500);
  h.fireGlobeReady();
  assert.equal(shell.classList.contains('globe-loading'), false);
  assert.equal(ins.textContent, 'Drag to turn the globe');
  assert.equal(h.pendingTimers(), 0);

  // Even well past the hard cap, the ready globe never drops to flat.
  h.advanceBy(h.GLOBE_READY_CAP_MS + 5000);
  assert.deepEqual(tiers, []);
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), true);
});

test('globe falls back to flat when texture finishes downloading and readiness stalls', () => {
  const h = createHarness({ textureDownloadedInitially: true });
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  // First check at GLOBE_READY_GRACE_MS records downloadedAt; should not fall back yet.
  h.advanceBy(h.GLOBE_READY_GRACE_MS);
  assert.deepEqual(tiers, []);
  // Once GLOBE_READY_STALL_MS elapses after download completion, fall back to flat.
  h.advanceBy(h.GLOBE_READY_STALL_MS);
  assert.deepEqual(tiers, ['flat']);
  assert.equal(root.querySelector('.globe-shell').classList.contains('globe-loading'), false);
  assert.equal(root.querySelector('[data-role="canvas"]').classList.contains('hidden'), true);
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), false);
});

test('post-download grace period lets a 5.9s download + 6.1s ready succeed (PR #63)', () => {
  const h = createHarness({ textureDownloadedInitially: false });
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Study the globe',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  // Texture finishes downloading just before the 6s check.
  h.advanceBy(5900);
  h.setTextureDownloaded(true);
  h.advanceBy(100); // t = 6000 ms (first watch sample)
  assert.deepEqual(tiers, [], 'must not fall back on the first post-download sample');
  // Globe finishes initialising 100 ms later.
  h.advanceBy(100); // t = 6100 ms
  h.fireGlobeReady();
  assert.deepEqual(tiers, []);
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Study the globe');
  h.advanceBy(h.GLOBE_READY_CAP_MS);
  assert.deepEqual(tiers, []);
});

test('slow texture still downloading waits past grace period and falls back at hard cap', () => {
  const h = createHarness({ textureDownloadedInitially: false });
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  // Still downloading right up to the 25-second contract cap — must remain loading.
  h.advanceBy(24999);
  assert.deepEqual(tiers, []);
  assert.equal(root.querySelector('.globe-shell').classList.contains('globe-loading'), true);
  // At 25,000 ms the hard cap fires and drops to flat.
  h.advanceBy(1);
  assert.deepEqual(tiers, ['flat']);
  assert.equal(root.querySelector('.globe-shell').classList.contains('globe-loading'), false);
});

test('late onGlobeReady after flat fallback does not overwrite flat instructions', () => {
  const h = createHarness({ textureDownloadedInitially: false });
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Drag to turn the globe',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  h.advanceBy(h.GLOBE_READY_CAP_MS + 1000);
  assert.deepEqual(tiers, ['flat']);
  const ins = root.querySelector('[data-role="instruction"]');
  assert.equal(ins.textContent, 'Tap the world map to place your pin');

  // Late readiness callback arrives after fallback: must be ignored.
  h.fireGlobeReady();
  assert.equal(ins.textContent, 'Tap the world map to place your pin');
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), false);
});

test('destroy() cancels pending watchdog timers and ignores late onGlobeReady', () => {
  const h = createHarness({ textureDownloadedInitially: false });
  const root = createMapRoot();
  const tiers = [];
  const handle = h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    caption: 'Drag to turn the globe',
    onTier: (t) => tiers.push(t),
  });
  h.flushRaf();
  assert.equal(h.pendingTimers(), 1);
  handle.destroy();
  assert.equal(h.pendingTimers(), 0);

  h.advanceBy(h.GLOBE_READY_CAP_MS + 5000);
  assert.deepEqual(tiers, []);

  // Late ready after destroy must not touch the detached view.
  const ins = root.querySelector('[data-role="instruction"]');
  const before = ins.textContent;
  h.fireGlobeReady();
  assert.equal(ins.textContent, before);
});

test('flat study view reports flat tier, sets study caption, and marks studyTarget', () => {
  const h = createHarness({ webgl: false, withGlobe: false });
  const root = createMapRoot();
  const tiers = [];
  h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    interactive: false,
    studyTarget: { lat: 46, lng: 2 },
    coordinates: false,
    onTier: (t) => tiers.push(t),
  });
  assert.deepEqual(tiers, ['flat']);
  assert.equal(root.querySelector('[data-role="instruction"]').textContent, 'Study the view — the country is in this region');
  const targetPin = root.querySelector('.target-pin');
  assert.equal(targetPin.classList.contains('hidden'), false);
});

test('coordinate fallback reports coords tier on image error and accepts valid coordinates', () => {
  const h = createHarness({ webgl: false, withGlobe: false });
  const root = createMapRoot();
  const tiers = [];
  const pins = [];
  const handle = h.mountMap(root, {
    texture: 'https://example.test/missing.jpg',
    onTier: (t) => tiers.push(t),
    onPin: (p) => pins.push(p),
  });
  assert.deepEqual(tiers, ['flat']);
  assert.equal(h.images.length, 1);
  h.images[0].trigger('error');
  assert.deepEqual(tiers, ['flat', 'coords']);
  assert.equal(root.querySelector('[data-role="coords"]').classList.contains('hidden'), false);
  assert.equal(root.querySelector('[data-role="flat"]').classList.contains('hidden'), true);

  // Reject out-of-range coordinates, then accept valid ones.
  const latInput = root.querySelector('[data-role="lat"]');
  const lngInput = root.querySelector('[data-role="lng"]');
  const submit = root.querySelector('[data-role="coord-submit"]');
  latInput.value = '120';
  lngInput.value = '10';
  submit.dispatch('click');
  assert.equal(handle.read(), null);
  assert.match(root.querySelector('[data-role="instruction"]').textContent, /Latitude/);

  latInput.value = '48.85';
  lngInput.value = '2.35';
  submit.dispatch('click');
  assert.deepEqual({ ...handle.read() }, { lat: 48.85, lng: 2.35 });
  assert.equal(pins.length, 1);
});

test('south-up and centered flat-map variants invert click coordinates accurately', () => {
  const h = createHarness({ webgl: false, withGlobe: false });
  const root = createMapRoot({ canvasWidth: 360, canvasHeight: 180 });
  const southUpPacific = h.MAP_VARIANTS.find((v) => v.id === 'south-up-pacific');
  const handle = h.mountMap(root, {
    texture: 'https://example.test/earth.jpg',
    flatOnly: true,
    flatVariant: southUpPacific,
    coordinates: false,
  });
  // Clicking the exact center of the surface maps to lat=0, lng=center (150°).
  const surface = root.querySelector('[data-role="surface"]');
  surface.dispatch('click', { clientX: 180, clientY: 90 });
  const center = handle.read();
  assert.ok(Math.abs(center.lat) < 1e-6 && Math.abs(center.lng - 150) < 1e-6, `got ${JSON.stringify(center)}`);
  // Clicking near the top on a south-up map lands in the southern hemisphere.
  surface.dispatch('click', { clientX: 180, clientY: 45 });
  assert.ok(handle.read().lat < -40, `expected southern hemisphere, got ${handle.read().lat}`);
  // An off-center click also exercises the longitude reversal: at fx=0.25 the
  // south-up flip moves the pin to fx=0.75, so lng = 150 + 0.75*360 - 180 = 240
  // (normalized to -120) and lat = 90 - 0.75*180 = -45. Without the
  // `fx = 1 - fx` reversal the same click would read lng=+60.
  surface.dispatch('click', { clientX: 90, clientY: 45 });
  const offCenter = handle.read();
  assert.ok(Math.abs(offCenter.lat - -45) < 1e-6 && Math.abs(offCenter.lng - -120) < 1e-6, `got ${JSON.stringify(offCenter)}`);
});
