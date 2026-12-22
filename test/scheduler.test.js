// The scheduler (lib/scheduler): the solver's constraints, optimal versus greedy, the time cap, the inputs from the monitor's
// state, the suggestion/actual matcher and its metrics, and the two GET endpoints.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor } = require('./helpers');
const { plan: planIn, checkPlan, solveGreedy, solveExact, normalizeConfig, predictedLoad } = require('../plugin/monitor/lib/scheduler/solve');
const { buildSnapshot, areasFromFiles, learnAreas, durationsOf } = require('../plugin/monitor/lib/scheduler/inputs');
const { priorityOf, classOf, areasOf, modelsFor } = require('../plugin/monitor/lib/scheduler/rules');
const log = require('../plugin/monitor/lib/scheduler/log');

// the reasons are checked in Arabic
const plan = (snapshot, config, options = {}) => planIn(snapshot, config, { language: 'ar', ...options });

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const item = (id, action, extra = {}) => ({ id, action, priority: 'medium', cls: 'normal', areas: [], files: [], readyAt: NOW - 5 * MIN, dependents: 0, ...extra });
const snap = (items, extra = {}) => ({ now: NOW, load: { one: 2, five: 2 }, gatesRunning: [], running: [], items, ...extra });
const actions = (r) => r.suggestions.map((s) => `${s.action}:${s.item}${s.model ? `@${s.model}` : ''}`);
const deferredCode = (r, id) => (r.deferred.find((d) => d.item === id) || {}).code;
const noViolations = (s, r, cfg) => assert.deepEqual(checkPlan(s, r, cfg), []);

// ---------- solver: constraints ----------

test('load: nothing starts at the hard limit 10; new work only while the load after it stays at 8.5 or below', () => {
  const items = [item('TASK-1', 'start-build'), item('TASK-2', 'task-gate')];
  const high = plan(snap(items, { load: { one: 10.2, five: 9 } }));
  assert.equal(high.status, 'load-high');
  assert.deepEqual(high.suggestions, []);
  assert.equal(deferredCode(high, 'TASK-1'), 'hard');

  const edge = plan(snap([item('TASK-1', 'start-build')], { load: { one: 7.6, five: 7 } }));
  assert.deepEqual(edge.suggestions, [], '7.6 + 1 > 8.5');
  assert.equal(deferredCode(edge, 'TASK-1'), 'load');
  const fits = plan(snap([item('TASK-1', 'start-build')], { load: { one: 7.5, five: 7 } }));
  assert.deepEqual(actions(fits), ['start-build:TASK-1@sonnet']);
  noViolations(snap([item('TASK-1', 'start-build')], { load: { one: 7.5, five: 7 } }), fits);
});

test('load: what started in the last 5 minutes counts before the load average shows it', () => {
  const cfg = normalizeConfig({});
  const s = snap([item('TASK-1', 'start-build')], { load: { one: 5, five: 4 }, recentStarts: [{ at: NOW - 30000, kind: 'gateFull' }, { at: NOW - 10 * MIN, kind: 'gateFull' }] });
  const l = predictedLoad(s, cfg);
  assert.ok(l.value > 8 && l.value < 8.5, `predicted ${l.value}`);
  assert.deepEqual(plan(s).suggestions, [], 'the fresh MAIN gate leaves no room for an agent');
});

test('gates: at most 4 at once, counting the ones already running', () => {
  const s = snap([item('TASK-1', 'task-gate'), item('TASK-2', 'task-gate', { priority: 'high' })], { gatesRunning: ['TASK-7', 'TASK-8', 'TASK-9'], load: { one: 1, five: 1 } });
  const r = plan(s);
  assert.deepEqual(actions(r), ['task-gate:TASK-2']);
  assert.equal(deferredCode(r, 'TASK-1'), 'gates');
  noViolations(s, r);
});

test('file areas: no build overlapping running work, and no two new builds sharing an area or a file', () => {
  const running = [{ item: 'TASK-1', model: 'sonnet', areas: ['search'], files: ['src/search/a.js'] }];
  const s = snap([
    item('TASK-2', 'start-build', { areas: ['search'] }),
    item('TASK-3', 'start-build', { areas: ['admin'], priority: 'high' }),
    item('TASK-4', 'start-build', { areas: ['admin'] }),
    item('TASK-5', 'start-build', { files: ['src/search/a.js'] }),
    item('TASK-6', 'start-build'), // no area: does not conflict
  ], { running });
  const r = plan(s);
  assert.deepEqual(actions(r).sort(), ['start-build:TASK-3@sonnet', 'start-build:TASK-6@sonnet']);
  assert.equal(deferredCode(r, 'TASK-2'), 'files');
  assert.equal(deferredCode(r, 'TASK-4'), 'files');
  assert.equal(deferredCode(r, 'TASK-5'), 'files');
  noViolations(s, r);
});

