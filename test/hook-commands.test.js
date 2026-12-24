// The commands in hooks.json and interrupt.json themselves, run by a shell as Claude Code does: a shell script that is not there or cannot
// be read means exit 0 and not a word (exit code 2 refuses the call, and that is what dash gives for `sh <missing file>`), a node script 1,
// which refuses nothing; one that is there is run as if the shell had been called with it alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { PLUGIN_DIR, filterOnlyRoot, makeProject, projectEnv, tmpDir } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const commands = [...new Set(['hooks.json', 'interrupt.json'].flatMap((name) => Object.values(JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'hooks', name), 'utf8')).hooks).flat())
  .flatMap((entry) => entry.hooks.map((hook) => hook.command)))];
const partsOf = (command) => { const [, arg = '', script] = /^(?:exec node|set -- (\w+)) "[^"]*\/hooks\/([\w.-]+)"; (?:eval '[^']*'; )?exit 0$/.exec(command); return { script, arg }; };
const pathOf = (name) => { try { return execFileSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const SHELLS = ['bash', 'dash', 'zsh', 'ksh'].map((name) => [name, pathOf(name)]).filter(([, file]) => file);
const removed = (t, dir) => { t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
// The PATH of a system whose `sh` is this shell.
const pathWith = (t, shell) => { const dir = removed(t, tmpDir('hook-sh-')); fs.symlinkSync(shell, path.join(dir, 'sh')); return `${dir}:${path.dirname(process.execPath)}:${process.env.PATH}`; };
// written: Claude Code may put the folder into the text itself instead of leaving the variable to the shell. `eval` reads that text as `-c`
// would, and the code given to the shell stays constant.
const run = (shell, command, root, { PATH, written = false, project = { root: '' }, input = '{}', env = {} } = {}) => {
  const { pid, status, signal, stdout, stderr } = spawnSync(shell, ['-c', written ? 'eval "$HOOK_COMMAND"' : command], { cwd: project.root || undefined, encoding: 'utf8', timeout: 30000, input, env: projectEnv(project, { PATH, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: project.root, ...env, ...(written && { HOOK_COMMAND: command.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => root) }) }) });
  return { pid, status, signal, stdout, stderr };
};

// A plugin whose scripts say who they are, with what, and end as they are told to.
const fakePlugin = (t, name, end) => {
  const root = path.join(removed(t, fs.realpathSync(tmpDir('hook-plugin-'))), name);
  fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
  for (const { script } of commands.map(partsOf)) {
    fs.writeFileSync(path.join(root, 'hooks', script), script.endsWith('.sh')
      ? `printf '%s|%s|%s|%s' "$$" "$2" "$1" "$(cat)"\necho said >&2\n${end.sh}\n`
      : `process.stdout.write([process.pid, __filename, process.argv.slice(2).join(' '), require('fs').readFileSync(0, 'utf8')].join('|'));\nconsole.error('said');\n${end.js}\n`);
  }
  return root;
};
const endWith = (code) => ({ sh: `exit ${code}`, js: `process.exitCode = ${code};` });

for (const [name, shell] of SHELLS) {
  test(`${name}: a shell script that is missing or cannot be read ends with 0 and says nothing; a node script ends with 1, never 2`, (t) => {
    const PATH = pathWith(t, shell);
    const empty = removed(t, tmpDir('hook-empty-'));
    const check = (command, root, options, what) => {
      const { status, signal, stdout, stderr } = run(shell, command, root, { PATH, input, ...options });
      if (command.startsWith('exec node ')) assert.deepEqual([status, signal, stdout], [1, null, ''], what);
      else assert.deepEqual([status, signal, stdout, stderr], [0, null, '', ''], what);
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

  test(`${name}: a script that is there gets its input and argument, in the same process, and its exit code is the hook's`, (t) => {
    const PATH = pathWith(t, shell);
    const check = (root, code, options) => {
      for (const command of commands) {
        const { script, arg } = partsOf(command);
        const out = run(shell, command, root, { PATH, input: '{"a":1}', ...options });
        assert.deepEqual([out.status, out.stdout, out.stderr], [code, `${out.pid}|${path.join(root, 'hooks', script)}|${arg}|{"a":1}`, 'said\n'], command);
      }
    };
    for (const code of [0, 1, 2, 127]) check(fakePlugin(t, 'plain', endWith(code)), code);
    check(fakePlugin(t, 'a "b" \'c\' $d `e` \\f', endWith(2)), 2);
    check(fakePlugin(t, 'Some One\'s \\plugins\\agentdesk', endWith(2)), 2, { written: true });
    const killed = fakePlugin(t, 'killed', { sh: 'kill -9 $$', js: "process.kill(process.pid, 'SIGKILL');" });
    for (const command of commands) assert.equal(run(shell, command, killed, { PATH }).signal, 'SIGKILL', command);
  });

  test(`${name}: with a gate running, a guard that is there but cannot run refuses; one whose script is gone does not`, (t) => {
    const PATH = pathWith(t, shell);
    const project = makeProject();
    const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    t.after(() => gate.kill('SIGKILL'));
    for (const lock of ['id-MAIN', gateLock.dirLockName(project.root)]) assert.equal(gateLock.acquire(lock, { dir: path.join(project.stateDir, 'locks'), pid: gate.pid, info: { task: 'MAIN', target: project.root } }).ok, true);
    const input = JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill node; git pull' } });
    const incomplete = filterOnlyRoot(t);
    const guards = commands.filter((command) => /^set -- (?:kill|checkout) .*\/on-bash\.sh"/.test(command));
    assert.equal(guards.length, 2);
    for (const command of guards) {
      const refused = run(shell, command, incomplete, { PATH, project, input });
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /^Refused by the AgentDesk (?:kill|checkout) guard: it could not check/);
      const gone = run(shell, command, path.join(incomplete, 'gone'), { PATH, project, input });
      assert.deepEqual([gone.status, gone.stdout, gone.stderr], [0, '', '']);
    }
    // A session in a folder whose project has no locks, bound to this one: zsh ends the script at the pattern that finds no file.
    const quiet = makeProject();
    const home = removed(t, tmpDir('hook-home-'));
    fs.mkdirSync(path.join(home, 'sessions'));
    fs.writeFileSync(path.join(home, 'sessions', 's1.json'), JSON.stringify({ config: project.configFile }, null, 2));
    for (const command of guards) {
      const refused = run(shell, command, incomplete, { PATH, project: quiet, input, env: { AGENTDESK_HOME: home } });
      assert.equal(refused.status, 2, 'the gate of the bound project');
      assert.match(refused.stderr, /^Refused by the AgentDesk (?:kill|checkout) guard: it could not check/);
    }
  });

  test(`${name}: an agent's call is recorded in the state folder that the config names by its full path`, (t) => {
    const stateDir = removed(t, tmpDir('hook-state-'));
    const project = makeProject();
    fs.writeFileSync(project.configFile, JSON.stringify({ name: 'temp', stateDir }));
    const log = path.join(stateDir, 'run', 'agents', 'a1.log');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, '');
    const input = JSON.stringify({ session_id: 's1', agent_id: 'a1', model: 'm1', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} });
    const { status, stdout, stderr } = run(shell, commands.find((command) => command.startsWith('set -- start ')), PLUGIN_DIR, { PATH: pathWith(t, shell), project, input });
    assert.deepEqual([status, stdout, stderr, fs.readFileSync(log, 'utf8')], [0, '', '', '+ Read m1\n']);
  });
}
