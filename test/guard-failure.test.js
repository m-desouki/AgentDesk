// A kill or checkout guard that could not run (node missing or crashed, a file of the plugin gone): on-bash.sh refuses the command while a
// gate of the project runs, and lets it through as before when none does. The push guard refuses when it is set to block, else warns, and
// the branch, task and edit guards warn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { filterOnlyRoot, PLUGIN_DIR, makeProject, projectEnv, git, tmpDir } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const { writeOwn } = require('../plugin/monitor/lib/session-binding');

const SHELLS = ['bash', 'dash'].filter((shell) => spawnSync(shell, ['-c', ':']).status === 0);
const GUARDS = [['kill', 'pkill -f chrome', 'killGuard'], ['checkout', 'git checkout main', 'checkoutGuard']];
const removed = (t, dir) => { t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// A folder to be the whole PATH: what the script calls, and a node of our own or none.
const toolsWith = (t, nodeScript) => {
  const dir = removed(t, tmpDir('guard-tools-'));
  for (const name of ['cat', 'head', 'ps']) fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), path.join(dir, name));
  if (nodeScript) fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\ncat > /dev/null\n${nodeScript}\n`, { mode: 0o755 });
  return dir;
};
// A stand-in gate: a live process with the two locks verify.js takes. stop() leaves the locks behind, as a crash does.
const startGate = (t, project) => {
  const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const dir = path.join(project.stateDir, 'locks');
  for (const name of ['id-MAIN', gateLock.dirLockName(project.root)]) assert.equal(gateLock.acquire(name, { dir, pid: gate.pid, info: { task: 'MAIN', target: project.root } }).ok, true);
  const closed = new Promise((resolve) => gate.once('close', resolve));
  const stop = async () => { gate.kill('SIGKILL'); await closed; };
  t.after(stop);
  return { stop, dir };
};
const fire = (shell, project, guard, command, { env = {}, cwd = project.root, plugin = PLUGIN_DIR, session = 's1', PATH, eventCwd = cwd } = {}) => {
  const shellPath = execFileSync('sh', ['-c', `command -v ${shell}`], { encoding: 'utf8' }).trim();
  const input = JSON.stringify({ session_id: session, cwd: eventCwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const { status, stdout, stderr } = spawnSync(shellPath, [path.join(plugin, 'hooks', 'on-bash.sh'), guard], { cwd, encoding: 'utf8', timeout: 30000, input, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, CLAUDE_PLUGIN_ROOT: plugin, ...(PATH ? { PATH } : {}), ...env }) });
  return { status, stdout, stderr };
};
const isRefusal = ({ status, stdout, stderr }, guard, why) => {
  assert.deepEqual([status, stderr], [0, ''], stdout);
  const { permissionDecision, permissionDecisionReason } = JSON.parse(stdout).hookSpecificOutput;
  assert.equal(permissionDecision, 'deny');
  assert.match(permissionDecisionReason, new RegExp(`^Refused by the AgentDesk ${guard} guard: it could not check this command \\(${why}.*\\), and a gate of this project is running\\. Wait until the gate has ended, .*$`), 'one line');
};

for (const shell of SHELLS) for (const [guard, command, setting] of GUARDS) {
  test(`${shell}, ${guard}: a guard that cannot run refuses only while a gate runs`, async (t) => {
    const project = makeProject({ withGit: true });
    const incomplete = { plugin: filterOnlyRoot(t) };
    const failures = [
      [incomplete, 'node ended with code 1: Cannot find module', 1],
      [{ PATH: toolsWith(t, '') }, 'node was not found', 127],
      [{ PATH: toolsWith(t, 'kill -9 $$') }, 'node ended with code 137', 137],
    ];
    for (const [how, why, code] of failures) {
      const out = fire(shell, project, guard, command, how);
      assert.deepEqual([out.status, out.stdout], [code, ''], `no gate has ever run: as before (${why})`);
      if (code !== 137) assert.notEqual(out.stderr, '', 'what node said is still there');
    }
    const gate = startGate(t, project);
    for (const [how, why] of failures) isRefusal(fire(shell, project, guard, command, how), guard, why);

    // while the gate runs, everything that is no failed guard stays as it was
    // the filter reads the whole event: the name of the temporary folder must not be in it
    assert.deepEqual(fire(shell, project, guard, 'npm test', { ...incomplete, eventCwd: '/project' }), { status: 0, stdout: '', stderr: '' }, 'no trigger word');
    const named = path.join(project.root, 'skills-merge');
    fs.mkdirSync(named);
    assert.equal(fire(shell, project, guard, 'npm test', { ...incomplete, cwd: named }).status, 1, 'the word is only in the folder name');
    // the hook's command ends with 0 whatever the script says, so a status of 2 is a failure like any other; quotes and line breaks stay out of the JSON
    isRefusal(fire(shell, project, guard, command, { PATH: toolsWith(t, `printf '%s\\n' 'Error: a "b" \\c' >&2; exit 2`) }), guard, 'node ended with code 2: a b c');
    assert.deepEqual(fire(shell, project, guard, command, { PATH: toolsWith(t, 'printf "{}"; echo note >&2') }), { status: 0, stdout: '{}', stderr: 'note\n' });
    const works = fire(shell, project, guard, command);
    assert.equal(works.status, 0);
    assert.equal(JSON.parse(works.stdout).hookSpecificOutput.permissionDecision, 'deny', 'a guard that runs answers as always');

    const other = makeProject();
    assert.equal(fire(shell, other, guard, command, incomplete).status, 1, 'the gate of another project');
    await gate.stop();
    assert.equal(fire(shell, project, guard, command, incomplete).status, 1, 'the gate died and left its locks');
  });

  test(`${shell}, ${guard}: the setting block, warn or off holds for a guard that cannot run`, (t) => {
    const incomplete = { plugin: filterOnlyRoot(t) };
    const run = (mode) => { const project = makeProject({ config: { gate: { [setting]: mode } } }); startGate(t, project); return fire(shell, project, guard, command, incomplete); };
    isRefusal(run('block'), guard, 'node ended');
    const warned = run('warn');
    assert.deepEqual([warned.status, warned.stderr], [0, '']);
    const { permissionDecision, additionalContext } = JSON.parse(warned.stdout).hookSpecificOutput;
    assert.equal(permissionDecision, undefined);
    assert.match(additionalContext, new RegExp(`^Warning from the AgentDesk ${guard} guard: it could not check`));
    for (const mode of ['off', 'maybe']) { const out = run(mode); assert.deepEqual([out.status, out.stdout], [1, ''], mode); }
  });
}

for (const shell of SHELLS) test(`${shell}: a failed guard finds the gate from a worktree, in another state folder and through a bound session, and no gate in a reused process number`, (t) => {
  const incomplete = { plugin: filterOnlyRoot(t) };
  const project = makeProject({ withGit: true, config: { stateDir: 'var/state' } });
  const tree = path.join(removed(t, tmpDir('guard-tree-')), 'wt');
  git(project.root, 'worktree', 'add', '-q', tree, '-b', 'x');
  fs.rmSync(path.join(tree, '.claude'), { recursive: true, force: true });
  const { dir } = startGate(t, project);
  isRefusal(fire(shell, project, 'kill', 'pkill node', { ...incomplete, cwd: tree, env: { CLAUDE_PROJECT_DIR: tree } }), 'kill', 'node ended');

  const home = removed(t, tmpDir('guard-home-'));
  const outside = makeProject();
  const bound = { ...incomplete, session: 'bound-1', env: { AGENTDESK_HOME: home } };
  assert.equal(fire(shell, outside, 'kill', 'pkill node', bound).status, 1, 'not bound yet');
  writeOwn(path.join(home, 'sessions', 'bound-1.json'), { session: 'bound-1', config: project.configFile, root: project.root, name: 'x', at: new Date().toISOString() });
  isRefusal(fire(shell, outside, 'kill', 'pkill node', bound), 'kill', 'node ended');

  // the number of a gate that died, given to another program: the start time in the lock is not its own
  const lock = path.join(dir, 'id-MAIN.lock');
  fs.writeFileSync(lock, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(lock, 'utf8')), procStart: 'Wed Nov 18 22:00:00 2026' })}\n`);
  assert.equal(fire(shell, project, 'kill', 'pkill node', incomplete).status, 1);
});

