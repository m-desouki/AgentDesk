// The shell hooks under Git Bash on Windows. The first part runs them on Linux as if they were there: a copy whose test for Windows says
// yes, and a folder that is really called `C:`, so that C:\work\project turned into C:/work/project is found. It needs a bash that knows
// `read -N` (4.1; Git Bash has 5). The last part is Windows alone, with the real Git Bash, node and PowerShell.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');
const { cliCommand } = require('../plugin/monitor/lib/cli-command');
const { MONITOR_DIR, PLUGIN_DIR, git, makeProject, projectEnv, readJson, tmpDir } = require('./helpers');

const HOOKS = path.join(PLUGIN_DIR, 'hooks');
const IS_WINDOWS = process.platform === 'win32';
const OFF = 'the kill and checkout guards of a running gate are off';
const WINDOWS_TEST = '[ -d /proc/registry/HKEY_LOCAL_MACHINE ]';
const FILTERS = ['on-agent-tool.sh', 'on-bash.sh', 'on-edit.sh'];
const commandsOf = (event, tool) => (JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8')).hooks[event] || [])
  .filter(({ matcher }) => !matcher || new RegExp(`^(?:${matcher})$`).test(tool)).flatMap(({ hooks }) => hooks.map(({ command }) => command));

test('each filter asks for Windows in the one way a project cannot set, and a guard ends there only while no gate can start', () => {
  for (const name of FILTERS) assert.equal(fs.readFileSync(path.join(HOOKS, name), 'utf8').split(WINDOWS_TEST).length, 2, name);
  // The day a gate can start on Windows, the guards have to work there: take the early end out of on-bash.sh, and this line with it.
  assert.notEqual(require(path.join(MONITOR_DIR, 'lib', 'platform', 'windows.js')).stopRefusal(), '');
  // and no gate runs there, local (verify.js) or remote: `merge`, the auto-gate's way in too, is refused before it picks one
  const platform = require(path.join(MONITOR_DIR, 'lib', 'platform'));
  const { mergeRefusal } = require(path.join(MONITOR_DIR, 'lib', 'merge-guarded.js'));
  const own = platform.stopRefusal;
  try {
    platform.stopRefusal = require(path.join(MONITOR_DIR, 'lib', 'platform', 'windows.js')).stopRefusal;
    assert.match(mergeRefusal(), /^not started: AgentDesk does not stop processes on Windows yet/);
    platform.stopRefusal = () => '';
    assert.equal(mergeRefusal(), '');
  } finally { platform.stopRefusal = own; }
  const onBash = fs.readFileSync(path.join(HOOKS, 'on-bash.sh'), 'utf8');
  assert.match(onBash, /windows\.sh"; windows=1; else event=\$\(cat\); fi/);
  for (const guard of ['kill', 'checkout']) assert.match(onBash, new RegExp(`\\n    ${guard}\\) \\[ -z "\\$windows" \\] && `), guard);
});

test('token counts: on Windows node is started without a shell, elsewhere the filter as before', async () => {
  const hooks = {};
  (await import(`${pathToFileURL(path.join(HOOKS, 'record-tokens.mjs'))}?windows`)).register((event, hook) => { hooks[event] = hook; });
  const startedFor = async (root) => {
    let argv = null;
    const $ = { plugin: { root }, session: { root: async () => 'x' }, process: { run: async (words) => { argv = words; return { exitCode: 0 }; } } };
    const turn = hooks['turn.step']($, { turnId: root, index: 1 }, async function* () { return { usage: { model: 'm', input_tokens: 1 } }; }); // eslint-disable-line require-yield
    await turn.next();
    await hooks['turn.complete']($, { turnId: root }, async () => {});
    await new Promise(setImmediate);
    return argv;
  };
  assert.deepEqual(await startedFor('C:\\Users\\Some One\\agentdesk'), ['node', 'C:\\Users\\Some One\\agentdesk/hooks/record-tokens.js']);
  assert.deepEqual(await startedFor('\\\\server\\share\\agentdesk'), ['node', '\\\\server\\share\\agentdesk/hooks/record-tokens.js']);
  assert.deepEqual(await startedFor('/home/x/agentdesk'), ['sh', '/home/x/agentdesk/hooks/on-tokens.sh']);
});

// ---- As if on Windows ----
const bash = IS_WINDOWS ? '' : ['/bin/bash', '/usr/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find((file) => fs.existsSync(file) && spawnSync(file, ['-c', 'read -r -N 1 x <<< ab && [ "$x" = a ]']).status === 0);
const AS_WINDOWS = { skip: bash ? false : IS_WINDOWS ? 'the real one is below' : 'no bash with `read -N` here' };

const ID = 'a1b2c3';
const windowsLike = (t) => {
  const base = tmpDir('windows-hooks-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const plugin = path.join(base, 'plugin');
  fs.cpSync(HOOKS, path.join(plugin, 'hooks'), { recursive: true });
  for (const name of FILTERS) {
    const file = path.join(plugin, 'hooks', name);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(WINDOWS_TEST, '[ -d / ]'));
  }
  // the only programs there are: sh, which is bash itself as in Git Bash (hooks.json starts the filters with it), and a node that says
  // that it was started, with what, and on what input
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(bash, path.join(bin, 'sh'));
  fs.writeFileSync(path.join(bin, 'node'), `#!${bash}\nIFS= read -r line\nprintf '%s|%s' "\${1##*/} $2" "$line"\n`, { mode: 0o755 });
  const project = path.join(base, 'C:', 'work', 'project');
  const write = (file, text) => { const full = path.join(base, 'C:', file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); return full; };
  write('work/project/.claude/monitor.json', '{\r\n  "name": "x"\r\n}\r\n');
  fs.mkdirSync(path.join(project, 'src', 'deep'), { recursive: true });
  const trailIn = (state) => write(`${state}/run/agents/${ID}.log`, '');
  // The command as Claude Code starts it. Whatever a hook writes to stderr would be a program that is missing, or a fault of the shell.
  const run = (event, tool, { dir = 'C:\\work\\project\\src\\deep', agent = ID, input = {}, env = {}, tail = '\r\n', all = false, more = {} } = {}) => commandsOf(event, tool).filter((command) => all || command.includes('.sh"')).map((command) => {
    const text = JSON.stringify({ session_id: 's1', ...(agent ? { agent_id: agent } : {}), model: 'm1', hook_event_name: event, tool_name: tool, tool_input: input, ...more });
    const out = spawnSync(bash, ['-c', command], { cwd: base, encoding: 'utf8', timeout: 30000, input: text + tail, env: { PATH: bin, HOME: '/nowhere', USERPROFILE: 'C:\\Users\\Some One', CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: dir, ...env } });
    assert.deepEqual([out.status, out.stderr], [0, ''], command);
    return out.stdout;
  });
  return { base, project, write, trailIn, run };
};

test('as on Windows: an agent\'s calls are recorded from a subfolder with a \\ path, with no program started', AS_WINDOWS, (t) => {
  const { run, trailIn } = windowsLike(t);
  const log = trailIn('work/project/.monitor/state');
  assert.deepEqual(run('PreToolUse', 'Read'), ['']);
  assert.deepEqual(run('PostToolUse', 'Read'), ['']);
  assert.deepEqual(run('PostToolUseFailure', 'Read'), ['']);
  run('PreToolUse', 'Read', { agent: '' });
  assert.equal(fs.readFileSync(log, 'utf8'), '+ Read m1\n- Read m1\nf Read m1\n');
  run('PreToolUse', 'Write', { input: { content: `"agent_id":"other" ${'é\\'.repeat(400000)}` } });
  assert.match(fs.readFileSync(log, 'utf8'), /\n\+ Write m1\n$/, 'a large event');
});

test('as on Windows: the state folder from "stateDir", a linked worktree and a bound session are found by their \\ paths', AS_WINDOWS, (t) => {
  const { run, trailIn, write } = windowsLike(t);
  const recorded = (log) => { const text = fs.readFileSync(log, 'utf8'); fs.writeFileSync(log, ''); return text; };
  const config = 'work/project/.claude/monitor.json';
  const elsewhere = trailIn('states/one');
  write(config, `{\r\n  "stateDir": ${JSON.stringify('C:\\states\\one')}\r\n}\r\n`);
  run('PreToolUse', 'Read');
  assert.equal(recorded(elsewhere), '+ Read m1\n', 'absolute');
  const inside = trailIn('work/project/own/state');
  write(config, `{ "stateDir": ${JSON.stringify('own\\state')} }`);
  run('PreToolUse', 'Read');
  assert.equal(recorded(inside), '+ Read m1\n', 'relative');
  write('trees/one/.git', 'gitdir: C:/work/project/.git/worktrees/one\r\n');
  write('trees/one/sub/file', '');
  run('PreToolUse', 'Read', { dir: 'C:\\trees\\one\\sub' });
  assert.equal(recorded(inside), '+ Read m1\n', 'a worktree');
  write('Users/Some One/.agentdesk/sessions/s1.json', JSON.stringify({ config: 'C:\\work\\project\\.claude\\monitor.json' }, null, 2).replaceAll('\n', '\r\n'));
  write('other/file', '');
  run('PreToolUse', 'Read', { dir: 'C:\\other' });
  assert.equal(recorded(inside), '+ Read m1\n', 'a binding, in the folder that USERPROFILE names');
});

test('as on Windows: a file that cannot be opened reads as empty, not as the file before it', AS_WINDOWS, () => {
  const { stdout } = spawnSync(bash, ['-c', '. ./windows.sh; value=before; start_of 10 ./windows.sh/none; echo "<$value>"; start_of 6 ./windows.sh; echo "<$value>"'], { cwd: HOOKS, encoding: 'utf8', input: '' });
  assert.equal(stdout, '<>\n<# Read>\n');
});

test('as on Windows: node starts for the main session\'s edit and a background job, on the whole event, and never for a gate guard', AS_WINDOWS, (t) => {
  const { run } = windowsLike(t);
  const file = `C:\\work\\project\\${'long '.repeat(40000)}é`;
  const [, edit] = run('PostToolUse', 'Edit', { agent: '', input: { file_path: file } });
  assert.ok(edit.startsWith('session-guard.js |{') && JSON.parse(edit.slice(edit.indexOf('|') + 1)).tool_input.file_path === file);
  assert.deepEqual(run('PostToolUse', 'Edit', { input: { file_path: 'x' } }), ['', ''], 'an agent\'s edit');
  assert.deepEqual(run('PostToolUse', 'Edit', { agent: '', dir: 'C:\\Users', input: { file_path: 'x' } }), ['', ''], 'no monitor there');
  assert.match(run('PostToolUse', 'Bash', { agent: '', input: { command: 'x', run_in_background: true } })[0], /^session-guard\.js /);
  // one shell for the checks of a Bash call (on-bash.sh pre): kill and checkout (the gate guards) end without node; the branch guard reads
  // a git command, the others see no word of theirs
  const pre = run('PreToolUse', 'Bash', { agent: '', input: { command: 'pkill node; git checkout main' } });
  assert.equal(pre.length, 1);
  assert.ok(pre[0].startsWith('guard-branch.js |'), pre[0]);
});

// Both halves together: the recorder is node with paths and files as on Windows (support/windows-disk.js), the filters are the shell's. They meet in the
// trail: one opens it, the other finds it by a path of its own and adds to it.
test('as on Windows: an agent gets its row, its task, its model and its trail, and the row closes', AS_WINDOWS, (t) => {
  const { base, project, write, run } = windowsLike(t);
  write('work/project/.claude/monitor.json', '{\r\n  "name": "x",\r\n  "port": 6400\r\n}\r\n');
  fs.symlinkSync('C:', path.join(base, 'C')); // the name the disk of node has for it
  fs.writeFileSync(path.join(base, 'bin', 'node'), `#!${bash}\nexec "${process.execPath}" "${path.join(__dirname, 'support', 'windows-node.js')}" "${base}" "$@"\n`, { mode: 0o755 });
  const state = path.join(project, '.monitor', 'state');
  const rows = () => Object.values(readJson(path.join(state, 'agents.json'), {}) || {}).map(({ agentId, task, model = '', status }) => ({ agentId, task, model, status }));
  const trail = path.join(state, 'run', 'agents', `${ID}.log`);
  // each way to write a worktree of the project, then a folder of another one
  const PLACES = 'Work in C:\\work\\project\\worktrees\\one. Edit `worktrees\\two\\README.md`, "c:/Work/Project/worktrees/three" and /c/work/project/worktrees/four/x, not C:\\work\\other\\worktrees\\five or https://example.invalid/worktrees/six.';
  const everything = { all: true, more: { cwd: 'C:\\work\\project\\src\\deep', model: 'claude-sonnet-5-6' } };
  run('PreToolUse', 'Agent', { ...everything, agent: '', input: { description: 'TASK-1 the total', prompt: PLACES, subagent_type: 'general-purpose' }, more: { ...everything.more, tool_use_id: 'toolu_1' } });
  run('SubagentStart', '', { ...everything, more: { ...everything.more, agent_type: 'general-purpose' } });
  assert.deepEqual(rows(), [{ agentId: ID, task: 'TASK-1', model: '', status: 'working' }]);
  assert.deepEqual(Object.values(readJson(path.join(state, 'agents.json')))[0].worktrees, ['one', 'two', 'three', 'four']);
  assert.equal(fs.readFileSync(trail, 'utf8'), '');
  run('PreToolUse', 'Read', everything);
  run('PostToolUse', 'Read', everything);
  assert.equal(fs.readFileSync(trail, 'utf8'), '+ Read claude-sonnet-5-6\n- Read claude-sonnet-5-6\n');
  assert.equal(rows()[0].model, 'sonnet', 'its first call says what it runs on');
  run('SubagentStop', '', { ...everything, more: { ...everything.more, agent_type: 'general-purpose' } });
  assert.deepEqual(rows(), [{ agentId: ID, task: 'TASK-1', model: 'sonnet', status: 'done' }]);
  assert.equal(fs.existsSync(path.join(state, 'logs', 'hooks.log')), false, 'nothing went wrong');
});

test('elsewhere a project cannot make the hooks think that they are on Windows', { skip: IS_WINDOWS && 'this is Windows' }, () => {
  assert.ok(commandsOf('PreToolUse', 'Bash').some((command) => command.includes('/hooks/on-bash.sh" pre;')));
  const gone = spawnSync('sh', ['-x', path.join(HOOKS, 'on-bash.sh'), 'kill'], { encoding: 'utf8', input: '{"tool_input":{"command":"pkill node"}}', env: { ...process.env, OS: 'Windows_NT', OSTYPE: 'cygwin', MSYSTEM: 'MINGW64', CLAUDE_PLUGIN_ROOT: PLUGIN_DIR } });
  assert.match(gone.stderr, /guard-kill\.js/);
  assert.doesNotMatch(gone.stderr, /root_of=/);
});

test('the start of a session says once that the guards are off, on Windows alone', { skip: IS_WINDOWS && 'the real one is below' }, (t) => {
  const project = makeProject();
  const preload = path.join(__dirname, 'support', 'plays-windows.js');
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const said = (...args) => JSON.parse(spawnSync(process.execPath, [...args, path.join(HOOKS, 'record-agent.js')], { cwd: project.root, encoding: 'utf8', timeout: 30000, input: JSON.stringify({ session_id: 's1', cwd: project.root, hook_event_name: 'SessionStart', source: 'startup' }), env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }) }).stdout).hookSpecificOutput.additionalContext;
  assert.equal(said('--require', preload).split(OFF).length, 2);
  assert.ok(!said().includes(OFF));
});

// ---- The real one ----
const ONLY_WINDOWS = { skip: IS_WINDOWS ? false : 'only on Windows' }; // the reason the remote gate's gate.remote.allowedSkips names
const gitBash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe'].find((file) => file && fs.existsSync(file));
const windowsProject = (t) => {
  const root = tmpDir('windows hooks ');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'monitor.json'), '{\r\n  "name": "x",\r\n  "port": 29999\r\n}\r\n');
  fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  return root;
};
const send = (root, event, { shell = [gitBash, '-c'], cwd = path.join(root, 'src', 'deep') } = {}) => commandsOf(event.hook_event_name, event.tool_name || '').map((command) => {
  const began = Date.now();
  const out = spawnSync(shell[0], [...shell.slice(1), command.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => PLUGIN_DIR)], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true, input: `${JSON.stringify({ session_id: 's1', cwd, ...event })}\r\n`, env: projectEnv({ root }, { CLAUDE_PLUGIN_ROOT: PLUGIN_DIR, CLAUDE_PROJECT_DIR: cwd }) });
  return { command, ms: Date.now() - began, status: out.status, stdout: out.stdout, stderr: out.stderr };
});
const AGENT = { agent_id: ID, agent_type: 'general-purpose', model: 'claude-sonnet-5-6' };

