// init, start, status, stop and restart as they are on Windows (control.js, lib/stop-request.js, lib/program-path.js). On Windows itself the
// real programs run. Elsewhere this system plays Windows: process.platform says so in every node that is started, and git and backlog
// are found the way they are there, as git.exe and backlog.cmd in a folder of PATH.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { MONITOR_DIR, tmpDir, projectEnv, waitFor } = require('./helpers');

const LIVE = process.platform === 'win32';
const lib = (name) => path.join(MONITOR_DIR, 'lib', name);
const { refusalOf } = require(lib('stop-request'));
const { plainText } = require(lib('project-file'));
const { parseFrontmatter } = require(lib('frontmatter'));
const { pingArgs, parseLatency, createNetProbe } = require(lib('net-ping'));

const freePort = () => new Promise((resolve) => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
// What only a system that is not Windows can play is skipped there, and the other way round.
const onlyPlayed = { skip: LIVE && 'plays Windows on another system' };

// ---- The programs ----

const FAKE_BACKLOG = path.join(__dirname, 'support', 'fake-backlog.js');
const NPM_CMD = ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\backlog.md\\cli.js" %*', ''].join('\r\n');
const npmFolder = () => {
  const dir = path.join(tmpDir('npm-'), 'Roaming \u0645\u062c\u0644\u062f', 'npm');
  fs.mkdirSync(path.join(dir, 'node_modules', 'backlog.md'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'backlog.cmd'), NPM_CMD);
  fs.writeFileSync(path.join(dir, 'node_modules', 'backlog.md', 'cli.js'), 'require(process.env.FAKE_BACKLOG_FILE);\n');
  return dir;
};
const programsFolder = () => {
  if (LIVE) return '';
  const dir = tmpDir('programs-');
  const git = childProcess.execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.symlinkSync(git, path.join(dir, 'git.exe'));
  return dir;
};
const PROGRAMS = programsFolder();

const PLAY = path.join(__dirname, 'support', 'plays-windows.js');
const envFor = (root, { npm = '' } = {}) => {
  const temp = tmpDir('temp-');
  const PATH = [npm, PROGRAMS, process.env.PATH].filter(Boolean).join(path.delimiter);
  const { Path: _other, ...env } = projectEnv({ root }, { TEMP: temp, TMP: temp, FAKE_BACKLOG_DIR: temp, FAKE_BACKLOG_FILE: FAKE_BACKLOG, PATH });
  return LIVE ? env : { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS || ''} --require "${PLAY}"`.trim() };
};
const run = (root, env, script, args) => {
  const { status, stdout, stderr } = childProcess.spawnSync(process.execPath, [path.join(MONITOR_DIR, script), ...args], { cwd: root, encoding: 'utf8', timeout: 90000, env, windowsHide: true });
  return { status, text: stdout + stderr };
};
// One answer of lib/program-path.js, asked in a node that is on Windows.
const ASK = 'const [file, name, given] = process.argv.slice(1); process.stdout.write(JSON.stringify(require(file)[name](JSON.parse(given))))';
const ask = (root, env, name, given) => JSON.parse(childProcess.execFileSync(process.execPath, ['-e', ASK, lib('program-path.js'), name, JSON.stringify(given)], { cwd: root, encoding: 'utf8', env, windowsHide: true }));

test('git and backlog are started by their full path: not from the project, not from a folder that PATH names without one', () => {
  const root = tmpDir('planted-');
  const npm = npmFolder();
  for (const name of ['git.exe', 'backlog.exe', 'backlog.cmd']) fs.writeFileSync(path.join(root, name), 'planted');
  const env = envFor(root, { npm });
  env.PATH = ['.', '', 'sub', env.PATH].join(path.delimiter);
  const git = ask(root, env, 'programPath', 'git');
  assert.ok(path.isAbsolute(git) && path.dirname(git) !== root, git);
  const words = ['decision', 'create', 'a & b | "c" %PATH% \u0642\u0631\u0627\u0631'];
  assert.deepEqual(ask(root, env, 'backlogCommand', words), { program: process.execPath, args: [path.join(npm, 'node_modules', 'backlog.md', 'cli.js'), ...words] });
  env.PATH = path.join(root, 'nothing');
  for (const missing of [ask(root, env, 'programPath', 'git'), ask(root, env, 'backlogCommand', []).program]) {
    assert.deepEqual([path.isAbsolute(missing), fs.existsSync(missing)], [true, false], 'a program that is not there: the start fails, no folder is searched');
  }
});

test('a backlog.cmd that names a script outside its own folder is not used', () => {
  const root = tmpDir('outside-');
  const npm = npmFolder();
  const script = path.join(npm, 'node_modules', 'backlog.md', 'cli.js');
  const env = envFor(root, { npm });
  const used = (named) => { fs.writeFileSync(path.join(npm, 'backlog.cmd'), `@"%~dp0\\${named}" %*\r\n`); return ask(root, env, 'backlogCommand', []).args[0] === script; };
  assert.equal(used('node_modules\\backlog.md\\cli.js'), true);
  for (const named of ['..\\npm\\node_modules\\backlog.md\\cli.js', 'node_modules/../node_modules/backlog.md/cli.js', 'node_modules\\..\\node_modules/backlog.md\\cli.js']) assert.equal(used(named), false, named);
});

test('elsewhere the names stay as they are', onlyPlayed, () => {
  const { programPath, backlogCommand, backlogHint } = require(lib('program-path'));
  assert.deepEqual([programPath('git'), backlogCommand(['a']), backlogHint()], ['git', { program: 'backlog', args: ['a'] }, '']);
});

test('a decision card is written through backlog.cmd, its words untouched; without backlog the message says how to install it on Windows', () => {
  const root = tmpDir('cards-');
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'monitor.json'), JSON.stringify({ name: 'cards', port: 6400, language: 'en' }));
  const env = envFor(root, { npm: npmFolder() });
  const title = 'Which one: a & b | "c" %PATH% ^ \u0642\u0631\u0627\u0631';
  const card = JSON.stringify({ title, summary: 'One of two.', options: [{ label: 'A', effect: 'a' }, { label: 'B', effect: 'b' }], recommendation: 'A' });
  run(root, env, 'card.js', ['decision', card]); // the stand-in knows no `create`: what counts is what it was given
  const calls = fs.readFileSync(path.join(env.FAKE_BACKLOG_DIR, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(calls[0], ['decision', 'create', title, '--plain']);
  env.PATH = path.join(root, 'nothing');
  const { status, text } = run(root, env, 'card.js', ['decision', card]);
  assert.notEqual(status, 0);
  assert.match(text, /`backlog` CLI is not installed.*open PowerShell from the Start menu.*close Claude and open it again/);
});

// ---- The request to stop ----

test('the server ends itself only for its token in the header, from no page, and for its own pid', () => {
  const real = 'a'.repeat(32);
  const server = { isToken: (sent) => sent === real, ownPid: 7 };
  const asked = (change = {}) => { const refusal = refusalOf({ method: 'POST', pid: '7', headers: { 'x-monitor-token': real }, ...change }, server); return refusal ? refusal.status : 0; };
  assert.equal(asked(), 0);
  assert.equal(asked({ method: 'GET' }), 405);
  assert.equal(asked({ headers: {} }), 403);
  assert.equal(asked({ headers: { 'x-monitor-token': 'b'.repeat(32) } }), 403);
  assert.equal(asked({ headers: { cookie: `agentdesk_token_6400=${real}` } }), 403, 'the cookie of the page is not enough');
  assert.equal(asked({ headers: { 'x-monitor-token': real, origin: 'http://127.0.0.1:6400' } }), 403, 'a page sends its origin');
  assert.deepEqual([asked({ pid: '8' }), asked({ pid: null })], [409, 409]);
  server.isTokenPrivate = false;
  assert.deepEqual([asked(), asked({ headers: {} }), asked({ headers: { 'x-monitor-token': real, origin: 'http://127.0.0.1:6400' } })], [503, 503, 403], 'a token that others may know stops nothing');
});

const projectIn = async (name, port) => {
  const root = path.join(tmpDir('places-'), name);
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'monitor.json'), JSON.stringify({ name: 'temp', port, language: 'en', stateDir: '.monitor/state' }));
  return { root, stateDir: path.join(root, '.monitor', 'state'), env: envFor(root) };
};
// Each time on a new connection: one kept from a server that ended would be taken for no answer.
const who = (port) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: '/api/whoami', agent: false }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => resolve(JSON.parse(body)));
  }).on('error', () => resolve(null));
});

test('a full round in a folder with spaces and Arabic letters, with CRLF files: init, start, status, stop, restart', { timeout: 300000 }, async (t) => {
  const root = path.join(tmpDir('round-'), 'OneDrive - \u0627\u0644\u0639\u0645\u0644', 'my app');
  fs.mkdirSync(path.join(root, 'backlog', 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(root, 'backlog', 'tasks', 'task-1 - One.md'), ['---', 'id: TASK-1', 'title: One task', 'status: To Do', 'labels: []', '---', '', '- [x] #1 first', '- [ ] #2 second', ''].join('\r\n'));
  const env = envFor(root);
  const started = new Set(); // whatever the commands start is ended with the test, by its pid
  t.after(() => { for (const pid of started) { try { process.kill(pid); } catch { /* it ended */ } } });

  const init = run(root, env, 'control.js', ['init', '--language', 'en']);
  assert.equal(init.status, 0, init.text);
  const file = path.join(root, '.claude', 'monitor.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(config.port >= 6400, init.text);
  config.port = await freePort(); // not one that a monitor of this computer may use
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(config, null, 2).split('\n').join('\r\n')}\r\n`);
  const { port } = config;

  const start = run(root, env, 'control.js', ['start']);
  const first = await who(port);
  if (first) started.add(first.pid);
  assert.equal(start.status, 0, start.text);
  assert.match(start.text, /server started \(pid \d+\)/);
  assert.match(start.text, /off on Windows for now: the gate, and with it its kill guard and checkout guard, which refuse nothing here; the janitor/);
  assert.match(start.text, /not been tried on a Windows computer/);
  assert.match(start.text, /browser pane: added/);
  const state = await waitFor(async () => { const answer = await fetch(`http://127.0.0.1:${port}/api/state`); return answer.ok && answer.json(); }, { timeoutMs: 60000, what: 'the state' });
  assert.equal(state.machine.one, null, 'the load is not known');
  const task = state.tasks.find((one) => one.id === 'TASK-1');
  assert.deepEqual([task.title, task.acDone, task.acTotal], ['One task', 1, 2]);

  const status = run(root, env, 'control.js', ['status']);
  assert.equal(status.status, 0, status.text);
  assert.match(status.text, /server: +running \(pid \d+\)/);
  assert.match(status.text, /janitor: +off: AgentDesk does not stop processes on Windows yet/);

  // without its token nobody stops it
  const tokenFile = path.join(root, '.monitor', 'state', 'action-token');
  const token = fs.readFileSync(tokenFile, 'utf8');
  const post = async (headers, method = 'POST') => (await fetch(`http://127.0.0.1:${port}/api/stop?pid=${first.pid}`, { method, headers })).status;
  assert.deepEqual([await post({}), await post({ 'X-Monitor-Token': '0'.repeat(32) }), await post({ Cookie: `agentdesk_token_${port}=${token.trim()}` }), await post({ 'X-Monitor-Token': token.trim(), Origin: `http://127.0.0.1:${port}` }), await post({ 'X-Monitor-Token': token.trim() }, 'GET')], [403, 403, 403, 403, 405]);
  const unproven = [
    [() => fs.rmSync(tokenFile), /its token file is not there, so nothing proves/],
    [() => fs.writeFileSync(tokenFile, `${'0'.repeat(32)}\n`), /it does not know this project's token/],
    [() => fs.writeFileSync(tokenFile, 'not a token\n'), /its token file holds no token/],
  ];
  for (const [change, why] of unproven) {
    change();
    for (const verb of ['stop', 'restart']) {
      const refused = run(root, env, 'control.js', [verb]);
      assert.notEqual(refused.status, 0, refused.text);
      assert.match(refused.text, /server: NOT stopped, it still answers on port \d+/);
      assert.match(refused.text, why);
      assert.match(refused.text, /so nothing was ended\. To end it yourself: Task Manager, Details, /);
      assert.equal((await who(port)).pid, first.pid, `${verb}: the same server still runs`);
    }
  }
  fs.writeFileSync(tokenFile, token);

  const restart = run(root, env, 'control.js', ['restart']);
  assert.equal(restart.status, 0, restart.text);
  const second = await who(port);
  if (second) started.add(second.pid);
  assert.match(restart.text, /server: stopped \(pid \d+\), it ended itself/);
  assert.match(restart.text, /server: ready/);
  assert.notEqual(second.pid, first.pid);
  assert.notEqual(fs.readFileSync(tokenFile, 'utf8'), token, 'a new server, a new token');

  const stop = run(root, env, 'control.js', ['stop']);
  assert.equal(stop.status, 0, stop.text);
  assert.equal(await who(port), null);
  assert.equal(fs.existsSync(path.join(root, '.monitor', 'state', 'run', 'server.json')), false);
  const again = run(root, env, 'control.js', ['stop']);
  assert.deepEqual([again.status, /server: not running/.test(again.text)], [0, true], again.text);
});

