// TASK-652 (decision-353): the short runs of `merge` (lib/merge-checks.js, lib/merge-batch.js). The quick checks name a failing branch
// with no full gate; a failed full gate's files are rerun and run on main, and a test that fails on main too is not the branch's; the
// bisect runs those files alone, then one full gate on what moves. Whatever moves main has a passing full gate, or a failed one whose
// every failure fails on main too by the same name (a ledger line that says so).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { LEDGER, guardLedgerOf } = require('../plugin/monitor/lib/merge-guarded');
const { mergeBatch } = require('../plugin/monitor/lib/merge-batch');
const { failuresInLog, failuresOfGate, runQuick, runFiles, specFailingFiles, rerunLocalFailures } = require('../plugin/monitor/lib/merge-checks');
const { resultOf } = require('../plugin/monitor/lib/auto-gate');

const TAP = `TAP version 13
# Subtest: ok one
ok 1 - ok one
  ---
  duration_ms: 0.9
  type: 'test'
  ...
# Subtest: bad \\# one
not ok 2 - bad \\# one
  ---
  duration_ms: 0.7
  type: 'test'
  location: '/work/test/a.test.js:3:1'
  failureType: 'testCodeFailure'
  error: '1 == 2'
  ...
# Subtest: suite x
    # Subtest: inner bad
    not ok 1 - inner bad
      ---
      type: 'test'
      location: '/work/test/a.test.js:4:39'
      failureType: 'testCodeFailure'
      ...
    # Subtest: inner todo
    not ok 2 - inner todo # TODO
      ---
      location: '/work/test/a.test.js:5:3'
      ...
    1..2
not ok 3 - suite x
  ---
  type: 'suite'
  location: '/work/test/a.test.js:4:6'
  failureType: 'subtestsFailed'
  ...
# Subtest: test/b.test.js
not ok 4 - test/b.test.js
  ---
  location: '/work/test/b.test.js:1:1'
  failureType: 'testCodeFailure'
  ...
1..4
# tests 5
# suites 1
# pass 1
# fail 3
# cancelled 0
`;
const SPEC = `✔ ok one (1.4ms)
✖ bad # one (0.8ms)
▶ suite x
  ✖ inner bad (0.3ms)
✖ suite x (1.5ms)
✖ test/b.test.js (108.3ms)
ℹ tests 5
ℹ pass 1
ℹ fail 3
ℹ cancelled 0

✖ failing tests:

test at test/a.test.js:3:1
✖ bad # one (0.8ms)
  AssertionError [ERR_ASSERTION]: 1 == 2

test at test/a.test.js:4:39
✖ inner bad (0.3ms)
  Error: x

test at test/b.test.js:1:1
✖ test/b.test.js (108.3ms)
  'test failed'
`;

const KEYS = ['a.test.js > bad # one', 'a.test.js > suite x > inner bad', 'file:b.test.js'];
const REAL = fs.readFileSync(path.join(__dirname, 'merge-checks.tap'), 'utf8'); // node 26, --test-reporter=tap

test('the failures of a TAP run: each by its file and whole path, no suites, no TODO, a whole file by its name; spec output says nothing', () => {
  const found = failuresInLog(TAP);
  assert.deepEqual([found.names, found.unsure], [KEYS, false]);
  assert.deepEqual(found.files, { [KEYS[0]]: 'a.test.js', [KEYS[1]]: 'a.test.js', [KEYS[2]]: 'b.test.js' });
  assert.deepEqual([found.counted.fail, found.counted.tests], [3, 5]);
  for (const text of [SPEC, 'npm ERR! something']) assert.equal(failuresInLog(text).counted, null, 'not TAP: no counts, so no shortcut');
  assert.deepEqual(failuresInLog(`\u001b[31m${TAP}\u001b[0m`).names, KEYS);
});

