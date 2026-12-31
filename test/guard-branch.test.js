// The branch guard (plugin/hooks/guard-branch.js): git commands that change a protected branch, or that skip the git hooks with
// --no-verify, are refused; the way onto a protected branch is `agentdesk merge TASK-n`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, runScript, projectEnv, git, tmpDir } = require('./helpers');
const { refusal } = require('../plugin/hooks/guard-branch');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'guard-branch.js');

// A project with main and task-1, and one of them checked out.
const projectOn = (branch, options = {}) => {
  const project = makeProject({ withGit: true, ...options });
  git(project.root, 'branch', 'task-1');
  if (branch !== 'main') git(project.root, 'checkout', '-q', branch);
  return project;
};
const refused = (project, commands) => { for (const command of commands) assert.match(refusal(command, project.root), /agentdesk merge TASK-n/, command); };
const allowed = (project, commands) => { for (const command of commands) assert.equal(refusal(command, project.root), '', command); };

test('on main: merge, push, reset, rebase and update-ref are refused', () => {
  refused(projectOn('main'), [
    'git merge x', 'git merge --no-ff x', 'git merge --continue', 'git pull origin x',
    'git push', 'git push origin', 'git push origin main', 'git push -u origin HEAD', 'git push origin main 2>&1 | tail -3', 'git push 2>/dev/null',
    'git reset --hard', 'git reset --hard HEAD~1', 'git reset --soft HEAD~1', 'git reset HEAD~1',
    'git rebase x', 'git rebase --onto x y',
    'git update-ref refs/heads/main x', 'git update-ref -m why HEAD x',
  ]);
});

test('on main: commands that leave the branch where it is are allowed', () => {
  allowed(projectOn('main'), [
    'git status', 'git log main', 'git merge-base main x', 'git merge --abort', 'git rebase --abort', 'git pull', 'git pull --ff-only origin main',
    'git reset', 'git reset HEAD', 'git reset -- a.js', 'git reset .gitignore', 'git push origin task-1', 'git push origin main:task-1', 'git push --tags',
    'git commit -m x', 'git checkout -b x', 'git fetch origin',
  ]);
});

test('on a task branch: the same commands are allowed', () => {
  allowed(projectOn('task-1'), [
    'git merge x', 'git merge main', 'git push', 'git push origin task-1', 'git push -u origin HEAD', 'git reset --hard', 'git reset --hard main',
    'git rebase main', 'git rebase --onto main x', 'git update-ref refs/heads/task-1 x', 'git update-ref HEAD x', 'git push origin maintenance',
  ]);
});

test('on a task branch: a command that names main as its target is refused', () => {
  refused(projectOn('task-1'), [
    'git push origin main', 'git push origin HEAD:main', 'git push --force origin +task-1:refs/heads/main', 'git push origin --delete main', 'git push origin :main',
    'git push --all', 'git push --mirror origin', 'git push origin "refs/heads/*"', 'git push -o ci.skip origin main',
    'git rebase x main', 'git update-ref refs/heads/main x', 'git update-ref -d refs/heads/main',
    'echo "update refs/heads/main x" | git update-ref --stdin',
  ]);
});

test('--no-verify is refused on every branch, but not as part of a text', () => {
  for (const branch of ['main', 'task-1']) {
    const project = projectOn(branch);
    refused(project, ['git commit --no-verify -m x', 'git commit -m "a b" --no-verify', 'git commit -nm x', 'git commit -an -m x', 'git push --no-verify origin task-1', 'git merge --no-verify x']);
    allowed(project, ['git commit -m "never use --no-verify here"', "git commit -m 'no --no-verify && git push origin main'", 'git grep -- --no-verify', 'git commit --amend --no-edit']);
  }
});

