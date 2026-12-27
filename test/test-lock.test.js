// One heavy test run at a time on this computer (scripts/test-lock.js, taken by scripts/test.js: the machine lock, then for one release
// the old test-suite.lock), and the gates that see it wait. The machine lock lives in this file's own AGENTDESK_HOME.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir, makeProject, runScript, readJson, waitFor } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const { createEmitter } = require('../plugin/monitor/lib/gate-events');
const { NAME } = require('../scripts/test-lock');

const REPO = path.join(__dirname, '..');
const SLOW = { timeout: 60000 };

// A copy of the script with one test file of its own, which writes `ran` and then stays until the file `go` is there.
// The inner test stops by itself when the process that runs this file is gone, so a failed test leaves nothing behind.
const suite = (t) => {
  const root = tmpDir('test-lock-');
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  for (const file of ['test.js', 'test-lock.js']) fs.copyFileSync(path.join(REPO, 'scripts', file), path.join(root, 'scripts', file));
  fs.cpSync(path.join(REPO, 'plugin', 'monitor', 'lib'), path.join(root, 'plugin', 'monitor', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'windows-skips.json'), '{}');
  fs.writeFileSync(path.join(root, 'test', 'wait.test.js'), `
    const fs = require('fs');
    require('node:test')('stays until told', async () => {
      fs.writeFileSync('pid', String(process.pid));
      fs.writeFileSync('ran', process.env.AGENTDESK_TEST_LOCK || '');
      while (!fs.existsSync('go')) { process.kill(${process.pid}, 0); await new Promise((done) => setTimeout(done, 20)); }
    });`);
  return root;
};

const lockDirOf = () => tmpDir('test-lock-dir-');
const lockPath = (dir) => path.join(dir, `${NAME}.lock`);

const start = (t, root, dir, extra = {}) => {
  const env = { ...process.env, AGENTDESK_TEST_LOCK_DIR: dir, ...extra };
  delete env.NODE_TEST_CONTEXT; // set by the run this test is part of
  if (!('AGENTDESK_TEST_LOCK' in extra)) delete env.AGENTDESK_TEST_LOCK; // 'off' under `npm test`
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'test.js')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const ended = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, output })));
  t.after(() => { fs.writeFileSync(path.join(root, 'go'), ''); child.kill(); });
  return { child, ended, output: () => output };
};
const ran = (root) => waitFor(() => fs.existsSync(path.join(root, 'ran')), { timeoutMs: 30000, what: 'the inner test to run' });
const go = (root) => fs.writeFileSync(path.join(root, 'go'), '');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// the lock names the `node --test` process, once the script has handed it over
const handedOver = (dir, script) => waitFor(() => readJson(lockPath(dir)).pid !== script.pid, { what: 'the lock to go to node --test' });

test('a second full run waits, says once who holds the lock, and starts when it is released', SLOW, async (t) => {
  const dir = lockDirOf();
  const [first, second] = [suite(t), suite(t)];
  const one = start(t, first, dir);
  await ran(first);
  await handedOver(dir, one.child);
  const held = readJson(lockPath(dir));
  assert.equal(held.worktree, fs.realpathSync(first));
  assert.ok(Date.parse(held.at));
  const two = start(t, second, dir);
  await waitFor(() => two.output().includes('test lock: waiting'), { what: 'the second run to say it waits' });
  assert.equal(fs.existsSync(path.join(second, 'ran')), false);
  go(first);
  assert.equal((await one.ended).status, 0, one.output());
  await ran(second);
  go(second);
  const { status, output } = await two.ended;
  assert.equal(status, 0, output);
  assert.equal(output.match(/test lock: waiting .*/g).length, 1, output);
  assert.match(output, new RegExp(`test lock: waiting for another heavy test run on this computer: ${path.basename(first)} \\(npm test\\), since `), output);
  assert.match(output, /test lock: taken after \d+s of waiting/);
  assert.equal(fs.existsSync(lockPath(dir)), false, 'released');
});

test('a lock whose process is gone, or whose pid now belongs to another process, is taken over', SLOW, async (t) => {
  const gone = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => gone.on('close', resolve));
  for (const holder of [{ pid: gone.pid }, { pid: process.pid, procStart: 'another start time' }]) {
    const dir = lockDirOf();
    const root = suite(t);
    fs.writeFileSync(lockPath(dir), JSON.stringify({ space: gateLock.pidSpace(), at: new Date().toISOString(), worktree: '/gone', ...holder }));
    go(root);
    const { status, output } = await start(t, root, dir).ended;
    assert.equal(status, 0, output);
    assert.doesNotMatch(output, /test lock:/);
    assert.equal(fs.existsSync(lockPath(dir)), false);
  }
});

