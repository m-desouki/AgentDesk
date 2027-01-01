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
  const logs = fs.readdirSync(path.join(setup.config.stateDir, 'logs')).filter((name) => name.startsWith('remote-gate-') && name.endsWith('.tap'));
  assert.equal(fs.readFileSync(path.join(setup.config.stateDir, 'logs', logs[0]), 'utf8'), LOG, 'the log is kept');
  const second = runnerStub(setup);
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: second.transport });
  assert.notEqual(second.calls[0].nonce, runner.calls[0].nonce, 'a new nonce for each run');
});

// TASK-644 (A4-14): the remote gate wrote checks.json[TASK-n] without the id lock a local gate holds
test('the remote gate holds the id lock while it runs, lets it go for a local recheck, and waits for a gate that holds it', { skip: NO_KEYGEN }, async () => {
  const gateLock = require('../plugin/monitor/lib/gate-lock');
  const setup = setUp({ remoteConfig: { recheckOneIn: 1 } });
  const dir = path.join(setup.config.stateDir, 'locks');
  const holder = () => { try { return JSON.parse(fs.readFileSync(gateLock.lockFile('id-TASK-1', dir), 'utf8')); } catch { return null; } };
  const seen = {};
  const runner = runnerStub(setup);
  const transport = (given) => { seen.remote = holder(); return runner.transport(given); };
  const runLocalGate = async () => { seen.local = holder(); return 'pass'; };
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport, runLocalGate });
  assert.equal(outcome.result, 'pass');
  assert.equal(seen.remote && seen.remote.pid, process.pid, 'held while the runner works');
  assert.equal(seen.local, null, 'free for the local gate of the recheck');
  assert.equal(holder(), null, 'let go at the end');
  // a live gate holds the id: no run, and its record is left alone
  assert.ok(gateLock.acquire('id-TASK-1', { dir, pid: process.ppid, info: { task: 'TASK-1' } }).ok);
  fs.writeFileSync(path.join(setup.config.stateDir, 'checks.json'), JSON.stringify({ 'TASK-1': { task: 'TASK-1', result: 'running', lane: 'fast' } }));
  const lines = [];
  const busy = runnerStub(setup);
  const refused = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: busy.transport, lockWaitMs: 0 });
  assert.deepEqual(refused, { result: 'none', record: null });
  assert.equal(busy.calls.length, 0);
  assert.match(lines.join('\n'), /not run: another gate is still running for the same id TASK-1/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, 'checks.json'), 'utf8'))['TASK-1'].lane, 'fast');
  gateLock.release('id-TASK-1', { dir, pid: process.ppid });
});

// TASK-644 review: the distrust file is read once; a file that appears or goes between two reads used to send a run holding the id lock
// into the local gate (which waits for that very lock), or a run with no lock down the remote path
test('the distrust file is read once per run, whatever happens to it meanwhile', { skip: NO_KEYGEN }, async () => {
  const { DISTRUST } = remote;
  const setup = setUp();
  const file = path.join(setup.config.stateDir, DISTRUST);
  const once = (seen) => {
    const real = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = function patched(target, ...rest) {
      if (target === file) { reads += 1; if (reads > 1) throw new Error('read twice'); if (!seen) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return '{"why":"a test"}'; }
      return real.call(this, target, ...rest);
    };
    return () => { fs.readFileSync = real; return reads; };
  };
  fs.mkdirSync(setup.config.stateDir, { recursive: true });
  fs.writeFileSync(file, '{"why":"a test"}');
  const calls = [];
  const runner = runnerStub(setup);
  const deps = { ...quiet, lockWaitMs: 0, transport: (given) => { calls.push('remote'); return runner.transport(given); }, runLocalGate: async () => { calls.push('local'); return 'pass'; } };
  let restore = once(false); // not there at the first look: the remote path, with the lock
  const remoteRun = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, deps);
  assert.equal(restore(), 1);
  assert.deepEqual([remoteRun.result, calls], ['pass', ['remote']]);
  calls.length = 0;
  restore = once(true); // there at the first look: the local gate, with no lock held by this run
  const localRun = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, deps);
  assert.equal(restore(), 1);
  assert.deepEqual([localRun.result, localRun.record.remoteDistrusted, calls], ['pass', true, ['local']]);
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
  assert.deepEqual(asked.map(({ dir, command, timeoutSeconds, mainRepo }) => ({ dir, command, timeoutSeconds, mainRepo })), [{ dir: setup.dir, command: 'npm run test:mac', timeoutSeconds: setup.config.gate.timeoutSeconds, mainRepo: setup.config.repo }]);
  assert.equal(outcome.result, 'fail');
  assert.equal(outcome.record.macLane, 'fail');
  assert.equal((await remote.runMacLane({ dir: setup.dir, command: 'exit 0' })), 'pass');
  assert.equal((await remote.runMacLane({ dir: setup.dir, command: 'exit 3' })), 'fail');
});

// TASK-644 (A4-6): a hanging test kept `merge` alive for ever, and a test a shell started lived on after a stop
test('the macOS lane has the gate\'s time limit and ends its whole process group; it gets node_modules or does not run', { skip: process.platform === 'win32' && 'the lane runs /bin/sh, which Windows has not' }, async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(require('os').tmpdir()), 'agentdesk-maclane-'));
  const said = [];
  const print = (line) => said.push(line);
  const pidFile = path.join(dir, 'pid');
  const started = Date.now();
  assert.equal(await remote.runMacLane({ dir, command: `sleep 60 & echo $! > ${pidFile}; wait`, timeoutSeconds: 1, print }), 'fail');
  assert.ok(Date.now() - started < 20000, 'stopped at the limit');
  assert.match(said.join('\n'), /macOS lane stopped: ran longer than 1s/);
  const orphan = Number(fs.readFileSync(pidFile, 'utf8'));
  const gone = () => { try { process.kill(orphan, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
  for (const until = Date.now() + 5000; !gone() && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(gone(), 'the test the shell started is gone too');
  // a project with dependencies: the main checkout's node_modules is linked, and with none to link the lane does not run
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { x: '1' } }));
  const main = fs.mkdtempSync(path.join(fs.realpathSync(require('os').tmpdir()), 'agentdesk-maclane-main-'));
  assert.equal(await remote.runMacLane({ dir, command: 'exit 0', mainRepo: main, print }), 'none');
  fs.mkdirSync(path.join(main, 'node_modules'));
  assert.equal(await remote.runMacLane({ dir, command: 'test -d node_modules', mainRepo: main, print }), 'pass');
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

// decision-356: twice the runner was distrusted for a fault of this computer (a cleanup race, Chrome slow to start)
test('a recheck that fails here where the runner passed: its failing files run once more, and only a red or unsure rerun distrusts the runner', { skip: NO_KEYGEN }, async () => {
  for (const [rerun, distrusted, result] of [['pass', false, 'pass'], ['fail', true, 'fail'], ['none', true, 'fail']]) {
    const setup = setUp();
    const asked = [];
    const rerunLocalFailures = async (given) => { asked.push(given.commit); return rerun; };
    const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport: runnerStub(setup).transport, runLocalGate: async () => 'fail', rerunLocalFailures });
    assert.deepEqual(asked, [setup.commit], rerun);
    assert.deepEqual([outcome.result, outcome.record.recheck, outcome.record.recheckRerun, fs.existsSync(path.join(setup.config.stateDir, remote.DISTRUST))], [result, 'fail', rerun, distrusted], rerun);
    if (distrusted) assert.match(JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, remote.DISTRUST), 'utf8')).why, new RegExp(`its failing files run again: ${rerun}`));
  }
});

