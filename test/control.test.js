// agentdesk start / stop / status / init against a throwaway project. `start` really starts a server on a free port and a janitor
// watcher for the temp project (it has no services and no worktrees, so the janitor finds nothing to do); both are stopped again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, runScript, tmpDir, readJson, waitFor, projectEnv } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const psWorks = inspectPids([process.pid]).size > 0;

test('M1: a stale pid file that now names an unrelated program: status says not running, stop kills nothing, start starts a janitor', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: await freePort() } });
  const unrelated = spawn('sleep', ['300'], { stdio: 'ignore' });
  try {
    const runDir = path.join(project.stateDir, 'run');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'janitor.json'), JSON.stringify({ pid: unrelated.pid, startedAt: new Date().toISOString(), script: 'janitor.js' }));
    assert.match(runScript(project, 'control.js', ['status']).stdout, /janitor:\s+not started/);
    assert.match(runScript(project, 'control.js', ['stop']).stdout, /janitor: not running/);
    assert.equal(alive(unrelated.pid), true, 'the unrelated program was not signalled');

    // a record without a start time that names a real janitor of ANOTHER project (same script name, other working directory)
    const otherRoot = tmpDir();
    fs.mkdirSync(path.join(otherRoot, 'monitor'));
    fs.writeFileSync(path.join(otherRoot, 'monitor', 'janitor.js'), 'setTimeout(() => {}, 300000);\n');
    const otherJanitor = spawn(process.execPath, ['monitor/janitor.js', '--watch'], { cwd: otherRoot, stdio: 'ignore' });
    try {
      await waitFor(() => inspectPids([otherJanitor.pid]).get(otherJanitor.pid)?.command.includes('janitor.js'), { what: 'the other janitor to start' });
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'janitor.json'), JSON.stringify({ pid: otherJanitor.pid, startedAt: new Date().toISOString(), script: 'janitor.js' }));
      assert.match(runScript(project, 'control.js', ['status']).stdout, /janitor:\s+not started/);
      assert.match(runScript(project, 'control.js', ['stop']).stdout, /janitor: not running/);
      assert.equal(alive(otherJanitor.pid), true, 'another project\'s janitor was not signalled');
    } finally { otherJanitor.kill('SIGKILL'); }

    fs.writeFileSync(path.join(runDir, 'janitor.json'), JSON.stringify({ pid: unrelated.pid, startedAt: new Date().toISOString(), script: 'janitor.js' }));
    const started = runScript(project, 'control.js', ['start']);
    try {
      assert.equal(started.status, 0, started.stderr + started.stdout);
      assert.match(started.stdout, /janitor watcher started \(pid \d+\)/, 'the stale record did not count as a running janitor');
      const record = readJson(path.join(runDir, 'janitor.json'));
      assert.notEqual(record.pid, unrelated.pid);
      assert.ok(record.procStart, 'the start time is recorded with the pid');
      assert.match(runScript(project, 'control.js', ['status']).stdout, /server:\s+running[\s\S]*janitor:\s+running/);
      assert.match(runScript(project, 'control.js', ['start']).stdout, /already running[\s\S]*already running/);
    } finally {
      const stopped = runScript(project, 'control.js', ['stop']);
      assert.match(stopped.stdout, /server: stopped[\s\S]*janitor: stopped/);
    }
    const record = readJson(path.join(runDir, 'server.json'), null);
    assert.equal(record, null);
    assert.equal(alive(unrelated.pid), true);
  } finally { unrelated.kill('SIGKILL'); }
});

test('M1: recordState needs the pid, its start time and the script name to agree', () => {
  const { recordState } = require('../plugin/monitor/control.js');
  const self = process.pid;
  const ps = (start, command) => (pids) => new Map(pids.includes(self) ? [[self, { start, command }]] : []);
  const root = tmpDir();
  const janitor = 'node /x/monitor/janitor.js --watch';
  const state = (record, inspect, cwd = root) => recordState(record, 'janitor', { inspect, cwdOf: () => cwd, root });
  assert.equal(state({ pid: self, procStart: 'A' }, ps('A', janitor)), 'running');
  assert.equal(state({ pid: self, procStart: 'A' }, ps('B', janitor)), 'gone', 'the pid was reused');
  assert.equal(state({ pid: self, procStart: 'A' }, ps('A', 'sleep 300')), 'gone');
  assert.equal(state({ pid: self, procStart: 'A' }, () => new Map()), 'unknown', 'ps blocked: nothing can be proven');
  assert.equal(recordState({ pid: 2 ** 22 + 99 }, 'janitor', { inspect: ps('A', 'x'), root }), 'gone');
  // a record without a start time: the script name is not enough (every project's janitor has it), the process must run in THIS root
  assert.equal(state({ pid: self }, ps('A', 'sleep 300')), 'gone');
  assert.equal(state({ pid: self }, ps('A', janitor)), 'running', 'same script, running in this project root');
  assert.equal(state({ pid: self }, ps('A', janitor), '/Users/dev/other-project'), 'gone', 'another project\'s janitor that got this pid');
  assert.equal(state({ pid: self }, ps('A', janitor), ''), 'unknown', 'working directory unreadable: unverifiable, never killed');
  assert.equal(recordState(null, 'janitor'), 'gone');
});

