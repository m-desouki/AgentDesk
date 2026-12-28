// The remote gate (lib/remote-gate.js): a runner's answer counts only when its signature, commit, tree, nonce, log and skips all
// check out here; with gate.remote off, `merge` never asks a runner. The runner here is a stub that signs with a key made for the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { git, makeProject } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { LEDGER, gateFor, runFullGate, mergeGuarded } = require('../plugin/monitor/lib/merge-guarded');
const remote = require('../plugin/monitor/lib/remote-gate');
const { summarize, resultOf } = require('../plugin/monitor/remote-gate/summarize');

const RUNNER = 'agentdesk-gate@gate.example.invalid';
const LOG = 'TAP version 13\nok 1 - a # SKIP no sandbox-exec here\nok 2 - b # SKIP\nok 3 - c\n# tests 3\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 2\n';

const makeKey = (folder, name) => {
  const file = path.join(folder, name);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', file]);
  return file;
};

// A project with a commit, gate.remote set, a runner key in allowed_signers, and a stranger's key.
const setUp = ({ remoteConfig = {} } = {}) => {
  const project = makeProject({ withGit: true, config: { gate: { remote: { host: 'gate.example.invalid', allowedSkips: ['no sandbox-exec here', 'b'], ...remoteConfig } } } });
  const keys = path.join(project.stateDir, 'remote-gate');
  fs.mkdirSync(keys, { recursive: true });
  const runnerKey = makeKey(keys, 'runner');
  const strangerKey = makeKey(keys, 'stranger');
  fs.writeFileSync(path.join(keys, 'allowed_signers'), `${RUNNER} namespaces="agentdesk-gate" ${fs.readFileSync(`${runnerKey}.pub`, 'utf8').split(' ').slice(0, 2).join(' ')}\n`);
  const config = loadConfig({ cwd: project.root, env: {} });
  const commit = git(project.root, 'rev-parse', 'HEAD');
  return { project, config, keys, runnerKey, strangerKey, commit, tree: git(project.root, 'rev-parse', 'HEAD^{tree}'), dir: project.root };
};

const sign = (key, text, namespace = 'agentdesk-gate') => {
  const folder = fs.mkdtempSync(path.join(path.dirname(key), 'sign-'));
  try {
    const file = path.join(folder, 'record.json');
    fs.writeFileSync(file, text);
    execFileSync('ssh-keygen', ['-Y', 'sign', '-q', '-f', key, '-n', namespace, file], { stdio: 'ignore' });
    return fs.readFileSync(`${file}.sig`, 'utf8');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

const recordFor = ({ commit, tree, nonce, log = LOG, ...over }) => ({
  v: 1, runner: RUNNER, commit, tree, nonce, result: 'pass', exitStatus: 0,
  counts: { tests: 3, pass: 1, fail: 0, cancelled: 0, skipped: 2, todo: 0 },
  skipped: [{ name: 'a', reason: 'no sandbox-exec here' }, { name: 'b', reason: '' }], failed: [],
  logSha256: crypto.createHash('sha256').update(log).digest('hex'), imageDigest: `sha256:${'a'.repeat(64)}`, ...over,
});

const replyOf = ({ key, record, log = LOG, recordText = `${JSON.stringify(record)}\n`, namespace }) => [
  'AGENTDESK-GATE-WAIT', 'AGENTDESK-GATE-RECORD', recordText.trimEnd(), 'AGENTDESK-GATE-SIGNATURE', sign(key, recordText, namespace).trimEnd(),
  'AGENTDESK-GATE-LOG', zlib.gzipSync(log).toString('base64').replace(/.{76}/g, '$&\n').trimEnd(), 'AGENTDESK-GATE-END', '',
].join('\n');

// A transport that answers like gate.sh; change(record, given) may alter what is signed.
const runnerStub = (setup, { change = (record) => record, key = setup.runnerKey, log = LOG, raw } = {}) => {
  const calls = [];
  const transport = async (given) => {
    calls.push(given);
    assert.ok(fs.statSync(given.bundle).size > 0, 'a bundle is sent');
    if (raw) return { status: 0, stdout: raw, stderr: '' };
    const record = change(recordFor({ commit: given.commit, tree: setup.tree, nonce: given.nonce, log }), given);
    return { status: 0, stdout: replyOf({ key, record, log }), stderr: '' };
  };
  return { calls, transport };
};

const quiet = { print: () => {}, random: () => 1 };
// the runner's records are signed and checked with ssh-keygen (OpenSSH 8.2 or newer); the gate image has it
const NO_KEYGEN = require('child_process').spawnSync('ssh-keygen', ['-Y', 'help'], { encoding: 'utf8' }).error ? 'no ssh-keygen here' : false;

test('a signed pass for this commit, tree and nonce counts, and its runner, nonce and digest go to the ledger line', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const runner = runnerStub(setup);
  const lines = [];
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: runner.transport });
  assert.equal(outcome.result, 'pass', lines.join('\n'));
  assert.equal(runner.calls.length, 1);
  assert.match(runner.calls[0].nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(outcome.record, { lane: 'remote', runner: RUNNER, nonce: runner.calls[0].nonce, imageDigest: `sha256:${'a'.repeat(64)}`, logSha256: crypto.createHash('sha256').update(LOG).digest('hex'), counts: { tests: 3, pass: 1, fail: 0, cancelled: 0, skipped: 2, todo: 0 } });
  const logs = fs.readdirSync(path.join(setup.config.stateDir, 'logs')).filter((name) => name.startsWith('remote-gate-'));
  assert.equal(fs.readFileSync(path.join(setup.config.stateDir, 'logs', logs[0]), 'utf8'), LOG, 'the log is kept');
  const second = runnerStub(setup);
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: second.transport });
  assert.notEqual(second.calls[0].nonce, runner.calls[0].nonce, 'a new nonce for each run');
});