// review FIX 1: the same name in two files, or in two suites, is two failures; the same path twice makes the run unsure
test('a real node run: same-named tests in two files and in two suites stay apart, subtests carry their parent, and an error text naming a failureType or a location hides nothing', () => {
  const found = failuresInLog(REAL);
  assert.deepEqual(found.names, ['a.test.js > dup', 'a.test.js > one > same', 'a.test.js > liar', 'a.test.js > outer > inner', 'b.test.js > dup']);
  assert.equal(found.unsure, false);
  assert.equal(found.counted.fail, 6, 'six failing results: five failures and the parent "outer"');
  // review FIX 2: the error of "liar" holds "failureType: 'subtestsFailed'" and another location; only the block's own keys count
  assert.equal(found.files['a.test.js > liar'], 'a.test.js');
  assert.equal(failuresInLog(REAL.replace(/^# Subtest: dup\nnot ok 1 - dup/m, '# Subtest: liar\nnot ok 1 - liar')).unsure, true, 'one path twice');
});

// re-review FIX: the spec reporter passes a test's output raw, so a passing test that prints TAP must not make a sure TAP run
test('a spec run in which a passing test prints TAP (real node output) is unsure; so is a summary key twice or a second version line', () => {
  const fake = fs.readFileSync(path.join(__dirname, 'merge-checks-spec.txt'), 'utf8');
  assert.match(fake, /^TAP version 13\nnot ok 1 - X\n/, 'the fixture holds the printed TAP');
  assert.equal(failuresInLog(fake).unsure, true);
  const noSpecSummary = fake.split('\n').filter((line) => !line.startsWith('ℹ')).join('\n');
  assert.equal(failuresInLog(`${noSpecSummary}\n# tests 2\n# fail 1\n`).unsure, true, 'a summary key twice');
  assert.equal(failuresInLog(`${TAP}${TAP}`).unsure, true, 'two TAP streams');
  assert.equal(failuresInLog(TAP.replace('TAP version 13\n', '')).unsure, true, 'no version line');
  assert.equal(failuresInLog(`npm output\ntest concurrency: full\n${TAP}`).unsure, false, 'lines before the stream are fine');
});

test('a parent marked subtestsFailed with no failing child, or a failure with no test file, makes the run unsure', () => {
  const lone = 'TAP version 13\nnot ok 1 - outer\n  ---\n  location: \'/w/test/a.test.js:1:1\'\n  failureType: \'subtestsFailed\'\n  ...\n# tests 1\n# fail 1\n';
  assert.equal(failuresInLog(lone).unsure, true);
  const deep = 'TAP version 13\nnot ok 1 - t\n  ---\n  failureType: \'testCodeFailure\'\n  error: |-\n    x\n    location: \'/w/test/a.test.js:1:1\'\n  ...\n# tests 1\n# fail 1\n';
  assert.equal(failuresInLog(deep).unsure, true, 'a location inside the error is not the test\'s');
});

// TASK-652b: the runner's log of a sharded run (gate.sh joins each shard's TAP under its header); real node 26 output per shard
const SHARDED = fs.readFileSync(path.join(__dirname, 'merge-checks-shards.tap'), 'utf8');
const ALL_REAL = ['a.test.js > dup', 'a.test.js > one > same', 'a.test.js > liar', 'a.test.js > outer > inner', 'b.test.js > dup'];

test('a sharded runner log: each shard is one sure TAP stream, the failures are their union and the counts their sums', () => {
  const found = failuresInLog(SHARDED, { shards: 2 });
  assert.deepEqual([found.names, found.unsure, found.counted.fail, found.counted.tests], [ALL_REAL, false, 6, 7]);
  assert.deepEqual(failuresInLog(SHARDED).names, ALL_REAL, 'the headers name the count when the record does not');
});

test('a sharded log is unsure when the shards do not add up: another count, a missing or extra header, a key in two shards, a shard that is not sure', () => {
  const [, second] = SHARDED.split('# AgentDesk remote gate: shard 2/2');
  const unsure = (text, options = { shards: 2 }) => failuresInLog(text, options).unsure;
  assert.equal(unsure(SHARDED, { shards: 3 }), true, 'the record names 3 shards');
  assert.equal(unsure(`text before\n${SHARDED}`), true, 'text before the first header');
  assert.equal(unsure(SHARDED.replace('shard 2/2', 'shard 3/2')), true, 'headers out of order');
  assert.equal(unsure(SHARDED.replace('shard 1/2', 'shard 1/3')), true, 'headers that disagree');
  assert.equal(unsure(SHARDED.split('# AgentDesk remote gate: shard 2/2')[0], { shards: 2 }), true, 'a shard is missing');
  assert.equal(unsure(SHARDED.replace(/^TAP version 13$/m, 'TAP version 12')), true, 'a shard with no stream of its own');
  assert.equal(unsure(`${SHARDED}# AgentDesk remote gate: shard 3/3, exit status 1${second}`, { shards: 0 }), true, 'a header a test printed in the last shard');
  const [first] = SHARDED.split('# AgentDesk remote gate: shard 2/2');
  const same = `${first}${first.replace('shard 1/2', 'shard 2/2')}`; // shard 1's stream twice: every key in both shards
  assert.equal(failuresInLog(first.replace('shard 1/2', 'shard 1/1')).unsure, true, 'one shard by its header is no sharded run');
  assert.equal(unsure(same), true, 'the same key in two shards');
  assert.equal(unsure(SHARDED, { shards: 1 }), true, 'one shard by the record, but headers');
});

// review FIX: the exit status in each shard's header must agree with its stream
test('a shard whose exit status does not match its stream is unsure: a clean stream under exit 1 or none, a red one under exit 0', () => {
  const [first, rest] = SHARDED.split('# AgentDesk remote gate: shard 2/2, exit status 1');
  const clean = 'TAP version 13\nok 1 - fine\n  ---\n  location: \'/w/test/b.test.js:1:1\'\n  ...\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n';
  const withSecond = (status, text) => `${first}# AgentDesk remote gate: shard 2/2, exit status ${status}\n${text}`;
  assert.equal(failuresInLog(withSecond(0, clean), { shards: 2 }).unsure, false, 'exit 0 with no failure');
  assert.equal(failuresInLog(withSecond(1, rest), { shards: 2 }).unsure, false, 'exit 1 with failures');
  for (const [status, text, why] of [[1, clean, 'exit 1, no failure'], ['none', clean, 'no status: killed'], [0, rest, 'exit 0 with failures'], [137, rest, 'killed with failures'], [2, clean, 'another status']]) {
    assert.equal(failuresInLog(withSecond(status, text), { shards: 2 }).unsure, true, why);
  }
});

test('the spec list of a local gate: only the closing list counts, after every test; a second list or a summary key twice says nothing', () => {
  assert.deepEqual(specFailingFiles(SPEC), ['a.test.js', 'b.test.js']);
  assert.deepEqual(specFailingFiles(fs.readFileSync(path.join(__dirname, 'merge-checks-spec.txt'), 'utf8')), ['a.test.js']);
  assert.equal(specFailingFiles(SPEC.replace('✖ failing tests:', '✖ failing tests:\n\n✖ failing tests:')), null);
  assert.equal(specFailingFiles(`ℹ fail 9\n${SPEC}`), null);
  assert.equal(specFailingFiles(SPEC.replace('✖ failing tests:\n', '')), null);
  assert.equal(specFailingFiles(SPEC.replace('test at test/b.test.js:1:1', 'test at lib/x.js:1:1')), null);
  assert.equal(specFailingFiles(SPEC.replace('test at test/b.test.js:1:1\n', '')), null, 'a failure without its place: fewer places than failures');
});

test('decision-356: the failing files of a local recheck run once more; only a green rerun says pass, anything not sure says none', async () => {
  const project = makeProject({ config: { language: 'en' }, files: { 'test/a.test.js': '', 'test/b.test.js': '' } });
  const base = loadConfig({ cwd: project.root, env: {} });
  const config = { ...base, gate: { ...base.gate, filesCommand: 'node --test --test-reporter=tap' } };
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  const log = path.join(project.stateDir, 'logs', 'local.log');
  const write = (record, text = SPEC) => { fs.writeFileSync(log, text); fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': { task: 'TASK-1', result: 'failed', exitCode: 1, commit: 'abc', log, ...record } })); };
  const given = [];
  const run = (result) => async ({ files }) => { given.push(files); return { result, names: [] }; };
  const ask = (result, options = {}) => rerunLocalFailures({ config, task: 'TASK-1', dir: project.root, commit: 'abcdef', run: run(result), ...options });
  write({});
  assert.equal(await ask('pass'), 'pass');
  assert.deepEqual(given.pop(), ['a.test.js', 'b.test.js']);
  assert.equal(await ask('fail'), 'fail');
  write({}, TAP);
  assert.equal(await ask('pass'), 'pass', 'a TAP log too');
  for (const [record, text, why] of [[{ note: 'stopped: ran longer than 3600s' }, SPEC, 'ended early'], [{ commit: 'fff' }, SPEC, 'another commit'], [{}, 'no list\n', 'no sure list'], [{}, SPEC.replace(/b\.test\.js/g, 'gone.test.js'), 'a file not here']]) {
    write(record, text);
    given.length = 0;
    assert.equal(await ask('pass'), 'none', why);
    assert.equal(given.length, 0, why);
  }
  write({});
  assert.equal(await rerunLocalFailures({ config: base, task: 'TASK-1', dir: project.root, commit: 'abcdef', run: run('pass') }), 'none', 'no gate.filesCommand');
});

// --- failuresOfGate: only what is sure ---
const gateProject = () => {
  const project = makeProject({ config: { language: 'en' }, files: { 'test/a.test.js': '', 'test/b.test.js': '' } });
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  const config = loadConfig({ cwd: project.root, env: {} });
  const write = (record, text = TAP) => {
    const log = path.join(project.stateDir, 'logs', 'g.log');
    fs.writeFileSync(log, text);
    fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': { task: 'TASK-1', result: 'failed', exitCode: 1, commit: 'abc123', log, ...record } }));
  };
  const read = () => failuresOfGate({ config, task: 'TASK-1', commit: 'abc123def', testDir: path.join(project.root, 'test') });
  return { project, write, read };
};

test('failuresOfGate reads the log of the failed gate of that very commit, and says nothing when anything is not sure', () => {
  const { project, write, read } = gateProject();
  write({});
  assert.deepEqual(read(), { names: KEYS, files: ['a.test.js', 'b.test.js'] });
  for (const [record, text, why] of [
    [{ commit: 'fff' }, TAP, 'another commit'],
    [{ result: 'passed' }, TAP, 'not a fail'],
    [{ note: 'stopped: ran longer than 3600s' }, TAP, 'ended early'],
    [{ exitCode: 143 }, TAP, 'killed'],
    [{}, TAP.replace(/^# (tests|pass|fail|cancelled).*\n/gm, ''), 'no counts: the tests did not end'],
    [{}, 'owner text found\n', 'no test failed'],
    [{}, TAP.replace("location: '/work/test/b.test.js:1:1'", "location: '/work/lib/x.js:1:1'").replace(/test\/b\.test\.js/g, 'a crash'), 'a failure with no test file'],
    [{}, TAP.replace(/b\.test\.js/g, 'gone.test.js'), 'a file not in the checkout'],
    [{}, SPEC, 'spec output'],
    [{}, fs.readFileSync(path.join(__dirname, 'merge-checks-spec.txt'), 'utf8'), 'a spec run whose test printed TAP'],
    [{}, REAL.replace(/^# Subtest: dup\nnot ok 1 - dup/m, '# Subtest: liar\nnot ok 1 - liar'), 'one path twice'],
  ]) { write(record, text); assert.equal(read(), null, why); }
  write({ log: path.join(project.stateDir, 'logs', 'none.log') });
  assert.equal(read(), null, 'no log');
});

test('runQuick and runFiles run the configured commands in the checkout: exit code, failing names, and "none" for what says nothing', { skip: process.platform === 'win32' && 'the merge\'s commands run with /bin/sh, which Windows has not' }, async () => {
  const project = makeProject({ config: { language: 'en' }, files: { 'test/a.test.js': '' } });
  const dir = project.root;
  const configWith = (gate) => { const config = loadConfig({ cwd: dir, env: {} }); return { ...config, gate: { ...config.gate, ...gate } }; };
  const commit = 'a'.repeat(40);
  assert.equal((await runQuick({ config: configWith({ quickCommand: 'true' }), dir, commit })).result, 'pass');
  const red = await runQuick({ config: configWith({ quickCommand: 'echo list out of date; exit 3' }), dir, commit });
  assert.equal(red.result, 'fail');
  assert.match(fs.readFileSync(red.log, 'utf8'), /list out of date/);
  assert.equal((await runQuick({ config: configWith({ quickCommand: '' }), dir, commit })).result, 'none');
  assert.equal((await runQuick({ config: configWith({ quickCommand: 'kill -9 $$' }), dir, commit })).result, 'none');
  // the files come after the command, as paths from the checkout
  const files = await runFiles({ config: configWith({ filesCommand: 'echo some error; exit 1 #' }), dir, commit, files: ['a.test.js'] });
  assert.equal(files.result, 'none', 'red, but no failing test named');
  const tap = configWith({ filesCommand: `cat ${JSON.stringify(path.join(dir, 'out.tap'))}; exit 1 #` });
  fs.writeFileSync(path.join(dir, 'out.tap'), TAP);
  assert.deepEqual(await runFiles({ config: tap, dir, commit, files: ['a.test.js'] }), { result: 'fail', names: KEYS });
  fs.writeFileSync(path.join(dir, 'out.tap'), REAL.replace(/^# Subtest: dup\nnot ok 1 - dup/m, '# Subtest: liar\nnot ok 1 - liar'));
  assert.equal((await runFiles({ config: tap, dir, commit, files: ['a.test.js'] })).result, 'none', 'an unsure run says nothing');
  fs.copyFileSync(path.join(__dirname, 'merge-checks-spec.txt'), path.join(dir, 'out.tap'));
  assert.equal((await runFiles({ config: tap, dir, commit, files: ['a.test.js'] })).result, 'none', 'spec output with printed TAP says nothing');
  const echo = configWith({ filesCommand: 'echo' });
  assert.deepEqual(await runFiles({ config: echo, dir, commit, files: ["it's.test.js"] }), { result: 'pass', names: [] });
  assert.equal((await runFiles({ config: echo, dir, commit, files: [] })).result, 'none');
});

// TASK-672 (audit P4-F34): the load guard paused the test files a merge runs; scripts/test.js records no run with this mark.
test('the commands of a merge run with AGENTDESK_MERGE_RUN, so its npm test records nothing for the load guard', { skip: process.platform === 'win32' && 'the merge\'s commands run with /bin/sh, which Windows has not' }, async () => {
  const project = makeProject({ config: { language: 'en' }, files: { 'test/a.test.js': '' } });
  const dir = project.root;
  const config = loadConfig({ cwd: dir, env: {} });
  const run = await runQuick({ config: { ...config, gate: { ...config.gate, quickCommand: 'test "$AGENTDESK_MERGE_RUN" = 1' } }, dir, commit: 'b'.repeat(40) });
  assert.equal(run.result, 'pass');
  assert.equal(require('../scripts/test').recordsItself({ AGENTDESK_MERGE_RUN: '1' }), false);
  assert.equal(require('../scripts/test').recordsItself({}), true);
  assert.equal(require('../scripts/test').recordsItself({ AGENTDESK_GATE_RUN: 'MAIN' }), false);
});

// --- merge with the short runs ---
// main has test/a.test.js and test/b.test.js; each task's branch adds <task>.txt. Each test of TESTS fails where its rule holds on the
// files of the checkout. The stub gate writes a TAP log and the checks.json record verify.js would write.
const setUp = (tasks = ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']) => {
  const project = makeProject({ withGit: true, config: { language: 'en' }, files: { 'test/a.test.js': '// a\n', 'test/b.test.js': '// b\n' } });
  const { root } = project;
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  for (const task of tasks) {
    git(root, 'checkout', '-q', '-b', task.toLowerCase(), 'main');
    fs.writeFileSync(path.join(root, `${task}.txt`), `${task}\n`);
    git(root, 'add', '--', `${task}.txt`);
    git(root, 'commit', '-q', '-m', task);
  }
  git(root, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(root, 'main.txt'), 'from main\n');
  git(root, 'add', '--', 'main.txt');
  git(root, 'commit', '-q', '-m', 'main');
  const config = loadConfig({ cwd: root, env: {} });
  const ledgerAt = (file) => { try { return fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  return {
    ...project, config, base: git(root, 'rev-parse', 'main'),
    head: () => git(root, 'rev-parse', 'refs/heads/main'),
    pairs: () => tasks.map((task) => ({ task, branch: task.toLowerCase() })),
    ledger: () => ledgerAt(path.join(project.stateDir, LEDGER)),
    guardLedger: () => ledgerAt(guardLedgerOf(root)),
    checks: () => JSON.parse(fs.readFileSync(path.join(project.stateDir, 'checks.json'), 'utf8')),
    worktrees: () => git(root, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).length,
  };
};

// tests: { name: { file, fails(files in the checkout) } }
const runs = (project, tests, { flaky = {} } = {}) => {
  for (const [name, { file }] of Object.entries(tests)) TESTS_FILE.set(name, file);
  const calls = { gate: [], files: [], quick: [] };
  const failing = (dir, only = null) => {
    const present = fs.readdirSync(dir);
    return Object.entries(tests).filter(([name, { file, fails }]) => (!only || only.includes(file)) && fails(present)).map(([name]) => name);
  };
  const runGate = async ({ task, dir, commit, batch }) => {
    let names = failing(dir);
    const flakyNow = Object.keys(flaky).filter((name) => flaky[name] > 0);
    for (const name of flakyNow) { flaky[name] -= 1; names = [...names, name]; }
    calls.gate.push(batch.join(' '));
    const log = path.join(project.stateDir, 'logs', `${task}-${calls.gate.length}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `TAP version 13\n${names.map((name, i) => `not ok ${i + 1} - ${name}\n  ---\n  location: '/somewhere/test/${tests[name].file}:1:1'\n  failureType: 'testCodeFailure'\n  ...\n`).join('')}# tests 9\n# pass ${9 - names.length}\n# fail ${names.length}\n# cancelled 0\n`);
    const file = path.join(project.stateDir, 'checks.json');
    const checks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    checks[task] = { task, result: names.length ? 'failed' : 'passed', exitCode: names.length ? 1 : 0, commit, lane: 'full', batch, log, finishedAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(checks));
    return names.length ? 'fail' : 'pass';
  };
  const runFilesStub = async ({ dir, files }) => {
    const names = failing(dir, files).map(keyOf);
    calls.files.push(`${git(dir, 'log', '-1', '--format=%s')}: ${files.join(' ')}`);
    return names.length ? { result: 'fail', names } : { result: 'pass', names: [] };
  };
  const runQuickStub = (bad) => async ({ dir }) => {
    calls.quick.push(git(dir, 'log', '-1', '--format=%s'));
    return { result: bad(fs.readdirSync(dir)) ? 'fail' : 'pass', log: '' };
  };
  return { calls, runGate, runFiles: runFilesStub, runQuick: runQuickStub };
};
const keyOf = (name) => `${TESTS_FILE.get(name)} > ${name}`;
const TESTS_FILE = new Map();
const has = (task) => (present) => present.includes(`${task}.txt`);
const always = () => true;

test('the quick checks red on the batch and green on main: a bisect of quick runs names the branch, no full gate is spent on it', async () => {
  const project = setUp();
  const stub = runs(project, {});
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runQuick: stub.runQuick(has('TASK-3')) });
  assert.equal(result.outcome, 'partly', result.lines.join('\n'));
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-2', 'TASK-4'], ['TASK-3']]);
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2 TASK-4'], 'one full gate, on the batch without TASK-3');
  assert.deepEqual(stub.calls.quick, ['Merge TASK-4: branch task-4', 'main', 'Merge TASK-2: branch task-2', 'Merge TASK-3: branch task-3', 'Merge TASK-4: branch task-4']);
  assert.match(result.lines.join('\n'), /TASK-3 fails the quick checks .* on top of TASK-2: not merged, no full gate run/);
  assert.deepEqual(project.ledger().map(({ result: r, batch }) => [r, batch.join(' ')]), [['pass', 'TASK-1 TASK-2 TASK-4']], 'a quick run writes no ledger line');
  assert.deepEqual([project.checks()['TASK-3'].result, project.checks()['TASK-3'].lane], ['failed', 'quick']);
  assert.equal(project.head(), project.ledger()[0].commit);
  assert.equal(project.worktrees(), 1);
});

test('the quick checks red on main too are not used: the full gate decides, as before', async () => {
  const project = setUp(['TASK-1', 'TASK-2']);
  const stub = runs(project, {});
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runQuick: stub.runQuick(always) });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  assert.match(result.lines.join('\n'), /quick checks are red on main .* too: not used/);
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2']);
});

test('a failed full gate: the files bisect finds the branch, then ONE full gate on the prefix before it moves main', async () => {
  const project = setUp();
  const stub = runs(project, { 'T3 breaks': { file: 'a.test.js', fails: has('TASK-3') } });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles: stub.runFiles });
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-2', 'TASK-4'], ['TASK-3']], result.lines.join('\n'));
  // full: all four, then the prefix TASK-1 TASK-2 (the one that moves), then TASK-4 alone again
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2 TASK-3 TASK-4', 'TASK-1 TASK-2', 'TASK-4']);
  // rerun on the batch, then main, then the bisect by a.test.js alone (2 of 4, then 3 of 4)
  assert.deepEqual(stub.calls.files, ['Merge TASK-4: branch task-4: a.test.js', 'main: a.test.js', 'Merge TASK-2: branch task-2: a.test.js', 'Merge TASK-3: branch task-3: a.test.js']);
  const passed = new Set(project.guardLedger().filter(({ result: r }) => r === 'pass').map(({ commit }) => commit));
  const stood = git(project.root, 'reflog', 'show', '--format=%H', 'refs/heads/main').split('\n');
  for (const commit of stood.slice(0, stood.indexOf(project.base))) assert.ok(passed.has(commit), `main stood on ${commit} with a pass line`);
  assert.equal(project.ledger().some((entry) => entry.mainAlsoFails), false);
  assert.equal(project.worktrees(), 1);
});

// TASK-672 (audit P4-F31): the merge the files bisect blames had no failed record: no full gate ran under its id, so its row still
// waited for a gate and the auto gate gated it once more alone.
test('the merge the files bisect blames gets a failed record of its own (lane files), with its commit and the files', async () => {
  const project = setUp();
  const stub = runs(project, { 'T3 breaks': { file: 'a.test.js', fails: has('TASK-3') } });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles: stub.runFiles });
  assert.deepEqual(result.failed, ['TASK-3'], result.lines.join('\n'));
  const record = project.checks()['TASK-3'];
  assert.ok(record, 'TASK-3 has a record');
  assert.deepEqual([record.result, record.lane, record.exitCode, record.batch], ['failed', 'files', 1, ['TASK-1', 'TASK-2', 'TASK-3']]);
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.match(record.note, /a\.test\.js/);
});

test('a test that fails on main too, by the same name, is not counted against the batch: main moves, and the ledger and record say so', async () => {
  const project = setUp(['TASK-1', 'TASK-2']);
  const stub = runs(project, { 'main is red': { file: 'b.test.js', fails: always } });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles: stub.runFiles });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  assert.deepEqual([result.merged, result.mainAlsoFails, result.gates], [['TASK-1', 'TASK-2'], ['b.test.js > main is red'], 1]);
  assert.deepEqual(stub.calls.files, ['Merge TASK-2: branch task-2: b.test.js', 'main: b.test.js']);
  for (const ledger of [project.ledger(), project.guardLedger()]) {
    assert.deepEqual(ledger.map(({ result: r, mainAlsoFails, commit }) => [r, mainAlsoFails || null, commit]), [['fail', null, project.head()], ['pass', ['b.test.js > main is red'], project.head()]]);
  }
  const checks = project.checks();
  assert.deepEqual([checks['TASK-2'].result, checks['TASK-2'].mainAlsoFails, checks['TASK-1'].result], ['passed', ['b.test.js > main is red'], 'passed']);
  const line = result.lines.find((one) => one.startsWith('also fails on main: '));
  assert.equal(line, 'also fails on main: b.test.js > main is red (not counted against TASK-1, TASK-2)');
  // and the auto gate reads it for its feed line
  const read = resultOf(`merge: ${line}\nmerge: 1 gate run(s); merged: TASK-1, TASK-2; failing: none; left out: none\n`, 0);
  assert.deepEqual([read.outcome, read.mainAlsoFails], ['merged', ['b.test.js > main is red']]);
});

test('a branch that breaks a test which also fails on main under another name, or adds a failure beside one, is still blamed', async () => {
  const project = setUp(['TASK-1', 'TASK-2', 'TASK-3']);
  const stub = runs(project, { 'main is red': { file: 'b.test.js', fails: always }, 'T2 breaks': { file: 'b.test.js', fails: has('TASK-2') } });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles: stub.runFiles });
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-3'], ['TASK-2']], result.lines.join('\n'));
  // the prefix TASK-1 fails only in "main is red": it moves on the rule; TASK-3 goes again alone and moves the same way
  assert.deepEqual(result.mainAlsoFails, ['b.test.js > main is red']);
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2 TASK-3', 'TASK-1', 'TASK-3']);
  for (const entry of project.ledger().filter(({ result: r }) => r === 'pass')) assert.deepEqual(entry.mainAlsoFails, ['b.test.js > main is red']);
});

test('a failure only of the full gate, or one whose file is not known, falls back to the bisect by full gates', async () => {
  const project = setUp(['TASK-1', 'TASK-2', 'TASK-3']);
  // fails in the full gate, never when its file runs alone (order or load): the files runs say nothing new
  const stub = runs(project, { 'T2 in the full run only': { file: 'a.test.js', fails: has('TASK-2') } });
  const runFiles = async (given) => { await stub.runFiles(given); return { result: 'pass', names: [] }; };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles });
  assert.deepEqual([result.merged, result.failed], [['TASK-1', 'TASK-3'], ['TASK-2']], result.lines.join('\n'));
  // all three fail; the files pass alone: a second full gate on all three fails too; the files pass again: full bisect
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2 TASK-3', 'TASK-1 TASK-2 TASK-3', 'TASK-1', 'TASK-1 TASK-2', 'TASK-3']);
  assert.match(result.lines.join('\n'), /pass again when run alone: the bisect runs full gates/);
  assert.equal(project.ledger().some((entry) => entry.mainAlsoFails), false);

  const other = setUp(['TASK-1', 'TASK-2']);
  const unknown = runs(other, { 'T2 breaks': { file: 'gone.test.js', fails: has('TASK-2') } });
  const second = await mergeBatch({ config: other.config, pairs: other.pairs(), runGate: unknown.runGate, runFiles: unknown.runFiles });
  assert.deepEqual([second.merged, second.failed, unknown.calls.files], [['TASK-1'], ['TASK-2'], []], second.lines.join('\n'));
  assert.match(second.lines.join('\n'), /not all tests of known files: the bisect runs full gates/);
});