test('P2: init refuses the home folder and a folder that contains a monitored project', async () => {
  const outer = tmpDir();
  const inner = path.join(outer, 'apps', 'inner');
  fs.mkdirSync(path.join(inner, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(inner, '.claude', 'monitor.json'), '{"name":"inner","port":6590}');
  const port = String(await freePort());
  const nested = runScript({ root: outer }, 'control.js', ['init', '--name', 'outer', '--port', port]);
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /a folder below this one is already a monitor project/);
  assert.equal(fs.existsSync(path.join(outer, '.claude', 'monitor.json')), false);
  const home = runScript({ root: os.homedir() }, 'control.js', ['init', '--name', 'home', '--port', port]);
  assert.equal(home.status, 1);
  assert.match(home.stderr, /cannot be the home folder|already/);
  const fresh = tmpDir();
  assert.equal(runScript({ root: fresh }, 'control.js', ['init', '--name', 'fresh', '--port', port]).status, 0);
});

// stop finds the server by its port, not by the pid file: no pid file, and a wrapper process between the shell and node.
test('M2: stop kills a server that has no pid file, with its wrapper parent, and waits for the port; other projects and programs stay', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: await freePort() } });
  const other = makeProject({ withGit: true, config: { port: await freePort() } });
  const wrapperFile = path.join(tmpDir(), 'wrapper-server.js'); // command line names server.js, like `disclaimer -- node monitor/server.js`
  fs.writeFileSync(wrapperFile, `const { spawn } = require('child_process'); const c = spawn(process.execPath, [${JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'server.js'))}], { stdio: 'ignore' }); c.on('exit', () => process.exit(0)); setInterval(() => {}, 1000);\n`);
  const launch = (proj) => spawn(process.execPath, [wrapperFile], { cwd: proj.root, stdio: 'ignore', env: projectEnv(proj) });
  const wrapper = launch(project);
  const wrapperGone = new Promise((resolve) => wrapper.on('exit', resolve)); // a killed child stays a zombie until reaped, so kill(pid, 0) cannot tell
  const otherWrapper = launch(other);
  const foreign = net.createServer();
  const foreignPort = await new Promise((resolve) => foreign.listen(0, '127.0.0.1', () => resolve(foreign.address().port)));
  const whoamiOk = async (port) => { try { return (await fetch(`http://127.0.0.1:${port}/api/whoami`)).ok; } catch { return false; } };
  try {
    await waitFor(() => whoamiOk(readJson(project.configFile).port), { what: 'the wrapped server' });
    await waitFor(() => whoamiOk(readJson(other.configFile).port), { what: 'the other project\'s server' });
    assert.equal(fs.existsSync(path.join(project.stateDir, 'run', 'server.json')), false, 'no pid file');
    const out = runScript(project, 'control.js', ['stop']);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /server: stopped \(pid \d+/);
    await Promise.race([wrapperGone, new Promise((_, reject) => setTimeout(() => reject(new Error('the wrapper parent is still running')), 3000))]);
    assert.equal(await whoamiOk(readJson(project.configFile).port), false, 'the port is free');
    assert.equal(await whoamiOk(readJson(other.configFile).port), true, 'another project\'s server was not touched');
    assert.match(runScript(project, 'control.js', ['stop']).stdout, /server: not running/);
    // a foreign program on this project's port is never signalled
    const foreignProject = makeProject({ config: { port: foreignPort } });
    const refused = runScript(foreignProject, 'control.js', ['stop']);
    assert.match(refused.stdout, /nothing was stopped/);
    assert.equal(foreign.listening, true);
  } finally {
    foreign.close();
    for (const proc of [wrapper, otherWrapper]) { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
    for (const proj of [project, other]) { try { const { port } = readJson(proj.configFile); for (const pid of require('child_process').execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t || true`, { encoding: 'utf8' }).split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ } }
  }
});

test('M2: restart stops the old server, starts a new one and waits for /api/state 200', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: await freePort() } });
  try {
    const first = runScript(project, 'control.js', ['start']);
    assert.equal(first.status, 0, first.stderr);
    const before = readJson(path.join(project.stateDir, 'run', 'server.json')).pid;
    const out = runScript(project, 'control.js', ['restart']);
    assert.equal(out.status, 0, out.stderr + out.stdout);
    assert.match(out.stdout, /server: stopped[\s\S]*server started[\s\S]*server: ready/);
    assert.notEqual(readJson(path.join(project.stateDir, 'run', 'server.json')).pid, before);
    assert.equal(alive(before), false);
  } finally { runScript(project, 'control.js', ['stop']); }
});

test('init refuses a port out of range, and a port that a sibling project\'s config names, and suggests a free one', async () => {
  const parent = tmpDir();
  const port = await freePort();
  fs.mkdirSync(path.join(parent, 'first', '.claude'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'first', '.claude', 'monitor.json'), JSON.stringify({ name: 'first', port }));
  const second = path.join(parent, 'second');
  fs.mkdirSync(second);
  const low = runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', '80']);
  assert.equal(low.status, 1);
  assert.match(low.stderr, /between 1024 and 65535/);
  const clash = runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', String(port)]);
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /already used by the monitor config .*first.*not running now/);
  assert.match(clash.stderr, /Port \d+ is free: agentdesk init --name second --port \d+/);
  assert.equal(fs.existsSync(path.join(second, '.claude', 'monitor.json')), false);
  const other = await freePort();
  assert.equal(runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', String(other)]).status, 0);
});

test('status exits non-zero when the server is not running', async () => {
  const project = makeProject({ config: { port: await freePort() } });
  const out = runScript(project, 'control.js', ['status']);
  assert.match(out.stdout, /server:\s+not running/);
  assert.equal(out.status, 2);
});
