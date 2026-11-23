'use strict';
/*
 * Acoustics lab DOM tests. app.js runs against the same small fake DOM the
 * smoke suite uses, this time with ChimeFlowAcoustics, a stub location and a
 * history that records replaceState calls so the bookmark code is real.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('index.html');
const appSrc = read('app.js');
const CF = require('../engine.js');
const SIGNAL = require('../signal.js');
const AC = require('../acoustics.js');

class FNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this._text = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.className = '';
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.style = {};
  }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id' && this.doc) { this.doc.registry[v] = this; }
    if (k === 'class') { this.className = String(v); }
  }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatch(t, ev) { (this.listeners[t] || []).forEach((fn) => fn(Object.assign({ target: this, preventDefault() {}, key: '' }, ev || {}))); }
  click() { this.dispatch('click'); }
  focus() {}
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  walk(fn) { fn(this); this.children.forEach((c) => c.walk && c.walk(fn)); }
  find(pred) { const out = []; this.walk((n) => { if (pred(n)) { out.push(n); } }); return out; }
}

function buildEnvironment(opts) {
  const o = opts || {};
  const doc = { registry: {}, listeners: {} };
  const make = (tag) => { const n = new FNode(tag); n.doc = doc; return n; };
  doc.createElement = make;
  doc.createElementNS = (ns, tag) => make(tag);
  doc.createTextNode = (t) => { const n = make('#text'); n._text = String(t); return n; };
  doc.getElementById = (id) => doc.registry[id] || null;
  doc.addEventListener = () => {};
  doc.body = make('body');
  (html.match(/\sid="([^"]+)"/g) || []).forEach((m) => {
    const id = /id="([^"]+)"/.exec(m)[1];
    const tag = new RegExp('<([a-z0-9]+)[^>]*\\sid="' + id + '"').exec(html)[1];
    const n = make(tag);
    n.attrs.id = id;
    doc.registry[id] = n;
  });
  doc.registry['sim-sound'].checked = true;
  doc.registry['inbound'].value = 'STOP';

  const made = [];
  class FakeAudio {
    constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
    resume() {}
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { const ob = { frequency: { value: 0 }, type: '', connect() {}, start() {}, stop() {} }; made.push(ob); return ob; }
  }
  const location = { hash: o.hash || '' };
  const historyCalls = [];
  const history = { replaceState: (a, b, c) => { historyCalls.push(c); location.hash = c; } };
  const win = {
    ChimeFlow: CF, ChimeFlowSignal: SIGNAL,
    AudioContext: FakeAudio, location: location, history: history
  };
  if (o.withAcoustics !== false) { win.ChimeFlowAcoustics = AC; }
  const sandbox = {
    window: win, document: doc, navigator: {}, console, setTimeout: () => 0,
    Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Promise, String, Array, Object, JSON, Math, isFinite, parseFloat, Date
  };
  vm.createContext(sandbox);
  vm.runInContext(appSrc, sandbox);
  return { doc, made, win, location, historyCalls, byId: (id) => doc.registry[id] };
}

/* ---------- boot and static wiring ---------- */

test('app.js boots with the acoustics lab wired', () => {
  assert.doesNotThrow(() => buildEnvironment());
});

test('app.js still boots when the acoustics module is absent', () => {
  assert.doesNotThrow(() => buildEnvironment({ withAcoustics: false }));
});

test('the preset select lists all five presets', () => {
  const env = buildEnvironment();
  const opts = env.byId('ac-preset').children;
  assert.strictEqual(opts.length, 5);
  assert.strictEqual(opts[0].attrs.value, 'tet12');
  assert.strictEqual(opts[4].attrs.value, 'chime');
});

test('the preset note carries the preset blurb', () => {
  const env = buildEnvironment();
  assert.match(env.byId('ac-preset-note').textContent, /semitone/);
});

test('six metric cards render for the selected preset', () => {
  const env = buildEnvironment();
  assert.strictEqual(env.byId('ac-stats').children.length, 6);
  assert.match(env.byId('ac-stats').textContent, /roughness/);
  assert.match(env.byId('ac-stats').textContent, /centroid/);
  assert.match(env.byId('ac-stats').textContent, /Headroom/);
});