test('MAIN gate: while it runs nothing is merged and no second MAIN gate starts', () => {
  const s = snap([item('TASK-1', 'merge'), item('MAIN', 'main-gate', { covers: [item('TASK-9', 'main-gate')] }), item('TASK-2', 'task-gate')], { gatesRunning: ['MAIN'] });
  const r = plan(s);
  assert.deepEqual(actions(r), ['task-gate:TASK-2']);
  assert.equal(deferredCode(r, 'TASK-1'), 'main');
  assert.equal(deferredCode(r, 'MAIN'), 'main');
  noViolations(s, r);
});

test('merges: up to 3 per MAIN gate, the most urgent first, then one MAIN gate', () => {
  const s = snap([
    item('TASK-1', 'merge', { priority: 'low' }), item('TASK-2', 'merge', { priority: 'high' }), item('TASK-3', 'merge'),
    item('TASK-4', 'merge', { ownerWait: true }), item('TASK-5', 'merge', { priority: 'low', readyAt: NOW }),
  ]);
  const r = plan(s);
  const merges = r.suggestions.filter((x) => x.action === 'merge').map((x) => x.item);
  assert.deepEqual(merges.sort(), ['TASK-2', 'TASK-3', 'TASK-4']);
  const main = r.suggestions.find((x) => x.action === 'main-gate');
  assert.ok(main, 'a MAIN gate follows the batch');
  assert.deepEqual(main.after.sort(), ['TASK-2', 'TASK-3', 'TASK-4']);
  assert.equal(deferredCode(r, 'TASK-1'), 'batch');
  assert.equal(deferredCode(r, 'TASK-5'), 'batch');
  assert.match(main.reason, /فحص الفرع الرئيسي/);
  noViolations(s, r);
});

test('held items are never merged or deployed', () => {
  const s = snap([
    item('TASK-1', 'merge', { held: true, priority: 'high' }),
    item('DEPLOY', 'deploy', { commit: 'abc1234', covers: [item('TASK-2', 'deploy', { held: true })] }),
  ]);
  const r = plan(s);
  assert.deepEqual(r.suggestions, []);
  assert.equal(deferredCode(r, 'TASK-1'), 'held');
  assert.equal(deferredCode(r, 'DEPLOY'), 'held');
  const tampered = { suggestions: [{ action: 'merge', item: 'TASK-1' }] };
  assert.equal(checkPlan(s, tampered)[0].constraint, 'C7');
});

test('models: Fable only for the classes that need it, the owner\'s order first, a fallback only when the first does not fit', () => {
  const s = snap([
    item('TASK-1', 'start-build', { cls: 'normal', priority: 'high' }),
    item('TASK-2', 'start-build', { cls: 'design' }),
    item('TASK-3', 'start-build', { cls: 'mechanical' }),
    item('TASK-4', 'start-review', { cls: 'normal' }),
  ]);
  const r = plan(s);
  assert.deepEqual(actions(r).sort(), ['start-build:TASK-1@sonnet', 'start-build:TASK-2@fable', 'start-build:TASK-3@haiku', 'start-review:TASK-4@sonnet']);
  for (const cls of ['normal', 'tweak', 'big', 'mechanical']) assert.ok(!modelsFor('start-build', cls).includes('fable'), cls);
  assert.ok(!modelsFor('start-fix', 'design').includes('fable'), 'a fix never resumes Fable');

  // two heavy agents already run, the cap is 3: the big task gets Opus, the second big one falls back to Sonnet
  const heavy = snap([item('TASK-5', 'start-build', { cls: 'big', priority: 'high' }), item('TASK-6', 'start-build', { cls: 'big' })], { running: [{ item: 'x', model: 'opus' }, { item: 'y', model: 'fable' }] });
  const h = plan(heavy);
  assert.deepEqual(actions(h).sort(), ['start-build:TASK-5@opus', 'start-build:TASK-6@sonnet']);
  noViolations(heavy, h);
  // the cap is full: a design task (Fable, then Opus) waits instead of going to a model its class does not allow
  const full = snap([item('TASK-7', 'start-build', { cls: 'design' })], { running: [{ item: 'x', model: 'opus' }, { item: 'y', model: 'fable' }, { item: 'z', model: 'opus' }] });
  assert.equal(deferredCode(plan(full), 'TASK-7'), 'heavy');

  const tampered = { suggestions: [{ action: 'start-build', item: 'TASK-1', model: 'fable' }] };
  assert.ok(checkPlan(s, tampered).some((v) => v.constraint === 'fable'));
});

