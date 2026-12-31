// Gate run safety (lib/gate-safety.js and its use in verify.js): keep the machine awake, notice a checkout that moved and came
// back, wait on a busy machine before a MAIN gate, and run one full gate at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, runScript, startScript, readJson, waitFor, tmpDir, FLAG_GATE, endsWithTest } = require('./helpers');
const { spawn, spawnSync } = require('child_process');
const safety = require('../plugin/monitor/lib/gate-safety');
const { pidAlive: alive } = require('../plugin/monitor/lib/pid-alive');

// --- background priority (opt-in) ---
test('backgroundPriority: off unless VERIFY_BACKGROUND_QOS is 1/true/on/yes; then macOS taskpolicy -b, elsewhere nice -n 10', () => {
  const has = () => true;
  for (const env of [{}, { VERIFY_BACKGROUND_QOS: '' }, { VERIFY_BACKGROUND_QOS: '0' }, { VERIFY_BACKGROUND_QOS: 'off' }, { VERIFY_BACKGROUND_QOS: 'maybe' }]) {
    const plain = safety.backgroundPriority('npm', ['test'], { platform: 'darwin', env, exists: has });
    assert.deepEqual([plain.command, ...plain.args], ['npm', 'test'], JSON.stringify(env));
    assert.match(plain.line, /priority: normal .*opt-in: AGENTDESK_GATE_BACKGROUND_QOS=1/);
  }
  for (const value of ['1', 'true', 'ON', 'Yes']) {
    const mac = safety.backgroundPriority('npm', ['run', 'verify'], { platform: 'darwin', env: { VERIFY_BACKGROUND_QOS: value }, exists: has });
    assert.deepEqual([mac.command, ...mac.args], ['/usr/sbin/taskpolicy', '-b', 'npm', 'run', 'verify'], value);
    assert.match(mac.line, /taskpolicy -b/);
  }
  const noTool = safety.backgroundPriority('npm', ['test'], { platform: 'darwin', env: { VERIFY_BACKGROUND_QOS: '1' }, exists: () => false });
  assert.deepEqual([noTool.command, ...noTool.args], ['nice', '-n', '10', 'npm', 'test']);
  const linux = safety.backgroundPriority('sh', ['-c', 'a && b'], { platform: 'linux', env: { VERIFY_BACKGROUND_QOS: '1' }, exists: has });
  assert.deepEqual([linux.command, ...linux.args], ['nice', '-n', '10', 'sh', '-c', 'a && b']);
});

// The next two tests run the real wrapper. A sandbox may refuse it (macOS taskpolicy in Claude Code's: exit 70): skipped there.
const probe = safety.backgroundPriority('true', [], { env: { VERIFY_BACKGROUND_QOS: '1' } });
const probed = spawnSync(probe.command, probe.args, { encoding: 'utf8' });
const refused = (probed.status === 70 || /Operation not permitted/.test(probed.stderr)) && `${probe.command} is refused here (exit ${probed.status}: a sandbox)`;

test('backgroundPriority: a real child still runs and exits with its own code through the wrapper', { skip: refused }, () => {
  const launch = safety.backgroundPriority('/bin/sh', ['-c', 'exit 7'], { env: { VERIFY_BACKGROUND_QOS: '1' } });
  assert.equal(spawnSync(launch.command, launch.args).status, 7);
});

test('backgroundPriority: SIGTERM reaches the command through the wrapper', { skip: refused }, async () => {
  const launch = safety.backgroundPriority('sleep', ['90'], { env: { VERIFY_BACKGROUND_QOS: '1' } });
  const child = spawn(launch.command, launch.args, { stdio: 'ignore' });
  // listened for at once: a child that ends early has sent `close` before a later listener, and the test would wait for ever
  const closed = new Promise((resolve) => child.on('close', (c, s) => resolve([c, s])));
  await new Promise((resolve) => setTimeout(resolve, 500));
  child.kill('SIGTERM');
  const [code, signal] = await closed;
  assert.equal(signal, 'SIGTERM', `code ${code}`);
});

