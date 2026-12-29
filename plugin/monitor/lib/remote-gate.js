'use strict';
// The remote gate (gate.remote in monitor.json, off by default): the full test suite of a merge commit runs on the owner's Linux server,
// and this computer stays the only writer of the gate ledger. Server side: plugin/monitor/remote-gate/ (setup-server.sh, gate.sh).
//   1. a git bundle of exactly the merge commit goes to the runner over ssh, with a fresh nonce: `run <commit> <nonce>`
//   2. the runner checks the commit out of the bundle, computes its tree, runs the suite in a fixed `docker run --network none`, and
//      answers with a record { commit, tree, nonce, result, counts, skipped, logSha256, runner, imageDigest, ... } signed with a key
//      of its own that never leaves the server (ssh-keygen -Y sign -n agentdesk-gate), and the log
//   3. here, before anything is written: the signature against gate.remote.allowedSigners for gate.remote.runner, the commit and tree
//      against the ones built here, the nonce against the one sent, the log against its hash, every skip against gate.remote.allowedSkips.
//      Any mismatch: no result ('none'), nothing recorded, nothing merged
//   4. on a pass, the short lane of what only a Mac can test (gate.remote.macLane) runs here on the same checkout
//   5. one gate in gate.remote.recheckOneIn (default 10) also runs the full gate here; a different result stops trusting the runner
//      (remote-gate-distrust.json in the state folder, removed by hand) and the local result counts
// -> what runGate gives lib/merge-guarded.js: { result: 'pass' | 'fail' | 'none', record: fields for the ledger line }.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, spawnSync, execFileSync } = require('child_process');

const NAMESPACE = 'agentdesk-gate';
const DISTRUST = 'remote-gate-distrust.json';
const MAX_REPLY = 64 * 1024 * 1024;
const MAX_LOG = 256 * 1024 * 1024; // the unpacked log of a run
const HEX = (n) => new RegExp(`^[0-9a-f]{${n}}$`);
const REPO_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX'];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_VARIABLES.includes(name)));
const git = (cwd, args) => execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

class RemoteGateError extends Error {}

// The framed answer of gate.sh -> { recordText, signature, packedLog (the gzip as sent: readLog unpacks it, only after the signature
// is checked) }. Throws RemoteGateError.
const parseReply = (text) => {
  const said = /^AGENTDESK-GATE-ERROR (.*)$/m.exec(text);
  if (said) throw new RemoteGateError(`the runner refused: ${said[1].slice(0, 300)}`);
  const framed = /^AGENTDESK-GATE-RECORD\n(\{.*\})\nAGENTDESK-GATE-SIGNATURE\n(-----BEGIN SSH SIGNATURE-----\n[A-Za-z0-9+/=\n]+?\n-----END SSH SIGNATURE-----)\nAGENTDESK-GATE-LOG\n([A-Za-z0-9+/=\n]*?)\n?AGENTDESK-GATE-END\n?$/m.exec(text);
  if (!framed) throw new RemoteGateError('the runner gave no signed record');
  return { recordText: `${framed[1]}\n`, signature: `${framed[2]}\n`, packedLog: Buffer.from(framed[3].replace(/\n/g, ''), 'base64') };
};

// The gzipped log of a run -> its bytes, never more than maxBytes: a few bytes that unpack to gigabytes stop at the limit. Throws RemoteGateError.
const readLog = (packedLog, maxBytes = MAX_LOG) => {
  try { return zlib.gunzipSync(packedLog, { maxOutputLength: maxBytes }); }
  catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) throw new RemoteGateError(`the log of the run unpacks to more than ${Math.round(maxBytes / 1048576)} MB`);
    throw new RemoteGateError('the log of the run could not be read');
  }
};

