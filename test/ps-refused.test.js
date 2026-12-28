// The server where `ps` does not work (a command sandbox, a locked-down computer): it starts and answers, what it shows about processes is
// unknown, and unknown is never taken for "no process is there". Stand-ins for `ps` only; the real one is not touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { execFileSync, spawnSync, spawn } = require('child_process');
const { MONITOR_DIR, PLUGIN_DIR, makeProject, runScript, startScript, projectEnv, tmpDir, readJson, sleep, waitFor } = require('./helpers');
const { RUN_LIVES_MS } = require('../plugin/monitor/lib/credit-claims');
const i18n = require('../plugin/monitor/i18n');
const { pidSpace, pidAlive, inspectPids } = require('../plugin/monitor/lib/file-lock');
const { makeTools } = require('./support/credit-tools');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// A project with a gate lock of this very process, so that the server has a pid to ask `ps` about.
const projectWithGate = async () => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, net: false } });
  const locks = path.join(project.stateDir, 'locks');
  fs.mkdirSync(locks, { recursive: true });
  fs.writeFileSync(path.join(locks, 'id-TASK-1.lock'), JSON.stringify({ pid: process.pid, space: pidSpace(), procStart: 'Wed Nov 18 22:00:00 2026', task: 'TASK-1', at: new Date().toISOString() }));
  return { project, base: `http://127.0.0.1:${port}` };
};

const answersWithProcessesUnknown = async (base) => {
  const state = await waitFor(async () => { try { const res = await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(3000) }); return res.ok && res.json(); } catch { return null; } }, { what: 'the state', timeoutMs: 20000 });
  assert.equal(state.machine.heavyLocalWork, null, 'unknown, not "nothing runs"');
  assert.deepEqual(state.machine.gateIds, ['TASK-1'], 'a gate that cannot be checked is not hidden');
};

// What stands in the only folder of PATH that has a `ps`.
const STAND_INS = {
  'fails': (ps) => fs.writeFileSync(ps, '#!/bin/sh\necho "ps: Operation not permitted" >&2\nexit 1\n', { mode: 0o755 }),
  'may not be executed': (ps) => fs.writeFileSync(ps, '#!/bin/sh\nexit 0\n', { mode: 0o644 }),
  'cannot be started at all': (ps) => fs.symlinkSync('ps', ps), // a link to itself: execFile throws at once, as under a sandbox
  'hangs': (ps) => fs.writeFileSync(ps, '#!/bin/sh\nexec /bin/sleep 20\n', { mode: 0o755 }),
};
const OTHER_STAND_INS = {
  'says nothing': (ps) => fs.writeFileSync(ps, '#!/bin/sh\nexit 0\n', { mode: 0o755 }),
  'prints other words': (ps) => fs.writeFileSync(ps, '#!/bin/sh\necho "ps: no answer today"\nexit 1\n', { mode: 0o755 }),
  'answers late': (ps) => fs.writeFileSync(ps, '#!/bin/sh\nsaid=$(/bin/ps "$@")\n/bin/sleep 4\necho "$said"\n', { mode: 0o755 }),
};
const linkTool = (bin, tool) => fs.symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), path.join(bin, tool));
const onPathWith = (standIn) => {
  const bin = tmpDir('agentdesk-ps-');
  for (const tool of ['git', 'lsof']) linkTool(bin, tool);
  ({ ...STAND_INS, ...OTHER_STAND_INS })[standIn](path.join(bin, 'ps'));
  return bin;
};

for (const standIn of Object.keys(STAND_INS)) {
  test(`the server answers where ps ${standIn}`, async (t) => {
    const { project, base } = await projectWithGate();
    const server = startScript(project, 'server.js', [], { env: { PATH: onPathWith(standIn) } });
    t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
    await answersWithProcessesUnknown(base);
    if (standIn !== 'hangs') return;
    // past the next looks at the machine: none of them may hold the server up
    for (let i = 0; i < 24; i += 1) {
      const began = Date.now();
      await (await fetch(`${base}/api/whoami`, { signal: AbortSignal.timeout(3000) })).json();
      assert.ok(Date.now() - began < 2000, `an answer took ${Date.now() - began} ms`);
      await sleep(500);
    }
  });
}