test('a program that only says it is this project\'s monitor is not stopped, and neither is a server of an older version', { timeout: 120000 }, async (t) => {
  const port = await freePort();
  const { root, stateDir, env } = await projectIn('pretended', port);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'action-token'), `${'c'.repeat(32)}\n`);
  let answer = 404;
  const seen = [];
  const pretender = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8'); // as the real server
    if (req.url === '/api/whoami') { res.end(JSON.stringify({ project: 'temp', root, pid: process.pid })); return; }
    seen.push(req.method);
    res.writeHead(answer); res.end('{}');
  });
  await new Promise((resolve) => { pretender.listen(port, '127.0.0.1', resolve); });
  t.after(() => pretender.close());
  const stop = () => new Promise((resolve) => {
    childProcess.execFile(process.execPath, [path.join(MONITOR_DIR, 'control.js'), 'stop'], { cwd: root, encoding: 'utf8', env, windowsHide: true, timeout: 90000 }, (error, stdout, stderr) => resolve({ failed: Boolean(error), text: stdout + stderr }));
  });
  for (const [status, why] of [[404, /it is of an older version, which cannot be asked to stop/], [403, /it does not know this project's token/], [200, /it was asked to stop and still runs/]]) {
    answer = status;
    const { failed, text } = await stop();
    assert.equal(failed, true, text);
    assert.match(text, why);
    assert.equal((await who(port)).pid, process.pid, 'it still answers');
  }
  assert.deepEqual(seen, ['POST', 'POST', 'POST']);
});

