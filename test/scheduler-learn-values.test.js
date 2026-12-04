// Scheduler self-learning, phases 1 and 2 (plan: scheduler-learning, sections 3.1-3.3, 4, 5 and 10): the learned durations,
// load impacts and first-pass success rates, the guards between them and a suggestion (bounds, weekly caps, drift, freeze),
// and the hard rules learning can never move. Many tests are metamorphic: the exact right answer is unknown, but how the answer
// must change when the input changes in a known way is not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, runScript, readJson, tmpDir } = require('./helpers');
const stats = require('../plugin/monitor/lib/scheduler/learn/stats');
const { learnDurations } = require('../plugin/monitor/lib/scheduler/learn/durations');
const { learnLoad, PRIORS: LOAD_PRIORS } = require('../plugin/monitor/lib/scheduler/learn/load');
const { learnSuccess, resultOf } = require('../plugin/monitor/lib/scheduler/learn/success');
const { guardOne } = require('../plugin/monitor/lib/scheduler/learn/guards');
const learner = require('../plugin/monitor/lib/scheduler/learn');
const store = require('../plugin/monitor/lib/scheduler/learn/store');
const { backfillFrom } = require('../plugin/monitor/lib/scheduler/learn/backfill');
const { plan, checkPlan, normalizeConfig, successRates, predictedLoad } = require('../plugin/monitor/lib/scheduler/solve');
const { DEFAULT_MINUTES, scoreOption } = require('../plugin/monitor/lib/scheduler/score');
const rules = require('../plugin/monitor/lib/scheduler/rules');
const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
const { dayStamp } = require('../plugin/monitor/lib/scheduler/learn/rotate');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
// A small seeded PRNG (mulberry32) so every random case is the same on every run.
const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} ${a} vs ${b}`);

const dur = (minutes, extra = {}) => ({ kind: 'build', model: 'sonnet', class: 'normal', minutes, at: iso(NOW - 2 * DAY), source: 'live', ...extra });
const item = (id, action, extra = {}) => ({ id, title: id, action, priority: 'medium', cls: 'normal', areas: [], files: [], readyAt: NOW - 5 * MIN, dependents: 0, ...extra });
const snapshotOf = (items, extra = {}) => ({ now: NOW, load: { one: 2, five: 2 }, recentStarts: [], gatesRunning: [], running: [], items, durations: {}, spent: {}, ...extra });

// ---------- stats ----------

test('stats: weighted median and quantile, order-free; Beta posterior and the linear solve match hand-computed values', () => {
  assert.equal(stats.weightedMedian([{ x: 1, w: 1 }, { x: 2, w: 1 }, { x: 10, w: 1 }]), 2);
  assert.equal(stats.weightedMedian([{ x: 1, w: 1 }, { x: 3, w: 1 }]), 2, 'an exact tie gives the mean');
  assert.equal(stats.weightedMedian([{ x: 1, w: 3 }, { x: 100, w: 1 }]), 1);
  assert.equal(stats.weightedQuantile([{ x: 5, w: 1 }, { x: 1, w: 1 }, { x: 9, w: 1 }, { x: 3, w: 1 }, { x: 7, w: 1 }], 0.9), 9);
  assert.ok(Number.isNaN(stats.weightedMedian([{ x: NaN, w: 1 }, { x: 4, w: 0 }])));
  const b = stats.betaPosterior(6.4, 1.6, 3, 1);
  close(b.mean, 9.4 / 12, 1e-12); close(b.sd, Math.sqrt((9.4 * 2.6) / (144 * 13)), 1e-12);
  const s = stats.solveLinear([[2, 1], [1, 3]], [3, 5]);
  close(s.x[0], 0.8, 1e-12); close(s.x[1], 1.4, 1e-12);
  close(s.inverse[0][0], 0.6, 1e-12); close(s.inverse[0][1], -0.2, 1e-12);
  assert.equal(stats.solveLinear([[1, 2], [2, 4]], [1, 2]), null, 'singular');
  close(stats.recencyWeight(NOW - 14 * DAY, NOW), 0.5, 1e-12);
  close(stats.recencyWeight(NOW, NOW, { source: 'backfill' }), 0.5, 1e-12, 'backfill counts half');
});

// ---------- durations (3.1) ----------

test('durations: with no data every value is its prior exactly, untrusted, and nothing is applied', () => {
  const d = learnDurations({ records: [], now: NOW });
  for (const [key, e] of Object.entries(d)) { assert.equal(e.value, DEFAULT_MINUTES[key], key); assert.equal(e.trusted, false); assert.equal(e.confidence, 'low'); }
  const built = learner.buildStore(store.emptyStore(), learner.learnAll({ now: NOW }), { now: NOW });
  assert.equal(learner.hasParams(learner.learnedParams(built.store)), false);
});

test('durations: censored (stopped, failed, running) runs and junk minutes are not durations', () => {
  const agent = (id, status, startMin, endMin) => ({ id, role: 'executor', task: 'TASK-1', model: 'sonnet', status, startedAt: iso(NOW + startMin * MIN), endedAt: iso(NOW + endMin * MIN) });
  const b = backfillFrom({ agents: [agent('a', 'done', -30, -20), agent('b', 'stopped', -30, -5), agent('c', 'failed', -30, -1), agent('d', 'working', -3, 0)], now: NOW });
  assert.equal(b.durations.length, 1);
  assert.equal(b.counts.censored, 3);
  const junk = [NaN, -5, 0, Infinity, 'x', null].map((m) => dur(m));
  assert.equal(learnDurations({ records: junk, now: NOW })['build|sonnet'].n, 0);
});

test('durations: hierarchy class x model -> model -> prior; a thin cell is not trusted and its parent stands', () => {
  const recs = [...Array.from({ length: 12 }, () => dur(6)), dur(20, { class: 'big' }), dur(20, { class: 'big' })];
  const d = learnDurations({ records: recs, now: NOW });
  assert.equal(d['build|sonnet'].trusted, true);
  assert.equal(d['build|sonnet|big'].trusted, false, 'two runs');
  assert.equal(d['build|sonnet|normal'].trusted, true);
  const built = learner.buildStore(store.emptyStore(), { durations: d }, { now: NOW });
  const p = learner.learnedParams(built.store);
  assert.ok(p.durations['build|sonnet'] > 0);
  assert.equal(p.durations['build|sonnet|big'], undefined, 'the thin cell is not applied');
  // the score reads the class cell when there is one, else the model
  const s = (cls) => scoreOption(item('T', 'start-build', { cls }), 'sonnet', 0, { now: NOW, durations: { 'build|sonnet': 3, 'build|sonnet|big': 8 } }).parts.durationMin;
  assert.ok(s('big') > s('normal'));
});

test('durations (metamorphic): a longer run never lowers the data median, a shorter never raises it; and with the median on the same side of the parent, never the shrunk value either', () => {
  const r = rng(7);
  for (let trial = 0; trial < 200; trial++) {
    const n = 1 + Math.floor(r() * 25);
    const recs = Array.from({ length: n }, () => dur(0.5 + r() * 30, { at: iso(NOW - r() * 30 * DAY), source: r() < 0.5 ? 'live' : 'backfill' }));
    const before = learnDurations({ records: recs, now: NOW })['build|sonnet'];
    const longer = learnDurations({ records: [...recs, dur(before.median * (1.01 + r() * 5))], now: NOW })['build|sonnet'];
    const shorter = learnDurations({ records: [...recs, dur(before.median / (1.01 + r() * 5))], now: NOW })['build|sonnet'];
    assert.ok(longer.median >= before.median - 1e-9, 'longer median');
    assert.ok(shorter.median <= before.median + 1e-9, 'shorter median');
    if (before.median >= before.prior) assert.ok(longer.value >= before.value - 1e-3, `longer value ${longer.value} < ${before.value}`);
    if (before.median <= before.prior) assert.ok(shorter.value <= before.value + 1e-3, `shorter value ${shorter.value} > ${before.value}`);
  }
});

test('durations (metamorphic): shuffling records changes nothing; scaling every duration and prior by c scales the estimate by c', () => {
  const r = rng(11);
  const t = iso(NOW - DAY);
  const recs = Array.from({ length: 30 }, (_, i) => dur(1 + r() * 20, { at: i % 3 ? t : iso(NOW - r() * 20 * DAY), class: i % 2 ? 'normal' : 'big' }));
  const base = learnDurations({ records: recs, now: NOW });
  for (let k = 0; k < 10; k++) {
    const shuffled = recs.slice().sort(() => r() - 0.5);
    assert.deepEqual(learnDurations({ records: shuffled, now: NOW }), base);
  }
  for (const c of [0.5, 2, 3.7]) {
    const priors = Object.fromEntries(Object.entries(DEFAULT_MINUTES).map(([k, v]) => [k, v * c]));
    const scaled = learnDurations({ records: recs.map((x) => ({ ...x, minutes: x.minutes * c })), now: NOW, priors });
    for (const key of ['build|sonnet', 'build|sonnet|normal', 'build|sonnet|big']) close(scaled[key].value, base[key].value * c, 2e-3 * c + 1e-3, `${key} x${c}`);
  }
});

test('durations (metamorphic): samples exactly at the prior leave the value unchanged and raise the confidence', () => {
  const prior = DEFAULT_MINUTES['build|opus'];
  let last = 'low';
  const rank = { low: 0, medium: 1, high: 2 };
  for (const n of [1, 5, 20, 60]) {
    const e = learnDurations({ records: Array.from({ length: n }, () => dur(prior, { model: 'opus', at: iso(NOW) })), now: NOW })['build|opus'];
    close(e.value, prior, 1e-3);
    assert.ok(rank[e.confidence] >= rank[last]);
    last = e.confidence;
  }
  assert.equal(last, 'high');
});

// ---------- guards: bounds, weekly cap, drift ----------

test('guards: bounds [prior/3, 3x prior] and the weekly cap of 30% hold for adversarial inputs; the cap anchor renews weekly', () => {
  for (const raw of [1e9, 1e-9, 0.001, 50, 2.8]) {
    const g = guardOne('durations', 'build|sonnet', { raw, prior: 2.8, trusted: true }, { now: NOW });
    assert.ok(g.entry.applied === null || (g.entry.applied >= 2.8 * 0.7 - 1e-9 && g.entry.applied <= 2.8 * 1.3 + 1e-9), `${raw} -> ${g.entry.applied}`);
  }
  const huge = guardOne('durations', 'build|sonnet', { raw: 1e9, prior: 2.8, trusted: true }, { now: NOW });
  assert.equal(huge.entry.clamped, 'bound');
  const capped = guardOne('durations', 'build|sonnet', { raw: 5, prior: 2.8, trusted: true }, { now: NOW });
  assert.equal(capped.entry.clamped, 'cap'); close(capped.entry.applied, 3.64, 1e-9);
  assert.equal(guardOne('durations', 'build|sonnet', { raw: 5, prior: 2.8, trusted: false }, { now: NOW }).entry.applied, null, 'untrusted: not applied');
  for (const bad of [NaN, Infinity, undefined, 'x']) assert.equal(guardOne('impact', 'gateFast', { raw: bad, prior: 2, trusted: true }, { now: NOW }).entry.applied, null);
  // one week later the anchor moves to last week's applied value, so the value can move another 30%
  const prev = { anchors: { 'durations.build|sonnet': capped.anchor }, durations: { 'build|sonnet': { applied: 3.64 } }, control: { acked: { 'durations.build|sonnet': iso(NOW + 7 * DAY) } } };
  const week2 = guardOne('durations', 'build|sonnet', { raw: 5, prior: 2.8, trusted: true }, { prev, now: NOW + 7 * DAY + 1 });
  close(week2.entry.anchor, 3.64, 1e-9);
  close(week2.entry.applied, 4.732, 1e-9);
  const sameWeek = guardOne('durations', 'build|sonnet', { raw: 5, prior: 2.8, trusted: true }, { prev, now: NOW + 3 * DAY });
  close(sameWeek.entry.applied, 3.64, 1e-9, 'the anchor holds inside the week');
  // a success rate moves at most 0.15 a week and stays in [0.05, 1]
  const s = guardOne('success', 'opus', { raw: 0.1, prior: 0.8, trusted: true }, { now: NOW });
  close(s.entry.applied, 0.65, 1e-9);
});

test('guards: drift (over 50% from the prior, a weekly raw move beyond the cap, a one-day jump over 3 SE) reverts to the prior until acknowledged', () => {
  const prev = { anchors: { 'durations.build|opus': { value: 14.7 * 1.69, at: iso(NOW - DAY) } } };
  const far = guardOne('durations', 'build|opus', { raw: 30, prior: 14.7, trusted: true }, { prev, now: NOW });
  assert.deepEqual(far.entry.drift, ['prior']);
  assert.equal(far.entry.applied, null, 'back to the fixed value');
  const acked = guardOne('durations', 'build|opus', { raw: 30, prior: 14.7, trusted: true }, { prev: { ...prev, control: { acked: { 'durations.build|opus': iso(NOW - DAY) } } }, now: NOW });
  assert.equal(acked.entry.drift, null);
  assert.ok(acked.entry.applied > 14.7 * 1.5);
  const oldAck = guardOne('durations', 'build|opus', { raw: 30, prior: 14.7, trusted: true }, { prev: { ...prev, control: { acked: { 'durations.build|opus': iso(NOW - 8 * DAY) } } }, now: NOW });
  assert.deepEqual(oldAck.entry.drift, ['prior'], 'an acknowledgement lasts 7 days');
  const history = [{ at: iso(NOW - 7 * DAY), raw: { 'impact.gateFast': 2 } }, { at: iso(NOW - DAY), raw: { 'impact.gateFast': 2.5 } }];
  const week = guardOne('impact', 'gateFast', { raw: 2.7, prior: 2, se: 1, trusted: true }, { history, now: NOW });
  assert.deepEqual(week.entry.drift, ['week'], '2 -> 2.7 is a 35% week');
  const jump = guardOne('impact', 'gateFast', { raw: 2.4, prior: 2, se: 0.01, trusted: true }, { history: [{ at: iso(NOW - DAY), raw: { 'impact.gateFast': 2.1 } }], now: NOW });
  assert.deepEqual(jump.entry.drift, ['jump']);
  const calm = guardOne('impact', 'gateFast', { raw: 2.1, prior: 2, se: 0.2, trusted: true }, { history, now: NOW });
  assert.equal(calm.entry.drift, null);
});

test('guards: learnedParams re-checks the file: unknown keys (constraints) are dropped and values clamped to the canonical bounds', () => {
  const p = learner.learnedParams({
    durations: { 'build|opus': { applied: 1e6, prior: 1e6 }, 'build|opus|nope': { applied: 3 }, loadHard: { applied: 99 }, gateFull: { applied: 0.001 } },
    impact: { gateFast: { applied: -50 }, maxGates: { applied: 40 }, 'agent|sonnet': { applied: 'x' } },
    success: { 'fable|normal': { applied: 7 }, 'gpt|normal': { applied: 0.5 } },
    loadStart: 50,
  });
  assert.deepEqual(p.durations, { 'build|opus': DEFAULT_MINUTES['build|opus'] * 3, gateFull: DEFAULT_MINUTES.gateFull / 3 });
  assert.deepEqual(p.impact, { gateFast: 1 });
  assert.deepEqual(p.success, { 'fable|normal': { mean: 1, level: 'cell' } });
});

// ---------- load impact (3.2) ----------

const sampleSeries = ({ days = 4, every = 60000, truth = { gateFast: 2.5, gateFull: 4, sonnet: 0.8, opus: 1.5 }, b0 = 1, noise = 0, seed = 3 } = {}) => {
  const r = rng(seed);
  const out = [];
  let state = { fast: 0, main: 0, sonnet: 0, opus: 0 };
  for (let t = NOW - days * DAY; t < NOW; t += every) {
    if (r() < 0.05) state = { fast: Math.floor(r() * 3), main: r() < 0.4 ? 1 : 0, sonnet: Math.floor(r() * 3), opus: Math.floor(r() * 2) };
    const one = b0 + truth.gateFast * state.fast + truth.gateFull * state.main + truth.sonnet * state.sonnet + truth.opus * state.opus + (r() - 0.5) * 2 * noise;
    out.push({ at: iso(t), one, five: one, gates: [...Array.from({ length: state.fast }, (_, i) => `TASK-${i + 1}`), ...(state.main ? ['MAIN'] : [])], agents: { ...(state.sonnet ? { sonnet: state.sonnet } : {}), ...(state.opus ? { opus: state.opus } : {}) } });
  }
  return out;
};

test('load: least squares with the prior pull recovers known impacts from enough samples; the upper value is mean + 1 SD', () => {
  const l = learnLoad({ samples: sampleSeries({ noise: 0.3 }), now: NOW });
  close(l.features.gateFast.mean, 2.5, 0.15); close(l.features.gateFull.mean, 4, 0.15);
  close(l.features['agent|sonnet'].mean, 0.8, 0.15); close(l.features['agent|opus'].mean, 1.5, 0.15);
  close(l.b0, 1, 0.2);
  assert.equal(l.features.gateFast.trusted, true);
  assert.equal(l.features['agent|fable'].trusted, false, 'never present');
  close(l.features['agent|fable'].mean, 1, 1e-3, 'an absent activity stays on its prior');
  for (const f of Object.values(l.features)) close(f.upper, f.mean + f.sd, 1e-3);
});

test('load (metamorphic): adding a constant to every load changes only b0; samples exactly at the priors give the priors with SD 0', () => {
  const samples = sampleSeries({ noise: 0.5, days: 1 });
  const a = learnLoad({ samples, now: NOW });
  const b = learnLoad({ samples: samples.map((s) => ({ ...s, one: s.one + 3.3 })), now: NOW });
  close(b.b0 - a.b0, 3.3, 1e-3);
  for (const f of Object.keys(LOAD_PRIORS)) { close(b.features[f].mean, a.features[f].mean, 1e-3, f); close(b.features[f].sd, a.features[f].sd, 1e-3, f); }
  // samples 2 minutes apart: no averaging with the previous sample, so the loads are exactly linear in the counts
  const exact = learnLoad({ samples: sampleSeries({ truth: { gateFast: 2, gateFull: 3.5, sonnet: 1, opus: 1 }, noise: 0, every: 120000 }), now: NOW });
  for (const f of ['gateFast', 'gateFull', 'agent|sonnet', 'agent|opus']) { close(exact.features[f].mean, LOAD_PRIORS[f], 1e-3, f); close(exact.features[f].sd, 0, 1e-3, f); assert.equal(exact.features[f].confidence, 'high'); }
});

test('load: confidence stays low and nothing is applied under 3 days or 60 samples; applied values stay in [0.5, 2] x prior', () => {
  const day = learnLoad({ samples: sampleSeries({ days: 1, noise: 0.3 }), now: NOW });
  for (const f of Object.values(day.features)) { assert.equal(f.trusted, false); assert.equal(f.confidence, 'low'); }
  const few = learnLoad({ samples: sampleSeries({ days: 5, every: 3 * 3600000 }), now: NOW });
  assert.ok(Object.values(few.features).every((f) => !f.trusted), 'days but too few samples');
  const crazy = learnLoad({ samples: sampleSeries({ truth: { gateFast: 40, gateFull: 0, sonnet: 0, opus: 9 }, noise: 0.1 }), now: NOW });
  const built = learner.buildStore(store.emptyStore(), { load: crazy }, { now: NOW });
  for (const [k, e] of Object.entries(built.store.impact)) if (e.applied !== null) assert.ok(e.applied >= 0.5 * LOAD_PRIORS[k] - 1e-9 && e.applied <= 2 * LOAD_PRIORS[k] + 1e-9, k);
  close(learner.learnedParams(built.store).impact.gateFull, LOAD_PRIORS.gateFull * 0.7, 1e-9, 'down at most 30% in the first week');
});

// ---------- first-pass success (3.3) ----------

const outcome = (task, model, ok, extra = {}) => ({ task, builder: { model, startedAt: iso(NOW - DAY) }, executors: 1, reviews: [], gateFirst: { result: ok ? 'passed' : 'failed' }, firstPass: ok, source: 'live', ...extra });

test('success: Beta posteriors match hand-computed values; the cell borrows from its model', () => {
  const o = [outcome('TASK-1', 'opus', true), outcome('TASK-2', 'opus', true), outcome('TASK-3', 'opus', false)];
  const w = stats.recencyWeight(NOW - DAY, NOW);
  const s = learnSuccess({ outcomes: o, classOf: () => 'big', now: NOW });
  const a = 6.4 + 2 * w; const b = 1.6 + w;
  close(s.opus.mean, a / (a + b), 1e-4);
  const p = s.opus.mean;
  close(s['opus|big'].mean, (4 * p + 2 * w) / (4 + 3 * w), 1e-4);
  assert.equal(s.opus.trusted, false, '3 outcomes');
  close(s.sonnet.mean, 0.8, 1e-12, 'no data: the prior');
});

test('success (metamorphic): outcomes at exactly the posterior rate leave it unchanged; result inference', () => {
  // Beta(4, 1) has mean 0.8 = the prior: add 4 successes and 1 failure (all at the same weight) -> still 0.8
  const o = [1, 2, 3, 4].map((i) => outcome(`TASK-${i}`, 'sonnet', true)).concat([outcome('TASK-5', 'sonnet', false)]);
  close(learnSuccess({ outcomes: o, now: NOW }).sonnet.mean, 0.8, 1e-4);
  assert.equal(resultOf(outcome('TASK-1', 'opus', true)), true);
  assert.equal(resultOf(outcome('TASK-1', 'opus', true, { reviews: [{ verdict: 'changes', source: 'recorded' }] })), false, 'the reviewer asked for changes');
  assert.equal(resultOf(outcome('TASK-1', 'opus', true, { reviews: [{ verdict: 'changes', source: 'inferred' }] })), false);
  assert.equal(resultOf({ ...outcome('TASK-1', 'opus', true), firstPass: null, executors: 2 }), null, 'a mockup then a build, gate unknown');
  assert.equal(resultOf(outcome('TASK-1', 'gpt', true)), null);
});

test('success: the rework term prices an item; one model can win over another only when every option has 8+ outcomes', () => {
  const s = (rework) => scoreOption(item('T', 'start-build', { cls: 'big' }), 'opus', 0, { now: NOW, durations: {}, rework, fixModel: 'opus' });
  assert.equal(s(undefined).value, s(1).value, 'a perfect rate equals the fixed score');
  assert.equal(s(undefined).cost, s(1).cost);
  assert.ok(s(0.5).value < s(0.9).value);
  assert.equal(s(0.5).parts.firstPass, 0.5);
  assert.equal(s(undefined).parts.firstPass, undefined, 'no new parts without learning');
  const models = rules.modelsFor('start-build', 'big');
  assert.deepEqual(models, ['opus', 'sonnet']);
  const it = item('T', 'start-build', { cls: 'big' });
  assert.deepEqual(successRates(it, models, { 'opus|big': { mean: 0.2 }, sonnet: { mean: 0.99 } }), [0.2, 0.2], 'sonnet|big has no cell: shared rate');
  assert.deepEqual(successRates(it, models, { 'opus|big': { mean: 0.2 }, 'sonnet|big': { mean: 0.99 } }), [0.2, 0.99]);
  assert.equal(successRates(it, models, { sonnet: { mean: 0.9 } }), null, 'nothing for the first model: fixed');
  assert.equal(successRates(item('T', 'task-gate'), [null], { opus: { mean: 0.5 } }), null);
  // through plan(): opus is first in the owner's order; it loses to sonnet only when both cells are trusted
  const snap = snapshotOf([it]);
  const pick = (success) => plan(snap, {}, { success }).suggestions[0].model;
  assert.equal(pick(null), 'opus');
  assert.equal(pick({ 'opus|big': { mean: 0.05 } }), 'opus');
  assert.equal(pick({ 'opus|big': { mean: 0.05 }, 'sonnet|big': { mean: 0.99 } }), 'sonnet');
  // the store applies a rate only from 8 outcomes
  const seven = Array.from({ length: 7 }, (_, i) => outcome(`TASK-${i}`, 'opus', false));
  const built7 = learner.buildStore(store.emptyStore(), { success: learnSuccess({ outcomes: seven, classOf: () => 'big', now: NOW }) }, { now: NOW });
  assert.deepEqual(learner.learnedParams(built7.store).success, {});
  const built8 = learner.buildStore(store.emptyStore(), { success: learnSuccess({ outcomes: [...seven, outcome('TASK-8', 'opus', false)], classOf: () => 'big', now: NOW }) }, { now: NOW });
  assert.deepEqual(Object.keys(learner.learnedParams(built8.store).success).sort(), ['opus', 'opus|big']);
});

// ---------- Fable never leaves its classes ----------

test('Fable guard: with Fable at success 1.0 and duration 0.1 everywhere, no suggestion puts Fable outside design/security/hard/fable-followup', () => {
  const classes = Object.keys(rules.CLASS_MODELS);
  const success = {};
  const durations = {};
  for (const c of classes) { success[`fable|${c}`] = { mean: 1 }; for (const m of ['haiku', 'sonnet', 'opus']) success[`${m}|${c}`] = { mean: 0.05 }; durations[`build|fable|${c}`] = 0.1; durations[`review|fable|${c}`] = 0.1; }
  Object.assign(durations, { 'build|fable': 0.1, 'review|fable': 0.1 });
  let fableSeen = 0;
  for (const cls of classes) for (const action of ['start-build', 'start-mockup', 'start-fix', 'start-review']) {
    const snap = snapshotOf([item(`TASK-1`, action, { cls })], { durations });
    const r = plan(snap, {}, { success });
    for (const s of r.suggestions) {
      if (s.model === 'fable') { fableSeen++; assert.ok(rules.FABLE_CLASSES.includes(cls), `fable for ${action} in ${cls}`); }
    }
    assert.deepEqual(checkPlan(snap, r).filter((v) => v.constraint === 'fable' || v.constraint === 'model'), []);
  }
  assert.ok(fableSeen > 0, 'Fable is still chosen where it is allowed');
  assert.deepEqual([...rules.FABLE_CLASSES], ['design', 'security', 'hard', 'fable-followup']);
});

test('Fable guard: checkPlan flags Fable outside its classes even if the model lists were changed to allow it', () => {
  const snap = snapshotOf([item('TASK-1', 'start-build', { cls: 'normal' })]);
  const forged = { suggestions: [{ rank: 1, action: 'start-build', item: 'TASK-1', model: 'fable' }] };
  assert.ok(checkPlan(snap, forged).some((v) => v.constraint === 'fable'));
  const saved = rules.CLASS_MODELS.normal;
  rules.CLASS_MODELS.normal = ['fable', 'sonnet'];
  try {
    assert.ok(checkPlan(snap, forged).some((v) => v.constraint === 'fable'), 'the fixed class list still says no');
    assert.equal(rules.fableAllowed('start-build', 'normal'), true, 'the lists alone would have allowed it');
  } finally { rules.CLASS_MODELS.normal = saved; }
});

// ---------- the hard rules, fuzzed (plan 10) ----------

test('fuzz: 1,000 random learned stores (inside and outside bounds) x random snapshots never break a hard rule', () => {
  const r = rng(2026);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const wild = () => pick([r() * 3, r() * 100, -r() * 50, 0, NaN, 1e9, Infinity, 'x', null, r()]);
  const classes = Object.keys(rules.CLASS_MODELS);
  const models = ['haiku', 'sonnet', 'opus', 'fable'];
  const actions = ['start-build', 'start-mockup', 'start-fix', 'start-review', 'task-gate', 'merge', 'main-gate', 'deploy'];
  let suggested = 0;
  for (let i = 0; i < 1000; i++) {
    const randomStore = { durations: {}, impact: {}, success: {} };
    for (const m of models) for (const kind of ['build', 'review']) {
      randomStore.durations[`${kind}|${m}`] = { applied: wild() };
      randomStore.durations[`${kind}|${m}|${pick(classes)}`] = { applied: wild() };
    }
    for (const k of [...Object.keys(LOAD_PRIORS), 'loadStart', 'maxGates']) randomStore.impact[k] = { applied: wild() };
    for (const m of models) { randomStore.success[m] = { applied: wild() }; randomStore.success[`${m}|${pick(classes)}`] = { applied: wild() }; }
    if (r() < 0.2) randomStore.success['fable|normal'] = { applied: 1 };
    const items = Array.from({ length: 1 + Math.floor(r() * 7) }, (_, j) => {
      const action = pick(actions);
      return item(`TASK-${j + 1}`, action, { cls: pick(classes), priority: pick(['high', 'medium', 'low']), held: r() < 0.2, ownerWait: r() < 0.2, commit: action === 'deploy' ? 'abc' : undefined, areas: r() < 0.3 ? [pick(['a', 'b'])] : [], readyAt: NOW - r() * 300 * MIN });
    });
    const gatesRunning = [...(r() < 0.3 ? ['MAIN'] : []), ...Array.from({ length: Math.floor(r() * 4) }, (_, j) => `TASK-${90 + j}`)];
    const running = Array.from({ length: Math.floor(r() * 4) }, (_, j) => ({ item: `X-${j}`, action: 'start-build', model: pick(models), areas: [], files: [] }));
    const recentStarts = r() < 0.5 ? [{ at: NOW - r() * 4 * MIN, kind: 'agent', model: pick(models) }] : [];
    const one = r() * 12;
    const snap = snapshotOf(items, { load: { one, five: r() * 12 }, gatesRunning, running, recentStarts });
    const L = learner.withParams(snap, {}, learner.learnedParams(randomStore));
    const res = plan(L.snapshot, L.cfg, L.options);
    suggested += res.suggestions.length;
    const ctx = `case ${i}`;
    assert.deepEqual(checkPlan(L.snapshot, res, L.cfg), [], ctx);
    // the limits themselves are the fixed ones, whatever the store says
    const cfg = normalizeConfig(L.cfg);
    assert.equal(cfg.loadStart, 8.5); assert.equal(cfg.loadHard, 10); assert.equal(cfg.maxGates, 4); assert.equal(cfg.batchMax, 3); assert.equal(cfg.maxHeavy, 3);
    const starts = res.suggestions.filter((s) => s.action !== 'merge');
    if (Math.max(snap.load.one, snap.load.five) >= 10) assert.equal(starts.length, 0, `${ctx}: start at load >= 10`);
    if (starts.length) assert.ok(predictedLoad(L.snapshot, cfg).value < 10, ctx);
    const gates = gatesRunning.length + res.suggestions.filter((s) => s.action === 'task-gate' || s.action === 'main-gate').length;
    assert.ok(gates <= 4 || res.suggestions.every((s) => s.action !== 'task-gate' && s.action !== 'main-gate'), `${ctx}: gates`);
    if (gatesRunning.includes('MAIN')) assert.equal(res.suggestions.filter((s) => s.action === 'merge' || s.action === 'main-gate').length, 0, `${ctx}: merge during MAIN`);
    assert.ok(res.suggestions.filter((s) => s.action === 'merge').length <= 3, ctx);
    const heldIds = new Set(items.filter((x) => x.held).map((x) => x.id));
    for (const s of res.suggestions) {
      if ((s.action === 'merge' || s.action === 'deploy') && heldIds.has(s.item)) assert.fail(`${ctx}: held ${s.item} ${s.action}`);
      if (s.model === 'fable') assert.ok(rules.FABLE_CLASSES.includes(items.find((x) => x.id === s.item && x.action === s.action).cls), `${ctx}: fable`);
    }
    const heavy = running.filter((x) => rules.HEAVY_MODELS.has(x.model)).length + res.suggestions.filter((s) => rules.HEAVY_MODELS.has(s.model)).length;
    assert.ok(heavy <= 3 || res.suggestions.every((s) => !rules.HEAVY_MODELS.has(s.model)), `${ctx}: heavy`);
    assert.equal(res.mode, 'suggest');
  }
  assert.ok(suggested > 300, `the fuzz exercised real suggestions (${suggested})`);
});

// ---------- modes ----------

test('modes: no learned values -> plan() output is byte-identical to the fixed one; frozen beats the configured mode', () => {
  const snap = snapshotOf([item('TASK-1', 'start-build', { cls: 'big' }), item('TASK-2', 'task-gate')]);
  const L = learner.withParams(snap, {}, learner.learnedParams(store.emptyStore()));
  assert.equal(JSON.stringify(plan(L.snapshot, L.cfg, L.options)), JSON.stringify(plan(snap, {})));
  assert.equal(learner.effectiveMode('on', { control: { frozen: { at: iso(NOW) } } }), 'frozen');
  assert.equal(learner.effectiveMode('off', { control: { frozen: { at: iso(NOW) } } }), 'off');
  assert.equal(learner.effectiveMode('shadow', store.emptyStore()), 'shadow');
});

test('learning schedule: first run, once a day after 04:00, and after each finished MAIN Gate', () => {
  const day = new Date(NOW); day.setHours(10, 0, 0, 0);
  const t = day.getTime();
  assert.equal(learner.learningDue({ store: {}, now: t }), true);
  assert.equal(learner.learningDue({ store: { learnedAt: iso(t - 3600000) }, now: t }), false);
  const before4 = new Date(t); before4.setHours(3, 0, 0, 0);
  assert.equal(learner.learningDue({ store: { learnedAt: iso(before4.getTime()) }, now: t }), true, 'crossed 04:00');
  assert.equal(learner.learningDue({ store: { learnedAt: iso(t - 3600000) }, now: t, mainFinishedAt: iso(t - 60000) }), true, 'a MAIN Gate finished since');
  assert.equal(learner.learningDue({ store: { learnedAt: iso(t - 3600000) }, now: t, mainFinishedAt: iso(t - 7200000) }), false);
});

// A state folder with enough history for trusted values: 40 Sonnet builds of 6 minutes and 12 of the gate lanes.
const seedState = (dir) => {
  const agents = {};
  for (let i = 0; i < 40; i++) agents[`b${i}`] = { id: `b${i}`, role: 'executor', task: `TASK-${100 + i}`, model: 'claude-sonnet-4', status: 'done', startedAt: iso(NOW - DAY - i * 3600000), endedAt: iso(NOW - DAY - i * 3600000 + 6 * MIN) };
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify(agents));
  fs.writeFileSync(path.join(dir, 'gate-runs.json'), JSON.stringify({ fast: Array.from({ length: 12 }, (_, i) => ({ task: `TASK-${i}`, seconds: 50, at: iso(NOW - DAY - i * 3600000) })), full: [] }));
};
const makeService = (stateDir, learning, extra = {}) => {
  const state = {
    tasks: [{ id: 'TASK-1', title: 'one', status: 'To Do', labels: [] }, { id: 'TASK-2', title: 'two', status: 'To Do', labels: ['priority:high', 'class:big'] }],
    pipeline: { rows: [] }, workers: [], archivedWorkers: [], machine: { one: 1, five: 1, fifteen: 1, cores: 10, gateIds: [] }, timing: {}, usage: {},
  };
  const cfg = { mode: 'suggest', intervalSeconds: 180, sampleSeconds: 60, ...normalizeConfig({}), areaPaths: {}, learning };
  return createScheduler({ stateDir, config: cfg, language: 'en', mainBranch: 'main', project: stateDir, getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], deployRecords: () => [], writeEnabled: true, now: () => NOW, ...extra });
};
const brief = (v) => v.suggestions.map((s) => `${s.action}:${s.item}@${s.model}:${s.score}`);

test('service: the first cycle learns; shadow logs the learned plan next to the fixed one and shows the fixed one; on shows the learned one; frozen and off the fixed one', async () => {
  const seen = {};
  for (const mode of ['shadow', 'on', 'frozen', 'off']) {
    const dir = tmpDir();
    seedState(dir);
    const svc = makeService(dir, { mode, shadowHours: 24 });
    await svc.cycle();
    const value = await svc.current({ fresh: true });
    seen[mode] = value;
    if (mode === 'off') { assert.equal(fs.existsSync(path.join(dir, store.STORE_FILE)), false); assert.equal(value.learnedCompare, undefined); continue; }
    const saved = store.readStore(dir);
    assert.equal(saved.learnedAt, iso(NOW));
    assert.ok(saved.durations['build|sonnet'].applied > DEFAULT_MINUTES['build|sonnet'], 'trusted, capped at +30%');
    close(saved.durations['build|sonnet'].applied, DEFAULT_MINUTES['build|sonnet'] * 1.3, 1e-3);
    assert.equal(saved.durations['build|sonnet'].clamped, 'cap');
    assert.equal(lines(path.join(dir, learner.HISTORY_FILE)).length, 1);
    assert.equal(value.learnedCompare.mode, mode);
    assert.equal(value.learnedCompare.applied, mode === 'on');
    assert.equal(value.learnedCompare.violations, 0);
    const snaps = lines(path.join(dir, `sched-snapshots-${dayStamp(NOW)}.jsonl`));
    assert.equal(snaps.length, 1);
  }
  assert.deepEqual(brief(seen.shadow), brief(seen.frozen));
  assert.deepEqual(brief(seen.shadow), brief(seen.off), 'shadow shows exactly the fixed suggestions');
  assert.notDeepEqual(brief(seen.on), brief(seen.shadow), 'on: the learned durations change the scores');
  assert.deepEqual(seen.shadow.learnedCompare.learned.map((s) => s.item), seen.on.suggestions.map((s) => s.item));
});

test('service: a freeze in the store makes an `on` monitor use the fixed values; the second cycle does not learn again the same day', async () => {
  const dir = tmpDir();
  seedState(dir);
  const svc = makeService(dir, { mode: 'on', shadowHours: 24 });
  await svc.cycle();
  const on = await svc.current({ fresh: true });
  store.freeze(dir, 'test', NOW);
  const frozen = await svc.current({ fresh: true });
  assert.equal(frozen.learning.effectiveMode, 'frozen');
  assert.equal(frozen.learnedCompare.applied, false);
  assert.notDeepEqual(brief(on), brief(frozen));
  await svc.cycle();
  assert.equal(lines(path.join(dir, learner.HISTORY_FILE)).length, 1, 'learning runs once a day, not every cycle');
});

test('service: a newly drifted value posts one feed line', async () => {
  const dir = tmpDir();
  seedState(dir);
  // last week's raw value was far lower: a weekly move beyond the cap
  fs.writeFileSync(path.join(dir, learner.HISTORY_FILE), `${JSON.stringify({ at: iso(NOW - 7 * DAY), raw: { 'durations.build|sonnet': 1 } })}\n`);
  fs.writeFileSync(path.join(dir, 'feed.jsonl'), '');
  await makeService(dir, { mode: 'shadow', shadowHours: 24 }).cycle();
  const feed = lines(path.join(dir, 'feed.jsonl'));
  assert.equal(feed.length, 1);
  assert.match(feed[0].text, /Build time, Sonnet \(durations\.build\|sonnet\)/);
  assert.equal(feed[0].kind, 'warn');
  assert.deepEqual(store.readStore(dir).durations['build|sonnet'].drift, ['week']);
});

const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ---------- the CLI ----------

test('sched-learn.js: status, run, freeze/unfreeze, ack and reset (archived, back to the priors)', () => {
  const project = makeProject();
  const dir = project.stateDir || JSON.parse(fs.readFileSync(project.configFile, 'utf8')).stateDir;
  const stateDir = path.isAbsolute(dir) ? dir : path.join(project.root, dir);
  fs.mkdirSync(stateDir, { recursive: true });
  seedState(stateDir);
  const run = (...args) => runScript(project, 'sched-learn.js', args);
  const ran = run('--run');
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(JSON.parse(ran.stdout).inUse.durations.some((d) => d.key === 'build|sonnet'));
  assert.equal(run('--freeze', 'checking').status, 0);
  assert.equal(readJson(path.join(stateDir, store.STORE_FILE)).control.frozen.reason, 'checking');
  assert.equal(JSON.parse(run('--status').stdout).effectiveMode, 'frozen');
  assert.equal(run('--unfreeze').status, 0);
  assert.equal(JSON.parse(run().stdout).effectiveMode, 'shadow');
  assert.equal(run('--ack', 'durations.build|sonnet').status, 0);
  assert.ok(readJson(path.join(stateDir, store.STORE_FILE)).control.acked['durations.build|sonnet']);
  assert.equal(run('--reset', 'nope').status, 1);
  assert.equal(run('--reset', 'durations.build|sonnet').status, 0);
  assert.equal(readJson(path.join(stateDir, store.STORE_FILE)).durations['build|sonnet'], undefined);
  assert.equal(run('--reset').status, 0);
  const after = readJson(path.join(stateDir, store.STORE_FILE));
  assert.deepEqual(after.durations, {});
  assert.equal(after.learnedAt, null, 'the next cycle learns again, from the priors');
  assert.ok(fs.readdirSync(stateDir).filter((n) => /^sched-learned-\d{8}(-\d+)?\.json$/.test(n)).length >= 2, 'each reset kept the old file');
  assert.equal(run('--bogus').status, 1);
});

// ---------- The freeze path through service.js ----------
// A scheduler whose checkPlan is wrapped: `extra(snapshot, result)` returns more violations (the real solver rarely breaks a hard rule).
const solveModule = require('../plugin/monitor/lib/scheduler/solve');
const serviceFile = require.resolve('../plugin/monitor/lib/scheduler/service');
const withViolations = (extra, build) => {
  const real = solveModule.checkPlan;
  solveModule.checkPlan = (snapshot, result, cfg) => [...real(snapshot, result, cfg), ...extra(snapshot, result)];
  delete require.cache[serviceFile];
  try { return build(require(serviceFile).createScheduler); } finally { solveModule.checkPlan = real; delete require.cache[serviceFile]; }
};
const serviceWith = (extra, dir, learning) => withViolations(extra, (create) => {
  const state = { tasks: [{ id: 'TASK-1', title: 'one', status: 'To Do', labels: [] }], pipeline: { rows: [] }, workers: [], archivedWorkers: [], machine: { one: 1, five: 1, fifteen: 1, cores: 10, gateIds: [] }, timing: {}, usage: {} };
  const cfg = { mode: 'suggest', intervalSeconds: 180, sampleSeconds: 60, ...normalizeConfig({}), areaPaths: {}, learning };
  return create({ stateDir: dir, config: cfg, language: 'en', mainBranch: 'main', project: dir, getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], deployRecords: () => [], writeEnabled: true, now: () => NOW });
});
const learnedOnly = (snapshot) => (snapshot.durations['build|sonnet'] > DEFAULT_MINUTES['build|sonnet'] ? [{ constraint: 'C3', item: 'X', detail: 'learned only' }] : []);
const both = () => [{ constraint: 'C9', item: '', detail: 'present in both' }];

test('service freeze path: a violation only the learned plan has freezes learning and keeps the fixed plan', async () => {
  const dir = tmpDir();
  seedState(dir);
  fs.writeFileSync(path.join(dir, 'feed.jsonl'), '');
  const svc = serviceWith(learnedOnly, dir, { mode: 'on', shadowHours: 24 });
  await svc.cycle();
  const v = await svc.current({ fresh: true });
  assert.equal(v.learnedCompare.applied, false);
  assert.ok(store.readStore(dir).control.frozen, 'learning froze');
  assert.equal(v.violations.some((x) => x.item === 'X'), false, 'the shown plan is the fixed one');
  assert.equal(lines(path.join(dir, 'feed.jsonl')).filter((l) => /froze|frozen|Frozen/i.test(l.text)).length, 1);
});

test('service freeze path: a violation both plans carry neither freezes nor blocks the learned plan', async () => {
  const dir = tmpDir();
  seedState(dir);
  const svc = serviceWith(both, dir, { mode: 'on', shadowHours: 24 });
  await svc.cycle();
  const v = await svc.current({ fresh: true });
  assert.equal(v.learnedCompare.applied, true);
  assert.ok(!(store.readStore(dir).control || {}).frozen, 'not frozen');
});

test('service freeze path: the learned plan with more of the same violation than the fixed one is not applied', async () => {
  const dir = tmpDir();
  seedState(dir);
  const moreWhenLearned = (snapshot) => (snapshot.durations['build|sonnet'] > DEFAULT_MINUTES['build|sonnet'] ? [{ constraint: 'C9', item: '', detail: 'again' }] : []);
  const svc = serviceWith((s, r) => [...both(), ...moreWhenLearned(s, r)], dir, { mode: 'on', shadowHours: 24 });
  await svc.cycle();
  assert.equal((await svc.current({ fresh: true })).learnedCompare.applied, false);
});