// --- keep awake ---
const fakeSpawn = () => {
  const calls = [];
  const spawn = (command, args) => { calls.push([command, ...args]); return { on: () => {}, unref: () => {} }; };
  return { calls, spawn };
};

test('keepAwake: on macOS caffeinate watches the gate pid; on another system, or when turned off, nothing starts', () => {
  const mac = fakeSpawn();
  assert.match(safety.keepAwake(4321, { platform: 'darwin', env: {}, spawn: mac.spawn }), /caffeinate -i -s -w 4321/);
  assert.deepEqual(mac.calls, [['caffeinate', '-i', '-s', '-w', '4321']]);
  const other = fakeSpawn();
  assert.match(safety.keepAwake(4321, { platform: 'freebsd', env: {}, spawn: other.spawn, spawnSync: other.spawn }), /nothing to do/);
  const off = fakeSpawn();
  assert.match(safety.keepAwake(4321, { platform: 'darwin', env: { VERIFY_NO_CAFFEINATE: '1' }, spawn: off.spawn }), /off/);
  assert.match(safety.keepAwake(4321, { platform: 'linux', env: { VERIFY_NO_CAFFEINATE: '1' }, spawn: off.spawn, spawnSync: off.spawn }), /off/);
  assert.deepEqual([...other.calls, ...off.calls], []);
});

test('keepAwake on Linux: without systemd-inhibit, or when it is refused, the gate runs on and the line says so', () => {
  const awake = (result) => { const started = fakeSpawn(); const line = safety.keepAwake(1, { platform: 'linux', env: {}, spawn: started.spawn, spawnSync: () => result }); assert.deepEqual(started.calls, []); return line; };
  assert.match(awake({ status: null, error: Object.assign(new Error('spawnSync systemd-inhibit ENOENT'), { code: 'ENOENT' }) }), /no systemd-inhibit here, the machine may sleep/);
  assert.match(awake({ status: 1, stderr: 'Failed to inhibit: Access denied\n' }), /does not work here \(Failed to inhibit: Access denied\)/);
  assert.match(awake({ status: null, error: Object.assign(new Error('spawnSync systemd-inhibit ETIMEDOUT'), { code: 'ETIMEDOUT' }) }), /does not work here \(.*ETIMEDOUT\)/);
  assert.match(safety.keepAwake(1, { platform: 'linux', env: {}, spawnSync: () => ({ status: 0 }), spawn: () => { throw new Error('EAGAIN'); } }), /could not start systemd-inhibit \(EAGAIN\)/);
});