test('a flaky failure: the rerun passes, a second full gate passes, and only that pass moves main', async () => {
  const project = setUp(['TASK-1', 'TASK-2']);
  const stub = runs(project, { flaky: { file: 'a.test.js', fails: () => false } }, { flaky: { flaky: 1 } });
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate: stub.runGate, runFiles: stub.runFiles });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2', 'TASK-1 TASK-2']);
  assert.deepEqual(project.ledger().map(({ result: r, mainAlsoFails }) => [r, mainAlsoFails || null]), [['fail', null], ['pass', null]]);
});

test('with the remote gate, a move on the main-also-fails rule waits for the macOS lane here; a red one moves nothing', async () => {
  const project = setUp(['TASK-1']);
  const stub = runs(project, { 'main is red': { file: 'b.test.js', fails: always } });
  const config = { ...project.config, gate: { ...project.config.gate, remote: { ...project.config.gate.remote, macLane: 'npm run test:mac' } } };
  const runGate = async (given) => ({ result: await stub.runGate(given), record: { lane: 'remote', runner: 'r' } });
  const mac = [];
  const red = await mergeBatch({ config, pairs: project.pairs(), runGate, runFiles: stub.runFiles, runMac: async ({ dir }) => { mac.push(dir); return 'fail'; } });
  assert.equal(red.outcome, 'not-run', red.lines.join('\n'));
  assert.match(red.lines.join('\n'), /the macOS lane is fail there: nothing merged/);
  assert.deepEqual([project.head(), project.ledger().filter(({ result: r }) => r === 'pass').length, mac.length], [project.base, 0, 1]);
  const green = await mergeBatch({ config, pairs: project.pairs(), runGate, runFiles: stub.runFiles, runMac: async () => 'pass' });
  assert.equal(green.outcome, 'merged', green.lines.join('\n'));
  assert.deepEqual(project.ledger().at(-1).mainAlsoFails, ['b.test.js > main is red']);
});

