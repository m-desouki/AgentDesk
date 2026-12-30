// The machine lock in the gate (verify.js) and in AgentDesk's own `npm test` (scripts/test.js): one heavy run of any project at a time.
// Two temp projects share this test file's home (AGENTDESK_HOME from helpers.js), so they share one lock file, never the account's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, startScript, readJson, waitFor, tmpDir, git } = require('./helpers');
const ml = require('../plugin/monitor/lib/machine-lock');

const REPO = path.join(__dirname, '..');
const POSIX = process.platform !== 'win32';
const SLOW = { timeout: 120000, skip: !POSIX };
const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1', VERIFY_NO_CAFFEINATE: '1', VERIFY_LOCK_WAIT_S: '60', VERIFY_NO_CACHE: '1' };
// The lane: ends when `.monitor/go` appears in its checkout.
const HOLD = "const fs = require('fs'); const t = setInterval(() => { if (fs.existsSync('.monitor/go')) { clearInterval(t); process.exit(0); } }, 30);\n";
const PLAN = "const fs = require('fs'); let files = []; try { files = JSON.parse(fs.readFileSync('.monitor/plan.json', 'utf8')); } catch {} console.log(JSON.stringify({ browserFiles: files }));\n";

const project = (name, { fast = {}, full = {}, extra = {} } = {}) => makeProject({
  withGit: true,
  config: { name, gate: { lanes: { full: { command: 'node hold.js', ...full }, fast: { command: 'node hold.js', ...fast } } }, ...extra },
  files: { 'hold.js': HOLD, 'plan.js': PLAN },
});
const go = (dir) => { fs.mkdirSync(path.join(dir, '.monitor'), { recursive: true }); fs.writeFileSync(path.join(dir, '.monitor', 'go'), ''); };
const checksOf = (p) => readJson(path.join(p.stateDir, 'checks.json'));
const startedRun = (p, id) => () => checksOf(p)[id]?.result === 'running' && checksOf(p)[id]?.startedAt;
const gate = (p, id, env = {}, dir) => startScript(p, 'verify.js', dir ? [id, dir] : [id], { env: { ...GATE_ENV, ...env } });
const both = (g) => g.output() + g.errors();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const locksDir = () => ml.locksDir();

test('a full gate of another project waits for the machine: one GATE-STEP, a queued record naming the holder, and the wait left out of its seconds', SLOW, async () => {
  const x = project('proj-x');
  const y = project('proj-y');
  const gx = gate(x, 'MAIN');
  await waitFor(startedRun(x, 'MAIN'), { timeoutMs: 30000, what: 'X to start' });
  const gy = gate(y, 'MAIN');
  await waitFor(() => checksOf(y).MAIN?.phase === 'queued', { timeoutMs: 30000, what: 'Y to be queued' });
  const queued = checksOf(y).MAIN;
  assert.equal(queued.result, 'running');
  assert.equal(queued.startedAt, undefined, 'not started');
  assert.equal(queued.wait.layer, 'machine');
  assert.equal(queued.wait.holder.project, 'proj-x');
  assert.equal(queued.wait.holder.task, 'MAIN');
  assert.equal(queued.owner, gy.child.pid, 'it names its process, for the janitor (TASK-644)');
  assert.ok(fs.existsSync(path.join(y.stateDir, 'locks', 'id-MAIN.queued')), 'the gates behind it are told it is queued');
  await pause(2500);
  go(x.root);
  assert.equal((await gx.exited).status, 0);
  await waitFor(startedRun(y, 'MAIN'), { timeoutMs: 30000, what: 'Y to start after X' });
  go(y.root);
  const done = await gy.exited;
  assert.equal(done.status, 0, both(gy));
  assert.equal(done.stdout.match(/^GATE-STEP waiting-for-machine-lock$/gm).length, 1, done.stdout);
  const record = checksOf(y).MAIN;
  assert.ok(record.machineWaitedSeconds > 2, JSON.stringify(record));
  assert.ok(record.seconds < record.machineWaitedSeconds, 'seconds do not hold the wait');
  assert.equal(fs.existsSync(path.join(y.stateDir, 'locks', 'id-MAIN.queued')), false);
  assert.match(fs.readFileSync(path.join(y.stateDir, 'logs', 'MAIN.log'), 'utf8'), /^machine lock: taken after \d+s of waiting/m);
  const feed = fs.readFileSync(path.join(y.stateDir, 'feed.jsonl'), 'utf8');
  assert.match(feed, /MAIN ينتظر الجهاز: يفحص الآن مشروع proj-x \(MAIN\)/);
  assert.match(feed, /MAIN أخذ دوره على الجهاز بعد/);
  // test 18: the lock lives in this file's home, not the account's (the real-home guard fails the file on any write there)
  assert.ok(fs.existsSync(path.join(locksDir(), 'heavy.klock')) || fs.existsSync(path.join(locksDir(), 'heavy.lock')));
  assert.ok(locksDir().startsWith(process.env.AGENTDESK_HOME));
});

