// The git hook that keeps a protected branch on checked commits (plugin/git-hooks/reference-transaction), and `guard install`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, git, makeProject, projectEnv } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { mergeGuarded } = require('../plugin/monitor/lib/merge-guarded');

const guard = (project, ...args) => spawnSync(process.execPath, [CLI_FILE, 'guard', ...args], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
const hookOf = (project) => path.join(project.root, '.git', 'hooks', 'reference-transaction');

// A project with the hook in place, and a commit on the branch `work` that main does not have. "type": "module" is there because it
// changes how node reads a file without an extension.
const guarded = (config = {}) => {
  const project = makeProject({ withGit: true, config, files: { 'package.json': '{"type":"module"}\n' } });
  const out = guard(project, 'install');
  assert.equal(out.status, 0, out.stderr);
  const first = git(project.root, 'rev-parse', 'main');
  git(project.root, 'checkout', '-q', '-b', 'work');
  git(project.root, 'commit', '-q', '--allow-empty', '-m', 'second');
  return { ...project, first, commit: git(project.root, 'rev-parse', 'work') };
};
const move = (project, branch, commit = project.commit) => spawnSync('git', ['update-ref', `refs/heads/${branch}`, commit], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
const tip = (project, branch) => git(project.root, 'rev-parse', branch);
const writeLedger = (project, ...lines) => {
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'gate-ledger.jsonl'), lines.map((line) => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`).join(''));
};
const entry = (commit, result) => ({ commit, tree: 'a'.repeat(40), task: 'TASK-1', result, at: '2026-01-01T00:00:00.000Z' });
const assertRefused = (project, why) => {
  const out = move(project, 'main');
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, why);
  assert.equal(tip(project, 'main'), project.first);
};

test('a commit without a pass line is refused: no ledger, a line of another commit, a failed check', () => {
  const project = guarded();
  assertRefused(project, /agentdesk guard: refused: .*gate-ledger\.jsonl/);
  writeLedger(project, entry(project.first, 'pass'), entry(project.commit, 'fail'));
  assertRefused(project, /refs\/heads\/main is protected, and .* has no passed check of [0-9a-f]{40}/);
  assert.equal(move(project, 'other').status, 0, 'a branch that is not protected moves freely');
  assert.equal(tip(project, 'other'), project.commit);
});

test('a commit with a pass line is allowed, also after a failed check; deleting the branch is not', () => {
  const project = guarded();
  writeLedger(project, entry(project.commit, 'fail'), entry(project.commit, 'pass'));
  const out = move(project, 'main');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(tip(project, 'main'), project.commit);
  // Without the old value git gives the hook zeroes for both sides; with it, only the new side is zeroes.
  for (const old of [[], [project.commit]]) {
    const gone = spawnSync('git', ['update-ref', '-d', 'refs/heads/main', ...old], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
    assert.notEqual(gone.status, 0);
    assert.match(gone.stderr, /cannot be deleted or renamed/);
    assert.equal(tip(project, 'main'), project.commit);
  }
});

test('git pack-refs and git gc work, with no pass line, and the branch stays guarded once it is packed', () => {
  const project = guarded();
  const run = (...args) => spawnSync('git', args, { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
  for (const args of [['pack-refs', '--all'], ['gc', '-q']]) {
    const out = run(...args);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stderr, /agentdesk guard/);
  }
  assert.equal(fs.existsSync(path.join(project.root, '.git', 'refs', 'heads', 'main')), false, 'main is packed');
  writeLedger(project, entry(project.first, 'pass'));
  assertRefused(project, /has no passed check/);
  for (const old of [[], [project.first]]) assert.match(run('update-ref', '-d', 'refs/heads/main', ...old).stderr, /cannot be deleted or renamed/);
  assert.equal(tip(project, 'main'), project.first);
});

test('a broken ledger refuses, even when another line of it is a pass', () => {
  const project = guarded();
  writeLedger(project, entry(project.commit, 'pass'), '{"commit":"');
  assertRefused(project, /line 2 of .*gate-ledger\.jsonl cannot be read/);
});

test('protectedBranches names the branches; a config that cannot be used refuses', () => {
  const project = guarded({ protectedBranches: ['release'] });
  assert.notEqual(move(project, 'release').status, 0);
  assert.equal(move(project, 'main').status, 0);
  fs.writeFileSync(project.configFile, JSON.stringify({ protectedBranches: 'main' }));
  assert.match(move(project, 'other').stderr, /"protectedBranches" in monitor\.json must be a list/);
  fs.writeFileSync(project.configFile, '{');
  assert.notEqual(move(project, 'other').status, 0);
});

test('without node on the PATH the hook still works; without any node only a change of a branch is refused', () => {
  const project = guarded();
  writeLedger(project, entry(project.commit, 'pass'));
  const bare = path.join(project.root, 'bare-path');
  fs.mkdirSync(bare);
  const run = (...args) => spawnSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(), args, { cwd: project.root, encoding: 'utf8', env: { ...projectEnv(project), PATH: bare }, timeout: 30000 });
  assert.equal(run('update-ref', 'refs/heads/main', project.commit).status, 0, 'the node that installed the hook is used');
  fs.writeFileSync(hookOf(project), fs.readFileSync(hookOf(project), 'utf8').replace(/^NODE=.*$/m, "NODE='/no/such/node'"), { mode: 0o755 });
  for (const ref of ['refs/tags/t', 'refs/remotes/o/main']) assert.equal(run('update-ref', ref, project.first).status, 0, ref);
  assert.match(run('update-ref', 'refs/heads/other', project.first).stderr, /refused: no node.*delete .*reference-transaction/);
});

test('agentdesk merge moves the guarded branch: it writes the pass line before git moves it', async () => {
  const project = guarded();
  git(project.root, 'config', 'user.name', 't');
  git(project.root, 'config', 'user.email', 't@example.invalid');
  git(project.root, 'checkout', '-q', 'main');
  const config = loadConfig({ cwd: project.root, env: {} });
  const { outcome, commit, line } = await mergeGuarded({ config, task: 'TASK-7', branch: 'work', runGate: async () => 'pass' });
  assert.equal(outcome, 'merged', line);
  assert.equal(tip(project, 'main'), commit);
});

// The limits docs/REFERENCE.md names. When one of them fails, git has started to ask the hook: change that text.
test('what the hook cannot stop: a forced copy onto the branch; a refused forced rename loses the other branch', () => {
  const project = guarded();
  writeLedger(project);
  git(project.root, 'branch', 'spare', 'work');
  git(project.root, 'branch', '-C', 'work', 'main');
  assert.equal(tip(project, 'main'), project.commit, 'git copies a branch without a reference transaction');
  const out = spawnSync('git', ['branch', '-M', 'spare', 'main'], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /git fsck --lost-found/);
  assert.equal(git(project.root, 'for-each-ref', 'refs/heads/spare'), '');
});

test('guard install: a hook of someone else is left alone, our own is updated, other words exit 2', () => {
  const project = makeProject({ withGit: true });
  const foreign = '#!/bin/sh\n# mine\nexit 0\n';
  fs.mkdirSync(path.dirname(hookOf(project)), { recursive: true });
  fs.writeFileSync(hookOf(project), foreign);
  const refused = guard(project, 'install');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /a hook AgentDesk did not write/);
  assert.equal(fs.readFileSync(hookOf(project), 'utf8'), foreign);

  fs.rmSync(hookOf(project));
  assert.match(guard(project, 'install').stdout, /^installed: /);
  const installed = fs.readFileSync(hookOf(project), 'utf8');
  fs.appendFileSync(hookOf(project), '# older\n');
  assert.match(guard(project, 'install').stdout, /^updated: /);
  assert.equal(fs.readFileSync(hookOf(project), 'utf8'), installed);
  for (const args of [[], ['remove'], ['install', 'x']]) assert.equal(guard(project, ...args).status, 2);
});
