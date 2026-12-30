// The checkout guard (lib/checkout-guard.js + plugin/hooks/guard-checkout.js): while a gate holds a checkout's lock, a git
// command that would move HEAD or rewrite the files there is refused. Incident 2026-11-29: a reviewer ran `git checkout` in the main
// checkout during the MAIN gate; the gate only noticed at the end.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { filterOnlyRoot, PLUGIN_DIR, makeProject, runScript, projectEnv, git, tmpDir } = require('./helpers');
const { gitMoves, blockMessage } = require('../plugin/monitor/lib/checkout-guard');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const subcommands = (command, cwd = '/repo') => gitMoves(command, cwd).map((move) => `${move.subcommand} ${move.dir}`);

test('gitMoves: checkout, switch, reset --hard, merge, rebase and pull, with the directory they act on', () => {
  assert.deepEqual(subcommands('git checkout main'), ['checkout /repo']);
  assert.deepEqual(subcommands('git switch -c x'), ['switch /repo']);
  assert.deepEqual(subcommands('git reset --hard HEAD~1'), ['reset /repo']);
  assert.deepEqual(subcommands('git merge --no-edit main'), ['merge /repo']);
  assert.deepEqual(subcommands('git rebase main'), ['rebase /repo']);
  assert.deepEqual(subcommands('git pull --ff-only'), ['pull /repo']);
  assert.deepEqual(subcommands('cd /other && git checkout main'), ['checkout /other']);
  assert.deepEqual(subcommands('cd sub; git checkout main'), ['checkout /repo/sub']);
  assert.deepEqual(subcommands('git -C ../wt -c core.x=1 checkout main'), ['checkout /wt']);
  assert.deepEqual(subcommands('GIT_TRACE=1 timeout 30 git checkout -- file.txt'), ['checkout /repo']);
});

test('gitMoves: commands that do not move HEAD or the files are not moves', () => {
  for (const command of ['git status', 'git log --oneline main', 'git diff main..x', 'git show main:file.js', 'git reset HEAD file.js', 'git reset --soft HEAD~1', 'git worktree add ../wt x', 'echo "git checkout main"', 'grep -rn "git checkout" docs', 'git merge-base main x', 'git branch -f x main'])
    assert.deepEqual(subcommands(command), [], command);
});

test('gitMoves: git commands in $(...) and backticks are read, in the folder the cd before them leads to; quoted text and comments are not', () => {
  assert.deepEqual(subcommands('echo $(git checkout main)'), ['checkout /repo']);
  assert.deepEqual(subcommands('x="$(git -C ../wt reset --hard)"'), ['reset /wt']);
  assert.deepEqual(subcommands('echo `git merge x`'), ['merge /repo']);
  assert.deepEqual(subcommands('cd /other && echo "on $(git rebase main)"'), ['rebase /other']);
  assert.deepEqual(subcommands('echo $(echo $(git pull))'), ['pull /repo']);
  for (const command of ["echo '$(git checkout main)'", "echo '`git merge x`'", '# $(git checkout main)\ngit status', 'echo \\$(git checkout main)', 'echo $(git status)'])
    assert.deepEqual(subcommands(command), [], command);
});

test('gitMoves: NAME=value earlier in the command, GIT_DIR, --git-dir and --work-tree name the folder; a quoted heredoc is not read', () => {
  assert.deepEqual(subcommands('W=/wt; git -C $W -c user.name=x merge --no-ff main -m y'), ['merge /wt']);
  assert.deepEqual(subcommands('export W="/a"; cd "${W}/b" && git checkout main'), ['checkout /a/b']);
  assert.deepEqual(subcommands('W=/a; W=$W/b; git -C $W reset --hard'), ['reset /a/b']);
  assert.deepEqual(subcommands('X=$(pwd); git -C $X merge y'), ['merge /repo/$X']);
  assert.deepEqual(subcommands('git --git-dir=/m/.git merge x'), ['merge /m']);
  assert.deepEqual(subcommands('git --git-dir /m/.git --work-tree /w checkout x'), ['checkout /w']);
  assert.deepEqual(subcommands('GIT_DIR=/m/.git git rebase x'), ['rebase /m']);
  assert.deepEqual(subcommands('export GIT_DIR=/m/.git; git pull'), ['pull /m']);
  assert.deepEqual(subcommands('GIT_DIR=/m/.git; git pull'), ['pull /repo'], 'not exported: git does not see it');
  assert.deepEqual(subcommands("cat <<'EOF'\n$(git checkout main)\nEOF\ngit status"), []);
  assert.deepEqual(subcommands("cat <<EOF\ndon't $(git checkout main)\nEOF"), ['checkout /repo']);
});

