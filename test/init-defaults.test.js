// `init` without a name, a port or both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { CLI_FILE, tmpDir, projectEnv, quietPort, git } = require('./helpers');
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
// quietPort is one number per test file, and a port a listed project holds is refused: each use here gets its own.
let used = 0;
const ownPort = () => quietPort() + used++;
const config = (root) => JSON.parse(fs.readFileSync(path.join(root, '.claude', 'monitor.json'), 'utf8'));
const listen = async (t, port) => {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  t.after(() => server.close());
};

test('init with no values takes the folder name and a free port from 6400, and says both', (t) => {
  const root = folder(t, 'My "quoted" app');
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
  const port = String(ownPort());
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
  for (const order of [(number) => ['my-app', number], (number) => [number, 'my-app'], (number) => ['--name', 'my-app', '--port', number]]) {
    const port = String(ownPort()); // one each: a port a listed project holds is refused
    const args = order(port);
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
  const port = ownPort();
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

const portsFile = () => path.join(process.env.AGENTDESK_HOME, 'ports.json');
const listed = () => JSON.parse(fs.readFileSync(portsFile(), 'utf8'));
const entryOf = (root) => Object.entries(listed()).filter(([, folderOf]) => folderOf === fs.realpathSync(root)).map(([port]) => Number(port));

test('projects anywhere on the computer get their own ports from the list, and init says why it passed one over', (t) => {
  const first = folder(t, 'one', 'deep');
  assert.equal(init(first).status, 0);
  const { port } = config(first);
  assert.deepEqual(entryOf(first), [port]);
  const second = folder(t, 'two', 'other');
  const out = init(second);
  assert.equal(out.status, 0, out.stderr);
  assert.notEqual(config(second).port, port);
  assert.match(out.stdout, new RegExp(`^passed over: .*\\b${port} is held by the project in .*deep`, 'm'));
  const refused = init(folder(t, 'three', 'x'), String(port));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is already used by the project in .*deep.* \(in this computer's port list/);
  assert.match(refused.stderr, /To keep port \d+: if that project is no longer used, remove its line from that file \(or change its port\) and run init again\./);
});

test('an entry whose project is gone or changed its port holds nothing', (t) => {
  const gone = folder(t, 'gone');
  const port = ownPort();
  assert.equal(init(gone, String(port)).status, 0);
  fs.rmSync(path.join(gone, '.claude'), { recursive: true });
  const moved = folder(t, 'moved');
  assert.equal(init(moved, String(port)).status, 0, 'the folder has no monitor any more');
  assert.deepEqual(entryOf(moved), [port]);
  fs.writeFileSync(path.join(moved, '.claude', 'monitor.json'), JSON.stringify({ ...config(moved), port: ownPort() }));
  const next = init(folder(t, 'next'), String(port));
  assert.equal(next.status, 0, `that project names another port now: ${next.stderr}`);
});

test('start lists the port of a project the list does not know', { skip: !psWorks && 'ps is blocked here (sandbox)' }, (t) => {
  const root = folder(t, 'older');
  assert.equal(init(root, String(ownPort())).status, 0);
  fs.rmSync(portsFile(), { force: true });
  fs.rmSync(`${portsFile()}.prev`, { force: true });
  const run = (verb) => spawnSync(process.execPath, [CLI_FILE, verb], { cwd: root, env: projectEnv({ root }), encoding: 'utf8' });
  t.after(() => run('stop'));
  const out = run('start');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(entryOf(root), [config(root).port]);
});

test('a list that is a link, writable by others, broken or too large is not used, is left as it is, and init says so', { skip: process.platform === 'win32' && 'no file modes on Windows' }, (t) => {
  const holder = folder(t, 'holder');
  const port = String(ownPort());
  assert.equal(init(holder, port).status, 0);
  const good = fs.readFileSync(portsFile(), 'utf8');
  const elsewhere = path.join(folder(t, 'target'), 'list.json');
  const spoil = [
    [/it is a link/, () => { fs.writeFileSync(elsewhere, good); fs.symlinkSync(elsewhere, portsFile()); }],
    [/other users can write it/, () => { fs.writeFileSync(portsFile(), good); fs.chmodSync(portsFile(), 0o622); }],
    [/it is not valid JSON/, () => fs.writeFileSync(portsFile(), good.replace('}', ',}'), { mode: 0o600 })],
    [/it is not a JSON object/, () => fs.writeFileSync(portsFile(), '[]', { mode: 0o600 })],
    [/it is too large/, () => fs.writeFileSync(portsFile(), good.padEnd(1024 * 1024 + 1), { mode: 0o600 })],
  ];
  t.after(() => fs.rmSync(portsFile(), { force: true }));
  for (const [why, make] of spoil) {
    fs.rmSync(portsFile(), { force: true });
    make();
    const before = fs.readFileSync(portsFile(), 'utf8');
    const out = init(folder(t, 'new'), port);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, new RegExp(`^port list: .* is not used \\(${why.source}\\)`, 'm'));
    assert.equal(fs.readFileSync(portsFile(), 'utf8'), before);
  }
});

test('start leaves a port to the other project whose config names it, and says so', { skip: !psWorks && 'ps is blocked here (sandbox)' }, (t) => {
  const holder = folder(t, 'keeps');
  const port = ownPort();
  assert.equal(init(holder, String(port)).status, 0);
  const other = folder(t, 'wants');
  assert.equal(init(other, String(ownPort())).status, 0);
  fs.writeFileSync(path.join(other, '.claude', 'monitor.json'), JSON.stringify({ ...config(other), port, janitor: { enabled: false } }));
  const run = (verb) => spawnSync(process.execPath, [CLI_FILE, verb], { cwd: other, env: projectEnv({ root: other }), encoding: 'utf8' });
  t.after(() => run('stop'));
  const out = run('start');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`^port list: port ${port} stays listed for the project in .*keeps`, 'm'));
  assert.deepEqual(entryOf(holder), [port]);
});

test('two projects that ended with one port: the second start says whose it is', { skip: !psWorks && 'ps is blocked here (sandbox)' }, async (t) => {
  const roots = [folder(t, 'f'), folder(t, 'g')];
  const port = String(ownPort());
  const [first, second] = roots;
  assert.equal(init(first, 'first', port).status, 0);
  // init refuses the listed port, so the second project got it by hand
  assert.equal(init(second, 'second', String(ownPort())).status, 0);
  fs.writeFileSync(path.join(second, '.claude', 'monitor.json'), JSON.stringify({ ...config(second), port: Number(port) }));
  const server = spawn(process.execPath, [CLI_FILE, 'serve'], { cwd: first, env: projectEnv({ root: first }), stdio: 'ignore' });
  t.after(() => server.kill('SIGTERM'));
  const answers = async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/whoami`)).ok; } catch { return false; } };
  for (let i = 0; i < 100 && !(await answers()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  const out = spawnSync(process.execPath, [CLI_FILE, 'start'], { cwd: second, env: projectEnv({ root: second }), encoding: 'utf8' });
  assert.equal(out.status, 3, out.stderr);
  assert.match(out.stderr, /already used by the monitor of project "first"/);
});

const MONITOR = '.monitor/';
const gitFolder = (t, ignore) => {
  const root = folder(t, 'app');
  git(root, 'init', '-q', '-b', 'main');
  if (ignore !== undefined) {
    fs.writeFileSync(path.join(root, '.gitignore'), ignore);
    git(root, 'add', '-f', '.gitignore');
    git(root, 'commit', '-q', '-m', 'first');
  }
  return root;
};
const ignoreOf = (root) => fs.readFileSync(path.join(root, '.gitignore'), 'utf8');

test('init adds .monitor/ to .gitignore, keeping what is there and its line endings, and says so', (t) => {
  const cases = [
    [undefined, '.monitor/\n'],
    ['', '.monitor/\n'],
    ['node_modules/\n', 'node_modules/\n.monitor/\n'],
    ['node_modules/', 'node_modules/\n.monitor/\n'],
    ['node_modules/\r\ndist/\r\n', 'node_modules/\r\ndist/\r\n.monitor/\r\n'],
    ['node_modules/\r\ndist/', 'node_modules/\r\ndist/\r\n.monitor/\r\n'],
  ];
  for (const [before, after] of cases) {
    const root = gitFolder(t, before);
    const out = init(root);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^added \.monitor\/ to \.gitignore/m);
    assert.equal(ignoreOf(root), after, JSON.stringify(before));
    assert.doesNotMatch(out.stdout, /uncommitted/, 'the file it wrote is not work under way');
  }
});

test('init leaves .gitignore alone when git ignores the folder already, and outside git', (t) => {
  for (const before of [`${MONITOR}\n`, '/.monitor\n', '.*\n']) {
    const root = gitFolder(t, before);
    const out = init(root);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /\.gitignore/);
    assert.equal(ignoreOf(root), before);
  }
  const plain = folder(t, 'plain');
  const out = init(plain);
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /\.gitignore/);
  assert.equal(fs.existsSync(path.join(plain, '.gitignore')), false);
});

test('the line is there and a later rule undoes it: init says so and adds nothing', (t) => {
  const root = gitFolder(t, '.monitor/\n!.monitor/\n');
  const out = init(root);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^warning: \.monitor\/ was not added to \.gitignore \(the line is there/m);
  assert.equal(ignoreOf(root), '.monitor/\n!.monitor/\n');
});

test('a .gitignore that is a link is left as it is, with a warning', (t) => {
  const root = gitFolder(t);
  fs.writeFileSync(path.join(root, 'shared'), 'a\n');
  fs.symlinkSync('shared', path.join(root, '.gitignore'));
  const out = init(root);
  assert.match(out.stdout, /^warning: \.monitor\/ was not added to \.gitignore/m);
  assert.equal(fs.readFileSync(path.join(root, 'shared'), 'utf8'), 'a\n');
});

test('the warning about a state folder git does not ignore is for the first start only', (t) => {
  const { stateNotIgnored, isFirstWarning } = require('../plugin/monitor/lib/state-ignored');
  const root = gitFolder(t);
  const config = { repo: root, stateDir: path.join(root, '.monitor', 'state') };
  assert.notEqual(stateNotIgnored(config), '');
  assert.deepEqual([isFirstWarning(config.stateDir), isFirstWarning(config.stateDir), isFirstWarning(config.stateDir)], [true, false, false]);
});