test('the spectrum svg is labelled and holds one stem per partial', () => {
  const env = buildEnvironment();
  const svgEl = env.byId('ac-spectrum').children[0];
  assert.strictEqual(svgEl.tagName, 'SVG');
  assert.strictEqual(svgEl.attrs.role, 'img');
  assert.ok(svgEl.attrs['aria-labelledby']);
  const stems = svgEl.find((n) => /ac-stem--/.test(n.className));
  assert.strictEqual(stems.length, 18);
});

test('the envelope svg draws one path per preset', () => {
  const env = buildEnvironment();
  const svgEl = env.byId('ac-envelope').children[0];
  assert.strictEqual(svgEl.tagName, 'SVG');
  const paths = svgEl.find((n) => /^ac-env ac-env--/.test(n.className));
  assert.strictEqual(paths.length, 5);
});

test('the envelope labels stack as a legend instead of overlapping', () => {
  const env = buildEnvironment();
  const svgEl = env.byId('ac-envelope').children[0];
  const labels = svgEl.find((n) => n.className === 'ac-env__label');
  assert.strictEqual(labels.length, 5);
  const spots = labels.map((l) => l.attrs.x + ',' + l.attrs.y);
  assert.strictEqual(new Set(spots).size, 5, 'labels overlap');
  const texts = labels.map((l) => l.textContent);
  ['12-TET', 'Just intonation', 'Pythagorean', 'Meantone', 'Struck bar'].forEach((n) => {
    assert.ok(texts.indexOf(n) !== -1, n);
  });
});

test('the cents svg draws one bar per deviation row', () => {
  const env = buildEnvironment();
  const svgEl = env.byId('ac-cents').children[0];
  const bars = svgEl.find((n) => /ac-dev--/.test(n.className));
  assert.strictEqual(bars.length, 3);
});

test('the comparator table lists five rows with numbers', () => {
  const env = buildEnvironment();
  const rows = env.byId('ac-compare').children;
  assert.strictEqual(rows.length, 5);
  assert.match(rows[0].textContent, /12-TET/);
  assert.match(rows[4].textContent, /Struck bar/);
});

test('the selected row is highlighted in the comparator', () => {
  const env = buildEnvironment();
  const sel = env.byId('ac-compare').children.filter((r) => /cmp__row--sel/.test(r.className));
  assert.strictEqual(sel.length, 1);
  assert.match(sel[0].textContent, /12-TET/);
});

test('the per tone table shows the three chord tones', () => {
  const env = buildEnvironment();
  const rows = env.byId('ac-tones').children;
  assert.strictEqual(rows.length, 3);
  assert.match(rows[1].textContent, /Third/);
});

test('the verdict is honest about roughness and the bar', () => {
  const env = buildEnvironment();
  const v = env.byId('ac-verdict');
  assert.strictEqual(v.className, 'verdict verdict--ok');
  assert.match(v.textContent, /smoothest/);
  assert.match(v.textContent, /not a perceptual guarantee/);
  assert.match(v.textContent, /critical band/);
});

test('the live region narrates the update for screen readers', () => {
  const env = buildEnvironment();
  assert.match(env.byId('ac-live').textContent, /Acoustics lab updated/);
  assert.match(env.byId('ac-live').textContent, /0 clipped samples/);
});

/* ---------- controls ---------- */

test('switching to the bar disables the chord select and lists modes', () => {
  const env = buildEnvironment();
  const sel = env.byId('ac-preset');
  sel.value = 'chime';
  sel.dispatch('change');
  assert.strictEqual(env.byId('ac-chord').disabled, true);
  assert.strictEqual(env.byId('ac-tones').children.length, 6);
  assert.match(env.byId('ac-tones').children[1].textContent, /Mode 2/);
  assert.match(env.byId('ac-tones').children[1].textContent, /-146\.50/);
});