test('the time limit does not count the machine wait: timeoutSeconds 2 behind a 4 s holder passes', SLOW, async () => {
  const x = project('proj-x');
  const y = project('proj-y');
  go(y.root);
  const gx = gate(x, 'MAIN');
  await waitFor(startedRun(x, 'MAIN'), { timeoutMs: 30000, what: 'X to start' });
  const gy = gate(y, 'MAIN', { VERIFY_TIMEOUT_S: '2' });
  await waitFor(() => checksOf(y).MAIN?.phase === 'queued', { timeoutMs: 30000, what: 'Y to be queued' });
  await pause(4000);
  go(x.root);
  await gx.exited;
  const done = await gy.exited;
  assert.equal(done.status, 0, both(gy));
});

test('no deadlock: a full gate, a task gate with browser files of the same project and a full gate of another project all end', SLOW, async () => {
  const x = project('proj-x', { fast: { planCommand: 'node plan.js' } });
  const y = project('proj-y');
  const wt = path.join(x.root, '..', `${path.basename(x.root)}-t7`);
  git(x.root, 'worktree', 'add', '-q', wt, '-b', 't7');
  fs.mkdirSync(path.join(wt, '.monitor'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.monitor', 'plan.json'), JSON.stringify(['a-browser.test.js']));
  const task = gate(x, 'TASK-7', {}, wt);
  await waitFor(startedRun(x, 'TASK-7'), { timeoutMs: 30000, what: 'the task gate to start' });
  const main = gate(x, 'MAIN');
  const other = gate(y, 'MAIN');
  await pause(3000);
  go(wt);
  go(x.root);
  go(y.root);
  const results = await Promise.all([task.exited, main.exited, other.exited]);
  for (const [i, r] of results.entries()) assert.equal(r.status, 0, `${i}: ${r.stdout}${r.stderr}`);
  // nobody waits for the machine while holding lane-full: a machine wait of X's MAIN gate never comes after it took the full lane
  const mainOut = both(main);
  const tookLane = mainOut.search(/task gates still run browser files after 10s|GATE-STEP started/);
  const machineWait = mainOut.lastIndexOf('waiting for the machine');
  assert.ok(machineWait < 0 || tookLane < 0 || machineWait < tookLane || /the machine lock goes back/.test(mainOut), mainOut);
});

test('a fast gate runs beside a holder by default; machineLock on fast waits; AGENTDESK_MACHINE_LOCK=off skips and says so', SLOW, async () => {
  const x = project('proj-x');
  const y = project('proj-y');
  const z = project('proj-z', { fast: { machineLock: true } });
  for (const p of [y, z]) go(p.root);
  const gx = gate(x, 'MAIN');
  await waitFor(startedRun(x, 'MAIN'), { timeoutMs: 30000, what: 'X to start' });
  const fast = await gate(y, 'TASK-1').exited;
  assert.equal(fast.status, 0, fast.stdout + fast.stderr);
  assert.doesNotMatch(fast.stdout, /waiting-for-machine-lock/);
  assert.match(fs.readFileSync(path.join(y.stateDir, 'logs', 'TASK-1.log'), 'utf8'), /machine lock: not taken \(gate\.lanes\.fast\.machineLock is off\)/);
  const off = await gate(y, 'MAIN', { AGENTDESK_MACHINE_LOCK: 'off' }).exited;
  assert.equal(off.status, 0);
  assert.match(fs.readFileSync(path.join(y.stateDir, 'logs', 'MAIN.log'), 'utf8'), /machine lock: skipped \(AGENTDESK_MACHINE_LOCK=off\)/);
  const waiting = gate(z, 'TASK-2');
  await waitFor(() => /^GATE-STEP waiting-for-machine-lock$/m.test(waiting.output()), { timeoutMs: 30000, what: 'the fast gate with machineLock to wait' });
  go(x.root);
  await gx.exited;
  assert.equal((await waiting.exited).status, 0);
});

test('a second gate with the same id behind a queued one does not fail when its own lock wait runs out', SLOW, async () => {
  const x = project('proj-x');
  const y = project('proj-y');
  go(y.root);
  const gx = gate(x, 'MAIN');
  await waitFor(startedRun(x, 'MAIN'), { timeoutMs: 30000, what: 'X to start' });
  const first = gate(y, 'MAIN');
  await waitFor(() => checksOf(y).MAIN?.phase === 'queued', { timeoutMs: 30000, what: 'Y to be queued' });
  const second = gate(y, 'MAIN', { VERIFY_LOCK_WAIT_S: '2' });
  await pause(5000);
  assert.equal(second.child.exitCode, null, `still waiting: ${both(second)}`);
  go(x.root);
  await gx.exited;
  assert.equal((await first.exited).status, 0);
  const late = await second.exited;
  assert.equal(late.status, 0, late.stdout + late.stderr);
});

test('a gate killed outright with its tests still running: the next gate waits for that test group, says so, then runs', SLOW, async () => {
  const x = project('proj-x');
  const y = project('proj-y');
  go(y.root);
  const gx = gate(x, 'MAIN');
  await waitFor(startedRun(x, 'MAIN'), { timeoutMs: 30000, what: 'X to start' });
  await waitFor(() => Number.isInteger(ml.readInfo(locksDir()).pgid), { what: 'the holder file to name the test group' });
  const { pgid } = ml.readInfo(locksDir());
  gx.child.kill('SIGKILL');
  await gx.exited;
  try {
    process.kill(-pgid, 0);
    const gy = gate(y, 'MAIN');
    await waitFor(() => /still runs after its gate ended/.test(both(gy)), { timeoutMs: 30000, what: 'the orphan wait' });
    go(x.root); // the left test group ends
    const done = await gy.exited;
    assert.equal(done.status, 0, both(gy));
    assert.match(fs.readFileSync(path.join(y.stateDir, 'logs', 'MAIN.log'), 'utf8'), /machine lock: waited \d+s for the test group/);
  } finally { try { process.kill(-pgid, 'SIGKILL'); } catch { /* ended */ } }
});

// A copy of scripts/test.js with one test file that stays until `go` exists in its folder.
const suite = () => {
  const root = tmpDir('machine-suite-');
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  for (const file of ['test.js', 'test-lock.js']) fs.copyFileSync(path.join(REPO, 'scripts', file), path.join(root, 'scripts', file));
  fs.cpSync(path.join(REPO, 'plugin', 'monitor', 'lib'), path.join(root, 'plugin', 'monitor', 'lib'), { recursive: true });
  fs.cpSync(path.join(REPO, 'plugin', 'monitor', 'i18n.js'), path.join(root, 'plugin', 'monitor', 'i18n.js'));
  fs.writeFileSync(path.join(root, 'test', 'windows-skips.json'), '{}');
  fs.writeFileSync(path.join(root, 'test', 'wait.test.js'), `
    const fs = require('fs');
    require('node:test')('stays until told', async () => {
      fs.writeFileSync('ran', '');
      while (!fs.existsSync('go')) { process.kill(${process.pid}, 0); await new Promise((done) => setTimeout(done, 20)); }
    });`);
  return root;
};
const runSuite = (root, env = {}) => {
  const all = { ...process.env, AGENTDESK_TEST_LOCK_DIR: path.join(root, 'old-lock'), ...env };
  delete all.NODE_TEST_CONTEXT;
  delete all.AGENTDESK_TEST_LOCK;
  delete all.AGENTDESK_MACHINE_LOCK_TOKEN;
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'test.js')], { cwd: root, env: all, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, output })));
  // a wrapper killed outright: its output pipes stay open in the tests it leaves behind, so 'close' would wait for them
  const ended = new Promise((resolve) => child.on('exit', resolve));
  return { child, exited, ended, output: () => output };
};

