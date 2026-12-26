// The git hook that keeps a protected branch on checked commits (plugin/git-hooks/reference-transaction), and `guard install`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { CLI_FILE, PLUGIN_DIR, git, makeProject, projectEnv, tmpDir } = require('./helpers');
const { loadConfig } = require('../plugin/monitor/lib/config');
const { mergeGuarded, protectedBranchesOf } = require('../plugin/monitor/lib/merge-guarded');
const { staleHookWarning } = require('../plugin/monitor/lib/guard-install');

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
  assert.match(move(project, 'other').stderr, /"protectedBranches" must be a list/);
  fs.writeFileSync(project.configFile, '{');
  assert.notEqual(move(project, 'other').status, 0);
});

// git merge and git commit write the files before the ref moves, so the hook sees the config of the commit it is asked about.
const gitRun = (project, ...args) => spawnSync('git', args, { cwd: project.root, encoding: 'utf8', timeout: 30000,
  env: { ...projectEnv(project), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
const unprotectMain = (project) => {
  const raw = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
  fs.writeFileSync(project.configFile, JSON.stringify({ ...raw, protectedBranches: ['release'] }));
};

test('a commit that takes main out of protectedBranches cannot land on main: not by a fast-forward, not by a commit on main', () => {
  const project = guarded();
  writeLedger(project, entry(project.first, 'pass'));
  unprotectMain(project);
  assert.equal(gitRun(project, 'commit', '-q', '-am', 'unprotect').status, 0, 'work is not protected');
  const edit = tip(project, 'work');
  git(project.root, 'checkout', '-q', 'main');
  const merged = gitRun(project, 'merge', '--ff-only', 'work');
  assert.notEqual(merged.status, 0);
  assert.match(merged.stderr, /refs\/heads\/main is protected, and .* has no passed check/);
  assert.equal(tip(project, 'main'), project.first);
  // the working tree now holds the edited config, and main stays protected
  assert.match(fs.readFileSync(project.configFile, 'utf8'), /release/);
  assert.notEqual(move(project, 'main', edit).status, 0);
  assert.notEqual(move(project, 'release').status, 0, 'the branches of the config are protected too');

  const other = guarded();
  writeLedger(other, entry(other.first, 'pass'));
  git(other.root, 'checkout', '-q', 'main');
  unprotectMain(other);
  const committed = gitRun(other, 'commit', '-q', '-am', 'unprotect');
  assert.notEqual(committed.status, 0);
  assert.match(committed.stderr, /refs\/heads\/main is protected/);
  assert.equal(tip(other, 'main'), other.first);
  // guard install again is the way to protect fewer branches
  assert.equal(guard(other, 'install').status, 0);
  assert.equal(move(other, 'main').status, 0);
});

test('a config that names another ledger does not let an ungated move pass, until guard install runs again', () => {
  const project = guarded();
  const elsewhere = path.join(project.root, 'other-state');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'gate-ledger.jsonl'), `${JSON.stringify(entry(project.commit, 'pass'))}\n`);
  const raw = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
  fs.writeFileSync(project.configFile, JSON.stringify({ ...raw, stateDir: 'other-state' }));
  assertRefused(project, /the config now names the ledger .*other-state.*gate-ledger\.jsonl, but the hook was installed with .*run guard install again/);
  assert.equal(guard(project, 'install').status, 0);
  const out = move(project, 'main');
  assert.equal(out.status, 0, out.stderr);
});

// The hook and `agentdesk merge` read the list with one parse.
test('a list that is not usable is refused by the hook, by merge and by guard install, never read as "protect nothing"', async () => {
  for (const names of [[], ['refs/heads/main'], ['heads/main'], ['main '], [' main'], [''], [7], 'main', null]) {
    const project = guarded();
    writeLedger(project, entry(project.commit, 'pass'));
    const raw = { ...JSON.parse(fs.readFileSync(project.configFile, 'utf8')), protectedBranches: names };
    fs.writeFileSync(project.configFile, JSON.stringify(raw));
    const why = /"protectedBranches" must be a list of one or more names of git branches/;
    for (const branch of ['main', 'other']) assert.match(move(project, branch).stderr, why, JSON.stringify(names));
    assert.equal(tip(project, 'main'), project.first);
    assert.throws(() => protectedBranchesOf(loadConfig({ cwd: project.root, env: {} })), why, JSON.stringify(names));
    const again = guard(project, 'install');
    assert.equal(again.status, 1);
    assert.match(again.stderr, why);
  }
});

test('the hook protects the same names merge does', () => {
  for (const names of [undefined, ['main'], ['release', 'main']]) {
    const project = guarded(names ? { protectedBranches: names } : {});
    for (const name of protectedBranchesOf(loadConfig({ cwd: project.root, env: {} }))) assert.notEqual(move(project, name).status, 0, name);
  }
});

test('a project config may not set "root" or point "stateDir" outside, as in loadConfig; one named by AGENTDESK_CONFIG may', () => {
  const outside = tmpDir();
  fs.writeFileSync(path.join(outside, 'gate-ledger.jsonl'), '');
  const cases = [
    [{ root: outside }, /"root" is only allowed in a file named by AGENTDESK_CONFIG/],
    [{ stateDir: outside }, /"stateDir" points outside the project root/],
    [{ stateDir: 'link' }, /"stateDir" .* leads outside the project root through a symlink/],
  ];
  for (const [change, why] of cases) {
    const project = guarded();
    fs.symlinkSync(outside, path.join(project.root, 'link'));
    const raw = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
    fs.writeFileSync(project.configFile, JSON.stringify({ ...raw, ...change }));
    fs.writeFileSync(path.join(outside, 'gate-ledger.jsonl'), `${JSON.stringify(entry(project.commit, 'pass'))}\n`);
    assertRefused(project, why);
    assert.throws(() => loadConfig({ cwd: project.root, env: {} }), why);
  }
  const project = guarded();
  const raw = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
  fs.writeFileSync(project.configFile, JSON.stringify({ ...raw, stateDir: outside }));
  fs.writeFileSync(path.join(outside, 'gate-ledger.jsonl'), `${JSON.stringify(entry(project.commit, 'pass'))}\n`);
  const installed = spawnSync(process.execPath, [CLI_FILE, 'guard', 'install'], { cwd: project.root, encoding: 'utf8', env: { ...projectEnv(project), AGENTDESK_CONFIG: project.configFile }, timeout: 30000 });
  assert.equal(installed.status, 0, installed.stderr);
  const out = move(project, 'main');
  assert.equal(out.status, 0, out.stderr);
});

test('a ledger that is a symlink is refused', () => {
  const project = guarded();
  writeLedger(project, entry(project.commit, 'pass'));
  const ledger = path.join(project.stateDir, 'gate-ledger.jsonl');
  fs.renameSync(ledger, `${ledger}.real`);
  fs.symlinkSync(`${ledger}.real`, ledger);
  assertRefused(project, /is a symlink in the place of a file/);
});

// git writes the files of a commit before it moves the branch, and replaces the ignored ledger with the copy the commit holds.
test('a commit or an index that holds the ledger is refused: the copy git wrote cannot let the next move pass', () => {
  const project = guarded();
  const ledger = path.join(project.stateDir, 'gate-ledger.jsonl');
  writeLedger(project, entry(project.commit, 'pass'));
  gitRun(project, 'add', '-f', ledger);
  assert.equal(gitRun(project, 'commit', '-q', '-m', 'ledger').status, 0);
  const holder = tip(project, 'work');
  git(project.root, 'checkout', '-q', 'main');
  writeLedger(project, entry(project.first, 'pass'));
  const first = gitRun(project, 'merge', '--ff-only', holder);
  assert.notEqual(first.status, 0);
  assert.match(first.stderr, new RegExp(`commit ${holder} holds .*gate-ledger\\.jsonl`));
  assert.match(fs.readFileSync(ledger, 'utf8'), new RegExp(project.commit), 'git wrote the copy of the commit over the ledger');
  const second = gitRun(project, 'merge', '--ff-only', project.commit);
  assert.notEqual(second.status, 0, 'the copy names the parent, but the index still holds it');
  assert.match(second.stderr, /the index of .* holds .*gate-ledger\.jsonl/);
  assert.equal(tip(project, 'main'), project.first);

  // in another letter case, or a link in the place of a folder above it: the same file where names ignore case, or one git follows
  const other = guarded();
  for (const [mode, name] of [['100644', '.Monitor/State/gate-ledger.jsonl'], ['120000', '.monitor']]) {
    const blob = git(other.root, 'hash-object', '-w', '--stdin');
    const index = path.join(other.root, '.git', 'scratch-index');
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
    const run = (...args) => execFileSync('git', args, { cwd: other.root, env, encoding: 'utf8' }).trim();
    run('read-tree', other.first);
    run('update-index', '--add', '--cacheinfo', `${mode},${blob},${name}`);
    const commit = run('commit-tree', run('write-tree'), '-p', other.first, '-m', name);
    fs.rmSync(index);
    writeLedger(other, entry(commit, 'pass'));
    const out = move(other, 'main', commit);
    assert.notEqual(out.status, 0, name);
    assert.match(out.stderr, /holds .*gate-ledger\.jsonl, or a file in the place of a folder above it/, name);
    assert.equal(tip(other, 'main'), other.first);
  }
});

// A hook from before the list and the ledger of the install were written into it still lets a commit unprotect its branch.
test('start and merge warn about our hook from an older version, and never refuse because of it', () => {
  const project = guarded();
  const config = loadConfig({ cwd: project.root, env: {} });
  assert.equal(staleHookWarning(config), '');
  const current = fs.readFileSync(hookOf(project), 'utf8');
  const older = current.split('\n').filter((line, at) => at !== 2 && !/^(INSTALLED|LEDGER)=/.test(line)).join('\n');
  fs.writeFileSync(hookOf(project), older, { mode: 0o755 });
  assert.match(staleHookWarning(config), /reference-transaction was written by an older version of AgentDesk.*guard install. again/);
  const merged = spawnSync(process.execPath, [CLI_FILE, 'merge', 'TASK-7', 'no-such-branch'], { cwd: project.root, encoding: 'utf8', env: projectEnv(project), timeout: 30000 });
  assert.match(merged.stderr, /^agentdesk guard: warning: .*older version/m);
  assert.match(merged.stderr, /^merge: /m, 'merge goes on');
  assert.match(fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'control.js'), 'utf8'), /staleHookWarning\(config\)/, 'start says it too');
  fs.writeFileSync(hookOf(project), '#!/bin/sh\n# mine\nexit 0\n');
  assert.equal(staleHookWarning(config), '', 'a hook of someone else is not ours to name');
  fs.rmSync(hookOf(project));
  assert.equal(staleHookWarning(config), '');
  assert.equal(guard(project, 'install').status, 0);
  assert.equal(fs.readFileSync(hookOf(project), 'utf8'), current);
});

