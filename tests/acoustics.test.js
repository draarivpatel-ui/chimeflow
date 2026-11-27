'use strict';
/*
 * Acoustics lab tests. The module is pure spectral math: tuning presets
 * expanded to partials, cent deviation, Plomp and Levelt sensory roughness,
 * spectral centroid, a normalized synthesizer with frame statistics, a pure
 * FIPS 180-4 SHA-256, checksummed patch exports, CSV with the spreadsheet
 * injection guard, and the strict bookmark codec. Everything runs offline
 * and deterministic.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const A = require('../acoustics.js');

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= (eps || 1e-9), a + ' not within ' + (eps || 1e-9) + ' of ' + b);
const refSha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/* ---------- presets ---------- */

test('the comparator ships exactly five presets', () => {
  assert.strictEqual(A.PRESETS.length, 5);
});

test('preset ids are unique and stable', () => {
  assert.deepStrictEqual(A.PRESETS.map((p) => p.id), ['tet12', 'just', 'pyth', 'meantone', 'chime']);
});

test('every preset has a label, a kind and an honest blurb', () => {
  A.PRESETS.forEach((p) => {
    assert.ok(p.label.length > 5, p.id);
    assert.ok(['chord', 'modal'].includes(p.kind), p.id);
    assert.ok(p.blurb.length > 30, p.id);
  });
});

test('the four tuning presets carry major and minor triads', () => {
  A.PRESETS.filter((p) => p.kind === 'chord').forEach((p) => {
    assert.strictEqual(p.chords.major.length, 3, p.id);
    assert.strictEqual(p.chords.minor.length, 3, p.id);
    assert.strictEqual(p.chords.major[0], 1);
    assert.strictEqual(p.chords.minor[0], 1);
  });
});

test('the chime preset carries the free bar modal constants', () => {
  const chime = A.getPreset('chime');
  assert.strictEqual(chime.kind, 'modal');
  assert.deepStrictEqual(chime.modes, A.BAR_MODES);
  assert.ok(chime.rolloff > 0 && chime.rolloff < 1);
});

test('getPreset resolves ids and rejects unknown ones', () => {
  assert.strictEqual(A.getPreset('just').id, 'just');
  assert.strictEqual(A.getPreset('nope'), null);
  assert.strictEqual(A.getPreset(''), null);
  assert.strictEqual(A.getPreset(undefined), null);
});

test('bar modal constants are strictly increasing', () => {
  for (let i = 1; i < A.BAR_MODES.length; i += 1) {
    assert.ok(A.BAR_MODES[i] > A.BAR_MODES[i - 1]);
  }
});

test('every bar modal constant matches a published free-free root', () => {
  // Roots of cosh(m) * cos(m) = 1 for the uniform Euler-Bernoulli free-free
  // bar, to four decimal places. count = 8 reaches the last entry, so every
  // one of them is user audible.
  const published = [4.7300, 7.8532, 10.9956, 14.1372, 17.2788, 20.4204, 23.5619, 26.7035];
  assert.strictEqual(A.BAR_MODES.length, published.length);
  A.BAR_MODES.forEach((m, i) => {
    near(m, published[i], 5e-4);
  });
});

test('the first four bar mode ratios match the published values', () => {
  const m0 = A.BAR_MODES[0];
  const expected = [1, 2.756, 5.404, 8.933];
  expected.forEach((r, i) => {
    near(Math.pow(A.BAR_MODES[i] / m0, 2), r, 0.001);
  });
});

/* ---------- cents ---------- */

test('an octave is exactly 1200 cents', () => {
  assert.strictEqual(A.centsBetween(880, 440), 1200);
});

test('a unison is exactly 0 cents', () => {
  assert.strictEqual(A.centsBetween(440, 440), 0);
});

test('one equal semitone is exactly 100 cents', () => {
  near(A.ratioToCents(Math.pow(2, 1 / 12)), 100, 1e-9);
});

test('twelve semitones make the octave again', () => {
  near(A.centsBetween(440 * Math.pow(2, 12 / 12), 440), 1200, 1e-9);
});

test('cents change sign when the pair is inverted', () => {
  near(A.centsBetween(880, 440), -A.centsBetween(440, 880), 1e-12);
});

test('cents are monotonic in the ratio', () => {
  const seq = [1, 1.25, 1.5, 2].map((r) => A.ratioToCents(r));
  for (let i = 1; i < seq.length; i += 1) { assert.ok(seq[i] > seq[i - 1]); }
});

test('centsBetween rejects non positive or non finite input', () => {
  [0, -440, NaN, Infinity, 'abc', null].forEach((bad) => {
    assert.throws(() => A.centsBetween(bad, 440), RangeError, String(bad));
    assert.throws(() => A.centsBetween(440, bad), RangeError, String(bad));
  });
});

test('ratioToCents agrees with centsBetween', () => {
  near(A.ratioToCents(1.5), A.centsBetween(660, 440), 1e-9);
});

/* ---------- partialsFor ---------- */

test('a chord preset expands to three tones times the harmonic count', () => {
  const p = A.partialsFor('just', { count: 4 });
  assert.strictEqual(p.length, 12);
});

test('chord partials sit at tone ratio times harmonic times root', () => {
  const p = A.partialsFor('just', { rootHz: 100, count: 3 });
  const fifthH2 = p.filter((x) => x.label === 'Fifth h2')[0];
  near(fifthH2.f, 100 * 1.5 * 2, 1e-9);
  near(fifthH2.a, 0.5, 1e-9);
  assert.strictEqual(fifthH2.tau, Infinity);
});

test('chord partial groups mark the three tones', () => {
  const p = A.partialsFor('tet12', { count: 2 });
  assert.deepStrictEqual(p.map((x) => x.group), [0, 0, 1, 1, 2, 2]);
});

