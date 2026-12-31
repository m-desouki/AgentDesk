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
// Shards (TASK-651): the runner runs the suite in parts side by side (record v2, `shards`). Then also: every part is there once, in
// order; the counts are the parts' counts added up; a pass is a pass of every part, each with at least one test per file it ran (node
// counts a file of top-level test() calls as one test at least; one of describe() blocks only can count 0); and the parts' files together are the commit's
// own test files (test/*.test.js of the tree built here), each in one part. A record of one part that names no files (a project whose
// npm test cannot be cut) is checked as a whole run. A v1 record (a runner not yet updated) has no parts.
// A dropped connection (TASK-666): ssh ends with 255 and neither a record nor a runner's error came back. What ssh said and how many
// keepalive lines arrived are kept in the logs folder, and the run is sent once more with a fresh nonce (never a signed answer, a
// runner's error, a login that needs a person, a timeout or a stop). A signed record may also say how the run ended (oomKilled,
// oomKills, peakMemory): printed, kept next to the log, never part of the result.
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
const git = (cwd, args) => execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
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
    const checked = spawnSync(keygen, ['-Y', 'verify', '-f', allowedSigners, '-I', runner, '-n', NAMESPACE, '-s', file], { input: recordText, encoding: 'utf8', timeout: 30000, windowsHide: true });
    if (checked.status !== 0) throw new RemoteGateError(`the signature is not one of ${runner} in ${allowedSigners}: ${String(checked.stderr || checked.stdout || checked.error?.message || '').trim().slice(0, 200)}`);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
};

const skipAllowed = (allowedSkips) => ({ name, reason }) => allowedSkips.some((allowed) => (reason ? allowed === reason : allowed === name));

const COUNTED = ['tests', 'pass', 'fail', 'cancelled', 'skipped'];
const isCount = (value) => Number.isInteger(value) && value >= 0;

// What is wrong with the shards of a v2 record: [] when nothing. suiteFiles: the commit's test files, as test/<name>.test.js.
const shardProblems = ({ record, suiteFiles }) => {
  const shards = record.shards;
  if (!Array.isArray(shards) || !shards.length) return ['a v2 record with no shards'];
  const problems = [];
  shards.forEach((shard, at) => {
    if (!shard || shard.shard !== at + 1 || shard.of !== shards.length) problems.push(`shard ${at + 1} of ${shards.length} is named ${JSON.stringify(shard && `${shard.shard}/${shard.of}`)}`);
    if (!['pass', 'fail', 'none'].includes(shard?.result)) problems.push(`shard ${at + 1}: unknown result ${JSON.stringify(shard?.result)}`);
    if (!COUNTED.every((name) => isCount(shard?.counts?.[name]))) problems.push(`shard ${at + 1}: the counts are not numbers`);
  });
  if (problems.length) return problems;
  const counts = record.counts || {};
  const differing = COUNTED.filter((name) => shards.reduce((sum, shard) => sum + shard.counts[name], 0) !== counts[name]);
  if (differing.length) problems.push(`the shards' counts do not add up to the record's (${differing.join(', ')})`);
  if (record.result === 'pass') {
    const notPassed = shards.filter((shard) => shard.result !== 'pass' || shard.counts.tests === 0);
    if (notPassed.length) problems.push(`a pass with shard${notPassed.length > 1 ? 's' : ''} ${notPassed.map((shard) => `${shard.shard} (${shard.result}, ${shard.counts.tests} tests)`).join(', ')}`);
  }
  if (shards.length === 1 && shards[0].files === null) return problems; // one whole run that names no files
  if (!shards.every((shard) => Array.isArray(shard.files) && shard.files.every((file) => typeof file === 'string'))) return [...problems, 'a shard does not list the files it ran'];
  // `node --test` counts each file it ran as one test at least when its tests are test() at the top level, as in this suite (a file of
  // describe() blocks only, empty or skipped, counts 0 on node 26): a passed shard with fewer tests than files lost some of them
  const short = shards.filter((shard) => shard.result === 'pass' && shard.counts.tests < shard.files.length);
  if (short.length) problems.push(`fewer tests than files in shard${short.length > 1 ? 's' : ''} ${short.map((shard) => `${shard.shard} (${shard.counts.tests} tests, ${shard.files.length} files)`).join(', ')}`);
  const ran = shards.flatMap((shard) => shard.files);
  const twice = [...new Set(ran.filter((file, at) => ran.indexOf(file) !== at))];
  if (twice.length) problems.push(`files in more than one shard: ${twice.slice(0, 5).join(', ')}`);
  const missing = suiteFiles.filter((file) => !ran.includes(file));
  if (missing.length) problems.push(`test files of the commit that no shard ran: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`);
  const strange = [...new Set(ran)].filter((file) => !suiteFiles.includes(file));
  if (strange.length) problems.push(`files that are no test file of the commit: ${strange.slice(0, 5).join(', ')}`);
  return problems;
};

