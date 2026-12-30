// The expected finish (lib/eta.js): the longest chain among the running work, one shared MAIN Gate and Deploy, and metamorphic checks
// (more progress never means a later finish; work that is already finished changes nothing).
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeEta } = require('../plugin/monitor/lib/eta');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const DUR = { 'build|fable': 8, 'build|sonnet': 3, 'build|opus': 13, 'review|sonnet': 2, 'review|opus': 4, gateFast: 1, gateFull: 10, deploy: 3, merge: 0.5 };
const TIMING = { stage: { 'executor|fable': { n: 13 }, 'executor|sonnet': { n: 20 }, 'reviewer|sonnet': { n: 12 } }, gate: { n: 25 } };
const agentRow = (id, { model = 'fable', progress, startedMin = 1, step = 0 } = {}) => ({
  id, step, state: 'run', since: new Date(NOW - startedMin * MIN).toISOString(),
  agent: { id: `exec-${id}`, role: step === 1 ? 'reviewer' : 'executor', model, startedAt: new Date(NOW - startedMin * MIN).toISOString(), ...(progress == null ? {} : { progress }) },
});
const eta = (rows, extra = {}) => computeEta({ rows, durations: DUR, timing: TIMING, now: NOW, load: { five: 2 }, ...extra });
const kinds = (r) => r.stages.map((s) => s.kind);

test('nothing running: idle', () => {
  assert.equal(eta([]).idle, true);
  assert.equal(eta([{ id: 'TASK-1', step: 0, state: 'wait' }]).idle, true, 'a task that has not started does not count');
  assert.equal(eta([{ id: 'TASK-1', step: 2, state: 'fail' }]).idle, true, 'a failed task does not count');
});

test('one agent: remaining + review + fast Gate + Merge + MAIN + Deploy', () => {
  const r = eta([agentRow('TASK-1', { model: 'sonnet', progress: 50, startedMin: 1.5 })]);
  assert.deepEqual(kinds(r), ['build', 'review', 'gateFast', 'merge', 'main', 'deploy']);
  assert.equal(r.minutes, 1.5 + 2 + 1 + 0.5 + 10 + 3);
  assert.equal(r.at, new Date(NOW + r.minutes * MIN).toISOString());
});

test('chains run in parallel: the longest one decides, and MAIN and Deploy are counted once', () => {
  const a = agentRow('TASK-1', { model: 'sonnet', progress: 0, startedMin: 0 });
  const b = agentRow('TASK-2', { model: 'opus', progress: 0, startedMin: 0 });
  const both = eta([a, b]);
  assert.equal(both.chain, 'TASK-2');
  assert.equal(both.minutes, eta([b]).minutes);
  assert.equal(kinds(both).filter((k) => k === 'main').length, 1);
  assert.equal(kinds(both).filter((k) => k === 'deploy').length, 1);
  assert.deepEqual(both.stages.find((s) => s.kind === 'deploy').covers, ['TASK-1', 'TASK-2']);
});

test('stages already done are skipped: a task at the Merge only needs Merge, MAIN and Deploy; at Deploy only Deploy', () => {
  const merge = eta([{ id: 'TASK-3', step: 3, state: 'wait' }]);
  assert.deepEqual(kinds(merge), ['merge', 'main', 'deploy']);
  const dep = eta([{ id: 'TASK-3', step: 5, state: 'wait' }]);
  assert.deepEqual(kinds(dep), ['deploy']);
  assert.equal(dep.minutes, 3);
});

test('the remaining time of an agent never drops under 15% of its usual time, and past its usual time the answer says so', () => {
  const near = eta([agentRow('TASK-1', { model: 'opus', progress: 100, startedMin: 1 })]);
  assert.equal(near.stages[0].minutes, 2); // 15% of 13 = 1.95, one decimal
  assert.equal(near.overdue, false);
  const late = eta([agentRow('TASK-1', { model: 'sonnet', progress: 40, startedMin: 9 })]);
  assert.equal(late.overdue, true);
  assert.equal(late.confidence.level, 1);
});

test('the range is +-30% on the running stage and +-15% on the fixed ones', () => {
  const r = eta([agentRow('TASK-1', { model: 'sonnet', progress: 0, startedMin: 0 })]);
  const running = 3; const fixed = 2 + 1 + 0.5 + 10 + 3;
  assert.ok(Math.abs(r.lo - (running * 0.7 + fixed * 0.85)) < 0.06);
  assert.ok(Math.abs(r.hi - (running * 1.3 + fixed * 1.15)) < 0.06);
  assert.ok(r.lo < r.minutes && r.minutes < r.hi);
});