test('minor swaps only the third ratio', () => {
  const maj = A.partialsFor('just', { chord: 'major', count: 1 });
  const min = A.partialsFor('just', { chord: 'minor', count: 1 });
  assert.strictEqual(maj[1].f / maj[0].f, 1.25);
  near(min[1].f / min[0].f, 1.2, 1e-12);
  assert.strictEqual(maj[2].f, min[2].f);
});

test('the chime expands to modes with rolloff and decay', () => {
  const p = A.partialsFor('chime', { count: 3, rootHz: 100 });
  assert.strictEqual(p.length, 3);
  near(p[0].f, 100, 1e-9);
  near(p[1].f / p[0].f, 2.756, 0.001);
  near(p[1].a, 0.55, 1e-9);
  near(p[2].a, 0.55 * 0.55, 1e-9);
  assert.ok(p[0].tau > p[1].tau && p[1].tau > p[2].tau, 'higher modes die sooner');
  assert.ok(p.every((x) => Number.isFinite(x.tau)));
});

test('the chime ignores the chord argument entirely', () => {
  const a = A.partialsFor('chime', { chord: 'major' });
  const b = A.partialsFor('chime', { chord: 'minor' });
  assert.deepStrictEqual(a, b);
});

test('count and root are validated', () => {
  [0, 9, 1.5, NaN, Infinity, -2].forEach((bad) => {
    assert.throws(() => A.partialsFor('just', { count: bad }), RangeError, String(bad));
  });
  [0, -100, NaN, Infinity].forEach((bad) => {
    assert.throws(() => A.partialsFor('just', { rootHz: bad }), RangeError, String(bad));
  });
  assert.throws(() => A.partialsFor('just', { chord: 'diminished' }), RangeError);
  assert.throws(() => A.partialsFor('unknown', {}), RangeError);
});

test('count 1 and count 8 both expand', () => {
  assert.strictEqual(A.partialsFor('just', { count: 1 }).length, 3);
  assert.strictEqual(A.partialsFor('chime', { count: 8 }).length, 8);
});

test('chime partials are deliberately inharmonic', () => {
  const p = A.partialsFor('chime', { count: 4 });
  p.slice(1).forEach((x) => {
    const nearest = Math.round(x.ratio);
    const dev = Math.abs(A.ratioToCents(x.ratio / nearest));
    assert.ok(dev > 5, 'mode unexpectedly near a harmonic');
  });
});

/* ---------- spectral centroid ---------- */

test('the centroid of a single partial is its frequency', () => {
  near(A.spectralCentroid([{ f: 500, a: 0.7 }]), 500, 1e-9);
});

test('the centroid is amplitude weighted between the extremes', () => {
  const c = A.spectralCentroid([{ f: 100, a: 3 }, { f: 400, a: 1 }]);
  near(c, 175, 1e-9);
});

test('the centroid always sits inside the span of nonzero partials', () => {
  A.PRESETS.forEach((p) => {
    const list = A.partialsFor(p.id, {});
    const freqs = list.map((x) => x.f);
    const c = A.spectralCentroid(list);
    assert.ok(c >= Math.min.apply(null, freqs) && c <= Math.max.apply(null, freqs), p.id);
  });
});

test('zero amplitude partials and junk entries are ignored', () => {
  const c = A.spectralCentroid([{ f: 100, a: 1 }, { f: 5000, a: 0 }, null, { f: -4, a: 2 }]);
  assert.strictEqual(c, 100);
});

test('non finite partials cannot poison the centroid', () => {
  const c = A.spectralCentroid([{ f: 100, a: 1 }, { f: Infinity, a: 1 }, { f: 440, a: Infinity }, { f: NaN, a: 1 }]);
  assert.strictEqual(c, 100);
});

test('an empty spectrum has centroid zero', () => {
  assert.strictEqual(A.spectralCentroid([]), 0);
  assert.strictEqual(A.spectralCentroid(null), 0);
});

test('emphasizing a higher partial raises the centroid', () => {
  const low = A.spectralCentroid([{ f: 100, a: 9 }, { f: 400, a: 1 }]);
  const high = A.spectralCentroid([{ f: 100, a: 1 }, { f: 400, a: 9 }]);
  assert.ok(high > low);
});

/* ---------- plomp and levelt roughness ---------- */

test('a unison pair has zero roughness', () => {
  assert.strictEqual(A.pairRoughness(440, 1, 440, 1), 0);
});

test('pair roughness is symmetric in frequency order', () => {
  near(A.pairRoughness(440, 1, 452, 1), A.pairRoughness(452, 1, 440, 1), 1e-15);
});

test('a slightly detuned unison is genuinely rough', () => {
  assert.ok(A.pairRoughness(440, 1, 452, 1) > 0.1);
});

test('partials an octave apart barely interact', () => {
  assert.ok(A.pairRoughness(440, 1, 880, 1) < 0.001);
});

test('zero amplitude pairs contribute nothing', () => {
  assert.strictEqual(A.pairRoughness(440, 0, 452, 1), 0);
  assert.strictEqual(A.pairRoughness(440, 1, 452, 0), 0);
});

test('roughness scales with amplitude', () => {
  const full = A.pairRoughness(440, 1, 452, 1);
  const half = A.pairRoughness(440, 0.5, 452, 1);
  near(half, full / 2, 1e-15);
});

test('the roughness curve peaks inside the critical band then falls', () => {
  const nearPeak = A.pairRoughness(440, 1, 466, 1);
  const wider = A.pairRoughness(440, 1, 700, 1);
  const wider2 = A.pairRoughness(440, 1, 1500, 1);
  assert.ok(nearPeak > wider && wider > wider2, 'curve should fall past the band');
});