test('a server whose token file is not proven private refuses to stop, also when an older token file is there, and says why', { ...onlyPlayed, timeout: 120000 }, async (t) => {
  for (const older of ['', 'd'.repeat(32)]) {
    const port = await freePort();
    const { root, stateDir, env } = await projectIn('unproven', port);
    fs.mkdirSync(stateDir, { recursive: true });
    if (older) fs.writeFileSync(path.join(stateDir, 'action-token'), `${older}\n`);
    const NODE_OPTIONS = `${env.NODE_OPTIONS} --require "${path.join(__dirname, 'support', 'token-file-unproven.js')}"`;
    const server = childProcess.spawn(process.execPath, [path.join(MONITOR_DIR, 'server.js')], { cwd: root, env: { ...env, NODE_OPTIONS }, stdio: 'ignore' });
    t.after(() => server.kill());
    const { pid } = await waitFor(() => who(port), { timeoutMs: 30000, what: 'the server' });
    for (const verb of ['stop', 'restart']) {
      const { status, text } = run(root, env, 'control.js', [verb]);
      assert.notEqual(status, 0, text);
      assert.match(text, /server: NOT stopped.*could not make sure that only you can read its token file, so it takes no clicks and no request to stop.*so nothing was ended\. To end it yourself: Task Manager/);
      assert.equal((await who(port)).pid, pid);
    }
  }
});

