// The gate's expected duration (lib/gate-estimate.js): the median of the last passed runs per lane, the config until there are enough.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { MONITOR_DIR, makeProject, projectEnv, runScript, readJson } = require('./helpers');
const { estimate, samplesOf, addRun, fallbackRunTest, KEEP_RUNS } = require('../plugin/monitor/lib/gate-estimate');

const at = (minutesAgo) => new Date(Date.parse('2026-11-19T12:00:00Z') - minutesAgo * 60000).toISOString();
const run = (seconds, minutesAgo, task = 'MAIN') => ({ seconds, at: at(minutesAgo), task, commit: 'abc1234' });

test('fewer than 3 passed runs: the configured usualSeconds', () => {
  assert.deepEqual(estimate('full', { usualSeconds: 360, history: {} }), { seconds: 360, source: 'config', samples: 0 });
  assert.deepEqual(estimate('full', { usualSeconds: 360, history: { full: [run(450, 20), run(455, 10)] } }), { seconds: 360, source: 'config', samples: 0 });
});

test('3 or more: the median of the last 5 passed runs of that lane, whatever the config says', () => {
  const history = { full: [run(100, 70), run(350, 60), run(440, 50), run(450, 40), run(460, 30), run(900, 20), run(455, 10)], fast: [run(40, 5, 'TASK-1')] };
  // the last five are 440, 450, 460, 900, 455: one slow run does not move the median
  assert.deepEqual(estimate('full', { usualSeconds: 360, history }), { seconds: 455, source: 'runs', samples: 5 });
  assert.equal(estimate('fast', { usualSeconds: 50, history }).source, 'config', 'another lane has its own runs');
  assert.deepEqual(estimate('full', { usualSeconds: 360, history: { full: [run(440, 3), run(450, 2), run(470, 1)] } }), { seconds: 450, source: 'runs', samples: 3 });
});

test('checks.json records count as samples when they really ran, once each, and never a failed, cached or fallback run', () => {
  const history = { fast: [run(41, 30, 'TASK-1')] };
  const checks = {
    'TASK-1': { task: 'TASK-1', lane: 'fast', result: 'passed', seconds: 41, finishedAt: at(30) }, // the same run as in the history
    'TASK-2': { task: 'TASK-2', lane: 'fast', result: 'passed', seconds: 45, finishedAt: at(20) },
    'TASK-3': { task: 'TASK-3', lane: 'fast', result: 'failed', seconds: 9, finishedAt: at(15) },
    'TASK-4': { task: 'TASK-4', lane: 'fast', result: 'passed', cached: true, finishedAt: at(12) },
    'TASK-5': { task: 'TASK-5', lane: 'fast', result: 'passed', seconds: 43, finishedAt: at(10) },
    'TASK-6': { task: 'TASK-6', lane: 'full', result: 'passed', seconds: 200, finishedAt: at(8) }, // old branch: fell back to full
    'TASK-7': { task: 'TASK-7', lane: 'fast', result: 'running', startedAt: at(1) },
    MAIN: { task: 'MAIN', lane: 'full', result: 'passed', seconds: 450, finishedAt: at(5) },
    broken: null,
  };
  const isFallbackRun = fallbackRunTest('fast');
  assert.deepEqual(samplesOf('fast', { history, checks, isFallbackRun }).map((s) => s.seconds), [43, 45, 41]);
  assert.deepEqual(estimate('fast', { usualSeconds: 50, history, checks, isFallbackRun }), { seconds: 43, source: 'runs', samples: 3 });
  assert.deepEqual(samplesOf('full', { history, checks, isFallbackRun }).map((s) => s.task), ['MAIN']);
  assert.deepEqual(samplesOf('full', { history, checks, isFallbackRun: fallbackRunTest('full') }).map((s) => s.task), ['MAIN', 'TASK-6'], 'a project whose task gates run full has no fallback');
});

test('a damaged history file or entry is ignored, and the history keeps only the latest runs', () => {
  assert.equal(estimate('full', { usualSeconds: 360, history: { full: 'nope' } }).source, 'config');
  assert.equal(estimate('full', { usualSeconds: 360, history: { full: [null, { seconds: 'x', at: at(1) }, { seconds: 5 }, run(450, 1)] } }).source, 'config');
  const runs = { full: [null] };
  for (let i = 0; i < KEEP_RUNS + 5; i++) addRun(runs, 'full', run(400 + i, 100 - i));
  assert.equal(runs.full.length, KEEP_RUNS);
  assert.equal(runs.full.at(-1).seconds, 400 + KEEP_RUNS + 4);
});