test('chains, groups, quotes and shells inside a command are read', () => {
  const project = projectOn('task-1');
  refused(project, [
    'npm test && git push origin main', 'git add -A; git commit -m "a; b" && git push origin "main"', "git push 'origin' 'main'", '(git push origin main)',
    'true || git push origin main', 'git fetch\ngit push origin main', 'bash -c "git push origin main"', "sh -c 'git fetch && git push origin main'",
    'git checkout main && git merge task-1', 'git switch -q main; git reset --hard task-1', 'FOO=1 timeout 30 git push origin main',
    "# don't wait\ngit push origin main",
  ]);
  allowed(project, ['git checkout main && git checkout task-1 && git merge x', 'git fetch && git merge main', 'git checkout main && git pull']);
  allowed(projectOn('main'), ['git checkout task-1 && git merge main', 'git checkout -b x && git reset --hard task-1', 'git switch -c x && git push -u origin HEAD']);
  refused(projectOn('main'), ['git checkout .gitignore && git merge x']);
});

test('an apostrophe in a heredoc body hides no command behind it', () => {
  const project = projectOn('task-1');
  const push = "git commit -m 'x' && git push origin main";
  refused(project, [
    `cat > f <<'EOF'\ndon't\nEOF\n${push}`, `cat > f <<EOF\ndon't\nEOF\n${push}`, `cat > f <<-"EOF"\n\tdon't\n\tEOF\n${push}`,
    `cat <<A <<'B'\ndon't\nA\nit's\nB\n${push}`, `cat <<A\ndon't\nA\ncat <<B\nit's\nB\n${push}`, "git commit -F - <<'EOF' && git push origin main\ndon't\nEOF",
  ]);
  allowed(project, [
    "cat > f <<'EOF'\ndon't\ngit push origin main\nEOF\ngit commit -m 'no --no-verify here'",
    "cat > f <<'EOF' && git commit -m 'no --no-verify here'\ndon't\nEOF",
  ]);
});

// a path written into a command without quotes: with / it reads the same on Windows, where bash would take the \ away
const slash = (place) => place.replaceAll('\\', '/');

test('the branch is that of the folder the command acts on, also one with a space in its name', () => {
  const project = projectOn('main');
  const worktree = path.join(path.dirname(project.root), 'a work tree');
  git(project.root, 'worktree', 'add', '-q', worktree, 'task-1');
  allowed(project, [`git -C "${worktree}" merge main`, `cd "${worktree}" && git reset --hard main`]);
  refused(project, [`cd "${worktree}" && git push origin main`]);
  assert.match(refusal(`git -C "${project.root}" merge task-1`, worktree), /protected branch main/);
  assert.match(refusal('cd "$SOMEWHERE" && git push origin main', project.root), /protected branch main/);
});

test('git commands in $(...) and backticks are read, also inside double quotes', () => {
  const project = projectOn('task-1');
  refused(project, ['echo $(git push origin main)', 'x="$(git push origin main)"', 'echo `git push origin main`', 'echo "done: `git push origin  main`"',
    'echo $(git fetch; git push origin main)', 'echo $(echo $(git push origin main))', 'echo $(git commit -m "a b" --no-verify)']);
  allowed(project, ["echo '$(git push origin main)'", 'echo \\$(git push origin main)', 'echo "$(git branch --show-current)"', 'git commit -m "on $(date) after git push origin main"']);
  refused(projectOn('main'), ['echo "$(git merge x)"', 'echo `git reset --hard HEAD~1`']);
});