test('the server has no such request where processes can be stopped', onlyPlayed, async (t) => {
  const port = await freePort();
  const { root } = await projectIn('posix', port);
  const server = childProcess.spawn(process.execPath, [path.join(MONITOR_DIR, 'server.js')], { cwd: root, env: projectEnv({ root }), stdio: 'ignore' });
  t.after(() => server.kill());
  const answer = await waitFor(() => who(port), { timeoutMs: 30000, what: 'the server' });
  const token = fs.readFileSync(path.join(root, '.monitor', 'state', 'action-token'), 'utf8').trim();
  const { status } = await fetch(`http://127.0.0.1:${port}/api/stop?pid=${answer.pid}`, { method: 'POST', headers: { 'X-Monitor-Token': token } });
  assert.equal(status, 405);
  assert.equal((await who(port)).pid, answer.pid);
});

test('what is left out on Windows refuses in clear words: the gate, the closing janitor, bind', async () => {
  const { root, env } = await projectIn('left out', await freePort());
  const refused = [['verify.js', ['TASK-1'], /gate: not started: AgentDesk does not stop processes on Windows yet/], ['janitor.js', ['--apply'], /nothing was closed or removed: AgentDesk does not stop processes on Windows yet/], ['bind.js', ['bind', root], /`bind` is off on Windows for now/]];
  for (const [script, args, words] of refused) {
    const { status, text } = run(root, env, script, args);
    assert.notEqual(status, 0, script);
    assert.match(text, words);
  }
});