const SANDBOX = ['-p', '(version 1)(allow default)(deny process-exec (literal "/bin/ps"))'];
const hasSandbox = process.platform === 'darwin' && spawnSync('/usr/bin/sandbox-exec', [...SANDBOX, '/usr/bin/true']).status === 0;
test('the server answers inside a macOS sandbox that refuses ps', { skip: !hasSandbox && 'no sandbox-exec here' }, async (t) => {
  const { project, base } = await projectWithGate();
  const child = spawn('/usr/bin/sandbox-exec', [...SANDBOX, process.execPath, path.join(MONITOR_DIR, 'server.js')], { cwd: project.root, env: projectEnv(project), stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('close', resolve));
  t.after(async () => { child.kill('SIGTERM'); await exited; });
  await answersWithProcessesUnknown(base);
});

test('a run on Console credit keeps its task while ps says nothing about its server', async (t) => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const stateDir = tmpDir('agentdesk-claim-');
  const at = new Date(Date.now() - 20 * 60 * 1000).toISOString(); // quiet for long: only then `ps` is asked
  fs.writeFileSync(path.join(stateDir, 'agents.json'), JSON.stringify({ 'credit-ab': { id: 'credit-ab', task: 'TASK-7', status: 'working', credit: true, serverPid: other.pid, startedAt: at, updatedAt: at } }));
  const script = `require(process.env.LIB_FILE).closeLost(process.env.STATE_DIR)`;
  const done = spawnSync(process.execPath, ['--require', path.join(__dirname, 'support', 'ps-blocked.js'), '-e', script], { env: { ...process.env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-claims'), STATE_DIR: stateDir }, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(readJson(path.join(stateDir, 'agents.json'))['credit-ab'].status, 'working');
});

test('a run on Console credit that is past its life does not keep its task because ps says nothing', async (t) => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const stateDir = tmpDir('agentdesk-claim-');
  const at = new Date(Date.now() - RUN_LIVES_MS - 60 * 1000).toISOString();
  fs.writeFileSync(path.join(stateDir, 'agents.json'), JSON.stringify({ 'credit-ab': { id: 'credit-ab', task: 'TASK-7', status: 'working', credit: true, serverPid: other.pid, startedAt: at, updatedAt: at } }));
  const script = `require(process.env.LIB_FILE).closeLost(process.env.STATE_DIR)`;
  const done = spawnSync(process.execPath, ['--require', path.join(__dirname, 'support', 'ps-blocked.js'), '-e', script], { env: { ...process.env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-claims'), STATE_DIR: stateDir }, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  assert.equal(readJson(path.join(stateDir, 'agents.json'))['credit-ab'].status, 'stopped');
});

// ---- what a run on Console credit holds, for the server and for the coordinator's hook ----

const runningProgram = (t) => { const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); t.after(() => child.kill('SIGKILL')); return child; };
// The row of a run of another server, quiet for long: only then `ps` is asked.
const quietRow = (stateDir, serverPid, startedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString(), more = {}) => {
  const updatedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'agents.json'), JSON.stringify({ 'credit-ab': { id: 'credit-ab', role: 'executor', task: 'TASK-7', status: 'working', credit: true, serverPid, startedAt, updatedAt, ...more } }));
};
const statusIn = (stateDir) => readJson(path.join(stateDir, 'agents.json'))['credit-ab'].status;
const withClaims = (stateDir, code, bin) => spawnSync(process.execPath, ['-e', `const claims = require(process.env.LIB_FILE); const dir = process.env.STATE_DIR; ${code}`], { env: { ...process.env, PATH: bin, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-claims'), STATE_DIR: stateDir }, encoding: 'utf8' });

test('a ps that hangs does not hold the server up while it looks at a quiet run on Console credit, and the run keeps its task', async (t) => {
  const { project, base } = await projectWithGate();
  quietRow(project.stateDir, runningProgram(t).pid);
  const server = startScript(project, 'server.js', [], { env: { PATH: onPathWith('hangs') } });
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; });
  await waitFor(async () => { try { return (await fetch(`${base}/api/whoami`, { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 8000 }); // as long as `start` waits
  for (let i = 0; i < 40; i += 1) { // past the next look, 15 seconds after the first
    const began = Date.now();
    await (await fetch(`${base}/api/whoami`, { signal: AbortSignal.timeout(3000) })).json();
    assert.ok(Date.now() - began < 2000, `an answer took ${Date.now() - began} ms`);
    await sleep(500);
  }
  assert.equal(statusIn(project.stateDir), 'working');
});

test('while ps hangs the server takes no task from a quiet run, and says so at once', (t) => {
  const project = makeProject();
  quietRow(project.stateDir, runningProgram(t).pid);
  const began = Date.now();
  const taken = withClaims(project.stateDir, `console.log(claims.takeTask(dir, { id: 'cd', task: 'TASK-7', model: 'sonnet' }))`, onPathWith('hangs'));
  assert.equal(taken.stdout, 'false\n', taken.stderr);
  assert.ok(Date.now() - began < 4000, 'no ps is waited for in place');
});

test('while ps hangs the hook still refuses an agent on the task of a quiet run, before Claude Code ends the hook', (t) => {
  const project = makeProject({ withGit: true });
  quietRow(project.stateDir, runningProgram(t).pid);
  const { hooks } = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'));
  const { timeout } = hooks.PreToolUse.flatMap((entry) => entry.hooks).find(({ command }) => command.includes('record-agent.js'));
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1', session_id: 's1', cwd: project.root, tool_input: { description: 'TASK-7 build it', subagent_type: 'general-purpose', prompt: 'x' } };
  const hook = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'hooks', 'record-agent.js')], { cwd: project.root, env: projectEnv(project, { PATH: onPathWith('hangs') }), input: JSON.stringify(event), encoding: 'utf8', timeout: timeout * 1000, killSignal: 'SIGKILL' });
  assert.equal(hook.error, undefined, 'the hook was ended and refused nothing');
  assert.equal(JSON.parse(hook.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

// The hook's look with `ps` answered inside the process: no program is started, so what is counted and timed does not depend on how busy the
// machine is. A `ps` that hangs takes all the time it was given, on a clock that only it moves.
const LOOK = `const childProcess = require('child_process'); const { execFileSync } = childProcess;
let clock = Date.now(); Date.now = () => clock;
const asked = [];
childProcess.execFileSync = (file, args, options) => {
  if (file !== 'ps') return execFileSync(file, args, options);
  const pid = Number(args.at(-1));
  asked.push(pid);
  if (!process.env.PS_HANGS) return pid + ' 1 00:01 0.0 0 node';
  clock += options.timeout;
  throw new Error('spawnSync ps ETIMEDOUT');
};
const began = clock; const row = require(process.env.LIB_FILE).creditRunOn(JSON.parse(process.env.ROWS), ['TASK-7']);
console.log(JSON.stringify({ found: row && row.id, asked, waited: clock - began }));`;

test('the hook waits for ps once in all, not once for each quiet run, and asks about each server once', (t) => {
  const long = new Date(Date.now() - RUN_LIVES_MS - 60 * 1000).toISOString(); // past the life of a run: each of them is asked about
  const [one, two, three] = [runningProgram(t), runningProgram(t), runningProgram(t)].map(({ pid }) => pid);
  const rows = Object.fromEntries([one, one, two, three].map((serverPid, i) => [`credit-${i}`, { id: `credit-${i}`, task: 'TASK-7', status: 'working', credit: true, serverPid, startedAt: long, updatedAt: long }]));
  const look = (env) => {
    const done = spawnSync(process.execPath, ['-e', LOOK], { env: { ...process.env, ...env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-claims'), ROWS: JSON.stringify(rows) }, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  assert.deepEqual(look({ PS_HANGS: '1' }), { found: null, asked: [one], waited: 3000 }, 'the first question takes all the time: no other is put');
  assert.deepEqual(look(), { found: null, asked: [one, two, three], waited: 0 }, 'they began after their rows');
});

test('an answer of ps that says nothing about the server, or comes late, takes no task from a run', (t) => {
  const { pid } = runningProgram(t);
  const words = tmpDir('agentdesk-claim-');
  quietRow(words, pid);
  assert.equal(withClaims(words, 'claims.closeLost(dir)', onPathWith('prints other words')).status, 0);
  assert.equal(statusIn(words), 'working', 'words that are no age');
  const late = tmpDir('agentdesk-claim-');
  quietRow(late, pid, new Date().toISOString());
  assert.equal(withClaims(late, 'claims.closeLost(dir)', onPathWith('answers late')).status, 0);
  assert.equal(statusIn(late), 'working', 'the wait for ps does not make the server look younger');
});

test('a review or a fix has a life of its own: a task that began long ago keeps its row while ps says nothing, until that step is over too', (t) => {
  const { pid } = runningProgram(t);
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  for (const [stepAt, status] of [[ago(20 * 60 * 1000), 'working'], [ago(RUN_LIVES_MS + 60 * 1000), 'stopped']]) {
    const stateDir = tmpDir('agentdesk-claim-');
    quietRow(stateDir, pid, ago(3 * RUN_LIVES_MS), { stepAt });
    assert.equal(withClaims(stateDir, 'claims.closeLost(dir)', onPathWith('prints other words')).status, 0);
    assert.equal(statusIn(stateDir), status);
  }
});

// ---- the key of a run ----

const RUN = `const childProcess = require('child_process'); const { execFile } = childProcess;
if (process.env.PS_HANGS) childProcess.execFile = (file, args, ...rest) => (file === '/bin/ps' ? execFile('/bin/sleep', ['60'], ...rest) : execFile(file, args, ...rest));
const { root, claude, key } = JSON.parse(process.env.RUN_FACTS);
const run = require(process.env.LIB_FILE).startRun({ claude, key, model: 'sonnet', capUsd: 0.5, prompt: 'the task', repo: root, worktreesDir: root + '/worktrees', base: 'main', task: 'TASK-7', id: 'ab12cd34', extraEnv: { FAKE_PLAN: 'done' } });
run.done.then((result) => console.log(JSON.stringify(result)));`;
for (const [how, { program = [], env = {}, outcome }] of Object.entries({
  'answers': { outcome: 'done' },
  'is refused by a sandbox': { program: ['/usr/bin/sandbox-exec', ...SANDBOX], outcome: 'no-key-given' },
  'hangs': { env: { PS_HANGS: '1' }, outcome: 'no-key-given' }, // after the looks again with more time (LOOK_ALL_MS in key-channel.js)
})) {
  test(`a run on Console credit where ps ${how} ends as "${outcome}"`, { skip: !hasSandbox && 'no sandbox-exec here', timeout: 180000 }, () => {
    const project = makeProject({ withGit: true });
    const tools = makeTools(tmpDir());
    const key = `sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`;
    const [file, ...args] = [...program, process.execPath, '-e', RUN];
    const done = spawnSync(file, args, { env: { ...process.env, ...env, LIB_FILE: path.join(MONITOR_DIR, 'lib', 'credit-run'), RUN_FACTS: JSON.stringify({ root: project.root, claude: tools.claude, key }) }, encoding: 'utf8', timeout: 150000 });
    assert.deepEqual([done.status, done.stderr], [0, ''], 'it ends, with no error that nobody handles');
    const result = JSON.parse(done.stdout);
    assert.equal(result.outcome, outcome);
    assert.equal(tools.calls('claude').length, 1);
    if (outcome !== 'done') assert.deepEqual([result.changed, result.spentUsd, fs.readdirSync(path.join(project.root, 'worktrees'))], [[], 0, []], 'nothing done, nothing spent, nothing left');
  });
}

// ---- start, stop, restart and status ----

const psWorks = inspectPids([process.pid]).size > 0;
const needsPs = { skip: !psWorks && 'ps is blocked here (sandbox)' };
const startedMonitor = async (t) => {
  const project = makeProject({ withGit: true, config: { port: await freePort(), net: false, openInBrowser: false } });
  t.after(() => runScript(project, 'control.js', ['stop']));
  assert.match(runScript(project, 'control.js', ['start']).stdout, /server started[\s\S]*janitor watcher started/);
  const records = () => ['server', 'janitor'].map((name) => readJson(path.join(project.stateDir, 'run', `${name}.json`), null));
  return { project, records };
};
const HIDDEN = /outside the (?:command )?sandbox/;
const REASONS = { 'fails': HIDDEN, 'says nothing': HIDDEN, 'cannot be started at all': HIDDEN, 'hangs': /`ps` did not answer within 5 seconds: run this command again/ };

for (const [standIn, reason] of Object.entries(REASONS)) {
  test(`with a monitor that runs, no command stops it or starts another where ps ${standIn}, and each says why`, needsPs, async (t) => {
    const { project, records } = await startedMonitor(t);
    const before = records();
    const bin = onPathWith(standIn);
    const [status, start, stop, restart] = await Promise.all(['status', 'start', 'stop', 'restart'].map((verb) => startScript(project, 'control.js', [verb], { env: { PATH: bin } }).exited));
    assert.deepEqual([status.status, start.status, stop.status, restart.status], [0, 0, 1, 1]);
    assert.match(status.stdout, new RegExp(`server: +running \\(pid ${before[0].pid}\\)\\njanitor: +pid ${before[1].pid} cannot be checked`));
    assert.match(start.stdout, new RegExp(`server already running \\(pid ${before[0].pid}\\)\\njanitor watcher not started: pid ${before[1].pid} from an earlier start cannot be checked`));
    assert.match(start.stdout, reason);
    for (const { stderr } of [stop, restart]) {
      assert.match(stderr, /server: NOT stopped[^\n]*\njanitor: NOT stopped/);
      for (const line of stderr.split('\n').slice(0, 2)) assert.match(line, reason);
    }
    assert.match(restart.stderr, /not restarted: the old server is still the one that serves/);
    assert.deepEqual([records(), before.map(({ pid }) => pidAlive(pid))], [before, [true, true]]);
  });
}

test('a ps that hangs only for the question about the janitor does not make it look gone: no second one starts, and its record stays', needsPs, async (t) => {
  const { project, records } = await startedMonitor(t);
  const [, janitor] = records();
  t.after(() => { if (pidAlive(janitor.pid)) process.kill(janitor.pid, 'SIGTERM'); });
  const bin = tmpDir('agentdesk-ps-');
  for (const tool of ['git', 'lsof']) linkTool(bin, tool);
  fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\ncase " $* " in *[\\ ,]${janitor.pid}[\\ ,]*) exec /bin/sleep 20;; esac\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  const run = (verb) => runScript(project, 'control.js', [verb], { env: { PATH: bin } });
  const why = (verb) => `could not be checked, \`ps\` gave no answer about it: run \`${verb}\` again`;
  assert.ok(run('status').stdout.includes(`pid ${janitor.pid} ${why('status')}`));
  assert.ok(run('start').stdout.includes(`janitor watcher not started: pid ${janitor.pid} from an earlier start ${why('start')}`));
  assert.deepEqual(records()[1], janitor);
  const stopped = run('stop');
  assert.equal(stopped.status, 1);
  assert.ok(stopped.stderr.includes(`janitor: NOT stopped, pid ${janitor.pid} ${why('stop')}`));
  assert.deepEqual([records()[1], pidAlive(janitor.pid)], [janitor, true]);
});

test('where ps says nothing the recorded port decides: a server that listens nowhere is no reason not to start, one that may be there is', needsPs, async (t) => {
  const project = makeProject({ withGit: true, config: { port: await freePort(), net: false, openInBrowser: false } });
  t.after(() => runScript(project, 'control.js', ['stop']));
  const { pid } = runningProgram(t);
  const file = path.join(project.stateDir, 'run', 'server.json');
  const record = (facts) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ pid, space: pidSpace(), procStart: 'x', script: 'server.js', startedAt: new Date(Date.now() - 3600 * 1000).toISOString(), ...facts })); };
  const start = () => runScript(project, 'control.js', ['start'], { env: { PATH: onPathWith('fails') } });
  record({});
  const unknown = start();
  assert.equal(unknown.status, 1, unknown.stdout);
  assert.match(unknown.stderr, new RegExp(`this project's monitor may still run\\. The recorded pid ${pid} cannot be checked .*Nothing was started`));
  assert.equal(readJson(file).pid, pid);
  record({ port: await freePort() });
  const stop = runScript(project, 'control.js', ['stop'], { env: { PATH: onPathWith('fails') } });
  assert.match(stop.stdout, /server: not running/);
  assert.equal(readJson(file).pid, pid, 'the process is not proven to be gone: its record stays');
  const started = start();
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /server started/);
});

test('the page says that what runs here is unknown, not that the machine is unused', () => {
  const html = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'index.html'), 'utf8');
  const code = html.slice(html.indexOf('/* where-icon:begin */'), html.indexOf('// The internet-connection part of the chip'));
  const tipFor = (heavyLocalWork) => {
    const pill = { dataset: {}, setAttribute: () => {} };
    const icon = { dataset: {}, getAttribute: () => '', setAttribute: () => {} };
    const tx = (key, vars) => i18n.translate('en', key, vars);
    vm.runInNewContext(`${code}; updateWherePill();`, { tx, txn: tx, gates: null, lastState: { machine: { platform: 'darwin', heavyLocalWork } }, workingAgents: () => [], $: (id) => (id === 'sp-where' ? pill : icon) });
    return pill.dataset.tip;
  };
  assert.match(tipFor(null), /Unknown what runs on this machine \(macOS\)/);
  assert.match(tipFor({}), /Not in use: this machine \(macOS\)/);
});

test('start with a record that names no port, about a pid ps says nothing of: the refusal names the way out', async (t) => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const project = makeProject({ config: { port: await freePort() } });
  const file = path.join(project.stateDir, 'run', 'server.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pid: other.pid, procStart: 'Wed Nov 18 22:00:00 2026', script: 'server.js' }));
  const out = runScript(project, 'control.js', ['start'], { env: { PATH: onPathWith('says nothing') } });
  t.after(() => runScript(project, 'control.js', ['stop']));
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stderr, new RegExp(`pid ${other.pid} is not this project's monitor, delete .*server\\.json`));
});
