'use strict';
/*
 * ChimeFlow signal lab. Pure, deterministic, dependency free DSP.
 *
 * The keypad in app.js renders two sine oscillators per key. This module is
 * the analysis side of that same physical model: it synthesizes a DTMF frame
 * as a Float32Array, runs a Goertzel filter for all eight ITU frequencies,
 * and applies the standard validity checks (twist, relative peak, and the
 * second-harmonic guard against speech). It loads in the browser as
 * window.ChimeFlowSignal and in Node through require().
 *
 * All sample rates, durations and thresholds are planning values. Nothing
 * here is a measurement of a real carrier or a telephony receiver.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChimeFlowSignal = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  var ROWS = [697, 770, 852, 941];
  var COLS = [1209, 1336, 1477];
  var LAYOUT = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['*', '0', '#']];
  var ALL_FREQUENCIES = ROWS.concat(COLS);
  var DEFAULT_SAMPLE_RATE = 8000;
  var DEFAULT_FRAME_MS = 40;

  function keyFor(rowIndex, colIndex) {
    return LAYOUT[rowIndex][colIndex];
  }

  function pairFor(key) {
    for (var r = 0; r < LAYOUT.length; r++) {
      for (var c = 0; c < LAYOUT[r].length; c++) {
        if (LAYOUT[r][c] === String(key)) { return [ROWS[r], COLS[c]]; }
      }
    }
    return null;
  }

  /* Display helpers. Every frequency is rounded to one decimal place. */
  function describeFrequencies(key) {
    var pair = pairFor(key);
    if (!pair) return null;
    return { lowHz: pair[0], highHz: pair[1], rowIndex: ROWS.indexOf(pair[0]), colIndex: COLS.indexOf(pair[1]) };
  }

  /*
   * Synthesize one DTMF frame. Two unit-amplitude sines are summed and scaled
   * to 0.5 so the composite never clips in either direction. An optional noise
   * amount is injected with a fixed linear congruential generator so that the
   * result is reproducible across runs and platforms.
   */
  function synthesizeDtmf(key, options) {
    var o = options || {};
    var pair = pairFor(key);
    if (!pair) return null;
    var sampleRate = o.sampleRate === undefined ? DEFAULT_SAMPLE_RATE : o.sampleRate;
    var durationMs = o.durationMs === undefined ? DEFAULT_FRAME_MS : o.durationMs;
    var amplitude = o.amplitude === undefined ? 0.5 : o.amplitude;
    var noise = o.noise === undefined ? 0 : o.noise;
    var phase = o.phase === undefined ? 0 : o.phase;
    if (!Number.isFinite(sampleRate) || !(sampleRate > 0) || !Number.isFinite(durationMs) || !(durationMs > 0) ||
        !Number.isFinite(amplitude) || amplitude < 0 || !Number.isFinite(noise) || noise < 0 || !Number.isFinite(phase)) {
      throw new RangeError('Invalid DTMF synthesis parameters');
    }
    var n = Math.floor(sampleRate * durationMs / 1000);
    var samples = new Float32Array(n);
    var seed = (o.seed === undefined ? 12345 : o.seed) >>> 0;
    var twoPi = Math.PI * 2;
    for (var i = 0; i < n; i++) {
      var t = i / sampleRate;
      var v = amplitude * (Math.sin(twoPi * pair[0] * t + phase) + Math.sin(twoPi * pair[1] * t + phase));
      if (noise > 0) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        v += noise * (seed / 4294967296 * 2 - 1);
      }
      samples[i] = v;
    }
    return { key: String(key), samples: samples, sampleRate: sampleRate, durationMs: durationMs, lowHz: pair[0], highHz: pair[1] };
  }

  /*
   * Goertzel power for one target frequency. This is the classic second order
   * IIR form: one multiply and two adds per sample, with a single complex
   * multiply at the end. Returned power is normalized by the sample count so
   * thresholds do not change with frame length.
   */
  function goertzelPower(samples, sampleRate, frequency) {
    if (!samples || !samples.length || !Number.isFinite(sampleRate) || sampleRate <= 0 ||
        !Number.isFinite(frequency) || frequency <= 0) {
      throw new RangeError('Invalid Goertzel parameters');
    }
    var n = samples.length;
    var k = 2 * Math.cos(2 * Math.PI * frequency / sampleRate);
    var s1 = 0;
    var s2 = 0;
    for (var i = 0; i < n; i++) {
      var s0 = samples[i] + k * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    var real = s1 - s2 * Math.cos(2 * Math.PI * frequency / sampleRate);
    var imag = s2 * Math.sin(2 * Math.PI * frequency / sampleRate);
    return (real * real + imag * imag) / (n * n);
  }

  /* Sum of squared samples divided by count. Used for the relative peak test. */
  function frameEnergy(samples) {
    var sum = 0;
    for (var i = 0; i < samples.length; i++) { sum += samples[i] * samples[i]; }
    return samples.length ? sum / samples.length : 0;
  }

  /*
   * Detect a DTMF key from a frame. The detector applies four checks used by
   * telephony receivers:
   *   1. the strongest row tone and strongest column tone both stand clearly
   *      above their neighbours (relative peak),
   *   2. twist, the ratio between the low and high group levels, stays within
   *      the ITU limits of -8 dB forward and +4 dB reverse,
   *   3. the combined row and column energy dominates total frame energy,
   *   4. second harmonic energy is low, which rejects speech and music that
   *      happen to contain the fundamental frequencies.
   * Returns a diagnostic object. `ok` is the gate; the caller decides what a
   * failed detection means for the flow.
   */
  function analyzeDtmf(samples, options) {
    var o = options || {};
    var sampleRate = o.sampleRate === undefined ? DEFAULT_SAMPLE_RATE : o.sampleRate;
    var peakRatio = o.peakRatio === undefined ? 3 : o.peakRatio;
    var minEnergy = o.minEnergy === undefined ? 0.0001 : o.minEnergy;
    var maxTwistDb = o.maxTwistDb === undefined ? 8 : o.maxTwistDb;
    var minReverseTwistDb = o.minReverseTwistDb === undefined ? -4 : o.minReverseTwistDb;
    var minDominance = o.minDominance === undefined ? 0.35 : o.minDominance;
    var maxHarmonicRatio = o.maxHarmonicRatio === undefined ? 0.2 : o.maxHarmonicRatio;
    var empty = {
      ok: false, key: null, rowHz: null, colHz: null, rowIndex: -1, colIndex: -1,
      twistDb: 0, dominance: 0, harmonicRatio: 0, energy: 0, powers: {},
      reason: 'empty frame'
    };
    if (!samples || !samples.length) { return empty; }
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) { throw new RangeError('Invalid sample rate'); }
    if (!Number.isFinite(peakRatio) || !Number.isFinite(minEnergy) || !Number.isFinite(maxTwistDb) ||
        !Number.isFinite(minReverseTwistDb) || !Number.isFinite(minDominance) || !Number.isFinite(maxHarmonicRatio)) {
      throw new RangeError('Invalid detection thresholds');
    }
    var finite = true;
    for (var si = 0; si < samples.length; si++) {
      if (!Number.isFinite(samples[si])) { finite = false; break; }
    }
    if (!finite) {
      return {
        ok: false, key: null, rowHz: null, colHz: null, rowIndex: -1, colIndex: -1,
        twistDb: 0, dominance: 0, harmonicRatio: 0, energy: 0, powers: {},
        reason: 'non-finite sample in frame'
      };
    }

    var powers = {};
    ALL_FREQUENCIES.forEach(function (f) { powers[f] = goertzelPower(samples, sampleRate, f); });
    var rowPowers = ROWS.map(function (f) { return powers[f]; });
    var colPowers = COLS.map(function (f) { return powers[f]; });
    var rowIndex = argMax(rowPowers);
    var colIndex = argMax(colPowers);
    var rowPower = rowPowers[rowIndex];
    var colPower = colPowers[colIndex];
    var energy = frameEnergy(samples);

    var secondBestRow = bestOther(rowPowers, rowIndex);
    var secondBestCol = bestOther(colPowers, colIndex);
    var twistDb = 10 * Math.log10((rowPower + 1e-20) / (colPower + 1e-20));
    var dominance = energy > 0 ? (rowPower + colPower) / energy : 0;
    /* Second harmonic of the two detected tones should carry little energy. */
    var harmonic = goertzelPower(samples, sampleRate, ROWS[rowIndex] * 2) +
                   goertzelPower(samples, sampleRate, COLS[colIndex] * 2);
    var harmonicRatio = (rowPower + colPower) > 0 ? harmonic / (rowPower + colPower) : 0;
    var key = keyFor(rowIndex, colIndex);

    var reasons = [];
    if (energy < minEnergy) reasons.push('frame energy below minimum');
    if (rowPower < peakRatio * secondBestRow) reasons.push('no dominant low group tone');
    if (colPower < peakRatio * secondBestCol) reasons.push('no dominant high group tone');
    if (twistDb > maxTwistDb || twistDb < minReverseTwistDb) reasons.push('twist outside limits');
    if (dominance < minDominance) reasons.push('tone pair does not dominate the frame');
    if (harmonicRatio > maxHarmonicRatio) reasons.push('speech-like second harmonic');
    return {
      ok: reasons.length === 0,
      key: reasons.length === 0 ? key : null,
      candidate: key,
      rowHz: ROWS[rowIndex], colHz: COLS[colIndex],
      rowIndex: rowIndex, colIndex: colIndex,
      twistDb: round2(twistDb), dominance: round3(dominance), harmonicRatio: round3(harmonicRatio),
      energy: energy, powers: powers, reason: reasons.length ? reasons.join('; ') : 'valid DTMF pair'
    };
  }

  function argMax(values) {
    var best = 0;
    for (var i = 1; i < values.length; i++) { if (values[i] > values[best]) { best = i; } }
    return best;
  }

  function bestOther(values, skip) {
    var best = 0;
    for (var i = 0; i < values.length; i++) { if (i !== skip && values[i] > best) { best = values[i]; } }
    return best;
  }

  function round2(n) { return Math.round(n * 100) / 100; }
  function round3(n) { return Math.round(n * 1000) / 1000; }

  /*
   * Round trip a whole keypad at a given sample rate and noise level. Used by
   * the tests to sweep the twelve keys and by the signal lab in the page.
   */
  function sweepKeypad(options) {
    var o = options || {};
    var rows = [];
    LAYOUT.forEach(function (row) {
      row.forEach(function (key) {
        var frame = synthesizeDtmf(key, o);
        var detection = analyzeDtmf(frame.samples, { sampleRate: o.sampleRate || DEFAULT_SAMPLE_RATE });
        rows.push({ key: key, expected: [frame.lowHz, frame.highHz], detected: detection.key, ok: detection.key === key, twistDb: detection.twistDb, dominance: detection.dominance });
      });
    });
    return { keys: rows, passed: rows.filter(function (r) { return r.ok; }).length, total: rows.length };
  }

  return {
    ROWS: ROWS, COLS: COLS, LAYOUT: LAYOUT, ALL_FREQUENCIES: ALL_FREQUENCIES,
    DEFAULT_SAMPLE_RATE: DEFAULT_SAMPLE_RATE, DEFAULT_FRAME_MS: DEFAULT_FRAME_MS,
    pairFor: pairFor, describeFrequencies: describeFrequencies,
    synthesizeDtmf: synthesizeDtmf, goertzelPower: goertzelPower,
    frameEnergy: frameEnergy, analyzeDtmf: analyzeDtmf, sweepKeypad: sweepKeypad
  };
});