test('a port that a program holds without an answer is not taken: init says so, start says so', { timeout: 120000 }, async (t) => {
  const holder = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => { holder.listen(0, '127.0.0.1', resolve); });
  t.after(() => holder.close());
  const { port } = holder.address();
  const { root, env } = await projectIn('held', port);
  const start = await new Promise((resolve) => { childProcess.execFile(process.execPath, [path.join(MONITOR_DIR, 'control.js'), 'start'], { cwd: root, encoding: 'utf8', env, windowsHide: true }, (error, stdout, stderr) => resolve({ failed: Boolean(error), text: stdout + stderr })); });
  assert.equal(start.failed, true);
  assert.match(start.text, /port \d+ is (?:held by something that does not answer|already used by)/);
});

// ---- Files and numbers ----

test('CRLF and the mark of a Windows editor change nothing in what is read', () => {
  const text = '---\nid: TASK-1\ntitle: "two\n  lines"\nlabels:\n  - a\n---\n\nbody\n';
  const windows = `\uFEFF${text.split('\n').join('\r\n')}`;
  assert.equal(plainText(windows), text);
  assert.deepEqual(parseFrontmatter(windows), parseFrontmatter(text));
  assert.equal(parseFrontmatter(windows).title, 'two lines');
});

test('ping on Windows: its own letters, the full path, and an answer in any language', async () => {
  assert.deepEqual(pingArgs('192.0.2.1', 'win32'), ['-n', '1', '-w', '2000', '192.0.2.1']);
  const texts = { 'Reply from 192.0.2.1: bytes=32 time=14ms TTL=57': 14, 'Antwort von 192.0.2.1: Bytes=32 Zeit=9ms TTL=57': 9, 'R\u00e9ponse de 192.0.2.1 : octets=32 temps<1ms TTL=57': 1, 'Reply from 192.0.2.7: Destination host unreachable.': null };
  for (const [text, ms] of Object.entries(texts)) assert.equal(parseLatency(text), ms, text);
  const calls = [];
  const probe = createNetProbe({ platform: 'win32', exec: (program, args, options, done) => { calls.push([program, options.windowsHide]); done(null, Object.keys(texts)[0]); return {}; } });
  await probe.tick();
  assert.equal(probe.snapshot().ms, 14);
  assert.match(calls[0][0], /PING\.EXE$/);
  assert.equal(calls[0][1], true);
});