// ssh-keygen -Y verify: is recordText signed by `runner`, as allowedSigners names it, for this namespace?
const verifySignature = ({ recordText, signature, allowedSigners, runner, keygen = 'ssh-keygen' }) => {
  if (!fs.existsSync(allowedSigners)) throw new RemoteGateError(`there is no allowed-signers file at ${allowedSigners}`);
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-sig-'));
  try {
    const file = path.join(folder, 'record.sig');
    fs.writeFileSync(file, signature, { mode: 0o600 });
    const checked = spawnSync(keygen, ['-Y', 'verify', '-f', allowedSigners, '-I', runner, '-n', NAMESPACE, '-s', file], { input: recordText, encoding: 'utf8', timeout: 30000 });
    if (checked.status !== 0) throw new RemoteGateError(`the signature is not one of ${runner} in ${allowedSigners}: ${String(checked.stderr || checked.stdout || checked.error?.message || '').trim().slice(0, 200)}`);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

const skipAllowed = (allowedSkips) => ({ name, reason }) => allowedSkips.some((allowed) => (reason ? allowed === reason : allowed === name));

// What is wrong with a signed record for the commit, tree and nonce of this run: [] when nothing.
const recordProblems = ({ record, commit, tree, nonce, runner, log, allowedSkips }) => {
  const problems = [];
  const differs = (field, want) => { if (record[field] !== want) problems.push(`${field} is ${JSON.stringify(record[field])}, not ${want}`); };
  if (record.v !== 1) problems.push(`unknown record version ${JSON.stringify(record.v)}`);
  differs('commit', commit);
  differs('tree', tree);
  differs('nonce', nonce);
  differs('runner', runner);
  if (!['pass', 'fail', 'none'].includes(record.result)) problems.push(`unknown result ${JSON.stringify(record.result)}`);
  if (record.logSha256 !== sha256(log)) problems.push('the log is not the one the record names');
  if (!/^sha256:[0-9a-f]{64}$/.test(record.imageDigest || '')) problems.push('no image digest');
  const counts = record.counts || {};
  if (!['tests', 'pass', 'fail', 'cancelled', 'skipped'].every((name) => Number.isInteger(counts[name]) && counts[name] >= 0)) problems.push('the counts are not numbers');
  else if (record.result === 'pass' && (counts.tests === 0 || counts.fail > 0 || counts.cancelled > 0)) problems.push(`a pass with ${counts.tests} tests, ${counts.fail} failed, ${counts.cancelled} cancelled`);
  const skipped = Array.isArray(record.skipped) ? record.skipped : null;
  if (!skipped) problems.push('no list of skipped tests');
  else {
    if (Number.isInteger(counts.skipped) && skipped.length < counts.skipped) problems.push(`${counts.skipped} skipped tests but ${skipped.length} named`);
    const extra = skipped.filter((skip) => !skipAllowed(allowedSkips)(skip));
    if (extra.length) problems.push(`skips not in gate.remote.allowedSkips: ${extra.slice(0, 5).map(({ name, reason }) => JSON.stringify(reason || name)).join(', ')}${extra.length > 5 ? ` and ${extra.length - 5} more` : ''}`);
  }
  return problems;
};

// A process with the gate's signals forwarded and a time limit -> { status, signal, stdout, stderr, timedOut }.
const runProcess = (program, args, { input, cwd, stdio, timeoutMs, maxBytes = MAX_REPLY, env = cleanEnv() }) => new Promise((resolve) => {
  const child = spawn(program, args, { cwd, env, stdio: stdio || [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  const out = [];
  const err = [];
  let size = 0;
  let timedOut = false;
  child.stdout?.on('data', (chunk) => { size += chunk.length; if (size <= maxBytes) out.push(chunk); else child.kill('SIGTERM'); });
  child.stderr?.on('data', (chunk) => { if (err.length < 200) err.push(chunk); });
  if (input !== undefined) { fs.createReadStream(input).on('error', () => child.kill('SIGTERM')).pipe(child.stdin); child.stdin.on('error', () => {}); }
  const handlers = ['SIGTERM', 'SIGINT', 'SIGHUP'].map((signal) => [signal, () => { try { child.kill(signal); } catch { /* gone */ } }]);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 10000).unref(); }, timeoutMs) : null;
  const settle = (status, signal, error) => {
    if (timer) clearTimeout(timer);
    for (const [name, handler] of handlers) process.off(name, handler);
    resolve({ status, signal, timedOut, error, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
  };
  child.on('error', (error) => settle(null, null, error));
  child.on('close', (status, signal) => settle(status, signal));
});

// The options of both ssh calls: only this key, never a question, and only a server key that is already in known_hosts
// (StrictHostKeyChecking=yes: an unknown or changed key stops the call instead of being accepted). The user's ssh config applies
// (a ProxyCommand, the known_hosts file).
const sshOptions = (settings) => ['-T', '-i', settings.identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=30'];

// ssh's own words when the server's key is not one it knows, or changed -> what the owner does about it; '' for any other error.
const hostKeyAdvice = (stderr, settings) => (/Host key verification failed|host key is known|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr || '')
  ? `the key of the server ${settings.host} is not in your known_hosts, or it changed, so ssh stopped before sending anything: on the server, read its fingerprint (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub); then run ssh -i ${settings.identity} ${settings.user}@${settings.host} info once in a terminal and answer yes only when it shows the same fingerprint. An ssh config that sets UserKnownHostsFile /dev/null for this host makes every gate stop here`
  : '');

// The ssh call to the runner; the bundle is its stdin.
const sshTransport = ({ settings, commit, nonce, bundle }) => runProcess('ssh', [
  ...sshOptions(settings), '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=10', `${settings.user}@${settings.host}`, `run ${commit} ${nonce}`,
], { input: bundle, timeoutMs: settings.timeoutSeconds * 1000 });

// The short lane of what only macOS can test, in the merge checkout -> 'pass' | 'fail' | 'none' (stopped). Like a local lane (verify.js), it
// gets no name that points at a project or a state folder: its tests must find their own project, never the monitor's (TASK-599).
const runMacLane = async ({ dir, command }) => {
  const env = require('./env-names').withoutProjectPointers(cleanEnv());
  const { status, signal, error } = await runProcess('/bin/sh', ['-c', command], { cwd: dir, env, stdio: ['ignore', 'inherit', 'inherit'] });
  if (error || signal) return 'none';
  return status === 0 ? 'pass' : 'fail';
};

const distrustFile = (config) => path.join(config.stateDir, DISTRUST);
const readDistrust = (config) => { try { return JSON.parse(fs.readFileSync(distrustFile(config), 'utf8')); } catch (error) { return error.code === 'ENOENT' ? null : { why: 'the file cannot be read' }; } };

const saveLog = (config, commit, nonce, log) => {
  const folder = path.join(config.stateDir, 'logs');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `remote-gate-${commit.slice(0, 12)}-${nonce.slice(0, 8)}.tap`);
  fs.writeFileSync(file, log);
  return file;
};

const countsLine = ({ counts }) => `${counts.tests} tests, ${counts.pass} passed, ${counts.fail} failed, ${counts.cancelled} cancelled, ${counts.skipped} skipped`;

// Sends the commit of `dir` to the runner and checks its answer -> { result, record (the signed one, parsed) | null, problems, logFile }.
// Writes nothing but the log. transport: for tests.
const askRunner = async ({ config, dir, commit, transport = sshTransport, print = console.log }) => {
  const settings = config.gate.remote;
  if (!settings.host) throw new RemoteGateError('gate.remote.host is not set');
  const head = git(dir, ['rev-parse', '--verify', 'HEAD']);
  if (head !== commit) throw new RemoteGateError(`the checkout is at ${head}, not at ${commit}`);
  const tree = git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']);
  const nonce = crypto.randomBytes(16).toString('hex');
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-remote-'));
  try {
    const bundle = path.join(folder, 'gate.bundle');
    git(dir, ['bundle', 'create', '-q', bundle, 'HEAD']);
    print(`remote gate: ${commit.slice(0, 12)} goes to ${settings.runner} (${(fs.statSync(bundle).size / 1048576).toFixed(1)} MB bundle, nonce ${nonce.slice(0, 8)})`);
    const started = Date.now();
    const reply = await transport({ settings, commit, nonce, bundle });
    const seconds = Math.round((Date.now() - started) / 1000);
    if (reply.timedOut) return { result: 'none', record: null, problems: [`no answer within gate.remote.timeoutSeconds (${settings.timeoutSeconds})`] };
    if (reply.error || reply.signal) return { result: 'none', record: null, problems: [`ssh did not run to its end: ${reply.error ? reply.error.message : reply.signal}`] };
    const advice = hostKeyAdvice(reply.stderr, settings);
    if (advice) return { result: 'none', record: null, problems: [advice] };
    let parsed;
    try { parsed = parseReply(reply.stdout); }
    catch (error) { return { result: 'none', record: null, problems: [`${error.message}${reply.stderr.trim() ? ` (ssh: ${reply.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300)})` : ''}`] }; }
    // the signature first: nothing of an answer that is not the runner's is unpacked
    try { verifySignature({ recordText: parsed.recordText, signature: parsed.signature, allowedSigners: settings.allowedSigners, runner: settings.runner }); }
    catch (error) { return { result: 'none', record: null, problems: [error.message] }; }
    let record;
    try { record = JSON.parse(parsed.recordText); } catch { return { result: 'none', record: null, problems: ['the signed record is not JSON'] }; }
    let log;
    try { log = readLog(parsed.packedLog); } catch (error) { return { result: 'none', record: null, problems: [error.message] }; }
    const logFile = saveLog(config, commit, nonce, log);
    const problems = recordProblems({ record, commit, tree, nonce, runner: settings.runner, log, allowedSkips: settings.allowedSkips });
    print(`remote gate: signed answer of ${record.runner} after ${seconds}s: ${record.result} (${countsLine(record)}); log ${logFile}`);
    for (const name of (record.failed || []).slice(0, 10)) print(`remote gate: failed: ${name}`);
    return { result: problems.length ? 'none' : record.result, record, problems, logFile };
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

// The run's checks.json record, as verify.js writes one, so that the page shows it: 'running' while it runs (live while `owner`, this
// process, lives: lib/gate-result.js isLiveRemote), then passed / failed, or stopped when there is no result. lane 'remote' keeps
// the server's times out of this computer's usual times.
const recordRun = (config, task, batch, entry) => {
  try {
    const { updateJson } = require('./safe-write');
    updateJson(path.join(config.stateDir, 'checks.json'), (checks) => { checks[task] = { task, lane: 'remote', ...entry, ...(batch.length ? { batch } : {}) }; });
  } catch (error) { console.error(`remote gate: the record in checks.json could not be written: ${error.message}`); }
};
const RESULT_WORD = { pass: 'passed', fail: 'failed', none: 'stopped' };

// runGate for lib/merge-guarded.js and lib/merge-batch.js. deps: for tests (transport, random, runLocalGate, runMacLane, print).
const runRemoteGate = async ({ config, task, dir, commit, batch = [] }, deps = {}) => {
  const { random = Math.random, print = console.log } = deps;
  const runLocalGate = deps.runLocalGate || require('./merge-guarded').runFullGate;
  const macLane = deps.runMacLane || runMacLane;
  const settings = config.gate.remote;
  const distrust = readDistrust(config);
  if (distrust) {
    print(`remote gate: the runner is not trusted (${DISTRUST} in the state folder: ${distrust.why || 'a recheck differed'}); the full gate runs here`);
    const local = await runLocalGate({ config, task, dir, commit, batch });
    return { result: local, record: { lane: 'local', remoteDistrusted: true } };
  }
  const startedAt = new Date().toISOString();
  const tree = git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']);
  recordRun(config, task, batch, { result: 'running', commit, tree, startedAt, owner: process.pid, runner: settings.runner });
  const finish = (result, fields, note) => {
    const finishedAt = new Date().toISOString();
    const seconds = Math.round((Date.now() - Date.parse(startedAt)) / 1000);
    recordRun(config, task, batch, { result: RESULT_WORD[result] || 'stopped', exitCode: result === 'pass' ? 0 : 1, commit, tree, startedAt, finishedAt, seconds, runner: settings.runner, ...fields, ...(note ? { note } : {}) });
    // a pass is one of the day's passed gates (gate-runs.json); its own lane keeps the server's times out of this computer's estimates
    if (result === 'pass') {
      try {
        const { runsFile, addRun } = require('./gate-estimate');
        require('./safe-write').updateJson(runsFile(config.stateDir), (runs) => { addRun(runs, 'remote', { seconds: Math.max(1, seconds), at: finishedAt, task, commit }); }, {}, { onCorrupt: 'reset' });
      } catch (error) { console.error(`remote gate: gate-runs.json could not be written: ${error.message}`); }
    }
    return { result, record: fields };
  };
  let asked;
  try { asked = await askRunner({ config, dir, commit, transport: deps.transport, print }); }
  catch (error) { if (!(error instanceof RemoteGateError)) { finish('none', null, `remote gate: ${error.message}`); throw error; } asked = { result: 'none', record: null, problems: [error.message] }; }
  for (const problem of asked.problems) print(`remote gate: refused: ${problem}`);
  if (!asked.record || asked.problems.length) {
    finish('none', null, `remote gate refused: ${asked.problems.join('; ').slice(0, 400)}`);
    return { result: 'none', record: null };
  }
  const { record } = asked;
  const fields = { lane: 'remote', runner: record.runner, nonce: record.nonce, imageDigest: record.imageDigest, logSha256: record.logSha256, counts: record.counts };
  const shown = { ...fields, log: asked.logFile, summary: record.counts, ...(record.failed?.length ? { failedTests: record.failed.slice(0, 20) } : {}) };
  let result = record.result;
  // the record while part of this gate runs on this computer: lane stays 'remote', here says it is not on the server now (the page's where chip)
  const runsHere = () => recordRun(config, task, batch, { result: 'running', commit, tree, startedAt, owner: process.pid, runner: settings.runner, here: true });
  if (result === 'pass' && settings.macLane) {
    runsHere();
    print(`remote gate: the macOS lane runs here: ${settings.macLane}`);
    const mac = await macLane({ dir, command: settings.macLane });
    fields.macLane = mac;
    shown.macLane = mac;
    print(`remote gate: macOS lane: ${mac}`);
    if (mac !== 'pass') result = mac;
  }
  if (['pass', 'fail'].includes(record.result) && settings.recheckOneIn > 0 && random() < 1 / settings.recheckOneIn) {
    print(`remote gate: this gate is rechecked here (one in ${settings.recheckOneIn}): the full gate runs on this computer too`);
    runsHere(); // until the local gate writes its own record
    const local = await runLocalGate({ config, task, dir, commit, batch });
    fields.recheck = local;
    shown.recheck = local;
    // the runner's own answer is what is checked: a macOS lane that failed here says nothing about the runner
    if (['pass', 'fail'].includes(local) && local !== record.result) {
      const why = `on ${commit.slice(0, 12)} the runner said ${record.result}, this computer ${local}`;
      fs.writeFileSync(distrustFile(config), `${JSON.stringify({ runner: record.runner, commit, remote: record.result, local, why, at: new Date().toISOString() }, null, 2)}\n`);
      print(`remote gate: the recheck differs (${why}): the runner is no longer trusted until ${DISTRUST} is removed from the state folder; the local result counts`);
      return { result: local, record: { ...fields, lane: 'local' } }; // the record in checks.json is the local gate's own
    }
  }
  finish(result, shown);
  return { result, record: fields };
};

// `agentdesk remote-gate info` / `agentdesk remote-gate check [<commit>]`: asks the runner without merging or recording anything,
// also while gate.remote.enabled is false. check: the commit (default HEAD of the main checkout) in a temporary worktree.
const main = async () => {
  const [verb, ref = 'HEAD', ...rest] = process.argv.slice(2);
  if (!['info', 'check'].includes(verb) || rest.length || (verb === 'info' && process.argv.length > 3)) {
    const { cliCommand } = require('./cli-command');
    console.error(`usage: ${cliCommand('remote-gate info')} | ${cliCommand('remote-gate check [<commit>]')}`);
    process.exit(2);
  }
  const config = require('./config').loadConfigOrExit('remote-gate');
  const settings = config.gate.remote;
  if (!settings.host) { console.error('remote-gate: gate.remote.host is not set in monitor.json'); process.exit(2); }
  if (verb === 'info') {
    const reply = await runProcess('ssh', [...sshOptions(settings), `${settings.user}@${settings.host}`, 'info'], { timeoutMs: 120000 });
    process.stdout.write(reply.stdout);
    if (reply.stderr.trim()) process.stderr.write(reply.stderr);
    const advice = hostKeyAdvice(reply.stderr, settings);
    if (advice) console.error(`remote-gate: ${advice}`);
    process.exitCode = /^AGENTDESK-GATE-INFO /m.test(reply.stdout) ? 0 : 1;
    return;
  }
  const commit = git(config.repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-check-'));
  const dir = path.join(parent, 'tree');
  try {
    git(config.repo, ['worktree', 'add', '-q', '--detach', '--', dir, commit]);
    const asked = await askRunner({ config, dir, commit });
    for (const problem of asked.problems) console.error(`remote gate: refused: ${problem}`);
    if (asked.record) console.log(JSON.stringify({ verified: asked.problems.length === 0, ...asked.record }, null, 2));
    console.log(`remote-gate check: ${asked.result}${settings.enabled ? '' : ' (gate.remote.enabled is false: merge does not use the runner)'}; nothing was recorded`);
    process.exitCode = asked.result === 'pass' ? 0 : 1;
  } finally {
    try { git(config.repo, ['worktree', 'remove', '--force', '--', dir]); } catch { /* removed below */ }
    fs.rmSync(parent, { recursive: true, force: true });
  }
};

module.exports = { NAMESPACE, DISTRUST, MAX_LOG, RemoteGateError, parseReply, readLog, sshOptions, hostKeyAdvice, verifySignature, recordProblems, askRunner, runRemoteGate, runMacLane, sshTransport };
if (require.main === module) main();
