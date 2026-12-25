// The first minutes of a new project: init where a file cannot be written (the command sandbox protects .claude/launch.json),
// the main branch init takes from git, the session guard before the monitor was ever started, and what a hook reads fast.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');
const { withoutRole, CLI_FILE, PLUGIN_DIR, aloneDir, git, makeProject, quietPort, runScript, cpuMs } = require('./helpers');
const { parseFrontmatter } = require('../plugin/monitor/lib/frontmatter');

const env = (root, extra = {}) => ({ PATH: process.env.PATH, HOME: path.dirname(root), AGENTDESK_HOME: path.join(path.dirname(root), '.agentdesk'), ...extra });
const init = async (root) => {
  const port = await quietPort();
  return { port, ...spawnSync(process.execPath, [CLI_FILE, 'init', '--name', 'trial', '--port', String(port)], { cwd: root, env: env(root), encoding: 'utf8' }) };
};
const repoDir = (branch = 'main') => {
  const root = aloneDir('agentdesk-first-');
  git(root, 'init', '-q', '-b', branch, '.');
  return root;
};
const commit = (root) => git(root, 'commit', '-q', '--allow-empty', '-m', 'first');
const configOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.claude', 'monitor.json'), 'utf8'));
const noStack = (text) => assert.doesNotMatch(text, /\n\s+at |node:fs/);

// A folder where the file should be fails for every user, root too; the permission case needs a normal user.
const UNWRITABLE = {
  'a folder in its place': (file) => fs.mkdirSync(file, { recursive: true }),
  'no permission to write': (file) => { fs.writeFileSync(file, '{"version":"0.0.1","configurations":[]}\n'); fs.chmodSync(file, 0o444); },
  'no permission to read': (file) => { fs.writeFileSync(file, '{}\n'); fs.chmodSync(file, 0o000); },
};

for (const [how, block] of Object.entries(UNWRITABLE)) {
  test(`init finishes when .claude/launch.json cannot be used (${how}) and says what adds the entry`, { skip: how.startsWith('no permission') && process.getuid?.() === 0 }, async () => {
    const root = repoDir();
    fs.mkdirSync(path.join(root, '.claude'));
    const file = path.join(root, '.claude', 'launch.json');
    block(file);
    const result = await init(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /browser pane: not added, .*launch\.json could not be (read|written) \(E[A-Z]+\).*start/);
    assert.match(result.stdout, /next: \/agentdesk:start/);
    noStack(result.stdout + result.stderr);
    assert.equal(configOf(root).port, result.port);
  });
}

test('init that cannot write monitor.json says so in one line and leaves nothing', async () => {
  const root = repoDir();
  fs.writeFileSync(path.join(root, '.claude'), 'a file where the folder should be\n');
  const result = await init(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^agentdesk: nothing was set up: .*monitor\.json" could not be written \(E[A-Z]+\)/);
  assert.equal(result.stderr.trim().split('\n').length, 1);
  assert.ok(!fs.existsSync(path.join(root, '.monitor')));
});

test('init writes mainBranch only when git shows one that is not main', async () => {
  const written = async (root) => { const result = await init(root); assert.equal(result.status, 0, result.stderr); return configOf(root).mainBranch; };
  assert.equal(await written(repoDir('main')), undefined);
  assert.equal(await written(repoDir('master')), 'master'); // no commit yet
  const only = repoDir('develop'); commit(only);
  assert.equal(await written(only), 'develop');
  const unclear = repoDir('develop'); commit(unclear); git(unclear, 'branch', 'other');
  assert.equal(await written(unclear), undefined);
  const trunk = repoDir('trunk'); commit(trunk); git(trunk, 'branch', 'other');
  assert.equal(await written(trunk), 'trunk');
  const both = repoDir('master'); commit(both); git(both, 'branch', 'main');
  assert.equal(await written(both), undefined);
  const cloned = repoDir('feature'); commit(cloned);
  git(cloned, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
  git(cloned, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  assert.equal(await written(cloned), 'develop');
  assert.equal(await written(aloneDir('agentdesk-first-')), undefined); // not a git repository
});

test('before the monitor was ever started the session guard says nothing; after it, it does', async () => {
  const project = makeProject();
  const fire = (event) => runScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } }).stdout.trim();
  const stop = { hook_event_name: 'Stop', last_assistant_message: 'Do you want the lanes changed?' };
  assert.equal(fire(stop), '');
  assert.equal(withoutRole(JSON.parse(fire({ hook_event_name: 'UserPromptSubmit', prompt: 'hello' })).hookSpecificOutput.additionalContext), '', 'only the role lines, which come always (test/coordinator-role.test.js)');
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'action-token'), 'x\n');
  assert.match(fire(stop), /"decision":"block"/);
  fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'run', 'server.json'), '{"pid":1}\n'); // left by a server that crashed
  assert.match(fire({ hook_event_name: 'UserPromptSubmit', prompt: 'hello' }), /button watcher/);
});

test('a janitor that cannot be looked at is not called broken: no line says to stop it or delete its record', () => {
  const project = makeProject();
  const run = path.join(project.stateDir, 'run');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'janitor.json'), JSON.stringify({ pid: process.pid, script: 'janitor.js' }));
  const bin = path.join(project.root, 'bin'); // a ps that may not look, as in a command sandbox
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'ps'), '#!/bin/sh\necho "ps: Operation not permitted" >&2\nexit 1\n', { mode: 0o755 });
  const { stdout } = runScript(project, path.join(PLUGIN_DIR, 'monitor', 'control.js'), ['status'], { env: { PATH: `${bin}:${process.env.PATH}` } });
  assert.match(stdout, /janitor: +pid \d+ cannot be checked from here, a command sandbox hides it: `status` in your own terminal shows it/);
  assert.doesNotMatch(stdout, /by hand|delete/i);
});

test('a quoted value that never closes is read in linear time', () => {
  const folded = (quote, count) => `---\ntitle: ${quote}open\n${'  more words here\n'.repeat(count)}id: TASK-1\n---\n`;
  for (const quote of ['"', "'"]) {
    const ms = cpuMs(() => assert.equal(parseFrontmatter(folded(quote, 100000)).id, 'TASK-1'));
    assert.ok(ms < 5000, `${ms} ms`); // quadratic took minutes at this size
  }
});

test('ownerSteps is checked even when closingCheck wins', () => {
  const { loadConfig } = require('../plugin/monitor/lib/config');
  const project = makeProject({ config: { closingCheck: true, ownerSteps: 'yes' } });
  assert.throws(() => loadConfig({ cwd: project.root, env: {} }), /"ownerSteps" must be/);
});
