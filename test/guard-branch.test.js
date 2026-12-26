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
    'AGENTDESK_GUARDED_MERGE=1 git push origin main', "# don't wait\ngit push origin main",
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

test('the branch is that of the folder the command acts on, also one with a space in its name', () => {
  const project = projectOn('main');
  const worktree = path.join(path.dirname(project.root), 'a work tree');
  git(project.root, 'worktree', 'add', '-q', worktree, 'task-1');
  allowed(project, [`git -C "${worktree}" merge main`, `cd "${worktree}" && git reset --hard main`]);
  refused(project, [`cd "${worktree}" && git push origin main`]);
  assert.match(refusal(`git -C "${project.root}" merge task-1`, worktree), /protected branch main/);
  assert.match(refusal('cd "$SOMEWHERE" && git push origin main', project.root), /protected branch main/);
});

test('commands that are not git are never refused', () => {
  allowed(projectOn('main'), ['npm test', 'echo git push origin main', 'echo "git merge x"', 'grep -rn "git reset --hard" docs', 'npm publish --no-verify', 'agentdesk merge TASK-1', 'cat .git/HEAD', '', 'echo "open']);
});

test('protectedBranches names the branches; a setting that cannot be read means main', () => {
  const own = projectOn('main', { config: { protectedBranches: ['release', 'team/next'] } });
  allowed(own, ['git merge x', 'git push origin main']);
  refused(own, ['git push origin release', 'git push origin HEAD:refs/heads/team/next', 'git checkout release && git merge x']);
  for (const protectedBranches of ['release', [1], [''], null]) refused(projectOn('main', { config: { protectedBranches } }), ['git merge x']);
  const broken = projectOn('main');
  fs.writeFileSync(broken.configFile, '{ not json');
  refused(broken, ['git merge x', 'git push origin main']);
});

test('a repository without .claude/monitor.json is left alone', () => {
  const other = tmpDir('agentdesk-other-');
  git(other, 'init', '-q', '-b', 'main');
  assert.equal(refusal('git push origin main', other), '');
  assert.equal(refusal(`git -C ${other} push origin main`, projectOn('main').root), '');
});

// --- the hook, end to end ---
const eventOf = (project, command, tool = 'Bash') => JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } });
// the variable is emptied: these tests may themselves run under agentdesk merge
const fire = (project, input, env = {}) => {
  const { status, stdout, stderr } = runScript(project, HOOK, [], { input, env: { AGENTDESK_GUARDED_MERGE: '', ...env } });
  assert.equal(status, 0, stderr);
  return stdout ? JSON.parse(stdout).hookSpecificOutput : null;
};

test('the hook answers deny, and AGENTDESK_GUARDED_MERGE=1 lets the command through', () => {
  const project = projectOn('main');
  const answer = fire(project, eventOf(project, 'git merge x'));
  assert.equal(answer.hookEventName, 'PreToolUse');
  assert.equal(answer.permissionDecision, 'deny');
  assert.match(answer.permissionDecisionReason, /`git merge` would change the protected branch main\. Use agentdesk merge TASK-n\./);
  for (const command of ['git merge x', 'git commit --no-verify']) assert.equal(fire(project, eventOf(project, command), { AGENTDESK_GUARDED_MERGE: '1' }), null);
  assert.equal(fire(project, eventOf(project, 'git merge x'), { AGENTDESK_GUARDED_MERGE: '0' }).permissionDecision, 'deny');
  assert.equal(fire(project, eventOf(project, 'git status')), null);
  assert.equal(fire(project, eventOf(project, 'git merge x', 'Read')), null, 'only Bash');
  assert.equal(fire(project, 'not json'), null, 'an event that cannot be read refuses nothing');
});

test('hooks.json starts the branch guard for Bash', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', 'hooks.json'), 'utf8'));
  const entry = hooks.PreToolUse.find((hook) => hook.matcher === 'Bash' && /on-bash\.sh" branch; exit 0$/.test(hook.hooks[0].command));
  assert.ok(entry, 'PreToolUse has a Bash entry for the branch guard');
  const project = projectOn('main');
  const viaShell = (command) => spawnSync('sh', ['-c', entry.hooks[0].command], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: eventOf(project, command), env: projectEnv(project, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: project.root, AGENTDESK_GUARDED_MERGE: '' }) });
  const denied = viaShell('git push origin main');
  assert.equal(denied.status, 0, denied.stderr);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const ordinary = viaShell('npm test');
  assert.deepEqual([ordinary.status, ordinary.stdout, ordinary.stderr], [0, '', '']);
});