// TASK-672 (audit P7-M2): stash, restore, cherry-pick, revert, apply, clean, am, bisect, commit and the like rewrite the files or move
// HEAD too; their read-only forms stay allowed.
test('gitMoves: the other commands that rewrite the files or move HEAD, and not their read-only forms', () => {
  for (const command of ['git stash', 'git stash pop', 'git stash apply stash@{1}', 'git stash push -m x', 'git restore .', 'git restore --source=HEAD~2 -- a.js', 'git restore -SW a.js',
    'git cherry-pick abc', 'git revert HEAD', 'git apply fix.patch', 'git clean -fdx', 'git am 0001.patch', 'git bisect start', 'git bisect good',
    'git commit -m x', 'git commit --amend --no-edit', 'git checkout-index -a -f', 'git read-tree -u -m HEAD'])
    assert.equal(subcommands(command).length, 1, command);
  for (const command of ['git stash list', 'git stash show -p', 'git apply --check fix.patch', 'git apply --stat fix.patch', 'git clean -n', 'git clean -nd', 'git clean --dry-run',
    'git restore --staged a.js', 'git bisect log', 'git commit --dry-run', 'git read-tree HEAD', 'git am --show-current-patch=diff'])
    assert.deepEqual(subcommands(command), [], command);
});

// TASK-672 (audit P7-L9): `cd -`, `popd` and a `cd` inside a subshell left the reader in the wrong folder.
test('gitMoves: cd -, pushd/popd and a subshell\'s cd lead the reader where the shell is', () => {
  assert.deepEqual(subcommands('cd /wt && git status; cd - && git checkout main'), ['checkout /repo']);
  assert.deepEqual(subcommands('cd /wt; cd -; cd -; git checkout main'), ['checkout /wt']);
  assert.deepEqual(subcommands('cd - && git checkout main'), ['checkout /repo'], 'where cd - goes is not known: the folder stays');
  assert.deepEqual(subcommands('pushd /wt; git checkout main; popd; git checkout main'), ['checkout /wt', 'checkout /repo']);
  assert.deepEqual(subcommands('(cd /wt && git status); git checkout main'), ['checkout /repo']);
  assert.deepEqual(subcommands('( cd /wt ) && git checkout main'), ['checkout /repo']);
  assert.deepEqual(subcommands('(cd /wt && git checkout main)'), ['checkout /wt']);
  assert.deepEqual(subcommands('cd /wt && echo $(git status) && git checkout main'), ['checkout /wt'], 'a $( is no subshell of the chain');
});

test('the refusal names the gate, the checkout and what to do instead', () => {
  const message = blockMessage({ subcommand: 'checkout', dir: '/repo' }, { task: 'MAIN', pid: 42, at: '2026-11-29T07:55:00Z', target: '/repo' });
  assert.match(message, /checkout guard/);
  assert.match(message, /gate MAIN is running in "\/repo"/);
  assert.match(message, /git checkout/);
  assert.match(message, /git show|git diff/);
  assert.match(message, /worktree/);
});

// --- the hook, end to end ---
const HOOK = path.join(PLUGIN_DIR, 'hooks', 'guard-checkout.js');
const fire = (project, command, { cwd = project.root, tool = 'Bash' } = {}) => {
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(result.status, 0, 'a hook always exits 0');
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
};