test('budget: off while null (the default); when set, a model whose weekly money is spent is not suggested', () => {
  assert.equal(normalizeConfig({}).budget, null);
  const s = snap([item('TASK-1', 'start-build', { cls: 'big' })], { spent: { opus: 99 } });
  assert.deepEqual(actions(plan(s)), ['start-build:TASK-1@opus']);
  assert.deepEqual(actions(plan(s, { budget: { opus: 100 } })), ['start-build:TASK-1@sonnet'], '1$ left, an Opus run costs about 12$');
});

test('blocked work (owner decision, dependencies) is listed with its reason and never suggested', () => {
  const s = snap([item('TASK-1', 'start-build', { blocked: { code: 'deps', detail: { waitingFor: ['TASK-9'] } } }), item('TASK-2', 'start-build', { blocked: { code: 'owner' } })]);
  const r = plan(s);
  assert.deepEqual(r.suggestions, []);
  assert.equal(r.status, 'blocked');
  assert.match(r.deferred.find((d) => d.item === 'TASK-1').reason, /TASK-9/);
  assert.equal(plan(snap([])).status, 'idle');
});

test('every suggestion carries a one-line reason in Arabic and its full reasoning', () => {
  const r = plan(snap([item('TASK-1', 'start-build', { priority: 'high', ownerWait: true, dependents: 2, readyAt: NOW - 40 * MIN })]));
  const [s] = r.suggestions;
  assert.match(s.reason, /^بدء البناء على Sonnet: أولوية عالية، ينتظر منذ 40 د، والمالك ينتظر النتيجة، وتتوقف عليه مهام عددها 2$/);
  assert.equal(s.reasoning.factors.weight, 8);
  assert.deepEqual(s.reasoning.allowedModels, ['sonnet']);
  assert.ok(!/[٠-٩]/.test(JSON.stringify(r)), 'western digits only');
  assert.ok(r.formula);
});

// ---------- solver: optimal versus greedy, time cap ----------

const cand = (key, value, load, extra = {}) => ({ key, kind: 'item', build: false, item: { id: key, action: 'task-gate' }, options: [{ model: null, value, load, gate: 0, heavy: 0, cost: 0, ...extra }] });
const ctx0 = { load: 4.5, gatesRunning: 0, heavyRunning: 0, budget: null };

test('fixed case: greedy takes the single best item, branch-and-bound finds the better pair', () => {
  const cfg = normalizeConfig({});
  const cands = [cand('A', 0.35, 3.5), cand('B', 0.3, 2), cand('C', 0.3, 2)]; // room for 4.0
  const g = solveGreedy(cands, cfg, ctx0);
  const e = solveExact(cands, cfg, ctx0);
  assert.deepEqual(g.choice.map((c) => c.cand.key), ['A']);
  assert.deepEqual(e.choice.map((c) => c.cand.key).sort(), ['B', 'C']);
  assert.ok(Math.abs(e.total - 0.6) < 1e-9 && Math.abs(g.total - 0.35) < 1e-9);
  assert.equal(e.solver, 'bnb');
  assert.equal(e.timedOut, false);
});

test('fixed case through plan(): a batch+MAIN gate against two task gates, the optimum beats greedy', () => {
  // room for 4.0: the batch (3.5) scores higher than one task gate (2.0) but lower than two
  const s = snap([item('TASK-1', 'merge', { readyAt: NOW }), item('TASK-2', 'task-gate', { readyAt: NOW - 60 * MIN }), item('TASK-3', 'task-gate', { readyAt: NOW - 60 * MIN })], { load: { one: 4.5, five: 4 } });
  const r = plan(s);
  assert.deepEqual(actions(r).sort(), ['task-gate:TASK-2', 'task-gate:TASK-3']);
  assert.ok(r.total > r.greedyTotal + 0.1, `optimum ${r.total} against greedy ${r.greedyTotal}`);
  assert.equal(r.solver, 'bnb');
  assert.equal(deferredCode(r, 'TASK-1'), 'load');
  noViolations(s, r);
});

// A small deterministic random generator, so a failure can be reproduced.
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const randomSnapshot = (rand, n) => {
  const acts = ['start-build', 'start-build', 'start-review', 'task-gate', 'merge', 'start-fix'];
  const classes = ['normal', 'big', 'design', 'mechanical', 'security'];
  const areas = ['search', 'admin', 'public-ui', 'data'];
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push(item(`TASK-${i + 1}`, acts[Math.floor(rand() * acts.length)], {
      priority: ['high', 'medium', 'low'][Math.floor(rand() * 3)], cls: classes[Math.floor(rand() * classes.length)],
      areas: rand() < 0.5 ? [areas[Math.floor(rand() * areas.length)]] : [], readyAt: NOW - Math.floor(rand() * 180) * MIN,
      held: rand() < 0.1, ownerWait: rand() < 0.15, dependents: Math.floor(rand() * 3),
    }));
  }
  const running = rand() < 0.5 ? [{ item: 'R', model: rand() < 0.5 ? 'opus' : 'sonnet', areas: [areas[Math.floor(rand() * areas.length)]], files: [] }] : [];
  return snap(items, { load: { one: rand() * 8, five: rand() * 8 }, running, gatesRunning: rand() < 0.3 ? ['MAIN'] : [] });
};