test('a holder and a waiter with another time zone and language do not both hold the lock', SLOW, async (t) => {
  const dir = lockDirOf();
  const [first, second] = [suite(t), suite(t)];
  const one = start(t, first, dir, { TZ: 'Asia/Tokyo', LANG: 'de_DE.UTF-8', LC_ALL: '' });
  await ran(first);
  await handedOver(dir, one.child);
  const two = start(t, second, dir, { TZ: 'America/New_York', LANG: 'en_US.UTF-8', LC_ALL: '' });
  await waitFor(() => two.output().includes('test lock: waiting') || fs.existsSync(path.join(second, 'ran')), { timeoutMs: 30000, what: 'the second run to wait' });
  assert.equal(fs.existsSync(path.join(second, 'ran')), false, two.output());
  go(first);
  go(second);
  assert.equal((await two.ended).status, 0, two.output());
});

test('a killed script leaves the lock with its tests until they end', SLOW, async (t) => {
  const dir = lockDirOf();
  const [first, second] = [suite(t), suite(t)];
  const one = start(t, first, dir);
  await ran(first);
  await handedOver(dir, one.child);
  const tests = readJson(lockPath(dir)).pid;
  const killed = new Promise((resolve) => one.child.on('exit', resolve));
  one.child.kill('SIGKILL');
  await killed;
  const two = start(t, second, dir);
  await waitFor(() => two.output().includes('test lock: waiting'), { timeoutMs: 30000, what: 'the second run to say it waits' });
  assert.ok(alive(tests));
  assert.equal(fs.existsSync(path.join(second, 'ran')), false);
  go(first);
  go(second);
  assert.equal((await two.ended).status, 0, two.output());
  assert.equal(alive(tests), false);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} ends the tests and releases the lock`, SLOW, async (t) => {
    const dir = lockDirOf();
    const root = suite(t);
    const run = start(t, root, dir);
    await ran(root);
    assert.ok(fs.existsSync(lockPath(dir)));
    const inner = Number(fs.readFileSync(path.join(root, 'pid'), 'utf8'));
    run.child.kill(signal);
    await run.ended;
    assert.equal(fs.existsSync(lockPath(dir)), false, run.output());
    await waitFor(() => !alive(inner), { what: 'the test file process to end' });
  });
}

test('AGENTDESK_TEST_LOCK=off runs beside a held lock, and the tests of a run get it, so a nested run does not wait', SLOW, async (t) => {
  const dir = lockDirOf();
  const [first, second] = [suite(t), suite(t)];
  start(t, first, dir);
  await ran(first);
  go(second);
  const { status, output } = await start(t, second, dir, { AGENTDESK_TEST_LOCK: 'off' }).ended;
  assert.equal(status, 0, output);
  assert.equal(fs.readFileSync(path.join(first, 'ran'), 'utf8'), 'off');
});

test('a long wait says a short line again and again', SLOW, (t) => {
  const dir = lockDirOf();
  // the holder is a shell that removes the lock itself after a second; the wait here blocks this process
  const holder = spawn('sh', ['-c', `sleep 1; rm "${lockPath(dir)}"; sleep 1`], { stdio: 'ignore' });
  t.after(() => holder.kill());
  fs.writeFileSync(lockPath(dir), JSON.stringify({ pid: holder.pid, space: gateLock.pidSpace(), at: new Date().toISOString(), worktree: '/other' }));
  const said = [];
  require('../scripts/test-lock').takeSuiteLock({ worktree: REPO, dir, sayEveryMs: 100, say: (line) => said.push(line) })();
  assert.match(said[0], /^test lock: waiting for another full test run: pid \d+ in \/other, since /);
  assert.ok(said.filter((line) => /^test lock: still waiting \(\d+ min\)$/.test(line)).length >= 2, said.join('\n'));
  assert.match(said.at(-1), /^test lock: taken after \d+s of waiting/);
});

test('the gate reports the wait as a step, and only for a line that says it', () => {
  const lines = [];
  const emitter = createEmitter({ lane: 'full', write: (line) => lines.push(line) });
  for (const line of ['test lock: still waiting (1 min)', 'test lock: waiting for another full test run: pid 1 in /x, since now', '  test lock: waiting for another']) emitter.push(line);
  emitter.push('test lock: still waiting (2 min)');
  assert.deepEqual(lines, ['GATE-STEP waiting-for-test-lock']);
});

test('the time a gate waited for another test run is not part of its recorded time', SLOW, () => {
  const lane = 'node lane.js';
  const project = makeProject({
    withGit: true,
    config: { gate: { lanes: { full: { command: lane } } } },
    files: { 'lane.js': "console.log('test lock: waiting for another full test run: pid 1 in /x, since now');\nconsole.log('test lock: taken after 500s of waiting, the tests start');\n" },
  });
  const run = runScript(project, 'verify.js', ['MAIN'], { env: { AGENTDESK_GATE_NO_PREFLIGHT: '1' } });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /GATE-STEP waiting-for-test-lock/);
  assert.match(run.stdout, /after 500s of waiting for another test run/);
  const check = readJson(path.join(project.root, '.monitor', 'state', 'checks.json')).MAIN;
  assert.equal(check.waitedSeconds, 500);
  assert.equal(check.seconds, 0, 'a gate shorter than the wait it reports is not negative');
});

// A gate whose lane prints `waiting`, stays `ms` and, when `taken`, says that its tests start.
const waitingLane = (ms, taken) => `console.log('test lock: waiting for another full test run: pid 1 in /x, since now');
setTimeout(() => ${taken ? "console.log('test lock: taken after 2s of waiting, the tests start')" : '0'}, ${ms});`;
const gateProject = (lane) => makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node lane.js' } } } }, files: { 'lane.js': lane } });
const NO_PREFLIGHT = { AGENTDESK_GATE_NO_PREFLIGHT: '1' };

test('the wait for the test lock does not count against the time limit of a gate, up to as long again', SLOW, () => {
  const env = { ...NO_PREFLIGHT, AGENTDESK_GATE_TIMEOUT_S: '3' };
  const waited = runScript(gateProject(waitingLane(4000, true)), 'verify.js', ['MAIN'], { env });
  assert.equal(waited.status, 0, waited.stdout + waited.stderr);
  const project = gateProject(waitingLane(30000, false));
  const hung = runScript(project, 'verify.js', ['MAIN'], { env });
  assert.equal(hung.status, 1, hung.stdout + hung.stderr);
  assert.match(readJson(path.join(project.root, '.monitor', 'state', 'checks.json')).MAIN.note, /^stopped: ran longer than 3s/);
});

for (const lock of ['lane-full', 'browser-TASK-9']) {
  test(`a gate behind ${lock} does not count the time its holder waits for the test lock`, SLOW, (t) => {
    const project = gateProject('');
    const state = path.join(project.root, '.monitor', 'state');
    for (const dir of ['locks', 'logs']) fs.mkdirSync(path.join(state, dir), { recursive: true });
    fs.writeFileSync(path.join(state, 'logs', 'TASK-9.log'), 'test lock: waiting for another full test run: pid 1 in /x, since now\n');
    const file = path.join(state, 'locks', `${lock}.lock`);
    // the holder is a shell that removes its lock itself, later than the waiter's own limit
    const holder = spawn('sh', ['-c', `sleep 4; rm "${file}"; sleep 30`], { stdio: 'ignore' });
    t.after(() => holder.kill());
    fs.writeFileSync(file, JSON.stringify({ pid: holder.pid, space: gateLock.pidSpace(), at: new Date().toISOString(), task: 'TASK-9' }));
    const run = runScript(project, 'verify.js', ['MAIN'], { env: { ...NO_PREFLIGHT, AGENTDESK_GATE_BROWSER_WAIT_S: '1' } });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
}

// ---- TASK-453: the review of the machine lock
const ml = require('../plugin/monitor/lib/machine-lock');

test('under a gate (a token of a live holder) npm test re-enters the machine lock and still takes the old lock, which older branches know', SLOW, async (t) => {
  const gateHolds = ml.take({ kind: 'gate', info: { project: 'the-gate', task: 'MAIN' }, budgetMs: 5000, pollMs: 100 });
  t.after(() => gateHolds.release());
  assert.equal(gateHolds.state, 'held', gateHolds.lines.join('\n'));
  const dir = lockDirOf();
  const root = suite(t);
  const run = start(t, root, dir, { AGENTDESK_MACHINE_LOCK_TOKEN: gateHolds.token });
  await ran(root);
  await handedOver(dir, run.child);
  assert.equal(readJson(lockPath(dir)).worktree, fs.realpathSync(root), 'the old lock is held by this run');
  // an `npm test` of a branch cut before the machine lock takes only the old lock: it waits
  const older = suite(t);
  const said = [];
  require('../scripts/test-lock').takeSuiteLock({ worktree: older, dir, budgetMs: 500, sayEveryMs: 100, say: (line) => said.push(line) });
  assert.match(said.join('\n'), /test lock: waiting for another full test run: pid \d+ in .*gave up after \d+s of waiting for the old lock/s, 'an older npm test waits for the tests of the gate');
  assert.equal(readJson(lockPath(dir)).worktree, fs.realpathSync(root), 'still held by the run under the gate');
  go(root);
  const { status, output } = await run.ended;
  assert.equal(status, 0, output);
  assert.match(output, /test lock: held by the run this one is part of \(pid \d+\)/);
  assert.doesNotMatch(output, /test lock: waiting/);
});

test('the holder file of npm test says when its tests started and its own limit plus a margin, not a fixed 1800 s from the take', SLOW, async (t) => {
  for (const [limit, cap] of [['2400', 2700], ['0', 4 * 3600]]) {
    const dir = lockDirOf();
    const root = suite(t);
    const before = Date.now();
    const run = start(t, root, dir, { AGENTDESK_TEST_TIMEOUT_S: limit });
    await ran(root);
    await waitFor(() => ml.readInfo(ml.locksDir())?.runAt, { what: 'the holder file to say when the tests started' });
    const info = ml.readInfo(ml.locksDir());
    assert.equal(info.kind, 'test');
    assert.equal(info.maxSeconds, cap, `AGENTDESK_TEST_TIMEOUT_S=${limit}`);
    assert.ok(Date.parse(info.runAt) >= Date.parse(info.at) && Date.parse(info.runAt) >= before - 1000);
    go(root);
    assert.equal((await run.ended).status, 0, run.output());
  }
  assert.equal(require('../scripts/test-lock').runCapSeconds(1800), 2100);
});

test('AGENTDESK_TEST_LOCK=off says that it skips the locks, and keeps the time limit', SLOW, async (t) => {
  const root = suite(t);
  const { status, output } = await start(t, root, lockDirOf(), { AGENTDESK_TEST_LOCK: 'off', AGENTDESK_TEST_TIMEOUT_S: '2' }).ended;
  assert.match(output, /^test lock: skipped \(AGENTDESK_TEST_LOCK=off\): this run does not wait for other heavy runs on this computer, and they do not wait for it$/m);
  assert.match(output, /test run: stopped after 2s \(AGENTDESK_TEST_TIMEOUT_S\)/);
  assert.equal(status, 1, output);
});

test('npm test may wait twice (the machine lock, then the old lock): the gate leaves both waits out, and a second wait counts as waiting', SLOW, () => {
  const lane = `console.log('test lock: waiting for another heavy test run on this computer: other (npm test), since now');
console.log('test lock: taken after 300s of waiting, the tests start');
console.log('test lock: waiting for another full test run: pid 1 in /x, since now');
setTimeout(() => console.log('test lock: taken after 200s of waiting, the tests start'), 4000);
`;
  const project = gateProject(lane);
  const run = runScript(project, 'verify.js', ['MAIN'], { env: { ...NO_PREFLIGHT, AGENTDESK_GATE_TIMEOUT_S: '3' } });
  assert.equal(run.status, 0, `the second wait is not counted against the 3 s limit: ${run.stdout}${run.stderr}`);
  const check = readJson(path.join(project.root, '.monitor', 'state', 'checks.json')).MAIN;
  assert.equal(check.waitedSeconds, 500, 'both waits');
});

// ---- the light lock for runs of named files (TASK-498) ----
const { takeLightLock, waitWhileBusy } = require('../scripts/test-lock');

test('light lock: two runs of named files at once; a third waits for a place and starts when one ends', () => {
  const dir = lockDirOf();
  const said = [];
  const first = takeLightLock({ dir, say: (line) => said.push(line) });
  const second = takeLightLock({ dir, say: (line) => said.push(line) });
  assert.deepEqual(said, [], 'two places: nobody waits');
  let polls = 0;
  const third = takeLightLock({ dir, say: (line) => said.push(line), sleep: () => { polls += 1; if (polls === 2) first(); } });
  assert.equal(polls, 2);
  assert.match(said[0], /^test lock: waiting for a place: 2 other test runs of this project are running$/);
  assert.match(said.at(-1), /^test lock: taken after \d+s of waiting, the tests start$/);
  second(); third();
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.lock')), [], 'every place given back');
});

test('light lock: no run starts while the load is in danger, whatever the places; the wait says why, in a line the gate counts as waiting', () => {
  const dir = lockDirOf();
  const said = [];
  const reasons = ['the load to fall (35.0, above 30, 3 x the cores)', 'the load to fall (35.0, above 30, 3 x the cores)', ''];
  const release = takeLightLock({ dir, busy: () => reasons.shift(), say: (line) => said.push(line), sleep: () => {} });
  assert.equal(said.filter((line) => /waiting for the load to fall/.test(line)).length, 1, 'one line for one reason');
  assert.match(said[0], /^test lock: waiting /, 'the beginning verify.js reads as a wait that does not count');
  release();
});

test('waitWhileBusy: a full run waits while the load guard holds the project, and says it again after a while', () => {
  const said = [];
  let n = 0;
  const waited = waitWhileBusy({ busy: () => (n++ < 3 ? 'the load to leave the danger level' : ''), say: (line) => said.push(line), sleep: () => {}, sayEveryMs: 0 });
  assert.ok(waited >= 0);
  assert.deepEqual(said.slice(0, 3), Array(3).fill('test lock: waiting for the load to leave the danger level'));
  assert.match(said.at(-1), /^test lock: taken after/);
});
