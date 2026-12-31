// What AgentDesk gets wrong when it assumes a Mac: cut user names, subreapers, containers with their own process numbers, tools that are
// not installed, file watches that follow a file instead of its name. Runs on every platform; the Linux facts are fed in where needed.
delete process.env.AGENTDESK_CONFIG; // it beats MONITOR_CONFIG: one from the shell or a gate would replace the fixture (TASK-599)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { makeProject, runScript, tmpDir, git, readJson, waitFor, sleep, PLUGIN_DIR, aloneDir, projectEnv, freshPort } = require('./helpers');
const rules = require('../plugin/monitor/lib/janitor-rules');
const fileLock = require('../plugin/monitor/lib/file-lock');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const { toolProblem, gitProblem } = require('../plugin/monitor/lib/system-tools');
const { watchTree } = require('../plugin/monitor/lib/watch-tree');
const { nodeProblem } = require('../plugin/monitor/lib/node-version');

const psWorks = fileLock.inspectPids([process.pid]).size > 0;
const needsPs = { skip: !psWorks && 'ps is blocked here (sandbox)' };
const DEAD_PID = 2 ** 22 + 777;

// A PATH with only the named tools of this machine, plus stand-ins: { ps: '<sh script>' }.
const pathWith = (tools, fakes = {}) => {
  const dir = tmpDir('path-');
  for (const tool of tools) {
    const real = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(dir, tool), `#!/bin/sh\nexec ${real} "$@"\n`, { mode: 0o755 });
  }
  for (const [tool, body] of Object.entries(fakes)) fs.writeFileSync(path.join(dir, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return dir;
};

// ---- janitor: whose process is it ----
const ROOT = rules.PROJECT_ROOT;
const proc = (o) => ({ ppid: 1, etimeSec: 3600, cpu: 0, uid: 1001, command: '', ...o });
const service = (o) => proc({ pid: 900, command: `node --test ${ROOT}/a.test.js`, ...o });
const verdict = (procs, o = {}) => rules.plan({ procs, cwds: {}, ports: {}, agents: {}, selfPid: 1, currentUid: 1001, ...o }).find((item) => item.pid === 900);

test('the janitor compares numeric uids: a long user name no longer hides our own processes, an unknown owner is never us', () => {
  const [ours] = rules.parsePs(`900 1 01:00:00 0.0 1001 node --test ${ROOT}/a.test.js`);
  assert.equal(verdict([ours]).action, 'CLOSE');
  const [cut] = rules.parsePs(`900 1 01:00:00 0.0 develop+ node --test ${ROOT}/a.test.js`);
  assert.equal(cut.uid, null);
  assert.equal(verdict([cut]).action, 'PROTECTED');
  assert.equal(verdict([service({ uid: 1002 })]).why, 'not owned by current user');
  assert.equal(verdict([service()], { currentUid: undefined }).action, 'PROTECTED', 'we do not know who we are');
  assert.equal(verdict([service({ uid: undefined })], { currentUid: undefined }).action, 'PROTECTED', 'two unknowns are not equal');
});

test('the real ps names our own processes as ours', needsPs, () => {
  const rows = rules.parsePs(execFileSync('ps', ['-axww', '-o', rules.PS_COLUMNS], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  assert.equal(rows.find((row) => row.pid === process.pid).uid, process.getuid());
});

test('an orphan a subreaper took has no owner; a real child of tini has', () => {
  const under = (command, parentAge, childAge = 3600) => verdict([proc({ pid: 50, command, etimeSec: parentAge }), service({ ppid: 50, etimeSec: childAge })]);
  assert.equal(under('/usr/lib/systemd/systemd --user', 90000).action, 'CLOSE');
  assert.equal(under('/lib/systemd/systemd --user --deserialize=12', 90000).action, 'CLOSE');
  assert.equal(under('/usr/bin/tini -s -- sleep infinity', 90000).action, 'CLOSE', 'started long after tini: adopted');
  assert.equal(under('/sbin/docker-init -- sleep infinity', 90000).action, 'CLOSE');
  assert.equal(under('tini -s -- node --test', 1801, 1800).why, 'has a live parent', 'the one child tini started itself');
  // through plumbing: npm and sh are adopted together
  const chain = [proc({ pid: 50, command: '/usr/lib/systemd/systemd --user', etimeSec: 90000 }), proc({ pid: 60, ppid: 50, command: 'npm test' }), proc({ pid: 61, ppid: 60, command: 'sh -c node --test' }), service({ ppid: 61 })];
  assert.equal(verdict(chain).action, 'CLOSE');
  // not a subreaper: anything else keeps what it started
  for (const command of ['/usr/lib/systemd/systemd-logind --user', 'node runner.js --user systemd', 'python3 tini.py', '/usr/bin/tinier -s']) assert.equal(under(command, 90000, 1800).why, 'has a live parent', command);
});

test('a shell at a prompt is recognised however it was started; a shell that runs a script or a command is not', () => {
  const yes = ['bash', '-bash', '-zsh', 'sh', '-sh', 'dash', 'dash -i', '/bin/zsh -il', 'zsh -l', 'bash --login', '/bin/bash --posix', 'bash --noprofile --norc -i', 'bash --rcfile /tmp/rc', 'bash -o vi', 'bash -O extglob -i', 'bash -',
    '/bin/bash --init-file /usr/share/code/resources/app/out/vs/workbench/contrib/terminal/common/scripts/shellIntegration-bash.sh',
    '/bin/bash --init-file /Applications/Visual Studio Code.app/Contents/Resources/app/out/shellIntegration-bash.sh',
    'zsh --emulate sh', 'fish', '/usr/bin/fish --login', 'fish --interactive', '/usr/bin/fish --init-command source "/opt/my code/shellIntegration.fish"', 'fish -C cd src',
    'bash -ic npm run dev', 'bash --rcfile /tmp/rc -ic npm run dev', 'pwsh -NoExit -Command . "/x/y.ps1"', 'tmux', 'tmux new-session -d -s dev npm run dev', 'tmux: server', '/usr/bin/SCREEN -dmS dev', 'screen'];
  const no = ['bash run.sh', 'bash -x run.sh', 'bash -eo pipefail run.sh', 'bash --posix run.sh', 'sh -c npm run dev', 'bash -lc npm run dev', 'zsh -c source x', 'fish -c npm run dev', 'fish --command npm', 'fish script.fish', 'bash -- run.sh',
    'bash --rcfile /tmp/rc -c npm run dev', 'pwsh -File x.ps1', 'node bash', 'claude', 'flash', 'tmuxinator start', 'npm run screen'];
  for (const command of yes) assert.equal(rules.isTerminalShell({ command }), true, command);
  for (const command of no) assert.equal(rules.isTerminalShell({ command }), false, command);
  assert.equal(rules.isTerminalShell(undefined), false);
  const fixture = (shell) => verdict([proc({ pid: 70, command: shell }), proc({ pid: 900, ppid: 70, command: `next start ${ROOT}/web` })]);
  assert.equal(fixture('bash --login').action, 'ASK');
  assert.equal(fixture('bash run.sh').action, 'CLOSE');
});

test('without lsof nothing is closed and nothing is called foreign', () => {
  assert.equal(verdict([service()], { blind: true }).action, 'UNSURE');
  assert.equal(verdict([service({ command: 'node --test a.test.js' })], { blind: true }).action, 'UNSURE');
  assert.equal(verdict([service({ uid: 0 })], { blind: true }).action, 'PROTECTED');
});

// ---- locks across containers and sandboxes ----
test('a lock from another container or sandbox is not broken because its pid looks dead here, only by age', () => {
  const file = path.join(tmpDir(), 'x.lock');
  const foreign = JSON.stringify({ pid: DEAD_PID, space: 'linux-other', at: new Date().toISOString() });
  fs.writeFileSync(file, foreign);
  assert.throws(() => fileLock.withFileLock(file, () => assert.fail('two writers overlap'), { waitMs: 150 }), /could not lock/);
  assert.equal(fs.readFileSync(file, 'utf8'), foreign);
  const old = new Date(Date.now() - fileLock.HELD_ALIVE_MAX_MS - 1000);
  fs.utimesSync(file, old, old);
  assert.equal(fileLock.withFileLock(file, () => 'in', { waitMs: 150 }), 'in', 'its writer is long gone');
});

test('releasing leaves a lock that a process with the same pid in another container holds now', () => {
  const file = path.join(tmpDir(), 'x.lock');
  const foreign = JSON.stringify({ pid: process.pid, space: 'linux-other', at: new Date().toISOString() });
  fileLock.withFileLock(file, () => fs.writeFileSync(file, foreign));
  assert.equal(fs.readFileSync(file, 'utf8'), foreign);
  const dir = tmpDir();
  fs.writeFileSync(gateLock.lockFile('id-X', dir), foreign);
  assert.equal(gateLock.release('id-X', { dir }), false);
});

test('a gate lock from another container: waited for, listed as running elsewhere, stale after 3 hours', () => {
  const dir = tmpDir();
  const file = gateLock.lockFile('id-MAIN', dir);
  const write = (at) => fs.writeFileSync(file, JSON.stringify({ pid: DEAD_PID, space: 'linux-other', task: 'MAIN', at: new Date(at).toISOString() }));
  write(Date.now());
  assert.equal(gateLock.acquire('id-MAIN', { dir, waitMs: 50, pollMs: 20 }).ok, false);
  assert.deepEqual(gateLock.liveGateHolders(dir, { inspect: () => new Map() }), [{ pid: DEAD_PID, id: 'MAIN', elsewhere: true, file }]);
  write(Date.now() - gateLock.MAX_UNVERIFIED_HOLD_MS - 1000);
  assert.deepEqual(gateLock.liveGateHolders(dir), []);
  // taken once it stayed unrenewed for a renewal period of this waiter's awake time (TASK-672, P4-F5)
  let ms = 0;
  assert.equal(gateLock.acquire('id-MAIN', { dir, waitMs: 2000, pollMs: 20, probes: { mono: () => (ms += gateLock.AGED_CONFIRM_MS) } }).ok, true);
});

test('a lock names the process space of its writer; one without it is local everywhere but on Linux', () => {
  const file = path.join(tmpDir(), 'x.lock');
  fileLock.withFileLock(file, () => { const holder = readJson(file); assert.equal(holder.space, fileLock.pidSpace()); assert.equal(fileLock.pidIsLocal(holder), true); });
  assert.ok(fileLock.pidSpace());
  assert.equal(fileLock.pidIsLocal({ pid: 1 }), process.platform !== 'linux');
});

test('a janitor started in another container: not a second one while its log moves, replaced once the log is quiet', needsPs, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort(), language: 'en' } });
  const pidFile = path.join(project.stateDir, 'run', 'janitor.json');
  const log = path.join(project.stateDir, 'logs', 'janitor-watch.log');
  for (const file of [pidFile, log]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify({ pid: DEAD_PID, space: 'linux-other', procStart: 'x' }));
  fs.writeFileSync(log, 'round\n');
  const stopped = runScript(project, 'control.js', ['stop']);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /janitor: NOT stopped, pid \d+ was started in another container or sandbox/);
  assert.equal(fs.existsSync(pidFile), true);
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(log, old, old);
  const after = runScript(project, 'control.js', ['stop']);
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /janitor: not running/);
});