// A stand-in gate: a live process that holds the dir lock of `target`.
const holdCheckout = (project, target, task = 'MAIN') => {
  const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const locksDir = path.join(project.stateDir, 'locks');
  assert.equal(gateLock.acquire(gateLock.dirLockName(target), { dir: locksDir, pid: gate.pid, info: { task, target } }).ok, true);
  const closed = new Promise((resolve) => gate.once('close', resolve));
  return async () => { gate.kill('SIGKILL'); await closed; };
};

test('the hook refuses a checkout in the checkout a gate is testing, and only there', async (t) => {
  const project = makeProject({ withGit: true });
  fs.mkdirSync(path.join(project.root, 'sub'));
  const other = tmpDir('agentdesk-other-');
  git(other, 'init', '-q', '-b', 'main');
  assert.equal(fire(project, 'git checkout main'), null, 'no gate is running');

  const stop = holdCheckout(project, project.root);
  t.after(stop);
  const refused = fire(project, 'git checkout -b x');
  assert.equal(refused.permissionDecision, 'deny');
  assert.match(refused.permissionDecisionReason, /gate MAIN is running/);
  assert.equal(fire(project, 'git pull', { cwd: path.join(project.root, 'sub') }).permissionDecision, 'deny', 'a subfolder of the checkout');
  assert.equal(fire(project, `cd ${project.root} && git reset --hard`, { cwd: other }).permissionDecision, 'deny', 'cd into the checkout first');

  assert.equal(fire(project, 'git status'), null);
  assert.equal(fire(project, 'git diff main'), null);
  assert.equal(fire(project, 'git checkout main', { cwd: other }), null, 'another checkout');
  assert.equal(fire(project, `git -C ${other} checkout main`), null, 'git -C another checkout');
  assert.equal(fire(project, 'git checkout main', { tool: 'Read' }), null, 'only Bash');

  const log = fs.readFileSync(path.join(project.stateDir, 'logs', 'checkout-guard.log'), 'utf8');
  assert.equal(log.trim().split('\n').length, 3, 'every refusal is logged');
  assert.equal(fs.existsSync(path.join(project.stateDir, 'logs', 'hooks.log')), false, 'no hook error');

  await stop();
  assert.equal(fire(project, 'git checkout main'), null, 'the gate ended: the lock is stale');
});

test('gate.checkoutGuard: warn lets the command run with a warning, off does nothing', async (t) => {
  const warn = makeProject({ withGit: true, config: { gate: { checkoutGuard: 'warn' } } });
  t.after(holdCheckout(warn, warn.root));
  const warned = fire(warn, 'git rebase main');
  assert.equal(warned.permissionDecision, undefined);
  assert.match(warned.additionalContext, /^Warning from the AgentDesk checkout guard/);
  const off = makeProject({ withGit: true, config: { gate: { checkoutGuard: 'off' } } });
  t.after(holdCheckout(off, off.root));
  assert.equal(fire(off, 'git rebase main'), null);
});

test('hooks.json starts the checkout guard only for a Bash command that names one of the moves', async (t) => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const entry = hooks.PreToolUse.find((hook) => hook.matcher === 'Bash' && /on-bash\.sh" pre; exit 0$/.test(hook.hooks[0].command));
  assert.ok(entry, 'PreToolUse has a Bash entry for the checkout guard');
  const project = makeProject({ withGit: true });
  t.after(holdCheckout(project, project.root));
  const viaShell = (command, env = {}, cwd = project.root) => spawnSync('sh', ['-c', entry.hooks[0].command], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root, ...env }) });
  const refused = viaShell('git checkout main');
  assert.equal(refused.status, 0, refused.stderr);
  assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, 'deny');
  // decision-401: the filter wakes the guard for every command lib/checkout-guard.js knows, `am` only as a word
  for (const command of ['git stash pop', 'git restore .', 'git cherry-pick abc', 'git revert HEAD', 'git commit -m x', 'git am 0001.patch', 'git bisect start', 'git apply fix.patch', 'git clean -fd', 'git read-tree -u -m HEAD']) {
    const out = viaShell(command);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout ? JSON.parse(out.stdout).hookSpecificOutput.permissionDecision : '', 'deny', command);
  }
  // the filter reads the whole event: the name of the temporary folder must not be in it
  const ordinary = viaShell('ls -la', { CLAUDE_PLUGIN_ROOT: filterOnlyRoot(t) }, '/project');
  assert.deepEqual([ordinary.status, ordinary.stdout, ordinary.stderr], [0, '', '']);
});