test('300 random cases of 20 items: the plan always respects every constraint and is never worse than greedy', () => {
  const rand = rng(42);
  let better = 0;
  for (let k = 0; k < 300; k++) {
    const s = randomSnapshot(rand, 20);
    const r = plan(s);
    noViolations(s, r);
    assert.ok(r.total >= r.greedyTotal - 1e-9, `case ${k}`);
    if (r.total > r.greedyTotal + 1e-9) better++;
    // real wall-clock under a parallel full suite can be preempted; the strict cap is asserted on the fake clock below
    assert.ok(r.elapsedMs < 250, `case ${k} took ${r.elapsedMs} ms`);
  }
  assert.ok(better > 0, 'the search beats greedy in some cases (the plan measured about 8%)');
});

test('time cap: the search stops at timeCapMs and returns the best feasible answer found (at least greedy)', () => {
  const cfg = normalizeConfig({ timeCapMs: 5, loadStart: 100, loadHard: 200 });
  const many = Array.from({ length: 40 }, (_, i) => cand(`K${i}`, 1 + (i % 3) * 1e-6, 1 + (i % 5)));
  let t = 0;
  const clock = () => (t += 0.01); // every call moves 10 microseconds: the cap is reached after a known number of nodes
  const tightCtx = { ...ctx0, load: 0 };
  const e = solveExact(many, { ...cfg, loadStart: 30 }, tightCtx, { clock });
  assert.equal(e.timedOut, true);
  const g = solveGreedy(many, { ...cfg, loadStart: 30 }, tightCtx);
  assert.ok(e.total >= g.total - 1e-9);
  const used = e.choice.reduce((sum, c) => sum + c.opt.load, 0);
  assert.ok(used <= 30, 'the timed-out answer still fits');

  // the real clock: plan() on 40 items comes back fast even when the search is cut
  const big = randomSnapshot(rng(7), 40);
  const started = Date.now();
  const r = plan(big, { timeCapMs: 20 });
  assert.ok(Date.now() - started < 1000);
  noViolations(big, r);
});

// ---------- inputs ----------

test('labels: priority, class and area with their defaults', () => {
  assert.deepEqual(priorityOf({ priority: 'high' }), { value: 'high', source: 'field' });
  assert.deepEqual(priorityOf({ labels: ['priority:low'] }), { value: 'low', source: 'label' });
  assert.deepEqual(priorityOf({}), { value: 'medium', source: 'default' });
  assert.deepEqual(classOf({ labels: ['class:design'] }), { value: 'design', source: 'label' });
  assert.deepEqual(classOf({ labels: ['class:nonsense'] }), { value: 'normal', source: 'default' });
  assert.deepEqual(areasOf({ labels: ['area:search+admin', 'area:Data', 'x'] }), ['search', 'admin', 'data']);
});

test('file areas: configured prefixes and folders learned from labelled merges (seen twice)', () => {
  let learned = learnAreas({}, ['admin'], ['src/app/admin/page.tsx', 'src/app/admin/x.tsx']);
  assert.deepEqual(areasFromFiles(['src/app/other.ts'], { learned }), [], 'seen once only');
  learned = learnAreas(learned, ['admin'], ['src/app/admin/y.tsx']);
  assert.deepEqual(areasFromFiles(['src/app/other.ts'], { learned }), ['admin']);
  assert.deepEqual(areasFromFiles(['lib/search/match.js'], { areaPaths: { search: ['lib/search/'] } }), ['search']);
});

test('durations: medians from the records once there are 3 samples, the plan\'s numbers before', () => {
  const d = durationsOf({ timing: { stage: { 'executor|opus': { n: 5, ms: 20 * MIN }, 'reviewer|sonnet': { n: 2, ms: MIN } } }, gateRuns: { full: [{ seconds: 600 }, { seconds: 540 }, { seconds: 660 }] } });
  assert.equal(d['build|opus'], 20);
  assert.equal(d['review|sonnet'], 2.5, 'two samples are not enough');
  assert.equal(d.gateFull, 10);
});

