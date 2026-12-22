// The browser lock: a gate whose plan has browser files waits for a running full (MAIN) gate and the full gate waits for
// it; task gates without browser files take no lock; task gates with browser files still run side by side.
// Incident 2026-11-29: the MAIN gate failed ("fixture server exited 1") while a TASK gate ran its browser files at the same time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { git, makeProject, startScript, runScript, readJson, waitFor } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CAFFEINATE: '1', VERIFY_LOCK_WAIT_S: '30', VERIFY_NO_CACHE: '1' };
// Each gate ends when `.monitor/go` appears in its own checkout. The plan prints .monitor/plan.json (or fails on .monitor/plan-fail).
const FLAG_GATE = "const fs = require('fs'); const t = setInterval(() => { if (fs.existsSync('.monitor/go')) { clearInterval(t); process.exit(0); } }, 30);\n";
const PLAN = "const fs = require('fs'); if (fs.existsSync('.monitor/plan-fail')) process.exit(3); let files = []; try { files = JSON.parse(fs.readFileSync('.monitor/plan.json', 'utf8')); } catch {} console.log('a banner line'); console.log(JSON.stringify({ browserFiles: files }));\n";

const browserProject = () => makeProject({
  withGit: true,
  config: { gate: { lanes: { full: { command: 'node wait-for-flag.js' }, fast: { command: 'node wait-for-flag.js', planCommand: 'node plan.js' } } } },
  files: { 'wait-for-flag.js': FLAG_GATE, 'plan.js': PLAN },
});
const worktree = (project, name, { plan, planFails = false } = {}) => {
  const dir = path.join(project.root, '..', `${path.basename(project.root)}-${name}`);
  git(project.root, 'worktree', 'add', '-q', dir, '-b', name);
  fs.mkdirSync(path.join(dir, '.monitor'), { recursive: true });
  if (plan) fs.writeFileSync(path.join(dir, '.monitor', 'plan.json'), JSON.stringify(plan));
  if (planFails) fs.writeFileSync(path.join(dir, '.monitor', 'plan-fail'), '');
  return dir;
};
const go = (dir) => { fs.mkdirSync(path.join(dir, '.monitor'), { recursive: true }); fs.writeFileSync(path.join(dir, '.monitor', 'go'), ''); };
const checksOf = (project) => readJson(path.join(project.stateDir, 'checks.json'));
const running = (project, id) => () => checksOf(project)[id]?.result === 'running';

test('a task gate with browser files waits for browser lock while MAIN runs, and says so', async () => {
  const project = browserProject();
  const wt = worktree(project, 'task-2', { plan: ['a-browser.test.js'] });
  const main = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(running(project, 'MAIN'), { what: 'MAIN to start' });
  const task = startScript(project, 'verify.js', ['TASK-2', wt], { env: GATE_ENV });
  await waitFor(() => /waiting for browser lock \(MAIN running\)/.test(task.output()), { what: 'the task gate to wait' });
  assert.match(task.output(), /TASK-2: browser plan: 1 browser file\(s\) \(a-browser\.test\.js\), so this gate takes the browser lock/);
  assert.match(task.output(), /^GATE-STEP waiting-for-browser-lock$/m);
  assert.notEqual(checksOf(project)['TASK-2']?.result, 'running', 'it has not started its tests');
  go(project.root);
  assert.equal((await main.exited).status, 0);
  await waitFor(running(project, 'TASK-2'), { what: 'the task gate to start after MAIN' });
  go(wt);
  const result = await task.exited;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(fs.readFileSync(path.join(project.stateDir, 'logs', 'TASK-2.log'), 'utf8'), /^browser plan: 1 browser file/m);
});

test('a task gate without browser files runs beside a running MAIN, with no lock', async () => {
  const project = browserProject();
  const wt = worktree(project, 'task-3', { plan: [] });
  const main = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(running(project, 'MAIN'), { what: 'MAIN to start' });
  go(wt);
  const result = runScript(project, 'verify.js', ['TASK-3', wt], { env: GATE_ENV });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /browser plan: no browser files, so this gate runs without the browser lock/);
  assert.doesNotMatch(result.stdout, /waiting/);
  assert.equal(checksOf(project).MAIN.result, 'running', 'MAIN was still running');
  go(project.root);
  assert.equal((await main.exited).status, 0);
});