// TASK-670: the project's gate counter (lib/gate-tally.js) counts a rechecked gate once, with the result it ends with; the recheck's own
// verify.js is told not to count (noTally -> AGENTDESK_GATE_NO_TALLY).
test('the gate counter counts a rechecked remote gate once: pass and pass, a fail here that passes when rerun, a recheck that differs', { skip: NO_KEYGEN }, async () => {
  const { readGateTally } = require('../plugin/monitor/lib/gate-tally');
  const cases = [
    { local: 'pass', rerun: undefined, tally: [1, 0] },
    { local: 'fail', rerun: 'pass', tally: [1, 0] }, // decision-356: green, one passed gate, no failed one
    { local: 'fail', rerun: 'fail', tally: [0, 1] }, // differs: the local result counts, once
  ];
  for (const { local, rerun, tally } of cases) {
    const setup = setUp();
    const given = [];
    const runLocalGate = async (run) => { given.push(run.noTally); return local; };
    await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, random: () => 0, transport: runnerStub(setup).transport, runLocalGate, rerunLocalFailures: async () => rerun });
    assert.deepEqual(given, [true], 'the recheck counts nothing of its own');
    const counted = readGateTally(setup.config.stateDir);
    assert.deepEqual([counted.passed, counted.failed], tally, `${local} ${rerun}`);
  }
  const plain = setUp({ remoteConfig: { recheckOneIn: 0 } });
  await remote.runRemoteGate({ config: plain.config, task: 'TASK-1', dir: plain.dir, commit: plain.commit }, { ...quiet, transport: runnerStub(plain).transport });
  const once = readGateTally(plain.config.stateDir);
  assert.deepEqual([once.passed, once.failed], [1, 0], 'no recheck: the runner\'s pass, once');
});

test('the gate counter: a plain remote fail, a fail rechecked as fail, and a recheck after which the id lock is not got back count once', { skip: NO_KEYGEN }, async () => {
  const { readGateTally } = require('../plugin/monitor/lib/gate-tally');
  const counts = (setup) => { const tally = readGateTally(setup.config.stateDir); return [tally.passed, tally.failed]; };
  const failing = (setup) => runnerStub(setup, { change: (record) => ({ ...record, result: 'fail', counts: { ...record.counts, fail: 1 }, failed: ['x'] }) }).transport;
  const plain = setUp({ remoteConfig: { recheckOneIn: 0 } });
  assert.equal((await remote.runRemoteGate({ config: plain.config, task: 'TASK-1', dir: plain.dir, commit: plain.commit }, { ...quiet, transport: failing(plain) })).result, 'fail');
  assert.deepEqual(counts(plain), [0, 1], 'a plain remote fail');
  const both = setUp();
  assert.equal((await remote.runRemoteGate({ config: both.config, task: 'TASK-1', dir: both.dir, commit: both.commit }, { ...quiet, random: () => 0, transport: failing(both), runLocalGate: async () => 'fail' })).result, 'fail');
  assert.deepEqual(counts(both), [0, 1], 'fail on the runner, fail here: one failed gate');
  const gateLock = require('../plugin/monitor/lib/gate-lock');
  const taken = setUp();
  const dir = path.join(taken.config.stateDir, 'locks');
  const runLocalGate = async () => { assert.ok(gateLock.acquire('id-TASK-1', { dir, pid: process.ppid, info: { task: 'TASK-1' } }).ok); return 'pass'; };
  const lines = [];
  const outcome = await remote.runRemoteGate({ config: taken.config, task: 'TASK-1', dir: taken.dir, commit: taken.commit }, { ...quiet, print: (line) => lines.push(line), random: () => 0, transport: runnerStub(taken).transport, runLocalGate, lockWaitMs: 0 });
  gateLock.release('id-TASK-1', { dir, pid: process.ppid });
  assert.match(lines.join('\n'), /left to the gate that holds the id now/);
  assert.equal(outcome.result, 'pass');
  assert.deepEqual(counts(taken), [1, 0], 'the id lock taken meanwhile: still counted, once');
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
  assert.match(gate, /\| \(\n\s+head -c \$\(\(SHARD_LOG \+ 1\)\) >"\$run\/logs\/shard-\$i\.log"/, 'each shard\'s output goes through head -c');
  assert.match(gate, /^SHARD_LOG=\$\(\(\(MAX_LOG - 65536\) \/ SHARDS\)\) /m, 'the shards share the cap');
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
  // TASK-644 (A6-5): the Mac key is written in a root folder, never under the gate user's home, and sshd reads it from there
  assert.doesNotMatch(setupText, /\/home\/\$U\/\.ssh/, 'root writes nothing in the gate user\'s .ssh');
  assert.match(setupText, /^KEYS=\/etc\/ssh\/agentdesk-gate$/m);
  assert.match(setupText, /> "\$KEYS\/authorized_keys\.new"\nchmod 644 "\$KEYS\/authorized_keys\.new" && mv -f "\$KEYS\/authorized_keys\.new" "\$KEYS\/authorized_keys"/);
  assert.match(setupText, /printf 'Match User %s\\n    AuthorizedKeysFile %s\/authorized_keys\\n' "\$U" "\$KEYS"/);
  assert.ok(setupText.indexOf('sshd -t ||') > setupText.indexOf('mv -f "$DROPIN.new" "$DROPIN"') && setupText.indexOf('systemctl reload ssh') > setupText.indexOf('sshd -T -C'), 'checked by sshd before the reload');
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
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'control.js'), 'utf8'), /const notIgnored = stateNotIgnored\(config\);\n\s+if \(notIgnored\) \{ if \(isFirstWarning\(config\.stateDir\)\) console\.error\(notIgnored\); \}\n\s+else forgetWarning\(config\.stateDir\);/);
});