test('a folder from cd: a written path is followed; in one only the shell knows merge, pull, reset and rebase go through, a push reads its target', () => {
  const project = projectOn('main');
  const worktree = path.join(path.dirname(project.root), 'task-tree');
  git(project.root, 'worktree', 'add', '-q', worktree, 'task-1');
  fs.mkdirSync(path.join(project.root, 'sub'));
  refused(project, ['cd sub && git merge x', 'cd sub; git reset --hard HEAD~1', `cd ${slash(worktree)} && cd ${slash(project.root)} && git merge x`, `cd ${slash(worktree)}/.. && cd ${slash(path.basename(project.root))}/sub && git reset --hard HEAD~1`]);
  allowed(project, [`cd ${slash(worktree)} && git merge x`, `cd "${slash(worktree)}" && git reset --hard HEAD~1`]);
  refused(project, ['cd "$D" && git push origin HEAD:main', 'cd "$D" && git push origin main']);
  allowed(project, ['cd "$D" && git merge main', 'cd "$D" && git merge x', 'cd "$D" && git reset --hard origin/main', 'cd "$D" && git rebase main',
    'cd "$D" && git push origin task-1', 'cd "$D" && git pull', 'cd "$D" && git push -u origin HEAD', 'git -C "$X" merge main']);
});

test('NAME=value given earlier in the command names the folder: merging main into a task branch passes, merging into main does not', () => {
  const project = projectOn('main');
  const worktree = path.join(path.dirname(project.root), 'task-wt');
  git(project.root, 'worktree', 'add', '-q', worktree, 'task-1');
  allowed(project, [
    `W=${slash(worktree)}; git -C $W -c user.name=Dos -c user.email=noreply@agentdesk.invalid merge --no-ff main -m "Merge main into task-1"`,
    `W=${slash(worktree)}; git -C "$W" -c user.name=Dos merge --no-ff main -m "Merge main"`, `export W="${slash(worktree)}" && git -C "\${W}" merge main`,
    `W=${slash(worktree)}; cd "$W" && git merge main`, `cd ${slash(worktree)} && L=$(pwd) && git -C "$L" merge main`,
  ]);
  refused(project, [`W=${slash(project.root)}; git -C $W merge task-1`, `W=${slash(project.root)}; cd "$W" && git reset --hard HEAD~1`, `M=${slash(project.root)} && T=$M; git -C $T merge x`,
    `git --git-dir=${slash(project.root)}/.git merge task-1`, `GIT_DIR=${slash(project.root)}/.git git merge task-1`, `export GIT_DIR=${slash(project.root)}/.git; git -C ${slash(worktree)} reset --hard HEAD~1`]);
  const dev = projectOn('main');
  git(dev.root, 'checkout', '-q', '-b', 'dev');
  allowed(projectOn('main'), [`L=${slash(dev.root)}; git -C $L merge --ff-only main`]);
  refused(projectOn('task-1'), ['B=main; git push origin HEAD:$B', 'git push origin HEAD:$B', 'git push origin "$TARGET"']);
  allowed(projectOn('task-1'), ['B=$(git branch --show-current); git push -u origin "$B"', 'B="$(git rev-parse --abbrev-ref HEAD)" && git push origin HEAD:$B',
    'export B=$(git branch --show-current); git push origin "${B}"']);
  refused(projectOn('main'), ['B=$(git branch --show-current); git push -u origin "$B"']);
  allowed(projectOn('task-1'), ['B=task-1; git push origin HEAD:$B', 'git push -u origin "$(git branch --show-current)"', 'git push origin HEAD:$(git rev-parse --abbrev-ref HEAD)']);
});

test('git -c core.hooksPath=... skips the hooks as --no-verify does', () => {
  for (const branch of ['main', 'task-1']) {
    const project = projectOn(branch);
    refused(project, ['git -c core.hooksPath=/dev/null commit -m x', 'git -c core.hookspath= merge x', 'git -C . -c "core.hooksPath=a b" push origin task-1',
      'git --config-env core.hooksPath=EMPTY commit -m x', 'git --config-env=core.hooksPath=EMPTY commit -m x', 'git config core.hooksPath /dev/null', 'git config --local core.hooksPath x',
      'git config set core.hooksPath x', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x',
      'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="core.hooksPath" GIT_CONFIG_VALUE_0=x; git commit -m x', "GIT_CONFIG_PARAMETERS=\"'core.hooksPath'='x'\" git commit -m x"]);
    allowed(project, ['git -c core.editor=true commit -m x', 'git config --get core.hooksPath', 'git config core.hooksPath', 'git config --unset core.hooksPath', 'git config get core.hooksPath',
      'git commit -m "-c core.hooksPath=x"', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x git commit -m x',
      'git commit -m "never set GIT_CONFIG_KEY_0=core.hooksPath"', "git commit -m 'GIT_CONFIG_PARAMETERS=core.hooksPath is refused'", 'echo GIT_CONFIG_KEY_0=core.hooksPath && git status']);
    refused(project, ['env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git commit -m x']);
  }
});