test('MAIN waits for task gates running browser files; those task gates run side by side', async () => {
  const project = browserProject();
  const wt2 = worktree(project, 'task-2', { plan: ['a-browser.test.js'] });
  const wt3 = worktree(project, 'task-3', { plan: ['b-browser.test.js'] });
  const two = startScript(project, 'verify.js', ['TASK-2', wt2], { env: GATE_ENV });
  const three = startScript(project, 'verify.js', ['TASK-3', wt3], { env: GATE_ENV });
  await waitFor(() => running(project, 'TASK-2')() && running(project, 'TASK-3')(), { what: 'both task gates to run at once' });
  const main = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(() => /MAIN: waiting for browser lock \(TASK-\d, TASK-\d with browser files running\)/.test(main.output()), { what: 'MAIN to wait' });
  go(wt2);
  assert.equal((await two.exited).status, 0);
  assert.notEqual(checksOf(project).MAIN?.result, 'running', 'MAIN still waits for TASK-3');
  go(wt3);
  assert.equal((await three.exited).status, 0);
  await waitFor(running(project, 'MAIN'), { what: 'MAIN to start after the task gates' });
  go(project.root);
  const result = await main.exited;
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test('a plan that cannot be read counts as browser files: the gate takes the browser lock', async () => {
  const project = browserProject();
  const wt = worktree(project, 'task-4', { planFails: true });
  const main = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(running(project, 'MAIN'), { what: 'MAIN to start' });
  const task = startScript(project, 'verify.js', ['TASK-4', wt], { env: { ...GATE_ENV, VERIFY_BROWSER_WAIT_S: '1' } });
  const result = await task.exited;
  assert.equal(result.status, 1, 'the wait ran out while MAIN ran');
  assert.match(result.stdout, /browser plan: `node plan\.js` could not be read \(exit 3\), so this gate takes the browser lock/);
  assert.match(result.stdout, /waiting for browser lock \(MAIN running\)/);
  assert.match(result.stderr, /not run: another gate is still running for the browser lock \(MAIN.*raise AGENTDESK_GATE_BROWSER_WAIT_S/);
  go(project.root);
  assert.equal((await main.exited).status, 0);
});

test('the browser wait has its own budget, counted from when it starts, not the lock budget from process start', async () => {
  const project = browserProject();
  const wt = worktree(project, 'task-5', { plan: ['a-browser.test.js'] });
  const main = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(running(project, 'MAIN'), { what: 'MAIN to start' });
  // VERIFY_LOCK_WAIT_S=1 would have ended this wait after a second before 0.2.19
  const task = startScript(project, 'verify.js', ['TASK-5', wt], { env: { ...GATE_ENV, VERIFY_LOCK_WAIT_S: '1', VERIFY_BROWSER_WAIT_S: '60' } });
  await waitFor(() => /waiting for browser lock \(MAIN running\)/.test(task.output()), { what: 'the task gate to wait' });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.notEqual(checksOf(project)['TASK-5']?.result, 'failed', 'still waiting after the 1s lock budget');
  go(project.root);
  assert.equal((await main.exited).status, 0);
  await waitFor(running(project, 'TASK-5'), { what: 'the task gate to start after MAIN' });
  go(wt);
  const result = await task.exited;
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test('MAIN waits for the load BEFORE it takes the full lane: a task gate with browser files runs meanwhile', async () => {
  const project = browserProject();
  const wt = worktree(project, 'task-6', { plan: ['a-browser.test.js'] });
  // a load average is never at or below 0.001, so MAIN waits for the load (polling every second, at most 60s)
  const busy = { ...GATE_ENV, VERIFY_LOAD_MAX: '0.001', VERIFY_LOAD_WAIT_S: '60', VERIFY_LOAD_POLL_S: '1' };
  const main = startScript(project, 'verify.js', ['MAIN'], { env: busy });
  await waitFor(() => /MAIN: waiting, load average/.test(main.output()), { what: 'MAIN to wait for the load' });
  go(wt);
  const result = runScript(project, 'verify.js', ['TASK-6', wt], { env: GATE_ENV });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /waiting for browser lock/, 'the load wait does not hold the full lane');
  main.child.kill('SIGTERM');
  await main.exited;
});

test('liveHolders: the live locks of one prefix only; a dead holder never counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-locks-'));
  assert.equal(gateLock.acquire('browser-TASK-1', { dir, info: { task: 'TASK-1' } }).ok, true);
  assert.equal(gateLock.acquire('id-TASK-1', { dir, info: { task: 'TASK-1' } }).ok, true);
  fs.writeFileSync(path.join(dir, 'browser-TASK-9.lock'), `${JSON.stringify({ pid: 2 ** 22 + 12345, space: gateLock.pidSpace(), task: 'TASK-9', at: new Date().toISOString() })}\n`);
  assert.deepEqual(gateLock.liveHolders('browser-', { dir }).map((holder) => [holder.name, holder.task]), [['browser-TASK-1', 'TASK-1']]);
  fs.rmSync(dir, { recursive: true, force: true });
});
