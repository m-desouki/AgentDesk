// One full test run at a time on this computer (scripts/test-lock.js, taken by scripts/test.js), and the gate that sees it wait.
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

test('a second full run waits, says once who holds the lock, and starts when it is released', SLOW, async (t) => {
  const dir = lockDirOf();
  const [first, second] = [suite(t), suite(t)];
  const one = start(t, first, dir);
  await ran(first);
  const held = readJson(lockPath(dir));
  assert.equal(held.pid, one.child.pid);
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
  assert.ok(output.includes(`pid ${one.child.pid} in ${fs.realpathSync(first)}, since ${held.at}`), output);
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

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} releases the lock`, SLOW, async (t) => {
    const dir = lockDirOf();
    const root = suite(t);
    const run = start(t, root, dir);
    await ran(root);
    assert.ok(fs.existsSync(lockPath(dir)));
    run.child.kill(signal);
    await run.ended;
    assert.equal(fs.existsSync(lockPath(dir)), false, run.output());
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