// The commit's own test files, test/<name>.test.js, from the tree of the checkout here (what scripts/test.js runs on Linux).
// -z: without it git quotes a name with a byte outside ASCII, and that file would look like no test file of the commit
const commitTestFiles = (dir) => git(dir, ['ls-tree', '-z', '--name-only', 'HEAD', '--', 'test/']).split('\0').filter((file) => /^test\/[^/]+\.test\.js$/.test(file));

// What is wrong with a signed record for the commit, tree and nonce of this run: [] when nothing.
const recordProblems = ({ record, commit, tree, nonce, runner, log, allowedSkips, suiteFiles = [] }) => {
  const problems = [];
  const differs = (field, want) => { if (record[field] !== want) problems.push(`${field} is ${JSON.stringify(record[field])}, not ${want}`); };
  if (record.v !== 1 && record.v !== 2) problems.push(`unknown record version ${JSON.stringify(record.v)}`);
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
  if (record.v === 2 && !problems.some((problem) => problem.startsWith('the counts are not numbers'))) problems.push(...shardProblems({ record, suiteFiles }));
  return problems;
};

// A process with the gate's signals forwarded and a time limit -> { status, signal, stdout, stderr, timedOut }.
// group: it runs in a process group of its own, and a stop or the time limit ends the whole group, not only its first process
// (a test that a shell started lived on as an orphan in a worktree that was then removed).
const runProcess = (program, args, { input, cwd, stdio, timeoutMs, maxBytes = MAX_REPLY, env = cleanEnv(), group = false }) => new Promise((resolve) => {
  const child = spawn(program, args, { cwd, env, stdio: stdio || [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: group, windowsHide: true });
  const stop = (signal) => { try { if (group && child.pid) process.kill(-child.pid, signal); else child.kill(signal); } catch { /* gone */ } };
  const out = [];
  const err = [];
  let size = 0;
  let timedOut = false;
  child.stdout?.on('data', (chunk) => { size += chunk.length; if (size <= maxBytes) out.push(chunk); else stop('SIGTERM'); });
  child.stderr?.on('data', (chunk) => { if (err.length < 200) err.push(chunk); });
  if (input !== undefined) { fs.createReadStream(input).on('error', () => stop('SIGTERM')).pipe(child.stdin); child.stdin.on('error', () => {}); }
  // a stop of `merge` reaches it (lib/merge-stop.js)
  const release = require('./merge-stop').forward(child, { group });
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; stop('SIGTERM'); setTimeout(() => stop('SIGKILL'), 10000).unref(); }, timeoutMs) : null;
  const settle = (status, signal, error) => {
    if (timer) clearTimeout(timer);
    release();
    // what the group left behind (a server a test started) does not outlive the lane
    if (group && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is empty */ } }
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

// The short lane of what only macOS can test, in the merge checkout -> 'pass' | 'fail' | 'none' (stopped, or it could not start). Like a
// local lane (verify.js), it gets no name that points at a project or a state folder: its tests must find their own project, never the
// monitor's (TASK-599). As a local lane (TASK-644, audit A4-6): the gate's time limit (gate.timeoutSeconds, 0 = none; a lane that runs
// over it fails), a process group of its own that a stop or the limit ends whole, and node_modules linked from the main checkout when
// the project declares dependencies (lib/gate-preflight.js). print: for tests.
const runMacLane = async ({ dir, command, timeoutSeconds = 0, mainRepo = '', print = console.log, stdout = 'inherit' }) => {
  if (mainRepo) {
    const modules = require('./gate-preflight').ensureNodeModules({ target: dir, mainRepo, merge: true });
    if (modules.line) print(`remote gate: macOS lane: ${modules.line}`);
    if (!modules.ok) return 'none';
  }
  const env = { ...require('./env-names').withoutProjectPointers(cleanEnv()), AGENTDESK_TEST_TIMEOUT_S: '0' }; // the lane has this limit instead
  const { status, signal, error, timedOut } = await runProcess('/bin/sh', ['-c', command], { cwd: dir, env, stdio: ['ignore', stdout, 'inherit'], timeoutMs: timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0, group: true });
  if (timedOut) { print(`remote gate: macOS lane stopped: ran longer than ${timeoutSeconds}s (gate.timeoutSeconds)`); return 'fail'; }
  if (error || signal) return 'none';
  return status === 0 ? 'pass' : 'fail';
};

const distrustFile = (config) => path.join(config.stateDir, DISTRUST);
const readDistrust = (config) => { try { return JSON.parse(fs.readFileSync(distrustFile(config), 'utf8')); } catch (error) { return error.code === 'ENOENT' ? null : { why: 'the file cannot be read' }; } };

// logs/remote-gate-<commit>-<nonce><ending> in the state folder -> its path
const saveRunFile = (config, commit, nonce, ending, bytes) => {
  const folder = path.join(config.stateDir, 'logs');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `remote-gate-${commit.slice(0, 12)}-${nonce.slice(0, 8)}${ending}`);
  fs.writeFileSync(file, bytes);
  return file;
};
const saveLog = (config, commit, nonce, log) => saveRunFile(config, commit, nonce, '.tap', log);