test('commands that are not git are never refused', () => {
  allowed(projectOn('main'), ['npm test', 'echo git push origin main', 'echo "git merge x"', 'grep -rn "git reset --hard" docs', 'npm publish --no-verify', 'agentdesk merge TASK-1', 'cat .git/HEAD', '', 'echo "open']);
});

test('protectedBranches names the branches; a file that cannot be read means main', () => {
  const own = projectOn('main', { config: { protectedBranches: ['release', 'team/next'] } });
  allowed(own, ['git merge x', 'git push origin main']);
  refused(own, ['git push origin release', 'git push origin HEAD:refs/heads/team/next', 'git checkout release && git merge x']);
  const broken = projectOn('main');
  fs.writeFileSync(broken.configFile, '{ not json');
  refused(broken, ['git merge x', 'git push origin main']);
});

test('an empty or unusable protectedBranches is refused as agentdesk merge refuses it: every command that may change a branch', () => {
  for (const protectedBranches of [[], 'release', [1], [''], ['-x'], ['a b'], null, {}, ['refs/heads/main'], ['heads/main']]) {
    const project = projectOn('task-1', { config: { protectedBranches } });
    for (const command of ['git merge x', 'git push origin task-1', 'git reset --hard HEAD~1', 'git rebase main', 'git pull origin x', 'git update-ref refs/heads/x y'])
      assert.match(refusal(command, project.root), /"protectedBranches" in \.claude\/monitor\.json must be a list of names of git branches.*agentdesk merge TASK-n/, `${JSON.stringify(protectedBranches)}: ${command}`);
    allowed(project, ['git status', 'git commit -m x', 'git merge --abort', 'git reset', 'git fetch origin', 'npm test']);
    refused(project, ['git commit --no-verify -m x']);
  }
});

test('a repository without .claude/monitor.json is left alone', () => {
  const other = tmpDir('agentdesk-other-');
  git(other, 'init', '-q', '-b', 'main');
  assert.equal(refusal('git push origin main', other), '');
  assert.equal(refusal(`git -C ${slash(other)} push origin main`, projectOn('main').root), '');
});

// --- the hook, end to end ---
const eventOf = (project, command, tool = 'Bash') => JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } });
const fire = (project, input) => {
  const { status, stdout, stderr } = runScript(project, HOOK, [], { input });
  assert.equal(status, 0, stderr);
  return stdout ? JSON.parse(stdout).hookSpecificOutput : null;
};

test('the hook answers deny, and lets through what it does not refuse or cannot read', () => {
  const project = projectOn('main');
  const answer = fire(project, eventOf(project, 'git merge x'));
  assert.equal(answer.hookEventName, 'PreToolUse');
  assert.equal(answer.permissionDecision, 'deny');
  assert.match(answer.permissionDecisionReason, /`git merge` would change the protected branch main\. Use agentdesk merge TASK-n\./);
  assert.equal(fire(project, eventOf(project, 'git commit --no-verify')).permissionDecision, 'deny');
  assert.equal(fire(project, eventOf(project, 'git status')), null);
  assert.equal(fire(project, eventOf(project, 'git merge x', 'Read')), null, 'only Bash');
  assert.equal(fire(project, 'not json'), null, 'an event that cannot be read refuses nothing');
  assert.equal(fire(project, JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: project.root, tool_input: { command: 42 } })), null);
});