// The hook as if the node that installed it were gone, with the usual places replaced, run with a PATH that has no node.
const withoutNode = (project, places) => {
  const bare = path.join(project.root, 'bare-path');
  fs.mkdirSync(bare, { recursive: true });
  const text = fs.readFileSync(hookOf(project), 'utf8').replace(/^NODE=.*$/m, "NODE='/no/such/node'").replace(/^PLACES=.*$/m, () => `PLACES='${places}'`);
  fs.writeFileSync(hookOf(project), text, { mode: 0o755 });
  const gitFile = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  return (...args) => spawnSync(gitFile, args, { cwd: project.root, encoding: 'utf8', env: { ...projectEnv(project), PATH: bare }, timeout: 30000 });
};

test('node is looked for: the one that installed the hook, then the PATH, then the usual places', () => {
  const project = guarded();
  writeLedger(project, entry(project.commit, 'pass'));
  const run = withoutNode(project, `/no/such/place ${process.execPath}`);
  const out = run('update-ref', 'refs/heads/main', project.commit);
  assert.equal(out.status, 0, out.stderr);
  assert.match(run('update-ref', 'refs/heads/main', project.first).stderr, /has no passed check/);
  assert.match(fs.readFileSync(path.join(PLUGIN_DIR, 'git-hooks', 'reference-transaction'), 'utf8'), /^PLACES='\/opt\/homebrew\/bin\/node \/usr\/local\/bin\/node'$/m);
});