test('a failing test on the runner is a normal fail', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const runner = runnerStub(setup, { change: (record) => ({ ...record, result: 'fail', exitStatus: 1, counts: { ...record.counts, fail: 2 }, failed: ['the key stands under the counts (ar)'] }) });
  assert.equal((await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runner.transport })).result, 'fail');
});

test('no result, and nothing for the ledger, when the commit, tree, nonce, runner, log or skips do not match', { skip: NO_KEYGEN }, async (t) => {
  const setup = setUp();
  const cases = {
    'an old answer (another nonce)': { change: (record) => ({ ...record, nonce: 'f'.repeat(32) }), why: /nonce is "f+", not/ },
    'another commit': { change: (record) => ({ ...record, commit: 'e'.repeat(40) }), why: /commit is "e+", not/ },
    'another tree': { change: (record) => ({ ...record, tree: 'd'.repeat(40) }), why: /tree is "d+"/ },
    'another runner name': { change: (record) => ({ ...record, runner: 'someone@else' }), why: /runner is "someone@else"/ },
    'a skip nobody allowed': { change: (record) => ({ ...record, skipped: [...record.skipped, { name: 'c', reason: 'it was slow' }], counts: { ...record.counts, skipped: 3 } }), why: /skips not in gate.remote.allowedSkips: "it was slow"/ },
    'more skips counted than named': { change: (record) => ({ ...record, counts: { ...record.counts, skipped: 5 } }), why: /5 skipped tests but 2 named/ },
    'a pass with a failed test': { change: (record) => ({ ...record, counts: { ...record.counts, fail: 1 } }), why: /a pass with 3 tests, 1 failed/ },
    'a log that is not the one signed': { change: (record) => ({ ...record, logSha256: '0'.repeat(64) }), why: /the log is not the one the record names/ },
    'no image digest': { change: (record) => ({ ...record, imageDigest: '' }), why: /no image digest/ },
  };
  for (const [name, { change, why }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const lines = [];
      const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: runnerStub(setup, { change }).transport });
      assert.deepEqual(outcome, { result: 'none', record: null });
      assert.match(lines.join('\n'), why);
    });
  }
});