test('stop never signals by a pid that belongs to another container', needsPs, async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const { port } = readJson(project.configFile);
  const server = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ project: 'temp', root: project.root, pid: process.pid, pidSpace: 'linux-other' })); });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  try {
    const child = spawn(process.execPath, [path.join(PLUGIN_DIR, 'monitor', 'control.js'), 'stop'], { cwd: project.root, env: projectEnv(project), stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; child.stderr.on('data', (chunk) => { err += chunk; });
    assert.equal(await new Promise((resolve) => child.on('close', resolve)), 1);
    assert.match(err, /server: NOT stopped, it still answers on port \d+: it runs in another container or sandbox/);
  } finally { server.close(); }
});

// ---- tools that are missing or blocked ----
test('toolProblem tells not installed, BusyBox and a sandbox apart', () => {
  const saying = (result) => ({ run: () => result });
  assert.match(toolProblem('ps', saying({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) })), /`ps` is not installed .*procps/);
  assert.match(toolProblem('ps', saying({ status: 1, stdout: '', stderr: "ps: unrecognized option: p\nBusyBox v1.36" })), /BusyBox/);
  assert.match(toolProblem('ps', saying({ error: Object.assign(new Error('x'), { code: 'EPERM' }) })), /outside the sandbox/);
  assert.match(toolProblem('ps', saying({ error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), stdout: '' })), /`ps` did not answer within 5 seconds: run this command again/);
  assert.match(toolProblem('lsof', saying({ status: 1, stdout: '', stderr: '' })), /`lsof` is installed but/);
  if (psWorks) assert.equal(toolProblem('ps'), '');
  assert.equal(toolProblem('git'), '');
});