const DROP_RETRY_WAIT_MS = 60000; // a Cloudflare tunnel that just dropped gets a minute; the server's old run ends at its next keepalive
const LOGIN_NEEDED = /If the browser failed to open|please visit the URL above|A browser window should have opened/i; // cloudflared access: only a person can log in
const said = (reply, pattern) => pattern.test(reply.stdout || '');
// ssh's own failure, the connection gone, with no word of the runner: the one reply that is sent once more
const droppedConnection = (reply, settings) => reply.status === 255 && !reply.timedOut && !reply.error && !reply.signal
  && !said(reply, /^AGENTDESK-GATE-(RECORD|ERROR)\b/m) && !LOGIN_NEEDED.test(reply.stderr || '') && !/Permission denied/i.test(reply.stderr || '') && !hostKeyAdvice(reply.stderr, settings)
  && !require('./merge-stop').stopped();
// A reply with neither a record nor a runner's error -> the drop log: how it ended, how many minutes the server was heard, ssh's last lines
const dropReport = ({ settings, commit, nonce, seconds, reply }) => [
  `remote gate: no answer from ${settings.runner} for ${commit} (nonce ${nonce})`,
  `after: ${seconds}s`,
  `ssh exit status: ${reply.timedOut ? 'stopped at gate.remote.timeoutSeconds' : reply.error ? reply.error.message : reply.signal || reply.status}`,
  `keepalive lines (AGENTDESK-GATE-WAIT, one a minute while the tests run): ${(String(reply.stdout || '').match(/^AGENTDESK-GATE-WAIT$/gm) || []).length}`,
  'ssh stderr (last 40 lines):',
  ...String(reply.stderr || '').trimEnd().split('\n').slice(-40),
  '',
].join('\n');

// The optional fields of a signed record that say how the run ended -> a line, or '' when there is nothing to say. Only shown.
const GB = 1024 ** 3;
const healthLine = (record) => {
  const parts = [];
  const oom = record.oomKilled === true || (isCount(record.oomKills) && record.oomKills > 0);
  if (record.result !== 'pass' && Number.isInteger(record.exitStatus) && record.exitStatus > 0) parts.push(`exit status ${record.exitStatus}`);
  if (oom) parts.push(`out of memory${isCount(record.oomKills) && record.oomKills > 0 ? ` (the kernel killed ${record.oomKills} process${record.oomKills === 1 ? '' : 'es'} of the tests)` : ''}`);
  if ((record.result !== 'pass' || oom) && isCount(record.peakMemory) && record.peakMemory > 0) parts.push(`peak memory ${(record.peakMemory / GB).toFixed(1)} GB${/^[1-9]\d?g$/.test(record.memory || '') ? ` of ${record.memory}` : ''}`);
  return parts.length ? `remote gate: the runner says: ${parts.join('; ')}` : '';
};

const countsLine = ({ counts }) => `${counts.tests} tests, ${counts.pass} passed, ${counts.fail} failed, ${counts.cancelled} cancelled, ${counts.skipped} skipped`;

