// start / stop / status / init against a throwaway project. `start` really starts a server on a free port and a janitor
// watcher for the temp project (it has no services and no worktrees, so the janitor finds nothing to do); both are stopped again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { makeProject, runScript, startScript, tmpDir, readJson, waitFor, projectEnv, quietPort, PLUGIN_DIR, aloneDir, freshPort } = require('./helpers');
const { inspectPids } = require('../plugin/monitor/lib/file-lock');
const { pidAlive: alive } = require('../plugin/monitor/lib/pid-alive');

const psWorks = inspectPids([process.pid]).size > 0;

test('a stale pid file that now names an unrelated program: status says not running, stop kills nothing, start starts a janitor', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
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

test('janitor.enabled false: start and restart run the server only and stop a janitor left from before; status says off', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
  const setEnabled = (enabled) => fs.writeFileSync(project.configFile, JSON.stringify({ ...readJson(project.configFile), janitor: { enabled } }));
  const janitorFile = path.join(project.stateDir, 'run', 'janitor.json');
  try {
    assert.match(runScript(project, 'control.js', ['start']).stdout, /janitor watcher started/);
    const { pid } = readJson(janitorFile);
    // it has read its config once it writes its first round
    await waitFor(() => /^janitor /m.test(fs.readFileSync(path.join(project.stateDir, 'logs', 'janitor-watch.log'), 'utf8')), { what: 'the first janitor round', timeoutMs: 30000 });
    setEnabled(false);
    assert.match(runScript(project, 'control.js', ['status']).stdout, new RegExp(`janitor:\\s+running \\(pid ${pid}\\), but janitor\\.enabled is now false`));
    const again = runScript(project, 'control.js', ['start']);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /server already running[\s\S]*janitor watcher: off \(janitor\.enabled is false[^\n]*\njanitor: stopped/);
    await waitFor(() => !alive(pid), { what: 'the old janitor to end' });
    assert.match(runScript(project, 'control.js', ['status']).stdout, /janitor:\s+off \(janitor\.enabled is false/);
    const restarted = runScript(project, 'control.js', ['restart']);
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.match(restarted.stdout, /server started[\s\S]*janitor watcher: off/);
    assert.equal(fs.existsSync(janitorFile), false);
    setEnabled(true);
    assert.match(runScript(project, 'control.js', ['start']).stdout, /janitor watcher started/, 'on again');
  } finally { runScript(project, 'control.js', ['stop']); }
});

test('recordState needs the pid, its start time and the script name to agree', () => {
  const { recordState } = require('../plugin/monitor/control.js');
  const self = process.pid;
  const ps = (start, command) => (pids) => new Map(pids.includes(self) ? [[self, { start, command }]] : []);
  const root = tmpDir();
  const janitor = 'node /x/monitor/janitor.js --watch';
  const state = (record, inspect, cwd = root) => recordState(record, 'janitor', { inspect, cwdOf: () => cwd, root });
  const A = { pid: self, procStart: 'A', startFormat: 'C UTC' }; // written by this version: read in C and UTC
  assert.equal(state(A, ps('A', janitor)), 'running');
  assert.equal(state(A, ps('B', janitor)), 'gone', 'the pid was reused');
  assert.equal(state(A, ps('A', 'sleep 300')), 'gone');
  assert.equal(state(A, () => new Map()), 'unknown', 'ps blocked: nothing can be proven');
  assert.equal(recordState({ pid: 2 ** 22 + 99 }, 'janitor', { inspect: ps('A', 'x'), root }), 'gone');
  // a record without a start time: the script name is not enough (every project's janitor has it), the process must run in THIS root
  assert.equal(state({ pid: self }, ps('A', 'sleep 300')), 'gone');
  assert.equal(state({ pid: self }, ps('A', janitor)), 'running', 'same script, running in this project root');
  assert.equal(state({ pid: self }, ps('A', janitor), '/Users/dev/other-project'), 'gone', 'another project\'s janitor that got this pid');
  assert.equal(state({ pid: self }, ps('A', janitor), ''), 'unknown', 'working directory unreadable: unverifiable, never killed');
  assert.equal(recordState(null, 'janitor'), 'gone');
});

// A stand-in named server.js, running in the project's root, that takes connections on `port` and never answers; with its record.
const silentStandIn = async (project, port) => {
  fs.mkdirSync(path.join(project.root, 'monitor'), { recursive: true });
  fs.writeFileSync(path.join(project.root, 'monitor', 'server.js'), `require('net').createServer(() => {}).listen(${port}, '127.0.0.1', () => process.stdout.write('up'));\n`);
  const child = spawn(process.execPath, ['monitor/server.js'], { cwd: project.root, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const file = path.join(project.stateDir, 'run', 'server.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const record = { pid: child.pid, procStart: inspectPids([child.pid]).get(child.pid).start, script: 'server.js', port };
  fs.writeFileSync(file, JSON.stringify(record));
  return { child, file, record };
};

test('start with this project\'s server silent on the port: says so, starts nothing, no advice about the port', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const port = freshPort();
  const project = makeProject({ config: { port } });
  const { child, file, record } = await silentStandIn(project, port);
  try {
    const out = runScript(project, 'control.js', ['start']);
    assert.equal(out.status, 1, out.stdout);
    assert.match(out.stderr, new RegExp(`this project's monitor is there \\(pid ${child.pid}, started on port ${port}\\) but does not answer`));
    assert.doesNotMatch(out.stderr, /another program|change "port"/);
    assert.deepEqual(readJson(file), record, 'no second server took the record');
    assert.equal(alive(child.pid), true);
    // without the record nothing is proven
    fs.rmSync(file);
    const unproven = runScript(project, 'control.js', ['start']);
    assert.equal(unproven.status, 3, unproven.stdout);
    assert.match(unproven.stderr, /not known whose it is/);
    assert.equal(fs.existsSync(file), false);
    assert.match(runScript(project, 'control.js', ['stop']).stdout, /not known whose it is; nothing was stopped/);
    assert.equal(alive(child.pid), true);
  } finally { child.kill('SIGKILL'); }
});

test('stop with a silent port keeps the record of a server that runs or cannot be checked, and signals nothing', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const oldPort = freshPort();
  const project = makeProject({ config: { port: oldPort } });
  const { child, file } = await silentStandIn(project, oldPort);
  const stop = (options) => runScript(project, 'control.js', ['stop'], options);
  try {
    const hung = stop();
    assert.equal(hung.status, 1, hung.stdout);
    assert.match(hung.stderr, /server: NOT stopped, this project's monitor is there .*does not answer/);
    // the port in the settings was changed while it ran: the new one is free
    const port = freshPort();
    fs.writeFileSync(project.configFile, JSON.stringify({ ...readJson(project.configFile), port }));
    const moved = stop();
    assert.equal(moved.status, 1, moved.stdout);
    assert.match(moved.stderr, new RegExp(`started on port ${oldPort}\\) but does not answer on port ${port}`));
    const unchecked = stop({ env: { NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'ps-blocked.js')}` } });
    assert.equal(unchecked.status, 1, unchecked.stdout);
    assert.match(unchecked.stderr, /server: NOT stopped.*could not be checked.*Its record is kept/);
    assert.equal(fs.existsSync(file), true);
    assert.equal(alive(child.pid), true);
    const ended = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await ended;
    assert.match(stop().stdout, /server: not running/);
    assert.equal(fs.existsSync(file), false);
  } finally { child.kill('SIGKILL'); }
});

const whoAnswers = async (port) => { try { return await (await fetch(`http://127.0.0.1:${port}/api/whoami`)).json(); } catch { return null; } };
const setPort = (project, port) => fs.writeFileSync(project.configFile, JSON.stringify({ ...readJson(project.configFile), port }));

test('the port was changed while the server ran: no second server, the record stays, every command says what to do, and that works', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const [port, other] = [freshPort(), freshPort()];
  const project = makeProject({ withGit: true, config: { port, net: false, openInBrowser: false } });
  t.after(() => { setPort(project, port); runScript(project, 'control.js', ['stop']); });
  assert.equal(runScript(project, 'control.js', ['start']).status, 0);
  const file = path.join(project.stateDir, 'run', 'server.json');
  const record = readJson(file);
  setPort(project, other);
  const there = new RegExp(`this project's monitor is there \\(pid ${record.pid}, started on port ${port}\\) but does not answer on port ${other}.*set "port" in .* back to ${port}, run`);
  for (const [verb, code] of [['start', 1], ['status', 4], ['stop', 1], ['start', 1], ['restart', 1]]) {
    const out = runScript(project, 'control.js', [verb]);
    assert.equal(out.status, code, verb);
    assert.match(out.stdout + out.stderr, there, verb);
    if (verb === 'restart') assert.match(out.stderr, /not restarted: the old server was not stopped, and no second one was started/);
    assert.deepEqual([readJson(file), (await whoAnswers(port)).pid, await whoAnswers(other)], [record, record.pid, null], verb);
  }
  setPort(project, port);
  assert.match(runScript(project, 'control.js', ['stop']).stdout, new RegExp(`server: stopped \\(pid ${record.pid}\\)`));
  setPort(project, other);
  assert.match(runScript(project, 'control.js', ['start']).stdout, /server started/);
  assert.equal(runScript(project, 'control.js', ['stop']).status, 0);
});

test('start twice at the same moment: one server, both succeed, and the record names the one that serves', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, net: false, openInBrowser: false, janitor: { enabled: false } } });
  t.after(() => runScript(project, 'control.js', ['stop']));
  const outs = await Promise.all([1, 2, 3].map(() => startScript(project, 'control.js', ['start']).exited));
  assert.deepEqual(outs.map(({ status }) => status), [0, 0, 0], outs.map(({ stderr }) => stderr).join('\n'));
  assert.equal(readJson(path.join(project.stateDir, 'run', 'server.json')).pid, (await whoAnswers(port)).pid);
  assert.equal(outs.filter(({ stdout }) => /server started/.test(stdout)).length, 1);
});

test('start while the server of an earlier start still starts up waits for that one', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const port = freshPort();
  const project = makeProject({ config: { port, openInBrowser: false, janitor: { enabled: false } } });
  fs.mkdirSync(path.join(project.root, 'monitor'));
  fs.writeFileSync(path.join(project.root, 'monitor', 'server.js'), `setTimeout(() => require('http').createServer((q, r) => r.end(JSON.stringify({ project: 'temp', root: process.cwd(), pid: process.pid }))).listen(${port}, '127.0.0.1'), 2500); process.stdout.write('up');\n`);
  const child = spawn(process.execPath, ['monitor/server.js'], { cwd: project.root, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const file = path.join(project.stateDir, 'run', 'server.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const record = { pid: child.pid, procStart: inspectPids([child.pid]).get(child.pid).start, script: 'server.js', port, startedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(record));
  const out = await startScript(project, 'control.js', ['start']).exited;
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`server already running \\(pid ${child.pid}\\)`));
  assert.deepEqual(readJson(file), record);
});

// A record that came with a copy of the project folder, naming a process that runs in the first one; `lsof` says nothing about it.
test('a recorded process whose working folder cannot be read is unknown: stop signals nothing', { skip: (!psWorks && 'ps is blocked here (sandbox)') || (process.platform === 'linux' && 'Linux reads the folder from /proc') }, async (t) => {
  const [first, copy] = [makeProject({ config: { port: freshPort() } }), makeProject({ config: { port: freshPort() } })];
  fs.mkdirSync(path.join(first.root, 'monitor'));
  fs.writeFileSync(path.join(first.root, 'monitor', 'janitor.js'), "setInterval(() => {}, 1000); process.stdout.write('up');\n");
  const child = spawn(process.execPath, ['monitor/janitor.js'], { cwd: first.root, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const file = path.join(copy.stateDir, 'run', 'janitor.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, procStart: inspectPids([child.pid]).get(child.pid).start, script: 'janitor.js' }));
  const bin = tmpDir('agentdesk-lsof-');
  fs.writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const stopped = runScript(copy, 'control.js', ['stop'], { env });
  assert.match(stopped.stdout + stopped.stderr, /cannot be checked/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual([alive(child.pid), fs.existsSync(file)], [true, true], stopped.stdout);
});

test('records that came with a copy of the project folder: the first project\'s processes are not signalled and hold nothing up', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const make = async () => makeProject({ withGit: true, config: { port: freshPort(), net: false, openInBrowser: false } });
  const [first, copy] = [await make(), await make()];
  for (const project of [first, copy]) t.after(() => runScript(project, 'control.js', ['stop']));
  runScript(first, 'control.js', ['start']);
  const records = ['server', 'janitor'].map((name) => readJson(path.join(first.stateDir, 'run', `${name}.json`)));
  fs.cpSync(path.join(first.stateDir, 'run'), path.join(copy.stateDir, 'run'), { recursive: true });
  const stopped = runScript(copy, 'control.js', ['stop']);
  assert.deepEqual([stopped.status, stopped.stdout], [0, 'server: not running\njanitor: not running\n']);
  assert.match(runScript(copy, 'control.js', ['start']).stdout, /server started[\s\S]*janitor watcher started/);
  assert.equal(runScript(copy, 'control.js', ['stop']).status, 0);
  assert.deepEqual(records.map(({ pid }) => alive(pid)), [true, true]);
});

const at = (project, root) => ({ ...project, root, configFile: path.join(root, path.relative(project.root, project.configFile)), stateDir: path.join(root, path.relative(project.root, project.stateDir)) });
const recordsOf = (project) => ['server', 'janitor'].map((name) => readJson(path.join(project.stateDir, 'run', `${name}.json`)).pid);
// The janitor has written its first lines: it is past what it does at its start.
const startAndSettle = async (project) => {
  runScript(project, 'control.js', ['start']);
  const log = path.join(project.stateDir, 'logs', 'janitor-watch.log');
  await waitFor(() => fs.existsSync(log) && fs.statSync(log).size > 0, { what: 'the janitor\'s first line', timeoutMs: 15000 });
};
const noMove = (!psWorks && 'ps is blocked here (sandbox)') || (process.platform === 'win32' && 'a folder that processes run in cannot be renamed here');

for (const verb of ['stop', 'start']) {
  test(`the project folder was renamed while the monitor ran: ${verb} ends the old server and janitor`, { skip: noMove }, async (t) => {
    const first = makeProject({ withGit: true, config: { port: freshPort(), net: false, openInBrowser: false } });
    const moved = at(first, `${first.root}-moved`);
    t.after(() => { runScript(moved, 'control.js', ['stop']); for (const { root } of [first, moved]) fs.rmSync(root, { recursive: true, force: true }); });
    await startAndSettle(first);
    const old = recordsOf(first);
    fs.renameSync(first.root, moved.root);
    fs.mkdirSync(first.stateDir, { recursive: true }); // as the old server does at its next write
    const out = runScript(moved, 'control.js', [verb]);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /server: stopped[\s\S]*janitor: stopped/);
    if (verb === 'start') assert.match(out.stdout, /server started[\s\S]*janitor watcher started/);
    await waitFor(() => !old.some(alive), { what: 'the old processes to end' });
  });
}

test('a copy of the project folder never ends the original\'s server, also not after the original was moved', { skip: noMove }, async (t) => {
  const first = makeProject({ withGit: true, config: { port: freshPort(), net: false, openInBrowser: false } });
  const [copy, moved] = [at(first, `${first.root}-copy`), at(first, `${first.root}-moved`)];
  let original = first;
  t.after(() => { runScript(original, 'control.js', ['stop']); for (const { root } of [copy, moved]) fs.rmSync(root, { recursive: true, force: true }); });
  await startAndSettle(first);
  const old = recordsOf(first);
  fs.cpSync(first.root, copy.root, { recursive: true });
  const check = () => {
    for (const verb of ['stop', 'start']) {
      const out = runScript(copy, 'control.js', [verb]);
      assert.match(out.stdout + out.stderr, new RegExp(`pid ${old[0]}\\b`), out.stdout + out.stderr);
      assert.deepEqual(old.map(alive), [true, true], out.stdout);
    }
  };
  check(); // the original is where it was
  fs.renameSync(first.root, moved.root);
  original = moved;
  check(); // its old path is gone, but the process runs in the moved folder, not in the copy
});

test('recordState: a pid file of an older version, written in another zone or language, is not taken for another process', () => {
  const { recordState } = require('../plugin/monitor/control.js');
  const self = process.pid;
  const NOW = 'Tue Dec 29 12:27:03 2026'; // read now, in C and UTC
  const ps = (pids) => new Map(pids.includes(self) ? [[self, { start: NOW, command: 'node /x/monitor/janitor.js --watch' }]] : []);
  const root = tmpDir();
  const state = (record, cwd = root) => recordState(record, 'janitor', { inspect: ps, cwdOf: () => cwd, root });
  assert.equal(state({ pid: self, procStart: 'Tue Dec 29 14:27:03 2026' }), 'running', 'the same moment in UTC+2');
  assert.equal(state({ pid: self, procStart: 'Tue Dec 29 14:27:03 2026', startFormat: 'C UTC' }), 'gone', 'read here too: another process');
  assert.equal(state({ pid: self, procStart: 'Tue Dec 29 12:30:00 2026' }), 'gone');
  // another language cannot be read: judged as a record without a start time, by the folder it runs in
  assert.equal(state({ pid: self, procStart: 'Di. 29 Dez. 14:27:03 2026' }), 'running');
  assert.equal(state({ pid: self, procStart: 'Di. 29 Dez. 14:27:03 2026' }, '/Users/dev/other-project'), 'gone');
  assert.equal(state({ pid: self, procStart: 'Di. 29 Dez. 14:27:03 2026' }, ''), 'unknown');
});

test('init refuses a name of spaces and a repo outside the project, and writes nothing', () => {
  const port = String(freshPort());
  for (const args of [['--name', '   '], ['--name', 'demo', '--repo', '../elsewhere']]) {
    const root = aloneDir();
    const out = runScript({ root }, 'control.js', ['init', ...args, '--port', port]);
    assert.equal(out.status, 2, `${args.join(' ')}: ${out.stdout}${out.stderr}`);
    assert.match(out.stderr, /nothing was set up: .*("name" is required|points outside)/);
    assert.equal(fs.existsSync(path.join(root, '.claude', 'monitor.json')), false);
  }
  const root = aloneDir();
  assert.equal(runScript({ root }, 'control.js', ['init', '--name', '  shop  ', '--port', port]).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'monitor.json'), 'utf8')).name, 'shop', 'the name is trimmed');
});

test('init refuses the home folder and a folder that contains a monitored project', async () => {
  const outer = tmpDir();
  const inner = path.join(outer, 'apps', 'inner');
  fs.mkdirSync(path.join(inner, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(inner, '.claude', 'monitor.json'), '{"name":"inner","port":6590}');
  const port = String(freshPort());
  const nested = runScript({ root: outer }, 'control.js', ['init', '--name', 'outer', '--port', port]);
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /a folder below this one is already a monitor project/);
  assert.equal(fs.existsSync(path.join(outer, '.claude', 'monitor.json')), false);
  const home = runScript({ root: os.homedir() }, 'control.js', ['init', '--name', 'home', '--port', port]);
  assert.equal(home.status, 1);
  assert.match(home.stderr, /cannot be the home folder|already/);
  const fresh = aloneDir();
  assert.equal(runScript({ root: fresh }, 'control.js', ['init', '--name', 'fresh', '--port', port]).status, 0);
});

test('init refuses the home folder when HOME names it through a link or with a double slash', async () => {
  const dir = fs.realpathSync(aloneDir());
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, 'shop'), { recursive: true });
  fs.symlinkSync(home, path.join(dir, 'link'));
  const port = String(freshPort());
  const init = (root, HOME) => runScript({ root }, 'control.js', ['init', '--name', 'shop', '--port', port], { env: { HOME } });
  for (const HOME of [path.join(dir, 'link'), `/${home}`]) {
    const { status, stderr } = init(home, HOME);
    assert.equal(status, 1, HOME);
    assert.match(stderr, /cannot be the home folder/);
    assert.equal(fs.existsSync(path.join(home, '.claude')), false);
  }
  assert.equal(init(path.join(home, 'shop'), path.join(dir, 'link')).status, 0, 'a project inside it is fine');
});