test('switching back to a tuning preset re enables the chord select', () => {
  const env = buildEnvironment();
  const sel = env.byId('ac-preset');
  sel.value = 'chime';
  sel.dispatch('change');
  sel.value = 'just';
  sel.dispatch('change');
  assert.strictEqual(env.byId('ac-chord').disabled, false);
});

test('the minor chord swaps the third row to +15.64 cents in just intonation', () => {
  const env = buildEnvironment();
  const sel = env.byId('ac-preset');
  sel.value = 'just';
  sel.dispatch('change');
  const chord = env.byId('ac-chord');
  chord.value = 'minor';
  chord.dispatch('change');
  assert.match(env.byId('ac-tones').children[1].textContent, /\+15\.64/);
});

test('the root input recomputes frequencies when valid', () => {
  const env = buildEnvironment();
  const root = env.byId('ac-root');
  assert.strictEqual(root.value, '261.63');
  root.value = '440';
  root.dispatch('change');
  assert.match(env.byId('ac-tones').children[0].textContent, /440\.00/);
});

test('an out of range root is rejected and the field restored', () => {
  const env = buildEnvironment();
  const root = env.byId('ac-root');
  root.value = '99999';
  root.dispatch('change');
  assert.strictEqual(root.value, '261.63');
  root.value = 'not a number';
  root.dispatch('change');
  assert.strictEqual(root.value, '261.63');
});

test('the count slider redraws with the new partial count', () => {
  const env = buildEnvironment();
  const slider = env.byId('ac-count');
  slider.value = '2';
  slider.dispatch('input');
  assert.strictEqual(env.byId('ac-count-out').textContent, '2');
  const svgEl = env.byId('ac-spectrum').children[0];
  assert.strictEqual(svgEl.find((n) => /ac-stem--/.test(n.className)).length, 6);
});

test('a high root drops bar modes above Nyquist and says so', () => {
  const env = buildEnvironment();
  const sel = env.byId('ac-preset');
  sel.value = 'chime';
  sel.dispatch('change');
  const root = env.byId('ac-root');
  root.value = '1200';
  root.dispatch('change');
  assert.match(env.byId('ac-spectrum-cap').textContent, /above Nyquist/);
  const svgEl = env.byId('ac-spectrum').children[0];
  const dashed = svgEl.find((n) => n.attrs['stroke-dasharray'] === '4 3');
  assert.ok(dashed.length >= 3);
});

/* ---------- export and verification ---------- */

test('the JSON export shows a patch with a sha256 field', () => {
  const env = buildEnvironment();
  env.byId('ac-export-json').click();
  const out = env.byId('ac-export-out').textContent;
  assert.match(out, /chimeflow-acoustics-patch/);
  assert.match(out, /"sha256": "[0-9a-f]{64}"/);
  const parsed = JSON.parse(out);
  assert.ok(AC.verifyPatch(JSON.stringify(parsed)).ok);
});

test('the CSV export shows the selected preset cent table', () => {
  const env = buildEnvironment();
  env.byId('ac-export-csv').click();
  const out = env.byId('ac-export-out').textContent;
  assert.match(out, /preset,tone,hz,reference,reference_hz,cents/);
  assert.match(out, /tet12,Root/);
  assert.match(out, /tet12,Fifth/);
});