test('npm test: under a gate it does not wait for the gate; beside a gate it waits; on macOS a wrapper killed outright leaves the lock with node --test', { ...SLOW, timeout: 180000 }, async () => {
  const root = suite();
  const x = project('proj-x', { full: { command: `node ${JSON.stringify(path.join(root, 'scripts', 'test.js'))}` } });
  fs.writeFileSync(path.join(root, 'go'), '');
  const under = await gate(x, 'MAIN', { AGENTDESK_TEST_LOCK_DIR: path.join(root, 'old-lock') }).exited;
  assert.equal(under.status, 0, under.stdout + under.stderr);
  assert.doesNotMatch(fs.readFileSync(path.join(x.stateDir, 'logs', 'MAIN.log'), 'utf8'), /test lock: waiting/);
  fs.rmSync(path.join(root, 'go'));

  const y = project('proj-y');
  const gy = gate(y, 'MAIN');
  await waitFor(startedRun(y, 'MAIN'), { timeoutMs: 30000, what: 'Y to start' });
  const beside = runSuite(root);
  await waitFor(() => /test lock: waiting for another heavy test run on this computer: proj-y \(MAIN, full lane\)/.test(beside.output()), { timeoutMs: 30000, what: 'npm test to wait' });
  assert.equal(fs.existsSync(path.join(root, 'ran')), false);
  go(y.root);
  await gy.exited;
  await waitFor(() => fs.existsSync(path.join(root, 'ran')), { timeoutMs: 30000, what: 'the tests to run' });
  fs.writeFileSync(path.join(root, 'go'), '');
  const besideDone = await beside.exited;
  assert.equal(besideDone.status, 0, besideDone.output);
  assert.match(besideDone.output, /test lock: taken after \d+s of waiting, the tests start/);

  if (process.platform !== 'darwin') return;
  fs.rmSync(path.join(root, 'go'));
  fs.rmSync(path.join(root, 'ran'));
  const killed = runSuite(root);
  await waitFor(() => fs.existsSync(path.join(root, 'ran')), { timeoutMs: 30000, what: 'the tests to run' });
  killed.child.kill('SIGKILL');
  await killed.ended;
  const behind = ml.take({ kind: 'test', budgetMs: 600, pollMs: 100, secondLevel: false });
  assert.equal(behind.state, 'gave-up', 'node --test still holds the lock');
  fs.writeFileSync(path.join(root, 'go'), '');
  await waitFor(() => { const free = ml.take({ kind: 'test', budgetMs: 0, secondLevel: false }); free.release(); return free.state === 'held'; }, { timeoutMs: 30000, what: 'the lock to come free when the tests end' });
});