test('pair roughness validates its arguments', () => {
  assert.throws(() => A.pairRoughness(0, 1, 440, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, 1, -2, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, -1, 452, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, 1, NaN, 1), RangeError);
  assert.throws(() => A.pairRoughness(Infinity, 1, 440, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, 1, Infinity, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, Infinity, 452, 1), RangeError);
  assert.throws(() => A.pairRoughness(440, 1, 452, Infinity), RangeError);
});

test('roughness sums every unordered pair once', () => {
  const list = [{ f: 100, a: 1 }, { f: 110, a: 1 }, { f: 300, a: 0.5 }];
  const manual = A.pairRoughness(100, 1, 110, 1) + A.pairRoughness(100, 1, 300, 0.5) + A.pairRoughness(110, 1, 300, 0.5);
  near(A.roughness(list), manual, 1e-12);
});

test('empty and single partial spectra have zero roughness', () => {
  assert.strictEqual(A.roughness([]), 0);
  assert.strictEqual(A.roughness([{ f: 440, a: 1 }]), 0);
});

test('the consonance score is 100 at zero roughness and falls', () => {
  assert.strictEqual(A.consonanceScore(0), 100);
  assert.ok(A.consonanceScore(1) < 100);
  assert.ok(A.consonanceScore(2) < A.consonanceScore(1));
  assert.throws(() => A.consonanceScore(-1), RangeError);
  assert.throws(() => A.consonanceScore(NaN), RangeError);
});

/* ---------- roughness across presets ---------- */

test('just intonation reads smoother than equal temperament', () => {
  const j = A.roughness(A.partialsFor('just', {}));
  const e = A.roughness(A.partialsFor('tet12', {}));
  assert.ok(j < e, j + ' not below ' + e);
});

test('just intonation reads smoother than pythagorean', () => {
  const j = A.roughness(A.partialsFor('just', {}));
  const p = A.roughness(A.partialsFor('pyth', {}));
  assert.ok(j < p, j + ' not below ' + p);
});

test('meantone reads smoother than equal temperament', () => {
  const m = A.roughness(A.partialsFor('meantone', {}));
  const e = A.roughness(A.partialsFor('tet12', {}));
  assert.ok(m < e, m + ' not below ' + e);
});

test('the struck bar has essentially no pair roughness on a sparse modal spectrum', () => {
  assert.ok(A.roughness(A.partialsFor('chime', {})) < 1e-4);
});

test('roughness is non negative on every preset at several counts', () => {
  [1, 3, 6, 8].forEach((count) => {
    A.PRESETS.forEach((p) => {
      assert.ok(A.roughness(A.partialsFor(p.id, { count })) >= 0, p.id + ' count ' + count);
    });
  });
});

/* ---------- synthesize and frameStats ---------- */

test('the frame length follows sample rate and duration', () => {
  const s = A.synthesize(A.partialsFor('just', {}), { sampleRate: 16000, durationMs: 1000 });
  assert.strictEqual(s.samples.length, 16000);
  assert.strictEqual(A.synthesize(A.partialsFor('just', {}), { sampleRate: 8000, durationMs: 250 }).samples.length, 2000);
});

test('synthesis is deterministic sample for sample', () => {
  const a = A.synthesize(A.partialsFor('meantone', {}), {});
  const b = A.synthesize(A.partialsFor('meantone', {}), {});
  assert.deepStrictEqual([...a.samples], [...b.samples]);
});

test('different spectra give different samples', () => {
  const a = A.synthesize(A.partialsFor('just', {}), {});
  const b = A.synthesize(A.partialsFor('pyth', {}), {});
  assert.notDeepStrictEqual([...a.samples], [...b.samples]);
});

test('every sample stays inside the digital full scale', () => {
  A.PRESETS.forEach((p) => {
    const s = A.synthesize(A.partialsFor(p.id, {}), {});
    for (const v of s.samples) { assert.ok(Math.abs(v) <= 1, p.id + ' sample ' + v); }
  });
});

test('the zero clipping invariant holds: clipped is always 0', () => {
  A.PRESETS.forEach((p) => {
    assert.strictEqual(A.synthesize(A.partialsFor(p.id, {}), {}).clipped, 0, p.id);
  });
});

test('rms never exceeds peak and crest factor is non negative', () => {
  A.PRESETS.forEach((p) => {
    const s = A.synthesize(A.partialsFor(p.id, {}), {});
    assert.ok(s.rms <= s.peak + 1e-9, p.id);
    assert.ok(s.crestDb >= 0, p.id);
  });
});

test('a lone sine lands at the textbook crest factor', () => {
  const s = A.synthesize([{ f: 440, a: 1 }], { durationMs: 500 });
  near(s.peak, A.PEAK_TARGET, 0.002);
  near(s.rms, A.PEAK_TARGET / Math.SQRT2, 0.01);
  near(s.crestDb, 3.01, 0.02);
});

test('headroom is at least the target pad under the bound', () => {
  const s = A.synthesize(A.partialsFor('just', {}), {});
  assert.ok(s.headroomDb >= -20 * Math.log10(A.PEAK_TARGET) - 0.01, s.headroomDb);
});

test('silence reports zero rms, zero peak and null headroom', () => {
  const s = A.synthesize([], {});
  assert.strictEqual(s.rms, 0);
  assert.strictEqual(s.peak, 0);
  assert.strictEqual(s.crestDb, 0);
  assert.strictEqual(s.headroomDb, null);
  assert.strictEqual(s.kept, 0);
});

test('zero amplitude partials are skipped, not synthesized', () => {
  const s = A.synthesize([{ f: 440, a: 0 }, { f: 550, a: 1 }], {});
  assert.strictEqual(s.kept, 1);
});