// Sends the commit of `dir` to the runner and checks its answer -> { result, record (the signed one, parsed) | null, problems, logFile,
// retriedAfterDrop }. Writes nothing but the logs folder's files. transport, retryWaitMs: for tests.
const askRunner = async ({ config, dir, commit, transport = sshTransport, print = console.log, retryWaitMs = DROP_RETRY_WAIT_MS }) => {
  const settings = config.gate.remote;
  if (!settings.host) throw new RemoteGateError('gate.remote.host is not set');
  const head = git(dir, ['rev-parse', '--verify', 'HEAD']);
  if (head !== commit) throw new RemoteGateError(`the checkout is at ${head}, not at ${commit}`);
  const tree = git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']);
  let nonce = '';
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdesk-remote-'));
  // a stop while no child runs (the wait before a retry) ends the process: the bundle folder goes then too
  const forget = require('./merge-stop').onStop(() => fs.rmSync(folder, { recursive: true, force: true }));
  try {
    const bundle = path.join(folder, 'gate.bundle');
    git(dir, ['bundle', 'create', '-q', bundle, 'HEAD']);
    let reply;
    let seconds;
    let tries = 0;
    for (;;) {
      tries += 1;
      nonce = crypto.randomBytes(16).toString('hex'); // a fresh one for each try: an answer to the first can never count for the second
      print(`remote gate: ${commit.slice(0, 12)} goes to ${settings.runner} (${(fs.statSync(bundle).size / 1048576).toFixed(1)} MB bundle, nonce ${nonce.slice(0, 8)})`);
      const started = Date.now();
      reply = await transport({ settings, commit, nonce, bundle });
      seconds = Math.round((Date.now() - started) / 1000);
      if (!said(reply, /^AGENTDESK-GATE-(RECORD|ERROR)\b/m)) {
        try { print(`remote gate: what ssh said is kept in ${saveRunFile(config, commit, nonce, '.drop.log', dropReport({ settings, commit, nonce, seconds, reply }))}`); }
        catch (error) { print(`remote gate: what ssh said could not be kept: ${error.message}`); }
      }
      if (tries > 1 || !droppedConnection(reply, settings)) break;
      print(`remote gate: the connection dropped after ${seconds}s; trying once more`);
      if (retryWaitMs > 0) await new Promise((resolve) => { setTimeout(resolve, retryWaitMs); });
    }
    const retriedAfterDrop = tries > 1;
    const noRecord = (problem) => ({ result: 'none', record: null, problems: [`${problem}${retriedAfterDrop ? ' (the second try, after a dropped connection)' : ''}`], retriedAfterDrop });
    if (reply.timedOut) return noRecord(`no answer within gate.remote.timeoutSeconds (${settings.timeoutSeconds})`);
    if (reply.error || reply.signal) return noRecord(`ssh did not run to its end: ${reply.error ? reply.error.message : reply.signal}`);
    const advice = hostKeyAdvice(reply.stderr, settings);
    if (advice) return noRecord(advice);
    let parsed;
    try { parsed = parseReply(reply.stdout); }
    catch (error) { return noRecord(`${error.message}${reply.stderr.trim() ? ` (ssh: ${reply.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300)})` : ''}`); }
    // the signature first: nothing of an answer that is not the runner's is unpacked
    try { verifySignature({ recordText: parsed.recordText, signature: parsed.signature, allowedSigners: settings.allowedSigners, runner: settings.runner }); }
    catch (error) { return noRecord(error.message); }
    let record;
    try { record = JSON.parse(parsed.recordText); } catch { return noRecord('the signed record is not JSON'); }
    let log;
    try { log = readLog(parsed.packedLog); } catch (error) { return noRecord(error.message); }
    const logFile = saveLog(config, commit, nonce, log);
    saveRunFile(config, commit, nonce, '.record.json', parsed.recordText); // the signed bytes, beside the log they name
    const problems = recordProblems({ record, commit, tree, nonce, runner: settings.runner, log, allowedSkips: settings.allowedSkips, suiteFiles: commitTestFiles(dir) });
    print(`remote gate: signed answer of ${record.runner} after ${seconds}s: ${record.result} (${countsLine(record)}); log ${logFile}`);
    if (Array.isArray(record.shards) && record.shards.length > 1) print(`remote gate: ${record.shards.length} shards: ${record.shards.map((shard) => `${shard?.shard}: ${shard?.result} ${shard?.counts?.tests} tests ${Math.round((shard?.durationMs || 0) / 1000)}s`).join(', ')}`);
    const health = healthLine(record);
    if (health) print(health);
    for (const name of (record.failed || []).slice(0, 10)) print(`remote gate: failed: ${name}`);
    return { result: problems.length ? 'none' : record.result, record, problems, logFile, retriedAfterDrop };
  } finally { forget(); fs.rmSync(folder, { recursive: true, force: true }); }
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
// Who waits for the runner: the pid, and its start time, so that a later process with the same pid is not taken for it.
const ownerFields = () => {
  const start = require('./merge-owner').stableStart(process.pid);
  return { owner: process.pid, ...(start ? { ownerStartC: start } : {}) };
};
const RESULT_WORD = { pass: 'passed', fail: 'failed', none: 'stopped' };