test('the signature must be the runner\'s, over these very bytes, for the agentdesk-gate namespace', { skip: NO_KEYGEN }, async (t) => {
  const setup = setUp();
  const run = async (transport) => {
    const lines = [];
    const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport });
    return { outcome, text: lines.join('\n') };
  };
  await t.test('a key that is not in allowed_signers', async () => {
    const { outcome, text } = await run(runnerStub(setup, { key: setup.strangerKey }).transport);
    assert.equal(outcome.result, 'none');
    assert.match(text, /the signature is not one of agentdesk-gate@gate\.example\.invalid/);
  });
  await t.test('a record changed after it was signed', async () => {
    const transport = async (given) => {
      const record = recordFor({ commit: given.commit, tree: setup.tree, nonce: given.nonce, result: 'fail', counts: { tests: 3, pass: 0, fail: 1, cancelled: 0, skipped: 2, todo: 0 } });
      const signed = replyOf({ key: setup.runnerKey, record });
      return { status: 0, stdout: signed.replace('"result":"fail"', '"result":"pass"').replace('"fail":1', '"fail":0'), stderr: '' };
    };
    const { outcome, text } = await run(transport);
    assert.equal(outcome.result, 'none');
    assert.match(text, /the signature is not one of/);
  });
  await t.test('another namespace', async () => {
    const transport = async (given) => ({ status: 0, stdout: replyOf({ key: setup.runnerKey, namespace: 'file', record: recordFor({ commit: given.commit, tree: setup.tree, nonce: given.nonce }) }), stderr: '' });
    assert.equal((await run(transport)).outcome.result, 'none');
  });
  await t.test('an answer without a signed record, or the runner\'s own refusal', async () => {
    assert.match((await run(runnerStub(setup, { raw: 'pass\n' }).transport)).text, /the runner gave no signed record/);
    assert.match((await run(runnerStub(setup, { raw: 'AGENTDESK-GATE-ERROR the bundle does not hold x\n' }).transport)).text, /the runner refused: the bundle does not hold x/);
  });
  await t.test('no answer in time, or ssh cut', async () => {
    assert.match((await run(async () => ({ timedOut: true, stdout: '', stderr: '' }))).text, /no answer within gate.remote.timeoutSeconds \(3600\)/);
    assert.match((await run(async () => ({ signal: 'SIGTERM', stdout: '', stderr: '' }))).text, /ssh did not run to its end: SIGTERM/);
  });
});

test('after a pass the macOS lane runs here, and its fail fails the gate', { skip: NO_KEYGEN || (process.platform === 'win32' && 'the lane runs /bin/sh, which Windows has not') }, async () => {
  const setup = setUp({ remoteConfig: { macLane: 'npm run test:mac' } });
  const asked = [];
  const runMacLane = async (given) => { asked.push(given); return 'fail'; };
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runnerStub(setup).transport, runMacLane });
  assert.deepEqual(asked, [{ dir: setup.dir, command: 'npm run test:mac' }]);
  assert.equal(outcome.result, 'fail');
  assert.equal(outcome.record.macLane, 'fail');
  assert.equal((await remote.runMacLane({ dir: setup.dir, command: 'exit 0' })), 'pass');
  assert.equal((await remote.runMacLane({ dir: setup.dir, command: 'exit 3' })), 'fail');
});

test('a recheck here that differs stops trusting the runner, and the local result counts until the file is removed', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const local = [];
  const runLocalGate = async (given) => { local.push(given.commit); return 'fail'; };
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport: runnerStub(setup).transport, runLocalGate });
  assert.equal(outcome.result, 'fail');
  assert.deepEqual(local, [setup.commit]);
  const distrust = JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, remote.DISTRUST), 'utf8'));
  assert.deepEqual([distrust.remote, distrust.local, distrust.runner], ['pass', 'fail', RUNNER]);
  const runner = runnerStub(setup);
  const next = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runner.transport, runLocalGate: async () => 'pass' });
  assert.equal(runner.calls.length, 0, 'the runner is not asked');
  assert.deepEqual(next, { result: 'pass', record: { lane: 'local', remoteDistrusted: true } });
});

test('a recheck that agrees is noted, and recheckOneIn 0 never rechecks', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport: runnerStub(setup).transport, runLocalGate: async () => 'pass' });
  assert.deepEqual([outcome.result, outcome.record.recheck, fs.existsSync(path.join(setup.config.stateDir, remote.DISTRUST))], ['pass', 'pass', false]);
  const never = setUp({ remoteConfig: { recheckOneIn: 0 } });
  const asked = await remote.runRemoteGate({ config: never.config, task: 'TASK-1', dir: never.dir, commit: never.commit }, { ...quiet, random: () => 0, transport: runnerStub(never).transport, runLocalGate: async () => assert.fail('no recheck') });
  assert.equal(asked.record.recheck, undefined);
});