test('partials at or above Nyquist are dropped and counted', () => {
  const s = A.synthesize([{ f: 500, a: 1 }, { f: 8000, a: 1 }, { f: 9000, a: 1 }], { sampleRate: 16000 });
  assert.strictEqual(s.kept, 1);
  assert.strictEqual(s.dropped, 2);
  assert.strictEqual(s.nyquist, 8000);
});

test('a high root drops upper chime modes honestly', () => {
  const a = A.analyzePreset('chime', { rootHz: 1200 });
  const expected = A.partialsFor('chime', { rootHz: 1200 }).filter((p) => p.f >= 8000).length;
  assert.strictEqual(a.dropped, expected);
  assert.ok(a.dropped >= 3);
});

test('the chime envelope really decays the synthesized tail', () => {
  const s = A.synthesize(A.partialsFor('chime', {}), { durationMs: 2000 });
  const n = s.samples.length;
  let early = 0;
  let late = 0;
  for (let i = 0; i < 200; i += 1) { early = Math.max(early, Math.abs(s.samples[200 + i])); }
  for (let i = 0; i < 200; i += 1) { late = Math.max(late, Math.abs(s.samples[n - 400 + i])); }
  assert.ok(late < early * 0.5, 'tail should be well under the attack');
});

test('synthesis validates its parameters and its partials', () => {
  const good = [{ f: 440, a: 1 }];
  [{ sampleRate: 0 }, { sampleRate: -1 }, { sampleRate: NaN }, { durationMs: 0 },
   { durationMs: -5 }, { peakTarget: 0 }, { peakTarget: 1.5 }, { peakTarget: NaN }].forEach((o) => {
    assert.throws(() => A.synthesize(good, o), RangeError, JSON.stringify(o));
  });
  [[{ f: 0, a: 1 }], [{ f: -3, a: 1 }], [{ f: NaN, a: 1 }], [{ f: 440, a: -1 }],
   [{ f: 440, a: NaN }], [{ f: 440, a: 1, tau: 0 }], [{ f: 440, a: 1, tau: -2 }], [null]].forEach((list) => {
    assert.throws(() => A.synthesize(list, {}), RangeError, JSON.stringify(list));
  });
});

test('frameStats handles edge frames without throwing', () => {
  assert.deepStrictEqual(A.frameStats(new Float32Array(0)), { rms: 0, peak: 0, crestDb: 0, headroomDb: null, clipped: 0 });
  assert.strictEqual(A.frameStats(null).rms, 0);
  const st = A.frameStats(new Float32Array(4).fill(0.5));
  near(st.rms, 0.5, 1e-6);
  near(st.peak, 0.5, 1e-6);
  near(st.crestDb, 0, 1e-9);
  const hot = A.frameStats(new Float32Array([0, 1.2, 0]));
  assert.strictEqual(hot.clipped, 1);
});

/* ---------- envelopes ---------- */

test('every envelope starts normalized at 1', () => {
  A.PRESETS.forEach((p) => {
    near(A.envelopeAt(A.partialsFor(p.id, {}), 0), 1, 1e-12, p.id);
  });
});

test('sustained presets stay flat', () => {
  ['tet12', 'just', 'pyth', 'meantone'].forEach((id) => {
    [0.1, 1, 2.5, 60].forEach((t) => {
      assert.strictEqual(A.envelopeAt(A.partialsFor(id, {}), t), 1, id + ' at ' + t);
    });
  });
});

test('the bar envelope decays below its start', () => {
  const p = A.partialsFor('chime', {});
  assert.ok(A.envelopeAt(p, 2.5) < 0.25);
  assert.ok(A.envelopeAt(p, 0.5) < 1);
});

test('the bar envelope is monotone non increasing', () => {
  const p = A.partialsFor('chime', {});
  let prev = 1.01;
  for (let t = 0; t <= 2.5; t += 0.05) {
    const v = A.envelopeAt(p, t);
    assert.ok(v <= prev + 1e-12, 'rose at ' + t);
    prev = v;
  }
});

test('higher modes die sooner inside the same strike', () => {
  const p = A.partialsFor('chime', { count: 3 });
  const slow = A.envelopeAt([p[0]], 1);
  const fast = A.envelopeAt([p[2]], 1);
  assert.ok(fast < slow, 'mode 3 should be quieter at one second');
});

test('envelopeSeries returns the requested number of points on the span', () => {
  const s = A.envelopeSeries(A.partialsFor('chime', {}), 11, 2.5);
  assert.strictEqual(s.length, 11);
  assert.strictEqual(s[0].t, 0);
  assert.strictEqual(s[10].t, 2.5);
  near(s[0].a, 1, 1e-12);
});

test('an empty partial set has a zero envelope', () => {
  assert.strictEqual(A.envelopeAt([], 0.5), 0);
});

test('a negative or non finite time reads as the start of the envelope', () => {
  const p = A.partialsFor('chime', {});
  assert.strictEqual(A.envelopeAt(p, -3), A.envelopeAt(p, 0));
  assert.strictEqual(A.envelopeAt(p, NaN), A.envelopeAt(p, 0));
});

/* ---------- cent tables ---------- */

test('12-TET is its own reference: every deviation is 0', () => {
  ['major', 'minor'].forEach((c) => {
    A.centTable('tet12', { rootHz: 440, chord: c }).rows.forEach((r) => {
      near(r.cents, 0, 1e-9, r.label);
    });
  });
});

test('the just major third is 13.69 cents flat and the fifth 1.96 sharp', () => {
  const t = A.centTable('just', { rootHz: 440 });
  near(t.rows[1].cents, -13.6863, 0.001);
  near(t.rows[2].cents, 1.9550, 0.001);
  near(t.rows[0].cents, 0, 1e-9);
});

