'use strict';
/*
 * ChimeFlow acoustics lab. Pure, deterministic, dependency free.
 *
 * The keypad and the signal lab model one tone pair at a time. This module
 * models whole spectra: five tuning and material presets are expanded into
 * partials, then compared on cent deviation, Plomp and Levelt sensory
 * roughness, spectral centroid, crest factor and clipping headroom. It also
 * holds the checksummed patch export (a pure FIPS 180-4 SHA-256 in about
 * eighty lines), the strict #cf= bookmark codec, and the self test runner
 * that the page executes in place.
 *
 * It loads in the browser as window.ChimeFlowAcoustics and in Node through
 * require(). Every constant is a planning value, and the perceptual numbers
 * are model outputs, not measurements of human hearing.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChimeFlowAcoustics = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  /* Middle C. The signal lab works at the 8 kHz telephony rate because a
   * carrier would band-limit it anyway. The acoustics bench is not on a
   * phone call, so it synthesizes at 16 kHz and honestly counts every
   * partial that would alias instead of silently folding it down. */
  var DEFAULT_ROOT_HZ = 261.63;
  var DEFAULT_SAMPLE_RATE = 16000;
  var DEFAULT_DURATION_MS = 1200;
  var DEFAULT_COUNT = 6;
  var PEAK_TARGET = 0.8913; /* -1 dBFS worst case */
  var MAX_COUNT = 8;

  /*
   * Chord semitone targets, used as the 12-TET reference in the deviation
   * tables. Root is 0, the third is 4 in major and 3 in minor, the fifth 7.
   */
  var SEMITONES = { major: [0, 4, 7], minor: [0, 3, 7] };
  var TONE_NAMES = ['Root', 'Third', 'Fifth'];
  var CHORDS = ['major', 'minor'];

  /*
   * Free-free bar modal constants. cosh(m) cos(m) = 1 for a uniform
   * Euler-Bernoulli bar; mode frequencies scale with m squared, so the
   * second mode rings at about 2.76 times the first, not the 2.0 a harmonic
   * series would predict. That is why a struck bar sounds like a chime and
   * not like a flute.
   */
  var BAR_MODES = [4.7300, 7.8532, 10.9956, 14.1372, 17.2788, 20.4204, 23.5619, 26.7035];

  var PRESETS = [
    {
      id: 'tet12', label: '12-TET equal temperament', kind: 'chord',
      blurb: 'Every semitone is exactly 100 cents. It is the reference the deviation column measures against, so its own row reads 0.00 throughout.',
      chords: {
        major: [1, Math.pow(2, 4 / 12), Math.pow(2, 7 / 12)],
        minor: [1, Math.pow(2, 3 / 12), Math.pow(2, 7 / 12)]
      }
    },
    {
      id: 'just', label: 'Just intonation, 5 limit', kind: 'chord',
      blurb: 'Small integer ratios. The 5:4 major third sits 13.7 cents flat of equal temperament and the 3:2 fifth 2 cents sharp, which is why the triad reads smoothest in this model.',
      chords: { major: [1, 5 / 4, 3 / 2], minor: [1, 6 / 5, 3 / 2] }
    },
    {
      id: 'pyth', label: 'Pythagorean tuning', kind: 'chord',
      blurb: 'Stacked pure fifths. The ditonic third 81:64 lands 7.8 cents sharp of equal temperament and 21.5 cents sharp of the pure 5:4.',
      chords: { major: [1, 81 / 64, 3 / 2], minor: [1, 32 / 27, 3 / 2] }
    },
    {
      id: 'meantone', label: 'Quarter-comma meantone', kind: 'chord',
      blurb: 'Each fifth is narrowed by a quarter of the syntonic comma so the major third stays pure at 5:4. The fifth lands 3.4 cents flat of equal.',
      chords: {
        major: [1, 5 / 4, Math.pow(5, 0.25)],
        minor: [1, 4 / Math.pow(5, 0.75), Math.pow(5, 0.25)]
      }
    },
    {
      id: 'chime', label: 'Struck bar, free-free modes', kind: 'modal',
      blurb: 'A free bar rings in flexural modes, not harmonics. Ratios follow the squared modal constants of the Euler-Bernoulli bar: about 1, 2.76, 5.40, 8.93. The deviation column measures each mode against its nearest harmonic.',
      modes: BAR_MODES, rolloff: 0.55, tauBaseSeconds: 2.0, decayExponent: 1.0
    }
  ];

  function getPreset(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === id) { return PRESETS[i]; }
    }
    return null;
  }

  function isChordId(chord) { return CHORDS.indexOf(chord) !== -1; }

  /* ---------- cents ---------- */

  function centsBetween(fA, fB) {
    if (!Number.isFinite(fA) || !Number.isFinite(fB) || fA <= 0 || fB <= 0) {
      throw new RangeError('cents needs two positive frequencies');
    }
    return 1200 * Math.log2(fA / fB);
  }

  function ratioToCents(r) {
    if (!Number.isFinite(r) || r <= 0) { throw new RangeError('ratio must be positive'); }
    return 1200 * Math.log2(r);
  }

  /* ---------- partials ---------- */

  /*
   * Expand a preset into individual sinusoids. A tuning preset renders each
   * chord tone as a harmonic series with amplitude 1/h, sustained like an
   * organ. The chime renders the first `count` flexural modes with an
   * amplitude rolloff and a per mode exponential decay, higher modes dying
   * sooner, which is what a struck piece of metal actually does.
   */
  function partialsFor(presetId, opts) {
    var o = opts || {};
    var preset = getPreset(presetId);
    if (!preset) { throw new RangeError('unknown preset ' + presetId); }
    var rootHz = o.rootHz === undefined ? DEFAULT_ROOT_HZ : o.rootHz;
    var count = o.count === undefined ? DEFAULT_COUNT : o.count;
    var chord = o.chord === undefined ? 'major' : o.chord;
    if (!Number.isFinite(rootHz) || rootHz <= 0) { throw new RangeError('rootHz must be positive'); }
    if (!Number.isFinite(count) || count < 1 || count > MAX_COUNT || count !== Math.floor(count)) {
      throw new RangeError('count must be an integer 1 to ' + MAX_COUNT);
    }
    if (preset.kind === 'modal') {
      var partials = [];
      var m0 = preset.modes[0];
      for (var i = 0; i < count; i++) {
        var ratio = Math.pow(preset.modes[i] / m0, 2);
        partials.push({
          f: rootHz * ratio, a: Math.pow(preset.rolloff, i),
          tau: preset.tauBaseSeconds / Math.pow(ratio, preset.decayExponent),
          ratio: ratio, group: 0,
          label: 'Mode ' + (i + 1)
        });
      }
      return partials;
    }
    if (!isChordId(chord)) { throw new RangeError('chord must be major or minor'); }
    var ratios = preset.chords[chord];
    var out = [];
    ratios.forEach(function (ratio, tone) {
      for (var h = 1; h <= count; h++) {
        out.push({
          f: rootHz * ratio * h, a: 1 / h, tau: Infinity,
          ratio: ratio * h, group: tone,
          label: TONE_NAMES[tone] + ' h' + h
        });
      }
    });
    return out;
  }

  /* ---------- spectral measures ---------- */

  function spectralCentroid(partials) {
    var num = 0;
    var den = 0;
    (partials || []).forEach(function (p) {
      if (!p || !Number.isFinite(p.f) || p.f <= 0 || !Number.isFinite(p.a) || p.a <= 0) { return; }
      num += p.f * p.a;
      den += p.a;
    });
    return den > 0 ? num / den : 0;
  }

  /*
   * Plomp and Levelt sensory roughness in the Sethares parameterization.
   * Two partials inside the same critical band beat; the curve peaks when
   * their spacing is about a quarter of the band width. Unisons contribute
   * zero, which is correct: a unison does not beat.
   */
  function pairRoughness(f1, a1, f2, a2) {
    if (!Number.isFinite(f1) || f1 <= 0 || !Number.isFinite(f2) || f2 <= 0 ||
        !Number.isFinite(a1) || a1 < 0 || !Number.isFinite(a2) || a2 < 0) {
      throw new RangeError('roughness needs positive finite frequencies and non negative finite amplitudes');
    }
    var fmin = Math.min(f1, f2);
    var df = Math.abs(f2 - f1);
    var s = 0.24 / (0.0207 * fmin + 18.96);
    var x = s * df;
    return a1 * a2 * (Math.exp(-3.5 * x) - Math.exp(-5.75 * x));
  }

  function roughness(partials) {
    var total = 0;
    var list = partials || [];
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        total += pairRoughness(list[i].f, list[i].a, list[j].f, list[j].a);
      }
    }
    return total;
  }

  /*
   * A convenience score, 0 to 100, derived from summed pair roughness. It is
   * a property of this model, not a perceptual guarantee.
   */
  function consonanceScore(r) {
    if (!Number.isFinite(r) || r < 0) { throw new RangeError('roughness must be non negative'); }
    return Math.round(10000 / (1 + r)) / 100;
  }

  /* ---------- synthesis ---------- */

  /*
   * Render the partials as a Float32Array. Every partial starts at phase 0,
   * so the reported crest factor is the conservative worst case for this
   * spectrum. Partials at or above Nyquist are not synthesized; they are
   * counted in `dropped` so the fold is never silent. The whole sum is then
   * scaled so the theoretical peak cannot exceed PEAK_TARGET, which is why
   * the clipped sample count is a real invariant and not a wish.
   */
  function synthesize(partials, opts) {
    var o = opts || {};
    var sampleRate = o.sampleRate === undefined ? DEFAULT_SAMPLE_RATE : o.sampleRate;
    var durationMs = o.durationMs === undefined ? DEFAULT_DURATION_MS : o.durationMs;
    var peakTarget = o.peakTarget === undefined ? PEAK_TARGET : o.peakTarget;
    if (!Number.isFinite(sampleRate) || sampleRate <= 0 ||
        !Number.isFinite(durationMs) || durationMs <= 0 ||
        !Number.isFinite(peakTarget) || peakTarget <= 0 || peakTarget > 1) {
      throw new RangeError('invalid synthesis parameters');
    }
    var list = partials || [];
    var nyquist = sampleRate / 2;
    var kept = [];
    var dropped = 0;
    list.forEach(function (p) {
      if (!p || !Number.isFinite(p.f) || p.f <= 0 || !Number.isFinite(p.a) || p.a < 0 ||
          !(p.tau === undefined || p.tau === Infinity || (Number.isFinite(p.tau) && p.tau > 0))) {
        throw new RangeError('invalid partial');
      }
      if (p.a === 0) { return; }
      if (p.f >= nyquist) { dropped += 1; return; }
      kept.push(p);
    });
    var n = Math.floor(sampleRate * durationMs / 1000);
    var samples = new Float32Array(n);
    var ampSum = 0;
    kept.forEach(function (p) { ampSum += p.a; });
    var scale = ampSum > 0 ? peakTarget / ampSum : 0;
    var twoPi = Math.PI * 2;
    for (var i = 0; i < n; i++) {
      var t = i / sampleRate;
      var v = 0;
      for (var k = 0; k < kept.length; k++) {
        var p = kept[k];
        var env = p.tau === Infinity || p.tau === undefined ? 1 : Math.exp(-t / p.tau);
        v += p.a * env * Math.sin(twoPi * p.f * t);
      }
      samples[i] = v * scale;
    }
    var stats = frameStats(samples);
    return {
      samples: samples, sampleRate: sampleRate, durationMs: durationMs,
      rms: stats.rms, peak: stats.peak, crestDb: stats.crestDb,
      headroomDb: stats.headroomDb, clipped: stats.clipped,
      kept: kept.length, dropped: dropped, nyquist: nyquist, scale: scale
    };
  }

  function frameStats(samples) {
    var n = samples ? samples.length : 0;
    if (!n) { return { rms: 0, peak: 0, crestDb: 0, headroomDb: null, clipped: 0 }; }
    var sum = 0;
    var peak = 0;
    var clipped = 0;
    for (var i = 0; i < n; i++) {
      var v = Math.abs(samples[i]);
      sum += samples[i] * samples[i];
      if (v > peak) { peak = v; }
      if (v > 1.0000001) { clipped += 1; }
    }
    var rms = Math.sqrt(sum / n);
    return {
      rms: rms, peak: peak,
      crestDb: rms > 0 ? 20 * Math.log10(peak / rms) : 0,
      headroomDb: peak > 0 ? -20 * Math.log10(peak) : null,
      clipped: clipped
    };
  }

  /* ---------- envelopes ---------- */

  /*
   * Total amplitude of the spectrum at time t, normalized to 1 at t = 0.
   * Sustained presets stay flat; the struck bar decays mode by mode, so the
   * sum is a real multi exponential curve rather than a single time
   * constant.
   */
  function envelopeAt(partials, t) {
    var list = partials || [];
    if (!Number.isFinite(t) || t < 0) { t = 0; }
    var total = 0;
    var base = 0;
    list.forEach(function (p) {
      if (!p || !(p.a > 0)) { return; }
      var env = p.tau === Infinity || p.tau === undefined ? 1 : Math.exp(-t / p.tau);
      total += p.a * env;
      base += p.a;
    });
    return base > 0 ? total / base : 0;
  }

  function envelopeSeries(partials, points, tMax) {
    var n = Math.max(2, points || 96);
    var max = tMax === undefined ? 2.5 : tMax;
    var out = [];
    for (var i = 0; i < n; i++) {
      var t = (i / (n - 1)) * max;
      out.push({ t: t, a: envelopeAt(partials, t) });
    }
    return out;
  }

  /* ---------- deviation tables ---------- */

  /*
   * For a tuning preset each tone is measured against the equal tempered
   * pitch of the same scale degree, so 12-TET reads exactly 0.00. For the
   * chime each mode is measured against its nearest harmonic of the
   * fundamental, which is the inharmonicity a listener hears as metal.
   */
  function centTable(presetId, opts) {
    var o = opts || {};
    var preset = getPreset(presetId);
    if (!preset) { throw new RangeError('unknown preset ' + presetId); }
    var rootHz = o.rootHz === undefined ? DEFAULT_ROOT_HZ : o.rootHz;
    var chord = o.chord === undefined ? 'major' : o.chord;
    if (!Number.isFinite(rootHz) || rootHz <= 0) { throw new RangeError('rootHz must be positive'); }
    var rows = [];
    if (preset.kind === 'modal') {
      var count = o.count === undefined ? preset.modes.length : o.count;
      if (!Number.isFinite(count) || count < 1 || count > preset.modes.length || count !== Math.floor(count)) {
        throw new RangeError('count must be an integer 1 to ' + preset.modes.length);
      }
      var m0 = preset.modes[0];
      for (var i = 0; i < count; i++) {
        var ratio = Math.pow(preset.modes[i] / m0, 2);
        var n = Math.max(1, Math.round(ratio));
        rows.push({
          label: 'Mode ' + (i + 1), hz: rootHz * ratio, ratio: ratio,
          refHz: rootHz * n, refLabel: 'harmonic ' + n,
          cents: centsBetween(ratio, n)
        });
      }
      return { refNote: 'vs nearest harmonic of the fundamental', rows: rows };
    }
    if (!isChordId(chord)) { throw new RangeError('chord must be major or minor'); }
    var ratios = preset.chords[chord];
    var semis = SEMITONES[chord];
    ratios.forEach(function (r, i) {
      var refHz = rootHz * Math.pow(2, semis[i] / 12);
      rows.push({
        label: TONE_NAMES[i], hz: rootHz * r, ratio: r,
        refHz: refHz, refLabel: '12-TET ' + semis[i] + ' semitones',
        cents: centsBetween(rootHz * r, refHz)
      });
    });
    return { refNote: 'vs the 12-TET pitch of the same scale degree', rows: rows };
  }

  function maxAbsCents(table) {
    var m = 0;
    (table && table.rows ? table.rows : []).forEach(function (r) {
      if (Math.abs(r.cents) > m) { m = Math.abs(r.cents); }
    });
    return m;
  }

  /* ---------- the comparator ---------- */

  function analyzePreset(presetId, opts) {
    var o = opts || {};
    var preset = getPreset(presetId);
    if (!preset) { throw new RangeError('unknown preset ' + presetId); }
    var chord = preset.kind === 'modal' ? 'major' : (o.chord === undefined ? 'major' : o.chord);
    var partials = partialsFor(presetId, { rootHz: o.rootHz, chord: chord, count: o.count });
    var synth = synthesize(partials, { sampleRate: o.sampleRate, durationMs: o.durationMs });
    var table = centTable(presetId, { rootHz: o.rootHz, chord: chord, count: o.count });
    var rough = roughness(partials);
    return {
      presetId: preset.id, label: preset.label, kind: preset.kind, blurb: preset.blurb,
      rootHz: o.rootHz === undefined ? DEFAULT_ROOT_HZ : o.rootHz,
      chord: chord, count: o.count === undefined ? DEFAULT_COUNT : o.count,
      sampleRate: synth.sampleRate, durationMs: synth.durationMs,
      partials: partials, kept: synth.kept, dropped: synth.dropped, nyquist: synth.nyquist,
      centTable: table, maxAbsCents: round3(maxAbsCents(table)),
      roughness: round4(rough), consonanceScore: consonanceScore(rough),
      centroidHz: round2(spectralCentroid(partials)),
      rms: round6(synth.rms), peak: round6(synth.peak),
      crestDb: round3(synth.crestDb), headroomDb: synth.headroomDb === null ? null : round3(synth.headroomDb),
      clipped: synth.clipped,
      refNote: table.refNote
    };
  }

  function compareAll(opts) {
    return PRESETS.map(function (p) { return analyzePreset(p.id, opts); });
  }

  function round2(n) { return Math.round(n * 100) / 100; }
  function round3(n) { return Math.round(n * 1000) / 1000; }
  function round4(n) { return Math.round(n * 10000) / 10000; }
  function round6(n) { return Math.round(n * 1e6) / 1e6; }

  /* ---------- SHA-256, FIPS 180-4, pure JS ---------- */

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) { out.push(c); }
      else if (c < 0x800) { out.push(0xC0 | (c >> 6), 0x80 | (c & 63)); }
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length &&
               str.charCodeAt(i + 1) >= 0xDC00 && str.charCodeAt(i + 1) <= 0xDFFF) {
        var cp = 0x10000 + ((c - 0xD800) << 10) + (str.charCodeAt(i + 1) - 0xDC00);
        i += 1;
        out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else if (c >= 0xD800 && c <= 0xDFFF) {
        /* Lone surrogate: encode U+FFFD, matching TextEncoder and Buffer. */
        out.push(0xEF, 0xBF, 0xBD);
      } else { out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
    }
    return out;
  }

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256Hex(input) {
    var bytes = utf8Bytes(String(input));
    var bitLen = bytes.length * 8;
    var hi = Math.floor(bitLen / 4294967296);
    var lo = bitLen >>> 0;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) { bytes.push(0); }
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
               (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);

    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (var i = 0; i < 16; i++) {
        var j = off + i * 4;
        w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    var hex = '';
    h.forEach(function (word) {
      var s = word.toString(16);
      while (s.length < 8) { s = '0' + s; }
      hex += s;
    });
    return hex;
  }

  /*
   * Canonical JSON: object keys sorted recursively so the digest does not
   * depend on how the payload object was assembled. The patch verifies on a
   * different machine only because both sides canonicalize first.
   */
  var MAX_JSON_DEPTH = 128;

  function assertJsonSafe(value) {
    var stack = [{ value: value, depth: 0 }];
    var active = [];
    while (stack.length) {
      var frame = stack.pop();
      var x = frame.value;
      if (x === null || typeof x !== 'object') { continue; }
      if (frame.exit) { active.pop(); continue; }
      if (active.indexOf(x) !== -1) { throw new TypeError('canonical JSON cannot serialize a circular structure'); }
      if (frame.depth >= MAX_JSON_DEPTH) { throw new RangeError('canonical JSON input is nested too deeply'); }
      active.push(x);
      stack.push({ value: x, exit: true });
      var values = Array.isArray(x) ? x : Object.keys(x).map(function (k) { return x[k]; });
      values.forEach(function (child) { stack.push({ value: child, depth: frame.depth + 1 }); });
    }
  }

  function canonicalJson(value) {
    assertJsonSafe(value);
    return canonicalJsonUnsafe(value);
  }

  function canonicalJsonUnsafe(value) {
    if (value === undefined) { return undefined; }
    if (value === null || typeof value !== 'object') { return JSON.stringify(value); }
    if (Array.isArray(value)) {
      return '[' + value.map(function (v) {
        var s = canonicalJsonUnsafe(v);
        return s === undefined ? 'null' : s;
      }).join(',') + ']';
    }
    var keys = Object.keys(value).sort();
    var parts = [];
    keys.forEach(function (k) {
      var s = canonicalJsonUnsafe(value[k]);
      if (s !== undefined) { parts.push(JSON.stringify(k) + ':' + s); }
    });
    return '{' + parts.join(',') + '}';
  }

  function digestPayload(payload) {
    return sha256Hex(canonicalJson(payload));
  }

  /* ---------- patch export and verification ---------- */

  var PATCH_FORMAT = 'chimeflow-acoustics-patch';
  var PATCH_NOTICE = 'Unkeyed SHA-256 tamper detection digest over the canonical JSON payload. It catches edits and bit flips. It is not a signature and proves no authorship.';

  function summaryRow(a) {
    return {
      preset: a.presetId, label: a.label, kind: a.kind, chord: a.chord,
      roughness: a.roughness, consonanceScore: a.consonanceScore,
      centroidHz: a.centroidHz, rms: a.rms, peak: a.peak,
      crestDb: a.crestDb, headroomDb: a.headroomDb, clipped: a.clipped,
      maxAbsCents: a.maxAbsCents, kept: a.kept, dropped: a.dropped
    };
  }

  function buildPatch(analyses, opts) {
    var o = opts || {};
    var list = Array.isArray(analyses) ? analyses : [analyses];
    var payload = {
      tool: 'ChimeFlow acoustics lab',
      options: {
        rootHz: o.rootHz === undefined ? DEFAULT_ROOT_HZ : o.rootHz,
        chord: o.chord || 'major',
        count: o.count === undefined ? DEFAULT_COUNT : o.count,
        sampleRate: o.sampleRate === undefined ? DEFAULT_SAMPLE_RATE : o.sampleRate,
        durationMs: o.durationMs === undefined ? DEFAULT_DURATION_MS : o.durationMs
      },
      presets: list.map(summaryRow),
      centTables: list.map(function (a) {
        return {
          preset: a.presetId, refNote: a.refNote,
          rows: a.centTable.rows.map(function (r) {
            return { label: r.label, hz: round2(r.hz), refLabel: r.refLabel, refHz: round2(r.refHz), cents: round2(r.cents) };
          })
        };
      })
    };
    return {
      format: PATCH_FORMAT, version: 1,
      notice: PATCH_NOTICE,
      payload: payload,
      sha256: digestPayload(payload)
    };
  }

  /*
   * Verify an exported patch. Checks structure first so a malformed paste
   * reports what is wrong rather than throwing, then recomputes the digest
   * over the canonical payload and compares.
   */
  function verifyPatch(text) {
    var errors = [];
    var obj = null;
    try { obj = JSON.parse(String(text)); }
    catch (e) { return { ok: false, errors: ['the paste is not valid JSON'], sha256: null, recomputed: null }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, errors: ['the patch is not a JSON object'], sha256: null, recomputed: null };
    }
    if (obj.format !== PATCH_FORMAT) { errors.push('format is not ' + PATCH_FORMAT); }
    if (!obj.payload || typeof obj.payload !== 'object' || Array.isArray(obj.payload)) { errors.push('payload is missing or not an object'); }
    if (typeof obj.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(obj.sha256)) {
      errors.push('sha256 is missing or not 64 lowercase hex characters');
    }
    if (errors.length) { return { ok: false, errors: errors, sha256: obj.sha256 || null, recomputed: null }; }
    var recomputed;
    try { recomputed = digestPayload(obj.payload); }
    catch (e) { return { ok: false, errors: ['payload cannot be canonicalized safely'], sha256: obj.sha256, recomputed: null }; }
    if (recomputed !== obj.sha256) {
      return { ok: false, errors: ['digest mismatch: the payload was edited or corrupted after export'], sha256: obj.sha256, recomputed: recomputed };
    }
    return { ok: true, errors: [], sha256: obj.sha256, recomputed: recomputed };
  }

  /* ---------- CSV ---------- */

  /*
   * One CSV cell. Quotes are doubled, cells containing a comma, quote or
   * line break are wrapped, and a non numeric cell starting with = + - @
   * tab return space or an apostrophe gets a leading apostrophe so a
   * spreadsheet cannot run it as a formula. A plain negative number like
   * -13.69 is a number, not a payload, so it stays unescaped. That is the
   * spreadsheet injection guard, labelled as one.
   */
  function csvCell(value) {
    var s = String(value == null ? '' : value);
    var lead = (/^[\s\p{Cf}\p{Cc}]*/u.exec(s) || [''])[0];
    var first = s.charAt(lead.length);
    var numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.slice(lead.length));
    if (lead.length > 0 || (first !== '' && '=+-@'.indexOf(first) !== -1 && !(first === '-' && numeric))) { s = "'" + s; }
    if (/[",\r\n]/.test(s)) { s = '"' + s.replace(/"/g, '""') + '"'; }
    return s;
  }

  function toCsv(rows) {
    return (rows || []).map(function (r) {
      return r.map(csvCell).join(',');
    }).join('\r\n') + '\r\n';
  }

  function centTableCsv(analysis) {
    var rows = [['preset', 'tone', 'hz', 'reference', 'reference_hz', 'cents']];
    analysis.centTable.rows.forEach(function (r) {
      rows.push([analysis.presetId, r.label, round2(r.hz), r.refLabel, round2(r.refHz), round2(r.cents)]);
    });
    return toCsv(rows);
  }

  function summaryCsv(analyses) {
    var rows = [['preset', 'label', 'roughness', 'consonance_score', 'centroid_hz', 'rms', 'peak', 'crest_db', 'headroom_db', 'clipped', 'max_abs_cents', 'partials_kept', 'partials_dropped']];
    (analyses || []).forEach(function (a) {
      rows.push([a.presetId, a.label, a.roughness, a.consonanceScore, a.centroidHz, a.rms, a.peak,
        a.crestDb, a.headroomDb === null ? '' : a.headroomDb, a.clipped, a.maxAbsCents, a.kept, a.dropped]);
    });
    return toCsv(rows);
  }

  /* ---------- markdown brief ---------- */

  function briefMarkdown(analyses, opts) {
    var o = opts || {};
    var list = Array.isArray(analyses) ? analyses : [analyses];
    var patch = buildPatch(list, o);
    var lines = [];
    lines.push('# ChimeFlow acoustics brief');
    lines.push('');
    lines.push('Root ' + patch.payload.options.rootHz + ' Hz, ' + patch.payload.options.chord +
      ' chord for the tuning presets, ' + patch.payload.options.count + ' partials per tone, ' +
      patch.payload.options.sampleRate + ' Hz synthesis for ' + patch.payload.options.durationMs + ' ms.');
    lines.push('');
    lines.push('| Preset | Roughness | Consonance /100 | Centroid Hz | Crest dB | Headroom dB | Max deviation (cents) |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    list.forEach(function (a) {
      lines.push('| ' + a.label + ' | ' + a.roughness + ' | ' + a.consonanceScore + ' | ' +
        a.centroidHz + ' | ' + a.crestDb + ' | ' + (a.headroomDb === null ? 'n/a' : a.headroomDb) + ' | ' + a.maxAbsCents + ' |');
    });
    lines.push('');
    lines.push('SHA-256 digest of the canonical JSON payload: `' + patch.sha256 + '`. ' + PATCH_NOTICE);
    lines.push('');
    lines.push('Planning values throughout. Roughness is the Plomp and Levelt sensory model on summed partial pairs; it is not a perceptual guarantee and it is not inharmonicity, which the deviation table reports separately.');
    return lines.join('\n');
  }

  /* ---------- #cf= bookmarks ---------- */

  /*
   * Strict bookmark codec. The whole comparator state fits in four keys so a
   * hash like #cf=p=just&r=440&h=6&c=minor restores it exactly. Parsing is
   * strict on purpose: unknown or missing keys and out of range values make
   * the bookmark invalid rather than silently half applied.
   */
  function encodeBookmark(state) {
    var s = state || {};
    var pairs = [
      'p=' + encodeURIComponent(String(s.preset)),
      'r=' + encodeURIComponent(String(s.rootHz)),
      'h=' + encodeURIComponent(String(s.count)),
      'c=' + encodeURIComponent(String(s.chord))
    ];
    return '#cf=' + pairs.join('&');
  }

  function parseBookmark(text) {
    var s = String(text == null ? '' : text);
    var errors = [];
    if (s.charAt(0) === '#') { s = s.slice(1); }
    if (s.indexOf('cf=') !== 0) {
      return { ok: false, errors: ['not a ChimeFlow acoustics bookmark'], state: null };
    }
    var fields = {};
    var seen = {};
    s.slice(3).split('&').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq === -1) { errors.push('malformed pair "' + pair + '"'); return; }
      var k = pair.slice(0, eq);
      var v;
      try { v = decodeURIComponent(pair.slice(eq + 1)); }
      catch (e) { errors.push('bad encoding in "' + pair + '"'); return; }
      if (['p', 'r', 'h', 'c'].indexOf(k) === -1) { errors.push('unknown key "' + k + '"'); return; }
      if (seen[k]) { errors.push('repeated key "' + k + '"'); return; }
      seen[k] = true;
      fields[k] = v;
    });
    ['p', 'r', 'h', 'c'].forEach(function (k) {
      if (!seen[k]) { errors.push('missing key "' + k + '"'); }
    });
    if (errors.length) { return { ok: false, errors: errors, state: null }; }

    if (!getPreset(fields.p)) { errors.push('unknown preset "' + fields.p + '"'); }
    var r = /^\d+(\.\d+)?$/.test(fields.r) ? Number(fields.r) : NaN;
    if (!Number.isFinite(r) || r < 40 || r > 4000) { errors.push('root must be 40 to 4000 Hz'); }
    var h = /^\d+$/.test(fields.h) ? Number(fields.h) : NaN;
    if (!Number.isInteger(h) || h < 1 || h > MAX_COUNT) { errors.push('partials must be an integer 1 to ' + MAX_COUNT); }
    if (CHORDS.indexOf(fields.c) === -1) { errors.push('chord must be major or minor'); }
    if (errors.length) { return { ok: false, errors: errors, state: null }; }
    return { ok: true, errors: [], state: { preset: fields.p, rootHz: r, count: h, chord: fields.c } };
  }

  /* ---------- in page self tests ---------- */

  /*
   * The same properties the node suite checks, run live so the page proves
   * its own math. Each row is a named expectation, not a print.
   */
  function runSelfTests() {
    var rows = [];
    var check = function (name, fn) {
      try {
        var detail = fn();
        rows.push({ name: name, ok: true, detail: detail || 'ok' });
      } catch (e) {
        rows.push({ name: name, ok: false, detail: String(e && e.message ? e.message : e) });
      }
    };
    var expect = function (cond, msg) { if (!cond) { throw new Error(msg); } };
    var near = function (a, b, eps, msg) { expect(Math.abs(a - b) <= eps, msg + ' (got ' + a + ', wanted ' + b + ')'); };

    check('SHA-256 of the empty string matches FIPS 180-4', function () {
      expect(sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'digest mismatch');
      return 'e3b0c442 matches';
    });
    check('SHA-256 of "abc" matches the published vector', function () {
      expect(sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'digest mismatch');
      return 'ba7816bf matches';
    });
    check('SHA-256 handles a multi block message', function () {
      expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq') ===
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1', 'digest mismatch');
      return 'two blocks, 248d6a61 matches';
    });
    check('SHA-256 digests UTF-8 bytes, not UTF-16 code units', function () {
      expect(sha256Hex('café') === '850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e', 'digest mismatch');
      return 'cafe accented digest matches';
    });
    check('an octave is exactly 1200 cents', function () {
      near(centsBetween(880, 440), 1200, 1e-9, 'octave off');
      return '1200 * log2(2) = 1200';
    });
    check('a unison is exactly 0 cents', function () {
      near(centsBetween(440, 440), 0, 1e-12, 'unison off');
      return '0 cents';
    });
    check('one equal semitone is exactly 100 cents', function () {
      near(ratioToCents(Math.pow(2, 1 / 12)), 100, 1e-9, 'semitone off');
      return '100 cents';
    });
    check('the just fifth sits 1.955 cents sharp of equal', function () {
      var t = centTable('just', { rootHz: 440 });
      near(t.rows[2].cents, 1.955, 0.01, 'fifth deviation off');
      return t.rows[2].cents.toFixed(2) + ' cents';
    });
    check('the meantone fifth sits 3.42 cents flat of equal', function () {
      var t = centTable('meantone', { rootHz: 440 });
      near(t.rows[2].cents, -3.4216, 0.01, 'meantone fifth off');
      return t.rows[2].cents.toFixed(2) + ' cents';
    });
    check('a unison pair has zero sensory roughness', function () {
      near(pairRoughness(440, 1, 440, 1), 0, 1e-12, 'unison roughness off');
      return '0.0000';
    });
    check('just intonation reads smoother than equal temperament', function () {
      var j = roughness(partialsFor('just', {}));
      var e = roughness(partialsFor('tet12', {}));
      expect(j < e, 'just roughness ' + j + ' not below equal ' + e);
      return j.toFixed(4) + ' below ' + e.toFixed(4);
    });
    check('the centroid of a single partial is its own frequency', function () {
      near(spectralCentroid([{ f: 500, a: 0.7 }]), 500, 1e-9, 'centroid off');
      return '500 Hz';
    });
    check('synthesis keeps RMS at or below peak', function () {
      var s = synthesize(partialsFor('just', {}), {});
      expect(s.rms <= s.peak + 1e-9, 'rms ' + s.rms + ' above peak ' + s.peak);
      return 'rms ' + s.rms.toFixed(4) + ', peak ' + s.peak.toFixed(4);
    });
    check('synthesis clips zero samples and holds headroom', function () {
      var s = synthesize(partialsFor('pyth', {}), {});
      expect(s.clipped === 0, 'clipped ' + s.clipped);
      expect(s.headroomDb > 0, 'headroom ' + s.headroomDb);
      return 'clipped 0, headroom ' + s.headroomDb.toFixed(2) + ' dB';
    });
    check('partials above Nyquist are dropped and counted, never folded', function () {
      var s = synthesize([{ f: 500, a: 1 }, { f: 9000, a: 1 }], { sampleRate: 16000 });
      expect(s.dropped === 1 && s.kept === 1, 'dropped ' + s.dropped + ', kept ' + s.kept);
      return '1 dropped, 1 kept';
    });
    check('synthesis is deterministic sample for sample', function () {
      var a = synthesize(partialsFor('tet12', {}), {});
      var b = synthesize(partialsFor('tet12', {}), {});
      for (var i = 0; i < a.samples.length; i++) { expect(a.samples[i] === b.samples[i], 'sample ' + i + ' differs'); }
      return a.samples.length + ' identical samples';
    });
    check('a cell starting with = is escaped before it reaches CSV', function () {
      var cell = csvCell('=1+1');
      expect(cell.charAt(0) === "'", 'cell not escaped: ' + cell);
      return 'escaped to ' + cell;
    });
    check('a cell containing a comma and a quote is wrapped and doubled', function () {
      var cell = csvCell('say "hi", then go');
      expect(cell === '"say ""hi"", then go"', 'cell wrong: ' + cell);
      return 'wrapped and doubled';
    });
    check('an exported patch verifies its own digest', function () {
      var patch = buildPatch(compareAll({}), {});
      var v = verifyPatch(JSON.stringify(patch));
      expect(v.ok, 'verify failed: ' + v.errors.join('; '));
      return 'sha256 verified';
    });
    check('an edited payload fails verification', function () {
      var patch = buildPatch(compareAll({}), {});
      patch.payload.presets[0].roughness = 9.99;
      var v = verifyPatch(JSON.stringify(patch));
      expect(!v.ok, 'tampered patch passed');
      return 'mismatch caught';
    });
    check('a bookmark round trips the comparator state', function () {
      var state = { preset: 'just', rootHz: 440, count: 6, chord: 'minor' };
      var p = parseBookmark(encodeBookmark(state));
      expect(p.ok, 'parse failed: ' + p.errors.join('; '));
      expect(p.state.preset === 'just' && p.state.rootHz === 440 && p.state.count === 6 && p.state.chord === 'minor', 'state drifted');
      return encodeBookmark(state);
    });
    check('a malformed bookmark is rejected, not half applied', function () {
      var p = parseBookmark('#cf=p=unknown&r=440&h=6&c=major');
      expect(!p.ok, 'bad preset accepted');
      var q = parseBookmark('#cf=p=just&r=440');
      expect(!q.ok, 'missing keys accepted');
      return 'both rejected';
    });
    check('canonical JSON sorts keys so the digest is order proof', function () {
      var a = digestPayload({ b: 1, a: { d: 2, c: 3 } });
      var b = digestPayload({ a: { c: 3, d: 2 }, b: 1 });
      expect(a === b, 'digests differ');
      return 'order proof';
    });
    check('the envelope starts normalized at 1', function () {
      near(envelopeAt(partialsFor('chime', {}), 0), 1, 1e-12, 'envelope off');
      return 'A(0) = 1';
    });
    check('the comparator ships five presets', function () {
      expect(PRESETS.length === 5, 'preset count ' + PRESETS.length);
      return PRESETS.map(function (p) { return p.id; }).join(', ');
    });
    check('every shipped preset analyzes without throwing', function () {
      var all = compareAll({});
      all.forEach(function (a) {
        expect(a.roughness >= 0 && a.centroidHz > 0 && a.crestDb >= 0, a.presetId + ' failed sanity');
      });
      return all.length + ' presets analyzed';
    });
    var passed = rows.filter(function (r) { return r.ok; }).length;
    return { rows: rows, passed: passed, total: rows.length };
  }

  return {
    PRESETS: PRESETS, CHORDS: CHORDS, TONE_NAMES: TONE_NAMES, SEMITONES: SEMITONES,
    BAR_MODES: BAR_MODES, DEFAULT_ROOT_HZ: DEFAULT_ROOT_HZ, DEFAULT_SAMPLE_RATE: DEFAULT_SAMPLE_RATE,
    DEFAULT_DURATION_MS: DEFAULT_DURATION_MS, DEFAULT_COUNT: DEFAULT_COUNT,
    MAX_COUNT: MAX_COUNT, PEAK_TARGET: PEAK_TARGET,
    PATCH_FORMAT: PATCH_FORMAT, PATCH_NOTICE: PATCH_NOTICE,
    getPreset: getPreset, centsBetween: centsBetween, ratioToCents: ratioToCents,
    partialsFor: partialsFor, spectralCentroid: spectralCentroid,
    pairRoughness: pairRoughness, roughness: roughness, consonanceScore: consonanceScore,
    synthesize: synthesize, frameStats: frameStats,
    envelopeAt: envelopeAt, envelopeSeries: envelopeSeries,
    centTable: centTable, maxAbsCents: maxAbsCents,
    analyzePreset: analyzePreset, compareAll: compareAll,
    sha256Hex: sha256Hex, utf8Bytes: utf8Bytes, canonicalJson: canonicalJson, digestPayload: digestPayload,
    buildPatch: buildPatch, verifyPatch: verifyPatch,
    csvCell: csvCell, toCsv: toCsv, centTableCsv: centTableCsv, summaryCsv: summaryCsv,
    briefMarkdown: briefMarkdown,
    encodeBookmark: encodeBookmark, parseBookmark: parseBookmark,
    runSelfTests: runSelfTests
  };
});