test('switched off by default: merge runs the local gate and never a runner; on, it records the runner\'s fields', { skip: NO_KEYGEN }, async () => {
  assert.equal(gateFor(loadConfig({ cwd: makeProject().root, env: {} })), runFullGate);
  const off = setUp();
  assert.equal(off.config.gate.remote.enabled, false);
  assert.equal(gateFor(off.config), runFullGate, 'host set, but not enabled');
  assert.equal(gateFor({ ...off.config, gate: { ...off.config.gate, remote: { ...off.config.gate.remote, enabled: 'true' } } }), runFullGate, 'only a real true');
  assert.notEqual(gateFor({ ...off.config, gate: { ...off.config.gate, remote: { ...off.config.gate.remote, enabled: true } } }), runFullGate);
  assert.throws(() => loadConfig({ cwd: makeProject({ config: { gate: { remote: { enabled: 'true', host: 'h' } } } }).root, env: {} }), /"gate\.remote\.enabled" must be true or false/);
  assert.throws(() => loadConfig({ cwd: makeProject({ config: { gate: { remote: { enabled: true } } } }).root, env: {} }), /"gate\.remote\.host" is needed/);
  assert.throws(() => loadConfig({ cwd: makeProject({ config: { gate: { remote: { host: 'a b' } } } }).root, env: {} }), /"gate\.remote\.host" must be a host name/);

  // the ledger line of a merge on a runner's pass carries its fields
  const project = makeProject({ withGit: true });
  const { root } = project;
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  git(root, 'checkout', '-q', '-b', 'work');
  fs.writeFileSync(path.join(root, 'w.txt'), 'w\n');
  git(root, 'add', 'w.txt');
  git(root, 'commit', '-q', '-m', 'w');
  git(root, 'checkout', '-q', 'main');
  const runGate = async () => ({ result: 'pass', record: { lane: 'remote', runner: RUNNER, nonce: 'n'.repeat(32) } });
  const merged = await mergeGuarded({ config: loadConfig({ cwd: root, env: {} }), task: 'TASK-3', branch: 'work', runGate });
  assert.equal(merged.outcome, 'merged');
  assert.match(merged.line, /passed the full gate on agentdesk-gate@gate\.example\.invalid/);
  const [line] = fs.readFileSync(path.join(project.stateDir, LEDGER), 'utf8').trim().split('\n').map((text) => JSON.parse(text));
  assert.deepEqual([line.result, line.lane, line.runner, line.commit], ['pass', 'remote', RUNNER, merged.commit]);
});

test('the run is on the page: running while it waits for the runner, then passed, failed or stopped in checks.json', { skip: NO_KEYGEN }, async () => {
  const { isLiveRemote } = require('../plugin/monitor/lib/gate-result');
  const setup = setUp();
  const checks = () => JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, 'checks.json'), 'utf8'));
  let during;
  const runner = runnerStub(setup, { change: (record) => { during = checks()['TASK-1']; return record; } });
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit, batch: ['TASK-0', 'TASK-1'] }, { ...quiet, transport: runner.transport });
  assert.deepEqual([during.result, during.lane, during.commit, during.owner, during.batch], ['running', 'remote', setup.commit, process.pid, ['TASK-0', 'TASK-1']]);
  assert.equal(isLiveRemote(during), true, 'live while this process waits');
  assert.equal(isLiveRemote({ ...during, owner: 999999999 }), false, 'not once its process is gone');
  const done = checks()['TASK-1'];
  assert.deepEqual([done.result, done.lane, done.commit, done.tree, done.runner, done.exitCode], ['passed', 'remote', setup.commit, setup.tree, RUNNER, 0]);
  assert.ok(fs.existsSync(done.log) && done.finishedAt && done.nonce === runner.calls[0].nonce);
  const runs = JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, 'gate-runs.json'), 'utf8'));
  assert.deepEqual([runs.remote.length, runs.remote[0].task, runs.remote[0].commit, runs.full], [1, 'TASK-1', setup.commit, undefined]);
  assert.equal(require('../plugin/monitor/lib/today').todaySummary({ gateRuns: runs }).gatesPassed, 1, 'counted in the passed gates of the day');
  const failing = runnerStub(setup, { change: (record) => ({ ...record, result: 'fail', counts: { ...record.counts, fail: 1 }, failed: ['x'] }) });
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-2', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: failing.transport });
  assert.deepEqual([checks()['TASK-2'].result, checks()['TASK-2'].failedTests], ['failed', ['x']]);
  assert.equal(require('../plugin/monitor/lib/today').todaySummary({ checks: { 'TASK-2': checks()['TASK-2'] } }).gatesFailed, 1, 'counted in the failed gates of the day');
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-3', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runnerStub(setup, { change: (record) => ({ ...record, nonce: 'f'.repeat(32) }) }).transport });
  assert.equal(checks()['TASK-3'].result, 'stopped', 'a refused answer is no fail');
  assert.match(checks()['TASK-3'].note, /remote gate refused: nonce is/);
});

