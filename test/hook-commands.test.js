// The commands in hooks.json and interrupt.json themselves, run by a shell as Claude Code does: a shell script that is not there or cannot
// be read means exit 0 and nothing on stdout (exit code 2 refuses the call, and that is what dash gives for `sh <missing file>`; what the
// shell says on stderr of a hook that ended with 0 is not shown), a node script 1, which refuses nothing. One that is there gets its input
// and argument; a node script's exit code is the hook's, a shell script's is not passed on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { PLUGIN_DIR, filterOnlyRoot, makeProject, projectEnv, tmpDir } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const commands = [...new Set(['hooks.json', 'interrupt.json'].flatMap((name) => Object.values(JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', name), 'utf8')).hooks).flat())
  .flatMap((entry) => entry.hooks.map((hook) => hook.command)))];
const partsOf = (command) => { const [, script, arg = ''] = /^(?:exec node|sh) "[^"]*\/hooks\/([\w.-]+)"(?: (\w+))?; exit 0$/.exec(command); return { script, arg }; };
const pathOf = (name) => { try { return execFileSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const SHELLS = ['bash', 'dash'].map((name) => [name, pathOf(name)]).filter(([, file]) => file);
const removed = (t, dir) => { t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
// The PATH of a system whose `sh` is this shell.
const pathWith = (t, shell) => { const dir = removed(t, tmpDir('hook-sh-')); fs.symlinkSync(shell, path.join(dir, 'sh')); return `${dir}:${path.dirname(process.execPath)}:${process.env.PATH}`; };
// written: Claude Code may put the folder into the text itself instead of leaving the variable to the shell. `eval` reads that text as `-c`
// would, and the code given to the shell stays constant.
const run = (shell, command, root, { PATH, written = false, project = { root: '' }, input = '{}' } = {}) => {
  const { pid, status, signal, stdout, stderr } = spawnSync(shell, ['-c', written ? 'eval "$HOOK_COMMAND"' : command], { cwd: project.root || undefined, encoding: 'utf8', timeout: 30000, input, env: projectEnv(project, { PATH, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: project.root, ...(written && { HOOK_COMMAND: command.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => root) }) }) });
  return { pid, status, signal, stdout, stderr };
};

// A plugin whose scripts say who they are, with what, and end as they are told to.
const fakePlugin = (t, name, end) => {
  const root = path.join(removed(t, fs.realpathSync(tmpDir('hook-plugin-'))), name);
  fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
  for (const { script } of commands.map(partsOf)) {
    fs.writeFileSync(path.join(root, 'hooks', script), script.endsWith('.sh')
      ? `printf '%s|%s|%s|%s' "$$" "$0" "$*" "$(cat)"\necho said >&2\n${end.sh}\n`
      : `process.stdout.write([process.pid, __filename, process.argv.slice(2).join(' '), require('fs').readFileSync(0, 'utf8')].join('|'));\nconsole.error('said');\n${end.js}\n`);
  }
  return root;
};
const endWith = (code) => ({ sh: `exit ${code}`, js: `process.exitCode = ${code};` });

for (const [name, shell] of SHELLS) {
  test(`${name}: a shell script that is missing or cannot be read ends with 0 and prints nothing; a node script ends with 1, never 2`, (t) => {
    const PATH = pathWith(t, shell);
    const empty = removed(t, tmpDir('hook-empty-'));
    const check = (command, root, options, what) => {
      const { status, signal, stdout, stderr } = run(shell, command, root, { PATH, input, ...options });
      if (command.startsWith('exec node ')) assert.deepEqual([status, signal, stdout], [1, null, ''], what);
      else assert.deepEqual([status, signal, stdout], [0, null, ''], `${what}: ${stderr}`);
    };
    const input = JSON.stringify({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill node; git pull' } });
    const places = [empty, path.join(empty, 'gone'), path.join(empty, 'it\'s "gone"'), 'C:\\Users\\Some One\\.claude\\plugins\\agentdesk', ''];
    for (const command of commands) {
      for (const root of places) check(command, root, {}, `${command} in ${root}`);
      check(command, places[3], { written: true }, `${command}, a Windows path in the text`);
    }
    if (process.getuid && process.getuid() === 0) return; // root reads everything
    const locked = fakePlugin(t, 'locked', endWith(2));
    for (const file of fs.readdirSync(path.join(locked, 'hooks'))) fs.chmodSync(path.join(locked, 'hooks', file), 0o000);
    for (const command of commands) check(command, locked, {}, command);
  });

  test(`${name}: a script that is there gets its input and argument; only a node script passes its exit code on`, (t) => {
    const PATH = pathWith(t, shell);
    const check = (root, code, options) => {
      for (const command of commands) {
        const { script, arg } = partsOf(command);
        const out = run(shell, command, root, { PATH, input: '{"a":1}', ...options });
        const node = script.endsWith('.js');
        const [pid, ...rest] = out.stdout.split('|');
        assert.deepEqual([out.status, rest.join('|'), out.stderr], [node ? code : 0, `${path.join(root, 'hooks', script)}|${arg}|{"a":1}`, 'said\n'], command);
        if (node) assert.equal(Number(pid), out.pid, `${command}: exec, no shell left over`);
      }
    };
    for (const code of [0, 1, 2, 127]) check(fakePlugin(t, 'plain', endWith(code)), code);
    check(fakePlugin(t, 'a "b" \'c\' $d `e` \\f', endWith(2)), 2);
    check(fakePlugin(t, 'Some One\'s \\plugins\\agentdesk', endWith(2)), 2, { written: true });
    const killed = fakePlugin(t, 'killed', { sh: 'kill -9 $$', js: "process.kill(process.pid, 'SIGKILL');" });
    for (const command of commands) {
      const { status, signal } = run(shell, command, killed, { PATH });
      assert.deepEqual([status, signal], command.startsWith('exec node ') ? [null, 'SIGKILL'] : [0, null], command);
    }
  });

  test(`${name}: with a gate running, a guard that is there but cannot run refuses; one whose script is gone does not`, (t) => {
    const PATH = pathWith(t, shell);
    const project = makeProject();
    const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    t.after(() => gate.kill('SIGKILL'));
    for (const lock of ['id-MAIN', gateLock.dirLockName(project.root)]) assert.equal(gateLock.acquire(lock, { dir: path.join(project.stateDir, 'locks'), pid: gate.pid, info: { task: 'MAIN', target: project.root } }).ok, true);
    const input = JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill node; git pull' } });
    const incomplete = filterOnlyRoot(t);
    // one entry runs both, the kill guard first (TASK-86.7)
    const guards = commands.filter((command) => /on-bash\.sh" pre; exit 0$/.test(command));
    assert.equal(guards.length, 1);
    for (const command of guards) {
      const refused = run(shell, command, incomplete, { PATH, project, input });
      assert.equal(refused.status, 0, refused.stderr);
      const answer = JSON.parse(refused.stdout).hookSpecificOutput;
      assert.equal(answer.permissionDecision, 'deny');
      assert.match(answer.permissionDecisionReason, /^Refused by the AgentDesk (?:kill|checkout) guard: it could not check/);
      const gone = run(shell, command, path.join(incomplete, 'gone'), { PATH, project, input });
      assert.deepEqual([gone.status, gone.stdout], [0, ''], gone.stderr);
    }
  });
}