test('a config named through a link: status, next and stop know the project\'s own server, and still not another project\'s', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const port = freshPort();
  const [project, other] = [makeProject({ withGit: true, config: { port } }), makeProject({ withGit: true, config: { port } })];
  const named = (proj) => { const link = path.join(tmpDir(), 'link'); fs.symlinkSync(proj.root, link); return { env: { AGENTDESK_CONFIG: path.join(link, '.claude', 'monitor.json') } }; };
  const [own, foreign] = [named(project), named(other)];
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'plugin', 'monitor', 'server.js')], { cwd: project.root, stdio: 'ignore', env: projectEnv(project) });
  const gone = new Promise((resolve) => server.on('exit', resolve));
  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
    assert.match(runScript(other, 'control.js', ['status'], foreign).stdout, /PORT CONFLICT/);
    assert.match(runScript(other, 'next.js', [], foreign).stderr, /answered by another project/);
    assert.match(runScript(other, 'control.js', ['stop'], foreign).stdout, /nothing was stopped/);
    assert.match(runScript(project, 'control.js', ['status'], own).stdout, new RegExp(`running \\(pid ${server.pid}\\)`));
    assert.equal(runScript(project, 'next.js', [], own).status, 0);
    assert.match(runScript(project, 'control.js', ['stop'], own).stdout, /server: stopped/);
    await gone;
  } finally { server.kill('SIGKILL'); }
});