// TASK-644 (A4-7): the keepalive's `sleep 60` kept the ssh answer open and the runner lock (fd 9) held after the run
test('gate.sh\'s keepalive: stopping it closes its output at once, and its sleep gets neither the output nor fd 9', { skip: process.platform === 'win32' }, () => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'gate.sh'), 'utf8');
  const block = /^main_pid=\$\$\n[\s\S]*?^stop_keepalive\(\) \{.*\}$/m.exec(gate)[0];
  assert.match(block, /sleep "\$1" >\/dev\/null 2>&1 <\/dev\/null &/);
  assert.match(block, /done \) 9>&- &/, 'the runner lock is not passed to the keepalive');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-keepalive-'));
  const file = path.join(dir, 'keepalive.sh');
  // a line after 3 s, a stop at 4 s: a sleep that kept the output would hold `cat` open until 6 s
  fs.writeFileSync(file, `${block}\nstart_keepalive 3\nsleep 4\nstop_keepalive\necho stopped\n`);
  const started = Date.now();
  const out = execFileSync('bash', ['-c', `bash "${file}" | cat`], { encoding: 'utf8', timeout: 20000 });
  const took = Date.now() - started;
  assert.equal(out, 'AGENTDESK-GATE-WAIT\nstopped\n');
  assert.ok(took < 5500, `the output closed when the keepalive stopped (${took} ms)`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('gate.sh: a stop while it waits for the runner lock ends at once, and the waiter for the lock with it', { skip: process.platform === 'win32' }, () => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'gate.sh'), 'utf8');
  const block = /^main_pid=\$\$\n[\s\S]*?^locking=\n(?=# the test containers)|^main_pid=\$\$\n[\s\S]*?^flock -w 3600 9 .*$/m.exec(gate)[0];
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-lockwait-'));
  const file = path.join(dir, 'lockwait.sh');
  // a flock that waits 6 s stands in; the stop comes after 1 s
  fs.writeFileSync(file, `flock() { exec sleep 6; }\nfail() { exit 1; }\n${block}\n`);
  const started = Date.now();
  execFileSync('bash', ['-c', `{ bash "${file}" & p=$!; sleep 1; kill -TERM $p; wait $p; true; } | cat`], { encoding: 'utf8', timeout: 20000 });
  const took = Date.now() - started;
  assert.ok(took < 4000, `the stop did not wait for the lock (${took} ms)`);
  fs.rmSync(dir, { recursive: true, force: true });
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

// TASK-651: the runner runs the suite in shards side by side; the signed record (v2) covers every one of them.
const shardedSetUp = () => {
  const setup = setUp();
  fs.mkdirSync(path.join(setup.dir, 'test'), { recursive: true });
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(path.join(setup.dir, 'test', `${name}.test.js`), `// ${name}\n`);
  fs.writeFileSync(path.join(setup.dir, 'test', 'helpers.js'), '// not a test file\n');
  git(setup.dir, 'add', 'test');
  git(setup.dir, 'commit', '-q', '-m', 'test files');
  return { ...setup, commit: git(setup.dir, 'rev-parse', 'HEAD'), tree: git(setup.dir, 'rev-parse', 'HEAD^{tree}') };
};
const shard = (index, of, files, over = {}) => ({ shard: index, of, result: 'pass', exitStatus: 0, counts: { tests: files?.length ?? 0, pass: files?.length ?? 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 }, durationMs: 1000, suiteFiles: 3, files, ...over });
const sharded = (record, shards) => ({ ...record, v: 2, shards, counts: { tests: 3, pass: 1, fail: 0, cancelled: 0, skipped: 2, todo: 0 } });
const TWO = () => [shard(1, 2, ['test/a.test.js', 'test/c.test.js'], { counts: { tests: 2, pass: 0, fail: 0, cancelled: 0, skipped: 2, todo: 0 } }), shard(2, 2, ['test/b.test.js'], { counts: { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 } })];

test('a signed pass of every shard, whose files are the commit\'s test files each once, counts; the ledger line says how many shards', { skip: NO_KEYGEN }, async () => {
  const setup = shardedSetUp();
  assert.deepEqual(remote.commitTestFiles(setup.dir), ['test/a.test.js', 'test/b.test.js', 'test/c.test.js']);
  const lines = [];
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: runnerStub(setup, { change: (record) => sharded(record, TWO()) }).transport });
  assert.equal(outcome.result, 'pass', lines.join('\n'));
  assert.equal(outcome.record.shards, 2);
  assert.match(lines.join('\n'), /remote gate: 2 shards: 1: pass 2 tests 1s, 2: pass 1 tests 1s/);
  const one = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runnerStub(setup, { change: (record) => sharded(record, [shard(1, 1, null, { counts: record.counts })]) }).transport });
  assert.equal(one.result, 'pass', 'one whole run that names no files is checked as a whole run');
  const failed = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, transport: runnerStub(setup, { change: (record) => { const shards = TWO(); shards[1] = { ...shards[1], result: 'fail', counts: { ...shards[1].counts, pass: 0, fail: 1 } }; return { ...sharded(record, shards), result: 'fail', counts: { tests: 3, pass: 0, fail: 1, cancelled: 0, skipped: 2, todo: 0 } }; } }).transport });
  assert.equal(failed.result, 'fail', 'a failed shard is a normal fail');
});

