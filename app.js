'use strict';
/*
 * ChimeFlow UI. Plain DOM, no framework, no network.
 * Everything user-typed is written with textContent or text nodes, never as markup.
 */
(function () {
  var CF = window.ChimeFlow;
  var SIGNAL = window.ChimeFlowSignal;
  var AC = window.ChimeFlowAcoustics;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var doc = document;

  var FAILURE_MODES = [
    { value: '', label: 'Healthy' },
    { value: 'timeout', label: 'No answer or timeout' },
    { value: 'undeliverable', label: 'Undeliverable' },
    { value: 'carrier_down', label: 'Carrier path down' }
  ];

  var KEY_LETTERS = { '1': '', '2': 'ABC', '3': 'DEF', '4': 'GHI', '5': 'JKL', '6': 'MNO', '7': 'PQRS', '8': 'TUV', '9': 'WXYZ', '*': '', '0': '+', '#': '' };

  var state = {
    scenarioId: CF.SCENARIOS[0].id,
    sendUtc: '',
    timeZone: '',
    failures: {},
    optedOutSms: false,
    safetyOverride: false,
    replies: '',
    rates: { smsPerSegment: CF.DEFAULT_RATES.smsPerSegment, carrierFeePerSegment: CF.DEFAULT_RATES.carrierFeePerSegment },
    message: 'Hi Maya, your visit is Thursday at 10:15. Pay the balance with card 4242 4242 4242 4242 or call (703) 555-0142. Reply STOP to opt out.',
    exportTab: 'sma',
    sim: null,
    signalKey: '5',
    signalNoise: 0,
    ac: {
      preset: 'tet12',
      rootHz: AC ? AC.DEFAULT_ROOT_HZ : 261.63,
      count: AC ? AC.DEFAULT_COUNT : 6,
      chord: 'major'
    }
  };

  /* ---------- helpers ---------- */

  function byId(id) { return doc.getElementById(id); }

  function el(tag, attrs, kids) {
    var node = doc.createElement(tag);
    applyAttrs(node, attrs);
    appendKids(node, kids);
    return node;
  }

  function svg(tag, attrs, kids) {
    var node = doc.createElementNS(SVG_NS, tag);
    applyAttrs(node, attrs);
    appendKids(node, kids);
    return node;
  }

  function applyAttrs(node, attrs) {
    if (!attrs) { return; }
    Object.keys(attrs).forEach(function (k) {
      if (k === 'text') { node.textContent = attrs[k]; }
      else if (k === 'class') { node.setAttribute('class', attrs[k]); }
      else { node.setAttribute(k, String(attrs[k])); }
    });
  }

  function appendKids(node, kids) {
    if (!kids) { return; }
    (Array.isArray(kids) ? kids : [kids]).forEach(function (k) {
      if (k == null) { return; }
      node.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
    });
  }

  function clear(node) {
    while (node.firstChild) { node.removeChild(node.firstChild); }
  }

  function fmtMs(ms) {
    if (ms < 1000) { return Math.round(ms) + ' ms'; }
    return (ms / 1000).toFixed(1) + ' s';
  }

  function fmtUsd(n) {
    if (n === 0) { return '$0'; }
    if (n >= 1) { return '$' + n.toFixed(2); }
    return '$' + (n < 0.01 ? n.toFixed(4) : n.toFixed(3));
  }

  function humanize(id) {
    var t = id.replace(/_/g, ' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function scenario() { return CF.getScenario(state.scenarioId); }

  function toLocalInput(iso) { return iso.slice(0, 16); }
  function fromLocalInput(v) { return v.length === 16 ? v + ':00Z' : v; }

  function context() {
    return CF.normalizeContext(scenario(), {
      nowUtc: fromLocalInput(state.sendUtc),
      timeZone: state.timeZone,
      failures: state.failures,
      optedOut: state.optedOutSms ? ['PINPOINT_SMS'] : [],
      safetyOverride: state.safetyOverride,
      rates: state.rates
    });
  }

  function parseReplies(text) {
    return String(text).split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }

  function channelShort(id) {
    return id === CF.BRIDGE.id ? CF.BRIDGE.short : CF.CHANNELS[id].short;
  }

  /* ---------- failover DAG ---------- */

  var dagCounter = 0;

  function niceStep(total, maxTicks) {
    var steps = [500, 1000, 2000, 5000, 10000, 20000, 30000, 60000];
    for (var i = 0; i < steps.length; i++) {
      if (total / steps[i] <= (maxTicks || 8)) { return steps[i]; }
    }
    return 120000;
  }

  /* Narrow screens get a diagram drawn for their width, not a wide one that scrolls. */
  var dagHosts = [];
  var compactQuery = (typeof window.matchMedia === 'function') ? window.matchMedia('(max-width: 40em)') : null;
  function isCompact() { return !!(compactQuery && compactQuery.matches); }

  function drawDag(host, trace) {
    var compact = isCompact();
    host.setAttribute('data-compact', compact ? 'true' : 'false');
    renderDag(host, trace, compact);
  }

  function showDag(host, trace) {
    var known = dagHosts.filter(function (h) { return h.host === host; })[0];
    if (known) { known.trace = trace; } else { dagHosts.push({ host: host, trace: trace }); }
    drawDag(host, trace);
  }

  function renderDag(host, trace, compact) {
    clear(host);
    dagCounter += 1;
    var uid = 'dag' + dagCounter;
    var W = compact ? 420 : 960;
    var gutter = compact ? 62 : 132;
    var padR = compact ? 14 : 28;
    var top = 30;
    var laneH = 56;
    var charW = compact ? 7.2 : 6.8;
    var lanes = CF.LANES;
    var H = top + lanes.length * laneH + 12;
    var total = Math.max(trace.totalMs, 1000);
    var plotW = W - gutter - padR;
    var x = function (ms) { return gutter + (ms / total) * plotW; };
    var laneIndex = function (lane) { return Math.max(0, lanes.indexOf(lane)); };

    var attemptCount = 0;
    trace.steps.forEach(function (s) { attemptCount += s.attempts.length; });
    var root = svg('svg', {
      'class': 'dag' + (compact ? ' dag--compact' : ''), viewBox: '0 0 ' + W + ' ' + H, role: 'img',
      'aria-labelledby': uid + '-t ' + uid + '-d', focusable: 'false'
    });
    root.appendChild(svg('title', { id: uid + '-t', text: 'Omnichannel sequence and failover diagram' }));
    root.appendChild(svg('desc', { id: uid + '-d', text: attemptCount + ' attempts across ' + trace.steps.length + ' steps over ' + fmtMs(trace.totalMs) + '. The step list below gives the same information as text.' }));

    lanes.forEach(function (lane, i) {
      var y = top + i * laneH;
      root.appendChild(svg('rect', { 'class': 'dag__lane-bg' + (i % 2 ? ' dag__lane-bg--alt' : ''), x: 0, y: y, width: W, height: laneH }));
      root.appendChild(svg('text', { 'class': 'dag__lane-label', x: 10, y: y + laneH / 2 + 4, text: compact && lane === 'human' ? 'Human' : CF.LANE_LABELS[lane] }));
    });

    var stepMs = niceStep(total, compact ? 4 : 8);
    for (var t = 0; t <= total; t += stepMs) {
      var tx = x(t);
      root.appendChild(svg('line', { 'class': 'dag__tick', x1: tx, x2: tx, y1: top - 6, y2: top + lanes.length * laneH }));
      root.appendChild(svg('text', { 'class': 'dag__tick-label', x: tx + 3, y: top - 12, text: t === 0 ? '0' : (stepMs >= 1000 ? (t / 1000) + ' s' : t + ' ms') }));
    }

    var flat = [];
    trace.steps.forEach(function (s, si) {
      s.attempts.forEach(function (a, ai) { flat.push({ a: a, step: s, stepIndex: si, first: ai === 0 }); });
    });

    var layout = flat.map(function (f) {
      var a = f.a;
      var w = Math.max(x(a.endMs) - x(a.startMs), 8);
      var y = top + laneIndex(a.lane) * laneH + 17;
      return { x: x(a.startMs), y: y, w: w, h: laneH - 27, cy: y + (laneH - 27) / 2 };
    });

    var edgeGroup = svg('g', { 'aria-hidden': 'true' });
    for (var i = 1; i < flat.length; i++) {
      var p = layout[i - 1];
      var q = layout[i];
      var fromAttempt = flat[i - 1];
      var toAttempt = flat[i];
      var sameStep = fromAttempt.stepIndex === toAttempt.stepIndex;
      var isFailover = sameStep && fromAttempt.a.status !== 'delivered' && fromAttempt.a.channel !== toAttempt.a.channel;
      var x1 = p.x + p.w;
      var x2 = q.x;
      var mid = x1 + Math.max((x2 - x1) / 2, 4);
      var d = 'M' + x1 + ' ' + p.cy + ' H' + mid + ' V' + q.cy + ' H' + Math.max(x2, mid);
      var edge = svg('path', { 'class': 'dag__edge' + (isFailover ? ' dag__edge--failover' : ''), d: d, style: '--i:' + i });
      edgeGroup.appendChild(edge);
      if (!sameStep && toAttempt.first) {
        var prevStep = trace.steps[fromAttempt.stepIndex];
        if (prevStep.input) {
          var labelChars = Array.from(prevStep.input.raw);
        var label = labelChars.length > 9 ? labelChars.slice(0, 8).join('') + '...' : prevStep.input.raw;
          var lw = label.length * 7 + 10;
          edgeGroup.appendChild(svg('rect', { 'class': 'dag__edge-label-bg', x: mid - lw / 2, y: (p.cy + q.cy) / 2 - 9, width: lw, height: 18, rx: 2 }));
          edgeGroup.appendChild(svg('text', { 'class': 'dag__edge-label', x: mid, y: (p.cy + q.cy) / 2 + 4, 'text-anchor': 'middle', text: label }));
        }
      }
    }
    root.appendChild(edgeGroup);

    flat.forEach(function (f, idx) {
      var a = f.a;
      var l = layout[idx];
      var kind = a.channel === CF.BRIDGE.id ? 'human' : (a.status === 'delivered' ? 'ok' : 'fail');
      var g = svg('g');
      var rect = svg('rect', { 'class': 'dag__bar dag__bar--' + kind, x: l.x, y: l.y, width: l.w, height: l.h, rx: 2, style: '--i:' + idx });
      rect.appendChild(svg('title', { text: channelShort(a.channel) + ' attempt ' + a.attempt + ', ' + a.status.replace('_', ' ') + ', ' + fmtMs(a.startMs) + ' to ' + fmtMs(a.endMs) }));
      g.appendChild(rect);
      var long = channelShort(a.channel) + ' ' + fmtMs(a.endMs - a.startMs);
      var shortLabel = channelShort(a.channel);
      var text = null;
      if (l.w >= long.length * charW + 10) { text = long; }
      else if (l.w >= shortLabel.length * charW + 10) { text = shortLabel; }
      if (text) {
        g.appendChild(svg('text', { 'class': 'dag__bar-label' + (kind === 'fail' ? ' dag__bar-label--fail' : ''), x: l.x + 6, y: l.cy + 4, text: text }));
      } else {
        /* A short bar would otherwise be an unlabelled square, so its name rides above it. */
        var out = shortLabel;
        var flip = l.x + out.length * charW > W - 6;
        g.appendChild(svg('text', { 'class': 'dag__bar-label dag__bar-label--out', x: flip ? l.x + l.w : l.x, y: l.y - 5, 'text-anchor': flip ? 'end' : 'start', text: out }));
      }
      root.appendChild(g);
    });

    host.appendChild(root);
  }

  /* ---------- bench ---------- */

  /* ---------- DTMF signal lab ---------- */

  function renderSignal() {
    if (!SIGNAL) { return; }
    var key = state.signalKey;
    var frame = SIGNAL.synthesizeDtmf(key, { noise: state.signalNoise, sampleRate: SIGNAL.DEFAULT_SAMPLE_RATE });
    if (!frame) { return; }
    var detection = SIGNAL.analyzeDtmf(frame.samples, { sampleRate: frame.sampleRate });
    var canvas = byId('signal-canvas');
    drawWaveform(canvas, frame.samples);
    byId('signal-caption').textContent = 'Key ' + key + ': ' + frame.lowHz + ' Hz plus ' + frame.highHz + ' Hz, ' +
      frame.samples.length + ' samples at ' + frame.sampleRate + ' Hz, noise ' + state.signalNoise.toFixed(2) + '.';

    var kv = byId('signal-readout');
    clear(kv);
    [
      ['Detected key', detection.key || 'rejected'],
      ['Low group', detection.rowHz + ' Hz'],
      ['High group', detection.colHz + ' Hz'],
      ['Twist', String(detection.twistDb) + ' dB'],
      ['Pair dominance', (detection.dominance * 100).toFixed(1) + '%'],
      ['Harmonic ratio', String(detection.harmonicRatio)],
      ['Frame energy', detection.energy.toFixed(4)]
    ].forEach(function (row) {
      kv.appendChild(el('dt', { text: row[0] }));
      kv.appendChild(el('dd', { text: row[1] }));
    });
    var verdict = byId('signal-verdict');
    verdict.className = 'verdict ' + (detection.ok ? 'verdict--ok' : 'verdict--block');
    verdict.textContent = detection.ok
      ? 'Valid dual tone. ' + detection.reason + '.'
      : 'Frame rejected. ' + detection.reason + '.';
  }

  /* Draw one waveform through the Canvas 2D API. Falls back silently when a
   * test DOM or an older browser has no 2D context. */
  function drawWaveform(canvas, samples) {
    if (!canvas || typeof canvas.getContext !== 'function') { return; }
    var ctx = canvas.getContext('2d');
    if (!ctx || !ctx.beginPath) { return; }
    var w = Number(canvas.width) || 720;
    var h = Number(canvas.height) || 180;
    var mid = h / 2;
    ctx.clearRect(0, 0, w, h);
    var signalColor = (typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.documentElement)
      ? getComputedStyle(document.documentElement).getPropertyValue('--color-signal').trim()
      : '';
    ctx.strokeStyle = signalColor || 'currentColor';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    var stride = Math.max(1, Math.floor(samples.length / w));
    var first = true;
    for (var i = 0; i < samples.length; i += stride) {
      var x = (i / samples.length) * w;
      var y = mid - samples[i] * (h * 0.42);
      if (first) { ctx.moveTo(x, y); first = false; }
      else { ctx.lineTo(x, y); }
    }
    ctx.stroke();
  }

  function wireSignalLab() {
    var noise = byId('signal-noise');
    if (noise) {
      noise.addEventListener('input', function () {
        var v = parseFloat(noise.value);
        state.signalNoise = isFinite(v) ? Math.min(1.2, Math.max(0, v)) : 0;
        byId('signal-noise-out').textContent = state.signalNoise.toFixed(2);
        renderSignal();
      });
    }
    var sweep = byId('signal-sweep');
    if (sweep) {
      sweep.addEventListener('click', function () {
        if (!SIGNAL) { return; }
        var res = SIGNAL.sweepKeypad({ noise: state.signalNoise, sampleRate: SIGNAL.DEFAULT_SAMPLE_RATE });
        var missed = res.keys.filter(function (r) { return !r.ok; }).map(function (r) { return r.key; });
        byId('signal-sweep-result').textContent = res.passed + ' of ' + res.total + ' keys decoded at noise ' +
          state.signalNoise.toFixed(2) + '.' + (missed.length ? ' Missed: ' + missed.join(' ') + '.' : '');
      });
    }
  }

  /* ---------- acoustics lab ---------- */

  var acPlotCounter = 0;

  function acOptions() {
    return { rootHz: state.ac.rootHz, chord: state.ac.chord, count: state.ac.count };
  }

  function acAnalyses() {
    return AC.compareAll(acOptions());
  }

  function acSelected(list) {
    var found = list.filter(function (a) { return a.presetId === state.ac.preset; })[0];
    return found || list[0];
  }

  function acNiceStep(maxValue, maxTicks) {
    var steps = [5, 10, 25, 50, 100, 200, 250, 500, 1000, 1500, 2000, 2500, 5000, 10000, 20000];
    for (var i = 0; i < steps.length; i++) {
      if (maxValue / steps[i] <= maxTicks) { return steps[i]; }
    }
    return 40000;
  }

  function acSvgRoot(host, title, desc) {
    clear(host);
    acPlotCounter += 1;
    var uid = 'acp' + acPlotCounter;
    var root = svg('svg', { 'class': 'ac-plot', viewBox: '0 0 960 300', role: 'img', 'aria-labelledby': uid + '-t ' + uid + '-d', focusable: 'false' });
    root.appendChild(svg('title', { id: uid + '-t', text: title }));
    root.appendChild(svg('desc', { id: uid + '-d', text: desc }));
    host.appendChild(root);
    return root;
  }

  /* Stem plot: frequency on x, amplitude on y. Chord tones are coloured by
   * group; the struck bar gets one colour. Partials above Nyquist are drawn
   * as dashed stems with a struck through label, counted but not folded. */
  function drawSpectrum(host, analysis) {
    var partials = analysis.partials;
    var maxF = 0;
    partials.forEach(function (p) { if (p.f > maxF) { maxF = p.f; } });
    var padL = 56;
    var padR = 16;
    var top = 36;
    var base = 262;
    var plotW = 960 - padL - padR;
    var plotH = base - top;
    var step = acNiceStep(maxF, 9);
    var xMax = Math.ceil(maxF / step) * step;
    var x = function (f) { return padL + (f / xMax) * plotW; };
    var y = function (a) { return base - a * plotH; };

    var root = acSvgRoot(host, 'Partial spectrum of ' + analysis.label,
      partials.length + ' partials up to ' + Math.round(maxF) + ' Hz. ' +
      (analysis.dropped ? analysis.dropped + ' above Nyquist at ' + analysis.nyquist + ' Hz and excluded from synthesis.' : 'All inside Nyquist.'));

    for (var t = 0; t <= xMax; t += step) {
      root.appendChild(svg('line', { 'class': 'ac-plot__tick', x1: x(t), x2: x(t), y1: top - 14, y2: base }));
      root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: x(t) + 3, y: base + 16, text: t === 0 ? '0' : String(t) }));
    }
    root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL, y: base + 30, text: 'frequency in Hz' }));
    root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL - 40, y: y(1) + 4, text: '1.0' }));
    root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL - 40, y: y(0.5) + 4, text: '0.5' }));
    root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL - 40, y: base + 4, text: '0' }));
    root.appendChild(svg('line', { 'class': 'ac-plot__axis', x1: padL, x2: padL + plotW, y1: base, y2: base }));

    var isModal = analysis.kind === 'modal';
    partials.forEach(function (p) {
      var cls = isModal ? 'mode' : String(p.group);
      var aboveNyquist = p.f >= analysis.nyquist;
      var attrs = { 'class': 'ac-stem ac-stem--' + cls, x1: x(p.f), x2: x(p.f), y1: y(p.a), y2: base };
      if (aboveNyquist) { attrs['stroke-dasharray'] = '4 3'; }
      var g = svg('g');
      var line = svg('line', attrs);
      line.appendChild(svg('title', { text: p.label + ': ' + p.f.toFixed(2) + ' Hz, amplitude ' + p.a.toFixed(3) + (aboveNyquist ? ' (above Nyquist, not synthesized)' : '') }));
      g.appendChild(line);
      g.appendChild(svg('circle', { 'class': 'ac-stem-dot ac-stem-dot--' + cls, cx: x(p.f), cy: y(p.a), r: 3 }));
      if (p.a === 1 || isModal) {
        var lx = Math.min(Math.max(x(p.f), padL + 8), padL + plotW - 30);
        g.appendChild(svg('text', { 'class': 'ac-plot__stem-label' + (aboveNyquist ? ' ac-plot__stem-label--dropped' : ''), x: lx, y: y(p.a) - 7, 'text-anchor': 'middle', text: p.f >= 1000 ? (p.f / 1000).toFixed(2) + 'k' : String(Math.round(p.f)) }));
      }
      root.appendChild(g);
    });
  }

  /* Diverging bar chart of cent deviation. Colour by size: under 5 cents is
   * inside the usual just noticeable range, under 15 is clearly audible to
   * many listeners, beyond that it is a deliberately different pitch. */
  function drawCents(host, analysis) {
    var rows = analysis.centTable.rows;
    var maxC = 1;
    rows.forEach(function (r) { if (Math.abs(r.cents) > maxC) { maxC = Math.abs(r.cents); } });
    var step = acNiceStep(maxC, 4);
    var xDev = Math.ceil(maxC / step) * step;
    var padL = 120;
    var padR = 90;
    var rowH = Math.max(30, Math.min(44, 220 / rows.length));
    var H = rowH * rows.length + 46;
    var top = 8;
    var cx = padL + (960 - padL - padR) / 2;
    var halfW = (960 - padL - padR) / 2;
    var x = function (c) { return cx + (c / xDev) * halfW; };

    clear(host);
    acPlotCounter += 1;
    var uid = 'acp' + acPlotCounter;
    var root = svg('svg', { 'class': 'ac-plot', viewBox: '0 0 960 ' + H, role: 'img', 'aria-labelledby': uid + '-t ' + uid + '-d', focusable: 'false' });
    root.appendChild(svg('title', { id: uid + '-t', text: 'Cent deviation for ' + analysis.label }));
    root.appendChild(svg('desc', { id: uid + '-d', text: 'Largest absolute deviation ' + analysis.maxAbsCents + ' cents. ' + analysis.refNote + '.' }));
    host.appendChild(root);

    var tickStep = xDev / 2;
    for (var t = -xDev; t <= xDev; t += tickStep) {
      root.appendChild(svg('line', { 'class': 'ac-plot__tick', x1: x(t), x2: x(t), y1: top, y2: top + rowH * rows.length }));
      root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: x(t), y: top + rowH * rows.length + 16, 'text-anchor': 'middle', text: (t > 0 ? '+' : '') + t + ' c' }));
    }
    root.appendChild(svg('line', { 'class': 'ac-plot__zero', x1: cx, x2: cx, y1: top - 4, y2: top + rowH * rows.length + 4 }));

    rows.forEach(function (r, i) {
      var cy = top + i * rowH;
      var x1 = x(Math.min(r.cents, 0));
      var w = Math.max(Math.abs(x(r.cents) - cx), 2);
      var cls = Math.abs(r.cents) < 5 ? 'ok' : (Math.abs(r.cents) < 15 ? 'mid' : 'far');
      var g = svg('g');
      g.appendChild(svg('text', { 'class': 'ac-dev__name', x: 8, y: cy + rowH / 2 + 4, text: r.label }));
      var bar = svg('rect', { 'class': 'ac-dev ac-dev--' + cls, x: x1, y: cy + rowH / 2 - 7, width: w, height: 14 });
      bar.appendChild(svg('title', { text: r.label + ' ' + (r.cents >= 0 ? '+' : '') + r.cents.toFixed(2) + ' cents ' + analysis.refNote }));
      g.appendChild(bar);
      var labelX = r.cents >= 0 ? x(r.cents) + 6 : x(r.cents) - 6;
      g.appendChild(svg('text', { 'class': 'ac-dev__label', x: labelX, y: cy + rowH / 2 + 4, 'text-anchor': r.cents >= 0 ? 'start' : 'end', text: (r.cents >= 0 ? '+' : '') + r.cents.toFixed(2) }));
      root.appendChild(g);
    });
  }

  /* Normalized amplitude envelopes of all five presets on one axis. */
  function drawEnvelope(host, analyses) {
    var T_MAX = 2.5;
    var padL = 44;
    var padR = 150;
    var top = 24;
    var base = 256;
    var plotW = 960 - padL - padR;
    var plotH = base - top;
    var x = function (t) { return padL + (t / T_MAX) * plotW; };
    var y = function (a) { return base - a * plotH; };

    clear(host);
    acPlotCounter += 1;
    var uid = 'acp' + acPlotCounter;
    var root = svg('svg', { 'class': 'ac-plot', viewBox: '0 0 960 290', role: 'img', 'aria-labelledby': uid + '-t ' + uid + '-d', focusable: 'false' });
    root.appendChild(svg('title', { id: uid + '-t', text: 'Amplitude envelopes of all five presets' }));
    root.appendChild(svg('desc', { id: uid + '-d', text: 'The four tuning presets sustain at full amplitude; the struck bar decays mode by mode.' }));
    host.appendChild(root);

    for (var t = 0; t <= T_MAX; t += 0.5) {
      root.appendChild(svg('line', { 'class': 'ac-plot__tick', x1: x(t), x2: x(t), y1: top - 8, y2: base }));
      root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: x(t) + 2, y: base + 16, text: t.toFixed(1) }));
    }
    root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL, y: base + 30, text: 'seconds' }));
    [0, 0.5, 1].forEach(function (a) {
      root.appendChild(svg('line', { 'class': 'ac-plot__tick', x1: padL, x2: padL + plotW, y1: y(a), y2: y(a) }));
      root.appendChild(svg('text', { 'class': 'ac-plot__tick-label', x: padL - 8, y: y(a) + 4, 'text-anchor': 'end', text: a.toFixed(1) }));
    });
    root.appendChild(svg('line', { 'class': 'ac-plot__axis', x1: padL, x2: padL + plotW, y1: base, y2: base }));

    var shortNames = { tet12: '12-TET', just: 'Just intonation', pyth: 'Pythagorean', meantone: 'Meantone', chime: 'Struck bar' };
    var groups = [];
    analyses.forEach(function (a, i) {
      var series = AC.envelopeSeries(a.partials, 96, T_MAX);
      var d = series.map(function (p, j) { return (j === 0 ? 'M' : 'L') + x(p.t).toFixed(1) + ' ' + y(p.a).toFixed(2); }).join(' ');
      root.appendChild(svg('path', { 'class': 'ac-env ac-env--' + i, d: d }));
      var last = series[series.length - 1];
      var endY = y(last.a) + 4;
      var name = shortNames[a.presetId] || a.presetId;
      var g = groups.filter(function (G) { return Math.abs(G.y - endY) < 13; })[0];
      if (g) { g.names.push(name); }
      else { groups.push({ y: endY, names: [name] }); }
    });
    /* Presets ending at the same amplitude (the four sustained ones always
     * coincide at 1) stack their names as a legend instead of overlapping. */
    groups.forEach(function (g) {
      g.names.forEach(function (name, i) {
        root.appendChild(svg('text', { 'class': 'ac-env__label', x: x(T_MAX) + 6, y: g.y + i * 13, text: name }));
      });
    });
  }

  function fmtCents(c) { return (c >= 0 ? '+' : '') + c.toFixed(2); }

  function renderAcoustics() {
    if (!AC) { return; }
    var analyses = acAnalyses();
    var sel = acSelected(analyses);
    var preset = AC.getPreset(state.ac.preset);

    byId('ac-preset-note').textContent = preset.blurb;
    byId('ac-chord').disabled = preset.kind === 'modal';
    byId('ac-count-out').textContent = String(state.ac.count);

    var stats = byId('ac-stats');
    clear(stats);
    [
      { label: 'Model roughness', value: sel.roughness.toFixed(4) },
      { label: 'Consonance score', value: sel.consonanceScore + ' /100' },
      { label: 'Spectral centroid', value: sel.centroidHz + ' Hz' },
      { label: 'Crest factor', value: sel.crestDb + ' dB' },
      { label: 'Headroom', value: sel.headroomDb === null ? 'n/a' : '+' + sel.headroomDb + ' dB' },
      { label: 'Max deviation', value: fmtCents(sel.maxAbsCents) + ' c' }
    ].forEach(function (s) {
      stats.appendChild(el('div', { 'class': 'stat' }, [
        el('div', { 'class': 'stat__label', text: s.label }),
        el('div', { 'class': 'stat__value', text: s.value })
      ]));
    });

    drawSpectrum(byId('ac-spectrum'), sel);
    byId('ac-spectrum-cap').textContent = sel.kind === 'modal'
      ? sel.kept + ' flexural modes of a free bar, amplitude rolloff ' + AC.getPreset('chime').rolloff + ' per mode.' +
        (sel.dropped ? ' ' + sel.dropped + ' mode(s) sit above Nyquist and are not synthesized.' : '')
      : sel.kept + ' partials across 3 chord tones at ' + sel.count + ' harmonics each, amplitudes 1/h.' +
        (sel.dropped ? ' ' + sel.dropped + ' partial(s) sit above Nyquist and are not synthesized.' : '');

    drawEnvelope(byId('ac-envelope'), analyses);
    drawCents(byId('ac-cents'), sel);
    byId('ac-cents-cap').textContent = 'Deviation ' + sel.refNote + '.';

    var tbody = byId('ac-compare');
    clear(tbody);
    analyses.forEach(function (a) {
      var tr = el('tr', a.presetId === sel.presetId ? { 'class': 'cmp__row--sel' } : null);
      tr.appendChild(el('td', { 'class': 'cmp__preset', text: a.label }));
      [['mono', a.roughness.toFixed(4)], ['mono', String(a.consonanceScore)], ['mono', String(a.centroidHz)],
       ['mono', String(a.crestDb)], ['mono', a.headroomDb === null ? 'n/a' : '+' + a.headroomDb], ['mono', fmtCents(a.maxAbsCents)]].forEach(function (col) {
        tr.appendChild(el('td', { 'class': col[0], text: col[1] }));
      });
      tbody.appendChild(tr);
    });

    var chime = analyses.filter(function (a) { return a.kind === 'modal'; })[0];
    var chordRows = analyses.filter(function (a) { return a.kind === 'chord'; });
    var smoothest = chordRows.slice().sort(function (a, b) { return a.roughness - b.roughness; })[0];
    var sharpest = chordRows.slice().sort(function (a, b) { return b.roughness - a.roughness; })[0];
    var verdict = byId('ac-verdict');
    verdict.className = 'verdict verdict--ok';
    verdict.textContent = smoothest.label + ' reads smoothest of the tuning presets at roughness ' + smoothest.roughness.toFixed(4) +
      ', ' + sharpest.label + ' roughest at ' + sharpest.roughness.toFixed(4) +
      '. The struck bar scores ' + chime.consonanceScore + ' only because no two modes share a critical band: that is not consonance, and its inharmonicity is in the deviation column, ' +
      fmtCents(chime.maxAbsCents) + ' cents at worst. Roughness is a model output, not a perceptual guarantee.';

    var tones = byId('ac-tones');
    clear(tones);
    sel.centTable.rows.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('td', { 'class': 'cmp__preset', text: r.label }));
      tr.appendChild(el('td', { 'class': 'mono', text: r.hz.toFixed(2) }));
      tr.appendChild(el('td', { text: r.refLabel }));
      tr.appendChild(el('td', { 'class': 'mono', text: fmtCents(r.cents) }));
      tones.appendChild(tr);
    });

    byId('ac-live').textContent = 'Acoustics lab updated. ' + sel.label + ': roughness ' + sel.roughness.toFixed(4) +
      ', centroid ' + sel.centroidHz + ' Hz, crest ' + sel.crestDb + ' dB, headroom ' +
      (sel.headroomDb === null ? 'not applicable' : '+' + sel.headroomDb + ' dB') + ', ' + sel.clipped + ' clipped samples.';
  }

  function acPatch() {
    return AC.buildPatch(acAnalyses(), acOptions());
  }

  function writeBookmark() {
    var hash = AC.encodeBookmark(state.ac);
    var placed = false;
    if (window.history && typeof window.history.replaceState === 'function') {
      try { window.history.replaceState(null, '', hash); placed = true; } catch (e) { placed = false; }
    }
    if (!placed && window.location) {
      try { window.location.hash = hash; placed = true; } catch (e2) { placed = false; }
    }
    byId('ac-bookmark-status').textContent = placed
      ? 'Bookmark ' + hash + ' is in the address bar. Copy it to reopen this exact comparator state.'
      : 'Bookmark ' + hash + '. The address bar could not be written here, so copy the string by hand.';
  }

  function applyAcBookmark() {
    if (!AC || !window.location || typeof window.location.hash !== 'string') { return; }
    var hash = window.location.hash;
    if (hash.indexOf('#cf=') !== 0) { return; }
    var parsed = AC.parseBookmark(hash);
    var status = byId('ac-bookmark-status');
    if (parsed.ok) {
      state.ac.preset = parsed.state.preset;
      state.ac.rootHz = parsed.state.rootHz;
      state.ac.count = parsed.state.count;
      state.ac.chord = parsed.state.chord;
      status.textContent = 'Bookmarked settings applied from ' + hash + '.';
    } else {
      status.textContent = 'Bookmark ' + hash + ' ignored: ' + parsed.errors.join('; ') + '.';
    }
  }

  function renderAcSelfTests(res) {
    var list = byId('ac-selftest-list');
    clear(list);
    res.rows.forEach(function (r) {
      list.appendChild(el('li', null, [
        el('span', { 'class': 'tag ' + (r.ok ? 'tag--ok' : 'tag--fail'), text: r.ok ? 'pass' : 'fail' }),
        el('span', { 'class': 'selftest__name', text: r.name }),
        el('span', { 'class': 'selftest__detail', text: r.detail })
      ]));
    });
    byId('ac-selftest-summary').textContent = res.passed === res.total
      ? res.passed + ' of ' + res.total + ' checks passed.'
      : res.passed + ' of ' + res.total + ' checks passed, ' + (res.total - res.passed) + ' failed.';
    return res;
  }

  function fillJudgeMetrics(rows) {
    var metrics = byId('judge-demo-metrics');
    clear(metrics);
    rows.forEach(function (row) {
      metrics.appendChild(el('div', { 'class': 'judge-demo__metric' }, [
        el('dt', { 'class': 'judge-demo__label', text: row.label }),
        el('dd', { 'class': 'judge-demo__value', text: row.value })
      ]));
    });
  }

  function runJudgeDemo() {
    var stateTag = byId('judge-demo-state');
    var status = byId('judge-demo-status');
    if (!AC) {
      stateTag.className = 'tag tag--fail';
      stateTag.textContent = 'Unavailable';
      status.textContent = 'The acoustics module did not load, so the judge demo cannot run.';
      fillJudgeMetrics([]);
      return;
    }

    stateTag.className = 'tag';
    stateTag.textContent = 'Running';
    status.textContent = 'Tuning the comparator and redrawing the real spectrum.';

    state.ac.preset = 'chime';
    state.ac.rootHz = 261.63;
    state.ac.count = 8;
    state.ac.chord = 'major';
    byId('ac-preset').value = state.ac.preset;
    byId('ac-root').value = String(state.ac.rootHz);
    byId('ac-count').value = String(state.ac.count);
    byId('ac-chord').value = state.ac.chord;
    renderAcoustics();

    var analyses = acAnalyses();
    var tet = analyses.filter(function (a) { return a.presetId === 'tet12'; })[0];
    var just = analyses.filter(function (a) { return a.presetId === 'just'; })[0];
    var chime = analyses.filter(function (a) { return a.presetId === 'chime'; })[0];
    var selfRes = renderAcSelfTests(AC.runSelfTests());
    var patch = AC.buildPatch(analyses, acOptions());
    var verify = AC.verifyPatch(JSON.stringify(patch));
    var roughDelta = tet.roughness - just.roughness;
    var roughPct = tet.roughness ? Math.abs(roughDelta / tet.roughness * 100) : 0;
    var direction = roughDelta >= 0 ? 'lowers' : 'raises';
    var proofOk = selfRes.passed === selfRes.total && verify.ok;

    fillJudgeMetrics([
      { label: 'Comparison', value: '12-TET vs Just vs free bar' },
      { label: 'Roughness', value: 'Just ' + just.roughness.toFixed(4) + ' vs 12-TET ' + tet.roughness.toFixed(4) },
      { label: 'Free bar proof', value: fmtCents(chime.maxAbsCents) + ' c worst mode' },
      { label: 'Spectrum', value: chime.kept + ' modes kept, ' + chime.dropped + ' dropped, ' + chime.clipped + ' clipped' },
      { label: 'Self tests', value: selfRes.passed + ' of ' + selfRes.total + ' passed' },
      { label: 'Digest', value: (verify.ok ? 'verified ' : 'failed ') + patch.sha256.slice(0, 16) + '...' }
    ]);

    stateTag.className = 'tag ' + (proofOk ? 'tag--ok' : 'tag--fail');
    stateTag.textContent = proofOk ? 'Proof verified' : 'Needs review';
    status.textContent = 'Proof ready for a 30 second review. Just intonation ' + direction + ' model roughness by ' +
      roughPct.toFixed(1) + '% against 12-TET. The free bar keeps ' + fmtCents(chime.maxAbsCents) +
      ' cents of worst mode deviation while ' + chime.kept + ' modes remain inside Nyquist. Digest ' +
      patch.sha256.slice(0, 16) + '... ' + (verify.ok ? 'verified against the exact payload.' : 'did not verify.');
  }

  function wireJudgeDemo() {
    var btn = byId('judge-demo-run');
    if (btn) { btn.addEventListener('click', runJudgeDemo); }
  }

  function wireAcoustics() {
    if (!AC) { return; }
    var sel = byId('ac-preset');
    AC.PRESETS.forEach(function (p) { sel.appendChild(el('option', { value: p.id, text: p.label })); });
    sel.value = state.ac.preset;
    sel.addEventListener('change', function () { state.ac.preset = sel.value; renderAcoustics(); });

    var chordSel = byId('ac-chord');
    chordSel.value = state.ac.chord;
    chordSel.addEventListener('change', function () { state.ac.chord = chordSel.value; renderAcoustics(); });

    var rootIn = byId('ac-root');
    rootIn.value = String(state.ac.rootHz);
    rootIn.addEventListener('change', function () {
      var v = parseFloat(rootIn.value);
      if (isFinite(v) && v >= 40 && v <= 4000) { state.ac.rootHz = v; }
      else { rootIn.value = String(state.ac.rootHz); }
      renderAcoustics();
    });

    var countIn = byId('ac-count');
    countIn.value = String(state.ac.count);
    countIn.addEventListener('input', function () {
      var v = parseInt(countIn.value, 10);
      if (isFinite(v) && v >= 1 && v <= AC.MAX_COUNT) { state.ac.count = v; }
      renderAcoustics();
    });

    byId('acoustics-form').addEventListener('submit', function (e) { e.preventDefault(); });

    byId('ac-export-json').addEventListener('click', function () {
      byId('ac-export-out').textContent = JSON.stringify(acPatch(), null, 2);
    });
    byId('ac-export-csv').addEventListener('click', function () {
      byId('ac-export-out').textContent = AC.centTableCsv(acSelected(acAnalyses()));
    });
    byId('ac-export-md').addEventListener('click', function () {
      byId('ac-export-out').textContent = AC.briefMarkdown(acAnalyses(), acOptions());
    });
    byId('ac-export-download').addEventListener('click', function () {
      var patch = acPatch();
      var blob = new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = el('a', { href: url, download: 'chimeflow-acoustics-patch.json' });
      doc.body.appendChild(a);
      a.click();
      doc.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      byId('ac-export-out').textContent = 'Downloaded chimeflow-acoustics-patch.json with sha256 ' + patch.sha256 + '.';
    });

    byId('ac-verify-btn').addEventListener('click', function () {
      var out = byId('ac-verify-out');
      var text = byId('ac-verify-in').value;
      if (!text.trim()) {
        out.className = 'verdict verdict--block';
        out.textContent = 'Paste a patch first. The box is empty.';
        return;
      }
      var res = AC.verifyPatch(text);
      out.className = 'verdict ' + (res.ok ? 'verdict--ok' : 'verdict--block');
      out.textContent = res.ok
        ? 'Digest verified. sha256 ' + res.sha256.slice(0, 16) + '... matches the payload exactly.'
        : 'Verification failed. ' + res.errors.join(' ');
    });

    byId('ac-bookmark').addEventListener('click', writeBookmark);

    byId('ac-selftest-run').addEventListener('click', function () {
      renderAcSelfTests(AC.runSelfTests());
    });
  }

  function renderTraceHealth(trace) {
    var check = CF.validateTrace(trace);
    var stats = CF.analyzeTrace(trace);
    var integrity = byId('trace-integrity');
    integrity.className = 'mono ' + (check.ok ? 'integrity--ok' : 'integrity--bad');
    integrity.textContent = check.ok
      ? 'Ledger checks passed. ' + stats.attempts + ' attempts cost ' + fmtUsd(check.attemptsCostUsd) + ' and no step overlaps.'
      : 'Ledger issue. ' + check.errors.join(' ');
    var kv = byId('trace-metrics');
    clear(kv);
    [
      ['Delivered steps', String(stats.deliveredSteps) + ' of ' + stats.steps],
      ['Time on failed attempts', fmtMs(stats.wastedMs)],
      ['Share of attempt time wasted', (stats.wastedShare * 100).toFixed(1) + '%'],
      ['Successful first attempt channels', String(Object.keys(stats.byChannel).filter(function (id) { return stats.byChannel[id].successRate === 1; }).length)],
      ['Blocked reasons', String(stats.blockedChannels.length)],
      ['Human handoff', stats.handoff ? 'yes, at ' + fmtMs(stats.handoff.atMs) : 'no']
    ].forEach(function (row) {
      kv.appendChild(el('dt', { text: row[0] }));
      kv.appendChild(el('dd', { text: row[1] }));
    });
    var blocks = byId('trace-blocks');
    clear(blocks);
    if (!stats.blockedChannels.length) {
      blocks.appendChild(el('li', { text: 'No channel was blocked by policy in this run.' }));
    } else {
      stats.blockedChannels.forEach(function (b) {
        blocks.appendChild(el('li', null, [
          el('span', { 'class': 'tag', text: b.reason }),
          el('span', { 'class': 'mono', text: String(b.count) })
        ]));
      });
    }
  }

  function renderBench() {
    var sc = scenario();
    var ctx = context();
    var trace = CF.simulateConversationTrace(sc, { nowUtc: ctx.nowUtc, timeZone: ctx.timeZone, failures: ctx.failures, optedOut: ctx.optedOut, safetyOverride: ctx.safetyOverride, rates: ctx.rates, inputs: parseReplies(state.replies) });

    byId('scenario-summary').textContent = sc.title + '. ' + sc.org + '. ' + sc.summary;
    var quiet = CF.checkQuietHours(ctx.nowUtc, ctx.timeZone);
    var clock = byId('local-clock');
    clock.textContent = 'Recipient local time ' + quiet.localTime + '. ' + (quiet.quiet ? 'Inside quiet hours, voice and SMS are blocked.' : 'Inside the 08:00 to 21:00 window.');

    var outcome = trace.unreachable ? 'Unreachable' : (trace.handoff ? 'Human bridge' : humanize(trace.finalNode));
    var stats = byId('bench-stats');
    clear(stats);
    [
      { label: 'Total time', value: fmtMs(trace.totalMs) },
      { label: 'Cost, every attempt billed', value: fmtUsd(trace.totalCostUsd) },
      { label: 'Failovers', value: String(trace.failovers) },
      { label: 'Ended at', value: outcome, alert: trace.unreachable }
    ].forEach(function (s) {
      stats.appendChild(el('div', { 'class': 'stat' + (s.alert ? ' stat--alert' : '') }, [
        el('div', { 'class': 'stat__label', text: s.label }),
        el('div', { 'class': 'stat__value', text: s.value })
      ]));
    });

    showDag(byId('bench-dag'), trace);
    renderSteps(trace);
    renderTraceHealth(trace);
    byId('bench-live').textContent = 'Trace updated. ' + trace.steps.length + ' steps over ' + fmtMs(trace.totalMs) + ', ' + trace.failovers + ' failovers, ended at ' + outcome + '.';
    return trace;
  }

  function renderSteps(trace) {
    var list = byId('bench-steps');
    clear(list);
    var sc = scenario();
    trace.steps.forEach(function (s) {
      var node = sc.nodes[s.nodeId];
      var meta = el('div', { 'class': 'step__meta' });
      s.attempts.forEach(function (a) {
        var ok = a.status === 'delivered';
        var cls = a.channel === CF.BRIDGE.id ? 'tag tag--human' : (ok ? 'tag tag--ok' : 'tag tag--fail');
        meta.appendChild(el('span', { 'class': cls, text: channelShort(a.channel) + ' ' + a.status.replace('_', ' ') + ', ' + fmtMs(a.startMs) + ' to ' + fmtMs(a.endMs) }));
      });
      s.blocked.forEach(function (b) {
        meta.appendChild(el('span', { 'class': 'tag tag--fail', text: channelShort(b.channel) + ' blocked, ' + b.reasons.join(', ') }));
      });
      if (s.smsAudit) {
        meta.appendChild(el('span', { 'class': 'tag', text: 'SMS ' + s.smsAudit.encoding + ', ' + s.smsAudit.segments + (s.smsAudit.segments === 1 ? ' segment' : ' segments') }));
      }
      if (s.input) {
        var res = s.result;
        var label = 'Reply ' + s.input.raw + (res ? ', ' + res.reason : '');
        meta.appendChild(el('span', { 'class': res && res.matched ? 'tag tag--good' : 'tag', text: label }));
      }
      var shown = s.deliveredOn && CF.CHANNELS[s.deliveredOn] ? CF.renderNodeText(node, s.deliveredOn) : node.text;
      list.appendChild(el('li', { 'class': 'step' }, [
        el('div', null, [
          el('div', { 'class': 'step__title', text: humanize(s.nodeId) }),
          el('div', { 'class': 'step__text', text: shown }),
          meta
        ])
      ]));
    });
    if (trace.warnings.length) {
      list.appendChild(el('li', { 'class': 'step' }, [
        el('div', null, [el('div', { 'class': 'step__title', text: 'Warnings' }), el('div', { 'class': 'step__text', text: trace.warnings.join(' ') })])
      ]));
    }
  }

  /* ---------- inspector ---------- */

  function renderInspector() {
    var ctx = context();
    var audit = CF.auditMessagePayload(state.message, { nowUtc: ctx.nowUtc, timeZone: ctx.timeZone, optedOut: ctx.optedOut.indexOf('PINPOINT_SMS') !== -1, rates: state.rates });
    var orig = audit.original;

    var masked = byId('masked');
    clear(masked);
    var pos = 0;
    audit.findings.forEach(function (f) {
      if (f.start > pos) { masked.appendChild(doc.createTextNode(state.message.slice(pos, f.start))); }
      masked.appendChild(el('span', { 'class': 'mask', text: f.mask }));
      pos = f.end;
    });
    if (pos < state.message.length) { masked.appendChild(doc.createTextNode(state.message.slice(pos))); }
    if (!state.message) { masked.textContent = 'Nothing to send yet.'; }

    var list = byId('findings');
    clear(list);
    if (!audit.findings.length) {
      list.appendChild(el('li', { text: 'No sensitive values found.' }));
    } else {
      audit.findings.forEach(function (f) {
        list.appendChild(el('li', null, [el('span', { 'class': 'tag', text: f.type }), el('span', { 'class': 'mono', text: f.mask })]));
      });
    }

    var sms = audit.sms;
    var meter = byId('meter');
    clear(meter);
    meter.appendChild(el('div', { 'class': 'meter__cell' }, [el('span', { 'class': 'meter__big', text: orig.encoding }), el('span', { 'class': 'meter__label', text: 'encoding of what you typed' })]));
    meter.appendChild(el('div', { 'class': 'meter__cell' }, [el('span', { 'class': 'meter__big', text: String(sms.segments) }), el('span', { 'class': 'meter__label', text: sms.segments === 1 ? 'segment after masking' : 'segments after masking' })]));
    meter.appendChild(el('div', { 'class': 'meter__cell' }, [el('span', { 'class': 'meter__big', text: String(sms.units) + '/' + (sms.segments > 1 ? sms.multipartLimit * sms.segments : sms.singleLimit) }), el('span', { 'class': 'meter__label', text: 'units used' })]));

    var segBox = byId('segments');
    clear(segBox);
    sms.segmentTexts.forEach(function (segText, i) {
      var unitsInSeg = CF.analyzeSms(segText).units;
      var cap = sms.segments === 1 ? sms.singleLimit : sms.multipartLimit;
      var pct = Math.min(100, Math.round((unitsInSeg / cap) * 100));
      var seg = el('div', { 'class': 'segment' + (sms.encoding === 'UCS-2' ? ' segment--ucs' : ''), title: 'Segment ' + (i + 1) + ': ' + unitsInSeg + ' of ' + cap + ' units' });
      seg.appendChild(el('div', { 'class': 'segment__fill', style: 'width:' + pct + '%' }));
      seg.appendChild(el('span', { 'class': 'segment__text', text: (sms.segments > 1 ? 'Segment ' + (i + 1) + '  ' : '') + unitsInSeg + '/' + cap }));
      segBox.appendChild(seg);
    });

    var kv = byId('sms-kv');
    clear(kv);
    [
      ['Characters', String(sms.characters)],
      ['Single message limit', String(sms.singleLimit) + ' units'],
      ['Multipart limit per segment', String(sms.multipartLimit) + ' units'],
      ['Cost per message', fmtUsd(audit.cost.perMessage)],
      ['Cost per 10,000 messages', fmtUsd(audit.cost.per10k)]
    ].forEach(function (row) {
      kv.appendChild(el('dt', { text: row[0] }));
      kv.appendChild(el('dd', { text: row[1] }));
    });

    var forcing = byId('forcing');
    clear(forcing);
    orig.forcingChars.forEach(function (fc) {
      forcing.appendChild(el('span', { 'class': 'codepoint', title: 'This character is not in GSM-7' }, [el('strong', { text: fc.char }), el('span', { text: fc.codepoint })]));
    });
    if (orig.extendedChars.length) {
      forcing.appendChild(el('span', { 'class': 'tag', text: 'Extension characters cost 2 units each: ' + orig.extendedChars.join(' ') }));
    }

    var inbound = CF.detectOptOut(byId('inbound').value);
    var oo = byId('optout-result');
    oo.className = 'verdict ' + (inbound.optOut ? 'verdict--block' : 'verdict--ok');
    oo.textContent = inbound.optOut ? 'Opt-out keyword "' + inbound.keyword + '". Stop texting this number and send one confirmation.' : (inbound.help ? 'Help keyword "' + inbound.keyword + '". Reply with program info and a way to opt out.' : 'Not an opt-out keyword. The reply goes to the conversation.');

    var tc = byId('tcpa-result');
    tc.className = 'verdict ' + (audit.blocked ? 'verdict--block' : 'verdict--ok');
    var blockIssues = audit.issues.filter(function (i) { return i.severity === 'block'; });
    tc.textContent = blockIssues.length ? 'Send blocked. ' + blockIssues.map(function (i) { return i.message; }).join(' ') : 'Send allowed at the bench clock (' + (audit.quiet ? audit.quiet.localTime : 'n/a') + ' recipient local time).';
  }

  /* ---------- simulator ---------- */

  var audio = { ctx: null, failed: false };

  function playTone(key) {
    var f = CF.dtmfFrequencies(key);
    var label = byId('sim-tone');
    if (!f) { return; }
    state.signalKey = key;
    renderSignal();
    label.textContent = 'Key ' + key + ' plays ' + f[0] + ' Hz plus ' + f[1] + ' Hz.';
    if (!byId('sim-sound').checked || audio.failed) { return; }
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) { audio.failed = true; label.textContent += ' Audio is not available in this browser.'; return; }
    try {
      if (!audio.ctx) { audio.ctx = new Ctor(); }
      if (audio.ctx.state === 'suspended') { audio.ctx.resume(); }
      var now = audio.ctx.currentTime;
      var gain = audio.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.25, now + 0.01);
      gain.gain.setValueAtTime(0.25, now + 0.15);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      gain.connect(audio.ctx.destination);
      f.forEach(function (hz) {
        var osc = audio.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = hz;
        osc.connect(gain);
        osc.start(now);
        osc.stop(now + 0.22);
      });
    } catch (err) {
      audio.failed = true;
      label.textContent += ' Audio could not start.';
    }
  }

  function simLog(who, text) {
    state.sim.log.push({ who: who, text: text });
  }

  function simStart() {
    var sc = scenario();
    state.sim = { session: CF.createSession(sc), log: [], clockMs: 0, notes: 0 };
    simDeliver();
    renderSim();
  }

  function simDeliver() {
    var sim = state.sim;
    var sc = scenario();
    var guard = 0;
    while (guard++ < 4) {
      var node = sc.nodes[sim.session.nodeId];
      var ctx = context();
      var d = CF.planDelivery(sc, node, ctx, sim.clockMs);
      if (d.deliveredOn) {
        var shown = CF.renderNodeText(node, d.deliveredOn);
        var how = d.attempts.length > 1 || d.blocked.length ? ' after ' + d.blocked.map(function (b) { return channelShort(b.channel) + ' blocked (' + b.reasons.join(', ') + ')'; }).concat(d.attempts.filter(function (a) { return a.status !== 'delivered'; }).map(function (a) { return channelShort(a.channel) + ' ' + a.status.replace('_', ' '); })).join(', ') : '';
        simLog('System via ' + channelShort(d.deliveredOn), shown + (how ? ' [delivered' + how + ']' : ''));
        sim.channel = d.deliveredOn;
        sim.clockMs = d.endMs;
        if (node.kind === 'bridge') {
          simLog('System', 'Chime SDK CallAndBridge connects the call to the ' + node.bridgeTo + '. A person takes over here.');
        }
        return;
      }
      simLog('System', 'No channel could deliver "' + humanize(node.id) + '".');
      sim.channel = null;
      if (node.kind === 'bridge' || sim.session.escalated === 'undeliverable') { sim.session = Object.assign({}, sim.session, { done: true, unreachable: true }); return; }
      sim.session = CF.escalateSession(sim.session, sc, 'undeliverable');
    }
  }

  function simInput(ev, shown) {
    var sim = state.sim;
    var sc = scenario();
    if (!sim || sim.session.done) { return; }
    var node = sc.nodes[sim.session.nodeId];
    if (!node.options) { return; }
    simLog('You', shown);
    var adv = CF.advance(sim.session, ev, sc);
    sim.session = adv.session;
    sim.clockMs += ev.type === 'timeout' ? CF.NO_RESPONSE_MS : CF.RESPONSE_MS;
    simLog('Engine', adv.result.reason + (adv.result.escalated ? ' (escalated: ' + adv.result.escalated.replace(/_/g, ' ') + ')' : ''));
    if (adv.session.nodeId !== node.id || adv.session.done) { simDeliver(); }
    renderSim();
  }

  function renderSim() {
    var sim = state.sim;
    var sc = scenario();
    var node = sc.nodes[sim.session.nodeId];
    var awaiting = !!node.options && !sim.session.done;
    var channelId = sim.channel;

    var chan = byId('sim-channel');
    chan.textContent = channelId ? channelShort(channelId) : 'No channel';
    byId('sim-node').textContent = node.id;
    byId('sim-prompt').textContent = channelId ? CF.renderNodeText(node, channelId) : node.text;

    var keypad = byId('keypad');
    var buttons = keypad.children;
    for (var i = 0; i < buttons.length; i++) { buttons[i].disabled = !awaiting; }
    byId('sim-text').disabled = !awaiting;
    byId('sim-send').disabled = !awaiting;
    byId('sim-timeout').disabled = !awaiting;

    var path = byId('sim-path');
    clear(path);
    sim.session.history.forEach(function (id, i) {
      var last = i === sim.session.history.length - 1;
      var cls = 'path__node' + (last ? (sim.session.escalated ? ' path__node--escalated' : ' path__node--current') : '');
      path.appendChild(el('li', null, [el('span', { 'class': cls, text: id })]));
    });

    var log = byId('sim-log');
    clear(log);
    sim.log.forEach(function (entry) {
      log.appendChild(el('li', null, [el('span', { 'class': 'log__who', text: entry.who }), doc.createTextNode(entry.text)]));
    });
    log.scrollTop = log.scrollHeight;
  }

  function buildKeypad() {
    var keypad = byId('keypad');
    clear(keypad);
    CF.DTMF_KEYS.forEach(function (k) {
      var btn = el('button', { type: 'button', 'class': 'keypad__key', 'aria-label': k === '*' ? 'Star' : (k === '#' ? 'Pound' : 'Digit ' + k), 'data-key': k }, [
        doc.createTextNode(k),
        el('small', { 'aria-hidden': 'true', text: KEY_LETTERS[k] || ' ' })
      ]);
      btn.addEventListener('click', function () { pressKey(k); });
      keypad.appendChild(btn);
    });
  }

  function pressKey(k) {
    playTone(k);
    simInput({ type: 'digit', value: k }, 'Pressed ' + k);
  }

  /* ---------- export ---------- */

  var TABS = [
    { id: 'sma', label: 'SMA actions', pick: function (b) { return b.sipMediaApplication; }, file: 'sma-actions.json' },
    { id: 'audio', label: 'Audio file variant', pick: function (b) { return b.playAudioVariant; }, file: 'sma-audio-variant.json' },
    { id: 'bridge', label: 'Human bridge', pick: function (b) { return b.humanBridge; }, file: 'human-bridge.json' },
    { id: 'mute', label: 'Mute during review', pick: function (b) { return b.muteWhileReview; }, file: 'mute-attendee.json' },
    { id: 'sms', label: 'SMS v2', pick: function (b) { return b.smsV2; }, file: 'send-text-message.json' },
    { id: 'email', label: 'SES v2', pick: function (b) { return b.sesV2; }, file: 'ses-send-email.json' },
    { id: 'create', label: 'Create SMA', pick: function (b) { return b.createSipMediaApplication; }, file: 'create-sip-media-application.json' },
    { id: 'lambda', label: 'Lambda scaffold', pick: function (b) { return b.lambdaHandler; }, file: 'handler.js' }
  ];

  function currentBundle() {
    return CF.exportAwsCdsBundle(scenario(), { rates: state.rates });
  }

  function renderExport() {
    var bundle = currentBundle();
    var check = CF.validateBundle(bundle);
    var tabsHost = byId('export-tabs');
    clear(tabsHost);
    TABS.forEach(function (t) {
      var selected = t.id === state.exportTab;
      var btn = el('button', { type: 'button', role: 'tab', 'class': 'tab', id: 'tab-' + t.id, 'aria-selected': selected ? 'true' : 'false', 'aria-controls': 'export-panel', tabindex: selected ? '0' : '-1', text: t.label });
      btn.addEventListener('click', function () { state.exportTab = t.id; renderExport(); });
      btn.addEventListener('keydown', function (e) {
        var idx = TABS.indexOf(t);
        var next = null;
        if (e.key === 'ArrowRight') { next = TABS[(idx + 1) % TABS.length]; }
        else if (e.key === 'ArrowLeft') { next = TABS[(idx + TABS.length - 1) % TABS.length]; }
        else if (e.key === 'Home') { next = TABS[0]; }
        else if (e.key === 'End') { next = TABS[TABS.length - 1]; }
        if (next) { e.preventDefault(); state.exportTab = next.id; renderExport(); var nb = byId('tab-' + next.id); if (nb && nb.focus) { nb.focus(); } }
      });
      tabsHost.appendChild(btn);
    });
    var tab = TABS.filter(function (t) { return t.id === state.exportTab; })[0];
    byId('export-panel').setAttribute('aria-labelledby', 'tab-' + tab.id);
    var payload = tab.pick(bundle);
    var text = payload == null ? 'This scenario has no matching step for this target.' : (typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2));
    byId('export-code').textContent = text;
    byId('export-status').textContent = check.ok ? 'Required-field check passed for every template.' : 'Check failed. ' + check.errors.join(' ');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return Promise.reject(new Error('Clipboard unavailable'));
  }

  function wireExport() {
    byId('export-copy').addEventListener('click', function () {
      var text = byId('export-code').textContent;
      var status = byId('export-status');
      copyText(text).then(function () { status.textContent = 'Copied.'; }, function () { status.textContent = 'Copy is blocked here. Select the text and copy it by hand.'; });
    });
    byId('export-download').addEventListener('click', function () {
      var bundle = currentBundle();
      var blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = el('a', { href: url, download: 'chimeflow-' + scenario().id + '-bundle.json' });
      doc.body.appendChild(a);
      a.click();
      doc.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
  }

  /* ---------- controls ---------- */

  function findLocalTime(sc, tz, targetMinutes) {
    var base = new Date(sc.sendUtc).getTime();
    for (var m = 0; m < 24 * 60; m += 15) {
      var candidate = new Date(base + m * 60000);
      var c = CF.localClock(candidate, tz);
      if (c.minutes === targetMinutes) { return candidate.toISOString(); }
    }
    return sc.sendUtc;
  }

  function applyScenarioDefaults() {
    var sc = scenario();
    state.sendUtc = toLocalInput(sc.sendUtc);
    state.timeZone = sc.timeZone;
    state.replies = sc.defaultInputs.join(', ');
    state.failures = {};
    state.optedOutSms = false;
    state.safetyOverride = false;
    syncControls();
  }

  function syncControls() {
    byId('scenario').value = state.scenarioId;
    byId('send-utc').value = state.sendUtc;
    byId('time-zone').value = state.timeZone;
    byId('replies').value = state.replies;
    byId('opt-out-sms').checked = state.optedOutSms;
    byId('safety-override').checked = state.safetyOverride;
    CF.CHANNEL_IDS.forEach(function (id) { byId('fail-' + id).value = state.failures[id] || ''; });
  }

  function refreshAll(restartSim) {
    renderBench();
    renderInspector();
    renderExport();
    if (restartSim || !state.sim) { simStart(); } else { renderSim(); }
  }

  function wireControls() {
    var select = byId('scenario');
    CF.SCENARIOS.forEach(function (sc) { select.appendChild(el('option', { value: sc.id, text: sc.label })); });
    CF.CHANNEL_IDS.forEach(function (id) {
      var s = byId('fail-' + id);
      FAILURE_MODES.forEach(function (m) { s.appendChild(el('option', { value: m.value, text: m.label })); });
      s.addEventListener('change', function () {
        if (s.value) { state.failures[id] = s.value; } else { delete state.failures[id]; }
        refreshAll(true);
      });
    });
    select.addEventListener('change', function () {
      state.scenarioId = select.value;
      applyScenarioDefaults();
      refreshAll(true);
    });
    byId('send-utc').addEventListener('change', function () { state.sendUtc = byId('send-utc').value || state.sendUtc; refreshAll(true); });
    byId('time-zone').addEventListener('change', function () { state.timeZone = byId('time-zone').value; refreshAll(true); });
    byId('replies').addEventListener('input', function () { state.replies = byId('replies').value; renderBench(); });
    byId('opt-out-sms').addEventListener('change', function () { state.optedOutSms = byId('opt-out-sms').checked; refreshAll(true); });
    byId('safety-override').addEventListener('change', function () { state.safetyOverride = byId('safety-override').checked; refreshAll(true); });
    byId('preset-day').addEventListener('click', function () {
      state.sendUtc = toLocalInput(findLocalTime(scenario(), state.timeZone, 12 * 60));
      syncControls(); refreshAll(true);
    });
    byId('preset-night').addEventListener('click', function () {
      state.sendUtc = toLocalInput(findLocalTime(scenario(), state.timeZone, 22 * 60 + 15));
      syncControls(); refreshAll(true);
    });
    byId('bench-form').addEventListener('submit', function (e) { e.preventDefault(); });

    var msg = byId('msg');
    msg.value = state.message;
    msg.addEventListener('input', function () { state.message = msg.value; renderInspector(); });
    var insert = function (s) { state.message = msg.value + s; msg.value = state.message; renderInspector(); };
    byId('add-quote').addEventListener('click', function () { insert(' Don' + String.fromCharCode(0x2019) + 't be late.'); });
    byId('add-emoji').addEventListener('click', function () { insert(' ' + String.fromCodePoint(0x1F600)); });
    byId('add-brace').addEventListener('click', function () { insert(' {ref}'); });
    byId('add-long').addEventListener('click', function () {
      insert(' Please bring your insurance card, a photo ID and the forms from your last visit. Arrive ten minutes early so the front desk can check you in.');
    });
    byId('rate-seg').value = String(state.rates.smsPerSegment);
    byId('rate-carrier').value = String(state.rates.carrierFeePerSegment);
    var rateInput = function (id, key) {
      byId(id).addEventListener('input', function () {
        var v = parseFloat(byId(id).value);
        state.rates[key] = isFinite(v) && v >= 0 ? v : 0;
        refreshAll(false);
      });
    };
    rateInput('rate-seg', 'smsPerSegment');
    rateInput('rate-carrier', 'carrierFeePerSegment');
    byId('inbound').addEventListener('input', renderInspector);

    byId('sim-send').addEventListener('click', function () {
      var input = byId('sim-text');
      var v = input.value.trim();
      if (!v) { return; }
      input.value = '';
      simInput({ type: 'text', value: v }, v);
    });
    byId('sim-text').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); byId('sim-send').click(); } });
    byId('sim-timeout').addEventListener('click', function () { simInput({ type: 'timeout' }, 'No answer'); });
    byId('sim-restart').addEventListener('click', function () { simStart(); });
    byId('phone').addEventListener('keydown', function (e) {
      var tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea') { return; }
      if (CF.DTMF_KEYS.indexOf(e.key) !== -1 && state.sim && !state.sim.session.done) { pressKey(e.key); }
    });
  }

  function renderHero() {
    var sc = CF.getScenario('clinic-reschedule');
    var trace = CF.simulateConversationTrace(sc, { failures: { CHIME_PSTN_VOICE: 'timeout' }, inputs: ['3'] });
    showDag(byId('hero-dag'), trace);
  }

  function wireDagResize() {
    if (!compactQuery) { return; }
    var redraw = function () { dagHosts.forEach(function (h) { drawDag(h.host, h.trace); }); };
    if (compactQuery.addEventListener) { compactQuery.addEventListener('change', redraw); }
    else if (compactQuery.addListener) { compactQuery.addListener(redraw); }
  }

  function init() {
    wireDagResize();
    wireControls();
    buildKeypad();
    wireExport();
    wireSignalLab();
    applyAcBookmark();
    wireAcoustics();
    wireJudgeDemo();
    applyScenarioDefaults();
    renderHero();
    refreshAll(true);
    renderSignal();
    renderAcoustics();
  }

  init();
})();