// ---- TASK-453: the review of the machine lock
test('AGENTDESK_MACHINE_LOCK=off on a gate is recorded, so the page and the feed say it runs without the lock', SLOW, async () => {
  const y = project('proj-y');
  go(y.root);
  const off = await gate(y, 'MAIN', { AGENTDESK_MACHINE_LOCK: 'off' }).exited;
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.deepEqual(checksOf(y).MAIN.machine, { state: 'off' });
  const feed = fs.readFileSync(path.join(y.stateDir, 'feed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const said = feed.find((line) => /AGENTDESK_MACHINE_LOCK=off/.test(line.text));
  assert.ok(said, JSON.stringify(feed));
  assert.equal(said.kind, 'warn');
  assert.match(said.text, /^MAIN يعمل دون قفل الجهاز/);
});

test('the lane of a gate gets the token and AGENTDESK_TEST_TIMEOUT_S=0, never AGENTDESK_TEST_LOCK=off: its npm test still takes the old lock', SLOW, async () => {
  const x = project('proj-x', { full: { command: 'node env.js' }, fast: { command: 'node env.js' } });
  fs.writeFileSync(path.join(x.root, 'env.js'), "require('fs').writeFileSync('.monitor-env.json', JSON.stringify({ token: process.env.AGENTDESK_MACHINE_LOCK_TOKEN || '', testLock: process.env.AGENTDESK_TEST_LOCK || '', timeout: process.env.AGENTDESK_TEST_TIMEOUT_S }));\n");
  git(x.root, 'add', 'env.js');
  git(x.root, 'commit', '-q', '-m', 'env');
  const done = await gate(x, 'MAIN', { AGENTDESK_TEST_LOCK: 'on', AGENTDESK_TEST_TIMEOUT_S: '77' }).exited;
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const seen = JSON.parse(fs.readFileSync(path.join(x.root, '.monitor-env.json'), 'utf8'));
  assert.match(seen.token, /^[0-9a-f]{24}$/);
  assert.equal(seen.testLock, 'on', 'the gate does not turn the test lock off');
  assert.equal(seen.timeout, '0', 'the lane has the gate\'s limit');
  // a lane that takes no machine lock (fast, by default) keeps the limit of its own npm test
  const fast = await gate(x, 'TASK-3', { AGENTDESK_TEST_TIMEOUT_S: '77' }).exited;
  assert.equal(fast.status, 0, fast.stdout + fast.stderr);
  const fastSeen = JSON.parse(fs.readFileSync(path.join(x.root, '.monitor-env.json'), 'utf8'));
  assert.equal(fastSeen.token, '');
  assert.equal(fastSeen.timeout, '77', 'no AGENTDESK_TEST_TIMEOUT_S=0 for a lane without the machine lock');
});

test('while the lane waits for the old test lock, the cap the machine waiters judge the gate by grows by that wait', SLOW, async () => {
  const lane = `const fs = require('fs');
const ml = require(${JSON.stringify(path.join(REPO, 'plugin', 'monitor', 'lib', 'machine-lock.js'))});
console.log('test lock: waiting for another full test run: pid 1 in /x, since now');
setTimeout(() => {
  fs.writeFileSync('.monitor-cap.json', JSON.stringify(ml.readInfo(ml.locksDir())));
  console.log('test lock: taken after 3s of waiting, the tests start');
}, 3500);
`;
  const x = project('proj-x', { full: { command: 'node lane.js' } });
  fs.writeFileSync(path.join(x.root, 'lane.js'), lane);
  git(x.root, 'add', 'lane.js');
  git(x.root, 'commit', '-q', '-m', 'lane');
  const done = await gate(x, 'MAIN', { VERIFY_TIMEOUT_S: '60' }).exited;
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const info = JSON.parse(fs.readFileSync(path.join(x.root, '.monitor-cap.json'), 'utf8'));
  assert.ok(info.maxSeconds >= 60 + 300 + 2, `the cap counts the wait: ${info.maxSeconds}`);
  assert.ok(info.maxSeconds <= 60 + 300 + 6, `and only the wait: ${info.maxSeconds}`);
});