test('no result when a shard is missing, named twice, did not pass, counts otherwise, or the shards do not run every test file once', { skip: NO_KEYGEN }, async (t) => {
  const setup = shardedSetUp();
  const counts = (tests, pass, skipped = 0) => ({ tests, pass, fail: 0, cancelled: 0, skipped, todo: 0 });
  const cases = {
    'a shard missing (2 of 3 there)': { shards: () => TWO().map((one) => ({ ...one, of: 3 })), why: /shard 1 of 2 is named "1\/3"/ },
    'the same shard twice': { shards: () => [TWO()[0], { ...TWO()[1], shard: 1 }], why: /shard 2 of 2 is named "1\/2"/ },
    'a shard with no result in a pass (killed)': { shards: () => [TWO()[0], { ...TWO()[1], result: 'none', exitStatus: null }], why: /a pass with shard 2 \(none, 1 tests\)/ },
    'counts that do not add up': { shards: () => [TWO()[0], { ...TWO()[1], counts: counts(4, 4) }], why: /do not add up to the record's \(tests, pass\)/ },
    'a test file no shard ran': { shards: () => [{ ...TWO()[0], files: ['test/a.test.js'] }, TWO()[1]], why: /test files of the commit that no shard ran: test\/c\.test\.js/ },
    'a file in two shards': { shards: () => [TWO()[0], { ...TWO()[1], files: ['test/b.test.js', 'test/c.test.js'] }], why: /files in more than one shard: test\/c\.test\.js/ },
    'a file that is no test file of the commit': { shards: () => [TWO()[0], { ...TWO()[1], files: ['test/b.test.js', 'test/helpers.js'] }], why: /files that are no test file of the commit: test\/helpers\.js/ },
    'a shard that lists no files': { shards: () => [TWO()[0], { ...TWO()[1], files: null }], why: /a shard does not list the files it ran/ },
    'a passed shard with fewer tests than files': { shards: () => [{ ...TWO()[0], counts: counts(1, 0, 1) }, { ...TWO()[1], counts: counts(2, 1, 1) }], why: /fewer tests than files in shard 1 \(1 tests, 2 files\)/ },
    'no shards in a v2 record': { shards: () => [], why: /a v2 record with no shards/ },
  };
  for (const [name, { shards, why }] of Object.entries(cases)) {
    await t.test(name, async () => {
      const lines = [];
      const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: runnerStub(setup, { change: (record) => sharded(record, shards()) }).transport });
      assert.deepEqual(outcome, { result: 'none', record: null });
      assert.match(lines.join('\n'), why);
    });
  }
});

// The runner's side: summarize.js over a folder of shard logs, as gate.sh leaves it.
const shardLog = (index, total, files, { tests = files.length, fail = 0 } = {}) => [
  '> agentdesk@1.8.2 test', `test shard ${index}/${total}: ${files.length} of 3 files: ${files.join(' ')}`, 'TAP version 13',
  ...Array.from({ length: tests }, (_, at) => (at < fail ? `not ok ${at + 1} - t${index}.${at}` : `ok ${at + 1} - t${index}.${at}`)),
  `# tests ${tests}`, `# pass ${tests - fail}`, `# fail ${fail}`, '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 2500.5', '',
].join('\n');
const summarizeFolder = (t, shards, extra = []) => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-shards-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  shards.forEach(({ log, status, state, mem }, at) => {
    if (log !== undefined) fs.writeFileSync(path.join(dir, `shard-${at + 1}.log`), log);
    if (status !== undefined) fs.writeFileSync(path.join(dir, `shard-${at + 1}.status`), `${status}\n`);
    if (state !== undefined) fs.writeFileSync(path.join(dir, `shard-${at + 1}.state`), state);
    if (mem !== undefined) fs.writeFileSync(path.join(dir, `shard-${at + 1}.mem`), mem);
  });
  fs.writeFileSync(path.join(dir, 'all.log'), 'the whole log\n');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'summarize.js'), dir, 'c'.repeat(40), 'd'.repeat(40), 'e'.repeat(32), RUNNER, `sha256:${'a'.repeat(64)}`, String(shards.length), 'start', 'end', '6', '1', ...extra], { encoding: 'utf8' });
  return JSON.parse(out);
};

test('the runner passes a sharded run only when every shard passed and their files are the suite\'s, each once; a killed shard is no result', (t) => {
  const passed = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js'], { tests: 3 }), status: 0 }]);
  assert.equal(passed.v, 2);
  assert.equal(passed.result, 'pass');
  assert.deepEqual(passed.counts, { tests: 5, pass: 5, fail: 0, cancelled: 0, skipped: 0, todo: 0 }, 'the counts of all shards');
  assert.deepEqual(passed.shards.map(({ shard, of, result, files, durationMs, suiteFiles }) => [shard, of, result, files, durationMs, suiteFiles]), [[1, 2, 'pass', ['test/a.test.js', 'test/c.test.js'], 2501, 3], [2, 2, 'pass', ['test/b.test.js'], 2501, 3]]);
  assert.equal(passed.logSha256, crypto.createHash('sha256').update('the whole log\n').digest('hex'), 'the hash is of the run\'s one log');
  const failed = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js'], { fail: 1 }), status: 1 }, { log: shardLog(2, 2, ['test/b.test.js']), status: 0 }]);
  assert.deepEqual([failed.result, failed.failed, failed.exitStatus], ['fail', ['t1.0'], 1]);
  const killed = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js']).slice(0, 80) }]);
  assert.deepEqual([killed.result, killed.shards[1].result, killed.shards[1].exitStatus, killed.exitStatus], ['none', 'none', null, -1], 'no status file: no result, never a pass');
  const timedOut = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js']), status: 124 }]);
  assert.equal(timedOut.result, 'none');
  const missingFile = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js']), status: 0 }]);
  assert.deepEqual([missingFile.result, missingFile.problem], ['none', 'the shards ran 2 of 3 files']);
  const twice = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/b.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js']), status: 0 }]);
  assert.deepEqual([twice.result, twice.problem], ['none', 'a file ran in more than one shard']);
  const unnamed = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, { log: shardLog(1, 2, ['test/b.test.js']), status: 0 }]);
  assert.deepEqual([unnamed.result, unnamed.shards[1].result, unnamed.shards[1].files], ['none', 'none', null], 'a shard that names another part is no pass');
  const whole = summarizeFolder(t, [{ log: LOG, status: 0 }]);
  assert.deepEqual([whole.v, whole.result, whole.exitStatus, whole.shards, whole.counts.tests], [1, 'pass', 0, undefined, 3], 'one shard is the run as before shards: a version 1 record');
  const wholeKilled = summarizeFolder(t, [{ log: LOG }]);
  assert.deepEqual([wholeKilled.v, wholeKilled.result, wholeKilled.exitStatus], [1, 'none', 1], 'no status file: exit status 1, no result');
  const missingShard = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, {}]);
  assert.equal(missingShard.result, 'none', 'a shard with no log and no status');
  const short = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js'], { tests: 1 }), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js']), status: 0 }]);
  assert.deepEqual([short.result, short.shards[0].result], ['none', 'none'], 'node counts each file it ran as a test at least: fewer tests than files is no pass');
  const empty = summarizeFolder(t, [{ log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0 }, { log: shardLog(2, 2, ['test/b.test.js'], { tests: 0 }), status: 0 }]);
  assert.deepEqual([empty.result, empty.shards[1].result], ['none', 'none'], 'a shard that ran no test is no pass');
});