test('snapshot from the monitor state: each open task lands on its next step', () => {
  const t = (id, extra = {}) => ({ id, title: id, status: 'To Do', labels: [], dependencies: [], created_date: '2026-11-20T10:00:00Z', ...extra });
  const state = {
    machine: { one: 3, five: 2, gateIds: ['TASK-6'] },
    tasks: [
      t('TASK-1'), t('TASK-2', { labels: ['visual'] }), t('TASK-3', { dependencies: ['TASK-1'] }), t('TASK-4', { labels: ['needs-decision'] }),
      t('TASK-5'), t('TASK-6'), t('TASK-7', { labels: ['hold'] }), t('TASK-8'), t('TASK-9'), t('TASK-10', { status: 'Done' }), t('TASK-11', { check: { result: 'passed', finishedAt: '2026-11-20T11:00:00Z' } }),
      t('TASK-12', { status: 'In Progress' }),
    ],
    pipeline: { rows: [
      { id: 'TASK-5', step: 0, state: 'run', since: '2026-11-20T11:58:00Z' },
      { id: 'TASK-7', step: 3, state: 'wait', since: '2026-11-20T11:30:00Z' },
      { id: 'TASK-8', step: 4, state: 'wait', since: '2026-11-20T11:40:00Z' },
      { id: 'TASK-9', step: 5, state: 'wait', since: '2026-11-20T11:50:00Z', commit: 'abc1234' },
      { id: 'TASK-12', step: 1, state: 'wait', since: '2026-11-20T11:50:00Z', waitingOn: 'TASK-1' },
    ] },
    workers: [{ name: 'exec-task-5', role: 'executor', model: 'claude-opus-5-5', active: true, taskId: 'TASK-5', startedAt: '2026-11-20T11:58:00Z' }],
    usage: { models: [{ model: 'claude-fable-5-2', week: { costUsd: 12.5 } }] },
  };
  const s = buildSnapshot(state, { now: NOW, filesByTask: new Map([['TASK-5', ['src/a.js']]]), checks: { MAIN: { result: 'passed', commit: 'def56789aa' } } });
  const by = Object.fromEntries(s.items.map((i) => [i.id, i]));
  assert.equal(by['TASK-1'].action, 'start-build');
  assert.equal(by['TASK-2'].action, 'start-mockup');
  assert.deepEqual(by['TASK-3'].blocked, { code: 'deps', detail: { waitingFor: ['TASK-1'] } });
  // the hourglass row (waiting on TASK-1 after its build) is held back with the same reason, not proposed for review
  assert.deepEqual([by['TASK-12'].action, by['TASK-12'].blocked], ['start-review', { code: 'deps', detail: { waitingFor: ['TASK-1'] } }]);
  assert.ok(!plan(s).suggestions.some((x) => x.item === 'TASK-12'));
  // a waiting row whose agent finished long ago is still listed as held back, not dropped by the idle cut
  const old = { ...state, pipeline: { rows: state.pipeline.rows.map((r) => (r.id === 'TASK-12' ? { ...r, since: '2026-11-19T21:00:00Z' } : r)) }, workers: [...state.workers, { name: 'exec-task-12', role: 'executor', model: 'claude-sonnet-5-5', active: false, status: 'done', taskId: 'TASK-12', startedAt: '2026-11-19T20:00:00Z', lastActivity: '2026-11-19T21:00:00Z' }] };
  const late = Object.fromEntries(buildSnapshot(old, { now: NOW, filesByTask: new Map(), checks: {} }).items.map((i) => [i.id, i]));
  assert.deepEqual(late['TASK-12'] && late['TASK-12'].blocked, { code: 'deps', detail: { waitingFor: ['TASK-1'] } });
  assert.equal(by['TASK-4'].blocked.code, 'owner');
  assert.equal(by['TASK-5'], undefined, 'running');
  assert.equal(by['TASK-6'], undefined, 'its gate runs');
  assert.equal(by['TASK-7'].action, 'merge');
  assert.equal(by['TASK-7'].held, true);
  assert.deepEqual(by.MAIN.covers.map((c) => c.id), ['TASK-8']);
  assert.equal(by.DEPLOY.commit, 'def56789');
  assert.equal(by['TASK-11'].action, 'merge');
  assert.equal(by['TASK-1'].dependents, 1);
  assert.deepEqual(s.running, [{ item: 'TASK-5', action: 'start-build', model: 'opus', startedAt: '2026-11-20T11:58:00Z', areas: [], files: ['src/a.js'] }]);
  assert.equal(s.recentStarts.length, 1);
  assert.deepEqual(s.gatesRunning, ['TASK-6']);
  assert.equal(s.spent.fable, 12.5);
  const r = plan(s);
  noViolations(s, r);
  assert.ok(!r.suggestions.some((x) => ['TASK-3', 'TASK-4', 'TASK-7'].includes(x.item)));
});

// ---------- matcher and metrics ----------

const iso = (minutes) => new Date(NOW + minutes * MIN).toISOString();
const cycle = (minutes, suggestions, extra = {}) => ({ at: iso(minutes), status: suggestions.length ? 'ok' : 'blocked', load: 3, suggestions, violations: [], ...extra });
const sug = (action, item, model = null) => ({ action, item, model });

