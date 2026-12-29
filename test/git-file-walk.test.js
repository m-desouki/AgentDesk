// A linked worktree has a `.git` file that names its main checkout, and our hooks follow it. In a project from somebody else such files can
// name each other, or be a pipe or huge: no hook and no command may go round for ever or wait. Everything here runs with a time limit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { PLUGIN_DIR, MONITOR_DIR, filterOnlyRoot, makeProject, projectEnv, git, tmpDir } = require('./helpers');
const gateLock = require('../plugin/monitor/lib/gate-lock');

const SHELLS = ['bash', 'dash'].filter((shell) => spawnSync(shell, ['-c', ':']).status === 0);
const LIMIT_MS = 8000; // the hooks have 10 seconds
const removed = (t, dir) => { t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const leadTo = (dir, main) => write(path.join(dir, '.git'), `gitdir: ${main}/.git/worktrees/w\n`);
const HUGE = 20 * 1024 * 1024;

// name -> makes the folders and returns the one the session works in
const PLACES = {
  'two .git files that name each other': (root) => { leadTo(path.join(root, 'x'), path.join(root, 'y', 'sub')); leadTo(path.join(root, 'y'), path.join(root, 'x', 'sub')); return path.join(root, 'x', 'sub'); },
  'the same with relative paths': (root) => { leadTo(path.join(root, 'x'), '../y/sub'); leadTo(path.join(root, 'y'), '../x/sub'); return path.join(root, 'x', 'sub'); },
  'a .git file that names a folder below its own': (root) => { leadTo(path.join(root, 'x'), path.join(root, 'x', 'sub')); return path.join(root, 'x', 'sub'); },
  'a long row of .git files': (root) => { for (let i = 0; i < 300; i++) leadTo(path.join(root, `r${i}`), path.join(root, `r${i + 1}`)); return path.join(root, 'r0'); },
  'a .git file that is a pipe': (root) => { fs.mkdirSync(path.join(root, 'x', 'sub'), { recursive: true }); execFileSync('mkfifo', [path.join(root, 'x', '.git')]); return path.join(root, 'x', 'sub'); },
  'a huge .git file without a line end': (root) => { write(path.join(root, 'x', '.git'), `gitdir: ${'x '.repeat(HUGE / 2)}`); return path.join(root, 'x'); },
};
const place = (t, make) => { const root = removed(t, fs.realpathSync(tmpDir('git-file-'))); const dir = make(root); fs.mkdirSync(dir, { recursive: true }); return dir; };
const ended = (out, what) => { assert.equal(out.error, undefined, `${what}: ${out.error && out.error.message}`); assert.equal(out.signal, null, what); return out; };
const limited = { encoding: 'utf8', timeout: LIMIT_MS, killSignal: 'SIGKILL' };
const project = { root: '' };
const eventIn = (cwd, more = {}) => JSON.stringify({ session_id: 's1', agent_id: 'a1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pkill node' }, ...more });
const hook = (shell, name, args, cwd, { plugin = PLUGIN_DIR, input = eventIn(cwd) } = {}) =>
  spawnSync(shell, [path.join(PLUGIN_DIR, 'hooks', name), ...args], { ...limited, cwd, input, env: projectEnv(project, { CLAUDE_PROJECT_DIR: cwd, CLAUDE_PLUGIN_ROOT: plugin }) });