// stop finds the server by its port, not by the pid file: no pid file, and a wrapper process between the shell and node.
test('stop kills a server that has no pid file, with its wrapper parent, and waits for the port; other projects and programs stay', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
  const other = makeProject({ withGit: true, config: { port: freshPort() } });
  const wrapperFile = path.join(tmpDir(), 'wrapper-server.js'); // command line names server.js, like `disclaimer -- node monitor/server.js`
  fs.writeFileSync(wrapperFile, `const { spawn } = require('child_process'); const c = spawn(process.execPath, [process.env.WRAPPED_SERVER], { stdio: 'ignore' }); c.on('exit', () => process.exit(0)); setInterval(() => {}, 1000);\n`);
  const launch = (proj) => spawn(process.execPath, [wrapperFile], { cwd: proj.root, stdio: 'ignore', env: projectEnv(proj, { WRAPPED_SERVER: path.join(__dirname, '..', 'plugin', 'monitor', 'server.js') }) });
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

test('restart stops the old server, starts a new one and waits for /api/state 200', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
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

// TASK-599: a test's `control.js stop` ended the owner's monitor and server.log said nothing; now every stop by a signal leaves a dated line.
test('stop leaves a dated line in server.log that names the signal and the server\'s pid', { skip: (!psWorks && 'ps is blocked here (sandbox)') || (process.platform === 'win32' && 'Windows ends a process without a signal it can catch') }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
  try {
    const start = runScript(project, 'control.js', ['start']);
    assert.equal(start.status, 0, start.stderr);
    const { pid } = readJson(path.join(project.stateDir, 'run', 'server.json'));
    const stop = runScript(project, 'control.js', ['stop']);
    assert.equal(stop.status, 0, stop.stderr + stop.stdout);
    const log = fs.readFileSync(path.join(project.stateDir, 'logs', 'server.log'), 'utf8');
    assert.match(log, new RegExp(`^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z monitor server stopped by SIGTERM \\(pid ${pid}, port \\d+, up \\d+s\\)$`, 'm'), log);
  } finally { runScript(project, 'control.js', ['stop']); }
});

test('stop and restart refuse while a gate runs, and leave the server and the janitor alone', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const gateLock = require('../plugin/monitor/lib/gate-lock');
  try {
    assert.equal(runScript(project, 'control.js', ['start']).status, 0);
    const { pid } = readJson(path.join(project.stateDir, 'run', 'server.json'));
    const janitor = readJson(path.join(project.stateDir, 'run', 'janitor.json')).pid;
    const locks = path.join(project.stateDir, 'locks');
    assert.equal(gateLock.acquire('id-TASK-7', { dir: locks, pid: gate.pid, info: { task: 'TASK-7', target: project.root } }).ok, true);
    const refused = runScript(project, 'control.js', ['restart']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`not restarted: a gate is running \\(TASK-7, pid ${gate.pid}\\)`));
    assert.ok(refused.stderr.includes(locks));
    const stop = runScript(project, 'control.js', ['stop']);
    assert.equal(stop.status, 1, stop.stdout);
    assert.match(stop.stderr, new RegExp(`not stopped: a gate is running \\(TASK-7, pid ${gate.pid}\\)\\. Nothing was stopped`));
    assert.deepEqual([pid, janitor].map(alive), [true, true]);
    const closed = new Promise((resolve) => gate.once('close', resolve));
    gate.kill('SIGKILL');
    await closed;
    assert.equal(runScript(project, 'control.js', ['restart']).status, 0, 'a lock left by a dead gate does not hold it back');
  } finally { gate.kill('SIGKILL'); runScript(project, 'control.js', ['stop']); }
});