// node can abort before it runs anything (a library replaced under it: SIGABRT). With no gate, the gate guards and the reminder pass that
// code on: a notice, never a refusal. The branch, task and push guards say in the session that nothing was checked. The stand-in only exits
// with that status: a real abort would leave a crash report on macOS.
for (const shell of SHELLS) test(`${shell}: the status of an aborted node (SIGABRT, 134) is passed on or said by each Bash guard`, (t) => {
  const project = makeProject({ withGit: true, config: { taskCap: { open: 5 } } });
  const PATH = toolsWith(t, 'exit 134');
  const command = 'ls /tmp/x; pkill z; git checkout main; backlog task create q; gh pr merge 1'; // a word for every guard
  for (const guard of ['kill', 'checkout', 'temp']) {
    const out = fire(shell, project, guard, command, { PATH });
    assert.deepEqual([out.status, out.stdout], [134, ''], `${guard}: ${out.stderr}`);
  }
  for (const guard of ['branch', 'task', 'push']) isWarning(fire(shell, project, guard, command, { PATH }), guard, 134);
});

const isWarning = ({ status, stdout, stderr }, guard, code) => {
  assert.deepEqual([status, stderr], [0, ''], stdout);
  const { permissionDecision, additionalContext } = JSON.parse(stdout).hookSpecificOutput;
  assert.equal(permissionDecision, undefined);
  assert.match(additionalContext, new RegExp(`^Warning from the AgentDesk ${guard} guard: it could not check this command \\(node ended with code ${code}\\), so it was not checked`));
};
const setPushGuard = (home, project, pushGuard) => writeOwn(path.join(home, 'settings', 'x.json'), { project: fs.realpathSync(project.root), pushGuard, at: new Date().toISOString() });
const PUBLISHING = [['branch', 'git merge x'], ['task', 'backlog task create q'], ['push', 'git push origin main']];

