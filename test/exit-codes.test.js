// The exit code table of the reference, held to the command line: every command is in exactly one row, and what it really
// exits with (no config, wrong arguments, no server, a taken port) is what its row says.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { CLI_FILE, makeProject, projectEnv, quietPort, tmpDir } = require('./helpers');

const rowsOf = (file, heading) => {
  const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const from = text.indexOf(`\n### ${heading}`);
  assert.ok(from > 0, `${file}: no "${heading}" section`);
  const table = /\n((?:\|.*\n)+)/.exec(text.slice(from));
  return table[1].trimEnd().split('\n').slice(2).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
};
const tableOf = (file, heading) => new Map(rowsOf(file, heading).flatMap(([names, ...cells]) => [...names.matchAll(/`([^`]+)`/g)].map(([, name]) => [name, cells])));
const table = tableOf('docs/REFERENCE.md', 'Exit codes');

const emptyEnv = (extra = {}) => projectEnv({}, { HOME: tmpDir('agentdesk-home-'), ...extra });
const run = (cwd, args, env = emptyEnv()) => spawnSync(process.execPath, [CLI_FILE, ...args], { cwd, env, encoding: 'utf8', input: '', timeout: 30000 });
const commands = [...run(tmpDir(), ['help']).stdout.matchAll(/^ {2}([a-z-]+) /gm)].map(([, name]) => name);

// the column (the exit code) of a row whose text speaks of a missing config
const noConfigCode = (name) => table.get(name).findIndex((cell) => /no config/i.test(cell));

test('every command is in exactly one row, in both languages, with the same codes used', () => {
  assert.ok(commands.length > 15);
  const named = rowsOf('docs/REFERENCE.md', 'Exit codes').flatMap(([names]) => [...names.matchAll(/`([^`]+)`/g)].map(([, name]) => name));
  assert.deepEqual([...named].sort(), [...commands, 'help', '--version'].sort());
  const filled = (map) => [...map].map(([name, cells]) => [name, cells.map(Boolean)]);
  assert.deepEqual(filled(tableOf('docs/ar/REFERENCE.md', 'رموز الخروج')), filled(table));
});

test('without a config each command exits with the code its row gives', () => {
  const args = { feed: ['hi'], agent: ['row-1', 'executor', 'done'], card: ['action-done', '{"id":"x"}'], deploy: ['r', 'abc1234'], 'state-set': ['agents', 'k', '1'], gate: ['MAIN'], watch: ['--once'], bind: ['.'] };
  const others = ['init', 'unbind', 'credit-key', ...(process.platform === 'win32' ? ['bind'] : [])]; // `bind` is off on Windows and says so first (windows-control.test.js)
  for (const name of commands.filter((command) => !others.includes(command))) {
    const env = emptyEnv(name === 'bind' ? { CLAUDE_CODE_SESSION_ID: 'exit-codes-test' } : {});
    const { status, stderr } = run(tmpDir(), [name, ...(args[name] || [])], env);
    assert.ok(noConfigCode(name) > 0, `${name}: its row says nothing about a missing config`);
    assert.equal(status, noConfigCode(name), `${name}: ${stderr}`);
  }
});

test('wrong arguments and unknown words exit 2; help and the version exit 0', () => {
  const project = makeProject();
  const bad = { init: ['two', 'names'], feed: [], agent: [], card: [], deploy: [], 'state-set': [], gate: [], survey: ['--what'], usage: ['--what'], 'ready-stats': ['--days', 'x'], janitor: ['--kinds=what'], bind: ['a', 'b'], unbind: ['a'], 'push-guard': ['loud'] };
  for (const [name, args] of Object.entries(bad)) assert.equal(run(project.root, [name, ...args], projectEnv(project)).status, 2, name);
  assert.equal(run(project.root, ['no-such-command']).status, 2);
  // a name every object inherits is no verb of `card`
  for (const inherited of ['toString', 'constructor', '__proto__']) assert.equal(run(project.root, ['card', inherited, '{}'], projectEnv(project)).status, 2, `card ${inherited}`);
  for (const word of ['help', '--version']) assert.equal(run(project.root, [word]).status, 0, word);
});

test('a port another program holds: 3 from status, start, stop and serve; status is 4 when nothing runs', async (t) => {
  const quiet = makeProject({ config: { port: quietPort() } });
  assert.equal(run(quiet.root, ['status'], projectEnv(quiet)).status, 4);
  assert.match(table.get('status')[4], /does not run/);
  const other = net.createServer((socket) => socket.end('not a monitor\r\n'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  const taken = makeProject({ config: { port: other.address().port } });
  // not spawnSync: this process has to answer on the port meanwhile
  const exitOf = (name) => new Promise((resolve) => spawn(process.execPath, [CLI_FILE, name], { cwd: taken.root, env: projectEnv(taken), stdio: 'ignore' }).on('close', resolve));
  for (const name of ['status', 'start', 'stop', 'serve']) {
    assert.ok(table.get(name === 'start' ? 'start' : name)[3], `${name}: its row says nothing about a taken port`);
    assert.equal(await exitOf(name), 3, name);
  }
});

test('state that does not allow the action is 1, not 2', () => {
  const project = makeProject();
  const env = projectEnv(project);
  for (const args of [['agent', 'nobody', '--progress', '1'], ['card', 'action-done', '{"id":"nobody"}'], ['card', 'request-close', '{"id":"00000000","status":"done"}']]) assert.equal(run(project.root, args, env).status, 1, args.join(' '));
});

test('start succeeds without a janitor only when it says so', (t) => {
  const project = makeProject({ config: { port: quietPort(), openInBrowser: false } });
  const env = projectEnv(project);
  t.after(() => run(project.root, ['stop'], env));
  // a janitor recorded from another container, with a fresh log: it cannot be judged from here, so none is started
  for (const folder of ['run', 'logs']) fs.mkdirSync(path.join(project.stateDir, folder), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'janitor.json'), JSON.stringify({ pid: 1, space: 'elsewhere' }));
  fs.writeFileSync(path.join(project.stateDir, 'logs', 'janitor-watch.log'), '');
  const started = run(project.root, ['start'], env);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /janitor watcher not started[^\n]*\nwarning: the monitor runs WITHOUT its janitor/);
  fs.rmSync(path.join(project.stateDir, 'run', 'janitor.json'));
});