test('stop and restart fail, and say why, when ps is missing or blocked; the server keeps running', needsPs, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort(), language: 'en' } });
  try {
    assert.equal(runScript(project, 'control.js', ['start']).status, 0);
    const before = readJson(path.join(project.stateDir, 'run', 'server.json')).pid;
    const cases = [[pathWith(['git']), /`ps` is not installed/], [pathWith(['git'], { ps: 'echo "ps: Operation not permitted" >&2; exit 1' }), /a sandbox hides them, so run this command outside the sandbox, and tell the user which command and why/]];
    for (const [PATH, why] of cases) {
      for (const verb of ['stop', 'restart']) {
        const out = runScript(project, 'control.js', [verb], { env: { PATH } });
        assert.equal(out.status, 1, verb);
        assert.match(out.stderr, /server: NOT stopped/);
        assert.match(out.stderr, /janitor: NOT stopped/);
        assert.match(out.stderr, why);
        assert.doesNotMatch(out.stdout + out.stderr, /<stateDir>|server: ready/);
        assert.doesNotMatch(out.stderr, /by hand|delete/i, 'a process that only cannot be looked at is not to be stopped');
        if (verb === 'restart') assert.match(out.stderr, /not restarted: the old server is still the one that serves/);
      }
      assert.match(runScript(project, 'control.js', ['status'], { env: { PATH } }).stdout, /`ps` is not installed|cannot be checked from here, a command sandbox hides it: `status` in your own terminal shows it/);
    }
    assert.equal(readJson(path.join(project.stateDir, 'run', 'server.json')).pid, before);
  } finally {
    const stopped = runScript(project, 'control.js', ['stop']);
    assert.equal(stopped.status, 0, stopped.stderr);
  }
});