const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CACHE: '1' };
const runsOf = (project) => readJson(path.join(project.stateDir, 'gate-runs.json'));

test('verify.js records every real pass as a run of its lane, says what it expects, and never records a failure', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js', usualSeconds: 77 } } } }, files: { 'gate.js': "process.exit(require('fs').existsSync('fail') ? 1 : 0);\n" } });
  const first = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(first.stdout, /MAIN: expected about 77s \(the time set for this check in the settings, until 3 passed full runs are recorded\)/);
  for (let i = 0; i < 2; i++) assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  const runs = runsOf(project);
  assert.equal(runs.full.length, 3);
  assert.deepEqual(Object.keys(runs.full[0]).sort(), ['at', 'commit', 'seconds', 'task']);
  fs.writeFileSync(path.join(project.root, 'fail'), '');
  const failed = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /expected about \d+s \(median of the last 3 passed full runs\)/);
  assert.equal(runsOf(project).full.length, 3, 'a failed run is not a sample');
});

test('a lane without its own usualSeconds is not said to be set in the settings', () => {
  for (const lane of [{ command: 'node gate.js' }, { command: 'node gate.js', usualSeconds: 0 }]) {
    const project = makeProject({ withGit: true, config: { gate: { lanes: { full: lane } } }, files: { 'gate.js': 'process.exit(0);\n' } });
    const out = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stdout, /MAIN: expected about 300s \(a first estimate, until 3 passed full runs are recorded\)/);
  }
});

test('the monitor calls the usual time of a lane without usualSeconds a first estimate, not the config\'s', () => {
  const lanes = snapshotOf(makeProject({ config: { gate: { lanes: { full: { command: 'npm run verify' } } } } })).lanes;
  assert.deepEqual([lanes.full.usualMs, lanes.full.usualSource], [300000, 'default']);
});

test('a pass served from the gate cache is not a run', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1' } }).status, 0);
  const cached = runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1' } });
  assert.match(cached.stdout, /from the gate cache/);
  assert.equal(runsOf(project).full.length, 1);
});

// gate-live.js reads its project config when it is loaded, so it is asked in a child process.
const snapshotOf = (project) => JSON.parse(execFileSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(MONITOR_DIR, 'lib', 'gate-live.js'))}).snapshot(['MAIN'])))`], { cwd: project.root, encoding: 'utf8', env: projectEnv(project) }));

test('the monitor shows the median of the recorded runs for a running gate, and the config while there are too few', () => {
  const project = makeProject({ config: { gate: { lanes: { full: { command: 'npm run verify', usualSeconds: 360 } } } } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const now = Date.now();
  const ago = (minutes) => new Date(now - minutes * 60000).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ MAIN: { task: 'MAIN', lane: 'full', result: 'running', commit: 'abc1234', startedAt: ago(1) } }));
  let snap = snapshotOf(project);
  assert.deepEqual([snap.running[0].usualMs, snap.running[0].usualSource], [360000, 'config']);
  assert.deepEqual([snap.lanes.full.usualMs, snap.lanes.full.usualSource, snap.lanes.full.configUsualMs], [360000, 'config', 360000]);
  // the suite grew to about 450s: MAIN is running, so checks.json has no finished MAIN record at all
  fs.writeFileSync(path.join(project.stateDir, 'gate-runs.json'), JSON.stringify({ full: [440, 452, 449, 461].map((seconds, i) => ({ seconds, at: ago(200 - i * 30), task: 'MAIN', commit: 'abc1234' })) }));
  snap = snapshotOf(project);
  assert.deepEqual([snap.running[0].usualMs, snap.running[0].usualSource, snap.running[0].usualSamples], [Math.round((449 + 452) / 2) * 1000, 'runs', 4]);
  assert.equal(snap.lanes.full.usualMs, snap.running[0].usualMs);
});

test('the page says where the usual time comes from', () => {
  const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
  assert.match(html, /usualNote\(g\)/);
  assert.match(html, /g\.usualSource === 'runs'/);
});

test('a copy of a batch gate\'s record (batchGate) is no sample: the run is counted once, under the task that ran it', () => {
  const run = { lane: 'full', result: 'passed', seconds: 400, finishedAt: '2026-12-01T00:00:00.000Z' };
  const checks = { 'TASK-3': { ...run, task: 'TASK-3' }, 'TASK-1': { ...run, task: 'TASK-1', batchGate: 'TASK-3' }, 'TASK-2': { ...run, task: 'TASK-2', batchGate: 'TASK-3' } };
  assert.deepEqual(samplesOf('full', { checks }).map((s) => s.task), ['TASK-3']);
});
