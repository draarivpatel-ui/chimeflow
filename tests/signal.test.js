'use strict';
/*
 * Signal lab unit tests. The module is pure DSP: DTMF synthesis, a Goertzel
 * filter bank, and the receiver-side validity checks. Everything here runs
 * offline with deterministic noise.
 */
const test = require('node:test');
const assert = require('node:assert');
const S = require('../signal.js');

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

/* ---------- layout ---------- */

test('the keypad layout holds twelve keys in four rows', () => {
  assert.strictEqual(S.LAYOUT.length, 4);
  assert.deepStrictEqual(S.LAYOUT.map((r) => r.length), [3, 3, 3, 3]);
  assert.deepStrictEqual([].concat.apply([], S.LAYOUT), KEYS);
});

test('the four row and three column frequencies are the ITU set', () => {
  assert.deepStrictEqual(S.ROWS, [697, 770, 852, 941]);
  assert.deepStrictEqual(S.COLS, [1209, 1336, 1477]);
});

test('pairFor returns the ITU pair for every key', () => {
  assert.deepStrictEqual(S.pairFor('1'), [697, 1209]);
  assert.deepStrictEqual(S.pairFor('5'), [770, 1336]);
  assert.deepStrictEqual(S.pairFor('9'), [852, 1477]);
  assert.deepStrictEqual(S.pairFor('*'), [941, 1209]);
  assert.deepStrictEqual(S.pairFor('0'), [941, 1336]);
  assert.deepStrictEqual(S.pairFor('#'), [941, 1477]);
});

test('pairFor rejects non keypad input', () => {
  ['A', 'x', '', '10', ' ', null, undefined].forEach((k) => {
    assert.strictEqual(S.pairFor(k), null, String(k));
  });
});

test('every pair is unique, which is the point of dual tones', () => {
  const seen = new Set(KEYS.map((k) => S.pairFor(k).join(',')));
  assert.strictEqual(seen.size, KEYS.length);
});

test('describeFrequencies reports the pair and its indices', () => {
  const d = S.describeFrequencies('5');
  assert.deepStrictEqual(d, { lowHz: 770, highHz: 1336, rowIndex: 1, colIndex: 1 });
  assert.strictEqual(S.describeFrequencies('?'), null);
});

/* ---------- synthesis ---------- */

test('a 40 ms frame at 8 kHz holds 320 samples', () => {
  const f = S.synthesizeDtmf('5');
  assert.strictEqual(f.samples.length, 320);
  assert.strictEqual(f.sampleRate, 8000);
  assert.strictEqual(f.durationMs, 40);
});

test('frame length scales with sample rate and duration', () => {
  assert.strictEqual(S.synthesizeDtmf('1', { sampleRate: 16000 }).samples.length, 640);
  assert.strictEqual(S.synthesizeDtmf('1', { durationMs: 100 }).samples.length, 800);
});

test('the composite stays inside the amplitude envelope', () => {
  KEYS.forEach((k) => {
    const f = S.synthesizeDtmf(k);
    for (const v of f.samples) { assert.ok(Math.abs(v) <= 1.0, 'sample ' + v); }
  });
});

test('the frame reports its own frequencies', () => {
  const f = S.synthesizeDtmf('7');
  assert.strictEqual(f.lowHz, 852);
  assert.strictEqual(f.highHz, 1209);
  assert.strictEqual(f.key, '7');
});

test('an unknown key synthesizes nothing', () => {
  assert.strictEqual(S.synthesizeDtmf('A'), null);
  assert.strictEqual(S.synthesizeDtmf('13'), null);
});

test('synthesis is deterministic without noise', () => {
  const a = S.synthesizeDtmf('3');
  const b = S.synthesizeDtmf('3');
  assert.deepStrictEqual([...a.samples], [...b.samples]);
});

test('noise is reproducible under the same seed and differs under another', () => {
  const a = S.synthesizeDtmf('3', { noise: 0.4, seed: 7 });
  const b = S.synthesizeDtmf('3', { noise: 0.4, seed: 7 });
  const c = S.synthesizeDtmf('3', { noise: 0.4, seed: 8 });
  assert.deepStrictEqual([...a.samples], [...b.samples]);
  assert.notDeepStrictEqual([...a.samples], [...c.samples]);
});