test('gate.sh: shards are off until root\'s tuning file turns them on; then one container per shard, a log cap each, and memory that fits the server', { skip: process.platform === 'win32' }, (t) => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'gate.sh'), 'utf8');
  assert.match(gate, /^SHARDS=1$/m, 'off by default: one container and a version 1 record, which every Mac reads');
  assert.match(gate, /shard_env=\(\)\n\s+\[ "\$SHARDS" -eq 1 \] \|\| shard_env=\(-e "AGENTDESK_TEST_SHARD=\$i\/\$SHARDS"\)/, 'one shard gets no AGENTDESK_TEST_SHARD');
  assert.match(gate, /--name "\$name-\$i"/);
  assert.match(gate, /echo \$\? >"\$run\/logs\/shard-\$i\.status"\n[\s\S]{0,400}?\n\s+\) 9>&- \| \(/, 'a shard job does not hold the runner lock');
  assert.match(gate, /cat >\/dev\/null\n\s+\) 9>&- &\n\s+pids\+=\(\$!\)/);
  assert.match(gate, /^wait "\$\{pids\[@\]\}"$/m, 'every shard is waited for');
  assert.match(gate, /^cleanup\(\) \{ stop_keepalive; remove_containers; rm -rf "\$run"; \}$/m, 'a stop removes the containers, which ends each shard job');
  assert.doesNotMatch(gate, /kill "\$\{pids/, 'no pid of a job is signalled: $! is its log reader, and a reaped pid may be another process by then');
  assert.match(gate, /fail "log too large: shard \$i\/\$SHARDS wrote more than \$SHARD_LOG bytes"/);
  assert.match(gate, /if \[ "\$SHARDS" -eq 1 \]; then cat "\$run\/logs\/shard-1\.log"; break; fi/, 'one shard: its log as it is');
  assert.match(gate, /gzip -c "\$run\/logs\/all\.log"/);
  assert.match(gate, /"memTotal":"%sg"/, 'info says the server\'s memory');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-tuning-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const block = gate.slice(gate.indexOf('if [ -f "$LIB/tuning" ]'), gate.indexOf('\nsettle\n') + '\nsettle\n'.length);
  const tune = (text, memory = 16) => {
    if (text === null) fs.rmSync(path.join(dir, 'tuning'), { force: true }); else fs.writeFileSync(path.join(dir, 'tuning'), text);
    const script = `LIB='${dir}'; CORES=6; SHARDS=1; CONCURRENCY=; MEMORY=; MEM_TOTAL_G=${memory}\nfail() { printf 'AGENTDESK-GATE-ERROR %s\\n' "$*"; exit 3; }\n${block}\necho "$SHARDS $CONCURRENCY $MEMORY"`;
    return require('child_process').spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  };
  assert.equal(tune(null).stdout, '1 6 8g\n', 'no file: as before shards, one file per core, 8g');
  assert.equal(tune('shards=1\n').stdout, '1 6 8g\n');
  assert.equal(tune('shards=6\n').stdout, '6 1 2g\n', 'three quarters of 16g, split in 6');
  assert.equal(tune('shards=2\n', 64).stdout, '2 1 24g\n');
  assert.equal(tune('shards=2\n', 4).stdout, '2 1 1g\n', 'three quarters of what the server has, never more (TASK-666)');
  // TASK-666: one container may use three quarters of the server's memory, at most 8g, and 8g when the server's memory is unknown
  assert.equal(tune(null, 8).stdout, '1 6 6g\n', 'three quarters of an 8g server');
  assert.equal(tune(null, 4).stdout, '1 6 3g\n');
  assert.equal(tune(null, 1).stdout, '1 6 1g\n', 'never less than 1g');
  assert.equal(tune(null, 64).stdout, '1 6 8g\n', 'never more than 8g');
  assert.equal(tune(null, 0).stdout, '1 6 8g\n', 'unknown: 8g as before');
  assert.equal(tune('memory=5g\n', 8).stdout, '1 6 5g\n', 'root\'s tuning file still sets it');
  assert.equal(tune('# eight parts, two files each\nshards=8\nconcurrency=2\nmemory=1g').stdout, '8 2 1g\n', 'the last line needs no newline');
  const tooBig = tune('shards=6\nmemory=3g\n');
  assert.equal(tooBig.status, 3);
  assert.match(tooBig.stdout, /6 shards x 3g is more than the server's 16g/);
  assert.match(tune('shards=2\n', 0).stdout, /the server's memory cannot be read/);
  for (const bad of ['shards=0\n', 'shards=33\n', 'concurrency=x\n', 'memory=4G\n', 'cpus=12\n', 'shards=8; rm -rf /\n']) {
    const run = tune(bad);
    assert.equal(run.status, 3, bad);
    assert.match(run.stdout, /^AGENTDESK-GATE-ERROR .*tuning/, bad);
  }
  // a commit whose npm test cannot be cut runs whole; the files are read from the commit, never through a link in the checkout
  const fallback = gate.slice(gate.indexOf('committed() {'), gate.indexOf('\nfi\n', gate.indexOf('if [ "$SHARDS" -gt 1 ] && ! {')) + 4);
  const checkout = (files, links = {}) => {
    const src = fs.mkdtempSync(path.join(dir, 'src-'));
    execFileSync('git', ['init', '-q', src]);
    for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true }); fs.writeFileSync(path.join(src, name), text); }
    for (const [name, target] of Object.entries(links)) { fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true }); fs.symlinkSync(target, path.join(src, name)); }
    execFileSync('git', ['-C', src, 'add', '-A']);
    execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c']);
    const commit = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const script = `set -uo pipefail; cd '${src}'; commit=${commit}; CORES=6; SHARDS=6; CONCURRENCY=1; MEMORY=2g; MEM_TOTAL_G=16\nfail() { echo "FAIL $*"; exit 3; }\nsettle() { CONCURRENCY=\${CONCURRENCY:-$CORES}; MEMORY=\${MEMORY:-8g}; }\n${fallback}\necho "$SHARDS $CONCURRENCY $MEMORY"`;
    return require('child_process').spawnSync('bash', ['-c', script], { encoding: 'utf8' }).stdout;
  };
  const ours = { 'package.json': '{ "scripts": { "test": "node scripts/test.js" } }', 'scripts/test.js': '// AGENTDESK_TEST_SHARD=<i>/<n>\n' };
  assert.equal(checkout(ours), '6 1 2g\n', 'a commit that can be cut keeps its shards');
  assert.equal(checkout({ ...ours, 'scripts/test.js': '// an old one\n' }), '1 6 8g\n', 'an old commit runs whole');
  fs.writeFileSync(path.join(dir, 'marker.js'), '// AGENTDESK_TEST_SHARD\n');
  assert.equal(checkout({ 'package.json': ours['package.json'], 'elsewhere/AGENTDESK_TEST_SHARD.js': '// AGENTDESK_TEST_SHARD\n' }, { 'scripts/test.js': path.join(dir, 'marker.js') }), '1 6 8g\n', 'a link is no file of the commit: never followed, a whole run');
  assert.equal(checkout({ 'scripts/test.js': ours['scripts/test.js'] }, { 'package.json': '/dev/zero' }), '1 6 8g\n', 'a package.json that is a link to /dev/zero is never read');
  assert.equal(checkout({ 'package.json': '{ "scripts": { "test": "jest" } }' }), '1 6 8g\n', 'another project runs whole');
});

