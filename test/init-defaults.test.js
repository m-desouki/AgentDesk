// `init` without a name, a port or both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { CLI_FILE, tmpDir, projectEnv, quietPort } = require('./helpers');
const { writeBinding } = require('../plugin/monitor/lib/session-binding');

const psWorks = spawnSync('ps', ['-p', String(process.pid)]).status === 0;
const folder = (t, ...names) => {
  const top = tmpDir('init-defaults-');
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const dir = path.join(top, ...names);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const init = (root, ...args) => spawnSync(process.execPath, [CLI_FILE, 'init', ...args], { cwd: root, env: projectEnv({ root }), encoding: 'utf8' });
const config = (root) => JSON.parse(fs.readFileSync(path.join(root, '.claude', 'monitor.json'), 'utf8'));
const listen = async (t, port) => {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  t.after(() => server.close());
};

test('init with no values takes the folder name and a free port from 6400, and says both', (t) => {
  // no folder has a quote in its name on Windows
  const root = folder(t, process.platform === 'win32' ? 'My quoted app' : 'My "quoted" app');
  const out = init(root);
  assert.equal(out.status, 0, out.stderr);
  const { name, port } = config(root);
  assert.equal(name, 'My quoted app');
  assert.ok(port >= 6400 && port < 6600, String(port));
  assert.match(out.stdout, /^name: "My quoted app" \(none given: the folder's name\)$/m);
  assert.match(out.stdout, new RegExp(`^port: ${port} \\(none given: the first free one from 6400\\); the page will be at http://127\\.0\\.0\\.1:${port}$`, 'm'));
  assert.match(out.stdout, /^to change: edit "name" or "port" in .*monitor\.json/m);
});

test('a name alone or a port alone is kept as given, the other is chosen; both given say nothing about a choice', (t) => {
  const port = String(quietPort());
  const onlyName = folder(t, 'one');
  const named = init(onlyName, 'my-app');
  assert.equal(named.status, 0, named.stderr);
  assert.equal(config(onlyName).name, 'my-app');
  assert.doesNotMatch(named.stdout, /^name: /m);
  assert.match(named.stdout, /^to change: edit "port" in /m);
  const onlyPort = folder(t, 'two');
  const numbered = init(onlyPort, port);
  assert.equal(numbered.status, 0, numbered.stderr);
  assert.deepEqual([config(onlyPort).name, config(onlyPort).port], ['two', Number(port)]);
  assert.match(numbered.stdout, /^to change: edit "name" in /m);
  for (const args of [['my-app', port], [port, 'my-app'], ['--name', 'my-app', '--port', port]]) {
    const root = folder(t, 'three');
    const out = init(root, ...args);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual([config(root).name, config(root).port], ['my-app', Number(port)]);
    assert.doesNotMatch(out.stdout, /none given|to change:/);
  }
});

test('a chosen port is none that a neighbour or a bound monitor names, or that a program listens on', async (t) => {
  const first = folder(t, 'a');
  assert.equal(init(first).status, 0);
  const free = config(first).port;
  const beside = path.join(path.dirname(first), 'b');
  fs.mkdirSync(beside);
  assert.equal(init(beside).status, 0);
  assert.ok(config(beside).port > free, 'the stopped neighbour keeps its port');

  const elsewhere = folder(t, 'c');
  writeBinding('session-of-the-test', { file: path.join(first, '.claude', 'monitor.json'), root: first, name: 'a' });
  t.after(() => fs.rmSync(path.join(process.env.AGENTDESK_HOME, 'sessions', 'session-of-the-test.json'), { force: true }));
  assert.equal(init(elsewhere).status, 0);
  assert.notEqual(config(elsewhere).port, free, 'a monitor this account knows keeps its port too');

  const busy = folder(t, 'd');
  await listen(t, config(elsewhere).port);
  assert.equal(init(busy).status, 0);
  assert.notEqual(config(busy).port, config(elsewhere).port);
});

test('a port that is given and taken is refused, and unclear words are a usage error', async (t) => {
  const port = quietPort();
  await listen(t, port);
  const root = folder(t, 'e');
  const taken = init(root, String(port));
  assert.equal(taken.status, 1);
  assert.match(taken.stderr, /is already used by another program/);
  for (const args of [['my', 'app'], ['6401', '--port', '6402'], ['--name', ''], ['--port', 'x'], ['-p', '6401']]) assert.equal(init(root, ...args).status, 2, args.join(' '));
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
});

test('an option init does not know is a usage error, and nothing is written', (t) => {
  const root = folder(t, 'h');
  for (const args of [['--lang', 'ar'], ['--name=foo', 'x'], ['--title', 'T', '--colour', 'red']]) {
    const out = init(root, ...args);
    assert.equal(out.status, 2, args.join(' '));
    assert.match(out.stderr, /unknown option --/);
  }
  assert.equal(fs.existsSync(path.join(root, '.claude')), false);
  const known = init(root, '--name', 'h', '--title', 'H', '--language', 'ar', '--repo', '.');
  assert.equal(known.status, 0, known.stderr);
  assert.equal(config(root).language, 'ar');
});

test('two projects that ended with one port: the second start says whose it is', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const roots = [folder(t, 'f'), folder(t, 'g')];
  const port = String(quietPort());
  const [first, second] = roots;
  for (const root of roots) assert.equal(init(root, root === first ? 'first' : 'second', port).status, 0);
  const server = spawn(process.execPath, [CLI_FILE, 'serve'], { cwd: first, env: projectEnv({ root: first }), stdio: 'ignore' });
  t.after(() => server.kill('SIGTERM'));
  const answers = async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/whoami`)).ok; } catch { return false; } };
  for (let i = 0; i < 100 && !(await answers()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  const out = spawnSync(process.execPath, [CLI_FILE, 'start'], { cwd: second, env: projectEnv({ root: second }), encoding: 'utf8' });
  assert.equal(out.status, 3, out.stderr);
  assert.match(out.stderr, /already used by the monitor of project "first"/);
});