test('confidence: past runs, then a barely begun stage and a loaded machine take a level each', () => {
  const base = agentRow('TASK-1', { model: 'fable', progress: 50, startedMin: 2 });
  assert.equal(eta([base]).confidence.level, 3);
  assert.equal(eta([agentRow('TASK-1', { model: 'fable', progress: 3, startedMin: 1 })]).confidence.level, 2);
  assert.equal(eta([base], { load: { five: 9 } }).confidence.level, 2);
  assert.equal(eta([base], { timing: { stage: { 'executor|fable': { n: 4 } } } }).confidence.level, 2);
  assert.equal(eta([base], { timing: { stage: {} } }).confidence.level, 1);
});

// ---- metamorphic ----

test('metamorphic: more reported progress never means a later finish', () => {
  let previous = Infinity;
  for (const progress of [0, 10, 25, 50, 75, 90, 100]) {
    const m = eta([agentRow('TASK-1', { model: 'opus', progress, startedMin: 1 })]).minutes;
    assert.ok(m <= previous, `progress ${progress}: ${m} <= ${previous}`);
    previous = m;
  }
});

test('metamorphic: time passing never means a later finish (the clock time stays put when nothing is late)', () => {
  const rows = (min) => [agentRow('TASK-1', { model: 'sonnet', startedMin: min })];
  const at = (min) => computeEta({ rows: rows(min), durations: DUR, timing: TIMING, now: NOW, load: { five: 1 } }).minutes;
  assert.ok(at(2) <= at(1) && at(1) <= at(0));
});

test('metamorphic: a task that moved one stage on never finishes later', () => {
  const steps = [2, 3, 4, 5].map((step) => eta([{ id: 'TASK-1', step, state: 'wait' }]).minutes);
  for (let i = 1; i < steps.length; i += 1) assert.ok(steps[i] <= steps[i - 1]);
});

test('metamorphic: finished work, failed work, waiting tasks and agents with no task change nothing', () => {
  const rows = [agentRow('TASK-1', { model: 'fable', progress: 30, startedMin: 2 })];
  const base = eta(rows);
  const extras = [{ id: 'TASK-9', step: 6, state: 'done' }, { id: 'TASK-8', step: 2, state: 'fail' }, { id: 'TASK-7', step: 0, state: 'wait' }, { id: 'TASK-6', step: 2, state: 'hold' }];
  assert.deepEqual(eta([...rows, ...extras]), base);
  assert.deepEqual(eta([...extras, ...rows]), base, 'the order of the rows does not matter');
});

test('metamorphic: a second task that is shorter than the longest one changes nothing but who it covers', () => {
  const long = agentRow('TASK-1', { model: 'opus', progress: 0, startedMin: 0 });
  const short = { id: 'TASK-2', step: 3, state: 'wait' };
  const one = eta([long]); const two = eta([long, short]);
  assert.equal(two.minutes, one.minutes);
  assert.equal(two.chain, 'TASK-1');
});

test('with nothing running the answer says which step it waits for, so the page shows no clock for work nobody started', () => {
  const merged = [{ id: 'TASK-755', step: 4, state: 'wait' }, { id: 'TASK-757', step: 4, state: 'wait' }];
  assert.equal(eta(merged).waiting, 'main', 'merged tasks waiting for the full gate');
  assert.equal(eta([{ id: 'TASK-1', step: 2, state: 'wait' }]).waiting, 'gateFast');
  assert.equal(eta([{ id: 'TASK-1', step: 1, state: 'wait' }]).waiting, 'review');
  assert.equal(eta([{ id: 'TASK-1', step: 5, state: 'wait' }]).waiting, 'deploy');
  assert.equal(eta([...merged, { id: 'TASK-756', step: 4, state: 'run', since: new Date(NOW - 2 * MIN).toISOString() }]).waiting, '', 'the full gate runs: a real clock');
  assert.equal(eta([agentRow('TASK-1', { model: 'fable', startedMin: 2 }), ...merged]).waiting, '', 'one running agent is enough');
  assert.equal(eta([]).waiting, undefined, 'idle answers stay as they were');
});