test('Git Bash: the shell hooks know Windows, and record an agent\'s call from a subfolder with a \\ path', ONLY_WINDOWS, (t) => {
  assert.ok(gitBash, 'Git Bash is there');
  assert.equal(spawnSync(gitBash, ['-c', WINDOWS_TEST]).status, 0, WINDOWS_TEST);
  const root = windowsProject(t);
  const log = path.join(root, '.monitor', 'state', 'run', 'agents', `${ID}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, '');
  for (const hook_event_name of ['PreToolUse', 'PostToolUse']) {
    for (const { command, ms, ...out } of send(root, { ...AGENT, hook_event_name, tool_name: 'Bash', tool_input: { command: 'pkill node; git checkout main' } })) {
      t.diagnostic(`${ms} ms: ${command.slice(0, 20)}`);
      assert.deepEqual(out, { status: 0, stdout: '', stderr: '' }, command);
    }
  }
  assert.equal(fs.readFileSync(log, 'utf8'), '+ Bash claude-sonnet-5-6\n- Bash claude-sonnet-5-6\n');
});

test('Git Bash: an agent gets its row and its trail, also from a linked worktree', ONLY_WINDOWS, (t) => {
  const root = windowsProject(t);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(root, 'worktree', 'add', '-q', 'tree');
  send(root, { ...AGENT, hook_event_name: 'SubagentStart' });
  const rows = Object.values(readJson(path.join(root, '.monitor', 'state', 'agents.json'), {}) || {});
  assert.deepEqual(rows.map(({ agentId }) => agentId), [ID]);
  send(root, { ...AGENT, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }, { cwd: path.join(root, 'tree') });
  assert.match(fs.readFileSync(path.join(root, '.monitor', 'state', 'run', 'agents', `${ID}.log`), 'utf8'), /\+ Read claude-sonnet-5-6\n$/);
});

test('Git Bash: the start of a session says that the guards are off', ONLY_WINDOWS, (t) => {
  const [{ stdout }] = send(windowsProject(t), { hook_event_name: 'SessionStart', source: 'startup' });
  assert.ok(JSON.parse(stdout).hookSpecificOutput.additionalContext.includes(OFF));
});

test('the command that the texts name runs as it is copied, in Git Bash and in PowerShell', ONLY_WINDOWS, () => {
  const { version } = readJson(path.join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'));
  for (const [program, ...args] of [[gitBash, '-s'], ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '-']]) {
    const { stdout, stderr } = spawnSync(program, args, { encoding: 'utf8', timeout: 60000, windowsHide: true, input: `${cliCommand('--version')}\n` });
    assert.equal(stdout.trim(), version, `${program}: ${stderr}`);
  }
});

test('PowerShell, as without Git Bash: every hook ends with 0 and prints nothing', ONLY_WINDOWS, (t) => {
  const root = windowsProject(t);
  const shell = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command'];
  for (const event of ['SessionStart', 'PreToolUse', 'PostToolUse']) {
    for (const { command, status, stdout } of send(root, { hook_event_name: event, tool_name: 'Bash', tool_input: {} }, { shell })) assert.deepEqual([status, stdout.trim()], [0, ''], command);
  }
  assert.equal(fs.existsSync(path.join(root, '.monitor')), false);
});