test('a restart that does not happen leaves the janitor at work, and status warns when it is gone', { skip: (!psWorks && 'ps is blocked here (sandbox)') || (process.platform === 'win32' && 'no SIGSTOP here') }, async () => {
  const port = freshPort();
  const project = makeProject({ config: { port, net: false, openInBrowser: false } });
  const pidOf = (service) => readJson(path.join(project.stateDir, 'run', `${service}.json`)).pid;
  const status = () => runScript(project, 'control.js', ['status']).stdout;
  const taker = net.createServer();
  let server = 0;
  try {
    assert.equal(runScript(project, 'control.js', ['start']).status, 0);
    server = pidOf('server');
    const janitor = pidOf('janitor');
    process.kill(server, 'SIGSTOP');
    const refused = runScript(project, 'control.js', ['restart']);
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /not restarted: the old server was not stopped.*Nothing was stopped, the janitor included/);
    assert.match(refused.stderr, /server: NOT stopped[^\n]*run `[^`\n]* restart` again[^\n]*then run `[^`\n]* restart`/);
    assert.doesNotMatch(refused.stderr, / stop`/);
    assert.doesNotMatch(refused.stdout, /janitor: stopped/);
    assert.equal(alive(janitor), true);
    const stopped = runScript(project, 'control.js', ['stop']);
    assert.equal(stopped.status, 1, stopped.stdout);
    assert.match(stopped.stderr, /server: NOT stopped[^\n]*then run `[^`\n]* stop`/);
    assert.match(stopped.stdout, new RegExp(`janitor: left running \\(pid ${janitor}\\)`));
    assert.equal(alive(janitor), true);
    process.kill(janitor, 'SIGKILL');
    await waitFor(() => !alive(janitor), { what: 'the janitor to end' });
    assert.match(status(), /janitor:\s+NOT running - warning: .*once the server answers/);
    process.kill(server, 'SIGCONT');
    assert.match(status(), /janitor:\s+NOT running - warning: .*run \/agentdesk:start to bring it back/);
    assert.match(runScript(project, 'control.js', ['start']).stdout, /janitor watcher started/);

    // another program takes the port of a server that died: the start half of a restart fails, the janitor stays
    const kept = pidOf('janitor');
    process.kill(server, 'SIGKILL');
    await waitFor(() => !alive(server), { what: 'the server to end' });
    server = 0;
    // tried until it works: on Linux the dead server's port can stay taken for a moment after its process reads as ended
    await waitFor(() => new Promise((resolve) => {
      // both are taken off after each try: a failed one would leave its own behind
      const done = (isUp) => { taker.off('error', no); taker.off('listening', yes); resolve(isUp); };
      const no = () => done(false);
      const yes = () => done(true);
      taker.once('error', no);
      taker.once('listening', yes);
      taker.listen(port, '127.0.0.1');
    }), { what: 'the port of the server that ended to be free' });
    assert.notEqual(runScript(project, 'control.js', ['restart']).status, 0);
    assert.equal(alive(kept), true);
  } finally {
    if (server && alive(server)) process.kill(server, 'SIGCONT');
    taker.close();
    runScript(project, 'control.js', ['stop']);
  }
});