// TASK-666: the ssh connection to the runner dropped partway through a run (closed by remote host, ssh status 255, no record)
const DROP = { status: 255, stdout: 'AGENTDESK-GATE-WAIT\nAGENTDESK-GATE-WAIT\nAGENTDESK-GATE-WAIT\n', stderr: 'Connection to gate.example.invalid closed by remote host.\nclient_loop: send disconnect: Broken pipe\n' };
const dropsThen = (setup, then, drops = 1) => {
  const runner = runnerStub(setup);
  const calls = [];
  const transport = async (given) => { calls.push(given); return calls.length <= drops ? DROP : (then || runner.transport)(given); };
  return { calls, transport };
};
const dropLogs = (setup) => fs.readdirSync(path.join(setup.config.stateDir, 'logs')).filter((name) => name.endsWith('.drop.log'));

test('a dropped connection is tried once more with a fresh nonce, and what ssh said is kept in the logs folder', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const lines = [];
  const runner = dropsThen(setup);
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, retryWaitMs: 0, print: (line) => lines.push(line), transport: runner.transport });
  assert.equal(outcome.result, 'pass');
  assert.equal(runner.calls.length, 2);
  assert.notEqual(runner.calls[0].nonce, runner.calls[1].nonce, 'a fresh nonce for the second try');
  assert.equal(outcome.record.nonce, runner.calls[1].nonce);
  const text = lines.join('\n');
  assert.match(text, /^remote gate: the connection dropped after \d+s; trying once more$/m);
  const logs = dropLogs(setup);
  assert.deepEqual(logs, [`remote-gate-${setup.commit.slice(0, 12)}-${runner.calls[0].nonce.slice(0, 8)}.drop.log`]);
  const kept = fs.readFileSync(path.join(setup.config.stateDir, 'logs', logs[0]), 'utf8');
  assert.match(kept, /ssh exit status: 255/);
  assert.match(kept, /keepalive lines .*: 3$/m, 'how many minutes the server was alive');
  assert.match(kept, /closed by remote host\.\nclient_loop: send disconnect: Broken pipe/);
  const checks = JSON.parse(fs.readFileSync(path.join(setup.config.stateDir, 'checks.json'), 'utf8'));
  assert.equal(checks['TASK-1'].retriedAfterDrop, true, 'the page can tell the gate was retried');
});

test('only one retry, and never one for a signed answer, a runner error, a login, a timeout, a stop or an unknown host key', { skip: NO_KEYGEN }, async (t) => {
  const run = async (transport, setup = setUp()) => {
    const lines = [];
    const calls = [];
    const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, retryWaitMs: 0, print: (line) => lines.push(line), transport: async (given) => { calls.push(given); return transport(given, calls.length); } });
    return { outcome, calls, text: lines.join('\n'), setup };
  };
  await t.test('two drops: no result, two tries, both kept', async () => {
    const { outcome, calls, text, setup } = await run(async () => DROP);
    assert.equal(outcome.result, 'none');
    assert.equal(calls.length, 2);
    assert.equal(text.match(/trying once more/g).length, 1);
    assert.match(text, /refused: .*the second try, after a dropped connection/);
    assert.equal(dropLogs(setup).length, 2);
  });
  await t.test('a signed none, even with status 255', async () => {
    const setup = setUp();
    const runner = runnerStub(setup, { change: (record) => ({ ...record, result: 'none', exitStatus: 137 }) });
    const { outcome, calls, text } = await run(async (given) => ({ ...(await runner.transport(given)), status: 255 }), setup);
    assert.equal(outcome.result, 'none');
    assert.equal(calls.length, 1);
    assert.doesNotMatch(text, /trying once more/);
  });
  await t.test('a signed fail', async () => {
    const setup = setUp();
    const runner = runnerStub(setup, { change: (record) => ({ ...record, result: 'fail', counts: { ...record.counts, fail: 1 } }) });
    const { outcome, calls } = await run(runner.transport, setup);
    assert.equal(outcome.result, 'fail');
    assert.equal(calls.length, 1);
  });
  const once = [
    ['a runner error', { status: 255, stdout: 'AGENTDESK-GATE-ERROR another gate held the runner for an hour\n', stderr: '' }],
    ['a half-sent record', { status: 255, stdout: 'AGENTDESK-GATE-WAIT\nAGENTDESK-GATE-RECORD\n{"v":1', stderr: 'Broken pipe\n' }],
    ['a Cloudflare Access login', { status: 255, stdout: '', stderr: 'A browser window should have opened at the following URL:\n\nIf the browser failed to open, please visit the URL above directly in your browser.\n' }],
    ['a timeout', { ...DROP, timedOut: true }],
    ['a signal', { ...DROP, status: null, signal: 'SIGTERM' }],
    ['an unknown host key', { status: 255, stdout: '', stderr: 'Host key verification failed.\n' }],
    ['a refused key', { status: 255, stdout: '', stderr: 'agentdesk-gate@gate.example.invalid: Permission denied (publickey).\n' }],
    ['the first line of a Cloudflare Access login', { status: 255, stdout: '', stderr: 'A browser window should have opened at the following URL:\n\nhttps://example.invalid/cdn-cgi/access/cli\n' }],
    ['another exit status', { ...DROP, status: 1 }],
  ];
  for (const [name, reply] of once) {
    await t.test(name, async () => {
      const { outcome, calls, text } = await run(async () => reply);
      assert.equal(outcome.result, 'none');
      assert.equal(calls.length, 1, name);
      assert.doesNotMatch(text, /trying once more/);
    });
  }
});