for (const shell of SHELLS) test(`${shell}: a branch, task or push guard that cannot run warns, without node or without a file of the plugin`, (t) => {
  const project = makeProject({ withGit: true, config: { taskCap: { open: 5 } } });
  for (const [how, code] of [[{ PATH: toolsWith(t, '') }, 127], [{ plugin: filterOnlyRoot(t) }, 1]]) {
    for (const [guard, command] of PUBLISHING) isWarning(fire(shell, project, guard, command, how), guard, code);
  }
  const none = { PATH: toolsWith(t, '') };
  // the word filter alone, and a project without a monitor: not a word
  assert.equal(fire(shell, project, 'push', 'echo pushed', none).stdout, '');
  const plain = { root: removed(t, tmpDir('guard-plain-')), stateDir: project.stateDir, configFile: project.configFile };
  for (const [guard, command] of PUBLISHING) assert.equal(fire(shell, plain, guard, command, none).stdout, '', guard);
  const uncapped = makeProject({ withGit: true });
  assert.equal(fire(shell, uncapped, 'task', 'backlog task create q', none).stdout, '', 'no cap, nothing to skip');
});

// a plugin whose guard script is there and a file it loads is not
const withoutLib = (t, name) => {
  const root = removed(t, tmpDir('guard-nolib-'));
  fs.cpSync(PLUGIN_DIR, root, { recursive: true });
  fs.rmSync(path.join(root, 'monitor', 'lib', name));
  return root;
};

for (const shell of SHELLS) test(`${shell}: a file the branch, task or push guard loads is gone: it says so`, (t) => {
  const project = makeProject({ withGit: true, config: { taskCap: { open: 5 } } });
  for (const [guard, command] of PUBLISHING) isWarning(fire(shell, project, guard, command, { plugin: withoutLib(t, 'config.js') }), guard, 1);
});