test('restart looks at both logs before it stops anything: a refused log leaves the monitor running', { skip: (!psWorks && 'ps is blocked here (sandbox)') || (process.platform === 'win32' && 'no named pipes here') }, async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const pidOf = (service) => readJson(path.join(project.stateDir, 'run', `${service}.json`)).pid;
  try {
    assert.equal(runScript(project, 'control.js', ['start']).status, 0);
    const running = [pidOf('server'), pidOf('janitor')];
    for (const name of ['server.log', 'janitor-watch.log']) {
      const log = path.join(project.stateDir, 'logs', name);
      fs.rmSync(log, { force: true });
      require('child_process').execFileSync('mkfifo', [log]);
      const refused = runScript(project, 'control.js', ['restart']);
      assert.equal(refused.status, 1, refused.stdout);
      assert.ok(refused.stderr.includes(`not restarted: "${log}" is not a plain file`), refused.stderr);
      assert.match(refused.stderr, /Nothing was stopped/);
      assert.deepEqual(running.map(alive), [true, true], name);
      fs.rmSync(log);
    }
  } finally { runScript(project, 'control.js', ['stop']); }
});

test('diagnostics without a server: titles are masked by their first 200 characters, and a card that is a FIFO or over 1 MB is skipped', async () => {
  const title = `Velvet harbour ${'and more '.repeat(40)}`;
  const card = (name, rest = '') => `---\nid: TASK-1\ntitle: ${name}\n---\n${rest}`;
  const project = makeProject({ config: { port: freshPort() }, files: { 'backlog/tasks/task-1 - A.md': card(title), 'backlog/tasks/task-2 - B.md': card('Copper lantern', 'x'.repeat(2 * 1024 * 1024)) } });
  require('child_process').execFileSync('mkfifo', [path.join(project.root, 'backlog', 'tasks', 'task-3 - C.md')]);
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), `${at} Stop: cannot save ${title.slice(0, 200)}\n${at} Stop: cannot open Copper lantern\n`);
  const began = Date.now();
  const out = runScript(project, 'control.js', ['diagnostics']);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(Date.now() - began < 10000);
  assert.match(out.stdout, /cannot save/);
  assert.doesNotMatch(out.stdout, /Velvet|harbour/);
  assert.match(out.stdout, /Copper lantern/i, 'the big card was not read, so its title is not known');
});