// The id lock a local gate takes (verify.js, lib/gate-lock.js): the checks.json record of the id is the holder's, so a task gate an
// agent runs meanwhile neither overwrites the remote gate's record nor has its own overwritten (TASK-644, audit A4-14). It waits as a
// local gate does (AGENTDESK_GATE_LOCK_WAIT_S, default 900 s). It is let go while a local gate runs inside this one (a recheck), since
// that gate takes it itself. -> { take() -> true | false, release() }
const DEFAULT_LOCK_WAIT_S = 900;
const lockWaitMs = () => {
  const value = Number(require('./env-names').envValue('AGENTDESK_GATE_LOCK_WAIT_S') ?? DEFAULT_LOCK_WAIT_S);
  return (Number.isFinite(value) && value >= 0 ? value : DEFAULT_LOCK_WAIT_S) * 1000;
};
const idLock = ({ config, task, dir, print, waitMs = lockWaitMs() }) => {
  const gateLock = require('./gate-lock');
  const where = { dir: path.join(config.stateDir, 'locks') };
  const name = `id-${task}`;
  return {
    take: () => {
      const got = gateLock.acquire(name, { ...where, info: { task, target: dir, remote: true }, waitMs, onWait: (holder) => print(`remote gate: waiting, another gate is running for the same id ${task} (pid ${holder.pid})`) });
      if (!got.ok) print(`remote gate: not run: another gate is still running for the same id ${task}${got.holder ? ` (pid ${got.holder.pid})` : ''} after ${Math.round(got.waitedMs / 1000)}s`);
      return got.ok;
    },
    release: () => { try { gateLock.release(name, where); } catch { /* a lock of a dead pid is taken over by the next gate */ } },
  };
};