for (const [what, make] of Object.entries(PLACES)) {
  for (const shell of SHELLS) test(`${shell}, ${what}: every shell hook ends, and finds nothing`, (t) => {
    const cwd = place(t, make);
    const trail = ended(hook(shell, 'on-agent-tool.sh', ['start'], cwd), 'on-agent-tool.sh');
    assert.deepEqual([trail.status, trail.stdout, trail.stderr], [0, '', '']);
    for (const guard of ['kill', 'checkout']) { // the guard cannot run here, so on-bash.sh looks for the project itself
      const input = eventIn(cwd, { tool_input: { command: 'pkill node; git pull' } });
      assert.equal(ended(hook(shell, 'on-bash.sh', [guard], cwd, { plugin: filterOnlyRoot(t), input }), `on-bash.sh ${guard}`).status, 1);
    }
    assert.equal(ended(hook(shell, 'on-edit.sh', [], cwd, { input: eventIn(cwd, { agent_id: undefined }) }), 'on-edit.sh').status, 0);
    ended(hook(shell, 'on-tokens.sh', [], cwd, { input: '[]' }), 'on-tokens.sh');
  });

  test(`node, ${what}: the searches end, and find nothing`, (t) => {
    const cwd = place(t, make);
    const code = `const lib = (name) => require(process.env.LIB_DIR + '/' + name);
      const { findConfigFile, mainCheckoutOf } = lib('config.js');
      lib('checkouts.js').gitFolderOf(process.cwd(), mainCheckoutOf);
      lib('session-binding.js').readBinding('s1', { ...process.env, AGENTDESK_HOME: process.env.OUTSIDE });
      lib('shared-stash.js').stashSharers({ repo: process.cwd() }, 'git stash', process.cwd());
      console.log(JSON.stringify(findConfigFile(process.cwd())));`;
    const out = ended(spawnSync(process.execPath, ['--max-old-space-size=64', '-e', code], { ...limited, cwd, env: projectEnv(project, { CLAUDE_PROJECT_DIR: cwd, LIB_DIR: path.join(MONITOR_DIR, 'lib'), OUTSIDE: removed(t, tmpDir('git-file-home-')) }) }), 'node');
    assert.deepEqual([out.status, out.stdout], [0, '""\n'], out.stderr);
  });
}

test('a real linked worktree, also one inside another, still leads to its project', (t) => {
  const main = makeProject({ withGit: true });
  const tree = path.join(removed(t, tmpDir('git-file-tree-')), 'wt');
  git(main.root, 'worktree', 'add', '-q', '--detach', tree);
  const inner = path.join(tree, 'inner');
  git(main.root, 'worktree', 'add', '-q', '--detach', inner);
  const { findConfigFile } = require('../plugin/monitor/lib/config');
  for (const dir of [tree, inner]) {
    assert.equal(fs.realpathSync(findConfigFile(dir)), fs.realpathSync(main.configFile));
    const trail = path.join(main.stateDir, 'run', 'agents', 'a1.log');
    write(trail, '');
    for (const shell of SHELLS) hook(shell, 'on-agent-tool.sh', ['start'], dir);
    assert.equal(fs.readFileSync(trail, 'utf8'), '+ Bash \n'.repeat(SHELLS.length));
  }
});

for (const shell of SHELLS) test(`${shell}: a guard that cannot run reads only the start of a lock, and quotes little of what node said`, async (t) => {
  const own = makeProject();
  const dir = path.join(own.stateDir, 'locks');
  write(path.join(dir, 'id-A.lock'), `{"pid":${process.pid},"task":"${'x'.repeat(HUGE)}`);
  const tools = removed(t, tmpDir('git-file-tools-'));
  write(path.join(tools, 'node'), `#!/bin/sh\ncat > /dev/null\nprintf 'Error: ' >&2\nhead -c 3000000 /dev/zero | tr '\\0' 'e' >&2\nexit 1\n`);
  fs.chmodSync(path.join(tools, 'node'), 0o755);
  const fire = () => ended(spawnSync(shell, [path.join(PLUGIN_DIR, 'hooks', 'on-bash.sh'), 'kill'], { ...limited, maxBuffer: HUGE, cwd: own.root, input: eventIn(own.root), env: projectEnv(own, { CLAUDE_PROJECT_DIR: own.root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, PATH: `${tools}:${process.env.PATH}` }) }), 'on-bash.sh');
  assert.equal(fire().status, 1, 'a huge lock proves no gate');
  const gate = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => gate.kill('SIGKILL'));
  assert.equal(gateLock.acquire('id-MAIN', { dir, pid: gate.pid, info: { task: 'MAIN' } }).ok, true);
  const refused = fire();
  assert.equal(refused.status, 0);
  assert.match(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecisionReason, /^Refused by the AgentDesk kill guard: it could not check this command \(node ended with code 1: e{200}\), and a gate/);
  assert.ok(refused.stdout.length < 800, 'one short line');
});
