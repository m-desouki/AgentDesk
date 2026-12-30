// scripts/test.js, which `npm test` runs: every test file on macOS and Linux, and on Windows all but those in windows-skips.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers');
const { selectTests, PROJECT_POINTERS, parseShard, shardFiles, readDurations, testsEnv } = require('../scripts/test');

const SKIPS = JSON.parse(fs.readFileSync(path.join(__dirname, 'windows-skips.json'), 'utf8'));
const FILES = fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js'));

test('every file in windows-skips.json exists and has a short reason', () => {
  assert.deepEqual(Object.keys(SKIPS).filter((file) => !FILES.includes(file)), [], 'remove the entries whose file is gone');
  assert.deepEqual(Object.entries(SKIPS).filter(([, reason]) => typeof reason !== 'string' || !reason.trim() || reason.length > 100), []);
});

test('macOS and Linux run every test file; Windows leaves out the listed ones only, so a new file runs', () => {
  for (const platform of ['darwin', 'linux']) assert.deepEqual(selectTests(FILES, SKIPS, platform), { run: FILES, skipped: [] });
  const files = [...FILES, 'brand-new.test.js'];
  const { run, skipped } = selectTests(files, SKIPS, 'win32');
  assert.deepEqual(skipped.toSorted(), Object.keys(SKIPS).toSorted());
  assert.deepEqual(run, files.filter((file) => !skipped.includes(file)));
  assert.ok(run.includes('brand-new.test.js'));
});