// runGate for lib/merge-guarded.js and lib/merge-batch.js. deps: for tests (transport, random, runLocalGate, runMacLane, print, lockWaitMs).
const runRemoteGate = async (run, deps = {}) => {
  const { print = console.log } = deps;
  // read once: a file written between two reads must not send a run with no lock down the remote path, nor one holding the lock
  // into the local gate, which would wait for its own lock
  const distrust = readDistrust(run.config);
  if (distrust) return runRemoteGateHeld(run, deps, null, distrust); // the full gate runs here and takes the lock itself
  const lock = idLock({ ...run, print, ...(deps.lockWaitMs !== undefined ? { waitMs: deps.lockWaitMs } : {}) });
  if (!lock.take()) return { result: 'none', record: null };
  try { return await runRemoteGateHeld(run, deps, lock, null); } finally { lock.release(); }
};
const runRemoteGateHeld = async ({ config, task, dir, commit, batch = [] }, deps, lock, distrust) => {
  const { random = Math.random, print = console.log } = deps;
  const runLocalGate = deps.runLocalGate || require('./merge-guarded').runFullGate;
  const macLane = deps.runMacLane || runMacLane;
  const settings = config.gate.remote;
  if (distrust) {
    print(`remote gate: the runner is not trusted (${DISTRUST} in the state folder: ${distrust.why || 'a recheck differed'}); the full gate runs here`);
    const local = await runLocalGate({ config, task, dir, commit, batch });
    return { result: local, record: { lane: 'local', remoteDistrusted: true } };
  }
  const startedAt = new Date().toISOString();
  const tree = git(dir, ['rev-parse', '--verify', 'HEAD^{tree}']);
  recordRun(config, task, batch, { result: 'running', commit, tree, startedAt, ...ownerFields(), runner: settings.runner });
  // the project's gate count (lib/gate-tally.js): once per gate, with the result it ends with; a refused or stopped run ('none') is no
  // verdict. A recheck on this computer counts nothing of its own (AGENTDESK_GATE_NO_TALLY), so a rechecked gate is still one gate.
  const tally = (result) => {
    if (result !== 'pass' && result !== 'fail') return;
    try { require('./gate-tally').bumpGateTally(config.stateDir, RESULT_WORD[result]); } catch (error) { console.error(`remote gate: gate-tally.json could not be written: ${error.message}`); }
  };
  const finish = (result, fields, note) => {
    const finishedAt = new Date().toISOString();
    const seconds = Math.round((Date.now() - Date.parse(startedAt)) / 1000);
    recordRun(config, task, batch, { result: RESULT_WORD[result] || 'stopped', exitCode: result === 'pass' ? 0 : 1, commit, tree, startedAt, finishedAt, seconds, runner: settings.runner, ...fields, ...(note ? { note } : {}) });
    tally(result);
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
  try { asked = await askRunner({ config, dir, commit, transport: deps.transport, print, ...(deps.retryWaitMs !== undefined ? { retryWaitMs: deps.retryWaitMs } : {}) }); }
  catch (error) { if (!(error instanceof RemoteGateError)) { finish('none', null, `remote gate: ${error.message}`); throw error; } asked = { result: 'none', record: null, problems: [error.message] }; }
  for (const problem of asked.problems) print(`remote gate: refused: ${problem}`);
  const retried = asked.retriedAfterDrop ? { retriedAfterDrop: true } : {};
  if (!asked.record || asked.problems.length) {
    finish('none', asked.retriedAfterDrop ? retried : null, `remote gate refused: ${asked.problems.join('; ').slice(0, 400)}`);
    return { result: 'none', record: null };
  }
  const { record } = asked;
  const fields = { lane: 'remote', runner: record.runner, nonce: record.nonce, imageDigest: record.imageDigest, logSha256: record.logSha256, counts: record.counts, ...(record.v === 2 ? { shards: record.shards.length } : {}) };
  const shown = { ...fields, ...retried, log: asked.logFile, summary: record.counts, ...(record.failed?.length ? { failedTests: record.failed.slice(0, 20) } : {}) };
  let result = record.result;
  // the record while part of this gate runs on this computer: lane stays 'remote', here says it is not on the server now (the page's where chip)
  const runsHere = () => recordRun(config, task, batch, { result: 'running', commit, tree, startedAt, ...ownerFields(), runner: settings.runner, here: true });
  if (result === 'pass' && settings.macLane) {
    runsHere();
    print(`remote gate: the macOS lane runs here: ${settings.macLane}`);
    const mac = await macLane({ dir, command: settings.macLane, timeoutSeconds: config.gate.timeoutSeconds, mainRepo: config.repo, print });
    fields.macLane = mac;
    shown.macLane = mac;
    print(`remote gate: macOS lane: ${mac}`);
    if (mac !== 'pass') result = mac;
  }
  if (['pass', 'fail'].includes(record.result) && settings.recheckOneIn > 0 && random() < 1 / settings.recheckOneIn) {
    print(`remote gate: this gate is rechecked here (one in ${settings.recheckOneIn}): the full gate runs on this computer too`);
    runsHere(); // until the local gate writes its own record
    lock.release(); // the local gate takes the id lock itself
    const local = await runLocalGate({ config, task, dir, commit, batch, noTally: true });
    fields.recheck = local;
    shown.recheck = local;
    // the runner's own answer is what is checked: a macOS lane that failed here says nothing about the runner
    // decision-356: a Mac-only fault of the environment (a cleanup race, Chrome slow to start) is no proof against the runner. When the
    // runner passed and the recheck failed, the files it failed in run once more here: green, and the runner stays trusted (its pass
    // and the macOS lane stand). A red, or a rerun that cannot be sure, distrusts the runner as before.
    let rerun = '';
    if (record.result === 'pass' && local === 'fail') {
      rerun = await (deps.rerunLocalFailures || require('./merge-checks').rerunLocalFailures)({ config, task, dir, commit });
      fields.recheckRerun = rerun;
      shown.recheckRerun = rerun;
      print(`remote gate: the recheck failed here where the runner passed; its failing files run once more here: ${rerun}`);
    }
    if (['pass', 'fail'].includes(local) && local !== record.result && rerun !== 'pass') {
      const why = `on ${commit.slice(0, 12)} the runner said ${record.result}, this computer ${local}${rerun ? ` (its failing files run again: ${rerun})` : ''}`;
      fs.writeFileSync(distrustFile(config), `${JSON.stringify({ runner: record.runner, commit, remote: record.result, local, why, at: new Date().toISOString() }, null, 2)}\n`);
      print(`remote gate: the recheck differs (${why}): the runner is no longer trusted until ${DISTRUST} is removed from the state folder; the local result counts`);
      tally(local);
      return { result: local, record: { ...fields, lane: 'local' } }; // the record in checks.json is the local gate's own
    }
    if (rerun === 'pass') print('remote gate: the failing files pass when run again here: a fault of this computer, the runner stays trusted (decision-356)');
    // the record is ours again only under the lock; without it the local gate's record stays
    if (!lock.take()) { print('remote gate: the record in checks.json is left to the gate that holds the id now'); tally(result); return { result, record: fields }; }
  }
  finish(result, shown);
  return { result, record: fields };
};

// `gate MAIN` with gate.remote.enabled (verify.js): the commit at HEAD of `target`, in a temporary worktree, goes through the same
// remote gate as a merge (signed record, nonce, macLane, recheck, distrust). Uncommitted files of `target` are not tested. No answer
// from the runner is no result: nothing runs here in its place. quiet: stdout is for GATE- lines only (--events-only).
// -> 'pass' | 'fail' | 'none'
const runRemoteMain = async ({ config, target, quiet = false, print = console.log }, deps = {}) => {
  const mergeStop = require('./merge-stop');
  const { tempWorktree, runFullGate } = require('./merge-guarded');
  const commit = git(target, ['rev-parse', '--verify', 'HEAD']);
  if (git(target, ['status', '--porcelain', '--untracked-files=all'])) print('MAIN: uncommitted or untracked files are not sent to the runner: the commit at HEAD is tested');
  const passed = quiet ? {
    runLocalGate: (run) => runFullGate({ ...run, stdio: ['inherit', 2, 2] }),
    runMacLane: (lane) => runMacLane({ ...lane, stdout: 2 }),
  } : {};
  return mergeStop.guard(async () => {
    const temp = tempWorktree(target, 'the MAIN gate is tested here', (dir, reason) => git(target, ['worktree', 'add', '-q', '--lock', '--reason', reason, '--detach', '--', dir, commit]));
    try {
      temp.make();
      const outcome = await runRemoteGate({ config, task: 'MAIN', dir: temp.dir, commit }, { print, ...passed, ...deps });
      return outcome.result;
    } finally { temp.done(); }
  });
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
  const asked = await checkCommit({ config, commit, parent });
  for (const problem of asked.problems) console.error(`remote gate: refused: ${problem}`);
  if (asked.record) console.log(JSON.stringify({ verified: asked.problems.length === 0, ...asked.record }, null, 2));
  console.log(`remote-gate check: ${asked.result}${settings.enabled ? '' : ' (gate.remote.enabled is false: merge does not use the runner)'}; nothing was recorded`);
  process.exitCode = asked.result === 'pass' ? 0 : 1;
};

// The runner's answer for `commit`, from a temporary worktree under `parent`. A stop at any moment (also while no child runs) removes it.
const checkCommit = ({ config, commit, parent, ask = askRunner }) => {
  const mergeStop = require('./merge-stop');
  const dir = path.join(parent, 'tree');
  const remove = () => {
    try { git(config.repo, ['worktree', 'remove', '--force', '--', dir]); } catch { /* removed below */ }
    fs.rmSync(parent, { recursive: true, force: true });
  };
  return mergeStop.guard(async () => {
    const forget = mergeStop.onStop(remove);
    try {
      git(config.repo, ['worktree', 'add', '-q', '--detach', '--', dir, commit]);
      return await ask({ config, dir, commit });
    } finally { remove(); forget(); }
  });
};

module.exports = { NAMESPACE, DISTRUST, MAX_LOG, RemoteGateError, parseReply, readLog, sshOptions, hostKeyAdvice, verifySignature, recordProblems, shardProblems, commitTestFiles, askRunner, checkCommit, runRemoteGate, runRemoteMain, runMacLane, sshTransport };
if (require.main === module) main();