test('a signed record says how the run ended: exit status, out of memory and peak memory are printed, and the record is kept by the log', { skip: NO_KEYGEN }, async () => {
  const setup = setUp();
  const lines = [];
  const runner = runnerStub(setup, { change: (record) => ({ ...record, result: 'none', exitStatus: 137, oomKilled: true, oomKills: 2, peakMemory: 8 * 1024 ** 3, memory: '8g' }) });
  const outcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => lines.push(line), transport: runner.transport });
  assert.equal(outcome.result, 'none');
  assert.match(lines.join('\n'), /^remote gate: the runner says: exit status 137; out of memory \(the kernel killed 2 processes of the tests\); peak memory 8\.0 GB of 8g$/m);
  const logs = path.join(setup.config.stateDir, 'logs');
  const saved = fs.readdirSync(logs).find((name) => name.endsWith('.record.json'));
  assert.equal(saved, `remote-gate-${setup.commit.slice(0, 12)}-${runner.calls[0].nonce.slice(0, 8)}.record.json`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(logs, saved), 'utf8')).oomKilled, true);
  // a pass with no memory trouble prints no such line, and a record of an older runner has none of the fields
  const quietLines = [];
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => quietLines.push(line), transport: runnerStub(setup).transport });
  assert.doesNotMatch(quietLines.join('\n'), /the runner says/);
  const old = [];
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => old.push(line), transport: runnerStub(setup, { change: (record) => ({ ...record, result: 'none', exitStatus: 137 }) }).transport });
  assert.match(old.join('\n'), /^remote gate: the runner says: exit status 137$/m);
  // a sharded run's -1 (a part with no status file) is no exit status to show
  const unknown = [];
  await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => unknown.push(line), transport: runnerStub(setup, { change: (record) => ({ ...record, result: 'none', exitStatus: -1 }) }).transport });
  assert.doesNotMatch(unknown.join('\n'), /the runner says/);
  // the fields are only shown: strange values print nothing and refuse nothing
  const odd = [];
  const oddOutcome = await remote.runRemoteGate({ config: setup.config, task: 'TASK-1', dir: setup.dir, commit: setup.commit }, { ...quiet, print: (line) => odd.push(line), transport: runnerStub(setup, { change: (record) => ({ ...record, oomKilled: 'yes', peakMemory: -1, memory: '$(x)' }) }).transport });
  assert.equal(oddOutcome.result, 'pass');
  assert.doesNotMatch(odd.join('\n'), /the runner says/);
});

test('the runner\'s record names out of memory, the kernel\'s kills and the peak memory when gate.sh saw them, and nothing when it did not', (t) => {
  const whole = summarizeFolder(t, [{ log: LOG, status: 137, state: 'exited true 137\n', mem: '8589934592 2\n' }], ['8g']);
  assert.deepEqual([whole.v, whole.result, whole.exitStatus, whole.oomKilled, whole.oomKills, whole.peakMemory, whole.memory], [1, 'none', 137, true, 2, 8589934592, '8g']);
  const plain = summarizeFolder(t, [{ log: LOG, status: 0 }]);
  assert.deepEqual(['oomKilled', 'oomKills', 'peakMemory', 'memory'].filter((name) => name in plain), [], 'an older gate.sh: the record as before');
  const garbage = summarizeFolder(t, [{ log: LOG, status: 0, state: 'x'.repeat(5000), mem: 'lots\n' }], ['8G; rm']);
  assert.deepEqual(['oomKilled', 'oomKills', 'peakMemory', 'memory'].filter((name) => name in garbage), []);
  const parts = summarizeFolder(t, [
    { log: shardLog(1, 2, ['test/a.test.js', 'test/c.test.js']), status: 0, state: 'exited false 0\n', mem: '1000 0\n' },
    { log: shardLog(2, 2, ['test/b.test.js']).slice(0, 80), status: 137, state: 'exited true 137\n', mem: '4000 1\n' },
  ], ['4g']);
  assert.deepEqual(parts.shards.map(({ oomKilled, oomKills, peakMemory }) => [oomKilled, oomKills, peakMemory]), [[false, 0, 1000], [true, 1, 4000]]);
  assert.deepEqual([parts.result, parts.oomKilled, parts.oomKills, parts.peakMemory, parts.memory], ['none', true, 1, 4000, '4g'], 'the record: any part out of memory, the kills added up, the largest peak');
});

test('gate.sh: tests die before the tunnel (--oom-score-adj 1000), and each container is read (out of memory, exit status, peak memory) before it is removed', { skip: process.platform === 'win32' }, (t) => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate', 'gate.sh'), 'utf8');
  const testRun = /timeout -k 30 "\$TIMEOUT_S" docker run [^\n]*\\\n[^\n]*\\\n[^\n]*\n/.exec(gate)[0];
  assert.match(testRun, /--oom-score-adj 1000/);
  assert.match(testRun, /--network none/, 'still no network');
  assert.match(testRun, / -e AGENTDESK_TEST_TIMEOUT_S=0 /, 'no limit of scripts/test.js inside: TIMEOUT_S is the only one');
  assert.match(testRun, /"\$\{shard_env\[@\]\}" -v "\$run\/src:\/src:ro" "\$IMAGE"/, 'the shard\'s variable and the mount stay separate arguments');
  assert.doesNotMatch(testRun, /--rm\b/, 'kept until it has been read');
  const status = gate.indexOf('echo $? >"$run/logs/shard-$i.status"');
  const inspect = gate.indexOf(`docker inspect -f '{{.State.Status}} {{.State.OOMKilled}} {{.State.ExitCode}}' "$name-$i" >"$run/logs/shard-$i.state"`);
  assert.ok(status > 0 && inspect > status, 'read after it ended');
  assert.ok(gate.indexOf('\nremove_containers\n', inspect) > inspect, 'and removed after every shard ended');
  assert.match(gate, /docker ps -aq --filter 'name=\^agentdesk-gate-' \| xargs -r docker rm -f/, 'containers a killed run left behind go, under the lock');
  assert.ok(gate.indexOf("docker ps -aq --filter 'name=^agentdesk-gate-'") > gate.indexOf('flock -w 3600 9'), 'only while this run holds the lock');
  assert.match(gate, /watch_memory "\$name-\$i" "\$run\/logs\/shard-\$i\.mem" <\/dev\/null >\/dev\/null 2>&1 &/, 'the watcher never holds the log pipe');
  assert.match(gate, /"\$SHARDS" "\$started" "\$finished" "\$CPUS" "\$CONCURRENCY" "\$MEMORY"/, 'summarize.js gets the memory limit');
  // the watcher, against a fake docker, /proc and cgroup tree: the last peak and oom_kill count it read stay in the file
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'proc', '4242'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'proc', '4242', 'cgroup'), '0::/user.slice/docker-abc.scope\n');
  const cg = path.join(dir, 'cg', 'user.slice', 'docker-abc.scope');
  fs.mkdirSync(cg, { recursive: true });
  fs.writeFileSync(path.join(cg, 'memory.peak'), '123456\n');
  fs.writeFileSync(path.join(cg, 'memory.events'), 'low 0\nhigh 0\nmax 4\noom 2\noom_kill 2\noom_group_kill 0\n');
  const block = /^watch_memory\(\) \{[\s\S]*?^\}$/m.exec(gate)[0];
  const out = path.join(dir, 'mem');
  // the cgroup goes away after the first read: the watcher stops by itself and keeps the last value
  const script = `PROC_FS='${dir}/proc'; CGROUP_FS='${dir}/cg'\ndocker() { echo 4242; }\nsleep() { rm -rf '${cg}'; }\n${block}\nwatch_memory c '${out}'\necho done`;
  const ran = require('child_process').spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 20000 });
  assert.equal(ran.stdout, 'done\n');
  assert.equal(fs.readFileSync(out, 'utf8'), '123456 2\n');
  const none = path.join(dir, 'none');
  const gone = require('child_process').spawnSync('bash', ['-c', `PROC_FS='${dir}/nothing'; CGROUP_FS='${dir}/cg'\ndocker() { echo 0; }\nsleep() { :; }\n${block}\nwatch_memory c '${none}'\necho done`], { encoding: 'utf8', timeout: 20000 });
  assert.equal(gone.stdout, 'done\n', 'a container that never ran: the watcher gives up');
  assert.equal(fs.existsSync(none), false);
});