test('hooks.json starts the branch guard for Bash', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8'));
  const entry = hooks.PreToolUse.find((hook) => hook.matcher === 'Bash' && /on-bash\.sh" pre; exit 0$/.test(hook.hooks[0].command));
  assert.ok(entry, 'PreToolUse has a Bash entry for the branch guard');
  const project = projectOn('main');
  const viaShell = (command) => spawnSync('sh', ['-c', entry.hooks[0].command], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: eventOf(project, command), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root }) });
  const denied = viaShell('git push origin main');
  assert.equal(denied.status, 0, denied.stderr);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const ordinary = viaShell('npm test');
  assert.deepEqual([ordinary.status, ordinary.stdout, ordinary.stderr], [0, '', '']);
});

test('TASK-642 A6-3: a shortened --no-verify (git takes any unique start of it) is refused too', () => {
  const project = makeProject({ withGit: true });
  refused(project, ['git commit --no-verif -m x', 'git commit --no-ver -m x', 'git push --no-v origin task-1', 'git merge --no-veri x']);
  allowed(project, ['git commit --no-edit -m x', 'git commit -m "a --no-verif b"', 'git commit --no -m x']);
});

test('TASK-676 P3-F2, F3, F4: a config with a BOM, a push target that is another substitution, and a message that begins with -n', () => {
  const project = projectOn('task-1');
  const file = path.join(project.root, '.claude', 'monitor.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), protectedBranches: ['release'] })}`);
  refused(project, ['git push origin release']);
  refused(projectOn('task-1'), []);
  for (const command of ['git push origin "HEAD:$(cat .target)"; git branch --show-current', 'git push origin HEAD:$(cat .target) && git rev-parse --abbrev-ref HEAD', 'git push origin "$(git branch --show-current || echo main)"',
    'git push origin "$(git branch --show-current >/dev/null; echo main)"', 'git push origin "$(git branch --show-current 2>/dev/null || echo main)"',
    'git push origin "HEAD:$(git rev-parse --abbrev-ref HEAD >/dev/null && echo main)"']) {
    assert.match(refusal(command, projectOn('task-1').root), /only the shell knows/, command);
  }
  allowed(projectOn('task-1'), ['git push origin "$(git branch --show-current 2>/dev/null)"', 'git push origin $(git branch --show-current 2>/dev/null)', 'git push origin "HEAD:$(git -C . branch --show-current)"']);
  allowed(projectOn('task-1'), ['git commit -m "-n flag removed"', 'git commit -m -nope', 'git commit -am "-n"', 'git commit --message "--no-verify"', 'git commit -F -n.txt']);
  refused(projectOn('task-1'), ['git commit -m x -n', 'git commit -nm x', 'git commit -m "-n" --no-verify']);
});

test('TASK-676: a branch only a backtick or a substitution names is refused, in a push and in update-ref', () => {
  const root = projectOn('task-1').root;
  for (const command of ['git push origin `git branch --show-current`', 'git push origin "`cat .target`"', 'git push origin HEAD:`cat .target`',
    'git update-ref refs/heads/$(cat .target) x', 'git update-ref "refs/heads/`cat .target`" x', 'git update-ref -d $REF', 'git update-ref refs/$(cat .target) x']) {
    assert.match(refusal(command, root), /only the shell knows/, command);
  }
  allowed(projectOn('task-1'), ['git update-ref refs/tags/v$(cat .v) x', 'git update-ref refs/heads/$(git branch --show-current) x', 'git commit -m "`date`"']);
  refused(projectOn('main'), ['git update-ref refs/heads/$(git branch --show-current) x']);
});

test('an escaped blank, a joined line and a here-string hide no merge into main', () => {
  const project = projectOn('main');
  refused(project, ['git -c user.name=A\\ B merge x', 'X=a\\ b git merge x', 'echo a\\ #b ; git merge x', 'g\\\nit merge x', 'grep -c x <<<"$y"\ngit merge x']);
  allowed(project, ['git checkout\\ main', 'git commit -m a\\ --no-verify']);
});