test('a noise free frame is untouched by the generator', () => {
  const a = S.synthesizeDtmf('3', { noise: 0, seed: 7 });
  const b = S.synthesizeDtmf('3', { noise: 0, seed: 99 });
  assert.deepStrictEqual([...a.samples], [...b.samples]);
});

test('phase shifts move the waveform but keep the detection', () => {
  const a = S.synthesizeDtmf('5', { phase: 0 });
  const b = S.synthesizeDtmf('5', { phase: 1.1 });
  assert.notDeepStrictEqual([...a.samples], [...b.samples]);
  assert.strictEqual(S.analyzeDtmf(b.samples, {}).key, '5');
});

test('invalid synthesis parameters throw a RangeError', () => {
  [
    { sampleRate: 0 }, { sampleRate: -8000 }, { sampleRate: NaN },
    { durationMs: 0 }, { durationMs: -5 },
    { amplitude: NaN }, { amplitude: Infinity },
    { noise: NaN }, { phase: NaN }
  ].forEach((o) => assert.throws(() => S.synthesizeDtmf('5', o), RangeError, JSON.stringify(o)));
});

test('negative noise is rejected instead of silently clamped', () => {
  assert.throws(() => S.synthesizeDtmf('5', { noise: -1 }), RangeError);
  assert.throws(() => S.synthesizeDtmf('5', { amplitude: -0.5 }), RangeError);
});

/* ---------- goertzel and energy ---------- */

test('goertzel peaks at the frame frequency', () => {
  const f = S.synthesizeDtmf('5');
  const at770 = S.goertzelPower(f.samples, 8000, 770);
  const at852 = S.goertzelPower(f.samples, 8000, 852);
  const at941 = S.goertzelPower(f.samples, 8000, 941);
  assert.ok(at770 > 10 * at852 && at770 > 10 * at941);
});

test('goertzel rejects invalid inputs', () => {
  const f = S.synthesizeDtmf('5').samples;
  assert.throws(() => S.goertzelPower([], 8000, 770), RangeError);
  assert.throws(() => S.goertzelPower(f, 0, 770), RangeError);
  assert.throws(() => S.goertzelPower(f, Infinity, 770), RangeError);
  assert.throws(() => S.goertzelPower(f, 8000, 0), RangeError);
  assert.throws(() => S.goertzelPower(f, 8000, -1), RangeError);
  assert.throws(() => S.goertzelPower(f, 8000, Infinity), RangeError);
  assert.throws(() => S.goertzelPower(f, 8000, NaN), RangeError);
});

test('frame energy is zero for silence and one for a constant level', () => {
  assert.strictEqual(S.frameEnergy(new Float32Array(0)), 0);
  assert.strictEqual(S.frameEnergy(new Float32Array(64)), 0);
  const ones = new Float32Array(64).fill(1);
  assert.ok(Math.abs(S.frameEnergy(ones) - 1) < 1e-6);
});

/* ---------- detection ---------- */

test('every keypad key round trips through synthesis and detection', () => {
  KEYS.forEach((k) => {
    const f = S.synthesizeDtmf(k);
    const d = S.analyzeDtmf(f.samples, { sampleRate: f.sampleRate });
    assert.strictEqual(d.key, k, 'key ' + k);
    assert.ok(d.ok);
  });
});

test('an empty frame is rejected without throwing', () => {
  const d = S.analyzeDtmf(new Float32Array(0), {});
  assert.strictEqual(d.ok, false);
  assert.strictEqual(d.key, null);
  assert.strictEqual(d.rowIndex, -1);
  assert.strictEqual(d.colIndex, -1);
  assert.strictEqual(d.rowHz, null);
  assert.strictEqual(d.colHz, null);
  assert.match(d.reason, /empty/);
});