test('in a sandbox that blocks ps, start and restart start nothing, stop nothing and say to run it outside the sandbox and tell the user', async () => {
  const project = makeProject({ config: { port: freshPort() } });
  const blocked = { env: { NODE_OPTIONS: `--require ${path.join(__dirname, 'support', 'ps-blocked.js')}` } };
  for (const verb of ['start', 'restart']) {
    const out = runScript(project, 'control.js', [verb], blocked);
    assert.equal(out.status, 1, verb);
    assert.match(out.stderr, /blocked by the command sandbox.*Nothing was started or stopped.*Run this command outside the sandbox, and tell the user which command and why/);
  }
  assert.equal(fs.existsSync(path.join(project.stateDir, 'run')), false);
});

test('init refuses a port out of range, and a port that a sibling project\'s config names, and suggests a free one', async () => {
  const parent = tmpDir();
  const port = freshPort();
  fs.mkdirSync(path.join(parent, 'first', '.claude'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'first', '.claude', 'monitor.json'), JSON.stringify({ name: 'first', port }));
  const second = path.join(parent, 'second');
  fs.mkdirSync(second);
  const low = runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', '80']);
  assert.equal(low.status, 2);
  assert.match(low.stderr, /between 1024 and 65535/);
  const clash = runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', String(port)]);
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /already used by the monitor config .*first.*not running now/);
  assert.match(clash.stderr, /Port \d+ is free: run init again with --port \d+/);
  assert.equal(fs.existsSync(path.join(second, '.claude', 'monitor.json')), false);
  const other = freshPort();
  assert.equal(runScript({ root: second }, 'control.js', ['init', '--name', 'second', '--port', String(other)]).status, 0);
});