test('the pythagorean third is 7.82 cents sharp', () => {
  const t = A.centTable('pyth', { rootHz: 440 });
  near(t.rows[1].cents, 7.8200, 0.001);
  near(t.rows[2].cents, 1.9550, 0.001);
});

test('the meantone major third stays pure and its fifth is 3.42 flat', () => {
  const t = A.centTable('meantone', { rootHz: 440 });
  near(t.rows[1].cents, -13.6863, 0.001);
  near(t.rows[2].cents, -3.4216, 0.001);
});

test('minor thirds read +15.64 in just, -5.87 in pythagorean, +10.26 in meantone', () => {
  near(A.centTable('just', { chord: 'minor' }).rows[1].cents, 15.6413, 0.001);
  near(A.centTable('pyth', { chord: 'minor' }).rows[1].cents, -5.8650, 0.001);
  near(A.centTable('meantone', { chord: 'minor' }).rows[1].cents, 10.2647, 0.001);
});

test('chime mode 2 sits about 146 cents flat of the third harmonic', () => {
  const t = A.centTable('chime', { rootHz: 261.63 });
  near(t.rows[1].cents, -146.498, 0.01);
  assert.strictEqual(t.rows[1].refLabel, 'harmonic 3');
  assert.strictEqual(t.refNote, 'vs nearest harmonic of the fundamental');
});

test('chime mode 3 sits about 134 cents sharp of the fifth harmonic', () => {
  const t = A.centTable('chime', { rootHz: 261.63 });
  near(t.rows[2].cents, 134.520, 0.01);
  assert.strictEqual(t.rows[2].refLabel, 'harmonic 5');
});

test('every chime mode after the first is measurably inharmonic', () => {
  // Squared modal ratios drift toward integers at high order: mode 8 lands
  // only about 7 cents under the 32nd harmonic, the closest approach of the
  // set. Every mode stays more than 5 cents off, still audible as metal.
  const t = A.centTable('chime', {});
  t.rows.slice(1).forEach((r) => assert.ok(Math.abs(r.cents) > 5, r.label));
});

test('chime mode 8 sits about 7 cents flat of the 32nd harmonic', () => {
  const t = A.centTable('chime', {});
  const row8 = t.rows[7];
  assert.strictEqual(row8.refLabel, 'harmonic 32');
  near(row8.cents, -6.94, 0.05);
});

test('reference frequencies match the stated reference', () => {
  const t = A.centTable('just', { rootHz: 440 });
  near(t.rows[1].refHz, 440 * Math.pow(2, 4 / 12), 1e-9);
  const ch = A.centTable('chime', { rootHz: 100 });
  near(ch.rows[1].refHz, 300, 1e-9);
});

test('the deviation is invariant under transposition', () => {
  [110, 261.63, 440, 880].forEach((root) => {
    near(A.centTable('just', { rootHz: root }).rows[1].cents, -13.6863, 0.001, String(root));
  });
});

test('the chord deviation reference uses the right semitone targets', () => {
  const t = A.centTable('just', { chord: 'minor', rootHz: 200 });
  assert.strictEqual(t.rows[1].refLabel, '12-TET 3 semitones');
  assert.strictEqual(t.rows[2].refLabel, '12-TET 7 semitones');
  assert.strictEqual(t.refNote, 'vs the 12-TET pitch of the same scale degree');
});

test('centTable validates preset, root and chord', () => {
  assert.throws(() => A.centTable('nope', {}), RangeError);
  assert.throws(() => A.centTable('just', { rootHz: 0 }), RangeError);
  assert.throws(() => A.centTable('just', { chord: 'aug' }), RangeError);
});

test('maxAbsCents reports the largest absolute row', () => {
  const just = A.centTable('just', {});
  near(A.maxAbsCents(just), 13.6863, 0.001);
  assert.strictEqual(A.maxAbsCents({ rows: [] }), 0);
  assert.strictEqual(A.maxAbsCents(null), 0);
});

/* ---------- analyzePreset and compareAll ---------- */

test('an analysis carries every reported metric', () => {
  const a = A.analyzePreset('just', {});
  ['presetId', 'label', 'kind', 'rootHz', 'chord', 'count', 'sampleRate', 'durationMs',
   'partials', 'kept', 'dropped', 'nyquist', 'centTable', 'maxAbsCents',
   'roughness', 'consonanceScore', 'centroidHz', 'rms', 'peak', 'crestDb',
   'headroomDb', 'clipped', 'refNote'].forEach((k) => assert.ok(k in a, k));
});

test('the comparator analyzes all five presets in order', () => {
  const all = A.compareAll({});
  assert.strictEqual(all.length, 5);
  assert.deepStrictEqual(all.map((a) => a.presetId), ['tet12', 'just', 'pyth', 'meantone', 'chime']);
});

test('analysis options propagate to the result', () => {
  const a = A.analyzePreset('just', { rootHz: 330, chord: 'minor', count: 4, durationMs: 500 });
  assert.strictEqual(a.rootHz, 330);
  assert.strictEqual(a.chord, 'minor');
  assert.strictEqual(a.count, 4);
  assert.strictEqual(a.durationMs, 500);
  assert.strictEqual(a.partials.length, 12);
});

test('the modal preset reports chord as major regardless of input', () => {
  const a = A.analyzePreset('chime', { chord: 'minor' });
  assert.strictEqual(a.chord, 'major');
  assert.strictEqual(a.kind, 'modal');
});

test('the chime centroid sits above its fundamental', () => {
  const a = A.analyzePreset('chime', {});
  assert.ok(a.centroidHz > a.rootHz);
});