test('without any node only the branches listed at install are refused, and the refusal says how to fix it', () => {
  const project = guarded({ protectedBranches: ['main', 'rel/v1.0(x)'] });
  writeLedger(project, entry(project.commit, 'pass'));
  const run = withoutNode(project, '/no/such/place');
  fs.utimesSync(project.configFile, new Date(0), new Date(0));
  for (const ref of ['refs/heads/main', 'refs/heads/MAIN', 'refs/heads/rel/v1.0(x)']) {
    assert.match(run('update-ref', ref, project.commit).stderr, /is protected and no node was found.*guard install again.*delete .*reference-transaction/, ref);
  }
  assert.equal(tip(project, 'main'), project.first);
  // the shell cannot fold letters outside ASCII (\u212A is the Kelvin sign, k where file names ignore case): such a name is refused
  for (const ref of ['refs/heads/mai\u00f1', 'refs/heads/\u212Aept']) {
    assert.match(run('update-ref', ref, project.first).stderr, /has a sign outside ASCII.*guard install again/, ref);
  }
  for (const ref of ['refs/heads/other', 'refs/heads/mains', 'refs/tags/t', 'refs/remotes/o/main']) {
    const out = run('update-ref', ref, project.first);
    assert.equal(out.status, 0, `${ref}: ${out.stderr}`);
  }
  // a config changed after the install may protect more than the list
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(project.configFile, later, later);
  assert.match(run('update-ref', 'refs/heads/another', project.first).stderr, /changed after the install.*guard install again/);
  fs.rmSync(project.configFile);
  assert.notEqual(run('update-ref', 'refs/heads/another', project.first).status, 0);
});

test('guard install refuses a hooks folder in the working tree', () => {
  for (const folder of ['.githooks', '.husky/_']) {
    const project = makeProject({ withGit: true });
    git(project.root, 'config', 'core.hooksPath', folder);
    const out = guard(project, 'install');
    assert.equal(out.status, 1);
    assert.match(out.stderr, /is in the working tree: the hook holds paths of this computer, and git may track that folder/);
    assert.equal(fs.existsSync(path.join(project.root, folder)), false);
  }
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