test('status exits non-zero when the server is not running', async () => {
  const project = makeProject({ config: { port: quietPort() } });
  const out = runScript(project, 'control.js', ['status']);
  assert.match(out.stdout, /server:\s+not running/);
  assert.equal(out.status, 4);
});

test('a newcomer is told the command: before init, and when init runs twice; init prints the optional allow rules and writes no settings', async (t) => {
  const { root } = makeProject({ alone: true });
  t.after(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));
  fs.rmSync(path.join(root, '.claude'), { recursive: true });
  const early = runScript({ root }, 'control.js', ['start']);
  assert.equal(early.status, 2);
  assert.match(early.stderr, /no monitor yet: in its main folder run \/agentdesk:init in a Claude Code session/);
  const port = String(freshPort());
  const first = runScript({ root }, 'control.js', ['init', '--name', 'new', '--port', port]);
  assert.equal(first.status, 0, first.stderr);
  const rules = JSON.parse(first.stdout.split('\n').find((line) => line.trim().startsWith('{')));
  assert.deepEqual(rules, { permissions: { allow: require('../plugin/monitor/lib/cli-command').allowRules() } });
  assert.match(first.stdout, /^optional: /m);
  assert.deepEqual(fs.readdirSync(path.join(root, '.claude')).sort(), ['launch.json', 'monitor.json']);
  assert.doesNotMatch(first.stdout, /no rule for the wait/);
  const again = runScript({ root }, 'control.js', ['init', '--name', 'new', '--port', port]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /set up already .*Run \/agentdesk:start.*edit that file/);
});