test('every preset analyzes with sane invariants', () => {
  A.compareAll({}).forEach((a) => {
    assert.ok(a.roughness >= 0, a.presetId);
    assert.ok(a.consonanceScore > 0 && a.consonanceScore <= 100, a.presetId);
    assert.ok(a.crestDb >= 0, a.presetId);
    assert.strictEqual(a.clipped, 0, a.presetId);
    assert.ok(a.headroomDb > 0, a.presetId);
    assert.ok(a.kept + a.dropped === a.partials.filter((p) => p.a > 0).length, a.presetId);
  });
});

test('analyzePreset rejects a bad preset id', () => {
  assert.throws(() => A.analyzePreset('bogus', {}), RangeError);
});

/* ---------- SHA-256 ---------- */

test('SHA-256 of the empty string matches FIPS 180-4', () => {
  assert.strictEqual(A.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('SHA-256 of "abc" matches the published vector', () => {
  assert.strictEqual(A.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA-256 of the fox sentence matches', () => {
  assert.strictEqual(A.sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
});

test('SHA-256 handles a two block message', () => {
  assert.strictEqual(A.sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
});

test('SHA-256 digests UTF-8 bytes, not UTF-16 units', () => {
  assert.strictEqual(A.sha256Hex('café'), '850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e');
  assert.strictEqual(A.sha256Hex('€'), 'c4cc90ed3d26f12d4b08a75140970a7904035c31cbb4515a83f19b9003c00d1d');
});

test('SHA-256 agrees with node crypto across varied inputs', () => {
  const inputs = ['', 'a', 'abc', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64),
    'w'.repeat(65), 'boundary'.repeat(200), 'café', 'mixed ÷ signs', '日本語', 'emoji \u{1F600} inside'];
  inputs.forEach((s) => {
    assert.strictEqual(A.sha256Hex(s), refSha(s), 'mismatch on ' + JSON.stringify(s.slice(0, 24)));
  });
});

test('the digest is 64 lowercase hex characters', () => {
  assert.match(A.sha256Hex('anything'), /^[0-9a-f]{64}$/);
});

test('non string input is stringified before hashing', () => {
  assert.strictEqual(A.sha256Hex(123), A.sha256Hex('123'));
});

test('utf8Bytes encodes ASCII, two, three and four byte sequences', () => {
  assert.deepStrictEqual(A.utf8Bytes('a'), [97]);
  assert.strictEqual(A.utf8Bytes('é').length, 2);
  assert.strictEqual(A.utf8Bytes('€').length, 3);
  assert.strictEqual(A.utf8Bytes('\u{1F600}').length, 4);
  assert.deepStrictEqual(A.utf8Bytes('é'), [0xC3, 0xA9]);
});

test('lone surrogates encode as U+FFFD like TextEncoder and Buffer', () => {
  assert.deepStrictEqual(A.utf8Bytes('\uD800'), [0xEF, 0xBF, 0xBD]);
  assert.deepStrictEqual(A.utf8Bytes('\uDFFF'), [0xEF, 0xBF, 0xBD]);
  assert.strictEqual(A.sha256Hex('x\uD800y'), refSha('x\uD800y'));
});

/* ---------- canonical JSON and digests ---------- */

test('canonical JSON rejects deep and circular hostile structures', () => {
  let deep = 0;
  for (let i = 0; i < 300; i++) { deep = [deep]; }
  assert.throws(() => A.canonicalJson(deep), RangeError);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => A.canonicalJson(cyclic), TypeError);
});

test('patch verification rejects a deeply nested payload instead of overflowing', () => {
  const a = A.analyzePreset('tet12', {});
  const patch = A.buildPatch([a], {});
  let deep = 0;
  for (let i = 0; i < 300; i++) { deep = [deep]; }
  patch.payload.deep = deep;
  const out = A.verifyPatch(JSON.stringify(patch));
  assert.strictEqual(out.ok, false);
  assert.ok(out.errors.some((e) => e.includes('canonicalized')));
});

test('canonical JSON sorts keys recursively', () => {
  assert.strictEqual(A.canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
});

test('canonical JSON preserves array order', () => {
  assert.strictEqual(A.canonicalJson({ a: [3, 1, 2] }), '{"a":[3,1,2]}');
});

test('canonical JSON skips undefined object fields and nulls array slots', () => {
  assert.strictEqual(A.canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.strictEqual(A.canonicalJson([undefined, 1]), '[null,1]');
});

test('the digest is order proof across constructions', () => {
  const a = A.digestPayload({ x: 1, y: { p: 2, q: 3 } });
  const b = A.digestPayload({ y: { q: 3, p: 2 }, x: 1 });
  assert.strictEqual(a, b);
});

test('the digest matches a plain sha256 over canonical json', () => {
  const payload = { b: [1, 2], a: 'x' };
  assert.strictEqual(A.digestPayload(payload), refSha(A.canonicalJson(payload)));
});

/* ---------- patch export and verification ---------- */

test('a built patch carries format, version, notice, payload and sha256', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  assert.strictEqual(p.format, 'chimeflow-acoustics-patch');
  assert.strictEqual(p.version, 1);
  assert.match(p.notice, /[Uu]nkeyed/);
  assert.ok(p.payload && typeof p.payload === 'object');
  assert.match(p.sha256, /^[0-9a-f]{64}$/);
});

test('the payload holds options, five preset summaries and cent tables', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  assert.strictEqual(p.payload.presets.length, 5);
  assert.strictEqual(p.payload.centTables.length, 5);
  assert.strictEqual(p.payload.options.rootHz, A.DEFAULT_ROOT_HZ);
});

test('building twice gives the identical digest', () => {
  const a = A.buildPatch(A.compareAll({}), {});
  const b = A.buildPatch(A.compareAll({}), {});
  assert.strictEqual(a.sha256, b.sha256);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
});

test('a valid patch verifies', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  const v = A.verifyPatch(JSON.stringify(p));
  assert.ok(v.ok, v.errors.join('; '));
  assert.strictEqual(v.recomputed, p.sha256);
});

test('a patch still verifies with keys in a different order', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  const reordered = JSON.stringify({ sha256: p.sha256, version: 1, payload: p.payload, notice: p.notice, format: p.format });
  assert.ok(A.verifyPatch(reordered).ok);
});

test('an edited metric fails verification', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  p.payload.presets[0].roughness = 9.99;
  const v = A.verifyPatch(JSON.stringify(p));
  assert.strictEqual(v.ok, false);
  assert.match(v.errors.join(' '), /digest mismatch/);
  assert.notStrictEqual(v.recomputed, p.sha256);
});

test('a swapped digest fails verification', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  p.sha256 = p.sha256.split('').reverse().join('');
  const v = A.verifyPatch(JSON.stringify(p));
  assert.strictEqual(v.ok, false);
});

