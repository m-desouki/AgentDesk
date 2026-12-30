// A gate someone stopped is "stopped", not "failed": no red banner, old SIGTERM entries read the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeStartedProject: makeProject, projectEnv } = require('./helpers');
const { isStoppedCheck, readCheck, readChecks } = require('../plugin/monitor/lib/gate-result');
const { todaySummary } = require('../plugin/monitor/lib/today');

const root = path.join(__dirname, '..', 'plugin', 'monitor');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('gate-result: an old "stopped by SIGTERM" failure with 0 failing tests reads as stopped', () => {
  const old = { task: 'TASK-745', result: 'failed', reason: 'stopped by SIGTERM' };
  assert.equal(readCheck(old).result, 'stopped');
  assert.equal(old.result, 'failed', 'history is not rewritten');
  assert.equal(readCheck({ result: 'failed', note: 'stopped by SIGINT' }).result, 'stopped');
  assert.equal(readCheck({ result: 'stopped' }).result, 'stopped');
});

test('gate-result: real failures stay failed', () => {
  assert.equal(readCheck({ result: 'failed', exitCode: 1 }).result, 'failed');
  assert.equal(readCheck({ result: 'failed', note: 'not run: checkout busy' }).result, 'failed');
  assert.equal(readCheck({ result: 'failed', reason: 'stopped by SIGTERM', summary: { fail: 2 } }).result, 'failed');
  assert.equal(isStoppedCheck(null), false);
  assert.equal(readChecks({ a: { result: 'passed' }, b: { result: 'failed', reason: 'stopped by SIGTERM' } }).b.result, 'stopped');
});

test('today: a stopped gate does not count as a failed gate', () => {
  const now = Date.now();
  const checks = { 'TASK-745': { result: 'failed', reason: 'stopped by SIGTERM', finishedAt: new Date(now - 1000).toISOString() }, 'TASK-9': { result: 'failed', finishedAt: new Date(now - 1000).toISOString() } };
  assert.equal(todaySummary({ now, checks }).gatesFailed, 1);
});

test('verify.js records result stopped for a signal, failed otherwise (a timeout stays failed)', () => {
  const src = read('verify.js');
  assert.match(src, /const stopped = !ok && !moved && \(!timedOut && !!signal\)/);
  assert.match(src, /result: ok \? 'passed' : stopped \? 'stopped' : 'failed'/);
});

test('page: stopped gates get a neutral row, never the red failure state, and a lucide icon', () => {
  const html = read('index.html');
  assert.match(html, /const halted = g\.result === 'stopped'/);
  assert.match(html, /halted \? 'halt' : 'fail'/);
  assert.match(html, /\.ox-st\.k-info, \.ox-st\.halt \{ color: var\(--faint\)/);
  assert.match(html, /halt: 'circleStop'/);
  // the failed-gate banner only reads result "failed"
  assert.match(html, /if \(gate\.result !== 'failed'/);
  assert.match(read('i18n.js'), /'recent\.stopped': 'تم إيقاف الفحص'/);
});

test('server: stopped check waits for a new run in the pipeline and the gate list includes it', () => {
  assert.match(read('server.js'), /check\.result === 'stopped' && checkAt >= lastAt\) \{ step = 2; state = 'wait'/);
  assert.match(read('lib/gate-live.js'), /c\.result === 'stopped'\) && c\.finishedAt/);
});

test('a stopped record with failing tests in its log is shown as failed; the top pill is neutral for a stopped gate', () => {
  assert.match(read('lib/gate-live.js'), /c\.result === 'stopped' && st && \(st\.fail > 0/);
  assert.match(read('index.html'), /last\.result === 'stopped' \? 'halt' : 'fail'/);
});

test('the last full gate stays in the list, however many task gates ended after it', { skip: process.platform === 'win32' && 'runs a script in a project in the temp folder, not tried on Windows' }, () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const check = (task, hoursAgo) => ({ task, lane: 'full', commit: 'abc1234', result: 'failed', finishedAt: new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString() });
  const checks = Object.fromEntries([check('MAIN', 50), ...Array.from({ length: 9 }, (_, i) => check(`TASK-${i + 1}`, i + 1))].map((one) => [one.task, one]));
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify(checks));
  const res = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(root, 'lib', 'gate-live.js'))}).snapshot([], 3).recent.map((one) => one.id)))`], { cwd: project.root, env: projectEnv(project), encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), ['TASK-1', 'TASK-2', 'TASK-3', 'MAIN']);
});

// TASK-676 (audit L-E): a running record stamped ahead of the clock is not "started a moment ago"
test('a killed gate whose record is dated in the future is not listed as running', { skip: process.platform === 'win32' && 'runs a script in a project in the temp folder, not tried on Windows' }, () => {
  const project = makeProject();
  fs.mkdirSync(project.stateDir, { recursive: true });
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const record = (task, startedAt) => ({ task, lane: 'full', result: 'running', startedAt });
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': record('TASK-1', at(2 * 86400000)), 'TASK-2': record('TASK-2', at(-1000)) }));
  const res = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(root, 'lib', 'gate-live.js'))}).snapshot([]).running.map((one) => one.id))); process.exit(0)`], { cwd: project.root, env: projectEnv(project), encoding: 'utf8', timeout: 30000 });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), ['TASK-2']);
});