test('the peak ratio gate honours a custom threshold', () => {
  const f = S.synthesizeDtmf('5', { noise: 0.4 });
  assert.strictEqual(S.analyzeDtmf(f.samples, {}).ok, true);
  const strict = S.analyzeDtmf(f.samples, { peakRatio: 100 });
  assert.strictEqual(strict.ok, false);
  assert.match(strict.reason, /no dominant/);
  const lenient = S.analyzeDtmf(f.samples, { peakRatio: 0 });
  assert.strictEqual(lenient.ok, true);
});

test('a silent frame fails the energy floor', () => {
  const d = S.analyzeDtmf(new Float32Array(320), {});
  assert.strictEqual(d.ok, false);
  assert.match(d.reason, /energy below minimum/);
});

test('a single tone is rejected because no high group dominates', () => {
  const samples = new Float32Array(320);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = 0.5 * Math.sin(2 * Math.PI * 697 * i / 8000);
  }
  const d = S.analyzeDtmf(samples, { sampleRate: 8000 });
  assert.strictEqual(d.ok, false);
  assert.strictEqual(d.key, null);
});

test('detection keeps working at 16 kHz when the rate is passed', () => {
  const f = S.synthesizeDtmf('2', { sampleRate: 16000 });
  const d = S.analyzeDtmf(f.samples, { sampleRate: 16000 });
  assert.strictEqual(d.key, '2');
  assert.strictEqual(d.ok, true);
});

test('an honest DTMF frame has almost no second harmonic energy', () => {
  const f = S.synthesizeDtmf('5');
  const d = S.analyzeDtmf(f.samples, {});
  assert.ok(d.harmonicRatio < 0.05);
});

test('tightening twist limits rejects a valid frame', () => {
  const f = S.synthesizeDtmf('5');
  const forward = S.analyzeDtmf(f.samples, { maxTwistDb: -1 });
  const reverse = S.analyzeDtmf(f.samples, { minReverseTwistDb: 1 });
  assert.strictEqual(forward.ok, false);
  assert.strictEqual(reverse.ok, false);
  assert.match(forward.reason, /twist/);
});

test('a dominance floor above 0.5 rejects the standard pair', () => {
  const f = S.synthesizeDtmf('5');
  const d = S.analyzeDtmf(f.samples, { minDominance: 0.99 });
  assert.strictEqual(d.ok, false);
  assert.match(d.reason, /does not dominate/);
});

test('a negative harmonic ceiling flags every frame as speech like', () => {
  const f = S.synthesizeDtmf('5');
  const d = S.analyzeDtmf(f.samples, { maxHarmonicRatio: -0.1 });
  assert.strictEqual(d.ok, false);
  assert.match(d.reason, /second harmonic/);
});

test('an invalid sample rate throws', () => {
  const f = S.synthesizeDtmf('5');
  assert.throws(() => S.analyzeDtmf(f.samples, { sampleRate: 0 }), RangeError);
  assert.throws(() => S.analyzeDtmf(f.samples, { sampleRate: Infinity }), RangeError);
});

test('the detection reports row and column peaks even on rejection', () => {
  const f = S.synthesizeDtmf('5', { noise: 1.2 });
  const d = S.analyzeDtmf(f.samples, { sampleRate: f.sampleRate });
  assert.strictEqual(d.ok, false);
  assert.strictEqual(d.candidate, '5');
  assert.strictEqual(d.rowHz, 770);
  assert.strictEqual(d.colHz, 1336);
});

/* ---------- keypad sweep ---------- */

test('the clean sweep decodes all twelve keys', () => {
  const r = S.sweepKeypad();
  assert.strictEqual(r.passed, 12);
  assert.strictEqual(r.total, 12);
  assert.ok(r.keys.every((k) => k.ok));
});

test('moderate noise keeps every key decodable', () => {
  const r = S.sweepKeypad({ noise: 0.4 });
  assert.strictEqual(r.passed, 12);
});

test('heavy noise rejects the whole pad instead of misdecoding it', () => {
  const r = S.sweepKeypad({ noise: 1.2 });
  assert.strictEqual(r.passed, 0);
  assert.ok(r.keys.every((k) => k.detected === null));
});

test('each sweep row reports its expected frequency pair', () => {
  const r = S.sweepKeypad();
  r.keys.forEach((row) => {
    assert.deepStrictEqual(row.expected, S.pairFor(row.key));
  });
});
