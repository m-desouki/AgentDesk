// A kill or checkout guard that could not run (node missing or crashed, a file of the plugin gone): on-bash.sh refuses the command while a
// gate of the project runs, and lets it through as before when none does.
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
  assert.deepEqual([status, stdout], [2, ''], stderr);
  assert.match(stderr, new RegExp(`^Refused by the AgentDesk ${guard} guard: it could not check this command \\(${why}.*\\), and a gate of this project is running\\. Wait until the gate has ended, .*\\n$`), 'one line');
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
    assert.deepEqual(fire(shell, project, guard, command, { PATH: toolsWith(t, 'echo no >&2; exit 2') }), { status: 2, stdout: '', stderr: 'no\n' });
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

// node can abort before it runs anything (a library replaced under it: SIGABRT). With no gate, each PreToolUse guard passes that code on:
// a notice, never a refusal. The stand-in only exits with that status: a real abort would leave a crash report on macOS.
for (const shell of SHELLS) test(`${shell}: the status of an aborted node (SIGABRT, 134) is passed on by each Bash guard`, (t) => {
  const project = makeProject({ withGit: true });
  const PATH = toolsWith(t, 'exit 134');
  const command = 'ls /tmp/x; pkill z; git checkout main; backlog task create q; gh pr merge 1'; // a word for every guard
  for (const guard of ['kill', 'checkout', 'branch', 'task', 'temp', 'push']) {
    const out = fire(shell, project, guard, command, { PATH });
    assert.deepEqual([out.status, out.stdout], [134, ''], `${guard}: ${out.stderr}`);
  }
});