test('a macOS lane that fails here while the recheck passes does not stop trusting the runner', { skip: NO_KEYGEN }, async () => {
  const setup = setUp({ remoteConfig: { macLane: 'npm run test:mac' } });
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport: runnerStub(setup).transport, runMacLane: async () => 'fail', runLocalGate: async () => 'pass' });
  assert.deepEqual([outcome.result, outcome.record.macLane, outcome.record.recheck], ['fail', 'fail', 'pass']);
  assert.equal(fs.existsSync(path.join(setup.config.stateDir, remote.DISTRUST)), false);
});

test('on needs a macOS lane', () => {
  assert.throws(() => loadConfig({ cwd: makeProject({ config: { gate: { remote: { enabled: true, host: 'h.example' } } } }).root, env: {} }), /"gate\.remote\.macLane" is needed when gate\.remote\.enabled is true/);
  assert.equal(loadConfig({ cwd: makeProject({ config: { gate: { remote: { enabled: true, host: 'h.example', macLane: 'npm run test:mac' } } } }).root, env: {} }).gate.remote.enabled, true);
});

test('the macOS lane fails on an entry that ran no test and on any skip', () => {
  const { tapProblems } = require('../scripts/test-mac');
  const tests = [['test/a.test.js', 'one'], ['test/b.test.js', 'two']];
  assert.deepEqual(tapProblems('ok 1 - one thing\nok 2 - two things\n', tests), []);
  assert.deepEqual(tapProblems('ok 1 - one thing\nok 2 - two things # SKIP no wall here\n', tests), ['test/b.test.js: no test named "two..." ran', 'skipped: two things (no wall here)']);
  assert.deepEqual(tapProblems('ok 1 - one thing\n    ok 1 - inner # SKIP\n', tests), ['test/b.test.js: no test named "two..." ran', 'skipped: inner']);
});

test('the runner\'s summary of a TAP log: counts from the last block, every skip with its reason, and when there is no result', () => {
  const text = `# pass 999\n${LOG.replace('ok 3 - c', 'not ok 3 - c \\# 2\n# Subtest: d\n    ok 1 - e # SKIP child reason')}`;
  const { counts, skipped, failed } = summarize(text);
  assert.deepEqual(counts, { tests: 3, pass: 1, fail: 0, cancelled: 0, skipped: 2 });
  assert.deepEqual(skipped, [{ name: 'a', reason: 'no sandbox-exec here' }, { name: 'b', reason: '' }, { name: 'e', reason: 'child reason' }]);
  assert.deepEqual(failed, ['c # 2']);
  assert.equal(resultOf({ status: 0, counts, text }), 'pass');
  assert.equal(resultOf({ status: 1, counts: { ...counts, fail: 1 }, text }), 'fail');
  assert.equal(resultOf({ status: 124, counts, text }), 'none', 'the time limit');
  assert.equal(resultOf({ status: 1, counts: {}, text: '' }), 'none', 'never reached its tests');
  assert.equal(resultOf({ status: 1, counts: { ...counts, cancelled: 4 }, text: `${text}test run: stopped after 1800s (AGENTDESK_TEST_TIMEOUT_S)\n` }), 'none');
});

test('the macOS lane names tests that are still there', () => {
  const { MAC_TESTS } = require('../scripts/test-mac');
  for (const [file, name] of MAC_TESTS) assert.ok(fs.readFileSync(path.join(__dirname, '..', file), 'utf8').includes(name), `${file}: ${name}`);
});

// TASK-574: the signature before the log is unpacked, a limit on what the log unpacks to, the server's key, and the server scripts' limits.
// A gzip bomb: gzip members of 1 MB of zeros, one after the other, each about 1 KB: a small answer that unpacks to `megabytes` MB.
const gzipBomb = (megabytes) => { const member = zlib.gzipSync(Buffer.alloc(1024 * 1024)); return Buffer.concat(Array.from({ length: megabytes }, () => member)); };
// Counts the gunzips of lib/remote-gate.js (it calls zlib.gunzipSync through the module) and passes the limit they ask for to `run`.
const watchGunzip = (t, run = (real, bytes, options) => real(bytes, options)) => {
  const real = zlib.gunzipSync;
  const calls = [];
  zlib.gunzipSync = (bytes, options) => { calls.push(options); return run(real, bytes, options); };
  t.after(() => { zlib.gunzipSync = real; });
  return calls;
};
const replyWithPackedLog = ({ key, record, packed }) => [
  'AGENTDESK-GATE-RECORD', JSON.stringify(record), 'AGENTDESK-GATE-SIGNATURE', sign(key, `${JSON.stringify(record)}\n`).trimEnd(),
  'AGENTDESK-GATE-LOG', packed.toString('base64').replace(/.{76}/g, '$&\n').trimEnd(), 'AGENTDESK-GATE-END', '',
].join('\n');

