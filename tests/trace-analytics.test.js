'use strict';
/*
 * Trace analytics tests. analyzeTrace, validateTrace and compareTraces are
 * the consistency layer over the same planning fixtures that produce the
 * simulated conversation. Every scenario in the box must self check clean.
 */
const test = require('node:test');
const assert = require('node:assert');
const CF = require('../engine.js');

const clinic = () => CF.getScenario('clinic-reschedule');

/* ---------- analyzeTrace ---------- */

test('every shipped scenario produces a trace that validates', () => {
  CF.SCENARIOS.forEach((sc) => {
    const check = CF.validateTrace(CF.simulateConversationTrace(sc));
    assert.ok(check.ok, sc.id + ': ' + check.errors.join('; '));
  });
});

test('a healthy trace reports one attempt per step and no waste', () => {
  const stats = CF.analyzeTrace(CF.simulateConversationTrace(clinic()));
  assert.strictEqual(stats.steps, 3);
  assert.strictEqual(stats.attempts, stats.steps);
  assert.strictEqual(stats.deliveredSteps, stats.steps);
  assert.strictEqual(stats.wastedMs, 0);
  assert.strictEqual(stats.wastedShare, 0);
  assert.strictEqual(stats.failovers, 0);
});

test('per channel rows exist for all five channels plus the bridge', () => {
  const stats = CF.analyzeTrace(CF.simulateConversationTrace(clinic()));
  CF.CHANNEL_IDS.concat([CF.BRIDGE.id]).forEach((id) => {
    assert.ok(stats.byChannel[id], id);
  });
});

test('a delivered channel shows a success rate of one', () => {
  const trace = CF.simulateConversationTrace(clinic());
  const stats = CF.analyzeTrace(trace);
  const used = new Set(trace.steps.map((s) => s.deliveredOn).filter(Boolean));
  used.forEach((id) => assert.strictEqual(stats.byChannel[id].successRate, 1));
});

test('an unused channel has a null success rate', () => {
  const stats = CF.analyzeTrace(CF.simulateConversationTrace(clinic()));
  assert.strictEqual(stats.byChannel.CHIME_WEBRTC.attempts, 0);
  assert.strictEqual(stats.byChannel.CHIME_WEBRTC.successRate, null);
});

test('breaking voice turns failed time into wasted share and failovers', () => {
  const trace = CF.simulateConversationTrace(clinic(), { failures: { CHIME_PSTN_VOICE: 'timeout' } });
  const stats = CF.analyzeTrace(trace);
  assert.strictEqual(stats.failovers, 2);
  assert.ok(stats.wastedMs > 0);
  assert.ok(stats.wastedShare > 0.5);
  assert.ok(stats.byChannel.CHIME_PSTN_VOICE.failed >= 2);
  assert.strictEqual(stats.deliveredSteps, stats.steps);
});

test('opt out blocks SMS and counts the reason once per step', () => {
  const trace = CF.simulateConversationTrace(clinic(), { optedOut: ['PINPOINT_SMS'] });
  const stats = CF.analyzeTrace(trace);
  const reasons = stats.blockedChannels.map((b) => b.reason);
  assert.ok(reasons.includes('recipient opted out'), JSON.stringify(stats.blockedChannels));
});

test('quiet hours are normalised into one blocked reason', () => {
  const trace = CF.simulateConversationTrace(clinic(), {
    nowUtc: '2026-10-26T03:15:00Z',
    timeZone: 'America/New_York'
  });
  const stats = CF.analyzeTrace(trace);
  const quiet = stats.blockedChannels.filter((b) => b.reason === 'quiet hours');
  assert.ok(quiet.length === 1);
});

test('analyse copes with an empty trace object', () => {
  const stats = CF.analyzeTrace({});
  assert.strictEqual(stats.steps, 0);
  assert.strictEqual(stats.attempts, 0);
  assert.strictEqual(stats.wastedShare, 0);
  assert.strictEqual(stats.totalCostUsd, 0);
});

test('total cost matches the attempt ledger', () => {
  const trace = CF.simulateConversationTrace(clinic());
  const stats = CF.analyzeTrace(trace);
  assert.ok(Math.abs(stats.totalCostUsd - trace.totalCostUsd) < 0.00001);
});

/* ---------- validateTrace ---------- */