test('matcher: same item and model within 10 minutes; repeated suggestions are one episode', () => {
  const cycles = [
    cycle(0, [sug('start-build', 'TASK-1', 'sonnet'), sug('start-build', 'TASK-2', 'opus'), sug('task-gate', 'TASK-3')]),
    cycle(3, [sug('start-build', 'TASK-1', 'sonnet'), sug('start-build', 'TASK-2', 'opus'), sug('start-build', 'TASK-4', 'sonnet')]),
    cycle(6, [sug('merge', 'TASK-5')]),
  ];
  const events = [
    { at: NOW + 8 * MIN, family: 'build', item: 'TASK-1', model: 'sonnet' }, // 5 min after the last suggestion: match
    { at: NOW + 4 * MIN, family: 'build', item: 'TASK-2', model: 'sonnet' }, // other model
    { at: NOW + 30 * MIN, family: 'task-gate', item: 'TASK-3', model: null }, // too late: missed
  ];
  const eps = log.matchEpisodes(log.episodesOf(cycles), events, { now: NOW + 12 * MIN });
  const out = Object.fromEntries(eps.map((e) => [e.item, e.outcome]));
  assert.equal(eps.filter((e) => e.item === 'TASK-1').length, 1, 'one episode for two cycles');
  assert.deepEqual(out, { 'TASK-1': 'match', 'TASK-2': 'model-differs', 'TASK-3': 'missed', 'TASK-4': 'pending', 'TASK-5': 'pending' });
});

test('actual events come from agents, launches, gate runs (start = end - duration), merges and deploys', () => {
  const ev = log.actualEvents({
    agents: [{ task: 'TASK-1', role: 'executor', model: 'claude-sonnet-5', startedAt: iso(1) }, { task: 'TASK-1', role: 'reviewer', model: 'sonnet', startedAt: iso(5) }, { task: '', startedAt: iso(1) }],
    launches: [{ task: 'TASK-1', model: 'sonnet', at: iso(1) }, { task: 'TASK-2', model: 'opus', at: iso(2), description: 'Build x' }],
    gateRuns: { fast: [{ task: 'TASK-1', seconds: 60, at: iso(9) }], full: [{ task: 'MAIN', seconds: 600, at: iso(30) }] },
    merges: [{ backlogId: 'TASK-1', date: iso(12) }],
    deploys: [{ deployedAt: iso(40), commit: 'abc' }],
  });
  assert.deepEqual(ev.map((e) => `${e.family}:${e.item}:${e.model || ''}@${(e.at - NOW) / MIN}`), [
    'build:TASK-1:sonnet@1', 'build:TASK-2:opus@2', 'start-review:TASK-1:sonnet@5', 'task-gate:TASK-1:@8', 'merge:TASK-1:@12', 'main-gate:MAIN:@20', 'deploy:DEPLOY:@40',
  ]);
});

test('comparison: match rate, violations on both sides, idle time against the suggestions', () => {
  const cycles = [
    cycle(0, [sug('start-build', 'TASK-1', 'sonnet')]),
    cycle(3, [sug('start-build', 'TASK-2', 'sonnet')], { violations: [{ constraint: 'C5', item: 'TASK-9', detail: 'x' }] }),
    cycle(6, [], { status: 'blocked', load: 4 }),
    cycle(9, [], { status: 'idle' }),
  ];
  const events = [{ at: NOW + MIN, family: 'build', item: 'TASK-1', model: 'sonnet' }, { at: NOW + 20 * MIN, family: 'build', item: 'TASK-7', model: 'fable' }];
  const samples = [{ at: iso(19), one: 11, five: 9 }];
  const c = log.compare({ cycles, events, samples, tasks: [{ id: 'TASK-7', labels: [] }] }, { now: NOW + 60 * MIN, intervalMs: 3 * MIN, loadHard: 10 });
  assert.equal(c.episodes, 2);
  assert.deepEqual(c.outcomes, { match: 1, modelDiffers: 0, missed: 1, pending: 0 });
  assert.equal(c.matchRate, 0.5);
  assert.equal(c.violations.suggestions, 1);
  assert.deepEqual(c.violations.list.filter((v) => v.side === 'actual').map((v) => v.constraint).sort(), ['C2', 'fable']);
  assert.equal(c.idle.actualMinutes, 3, 'the TASK-2 cycle had work and nothing started');
  assert.equal(c.idle.suggestedMinutes, 3, 'the blocked cycle');
  assert.equal(c.loadOverHardMinutes, 1);
  assert.equal(c.unsuggestedActions, 1);
  assert.equal(c.activation.ready, false);
  assert.equal(c.daily.length, 1);
});