for (const shell of SHELLS) test(`${shell}: a push guard that cannot run refuses a publishing command when set to block, and says nothing when off`, (t) => {
  const project = makeProject({ withGit: true });
  const home = removed(t, tmpDir('guard-home-'));
  const how = { PATH: toolsWith(t, ''), env: { AGENTDESK_HOME: home } };
  setPushGuard(home, project, 'block');
  for (const command of ['git push origin main', 'git -C . push', 'gh pr create', 'gh release create v1', 'pnpm publish']) {
    const out = fire(shell, project, 'push', command, how);
    assert.deepEqual([out.status, out.stderr], [0, ''], command);
    const { permissionDecision, permissionDecisionReason } = JSON.parse(out.stdout).hookSpecificOutput;
    assert.equal(permissionDecision, 'deny', command);
    assert.match(permissionDecisionReason, /^Refused by the AgentDesk push guard: it could not check this command \(node ended with code 127\), and it is set to block\./);
  }
  assert.equal(fire(shell, project, 'push', 'echo pushed', how).stdout, '', 'no publishing command');
  const other = makeProject({ withGit: true });
  isWarning(fire(shell, other, 'push', 'git push', how), 'push', 127);
  setPushGuard(home, project, 'off');
  assert.equal(fire(shell, project, 'push', 'git push', how).stdout, '');
});

for (const shell of SHELLS) test(`${shell}: an edit guard that cannot run warns before an edit of the main session in a monitored project`, (t) => {
  const project = makeProject({ withGit: true });
  const shellPath = execFileSync('sh', ['-c', `command -v ${shell}`], { encoding: 'utf8' }).trim();
  const edit = (at, { event = 'PreToolUse', PATH = toolsWith(t, ''), plugin = PLUGIN_DIR } = {}) => {
    const input = JSON.stringify({ session_id: 's1', cwd: at.root, hook_event_name: event, tool_name: 'Edit', tool_input: { file_path: path.join(at.root, 'a.txt') } });
    const { status, stdout, stderr } = spawnSync(shellPath, [path.join(plugin, 'hooks', 'on-edit.sh')], { cwd: at.root, encoding: 'utf8', timeout: 30000, input, env: projectEnv(project, { CLAUDE_PROJECT_DIR: at.root, CLAUDE_PLUGIN_ROOT: plugin, PATH }) });
    return { status, stdout, stderr };
  };
  for (const [how, code] of [[{}, 127], [{ PATH: toolsWith(t, 'exit 1') }, 1]]) {
    const out = edit(project, how);
    assert.equal(out.status, 0);
    const { permissionDecision, additionalContext } = JSON.parse(out.stdout).hookSpecificOutput;
    assert.equal(permissionDecision, undefined);
    assert.match(additionalContext, new RegExp(`^Warning from the AgentDesk edit guard: it could not check this edit \\(node ended with code ${code}\\)`));
  }
  assert.equal(edit(project, { event: 'PostToolUse' }).stdout, '', 'said before the edit only');
  assert.equal(edit(makeProject({ config: { editGuard: false } })).stdout, '', 'the guard is turned off');
});

// A gate lock holds its start time read in C and UTC (lib/platform startOf); the shell reads it the same way, in any session language and
// zone. A lock of an older version holds it as its gate read it, most likely as this session does: that one is found too.
for (const shell of SHELLS) test(`${shell}: a failed guard finds the gate whatever the language and zone of the session, also by a lock of an older version`, (t) => {
  const incomplete = { plugin: filterOnlyRoot(t) };
  const project = makeProject({ withGit: true });
  const { dir } = startGate(t, project);
  // a system without that language (a Linux container) has the shell say so on stderr; that line is the system's, not the guard's
  const noLocaleLines = (out) => ({ ...out, stderr: out.stderr.replace(/^.*warning: setlocale: .*\n/gm, '') });
  for (const env of [{ TZ: 'Asia/Tokyo', LC_ALL: 'de_DE.UTF-8' }, { TZ: 'America/New_York', LC_ALL: 'ar_EG.UTF-8' }, { TZ: 'UTC' }]) {
    isRefusal(noLocaleLines(fire(shell, project, 'kill', 'pkill node', { ...incomplete, env })), 'kill', 'node ended');
  }
  const lock = path.join(dir, 'id-MAIN.lock');
  const body = JSON.parse(fs.readFileSync(lock, 'utf8'));
  const env = { TZ: 'Asia/Tokyo', LC_ALL: 'de_DE.UTF-8' };
  const own = execFileSync('ps', ['-o', 'lstart=', '-p', String(body.pid)], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.lock'))) {
    const file = path.join(dir, name);
    const { startFormat, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, `${JSON.stringify({ ...old, procStart: own })}\n`);
  }
  isRefusal(noLocaleLines(fire(shell, project, 'kill', 'pkill node', { ...incomplete, env })), 'kill', 'node ended');
});