test('with the remote gate, a test that fails only on the runner, on main too: the runner\'s own full gate on main shows it, and the batch moves', async () => {
  const project = setUp(['TASK-1', 'TASK-2']);
  const stub = runs(project, { 'restart (Linux)': { file: 'b.test.js', fails: always } });
  const config = { ...project.config, gate: { ...project.config.gate, remote: { ...project.config.gate.remote, macLane: 'npm run test:mac' } } };
  const runGate = async (given) => ({ result: await stub.runGate(given), record: { lane: 'remote', runner: 'r' } });
  const notHere = async (given) => { await stub.runFiles(given); return { result: 'pass', names: [] }; }; // this computer never sees it
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': { task: 'TASK-1', result: 'passed', commit: 'old' } }));
  const result = await mergeBatch({ config, pairs: project.pairs(), runGate, runFiles: notHere, runMac: async () => 'pass' });
  assert.equal(result.outcome, 'merged', result.lines.join('\n'));
  // the batch, then main itself (no second full gate: the rerun here says nothing of the runner)
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2', '']);
  assert.deepEqual(result.mainAlsoFails, ['b.test.js > restart (Linux)']);
  assert.equal(project.checks()['TASK-1'].commit, project.head(), 'TASK-1 has the record of the gate that moved main, not the one of main');
  assert.deepEqual(project.ledger().map(({ result: r, commit, mainAlsoFails }) => [r, commit === project.base ? 'main' : 'batch', mainAlsoFails || null]), [['fail', 'batch', null], ['fail', 'main', null], ['pass', 'batch', ['b.test.js > restart (Linux)']]]);
});