// ---------- the API ----------

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('GET /api/schedule and /api/schedule/compare: the shapes the page reads; nothing is executed', async (t) => {
  const port = await freePort();
  const task = (n, labels = '[]') => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: To Do\nlabels: ${labels}\ndependencies: []\npriority: high\ncreated_date: '2026-11-20 10:00'\n---\n\nbody\n`;
  const project = makeProject({ withGit: true, config: { port, scheduler: { mode: 'suggest' } }, files: {
    'backlog/tasks/task-1 - Work-1.md': task(1, '[class:design, area:search]'),
    'backlog/tasks/task-2 - Work-2.md': task(2),
  } });
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });

  const plan = await (await fetch(`${base}/api/schedule?fresh=1`)).json();
  for (const key of ['at', 'mode', 'status', 'headline', 'solver', 'suggestions', 'deferred', 'constraints', 'violations', 'inputs', 'formula']) assert.ok(key in plan, key);
  assert.equal(plan.mode, 'suggest');
  assert.deepEqual(plan.violations, []);
  assert.equal(plan.inputs.labels.open, 2);
  assert.equal(plan.inputs.labels.class, 1);
  const all = [...plan.suggestions, ...plan.deferred].map((s) => s.item).sort();
  assert.deepEqual(all, ['TASK-1', 'TASK-2']);
  for (const s of plan.suggestions) {
    for (const key of ['rank', 'action', 'item', 'model', 'score', 'reason', 'reasoning']) assert.ok(key in s, key);
    if (s.item === 'TASK-1') assert.equal(s.model, 'fable');
    if (s.item === 'TASK-2') assert.equal(s.model, 'sonnet');
  }

  const cmp = await (await fetch(`${base}/api/schedule/compare?days=3`)).json();
  for (const key of ['days', 'cycles', 'episodes', 'outcomes', 'matchRate', 'violations', 'idle', 'daily', 'recent', 'targets', 'activation']) assert.ok(key in cmp, key);
  assert.equal(cmp.days, 3);

  assert.equal((await fetch(`${base}/api/schedule`, { method: 'POST' })).status, 405);
  // suggest-only: computing a plan wrote nothing into the backlog
  assert.match(fs.readFileSync(path.join(project.root, 'backlog/tasks/task-1 - Work-1.md'), 'utf8'), /status: To Do/);
});

test('config: the scheduler block, its defaults and its limits', () => {
  const { loadConfig } = require('../plugin/monitor/lib/config');
  const p = makeProject({ config: { scheduler: { loadStart: 12, intervalSeconds: 30, budget: { fable: 300, opus: -1 } } } });
  const c = loadConfig({ cwd: p.root, env: {} }).scheduler;
  assert.equal(c.loadStart, 10, 'never above the hard limit');
  assert.equal(c.intervalSeconds, 180, 'outside 2-5 minutes: the default');
  assert.deepEqual(c.budget, { fable: 300 });
  const bad = makeProject({ config: { scheduler: { mode: 'auto' } } });
  assert.throws(() => loadConfig({ cwd: bad.root, env: {} }), /scheduler.mode/);
});

test('snapshot: a parked task whose last agent is old is not proposed (>6h idle), a recent one is', () => {
  const t = (id, extra = {}) => ({ id, title: id, status: 'In Progress', labels: [], dependencies: [], created_date: '2026-11-10T10:00:00Z', ...extra });
  const worker = (taskId, lastActivity) => ({ name: `exec-${taskId}`, role: 'executor', model: 'claude-sonnet-5-5', active: false, status: 'done', taskId, startedAt: lastActivity, lastActivity });
  const state = {
    machine: { one: 2, five: 2, gateIds: [] },
    tasks: [t('TASK-1'), t('TASK-2'), t('TASK-3', { status: 'To Do' })],
    pipeline: { rows: [] },
    workers: [worker('TASK-1', '2026-11-18T08:00:00Z'), worker('TASK-2', '2026-11-20T10:00:00Z')],
  };
  const by = Object.fromEntries(buildSnapshot(state, { now: NOW }).items.map((i) => [i.id, i]));
  assert.equal(by['TASK-1'], undefined, 'idle for two days');
  assert.equal(by['TASK-2'].action, 'start-review', 'idle for two hours');
  assert.equal(by['TASK-3'].action, 'start-build', 'never started: age alone does not drop it');
});

test('reasons: long waits read in hours or days with Western digits, not raw minutes', () => {
  const reason = (ageMin) => plan(snap([item('TASK-1', 'start-review', { readyAt: NOW - ageMin * MIN })])).suggestions[0].reason;
  assert.match(reason(2544), /، ينتظر منذ 42 س$/);
  assert.match(reason(3000), /، ينتظر منذ يومين$/);
  assert.match(reason(600), /، ينتظر منذ 10 س$/);
  assert.match(reason(90), /، ينتظر منذ 90 د$/);
  assert.match(reason(60 * 24 * 5), /، ينتظر منذ 5 أيام$/);
  assert.ok(!/[٠-٩]/.test(reason(2544)));
});

test('a one-value dependencies line (a string, not a list) holds the task back and never throws (0.2.41)', () => {
  const t = (id, extra = {}) => ({ id, title: id, status: 'To Do', labels: [], created_date: '2026-11-20T10:00:00Z', ...extra });
  const s = buildSnapshot({ tasks: [t('TASK-1', { dependencies: 'TASK-2' }), t('TASK-2', { dependencies: [] })], pipeline: { rows: [] } }, { now: NOW, filesByTask: new Map(), checks: {} });
  const blocked = Object.fromEntries((s.items || []).map((i) => [i.id, i.blocked && i.blocked.code]));
  assert.equal(blocked['TASK-1'], 'deps');
  assert.equal(blocked['TASK-2'] || null, null);
});

test('a failed merge, MAIN gate or deploy still gives the strip a next step: a fix that names the stage (0.2.42)', () => {
  const t = (id) => ({ id, title: id, status: 'In Progress', labels: [], dependencies: [], created_date: '2026-11-20T10:00:00Z' });
  const rows = [
    { id: 'TASK-1', step: 3, state: 'fail', since: '2026-11-20T11:30:00Z' },
    { id: 'TASK-2', step: 4, state: 'fail', since: '2026-11-20T11:40:00Z' },
    { id: 'TASK-3', step: 5, state: 'fail', since: '2026-11-20T11:50:00Z' },
  ];
  const s = buildSnapshot({ tasks: [t('TASK-1'), t('TASK-2'), t('TASK-3')], pipeline: { rows } }, { now: NOW, filesByTask: new Map(), checks: {} });
  const by = Object.fromEntries(s.items.map((i) => [i.id, i]));
  assert.deepEqual(['TASK-1', 'TASK-2', 'TASK-3'].map((id) => by[id] && [by[id].action, by[id].failedStage]), [['start-fix', 'merge'], ['start-fix', 'main'], ['start-fix', 'deploy']]);
  const r = plan(s);
  assert.equal(r.status, 'ok');
  const reasons = Object.fromEntries(r.suggestions.map((x) => [x.item, x.reason]));
  assert.ok(Object.values(reasons).length, 'the strip has something to show');
  const { translate } = require('../plugin/monitor/i18n');
  for (const [id, stage] of [['TASK-1', 'merge'], ['TASK-2', 'main'], ['TASK-3', 'deploy']]) if (reasons[id]) assert.ok(reasons[id].includes(translate('ar', `sched.stage.${stage}`)), reasons[id]);
});

test('(0.2.42) one failed MAIN gate proposes one fix; the other tasks it covered are listed as waiting for that fix', () => {
  const t = (id) => ({ id, title: id, status: 'In Progress', labels: [], dependencies: [], created_date: '2026-11-20T10:00:00Z' });
  const rows = ['TASK-1', 'TASK-2', 'TASK-3'].map((id) => ({ id, step: 4, state: 'fail', since: '2026-11-20T11:00:00Z' }));
  const s = buildSnapshot({ tasks: [t('TASK-1'), t('TASK-2'), t('TASK-3')], pipeline: { rows } }, { now: NOW, filesByTask: new Map(), checks: {} });
  const fixes = (s.items || []).filter((i) => i.action === 'start-fix');
  assert.equal(fixes.length, 3);
  assert.equal(fixes.filter((i) => !i.blocked).length, 1, 'one fix is proposed');
  const free = fixes.find((i) => !i.blocked).id;
  for (const held of fixes.filter((i) => i.blocked)) assert.deepEqual(held.blocked, { code: 'deps', detail: { waitingFor: [free] } });
});

test('limits written as strings ("10") still limit, and the greedy pass never takes an option worth less than nothing', () => {
  const cfg = normalizeConfig({ loadStart: '5', maxGates: '1', impact: { agent: '2' } });
  assert.equal(cfg.loadStart, 5);
  assert.equal(cfg.maxGates, 1);
  assert.equal(cfg.impact.agent, 2);
  assert.equal(cfg.impact.gateFull, 3.5, 'the other impacts keep their defaults');
  const two = plan(snap([item('TASK-1', 'task-gate'), item('TASK-2', 'task-gate', { priority: 'high' })], { load: { one: 1, five: 1 } }), cfg);
  assert.deepEqual(actions(two), ['task-gate:TASK-2'], 'maxGates "1" allows one gate');

  const greedy = solveGreedy([cand('A', 3, 1), cand('B', -2, 1), cand('C', 0, 1)], normalizeConfig({}), ctx0);
  assert.deepEqual(greedy.choice.map((c) => c.cand.key), ['A']);
  assert.equal(greedy.total, 3);
});