test('malformed pastes report errors instead of throwing', () => {
  ['', 'not json', '[1,2]', '"str"', '42', 'null', '{"format":"x"}'].forEach((bad) => {
    const v = A.verifyPatch(bad);
    assert.strictEqual(v.ok, false, JSON.stringify(bad));
    assert.ok(v.errors.length > 0);
  });
});

test('a patch with the wrong format name is flagged', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  p.format = 'something-else';
  const v = A.verifyPatch(JSON.stringify(p));
  assert.strictEqual(v.ok, false);
  assert.match(v.errors.join(' '), /format/);
});

test('an array payload is flagged even with a matching digest', () => {
  const obj = { format: 'chimeflow-acoustics-patch', payload: [1, 2, 3] };
  obj.sha256 = A.digestPayload(obj.payload);
  const v = A.verifyPatch(JSON.stringify(obj));
  assert.strictEqual(v.ok, false);
  assert.match(v.errors.join(' '), /payload/);
});

test('a patch missing its payload or digest is flagged', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  delete p.payload;
  const v = A.verifyPatch(JSON.stringify(p));
  assert.strictEqual(v.ok, false);
  const q = A.buildPatch(A.compareAll({}), {});
  delete q.sha256;
  const v2 = A.verifyPatch(JSON.stringify(q));
  assert.strictEqual(v2.ok, false);
});

test('an uppercase or truncated sha256 field is rejected', () => {
  const p = A.buildPatch(A.compareAll({}), {});
  p.sha256 = p.sha256.toUpperCase();
  assert.strictEqual(A.verifyPatch(JSON.stringify(p)).ok, false);
  p.sha256 = p.sha256.slice(0, 40);
  assert.strictEqual(A.verifyPatch(JSON.stringify(p)).ok, false);
});

test('summary rows inside the payload mirror the analyses', () => {
  const all = A.compareAll({});
  const p = A.buildPatch(all, {});
  p.payload.presets.forEach((row, i) => {
    assert.strictEqual(row.preset, all[i].presetId);
    assert.strictEqual(row.roughness, all[i].roughness);
    assert.strictEqual(row.centroidHz, all[i].centroidHz);
    assert.strictEqual(row.clipped, 0);
  });
});

/* ---------- CSV ---------- */

test('a plain cell passes through unchanged', () => {
  assert.strictEqual(A.csvCell('hello'), 'hello');
  assert.strictEqual(A.csvCell(42), '42');
  assert.strictEqual(A.csvCell(null), '');
});

test('commas, quotes and line breaks force quoting', () => {
  assert.strictEqual(A.csvCell('a,b'), '"a,b"');
  assert.strictEqual(A.csvCell('say "hi"'), '"say ""hi"""');
  assert.strictEqual(A.csvCell('line\nbreak'), '"line\nbreak"');
});

test('formula leads get a single apostrophe, numbers stay numeric', () => {
  assert.strictEqual(A.csvCell('=1+1'), "'=1+1");
  assert.strictEqual(A.csvCell('+cmd'), "'+cmd");
  assert.strictEqual(A.csvCell('-2+3+cmd'), "'-2+3+cmd");
  assert.strictEqual(A.csvCell('@lookup'), "'@lookup");
  assert.strictEqual(A.csvCell('-13.69'), '-13.69');
  assert.strictEqual(A.csvCell(-13.69), '-13.69');
});

test('whitespace padded and whitespace only cells are not treated as numbers', () => {
  assert.strictEqual(A.csvCell('\t'), "'\t");
  assert.strictEqual(A.csvCell(' 12 '), "' 12 ");
  assert.strictEqual(A.csvCell(' '), "' ");
});

test('a dangerous cell that also needs quoting is both escaped and wrapped', () => {
  assert.strictEqual(A.csvCell('=a,"b"'), '"\'=a,""b"""');
});

test('toCsv joins rows with CRLF and ends with one', () => {
  const csv = A.toCsv([['a', 'b'], ['1', '2']]);
  assert.strictEqual(csv, 'a,b\r\n1,2\r\n');
});

test('summaryCsv carries the header and one row per preset', () => {
  const csv = A.summaryCsv(A.compareAll({}));
  const lines = csv.trim().split('\r\n');
  assert.strictEqual(lines[0], 'preset,label,roughness,consonance_score,centroid_hz,rms,peak,crest_db,headroom_db,clipped,max_abs_cents,partials_kept,partials_dropped');
  assert.strictEqual(lines.length, 6);
  assert.match(lines[2], /^just,"Just intonation, 5 limit",/);
});

