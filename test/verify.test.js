// The gate runner (verify.js) against throwaway git projects. The janitor pre-flight is skipped (VERIFY_NO_PREFLIGHT):
// it would look at the real machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, runScript, startScript, readJson, waitFor, FLAG_GATE, endsWithTest } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1' };
const gateProject = (command, extra = {}) => makeProject({ withGit: true, config: { gate: { lanes: { full: { command } }, ...extra } }, files: { 'gate.js': 'process.exit(0);\n', 'slow.js': 'setTimeout(() => {}, 60000);\n' } });
const checksOf = (project) => readJson(path.join(project.stateDir, 'checks.json'));
const cacheOf = (project) => readJson(path.join(project.stateDir, 'gate-cache.json'));
const commitFile = (project, name, text) => { fs.writeFileSync(path.join(project.root, name), text); git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', name); return { commit: git(project.root, 'rev-parse', '--short', 'HEAD'), tree: git(project.root, 'rev-parse', 'HEAD^{tree}') }; };

test('a pass is recorded and cached for the commit in the checkout; the second run comes from the cache', () => {
  const project = gateProject('node gate.js');
  const commit = git(project.root, 'rev-parse', '--short', 'HEAD');
  const tree = git(project.root, 'rev-parse', 'HEAD^{tree}');
  const first = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.equal(checksOf(project).MAIN.result, 'passed');
  assert.equal(checksOf(project).MAIN.commit, commit);
  assert.ok(Object.keys(cacheOf(project)).some((key) => key.startsWith(`${tree}:`)));
  const second = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(second.status, 0);
  assert.match(second.stdout, /from the gate cache/);
  assert.equal(checksOf(project).MAIN.cached, true);
});

test('(0.2.42) a pass is cached per lane command: changing gate.lanes.full.command runs the gate again', () => {
  const project = gateProject('node gate.js');
  // the config leaves the tree, so editing it changes the lane command but neither the tree nor the clean state
  fs.appendFileSync(path.join(project.root, '.git', 'info', 'exclude'), '.claude/\n');
  git(project.root, 'rm', '-q', '--cached', '.claude/monitor.json'); git(project.root, 'commit', '-q', '-m', 'config out of the tree');
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  const config = readJson(project.configFile);
  config.gate.lanes.full.command = 'node gate.js --strict';
  fs.writeFileSync(project.configFile, `${JSON.stringify(config, null, 2)}\n`);
  const second = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(second.status, 0, second.stderr + second.stdout);
  assert.doesNotMatch(second.stdout, /from the gate cache/, 'a pass of another command is not reused');
  assert.equal(checksOf(project).MAIN.cached, undefined);
  const third = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.match(third.stdout, /from the gate cache/, 'the same command still hits the cache');
});

test('(0.2.42) a lane command with a pipe fails when the tests fail, not only when the last command does', () => {
  const project = gateProject('node failing.js | cat');
  fs.writeFileSync(path.join(project.root, 'failing.js'), "console.log('1 test failed'); process.exit(1);\n");
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'failing suite');
  const result = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(result.status, 1, result.stdout);
  assert.equal(checksOf(project).MAIN.result, 'failed');
  assert.match(fs.readFileSync(path.join(project.stateDir, 'logs', 'MAIN.log'), 'utf8'), /shell: bash -o pipefail/);
});

test('HEAD moves while the gate waits for the checkout lock: the record and the cache name the commit that was tested', async () => {
  const project = gateProject('node gate.js');
  const before = { commit: git(project.root, 'rev-parse', '--short', 'HEAD'), tree: git(project.root, 'rev-parse', 'HEAD^{tree}') };
  const locksDir = path.join(project.stateDir, 'locks');
  const dirLock = gateLock.dirLockName(project.root);
  assert.equal(gateLock.acquire(dirLock, { dir: locksDir, info: { task: 'OTHER' } }).ok, true); // another gate holds the checkout
  const gate = startScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_LOCK_WAIT_S: '30' } });
  await waitFor(() => /waiting, another gate is running/.test(gate.output()), { what: 'the gate to wait for the lock' });
  const after = commitFile(project, 'merged.txt', 'a merge landed while the gate waited\n');
  assert.equal(gateLock.release(dirLock, { dir: locksDir }), true);
  const result = await gate.exited;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const check = checksOf(project).MAIN;
  assert.equal(check.result, 'passed');
  assert.equal(check.commit, after.commit, 'the record names the commit the tests ran on');
  assert.equal(check.tree, after.tree);
  const keys = Object.keys(cacheOf(project));
  assert.ok(keys.some((key) => key.startsWith(`${after.tree}:`)), 'the tested tree is cached');
  assert.ok(!keys.some((key) => key.startsWith(`${before.tree}:`)), 'the tree seen before the wait is NOT cached');
});