test('with the remote gate, a runner-only failure that main does not have is the batch\'s: bisect by full gates, nothing exempt', async () => {
  const project = setUp(['TASK-1', 'TASK-2']);
  const stub = runs(project, { 'T2 on Linux': { file: 'b.test.js', fails: has('TASK-2') } });
  const runGate = async (given) => ({ result: await stub.runGate(given), record: { lane: 'remote', runner: 'r' } });
  const notHere = async (given) => { await stub.runFiles(given); return { result: 'pass', names: [] }; };
  const result = await mergeBatch({ config: project.config, pairs: project.pairs(), runGate, runFiles: notHere, runMac: async () => 'pass' });
  assert.deepEqual([result.merged, result.failed, result.mainAlsoFails], [['TASK-1'], ['TASK-2'], []], result.lines.join('\n'));
  assert.deepEqual(stub.calls.gate, ['TASK-1 TASK-2', '', 'TASK-1']);
});

// TASK-676 (audit P4-F12)
test('a red files run whose output has no counts (it died half way) says nothing', async () => {
  const project = makeProject({ config: { language: 'en' }, files: { 'test/a.test.js': '' } });
  const config = loadConfig({ cwd: project.root, env: {} });
  const out = path.join(project.root, 'out.tap');
  fs.writeFileSync(out, TAP.split('\n').filter((line) => !/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line)).join('\n'));
  const run = await runFiles({ config: { ...config, gate: { ...config.gate, filesCommand: `cat ${JSON.stringify(out)}; exit 1 #` } }, dir: project.root, commit: 'b'.repeat(40), files: ['a.test.js'] });
  assert.deepEqual(run, { result: 'none', names: [] });
});
