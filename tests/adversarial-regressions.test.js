/* Regression coverage for the adversarial audit findings. Each test maps to a
 * reproduced defect: non-finite DTMF frames failing open, apostrophe and
 * inflection evasion of red-flag matching, quadratic email scanning, raw-context
 * crashes in the routing API, malformed trace inputs, the case sensitive
 * timeout sentinel, and silent unknown failure modes. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const E = require('../engine.js');
const S = require('../signal.js');

const scenario = E.getScenario('clinic-reschedule');

/* ---------- 1: analyzeDtmf fails closed on non-finite samples ---------- */

test('a single Infinity in a valid tone frame forces rejection', () => {
  const frame = S.synthesizeDtmf('5');
  frame.samples[100] = Infinity;
  const r = S.analyzeDtmf(frame.samples);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.key, null);
  assert.match(r.reason, /non-finite/);
});

test('all Infinity and all NaN frames are rejected, never decoded', () => {
  for (const fill of [Infinity, -Infinity, NaN]) {
    const r = S.analyzeDtmf(new Float32Array(320).fill(fill));
    assert.strictEqual(r.ok, false, `fill ${fill}`);
    assert.strictEqual(r.key, null);
  }
});

test('non-finite detection thresholds throw instead of disabling every gate', () => {
  const silence = new Float32Array(320);
  assert.throws(() => S.analyzeDtmf(silence, { minEnergy: null }), RangeError);
  assert.throws(() => S.analyzeDtmf(silence, { peakRatio: NaN }), RangeError);
  assert.throws(() => S.analyzeDtmf(silence, { maxTwistDb: Infinity }), RangeError);
  const ok = S.analyzeDtmf(silence);
  assert.strictEqual(ok.ok, false, 'silence must stay rejected under default thresholds');
});

test('synthesis rejects infinite duration and sample rate', () => {
  assert.throws(() => S.synthesizeDtmf('5', { durationMs: Infinity }), RangeError);
  assert.throws(() => S.synthesizeDtmf('5', { sampleRate: Infinity }), RangeError);
});

/* ---------- 2: red-flag matching survives apostrophes and plurals ---------- */

function finalNode(text) {
  const t = E.simulateConversationTrace(scenario, { inputs: [text] });
  return t.finalNode;
}

test('a smart apostrophe cannot sneak a red flag past the matcher', () => {
  assert.strictEqual(finalNode('I can’t breathe, I want to confirm'), 'nurse_bridge');
});

test('a dropped apostrophe still matches the red flag', () => {
  assert.strictEqual(finalNode('I cant breathe'), 'nurse_bridge');
});

test('a plural inflection still matches the red flag stem', () => {
  assert.strictEqual(finalNode('I have chest pains'), 'nurse_bridge');
});

test('ordinary confirmations still route to the booking branch', () => {
  assert.strictEqual(finalNode('I want to confirm the visit'), 'confirmed');
});

test('apostrophes and plurals together still escalate', () => {
  assert.strictEqual(finalNode('my chest hurts and I can’t breathe'), 'nurse_bridge');
});

/* ---------- 3: detectPii stays linear on long alphanumeric runs ---------- */

test('detectPii on a 40k character run stays under 200 ms', () => {
  const long = 'card ' + '4'.repeat(40000) + ' end';
  const t0 = Date.now();
  E.detectPii(long);
  assert.ok(Date.now() - t0 < 200, 'scan should stay linear');
});

test('detectPii still finds real email addresses', () => {
  const found = E.detectPii('reach me at nurse@clinic.org please');
  assert.ok(found.some((f) => f.type === 'EMAIL' && f.value === 'nurse@clinic.org'));
});

test('detectPii flags an email token buried in a long run', () => {
  const found = E.detectPii('a'.repeat(500) + 'token@example.com' + 'b'.repeat(500));
  assert.ok(found.some((f) => f.type === 'EMAIL'));
});

/* ---------- 4: routing API normalizes partial contexts ---------- */

test('evaluateRoutingPolicy accepts raw and partial contexts', () => {
  for (const ctx of [undefined, null, {}, { nowUtc: '2026-11-20T15:00:00Z' },
    { nowUtc: '2026-11-20T15:00:00Z', consent: { voice: true } },
    { nowUtc: '2026-11-20T15:00:00Z', down: [], optedOut: [] }]) {
    const r = E.evaluateRoutingPolicy(scenario, ctx, 'greet');
    assert.ok(r.chosen, `ctx ${JSON.stringify(ctx)}`);
  }
});

test('planDelivery accepts raw contexts and rejects nothing loudly', () => {
  const node = scenario.nodes[scenario.start];
  for (const ctx of [undefined, null, {}]) {
    const d = E.planDelivery(scenario, node, ctx, 0);
    assert.ok(d.deliveredOn, 'should deliver through the first allowed channel');
  }
});

test('planDelivery returns an empty plan for a missing node', () => {
  const d = E.planDelivery(scenario, null, {}, 0);
  assert.deepStrictEqual(d.attempts, []);
  assert.strictEqual(d.deliveredOn, null);
});

/* ---------- 5: trace API tolerates malformed inputs ---------- */

test('simulateConversationTrace treats non-array inputs as the default script', () => {
  for (const inputs of ['12', 5, {}, null]) {
    const t = E.simulateConversationTrace(scenario, { inputs });
    assert.ok(t.steps.length > 0, `inputs ${JSON.stringify(inputs)}`);
  }
});

test('advance tolerates null session and null event', () => {
  const noSession = E.advance(null, { type: 'text', value: 'hi' }, scenario);
  assert.match(noSession.result.reason, /no active session/);
  const session = { scenarioId: scenario.id, nodeId: scenario.start, invalid: 0, done: false, history: [scenario.start] };
  const noEvent = E.advance(session, null, scenario);
  assert.match(noEvent.result.reason, /unknown event type/);
});

/* ---------- 6: the timeout sentinel is case and space tolerant ---------- */

test('timeout spelled any way follows the timeout branch', () => {
  for (const raw of ['timeout', 'Timeout', 'TIMEOUT', ' timeout ']) {
    const t = E.simulateConversationTrace(scenario, { inputs: [raw, '1'] });
    assert.match(t.steps[0].result.reason, /timeout branch/, `input ${JSON.stringify(raw)}`);
  }
});

/* ---------- 7: unknown failure modes warn instead of silently delivering ---------- */

test('an unknown failure mode is dropped and surfaced as a warning', () => {
  const t = E.simulateConversationTrace(scenario, {
    failures: { CHIME_PSTN_VOICE: 'bogus' }, inputs: ['1']
  });
  assert.ok(t.warnings.some((w) => /Unknown failure mode/.test(w)));
});

test('a miscapitalized failure mode is dropped and warned about', () => {
  const t = E.simulateConversationTrace(scenario, {
    failures: { CHIME_PSTN_VOICE: 'TIMEOUT' }, inputs: ['1']
  });
  assert.ok(t.warnings.some((w) => /Unknown failure mode/.test(w)));
});

test('a real failure mode still injects without warnings', () => {
  const t = E.simulateConversationTrace(scenario, {
    failures: { CHIME_PSTN_VOICE: 'timeout' }, inputs: ['1']
  });
  assert.deepStrictEqual(t.warnings, []);
  assert.ok(t.steps[0].attempts.some((a) => a.status === 'timeout'));
});