test('keepAwake on Linux: the lock is held while the gate lives and let go when it is killed', async () => {
  // a stand-in for systemd-inhibit: notes its options, then runs the command after them, as the real one does
  const bin = tmpDir('agentdesk-inhibit-');
  const seen = path.join(bin, 'seen');
  const pidFile = path.join(bin, 'pid');
  fs.writeFileSync(path.join(bin, 'systemd-inhibit'), `#!/bin/sh\necho "$*" >> "${seen}"\nwhile [ "\${1#--}" != "$1" ]; do shift; done\nif [ "$1" = cat ]; then echo $$ > "${pidFile}"; fi\nexec "$@"\n`, { mode: 0o755 });
  const script = `const s = require(${JSON.stringify(require.resolve('../plugin/monitor/lib/gate-safety'))}); console.log(s.keepAwake(process.pid, { platform: 'linux' })); setInterval(() => {}, 1000);`;
  const gate = spawn(process.execPath, ['-e', script], { env: { ...process.env, VERIFY_NO_CAFFEINATE: '', PATH: `${bin}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  gate.stdout.on('data', (chunk) => { out += chunk; });
  try {
    const holder = await waitFor(() => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || 0; } catch { return 0; } }, { what: 'the lock to be held' });
    await waitFor(() => out.includes('\n'), { what: 'the log line' });
    assert.equal(out.trim(), 'keep awake: systemd-inhibit --what=idle:sleep');
    assert.equal(alive(holder), true);
    gate.kill('SIGKILL');
    await waitFor(() => !alive(holder), { what: 'the lock to be let go' });
  } finally { gate.kill('SIGKILL'); }
  const lines = fs.readFileSync(seen, 'utf8').trim().split('\n');
  assert.deepEqual(lines.map((line) => line.split(' ').at(-1)), ['true', 'cat'], 'tried once, then held');
  for (const line of lines) assert.match(line, /^--what=idle:sleep --mode=block /);
});

test('keepAwake on Linux: a process that ends by itself is not held open by the lock', () => {
  const bin = tmpDir('agentdesk-inhibit-');
  fs.writeFileSync(path.join(bin, 'systemd-inhibit'), '#!/bin/sh\nwhile [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n', { mode: 0o755 });
  const script = `require(${JSON.stringify(require.resolve('../plugin/monitor/lib/gate-safety'))}).keepAwake(process.pid, { platform: 'linux' });`;
  const ended = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, VERIFY_NO_CAFFEINATE: '', PATH: `${bin}${path.delimiter}${process.env.PATH}` }, timeout: 20000 });
  assert.equal(ended.status, 0, String(ended.error || ended.stderr));
});

test('keepAwake: a spawn that throws is a log line, never a failed gate', () => {
  const line = safety.keepAwake(1, { platform: 'darwin', env: {}, spawn: () => { throw new Error('ENOENT'); } });
  assert.match(line, /could not start caffeinate \(ENOENT\)/);
});

// --- reflog ---
test('reflogSince: the entries written after the first look, newest first; none when nothing moved', () => {
  const before = ['HEAD@{100} aaa commit: first'];
  assert.deepEqual(safety.reflogSince(before, before), []);
  const after = ['HEAD@{300} aaa checkout: moving from x to main', 'HEAD@{200} bbb checkout: moving from main to x', ...before];
  assert.deepEqual(safety.reflogSince(before, after), after.slice(0, 2));
  assert.deepEqual(safety.reflogSince([], ['HEAD@{1} aaa commit: x']), ['HEAD@{1} aaa commit: x'], 'a reflog that started empty');
  assert.deepEqual(safety.reflogSince(before, []), [], 'no reflog at all (logAllRefUpdates off)');
});

test('describeReflog: oldest first, at most three, and how many more', () => {
  const entries = ['HEAD@{4} d reset: moving to HEAD', 'HEAD@{3} c checkout: moving from x to main', 'HEAD@{2} b commit: w', 'HEAD@{1} a checkout: moving from main to x'];
  assert.equal(safety.describeReflog(entries), 'commit: w; checkout: moving from x to main; reset: moving to HEAD; and 1 more');
});

// --- load wait ---
const clock = () => { let t = 0; return { now: () => t, sleep: (ms) => { t += ms; } }; };

test('waitForLoad: a quiet machine does not wait', () => {
  const c = clock();
  const result = safety.waitForLoad({ max: 10, waitMs: 600000, pollMs: 30000, load: () => 3, ...c });
  assert.deepEqual(result, { load: 3, waitedMs: 0, waited: false, gaveUp: false });
});

test('waitForLoad: a busy machine is checked every poll until the load falls', () => {
  const c = clock();
  const loads = [40, 30, 12, 8];
  const seen = [];
  const result = safety.waitForLoad({ max: 10, waitMs: 600000, pollMs: 30000, load: () => loads.shift(), onWait: (load) => seen.push(load), ...c });
  assert.deepEqual(result, { load: 8, waitedMs: 90000, waited: true, gaveUp: false });
  assert.deepEqual(seen, [40], 'told once');
});

test('waitForLoad: after the longest wait the gate runs anyway; a wait of 0 never waits', () => {
  const c = clock();
  const result = safety.waitForLoad({ max: 10, waitMs: 600000, pollMs: 30000, load: () => 25, ...c });
  assert.deepEqual(result, { load: 25, waitedMs: 600000, waited: true, gaveUp: true });
  let told = false;
  const none = safety.waitForLoad({ max: 10, waitMs: 0, pollMs: 30000, load: () => 25, onWait: () => { told = true; }, ...clock() });
  assert.deepEqual([none.waited, none.gaveUp, told], [false, true, false]);
});

test('waitForLoad with no limit: waits until it is quiet and says so again every remindMs', () => {
  const c = clock();
  const loads = Array.from({ length: 45 }, () => 20).concat([5]);
  const still = [];
  const result = safety.waitForLoad({ max: 10, waitMs: Infinity, pollMs: 30000, remindMs: 600000, load: () => loads.shift(), onStill: (load, ms) => still.push(ms), ...c });
  assert.deepEqual(result, { load: 5, waitedMs: 45 * 30000, waited: true, gaveUp: false });
  assert.deepEqual(still, [600000, 1200000]);
});

test('waitForLoad: busy() decides when given (the load guard holds a gate whatever the load)', () => {
  let holds = 3;
  const result = safety.waitForLoad({ max: 10, waitMs: Infinity, pollMs: 1000, load: () => 1, busy: () => holds-- > 0, ...clock() });
  assert.deepEqual([result.waited, result.waitedMs], [true, 2000]);
});

// TASK-672 (audit P4-F21): a limit on the load wait ended the load guard's hold too, and a limit of 0 did not wait for it at all.
test('waitForLoad: the limit does not end a wait that canGiveUp() refuses to give up, a limit of 0 included', () => {
  let held = 5; // the guard holds for five polls, far past the 1 s limit
  const result = safety.waitForLoad({ max: 10, waitMs: 1000, pollMs: 1000, load: () => 1, busy: () => held-- > 0, canGiveUp: () => false, ...clock() });
  assert.deepEqual([result.waited, result.gaveUp, result.waitedMs], [true, false, 4000]);
  let holds = 3;
  const zero = safety.waitForLoad({ max: 10, waitMs: 0, pollMs: 1000, load: () => 1, busy: () => holds-- > 0, canGiveUp: () => false, ...clock() });
  assert.deepEqual([zero.waited, zero.gaveUp, zero.waitedMs], [true, false, 2000]);
  const free = safety.waitForLoad({ max: 10, waitMs: 1000, pollMs: 1000, load: () => 25, canGiveUp: () => true, ...clock() });
  assert.equal(free.gaveUp, true, 'a wait for the load alone still ends at its limit');
});

// TASK-672 (audit P4-F22): a machine sleep counted as time waited: the limit ran out, the 30-minute card came at once.
test('waitForLoad: a turn that took far longer than the poll (a sleep) counts as one poll, for the limit, onStill and busy()', () => {
  let t = 0;
  let turn = 0;
  const sleep = (ms) => { turn += 1; t += turn === 2 ? 40 * 60000 : ms; }; // the second poll: the lid is closed for 40 minutes
  const waited = [];
  const loads = [25, 25, 25, 25, 5];
  const result = safety.waitForLoad({ max: 10, waitMs: 10 * 60000, pollMs: 30000, remindMs: 600000, load: () => loads.shift(), busy: (load, ms) => { waited.push(ms); return load > 10; }, now: () => t, sleep });
  assert.deepEqual([result.gaveUp, result.waitedMs], [false, 4 * 30000], 'four polls of awake time');
  assert.deepEqual(waited, [0, 0, 30000, 60000, 90000, 120000]);
});

// --- verify.js, end to end ---
const GATE_ENV = { VERIFY_NO_PREFLIGHT: '1' };
const flagProject = () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node wait-for-flag.js' } } } }, files: { 'wait-for-flag.js': FLAG_GATE } });
  endsWithTest(project.root);
  return project;
};
const checksOf = (project) => readJson(path.join(project.stateDir, 'checks.json'));
const logOf = (project, id) => fs.readFileSync(path.join(project.stateDir, 'logs', `${id}.log`), 'utf8');

test('a checkout that moved away and came back during the run fails the gate and names the moves', async () => {
  const project = flagProject();
  git(project.root, 'branch', 'side');
  const gate = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(() => checksOf(project).MAIN?.result === 'running', { what: 'the gate to start' });
  git(project.root, 'checkout', '-q', 'side');
  git(project.root, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(project.root, '.monitor', 'go'), '');
  const result = await gate.exited;
  assert.equal(result.status, 1, result.stdout);
  const check = checksOf(project).MAIN;
  assert.equal(check.result, 'failed');
  assert.match(check.note, /HEAD was moved during the gate .*checkout: moving from main to side; checkout: moving from side to main/);
  assert.deepEqual(readJson(path.join(project.stateDir, 'gate-cache.json')), {}, 'nothing cached');
});

test('a gate whose checkout nobody touched still passes, and its log says how it kept the machine awake', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  const result = runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(logOf(project, 'MAIN'), /^keep awake: /m);
});

test('the gate command runs at normal priority unless VERIFY_BACKGROUND_QOS=1, and the log says which', (t) => {
  const make = () => makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  const project = make();
  assert.equal(runScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV }).status, 0);
  assert.match(logOf(project, 'MAIN'), /^priority: normal \(background priority is opt-in/m);
  if (refused) return t.skip(refused); // the second half runs the real wrapper
  const low = make();
  assert.equal(runScript(low, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_BACKGROUND_QOS: '1' } }).status, 0);
  assert.match(logOf(low, 'MAIN'), /^priority: (background \(taskpolicy -b\)|nice -n 10)$/m);
});

test('a MAIN gate on a busy machine waits for the load, then runs anyway and says so', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  // any machine is "busy" above a load of 0.0001; wait at most 1 s, look every 0.2 s
  const result = runScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_LOAD_MAX: '0.0001', VERIFY_LOAD_WAIT_S: '1', VERIFY_LOAD_POLL_S: '0.2' } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /GATE-STEP waiting-for-load/);
  assert.match(result.stdout, /MAIN: waiting, load average .* is above 0\.0001/);
  assert.match(logOf(project, 'MAIN'), /^load wait: .*ran anyway after 1s/m);
});

test('a bad load setting ends the gate with exit code 2 and a message', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  for (const name of ['VERIFY_LOAD_MAX', 'VERIFY_LOAD_WAIT_S', 'VERIFY_LOAD_POLL_S']) {
    for (const value of ['soon', '-1']) {
      const result = runScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, [name]: value } });
      assert.equal(result.status, 2, `${name}=${value}: ${result.stderr}${result.stdout}`);
      assert.match(result.stderr, new RegExp(`${name.replace('VERIFY_', '')} must be `));
    }
  }
});

// Every gate waits for the load (TASK-498): a task gate on a lane without the machine lock too.
test('a task gate on a lane without the machine lock waits for the load too, and keeps its place meanwhile', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js', machineLock: false } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  const result = runScript(project, 'verify.js', ['TASK-7'], { env: { ...GATE_ENV, VERIFY_LOAD_MAX: '0.0001', VERIFY_LOAD_WAIT_S: '1', VERIFY_LOAD_POLL_S: '0.2' } });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /GATE-STEP waiting-for-load/);
  assert.match(logOf(project, 'TASK-7'), /^load wait: .*ran anyway after 1s/m);
  const feed = fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8');
  assert.match(feed, /TASK-7 (waits for the load to fall before its tests start|ينتظر انخفاض الحمل)/, 'the feed says why');
  assert.equal(fs.existsSync(path.join(project.stateDir, 'locks', 'id-TASK-7.queued')), false, 'the queued mark is gone after the wait');
});

test('while the load guard holds the project a TASK gate waits, a MAIN gate does not', () => {
  const make = () => makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js', machineLock: false } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  const hold = (project) => { fs.mkdirSync(project.stateDir, { recursive: true }); fs.writeFileSync(path.join(project.stateDir, 'load-guard.json'), JSON.stringify({ active: true, step: 1, updatedAt: new Date().toISOString() })); };
  const task = make();
  hold(task);
  // the guard file goes stale (30 s) about 3 s from now: the hold ends then. The 1 s limit of the load wait does not end it (TASK-672, P4-F21)
  fs.writeFileSync(path.join(task.stateDir, 'load-guard.json'), JSON.stringify({ active: true, step: 1, updatedAt: new Date(Date.now() - 27000).toISOString() }));
  const began = Date.now();
  const held = runScript(task, 'verify.js', ['TASK-7'], { env: { ...GATE_ENV, VERIFY_LOAD_MAX: '0', VERIFY_LOAD_WAIT_S: '1', VERIFY_LOAD_POLL_S: '0.2' } });
  assert.equal(held.status, 0, held.stderr + held.stdout);
  assert.match(held.stdout, /TASK-7: waiting, the monitor holds new gates while the load is in danger/);
  assert.ok(Date.now() - began >= 2500, 'held until the guard let go, past the 1 s limit');
  assert.doesNotMatch(held.stdout, /ran anyway/);
  const main = make();
  hold(main);
  const free = runScript(main, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_LOAD_MAX: '0', VERIFY_LOAD_WAIT_S: '30' } });
  assert.equal(free.status, 0, free.stderr + free.stdout);
  assert.doesNotMatch(free.stdout, /waiting-for-load/);
});

test('a gate records its test group for the load guard while it runs, and removes it at the end', async () => {
  const project = flagProject();
  const gate = startScript(project, 'verify.js', ['TASK-3'], { env: GATE_ENV });
  const dir = path.join(project.stateDir, 'run', 'tests');
  await waitFor(() => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.json')), { what: 'the record of the test group' });
  const entry = readJson(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.json'))));
  assert.deepEqual([entry.kind, entry.task, entry.group, entry.owner > 1, entry.root > 1], ['gate', 'TASK-3', true, true, true]);
  fs.writeFileSync(path.join(project.root, '.monitor', 'go'), '');
  await gate.exited;
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.json')), []);
});

test('a gate waits for the load before it takes the machine lock: a run of another project is never kept off the machine by a waiting gate', async () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js', machineLock: true } } } }, files: { 'gate.js': 'process.exit(0);\n' } });
  const gate = startScript(project, 'verify.js', ['MAIN'], { env: { ...GATE_ENV, VERIFY_LOAD_MAX: '0.0001', VERIFY_LOAD_WAIT_S: '3', VERIFY_LOAD_POLL_S: '0.2' } });
  await waitFor(() => checksOf(project).MAIN?.wait?.layer === 'load', { what: 'the gate to wait for the load' });
  const holderFile = path.join(process.env.AGENTDESK_HOME, 'locks', 'heavy.holder.json');
  const holder = fs.existsSync(holderFile) ? fs.readFileSync(holderFile, 'utf8') : '';
  assert.doesNotMatch(holder, new RegExp(path.basename(project.root)), 'the machine lock is not held during the load wait');
  const result = await gate.exited;
  assert.equal(result.status, 0, result.stdout);
});

test('paused time is no part of the recorded seconds; a pause no live monitor stands behind is undone by the gate itself', async () => {
  const project = flagProject();
  const gate = startScript(project, 'verify.js', ['TASK-3'], { env: GATE_ENV });
  const dir = path.join(project.stateDir, 'run', 'tests');
  await waitFor(() => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.json')), { what: 'the record of the test group' });
  const file = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.json')));
  // a stale mark first (no guard file): the gate takes it away by itself
  fs.writeFileSync(`${file}.paused`, 'x');
  await waitFor(() => !fs.existsSync(`${file}.paused`), { what: 'the gate to drop a mark no monitor stands behind' });
  assert.match(logOf(project, 'TASK-3'), /load guard: the monitor that paused these tests is gone; they go on/);
  // then a pause held by a live monitor (fresh guard file), for about 2 s; the tests are not really stopped here: only the count is checked
  const guard = path.join(project.stateDir, 'load-guard.json');
  const keepFresh = setInterval(() => fs.writeFileSync(guard, JSON.stringify({ active: true, step: 2, updatedAt: new Date().toISOString() })), 200);
  fs.writeFileSync(guard, JSON.stringify({ active: true, step: 2, updatedAt: new Date().toISOString() }));
  fs.writeFileSync(`${file}.paused`, 'x');
  await new Promise((resolve) => setTimeout(resolve, 2200));
  fs.rmSync(`${file}.paused`);
  clearInterval(keepFresh);
  fs.rmSync(guard);
  fs.writeFileSync(path.join(project.root, '.monitor', 'go'), '');
  await gate.exited;
  const check = checksOf(project)['TASK-3'];
  assert.ok(check.pausedSeconds >= 1.5, `pausedSeconds ${check.pausedSeconds}`);
});

test('a test run inside a gate\'s lane is told so (AGENTDESK_GATE_RUN), so it does not record itself apart from the gate', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'node gate.js' } } } }, files: { 'gate.js': "require('fs').writeFileSync('seen', process.env.AGENTDESK_GATE_RUN || '');\n" } });
  assert.equal(runScript(project, 'verify.js', ['TASK-4'], { env: GATE_ENV }).status, 0);
  assert.equal(fs.readFileSync(path.join(project.root, 'seen'), 'utf8'), 'TASK-4');
});

test('a check command that cannot be started says why in the terminal, not only in the log', () => {
  const project = makeProject({ withGit: true, config: { gate: { lanes: { full: { command: 'agentdesk-no-such-program' } } } } });
  const run = runScript(project, 'verify.js', ['TASK-4'], { env: GATE_ENV });
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /TASK-4: could not start the gate command: spawn agentdesk-no-such-program ENOENT/);
});

test('one full gate at a time: a full gate in another checkout of the project waits for the running one', async () => {
  const project = flagProject();
  const worktree = path.join(project.root, '..', `${path.basename(project.root)}-wt`);
  git(project.root, 'worktree', 'add', '-q', worktree, '-b', 'task-2');
  endsWithTest(worktree);
  const first = startScript(project, 'verify.js', ['MAIN'], { env: GATE_ENV });
  await waitFor(() => checksOf(project).MAIN?.result === 'running', { what: 'the first gate to start' });
  const second = startScript(project, 'verify.js', ['TASK-2', worktree], { env: { ...GATE_ENV, VERIFY_LOCK_WAIT_S: '30' } });
  // the machine lock comes before the full lane, so the second one waits there first; either way it does not run beside the first
  await waitFor(() => /waiting, another gate is running for the full lane|waiting for the machine: temp \(MAIN, full lane\)/.test(second.output()), { what: 'the second gate to wait' });
  assert.equal(checksOf(project)['TASK-2']?.startedAt, undefined, 'it has not started its tests');
  // the waiting line says a local clock time, never a raw ISO time
  assert.match(second.output(), /since \d\d:\d\d\b/);
  assert.doesNotMatch(second.output(), /since \d{4}-/);
  fs.writeFileSync(path.join(project.root, '.monitor', 'go'), '');
  assert.equal((await first.exited).status, 0);
  fs.mkdirSync(path.join(worktree, '.monitor'), { recursive: true });
  fs.writeFileSync(path.join(worktree, '.monitor', 'go'), '');
  const result = await second.exited;
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

// --- node_modules in a fresh worktree ---
const { ensureNodeModules } = require('../plugin/monitor/lib/gate-preflight');
const nodeModulesFixture = ({ mainModules = true, deps = true } = {}) => {
  const root = tmpDir('nm-');
  const main = path.join(root, 'app');
  const worktree = path.join(root, 'worktrees', 'TASK-1');
  const pkg = JSON.stringify(deps ? { devDependencies: { x: '1' } } : { scripts: { test: 'true' } });
  for (const dir of [main, worktree]) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'package.json'), pkg); }
  if (mainModules) fs.mkdirSync(path.join(main, 'node_modules', 'x'), { recursive: true });
  return { root, main, worktree };
};

test('ensureNodeModules: a worktree without node_modules gets a relative link to the main checkout\'s', () => {
  const { root, main, worktree } = nodeModulesFixture();
  const result = ensureNodeModules({ target: worktree, mainRepo: main });
  assert.equal(result.ok, true);
  assert.match(result.line, /worktree has no node_modules; linked to .*app\/node_modules/);
  assert.equal(fs.readlinkSync(path.join(worktree, 'node_modules')), path.join('..', '..', 'app', 'node_modules'));
  assert.ok(fs.existsSync(path.join(worktree, 'node_modules', 'x')));
  assert.deepEqual(ensureNodeModules({ target: worktree, mainRepo: main }), { ok: true, line: '' }, 'second run: nothing to do');
  fs.rmSync(root, { recursive: true, force: true });
});

// TASK-644 (A4-13): a merge that changes a dependency passed against the old modules and was recorded as a pass of that commit
test('ensureNodeModules for a merge: a package-lock.json that differs (or is on one side only) links nothing and stops the gate', () => {
  const { root, main, worktree } = nodeModulesFixture();
  fs.writeFileSync(path.join(main, 'package-lock.json'), '{"v":1}\n');
  fs.writeFileSync(path.join(worktree, 'package-lock.json'), '{"v":2}\n');
  const refused = ensureNodeModules({ target: worktree, mainRepo: main, merge: true });
  assert.equal(refused.ok, false);
  assert.match(refused.line, /package-lock\.json differs from the one in .*app/);
  assert.equal(fs.existsSync(path.join(worktree, 'node_modules')), false, 'nothing linked');
  assert.equal(ensureNodeModules({ target: worktree, mainRepo: main }).ok, true, 'a task gate still links, with a note');
  fs.rmSync(path.join(worktree, 'node_modules'));
  fs.rmSync(path.join(main, 'package-lock.json'));
  assert.equal(ensureNodeModules({ target: worktree, mainRepo: main, merge: true }).ok, false, 'a lock file the main checkout does not have');
  fs.writeFileSync(path.join(main, 'package-lock.json'), '{"v":2}\n');
  assert.equal(ensureNodeModules({ target: worktree, mainRepo: main, merge: true }).ok, true, 'the same lock file: linked');
  fs.rmSync(root, { recursive: true, force: true });
});

test('ensureNodeModules: the link never makes the worktree dirty: /node_modules goes into the shared info/exclude once (0.2.41)', () => {
  const { execFileSync } = require('child_process');
  const { root, main, worktree } = nodeModulesFixture();
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8' });
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n');
  git(main, 'init', '-q'); git(main, 'add', '-A'); git(main, 'commit', '-qm', 'init');
  fs.rmSync(worktree, { recursive: true, force: true });
  git(main, 'worktree', 'add', '-q', worktree);
  assert.equal(ensureNodeModules({ target: worktree, mainRepo: main }).ok, true);
  assert.equal(git(worktree, 'status', '--porcelain'), '', 'the link is not listed as an untracked file');
  ensureNodeModules({ target: worktree, mainRepo: main });
  const exclude = fs.readFileSync(path.join(main, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((line) => line === '/node_modules').length, 1, 'added once');
  fs.rmSync(root, { recursive: true, force: true });
});

test('ensureNodeModules: fails fast when there is nothing to link; leaves projects without dependencies alone', () => {
  const none = nodeModulesFixture({ mainModules: false });
  const result = ensureNodeModules({ target: none.worktree, mainRepo: none.main });
  assert.equal(result.ok, false);
  assert.match(result.line, /has no node_modules and .* has none to link: run npm ci/);
  assert.equal(ensureNodeModules({ target: none.main, mainRepo: none.main }).ok, false, 'the main checkout itself');
  const plain = nodeModulesFixture({ mainModules: false, deps: false });
  assert.deepEqual(ensureNodeModules({ target: plain.worktree, mainRepo: plain.main }), { ok: true, line: '' });
  for (const { root } of [none, plain]) fs.rmSync(root, { recursive: true, force: true });
});