test('a stop during the wait before a retry removes the bundle folder', { skip: NO_KEYGEN }, async (t) => {
  const mergeStop = require('../plugin/monitor/lib/merge-stop');
  const exits = [];
  mergeStop.setExit((code) => exits.push(code));
  t.after(() => mergeStop.setExit(null));
  const setup = setUp();
  const bundles = [];
  const leftAtStop = [];
  const transport = async (given) => {
    bundles.push(given.bundle);
    if (bundles.length === 1) setTimeout(() => { mergeStop.onSignal('SIGTERM'); leftAtStop.push(fs.existsSync(path.dirname(given.bundle))); }, 50); // during the wait, while no child runs
    return DROP;
  };
  // after the stop the process would have ended; here it goes on and finds its bundle gone
  await mergeStop.guard(() => remote.askRunner({ config: setup.config, dir: setup.dir, commit: setup.commit, transport, print: () => {}, retryWaitMs: 300 }).catch(() => null));
  assert.deepEqual(exits, [143], 'the stop ended the process');
  assert.deepEqual(leftAtStop, [false], 'the bundle folder went with the stop, before the process would have ended');
});

// TASK-676 (audit P4-F14, F15, F17, F18, F19, F26)
test('a test file with a non-ASCII name is a test file of the commit', () => {
  const project = makeProject({ withGit: true });
  fs.mkdirSync(path.join(project.root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(project.root, 'test', 'été.test.js'), '');
  git(project.root, 'add', '-A');
  git(project.root, 'commit', '-q', '-m', 't');
  assert.deepEqual(remote.commitTestFiles(project.root).map((file) => file.normalize('NFC')), ['test/été.test.js']);
});

test('a stop of `remote-gate check` outside an ssh call removes its worktree', async (t) => {
  const mergeStop = require('../plugin/monitor/lib/merge-stop');
  const exits = [];
  mergeStop.setExit((code) => exits.push(code));
  t.after(() => mergeStop.setExit(null));
  const setup = setUp();
  const parent = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-check-'));
  const left = [];
  await remote.checkCommit({ config: setup.config, commit: setup.commit, parent, ask: async () => { mergeStop.onSignal('SIGINT'); left.push(fs.existsSync(parent), git(setup.dir, 'worktree', 'list').split('\n').length); return {}; } });
  assert.deepEqual([exits, left], [[130], [false, 1]]);
});

test('a remote gate is live only while its very owner runs, not another process with its pid', () => {
  const { isLiveRemote } = require('../plugin/monitor/lib/gate-result');
  const record = { result: 'running', lane: 'remote', owner: process.pid, ownerStartC: 'Tue Dec 29 12:00:00 2026' };
  assert.equal(isLiveRemote(record, () => 'Tue Dec 29 12:00:00 2026'), true);
  assert.equal(isLiveRemote(record, () => 'Wed Dec 30 09:00:00 2026'), false);
  assert.equal(isLiveRemote(record, () => ''), true, 'a start that cannot be read counts as the same');
  assert.equal(isLiveRemote({ ...record, ownerStartC: undefined }, () => 'x'), true);
});

test('the server scripts: a too large log is said to the Mac, the keepalive runs while waiting for the lock, a setup waits out no gate', () => {
  const folder = path.join(__dirname, '..', 'plugin', 'monitor', 'remote-gate');
  const gate = fs.readFileSync(path.join(folder, 'gate.sh'), 'utf8');
  assert.ok(gate.indexOf('\nstart_keepalive 60\n') < gate.indexOf('flock -w 3600 9'), 'a line a minute while waiting for the lock');
  // the size check and the loop that writes all.log, run as they are: the error must come out on stdout
  const block = gate.slice(gate.indexOf('# checked on its own'), gate.indexOf('done >"$run/logs/all.log"') + 'done >"$run/logs/all.log"'.length);
  const run = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agentdesk-toolarge-'));
  fs.mkdirSync(path.join(run, 'logs'));
  fs.writeFileSync(path.join(run, 'logs', 'shard-1.log'), 'x'.repeat(20));
  const script = `run='${run}'; SHARDS=1; SHARD_LOG=10\nstat() { wc -c <"$3" | tr -d ' '; }\nfail() { printf 'AGENTDESK-GATE-ERROR %s\\n' "$*"; exit 3; }\n${block}`;
  const out = require('child_process').spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  fs.rmSync(run, { recursive: true, force: true });
  assert.match(out.stdout, /^AGENTDESK-GATE-ERROR log too large/);
  const setupText = fs.readFileSync(path.join(folder, 'setup-server.sh'), 'utf8');
  const locked = setupText.indexOf('flock -n 8 ||');
  assert.ok(locked > 0 && locked < setupText.indexOf('systemctl restart "user@') && locked < setupText.indexOf('systemctl --user restart docker.service'), 'the runner lock is taken before any restart');
});