test('centTableCsv rows mirror the deviation table', () => {
  const a = A.analyzePreset('just', {});
  const lines = A.centTableCsv(a).trim().split('\r\n');
  assert.strictEqual(lines[0], 'preset,tone,hz,reference,reference_hz,cents');
  assert.strictEqual(lines.length, 4);
  assert.match(lines[2], /Third/);
  assert.match(lines[2], /-13.69/);
});

/* ---------- markdown brief ---------- */

test('the brief names every preset and carries the digest', () => {
  const all = A.compareAll({});
  const md = A.briefMarkdown(all, {});
  A.PRESETS.forEach((p) => assert.ok(md.includes(p.label), p.id));
  assert.ok(md.includes(A.buildPatch(all, {}).sha256));
});

test('the brief is honest about the digest and the model', () => {
  const md = A.briefMarkdown(A.compareAll({}), {});
  assert.match(md, /[Uu]nkeyed SHA-256/);
  assert.match(md, /not a signature/);
  assert.match(md, /not a perceptual guarantee/);
  assert.match(md, /# ChimeFlow acoustics brief/);
});

/* ---------- bookmarks ---------- */

test('a bookmark encodes all four comparator fields', () => {
  assert.strictEqual(A.encodeBookmark({ preset: 'just', rootHz: 440, count: 6, chord: 'minor' }), '#cf=p=just&r=440&h=6&c=minor');
});

test('a bookmark round trips the comparator state', () => {
  const state = { preset: 'meantone', rootHz: 220.5, count: 8, chord: 'minor' };
  const p = A.parseBookmark(A.encodeBookmark(state));
  assert.ok(p.ok, p.errors.join('; '));
  assert.deepStrictEqual(p.state, state);
});

test('parse accepts the hash with or without the leading mark', () => {
  assert.ok(A.parseBookmark('#cf=p=just&r=440&h=6&c=major').ok);
  assert.ok(A.parseBookmark('cf=p=just&r=440&h=6&c=major').ok);
});

test('a non acoustics hash is not a bookmark', () => {
  assert.strictEqual(A.parseBookmark('#bench').ok, false);
  assert.strictEqual(A.parseBookmark('').ok, false);
  assert.strictEqual(A.parseBookmark(null).ok, false);
});

test('unknown, repeated and missing keys are rejected', () => {
  assert.strictEqual(A.parseBookmark('#cf=p=just&r=440&h=6&c=major&x=1').ok, false);
  assert.strictEqual(A.parseBookmark('#cf=p=just&r=440&h=6&c=major&p=pyth').ok, false);
  assert.strictEqual(A.parseBookmark('#cf=p=just&r=440&h=6').ok, false);
});

test('an unknown preset id is rejected', () => {
  const v = A.parseBookmark('#cf=p=xyz&r=440&h=6&c=major');
  assert.strictEqual(v.ok, false);
  assert.match(v.errors.join(' '), /preset/);
});

test('root frequency bounds are enforced', () => {
  ['39', '4001', 'abc', '0', '-5'].forEach((r) => {
    assert.strictEqual(A.parseBookmark('#cf=p=just&r=' + r + '&h=6&c=major').ok, false, r);
  });
  assert.ok(A.parseBookmark('#cf=p=just&r=40&h=6&c=major').ok);
  assert.ok(A.parseBookmark('#cf=p=just&r=4000&h=6&c=major').ok);
});

test('the partial count must be an integer 1 to 8', () => {
  ['0', '9', '2.5', 'x', ''].forEach((h) => {
    assert.strictEqual(A.parseBookmark('#cf=p=just&r=440&h=' + h + '&c=major').ok, false, h);
  });
  assert.ok(A.parseBookmark('#cf=p=just&r=440&h=1&c=major').ok);
  assert.ok(A.parseBookmark('#cf=p=just&r=440&h=8&c=major').ok);
});

test('hex and trailing dot smuggles do not pass as numbers', () => {
  ['#cf=p=just&r=0x440&h=6&c=major', '#cf=p=just&r=440.&h=6&c=major',
   '#cf=p=just&r=440&h=0x6&c=major', '#cf=p=just&r=440&h=6e0&c=major'].forEach((bad) => {
    assert.strictEqual(A.parseBookmark(bad).ok, false, bad);
  });
});

test('the chord must be major or minor', () => {
  assert.strictEqual(A.parseBookmark('#cf=p=just&r=440&h=6&c=dim').ok, false);
  ['major', 'minor'].forEach((c) => {
    assert.ok(A.parseBookmark('#cf=p=just&r=440&h=6&c=' + c).ok, c);
  });
});

test('encoded characters inside values do not smuggle keys', () => {
  const bad = A.parseBookmark('#cf=p=just%26h%3D9&r=440&h=6&c=major');
  assert.strictEqual(bad.ok, false);
});

test('malformed percent encoding is rejected, not crashed on', () => {
  const v = A.parseBookmark('#cf=p=%E0%A4%A&r=440&h=6&c=major');
  assert.strictEqual(v.ok, false);
  assert.ok(v.errors.length > 0);
});

/* ---------- runSelfTests ---------- */

test('every in page self test passes', () => {
  const res = A.runSelfTests();
  assert.strictEqual(res.passed, res.total, JSON.stringify(res.rows.filter((r) => !r.ok)));
});

test('the self test runner covers at least 24 named checks', () => {
  const res = A.runSelfTests();
  assert.ok(res.total >= 24, 'only ' + res.total);
  res.rows.forEach((r) => {
    assert.ok(r.name.length > 10, r.name);
    assert.strictEqual(typeof r.ok, 'boolean');
    assert.ok(r.detail.length > 0);
  });
});

test('the self test runner is deterministic', () => {
  const a = A.runSelfTests();
  const b = A.runSelfTests();
  assert.deepStrictEqual(a, b);
});