test('a step that claims delivery with no delivered attempt is caught', () => {
  const bad = {
    totalMs: 100, totalCostUsd: 0, failovers: 0,
    steps: [{ id: 'x', startMs: 0, endMs: 100, deliveredOn: 'PINPOINT_SMS', attempts: [] }]
  };
  const check = CF.validateTrace(bad);
  assert.strictEqual(check.ok, false);
  assert.match(check.errors.join(' '), /no delivered attempt/);
});

test('a step naming the wrong delivered channel is caught', () => {
  const bad = {
    totalMs: 100, totalCostUsd: 0, failovers: 0,
    steps: [{
      id: 'x', startMs: 0, endMs: 100, deliveredOn: 'PINPOINT_SMS',
      attempts: [{ channel: 'SES_EMAIL', startMs: 0, endMs: 100, status: 'delivered', costUsd: 0, attempt: 1 }]
    }]
  };
  const check = CF.validateTrace(bad);
  assert.match(check.errors.join(' '), /wrong delivered channel/);
});

test('overlapping steps are caught', () => {
  const bad = {
    totalMs: 300, totalCostUsd: 0, failovers: 0,
    steps: [
      { id: 'a', startMs: 0, endMs: 200, attempts: [] },
      { id: 'b', startMs: 150, endMs: 300, attempts: [] }
    ]
  };
  assert.match(CF.validateTrace(bad).errors.join(' '), /overlaps/);
});

test('a negative attempt duration is caught', () => {
  const bad = {
    totalMs: 100, totalCostUsd: 0, failovers: 0,
    steps: [{ id: 'a', startMs: 0, endMs: 100, attempts: [{ channel: 'PINPOINT_SMS', startMs: 50, endMs: 40, status: 'failed', costUsd: 0 }] }]
  };
  assert.match(CF.validateTrace(bad).errors.join(' '), /negative attempt duration/);
});

test('a total cost that drifts from the ledger is caught', () => {
  const bad = {
    totalMs: 100, totalCostUsd: 1, failovers: 0,
    steps: [{ id: 'a', startMs: 0, endMs: 100, attempts: [{ channel: 'PINPOINT_SMS', startMs: 0, endMs: 100, status: 'delivered', costUsd: 0.5 }] }]
  };
  assert.match(CF.validateTrace(bad).errors.join(' '), /does not match/);
});

test('a trace that does not start at zero is caught', () => {
  const bad = {
    totalMs: 100, totalCostUsd: 0, failovers: 0,
    steps: [{ id: 'a', startMs: 10, endMs: 100, attempts: [] }]
  };
  assert.match(CF.validateTrace(bad).errors.join(' '), /does not start at 0/);
});

test('malformed traces report errors instead of throwing', () => {
  for (const bad of [null, undefined, {}, { steps: null }, { steps: 'x' }, [], 'str', 42]) {
    const r = CF.validateTrace(bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.length > 0);
  }
  assert.strictEqual(CF.validateTrace({ steps: [] }).ok, true);
  const nullStep = CF.validateTrace({ steps: [null] });
  assert.strictEqual(nullStep.ok, false);
  const badAttempt = CF.validateTrace({ steps: [{ attempts: [null] }] });
  assert.strictEqual(badAttempt.ok, false);
});

test('analyzeTrace and compareTraces survive malformed input', () => {
  for (const bad of [null, { steps: 'x' }, { steps: [null] }, { steps: [{ attempts: 'x' }] }]) {
    const a = CF.analyzeTrace(bad);
    assert.strictEqual(a.steps >= 0, true);
    const c = CF.compareTraces(bad, bad);
    assert.strictEqual(typeof c.addedMs, 'number');
  }
});

/* ---------- compareTraces ---------- */

test('a voice outage adds delay, cost and failovers', () => {
  const healthy = CF.simulateConversationTrace(clinic());
  const degraded = CF.simulateConversationTrace(clinic(), { failures: { CHIME_PSTN_VOICE: 'timeout' } });
  const d = CF.compareTraces(healthy, degraded);
  assert.ok(d.addedMs > 0);
  assert.ok(d.addedCostUsd > 0);
  assert.strictEqual(d.addedFailovers, 2);
  assert.strictEqual(d.unreachableDegraded, false);
});

test('comparing a trace to itself yields a zero delta', () => {
  const trace = CF.simulateConversationTrace(clinic());
  const d = CF.compareTraces(trace, trace);
  assert.strictEqual(d.addedMs, 0);
  assert.strictEqual(d.addedCostUsd, 0);
  assert.strictEqual(d.addedFailovers, 0);
});