// decision-401, end to end through hooks.json and on-bash.sh: the new moves are refused where a gate tests the checkout, their read-only
// forms are not, and a checkout no gate holds is left alone.
test('through the real hook: git stash pop and git commit are refused in a checkout a gate holds; stash list, commit --dry-run and a commit elsewhere pass', async (t) => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const entry = hooks.PreToolUse.find((hook) => hook.matcher === 'Bash' && /on-bash\.sh" pre; exit 0$/.test(hook.hooks[0].command));
  const held = makeProject({ withGit: true });
  const free = makeProject({ withGit: true });
  t.after(holdCheckout(held, held.root));
  const viaShell = (project, command) => {
    const out = spawnSync('sh', ['-c', entry.hooks[0].command], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }) });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput.permissionDecision || 'context' : '';
  };
  assert.equal(viaShell(held, 'git stash pop'), 'deny');
  assert.equal(viaShell(held, 'git commit -m x'), 'deny');
  assert.equal(viaShell(held, 'git stash list'), '');
  assert.equal(viaShell(held, 'git commit --dry-run'), '');
  assert.equal(viaShell(free, 'git commit -m x'), '', 'no gate holds this checkout');
  assert.equal(viaShell(free, 'git stash pop'), '');
});

test('a project folder named after the moves and kill: ordinary commands are not refused, warned about or recorded', (t) => {
  const made = makeProject({ withGit: true });
  const root = path.join(path.dirname(made.root), 'task-9-merge-rebase-pull-push-checkout-switch-reset-kill');
  fs.renameSync(made.root, root);
  const project = { root, stateDir: path.join(root, '.monitor', 'state') };
  t.after(holdCheckout(project, root));
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const guards = hooks.PreToolUse.filter((hook) => hook.matcher === 'Bash').map((hook) => hook.hooks[0].command);
  // one entry runs them all (TASK-86.7): the kill guard, the checkout guard, the branch guard, the task guard (a direct `backlog task create`
  // where a cap is set), the temp-folder warning and the push guard (the folder's name holds "push", so its node hook runs); all must stay
  // silent here too
  assert.equal(guards.length, 1, 'one Bash entry: on-bash.sh pre');
  const viaShell = (guard, command) => spawnSync('sh', ['-c', guard], { cwd: root, encoding: 'utf8', timeout: 30000, input: JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: root }) });

  for (const guard of guards) for (const command of ['npm test', 'git status', `ls "${root}"`, `cd "${root}" && git log --oneline`, `git -C "${root}" diff`]) {
    const { status, stdout, stderr } = viaShell(guard, command);
    assert.deepEqual([status, stdout, stderr], [0, '', ''], command);
  }
  for (const log of ['checkout-guard.log', 'kill-guard.log', 'push-guard.log', 'hooks.log']) assert.equal(fs.existsSync(path.join(project.stateDir, 'logs', log)), false, log);

  // the guard is awake in this folder: a real move is still refused
  const refused = guards.map((guard) => viaShell(guard, 'git checkout main').stdout).filter(Boolean);
  assert.equal(refused.length, 1);
  assert.equal(JSON.parse(refused[0]).hookSpecificOutput.permissionDecision, 'deny');
});