test('the janitor names a missing ps or lsof in one line', needsPs, () => {
  const project = makeProject({ withGit: true, config: { language: 'en' } });
  const noPs = runScript(project, 'janitor.js', [], { env: { PATH: pathWith(['git'], { lsof: 'exit 0' }) } });
  assert.equal(noPs.status, 1);
  assert.match(noPs.stderr, /^janitor: `ps` is not installed[^\n]*\n$/);
  const noLsof = runScript(project, 'janitor.js', [], { env: { PATH: pathWith(['git', 'ps']) } });
  assert.equal(noLsof.status, 0, noLsof.stderr);
  assert.match(noLsof.stdout, /no service is closed: `lsof` is not installed/);
});

test('git is asked for English messages, which gitProblem reads', () => {
  const asked = [];
  gitProblem(tmpDir(), { run: (_tool, args, options) => { asked.push([args[0], (options.env || {}).LC_ALL]); return { status: 1, stdout: 'git version 2', stderr: 'fatal: not a git repository' }; } });
  assert.deepEqual(asked.filter(([verb]) => verb === 'rev-parse'), [['rev-parse', 'C'], ['rev-parse', 'C']]);
});

test('no git, no repository, no commit: one line each from init, start and the gate, and no raw "fatal:"', async () => {
  const config = { language: 'en', gate: { lanes: { full: { command: 'node ok.js' } } } };
  const files = { 'ok.js': '' };
  const noGitPath = pathWith(['node']);
  const empty = makeProject({ config, files });
  git(empty.root, 'init', '-q');
  const plain = makeProject({ config, files });
  assert.match(gitProblem(path.join(plain.root, 'nowhere')), /does not exist/);
  const cases = [[plain, { PATH: noGitPath }, /`git` is not installed/], [plain, {}, /is not a git repository/], [empty, {}, /has no commit yet/]];
  for (const [project, env, why] of cases) {
    const gate = runScript(project, 'verify.js', ['MAIN'], { env: { VERIFY_NO_PREFLIGHT: '1', ...env } });
    assert.equal(gate.status, 0, gate.stderr);
    assert.match(gate.stdout, why);
    assert.match(gate.stdout, /MAIN: passed \(no commit, full lane/);
    assert.equal(gate.stdout.split('\n').filter((line) => why.test(line)).length, 1, 'said once');
    assert.doesNotMatch(gate.stdout + gate.stderr, /fatal:/);
  }
  for (const [env, why] of [[{ PATH: noGitPath }, /note: `git` is not installed/], [{}, /note: .* is not a git repository/]]) {
    const root = aloneDir();
    const init = runScript({ root }, 'control.js', ['init', '--name', 'x', '--port', String(freshPort())], { env });
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, why);
  }
});