test('issue #2: the running stage uses the agent\'s set time; a stage still to come and the scheduler durations do not', () => {
  const plainRow = agentRow('TASK-1', { model: 'fable', startedMin: 10 });
  const setRow = { ...plainRow, agent: { ...plainRow.agent, expectedMs: 60 * MIN } };
  const before = eta([plainRow]).stages.find((s) => s.kind === 'build');
  const after = eta([setRow]).stages.find((s) => s.kind === 'build');
  assert.deepEqual([before.minutes, before.over], [1.2, true], 'past the 8-minute median: 15% of it left, overdue');
  assert.deepEqual([after.minutes, after.over], [50, false], '10 of the 60 set minutes');
  assert.equal(eta([setRow]).overdue, false);
  for (const bad of [0, 61 * 1000, 400 * MIN]) assert.equal(eta([{ ...plainRow, agent: { ...plainRow.agent, expectedMs: bad } }]).stages[0].minutes, 1.2, String(bad));
  // at the review step the set time belongs to the reviewer that runs; the build is behind it and nothing else changes
  const review = agentRow('TASK-2', { model: 'sonnet', step: 1, startedMin: 1 });
  assert.equal(eta([{ ...review, agent: { ...review.agent, expectedMs: 20 * MIN } }]).stages[0].minutes, 19);
  const { durationsOf } = require('../plugin/monitor/lib/scheduler/inputs');
  const timing = { stage: { 'executor|opus': { n: 5, ms: 20 * MIN } }, byKind: { 'executor|opus|task': { n: 5, ms: 90 * MIN }, 'executor|opus|side': { n: 5, ms: MIN } } };
  assert.equal(durationsOf({ timing, gateRuns: {} })['build|opus'], 20, 'the split buckets never feed the scheduler durations');
});

test('a local task: build and review only, no gate, merge, MAIN or deploy (0.2.41)', () => {
  const r = eta([{ ...agentRow('TASK-1', { model: 'sonnet', progress: 50, startedMin: 1.5 }), local: true }]);
  assert.deepEqual(kinds(r), ['build', 'review']);
  assert.equal(eta([{ id: 'TASK-2', step: 2, state: 'wait', local: true }]).idle, true, 'a local task waiting to be marked Done has nothing left to time');
});

test('a local chain longer than the shipped ones does not get the MAIN and Deploy tail on top (0.2.42)', () => {
  // local: Opus build (13) + review (2) = 15; shipped: waits for the MAIN gate (10) + deploy (3) = 13
  const local = { ...agentRow('TASK-1', { model: 'opus', progress: 0, startedMin: 0 }), local: true };
  const shipped = { id: 'TASK-2', step: 4, state: 'wait' };
  const r = eta([local, shipped]);
  assert.equal(r.minutes, 15, 'max(local 15, shipped 13), not 15 + 13');
  assert.equal(r.chain, 'TASK-1');
  assert.deepEqual(kinds(r), ['build', 'review']);
  assert.deepEqual(r.chains, [{ id: 'TASK-1', minutes: 15 }, { id: 'TASK-2', minutes: 13 }]);
  assert.ok(r.hi <= 15 * 1.3 + 0.1, `hi ${r.hi} has no tail either`);
  // a shipped chain that is longer still decides, with its tail
  const long = eta([{ ...agentRow('TASK-1', { model: 'sonnet', progress: 0, startedMin: 0 }), local: true }, shipped]);
  assert.equal(long.minutes, 13);
  assert.deepEqual(kinds(long), ['main', 'deploy']);
});

test('a task on Console credit that waits between two runs is no part of the finish: nobody knows when it goes on', () => {
  const row = (id, stepKind) => ({ id, step: 0, state: 'run', since: '2026-12-01T10:00:00.000Z', agent: { id: `credit-${id}`, role: 'executor', model: 'sonnet', startedAt: '2026-12-01T10:00:00.000Z', ...(stepKind ? { credit: true, stepKind } : {}) } });
  const now = Date.parse('2026-12-01T10:00:00.000Z'); const durations = { 'build|sonnet': 3, 'review|sonnet': 2 };
  for (const stepKind of ['wait', 'owner', 'turn']) assert.deepEqual(computeEta({ rows: [row('TASK-1', stepKind)], durations, now }), { idle: true }, stepKind);
  assert.equal(computeEta({ rows: [row('TASK-1', 'review')], durations, now }).minutes > 0, true);
  assert.equal(computeEta({ rows: [row('TASK-1', 'wait'), row('TASK-2')], durations, now }).chain, 'TASK-2');
});

test('a running deploy counts down by the time it has run, and past its usual time it is overdue', () => {
  const deploying = (ranMin) => eta([{ id: 'TASK-3', step: 5, state: 'run', since: new Date(NOW - ranMin * MIN).toISOString() }]);
  assert.deepEqual([deploying(1).minutes, deploying(1).overdue, deploying(1).stages[0].over], [2, false, false]);
  const late = deploying(10);
  assert.deepEqual([late.minutes, late.overdue, late.stages[0].over, late.confidence.level], [0.5, true, true, 1], '15% of the usual time is left (0.45)');
  // another task has not reached the deploy yet: the one deploy at the end is still whole
  const other = eta([{ id: 'TASK-3', step: 5, state: 'run', since: new Date(NOW - 10 * MIN).toISOString() }, { id: 'TASK-4', step: 3, state: 'wait' }]);
  assert.deepEqual([other.stages.find((s) => s.kind === 'deploy').minutes, other.overdue], [3, false]);
});