test('a log that unpacks past the limit is refused, and the limit is 256 MB', (t) => {
  assert.equal(remote.MAX_LOG, 256 * 1024 * 1024);
  const bomb = gzipBomb(8);
  assert.ok(bomb.length < 64 * 1024, `a small input (${bomb.length} bytes)`);
  assert.throws(() => remote.readLog(bomb, 4 * 1024 * 1024), (error) => error instanceof remote.RemoteGateError && /unpacks to more than 4 MB/.test(error.message));
  assert.equal(remote.readLog(bomb, 16 * 1024 * 1024).length, 8 * 1024 * 1024, 'under the limit it is read whole');
  assert.throws(() => remote.readLog(Buffer.from('not gzip')), /the log of the run could not be read/);
  const calls = watchGunzip(t);
  remote.readLog(zlib.gzipSync(LOG));
  assert.deepEqual(calls, [{ maxOutputLength: remote.MAX_LOG }]);
});

test('a gzip bomb in a signed answer is refused at the limit, and the answer counts for nothing', { skip: NO_KEYGEN }, async (t) => {
  const setup = setUp();
  // the real limit is 256 MB: the test unpacks at most 4 MB of it, and the refusal still names the real limit
  const calls = watchGunzip(t, (real, bytes, options) => real(bytes, { ...options, maxOutputLength: Math.min(options.maxOutputLength, 4 * 1024 * 1024) }));
  const transport = async (given) => ({ status: 0, stderr: '', stdout: replyWithPackedLog({ key: setup.runnerKey, record: recordFor({ commit: given.commit, tree: setup.tree, nonce: given.nonce }), packed: gzipBomb(300) }) });
  const lines = [];
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport });
  assert.deepEqual(outcome, { result: 'none', record: null });
  assert.match(lines.join('\n'), /the log of the run unpacks to more than 256 MB/);
  assert.deepEqual(calls.map((options) => options.maxOutputLength), [remote.MAX_LOG]);
  assert.equal(fs.existsSync(path.join(setup.config.stateDir, 'logs')), false, 'no log is kept');
});

test('an answer that is not signed by the runner is never unpacked', { skip: NO_KEYGEN }, async (t) => {
  const setup = setUp();
  const calls = watchGunzip(t);
  for (const [key, packed] of [[setup.strangerKey, gzipBomb(300)], [setup.strangerKey, Buffer.from('not gzip at all')]]) {
    const transport = async (given) => ({ status: 0, stderr: '', stdout: replyWithPackedLog({ key, record: recordFor({ commit: given.commit, tree: setup.tree, nonce: given.nonce }), packed }) });
    const lines = [];
    const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport });
    assert.equal(outcome.result, 'none');
    assert.match(lines.join('\n'), /the signature is not one of/);
  }
  assert.equal(calls.length, 0, 'gunzip was not called');
  assert.equal('log' in remote.parseReply(replyWithPackedLog({ key: setup.runnerKey, record: { v: 1 }, packed: Buffer.from('x') })), false, 'parsing does not unpack');
});