test('HEAD moves while the tests run: no pass is recorded and nothing is cached', async () => {
  const project = gateProject('node wait-for-flag.js');
  fs.writeFileSync(path.join(project.root, 'wait-for-flag.js'), FLAG_GATE);
  endsWithTest(project.root);
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'gate script');
  const gate = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(() => checksOf(project).MAIN?.result === 'running', { what: 'the gate to start' });
  commitFile(project, 'moved.txt', 'HEAD moved during the run\n');
  fs.writeFileSync(path.join(project.root, '.monitor', 'go'), '');
  const result = await gate.exited;
  assert.equal(result.status, 1);
  const check = checksOf(project).MAIN;
  assert.equal(check.result, 'failed');
  assert.match(check.note, /moved during the gate/);
  assert.deepEqual(cacheOf(project), {});
});

test('a checkout edited during the run passes but is not cached', async () => {
  const project = gateProject('node dirty.js');
  fs.writeFileSync(path.join(project.root, 'dirty.js'), "require('fs').writeFileSync('left-behind.txt', 'x');\n");
  git(project.root, 'add', '-A'); git(project.root, 'commit', '-q', '-m', 'gate script');
  const result = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(checksOf(project).MAIN.result, 'passed');
  assert.deepEqual(cacheOf(project), {});
});

test('a gate on a dirty checkout says so in its record, and a git status that fails is not read as clean', () => {
  const project = gateProject('node gate.js');
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  assert.equal(checksOf(project).MAIN.dirty, undefined, 'a clean checkout has no flag');
  fs.writeFileSync(path.join(project.root, 'uncommitted.txt'), 'x');
  const dirty = runScript(project, 'verify.js', ['TASK-1'], { env: GATE_ENV });
  assert.equal(dirty.status, 0);
  assert.equal(checksOf(project)['TASK-1'].result, 'passed');
  assert.equal(checksOf(project)['TASK-1'].dirty, true);
  assert.equal(checksOf(project)['TASK-1'].dirtyAtStart, true, 'the file was there before the tests (TASK-644)');
  assert.match(dirty.stdout, /\+ uncommitted changes/);
  assert.ok(!dirty.stdout.includes('from the gate cache'), 'a dirty checkout never comes from the cache');
  // the gate script dirties the checkout itself: flagged too
  const self = gateProject('node dirty.js');
  fs.writeFileSync(path.join(self.root, 'dirty.js'), "require('fs').writeFileSync('left-behind.txt', 'x');\n");
  git(self.root, 'add', '-A'); git(self.root, 'commit', '-q', '-m', 'gate script');
  assert.equal(runScript(self, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  assert.equal(checksOf(self).MAIN.dirty, true);
  assert.equal(checksOf(self).MAIN.dirtyAtStart, undefined, 'only the tests left a file behind: `merge` does not count it');

  // git status cannot run (an index that git refuses): unknown is treated as dirty, so nothing is served from or written to the cache
  const broken = gateProject('node gate.js');
  assert.equal(runScript(broken, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0); // a cached pass exists for this tree
  fs.writeFileSync(path.join(broken.root, '.git', 'index'), 'not an index');
  const result = runScript(broken, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.ok(!result.stdout.includes('from the gate cache'), result.stdout);
  assert.equal(checksOf(broken).MAIN.dirty, true);
  assert.equal(checksOf(broken).MAIN.cached, undefined);
});

test('a gate id with path parts is refused and writes nothing', () => {
  const project = gateProject('node gate.js');
  for (const id of ['../../../escaped', 'a/b', '..', '.hidden', '']) {
    const result = runScript(project, 'verify.js', [id], { env: GATE_ENV });
    assert.notEqual(result.status, 0, `id ${JSON.stringify(id)}`);
  }
  assert.equal(fs.existsSync(path.join(project.root, 'escaped.log')), false);
  assert.deepEqual(checksOf(project), {});
});

test('a cached pass does not overwrite the record of a gate that is running for the same id', () => {
  const project = gateProject('node gate.js');
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0); // fills the cache
  const locksDir = path.join(project.stateDir, 'locks');
  assert.equal(gateLock.acquire('id-TASK-1', { dir: locksDir, info: { task: 'TASK-1' } }).ok, true); // a TASK-1 gate is running
  const running = { task: 'TASK-1', result: 'running', commit: 'abc1234' };
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': running }));
  const result = runScript(project, 'verify.js', ['TASK-1'], { env: GATE_ENV });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /record left to the gate that is running/);
  assert.deepEqual(checksOf(project)['TASK-1'], running);
  gateLock.release('id-TASK-1', { dir: locksDir });
});

test('a gate that runs past its time limit is stopped, fails and frees its locks', () => {
  const project = gateProject('node slow.js');
  const result = runScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_TIMEOUT_S: '1' } });
  assert.equal(result.status, 1);
  const check = checksOf(project).MAIN;
  assert.equal(check.result, 'failed');
  assert.match(check.note, /ran longer than 1s/);
  assert.deepEqual(fs.readdirSync(path.join(project.stateDir, 'locks')).filter((name) => name.endsWith('.lock')), []);
});

test('a gate asked for as task-12 is recorded as TASK-12, where the page and merge read it', () => {
  const project = gateProject('node gate.js');
  const run = runScript(project, 'verify.js', ['task-12', project.root], { env: { ...GATE_ENV, AGENTDESK_GATE_LANE: 'full' } });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.deepEqual(Object.keys(checksOf(project)), ['TASK-12']);
  assert.ok(fs.existsSync(path.join(project.stateDir, 'logs', 'TASK-12.log')));
});