test('init from a plugin folder with a star in its path prints only the rule for the tools, and why', () => {
  const home = tmpDir('star-');
  const plugin = path.join(home, 'my * plugin');
  fs.cpSync(PLUGIN_DIR, plugin, { recursive: true });
  const root = path.join(home, 'shop');
  fs.mkdirSync(root);
  const out = spawnSync(process.execPath, [path.join(plugin, 'cli', 'agentdesk.js'), 'init', '--name', 'shop', '--port', String(quietPort())], { cwd: root, encoding: 'utf8', env: projectEnv({ root }) });
  fs.rmSync(home, { recursive: true, force: true });
  assert.equal(out.status, 0, out.stderr);
  const rules = JSON.parse(out.stdout.split('\n').find((line) => line.trim().startsWith('{')));
  assert.deepEqual(rules.permissions.allow, ['mcp__plugin_agentdesk_monitor__*']);
  assert.match(out.stdout, /^no rule for the wait for your clicks: .*"\*" or a parenthesis/m);
});

test('start warns of a state folder git does not ignore once for each time it happens', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async () => {
  const project = makeProject({ withGit: true, config: { port: freshPort() } });
  const ignore = path.join(project.root, '.gitignore');
  const warned = () => /does not ignore the state folder/.test(runScript(project, 'control.js', ['start']).stderr);
  try {
    fs.writeFileSync(ignore, '');
    assert.deepEqual([warned(), warned()], [true, false]);
    fs.writeFileSync(ignore, '.monitor/\n');
    assert.equal(warned(), false);
    fs.writeFileSync(ignore, '');
    assert.deepEqual([warned(), warned()], [true, false]);
  } finally { runScript(project, 'control.js', ['stop']); }
});