test('both ssh calls take only a server key already in known_hosts, and an unknown key says what to do', { skip: process.platform === 'win32' && 'its stand-in for ssh runs by /bin/sh, which Windows has not' }, async (t) => {
  const settings = { identity: '/keys/id', user: 'agentdesk-gate', host: 'gate.example.invalid', timeoutSeconds: 30 };
  const options = remote.sshOptions(settings);
  for (const option of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'IdentitiesOnly=yes']) assert.ok(options.includes(option), option);
  assert.equal(options[options.indexOf('StrictHostKeyChecking=yes') - 1], '-o');
  // the transport, with an ssh that prints the arguments it got
  const bin = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-fake-ssh-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\ncat >/dev/null\nfor a in "$@"; do printf "%s\\n" "$a"; done\n', { mode: 0o755 });
  const bundle = path.join(bin, 'b');
  fs.writeFileSync(bundle, 'x');
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  const reply = await remote.sshTransport({ settings, commit: 'c'.repeat(40), nonce: 'n'.repeat(32), bundle });
  const args = reply.stdout.trim().split('\n');
  assert.deepEqual(args.slice(0, options.length), options);
  assert.deepEqual(args.slice(-2), [`${settings.user}@${settings.host}`, `run ${'c'.repeat(40)} ${'n'.repeat(32)}`]);
  // `remote-gate info` builds its call from the same options
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'remote-gate.js'), 'utf8');
  assert.equal(source.match(/runProcess\('ssh'/g).length, 2);
  assert.equal(source.match(/runProcess\('ssh', \[\s*\.\.\.sshOptions\(settings\)/g).length, 2);
  // ssh's words for an unknown or changed key
  for (const said of ['Host key verification failed.', 'No ED25519 host key is known for gate.example.invalid and you have requested strict checking.', '@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @']) {
    assert.match(remote.hostKeyAdvice(said, settings), /not in your known_hosts, or it changed.*ssh-keygen -lf .*ssh -i \/keys\/id agentdesk-gate@gate\.example\.invalid info once in a terminal.*UserKnownHostsFile \/dev\/null/, said);
  }
  assert.equal(remote.hostKeyAdvice('Connection refused', settings), '');
});

test('a gate stopped by an unknown server key tells the owner what to do', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const lines = [];
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: async () => ({ status: 255, stdout: '', stderr: 'Host key verification failed.\n' }) });
  assert.deepEqual(outcome, { result: 'none', record: null });
  assert.match(lines.join('\n'), /remote gate: refused: the key of the server gate\.example\.invalid is not in your known_hosts/);
});

test('the server scripts: the run log and the unpacked commit have limits, and root writes no symbolic link in the gate user\'s home', () => {
  const folder = path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate');
  for (const script of ['gate.sh', 'setup-server.sh']) execFileSync('bash', ['-n', path.join(folder, script)]);
  const gate = fs.readFileSync(path.join(folder, 'gate.sh'), 'utf8');
  assert.match(gate, /^MAX_LOG=\$\(\(256 \* 1024 \* 1024\)\)$/m);
  assert.match(gate, /\| \(\n\s+head -c \$\(\(MAX_LOG \+ 1\)\) >"\$run\/log"/, 'the run\'s output goes through head -c');
  assert.match(gate, /fail "log too large: the run wrote more than \$MAX_LOG bytes"/);
  const sum = gate.indexOf('git ls-tree -r -l "$commit"');
  const checkout = gate.indexOf('checkout -q -B main "$commit"');
  assert.ok(sum > 0 && sum < checkout, 'what the checkout would write is summed before it');
  assert.ok(gate.indexOf('du -sb --exclude=.git "$run/src"') > checkout, 'and measured after it');
  const attributes = gate.indexOf("printf '* -text -ident -filter -working-tree-encoding\\n' >.git/info/attributes");
  assert.ok(attributes > 0 && attributes < sum, 'the commit\'s own attributes are overridden before the sum and the checkout');
  assert.match(gate, /^MAX_ENTRIES=200000 /m);
  const entries = gate.indexOf('entries=$(git ls-tree -r "$commit" | wc -l)');
  assert.ok(entries > 0 && entries < checkout && gate.includes('[ "$entries" -le "$MAX_ENTRIES" ] || fail'), 'the number of files is capped before the checkout');
  const setupText = fs.readFileSync(path.join(folder, 'setup-server.sh'), 'utf8');
  // each root write in /home/agentdesk-gate comes after a refuse_link of its path
  const before = (check, write) => { const at = setupText.indexOf(write); assert.ok(at > 0 && setupText.lastIndexOf(check, at) >= 0 && setupText.lastIndexOf(check, at) < at, `${check} before ${write}`); };
  before('refuse_link "/home/$U"\n', 'chmod 700 "/home/$U"');
  before('refuse_link "/home/$U" "/home/$U/.ssh"', 'install -d -o root -g root -m 755 "/home/$U/.ssh"');
  before('refuse_link "/home/$U/.ssh" "/home/$U/.ssh/authorized_keys"', '> "/home/$U/.ssh/authorized_keys"');
  assert.match(setupText, /chown -h root:root "\/home\/\$U\/\.ssh\/authorized_keys"/);
  assert.doesNotMatch(setupText, /^chmod 600 /m, 'the signing key\'s mode is set by its own user');
  assert.match(setupText, /as_user chmod 600 "\/home\/\$U\/\.gate\/runner_signing_key"/);
  const dockerfile = fs.readFileSync(path.join(folder, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /npm install -g --ignore-scripts backlog\.md@/);
  const froms = dockerfile.match(/^FROM .*$/gm);
  assert.ok(froms.length > 0 && froms.every((line) => /^FROM \S+@sha256:[0-9a-f]{64}$/.test(line)), 'every base image is pinned by digest');
  assert.match(dockerfile, /^ARG CHROME_SHA256=[0-9a-f]{64}$/m);
  const zipCheck = dockerfile.indexOf('echo "${CHROME_SHA256}  /tmp/chrome.zip" | sha256sum -c -');
  assert.ok(zipCheck > dockerfile.indexOf('curl -fsSL -o /tmp/chrome.zip') && zipCheck < dockerfile.indexOf('unzip -q /tmp/chrome.zip'), 'the Chrome zip is checked between the download and the unpacking');
  assert.match(dockerfile, /^RUN set -eux;/m, 'a failed check stops the build');
});

test('start warns when git does not ignore the state folder, which holds the remote gate\'s key', () => {
  const { stateNotIgnored } = require('../plugin/monitor/lib/state-ignored');
  const project = makeProject({ withGit: true });
  const config = loadConfig({ cwd: project.root, env: {} });
  assert.equal(stateNotIgnored(config), '', '.monitor/ is in .gitignore');
  fs.writeFileSync(path.join(project.root, '.gitignore'), 'node_modules/\n');
  assert.match(stateNotIgnored(config), /^warning: git does not ignore the state folder \.monitor[\\/]state: .*remote gate's key and allowed_signers \(\.monitor[\\/]state[\\/]remote-gate\)\. Add \.monitor\/ to \.gitignore$/);
  assert.equal(stateNotIgnored({ ...config, stateDir: path.join(path.dirname(project.root), 'elsewhere') }), '', 'outside the repository');
  const plain = makeProject();
  assert.equal(stateNotIgnored({ repo: plain.root, stateDir: plain.stateDir }), '', 'no repository: git cannot tell');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'control.js'), 'utf8'), /const notIgnored = stateNotIgnored\(config\);\n\s+if \(notIgnored\) console\.error\(notIgnored\);/);
});