test('an old Node.js is named with the version that is needed, before anything else runs', () => {
  assert.match(nodeProblem('v18.19.0'), /needs Node\.js 22 or newer; .* v18\.19\.0/);
  assert.match(nodeProblem('v20.20.2'), /needs Node\.js 22 or newer/);
  assert.equal(nodeProblem('v22.0.0'), '');
  assert.equal(nodeProblem('v26.1.0'), '');
  const { engines } = require('../package.json');
  assert.equal(engines.node, `>=${require('../plugin/monitor/lib/node-version').REQUIRED_MAJOR}`);
  const preload = path.join(tmpDir(), 'old-node.js');
  fs.writeFileSync(preload, "Object.defineProperty(process, 'version', { value: 'v18.19.0' });\n");
  const project = makeProject();
  for (const [script, args] of [['control.js', ['status']], ['verify.js', ['MAIN']], ['janitor.js', []]]) {
    const out = runScript(project, script, args, { env: { NODE_OPTIONS: `--require ${preload}` } });
    assert.equal(out.status, 1, script);
    assert.match(out.stderr, /^agentdesk: AgentDesk needs Node\.js 22 or newer[^\n]*\n$/);
  }
});

// ---- file watching ----
test('watching folders sees every replace by rename, and follows new, replaced and removed folders', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'tasks'));
  const file = path.join('tasks', 'a.md');
  fs.writeFileSync(path.join(root, file), '0');
  await sleep(200);
  const seen = [];
  const watcher = watchTree(root, (_type, name) => seen.push(String(name)), { native: false });
  // One act must be enough. The exception is macOS right after a watch was added or closed: all watches of a process share one event
  // stream there, which the system starts again on such a change, and an event in that moment is lost. macOS runs this watcher only in
  // this test, so there the act is repeated until it is seen; on Linux, where the monitor uses it, it never is.
  const expectEvent = async (name, act, what, { watchesChanged = false } = {}) => {
    const repeatMs = watchesChanged && process.platform === 'darwin' ? 500 : Infinity;
    seen.length = 0; act();
    let last = Date.now();
    await waitFor(() => { if (Date.now() - last > repeatMs) { act(); last = Date.now(); } return seen.includes(name); }, { what });
    await sleep(80);
  };
  const changed = { watchesChanged: true };
  const replace = (name) => { fs.writeFileSync(path.join(root, `${name}.tmp`), String(Math.random())); fs.renameSync(path.join(root, `${name}.tmp`), path.join(root, name)); };
  try {
    await sleep(100);
    await expectEvent(file, () => replace(file), 'the first replace', changed);
    for (let round = 0; round < 4; round++) await expectEvent(file, () => replace(file), `replace ${round}`);
    await expectEvent(file, () => fs.appendFileSync(path.join(root, file), 'x'), 'an edit in place after the replaces');
    const nested = path.join('new', 'deep', 'b.md');
    await expectEvent(nested, () => { fs.mkdirSync(path.join(root, 'new', 'deep'), { recursive: true }); fs.writeFileSync(path.join(root, nested), '1'); }, 'a file in a folder made a moment ago');
    await expectEvent(nested, () => replace(nested), 'a replace in the new folder', changed);
    fs.renameSync(path.join(root, 'tasks'), path.join(root, 'old'));
    fs.mkdirSync(path.join(root, 'tasks'));
    await sleep(150);
    await expectEvent(file, () => replace(file), 'a file in a folder that took the place of another', changed);
    fs.rmSync(path.join(root, 'new'), { recursive: true });
    await expectEvent(file, () => replace(file), 'the rest, after a folder was removed', changed);
  } finally { watcher.close(); }
  assert.throws(() => watchTree(path.join(root, 'missing'), () => {}, { native: false }), /ENOENT/);
});

// Linux only: macOS sends no event for the watched folder itself, and does not use this watcher
test('the watch reports an error when its root folder goes, so the server can arm it again', { skip: process.platform !== 'linux' && 'Linux only' }, async (t) => {
  const root = path.join(tmpDir(), 'heads');
  fs.mkdirSync(root);
  const watcher = watchTree(root, () => {}, { native: false });
  t.after(() => watcher.close());
  const failed = new Promise((resolve) => watcher.on('error', resolve));
  await sleep(100);
  fs.rmdirSync(root);
  assert.match((await Promise.race([failed, sleep(4000).then(() => new Error('no error event'))])).message, /is gone|cannot be watched/);
});