// A folder with the script and two test files of its own; the platform is set before the script starts. Each inner test writes its name
// when it runs (`ran`): what is printed about a test that is left out differs between Node versions.
const runScriptAs = (t, platform, args = [], extraEnv = {}) => {
  const root = tmpDir('test-script-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'test.js'), path.join(root, 'scripts', 'test.js'));
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  write('platform.js', `Object.defineProperty(process, 'platform', { value: '${platform}' });`);
  write('test/windows-skips.json', JSON.stringify({ 'fails.test.js': 'needs ps' }));
  write('note.js', "module.exports = (name) => require('fs').appendFileSync(require('path').join(__dirname, 'ran.txt'), name + '\\n');");
  write('test/fails.test.js', "require('node:test')('this one fails', () => { require('../note')('fails'); throw new Error('no'); });");
  write('test/passes.test.js', "const test = require('node:test'), note = require('../note'); test('first', () => note('config is ' + process.env.MONITOR_CONFIG + ['AGENTDESK_CONFIG', 'MONITOR_STATE_DIR', 'MONITOR_REPLAY', 'CLAUDE_PROJECT_DIR'].filter((name) => name in process.env).map((name) => ' and ' + name).join(''))); test('second', () => note('second'));");
  const env = { ...process.env, MONITOR_CONFIG: 'of-the-shell', AGENTDESK_TEST_LOCK: 'off', ...extraEnv }; // the lock has its own tests (test-lock.test.js)
  delete env.NODE_TEST_CONTEXT; // set by the run this test is part of; with it the inner run would report to that one
  const out = spawnSync(process.execPath, ['--require', path.join(root, 'platform.js'), path.join(root, 'scripts', 'test.js'), '--test-reporter=tap', ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  const ran = path.join(root, 'ran.txt');
  return { status: out.status, stdout: out.stdout, stderr: out.stderr, ran: fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').trim().split('\n').sort() : [] };
};

const CONFIG_LINE = 'config is test/fixture-project/.claude/monitor.json';

// TASK-599: a gate's AGENTDESK_CONFIG (the project of the monitor that started it) beat the fixture's MONITOR_CONFIG, and a test that
// ran `control.js stop` with it stopped the owner's real monitor. The script hands its tests none of the names that point at a project.
test('the tests get the fixture\'s config and no other name that points at a project or a state folder, whatever the shell has', (t) => {
  const real = tmpDir('test-script-real-');
  t.after(() => fs.rmSync(real, { recursive: true, force: true }));
  const pointers = { AGENTDESK_CONFIG: path.join(real, '.claude', 'monitor.json'), MONITOR_STATE_DIR: path.join(real, '.monitor', 'state'), MONITOR_REPLAY: '{}', CLAUDE_PROJECT_DIR: real };
  const { status, stdout, stderr, ran } = runScriptAs(t, 'linux', ['test/passes.test.js'], pointers);
  assert.equal(status, 0, stdout + stderr);
  assert.deepEqual(ran, [CONFIG_LINE, 'second']);
});

// The same, seen from inside: this file runs under `npm test` (or a gate's lane), and its process must hold no name that sends AgentDesk
// code to another project. Run by hand from a shell that exports one, it fails on purpose: every test that spawns AgentDesk would reach it.
test('this test process has no AGENTDESK_CONFIG, state folder or replay, and MONITOR_CONFIG is the fixture\'s or none', () => {
  assert.deepEqual(['AGENTDESK_CONFIG', 'MONITOR_STATE_DIR', 'MONITOR_REPLAY'].filter((name) => process.env[name] !== undefined), [],
    'npm test (scripts/test.js) and a gate\'s lane drop these; unset them in the shell that runs node --test');
  assert.ok([undefined, 'test/fixture-project/.claude/monitor.json'].includes(process.env.MONITOR_CONFIG), `MONITOR_CONFIG is ${process.env.MONITOR_CONFIG}`);
});

test('the script\'s list of those names is the plugin\'s own (lib/env-names.js), which a gate\'s lane drops too', () => {
  assert.deepEqual(PROJECT_POINTERS, require('../plugin/monitor/lib/env-names').PROJECT_POINTERS);
});

test('on Windows a listed file is named with its reason and not run', (t) => {
  const { status, stdout, stderr, ran } = runScriptAs(t, 'win32');
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /^skipped on Windows: fails\.test\.js \(needs ps\)\r?\n1 of 2 test files skipped on Windows, 1 run\r?\n/);
  assert.deepEqual(ran, [CONFIG_LINE, 'second']);
});

test('elsewhere the list changes nothing: every file runs, and a failure is the exit code', (t) => {
  const { status, stdout, ran } = runScriptAs(t, 'linux');
  assert.equal(status, 1);
  assert.doesNotMatch(stdout, /skipped on Windows/);
  assert.deepEqual(ran, [CONFIG_LINE, 'fails', 'second']);
});

test('arguments reach node --test', (t) => {
  const { status, stdout, stderr, ran } = runScriptAs(t, 'linux', ['--test-name-pattern', 'second']);
  assert.equal(status, 0, stdout + stderr);
  assert.deepEqual(ran, ['second'], 'the test the pattern names, and no other');
});

test('named files run alone, with the options and the config of the suite; a listed one runs on Windows too', (t) => {
  const one = runScriptAs(t, 'linux', ['test/passes.test.js']);
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.deepEqual(one.ran, [CONFIG_LINE, 'second'], 'the file that fails was not named');
  const listed = runScriptAs(t, 'win32', ['--test-name-pattern', 'fails', 'test/fails.test.js']);
  assert.equal(listed.status, 1, listed.stdout + listed.stderr);
  assert.deepEqual(listed.ran, ['fails']);
});

test('a named file that is not there stops the run, also beside one that is', (t) => {
  for (const args of [['test/absent.test.js'], ['test/passes.test.js', 'test/absent.test.js'], ['test/passes.test'], ['test']]) {
    const { status, stderr, ran } = runScriptAs(t, 'linux', args);
    assert.equal(status, 1, args.join(' '));
    assert.match(stderr, new RegExp(`no such test file: ${args.at(-1).replaceAll('.', '\\.')} `));
    assert.deepEqual(ran, [], args.join(' '));
  }
});

// ---- the machine load (TASK-498) ----
const { withConcurrency, loadBusy, inGate, otherTestWork, testRunnerIn } = require('../scripts/test');

test('node --test gets half the cores unless the caller chose', () => {
  assert.deepEqual(withConcurrency([], 10), ['--test-concurrency=5']);
  assert.deepEqual(withConcurrency(['--test-reporter=tap'], 1), ['--test-concurrency=1', '--test-reporter=tap']);
  assert.deepEqual(withConcurrency(['--test-concurrency', '2'], 10), ['--test-concurrency', '2']);
  assert.deepEqual(withConcurrency(['--test-concurrency=8'], 10), ['--test-concurrency=8']);
});

test('the suite passes --test-concurrency to node --test', (t) => {
  const { status, stdout, stderr } = runScriptAs(t, 'linux', ['test/passes.test.js']);
  assert.equal(status, 0, stdout + stderr); // node refuses an option it does not know: the run itself is the check
});

test('who waits: named runs above 3n, every run while the load guard holds the project, nothing inside a gate', (t) => {
  const stateDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'busy-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const ask = (options) => loadBusy({ stateDir, env: {}, cores: 8, load: () => 25, ...options })();
  assert.match(ask({ named: true }), /^the load to fall \(25\.0, above 24, 3 x the cores\)$/);
  assert.equal(ask({ named: true, load: () => 24 }), '', 'at 3n it may start');
  assert.equal(ask({ named: false }), '', 'a full run has the machine lock and the gate\'s rules');
  fs.writeFileSync(path.join(stateDir, 'load-guard.json'), JSON.stringify({ active: true, step: 1, updatedAt: new Date().toISOString() }));
  assert.match(ask({ named: false, load: () => 1 }), /danger level/);
  assert.equal(ask({ named: true, env: { AGENTDESK_MACHINE_LOCK_TOKEN: 'x' } }), '', 'inside a gate\'s lane: the gate waited already');
});

test('a run of named files yields while a gate of this project waits or runs; a run inside a gate never records itself', () => {
  const ask = (gates) => loadBusy({ stateDir: '', env: {}, cores: 8, load: () => 1, named: true, gates: () => gates })();
  assert.equal(ask([]), '');
  assert.equal(ask(['TASK-7', 'MAIN']), "this project's gate to finish (TASK-7, MAIN)");
  assert.equal(loadBusy({ stateDir: '', env: {}, named: false, gates: () => ['MAIN'] })(), '', 'a full run has the machine lock');
  assert.equal(inGate({ AGENTDESK_GATE_RUN: 'MAIN' }), true);
  assert.equal(inGate({ AGENTDESK_MACHINE_LOCK_TOKEN: 't' }), true);
  assert.equal(inGate({}), false);
});

test('a gate\'s full run keeps node\'s own parallelism only when nothing else tests (TASK-552)', (t) => {
  assert.deepEqual(withConcurrency(['--test-reporter=tap'], 10, true), ['--test-reporter=tap'], 'full: no option of ours');
  const stateDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'full-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  // this gate's own processes and others that are no test runner: the wrapper, the processes of test files, a shell, a program that only names it
  const own = '  1 /sbin/launchd\n 20 node scripts/test.js\n 21 node scripts/test.js --test-name-pattern x\n 22 /opt/bin/node --test-concurrency=5 --test-isolation=process test/a.test.js\n 23 zsh -c node --test test/a.test.js\n 24 claude -p run node --test now\n';
  const ask = (options) => otherTestWork({ stateDir, env: { AGENTDESK_GATE_RUN: 'MAIN' }, gates: () => ['MAIN'], list: () => own, ...options });
  assert.equal(ask(), '');
  assert.equal(testRunnerIn(own), '');
  for (const line of [' 30 node --test --test-concurrency=2 test/a.test.js', '31 /opt/homebrew/bin/node --test', ' 32 node --require x.js --test a.js']) {
    assert.match(ask({ list: () => `${own}${line}\n` }), /^another test run \(pid 3\d\)$/, line);
  }
  assert.equal(ask({ gates: () => ['MAIN', 'TASK-7'] }), 'another gate runs (TASK-7)');
  assert.equal(ask({ list: () => { throw new Error('ps: Operation not permitted'); } }), 'the process list cannot be read');
  fs.writeFileSync(path.join(stateDir, 'load-guard.json'), JSON.stringify({ active: true, step: 1, updatedAt: new Date().toISOString() }));
  assert.equal(ask(), 'the load is at the danger level');
});

test('a gate\'s full run says in its log which parallelism it took; a run of named files says nothing', (t) => {
  const gate = { AGENTDESK_GATE_RUN: 'MAIN' };
  assert.match(runScriptAs(t, 'linux', [], gate).stdout, /^test concurrency: (full \(no other test run or gate seen\)|half the cores: .+)$/m);
  assert.doesNotMatch(runScriptAs(t, 'linux', ['test/passes.test.js'], gate).stdout, /^test concurrency:/m);
});

// TASK-651: the remote gate runs the suite in shards, AGENTDESK_TEST_SHARD=<i>/<n>, one container each.
test('a shard is <i>/<n> with i from 1 to n and n at most 64', () => {
  assert.deepEqual(parseShard('2/6'), { index: 2, total: 6 });
  assert.deepEqual(parseShard('64/64'), { index: 64, total: 64 });
  for (const bad of ['0/6', '7/6', '1/65', '1/0', '1/6 ', '-1/6', '1/6/2', 'a/b', '', undefined, '1.5/6']) assert.equal(parseShard(bad), null, String(bad));
});

test('the shards hold every file exactly once, the longest first each into the part with the least time, the same parts every time', () => {
  const files = ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'e.test.js', 'new.test.js'];
  const durations = { 'a.test.js': 300, 'b.test.js': 200, 'c.test.js': 150, 'd.test.js': 100, 'e.test.js': 50, 'gone.test.js': 999 };
  const parts = (total) => Array.from({ length: total }, (_, at) => shardFiles(files, durations, { index: at + 1, total }));
  // a 300 -> 1; b 200 -> 2; c 150 -> 3; new weighs the median, 150 -> 3; d 100 -> 2; e 50: all at 300, the lowest number wins -> 1
  assert.deepEqual(parts(3), [['a.test.js', 'e.test.js'], ['b.test.js', 'd.test.js'], ['c.test.js', 'new.test.js']]);
  for (const total of [1, 2, 3, 4, 6, 9]) {
    const all = parts(total).flat();
    assert.deepEqual(all.toSorted(), files, `${total} parts: every file once`);
    assert.deepEqual(parts(total), parts(total), 'the same parts every time');
  }
  assert.deepEqual(parts(9).filter((part) => part.length === 0).length, 3, 'more parts than files leaves some empty');
  assert.deepEqual(shardFiles(files, {}, { index: 1, total: 2 }), ['a.test.js', 'c.test.js', 'e.test.js'], 'no times: every file weighs the same');
  assert.deepEqual(shardFiles(['x.test.js'], { 'x.test.js': 'slow' }, { index: 1, total: 1 }), ['x.test.js'], 'a time that is no number is no time');
});

test('the suite\'s durations name test files that exist, in whole seconds', () => {
  const durations = readDurations();
  assert.ok(Object.keys(durations).length > FILES.length / 2, 'most files have a time');
  assert.deepEqual(Object.keys(durations).filter((file) => !FILES.includes(file)), [], 'rerun node scripts/test-durations.js <log> for the files that are gone');
  assert.deepEqual(Object.entries(durations).filter(([, seconds]) => !Number.isInteger(seconds) || seconds < 1), []);
});

test('AGENTDESK_TEST_SHARD runs one part of the suite and names its files; with a named file or a bad value nothing runs', (t) => {
  const first = runScriptAs(t, 'linux', [], { AGENTDESK_TEST_SHARD: '1/2' });
  const second = runScriptAs(t, 'linux', [], { AGENTDESK_TEST_SHARD: '2/2' });
  assert.match(first.stdout, /^test shard 1\/2: 1 of 2 files: test\/fails\.test\.js$/m);
  assert.match(second.stdout, /^test shard 2\/2: 1 of 2 files: test\/passes\.test\.js$/m);
  assert.deepEqual([first.status, first.ran], [1, ['fails']]);
  assert.deepEqual([second.status, second.ran], [0, [CONFIG_LINE, 'second']], 'the tests do not get AGENTDESK_TEST_SHARD');
  const empty = runScriptAs(t, 'linux', [], { AGENTDESK_TEST_SHARD: '3/3' });
  assert.equal(empty.status, 1, 'a part with no file is no pass');
  assert.match(empty.stderr, /no test files to run/);
  const named = runScriptAs(t, 'linux', ['test/passes.test.js'], { AGENTDESK_TEST_SHARD: '1/2' });
  assert.deepEqual([named.status, named.ran], [1, []]);
  assert.match(named.stderr, /AGENTDESK_TEST_SHARD cuts the whole suite: name no file with it/);
  const bad = runScriptAs(t, 'linux', [], { AGENTDESK_TEST_SHARD: '3/2' });
  assert.deepEqual([bad.status, bad.ran], [1, []]);
  assert.match(bad.stderr, /AGENTDESK_TEST_SHARD is "3\/2", not <i>\/<n>/);
  assert.equal(testsEnv({ AGENTDESK_TEST_SHARD: '1/2', KEEP: 'x' }).AGENTDESK_TEST_SHARD, undefined);
  assert.equal(testsEnv({ AGENTDESK_TEST_SHARD: '1/2', KEEP: 'x' }).KEEP, 'x');
});

test('test-durations: each top-level test\'s time goes to the one file whose text makes its name; a nested test is its parent\'s', () => {
  const { topLevelTests, fileTimes, meanTimes, literals } = require('../scripts/test-durations');
  const tap = ['TAP version 13', '# Subtest: the gate\'s one', '    ok 1 - inner', '    ---', '    duration_ms: 5', '    ...', 'ok 1 - the gate\'s one', '  ---', '  duration_ms: 1500.5', '  ...',
    'ok 2 - two', '  ---', '  duration_ms: 2500', '  ...', 'not ok 3 - three \\# x', '  ---', '  duration_ms: 1000', '  ...', 'ok 4 - shared # SKIP no', '  ---', '  duration_ms: 3', '  ...'].join('\n');
  const tests = topLevelTests(tap);
  assert.deepEqual(tests, [{ name: 'the gate\'s one', ms: 1500.5 }, { name: 'two', ms: 2500 }, { name: 'three # x', ms: 1000 }, { name: 'shared', ms: 3 }]);
  assert.deepEqual(literals("it's"), ["'it\\'s'", '"it\'s"', '`it\'s`']);
  const sources = { 'a.test.js': "test('the gate\\'s one', () => {}); test('shared', () => {});", 'b.test.js': 'test("two", () => {}); test(`three # x`, () => {}); test(\'shared\', () => {});' };
  assert.deepEqual(fileTimes(sources, tests), { 'a.test.js': 1.5005, 'b.test.js': 3.5 }, 'a name in two files counts for neither');
  assert.deepEqual(meanTimes([{ 'b.test.js': 3.5, 'a.test.js': 0.2 }, { 'b.test.js': 6.5 }]), { 'a.test.js': 1, 'b.test.js': 5 });
});

// TASK-672 (audit P8-3): the limit was a deadline on the day's clock, so a closed lid used it up.
test('the run\'s time limit counts awake time: a long gap counts as one short step, a clock set back as nothing', () => {
  const { runClock } = require('../scripts/test');
  let at = 1000;
  const used = runClock({ now: () => at, maxStepMs: 5000 });
  at += 1000; assert.equal(used(), 1000);
  at += 40 * 60 * 1000; assert.equal(used(), 6000, 'forty minutes asleep count as five seconds');
  at -= 60 * 60 * 1000; assert.equal(used(), 6000, 'a clock set back adds nothing');
  at += 1000; assert.equal(used(), 7000);
});

// TASK-672 (audit P8-15): at the limit only the runner got SIGTERM and SIGKILL; a test file that ignores SIGTERM, and what it started,
// stayed. Its pid is written to a file; after the run it must be gone.
test('at the time limit the whole tree of the tests ends, not the runner alone', { skip: process.platform === 'win32' && 'no ps', timeout: 60000 }, (t) => {
  try { require('child_process').execFileSync('ps', ['-axo', 'pid=,ppid='], { stdio: 'ignore' }); } catch { t.skip('ps is not allowed here'); return; }
  const root = tmpDir('test-script-tree-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'test']) fs.mkdirSync(path.join(root, dir));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'test.js'), path.join(root, 'scripts', 'test.js'));
  fs.writeFileSync(path.join(root, 'test', 'windows-skips.json'), '{}');
  const pidFile = path.join(root, 'kid.pid');
  fs.writeFileSync(path.join(root, 'test', 'hangs.test.js'), `
    const { spawn } = require('child_process');
    process.on('SIGTERM', () => {});
    require('node:test')('hangs', () => new Promise(() => {
      const kid = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
      require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));
      setInterval(() => {}, 1000);
    }));`);
  const env = { ...process.env, AGENTDESK_TEST_LOCK: 'off', AGENTDESK_TEST_TIMEOUT_S: '2' };
  delete env.NODE_TEST_CONTEXT;
  const out = spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), 'test/hangs.test.js'], { cwd: root, env, encoding: 'utf8', timeout: 45000 });
  assert.match(out.stderr, /stopped after 2s/);
  const kid = Number(fs.readFileSync(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 20 && alive; i += 1) {
    try { process.kill(kid, 0); spawnSync('sleep', ['0.1']); } catch { alive = false; }
  }
  if (alive) { try { process.kill(kid, 'SIGKILL'); } catch { /* gone */ } }
  assert.equal(alive, false, 'the process a test file started does not outlive the run');
});

// TASK-676 (audit P8-5): guards starts `node --test` itself, so it must strip the project pointers as `npm test` does
test('`npm run guards` gives its tests the same environment as `npm test`', () => {
  const guards = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'guards.js'), 'utf8');
  assert.match(guards, /env: testsEnv\(\), windowsHide: true/);
});