test('gate.sh\'s info/attributes line makes a checkout as big as its blobs, whatever the commit\'s own .gitattributes say', () => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'gate.sh'), 'utf8');
  const line = /^mkdir -p \.git\/info && (printf .*>\.git\/info\/attributes) \|\|/m.exec(gate)[1];
  const project = makeProject({ withGit: true });
  const ids = Array.from({ length: 2000 }, () => '$Id$').join('\n');
  fs.writeFileSync(path.join(project.root, '.gitattributes'), '* ident eol=crlf\n');
  fs.writeFileSync(path.join(project.root, 'ids.txt'), `${ids}\n`);
  git(project.root, 'add', '-A');
  git(project.root, 'commit', '-q', '-m', 'ids');
  const commit = git(project.root, 'rev-parse', 'HEAD');
  const rows = git(project.root, 'ls-tree', '-r', '-l', commit).split('\n').map((row) => row.split(/\s+/));
  const blobs = rows.reduce((sum, row) => sum + Number(row[3]), 0);
  const checkoutSize = (withLine) => {
    const dir = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-attr-')), 'src');
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['fetch', '-q', '--no-tags', project.root, `+${commit}:refs/remotes/bundle/head`], { cwd: dir });
    if (withLine) execFileSync('bash', ['-c', `mkdir -p .git/info && ${line}`], { cwd: dir });
    execFileSync('git', ['-c', 'advice.detachedHead=false', 'checkout', '-q', '-B', 'main', commit], { cwd: dir });
    const size = rows.reduce((sum, row) => sum + fs.statSync(path.join(dir, row.slice(4).join(' '))).size, 0);
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    return size;
  };
  assert.ok(checkoutSize(false) > blobs * 5, 'without it, ident and crlf make the checkout many times its blobs');
  assert.equal(checkoutSize(true), blobs, 'with it, byte for byte');
});

test('while the macOS lane and the recheck run here the record says so; while the runner runs it does not', { skip: NO_KEYGEN }, async () => {
  const setup = setUp({ remoteConfig: { macLane: 'true', recheckOneIn: 2 } });
  const runner = runnerStub(setup);
  const seen = [];
  const here = () => { const check = JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, 'checks.json'), 'utf8'))['TASK-1']; seen.push([check.result, check.lane, check.here === true]); return 'pass'; };
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { print: () => {}, random: () => 0, transport: (given) => { here(); return runner.transport(given); }, runMacLane: async () => here(), runLocalGate: async () => here() });
  assert.deepEqual(seen, [['running', 'remote', false], ['running', 'remote', true], ['running', 'remote', true]]);
});