test('the markdown export shows the brief with the digest', () => {
  const env = buildEnvironment();
  env.byId('ac-export-md').click();
  const out = env.byId('ac-export-out').textContent;
  assert.match(out, /# ChimeFlow acoustics brief/);
  assert.match(out, /[Uu]nkeyed SHA-256/);
});

test('the download button reports the file and digest', () => {
  const env = buildEnvironment();
  env.byId('ac-export-download').click();
  assert.match(env.byId('ac-export-out').textContent, /chimeflow-acoustics-patch\.json/);
  assert.match(env.byId('ac-export-out').textContent, /sha256 [0-9a-f]{64}/);
});

test('a pasted valid patch verifies with the ok verdict', () => {
  const env = buildEnvironment();
  const patch = AC.buildPatch(AC.compareAll({}), {});
  env.byId('ac-verify-in').value = JSON.stringify(patch);
  env.byId('ac-verify-btn').click();
  const out = env.byId('ac-verify-out');
  assert.strictEqual(out.className, 'verdict verdict--ok');
  assert.match(out.textContent, /Digest verified/);
});

test('a tampered paste fails with the block verdict', () => {
  const env = buildEnvironment();
  const patch = AC.buildPatch(AC.compareAll({}), {});
  patch.payload.presets[0].centroidHz = 1;
  env.byId('ac-verify-in').value = JSON.stringify(patch);
  env.byId('ac-verify-btn').click();
  const out = env.byId('ac-verify-out');
  assert.strictEqual(out.className, 'verdict verdict--block');
  assert.match(out.textContent, /digest mismatch/);
});

test('an empty or non JSON paste fails cleanly', () => {
  const env = buildEnvironment();
  env.byId('ac-verify-btn').click();
  assert.match(env.byId('ac-verify-out').textContent, /Paste a patch first/);
  env.byId('ac-verify-in').value = 'this is not json';
  env.byId('ac-verify-btn').click();
  assert.strictEqual(env.byId('ac-verify-out').className, 'verdict verdict--block');
  assert.match(env.byId('ac-verify-out').textContent, /not valid JSON/);
});

/* ---------- bookmark ---------- */

test('the bookmark button writes the hash through replaceState', () => {
  const env = buildEnvironment();
  env.byId('ac-bookmark').click();
  assert.strictEqual(env.historyCalls.length, 1);
  assert.match(env.historyCalls[0], /^#cf=p=tet12&r=261\.63&h=6&c=major$/);
  assert.match(env.byId('ac-bookmark-status').textContent, /#cf=/);
});

test('booting with a valid #cf= hash applies the state', () => {
  const env = buildEnvironment({ hash: '#cf=p=just&r=440&h=8&c=minor' });
  assert.strictEqual(env.byId('ac-preset').value, 'just');
  assert.strictEqual(env.byId('ac-root').value, '440');
  assert.strictEqual(env.byId('ac-count').value, '8');
  assert.match(env.byId('ac-bookmark-status').textContent, /applied/);
  assert.match(env.byId('ac-tones').children[1].textContent, /\+15\.64/);
});

test('booting with a malformed #cf= hash reports it and keeps defaults', () => {
  const env = buildEnvironment({ hash: '#cf=p=bogus&r=440&h=6&c=major' });
  assert.strictEqual(env.byId('ac-preset').value, 'tet12');
  assert.match(env.byId('ac-bookmark-status').textContent, /ignored/);
});

test('an unrelated hash is left alone without comment', () => {
  const env = buildEnvironment({ hash: '#bench' });
  assert.strictEqual(env.byId('ac-bookmark-status').textContent, '');
});

/* ---------- in page self tests ---------- */

test('the self test button fills the list with passing rows', () => {
  const env = buildEnvironment();
  env.byId('ac-selftest-run').click();
  const rows = env.byId('ac-selftest-list').children;
  assert.ok(rows.length >= 24);
  const tags = env.byId('ac-selftest-list').find((n) => n.className === 'tag tag--ok');
  assert.strictEqual(tags.length, rows.length);
  assert.strictEqual(env.byId('ac-selftest-list').find((n) => /tag--fail/.test(n.className)).length, 0);
});

test('the self test summary reports all checks passed', () => {
  const env = buildEnvironment();
  env.byId('ac-selftest-run').click();
  assert.match(env.byId('ac-selftest-summary').textContent, /\d+ of \d+ checks passed\./);
  assert.ok(!/failed/.test(env.byId('ac-selftest-summary').textContent));
});

test('each self test row names its check and its evidence', () => {
  const env = buildEnvironment();
  env.byId('ac-selftest-run').click();
  env.byId('ac-selftest-list').children.forEach((li) => {
    assert.ok(li.find((n) => n.className === 'selftest__name').length === 1);
    assert.ok(li.find((n) => n.className === 'selftest__detail').length === 1);
  });
});
