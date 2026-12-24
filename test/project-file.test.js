// Files of a repository that are no plain files (lib/project-file.js): a named pipe where a hook, a command or the server reads a file
// must not stop it. Every script here runs in a process of its own with a time limit: one that waits on the pipe is ended and fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CLI_FILE, MONITOR_DIR, PLUGIN_DIR, aloneDir, git, makeProject, makeStartedProject, projectEnv, quietPort, readJson, startScript, tmpDir, waitFor } = require('./helpers');

const HOUR = 3600 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const under = (root, name) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); return file; };
const pipe = (root, name) => { const file = under(root, name); fs.rmSync(file, { force: true }); assert.equal(spawnSync('mkfifo', [file]).status, 0); };
const write = (root, name, text) => fs.writeFileSync(under(root, name), text);
const task = (id, status, more = '') => `---\nid: ${id}\ntitle: Sample\nstatus: ${status}\ncreated_date: '${ago(40 * HOUR)}'\nupdated_date: '${ago(20 * HOUR)}'\nlabels: []\ndependencies: []\n---\n\n${more}\n`;
const run = (project, file, args = [], { env = {}, cwd = project.root, input = '' } = {}) => {
  const result = spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', input, timeout: 15000, killSignal: 'SIGKILL', env: projectEnv(project, env) });
  assert.equal(result.signal, null, `${path.basename(file)} ${args.join(' ')} waited on a pipe`);
  return result;
};
const script = (name) => path.join(MONITOR_DIR, name);
const inNode = (project, code, cwd) => { const result = run(project, '-e', [code], cwd && { cwd }); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
const lib = (name) => JSON.stringify(path.join(MONITOR_DIR, 'lib', name));
const guard = (project, event) => run(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { env: { CLAUDE_PROJECT_DIR: project.root }, input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }) });
const pipeTest = (name, body) => test(name, { skip: process.platform === 'win32' && 'no named pipes here' }, body);

for (const [where, name] of Object.entries({ 'the tasks': 'backlog/tasks/task-9 - Pipe.md', 'the decisions': 'backlog/decisions/pipe.md', "a worktree's tasks": 'worktrees/other/backlog/tasks/task-12 - Pipe.md' })) {
  pipeTest(`a pipe among ${where}: the hook at a prompt still gives its reminder`, () => {
    const project = makeStartedProject({ withGit: true });
    git(project.root, 'worktree', 'add', '-q', 'worktrees/other', '-b', 'other');
    write(project.root, 'backlog/tasks/task-12 - Sample.md', task('TASK-12', 'In Progress'));
    fs.mkdirSync(path.join(project.stateDir, 'run'), { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'run', 'button-watcher.json'), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
    pipe(project.root, name);
    const result = guard(project, { hook_event_name: 'UserPromptSubmit', prompt: 'go on' });
    assert.deepEqual([result.status, result.stderr], [0, '']);
    assert.match(result.stdout, /TASK-12 is \\"In Progress\\"/);
  });
}

pipeTest('a pipe among the decisions: the hook at the end of a turn still ends', () => {
  const project = makeStartedProject();
  pipe(project.root, 'backlog/decisions/pipe.md');
  const result = guard(project, { hook_event_name: 'Stop', last_assistant_message: 'Which of the two colours do you want, blue or green?' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"block"/, 'it read the turn and the cards');
});

pipeTest('survey lists the other tasks when one is a pipe', () => {
  const project = makeProject({ withGit: true });
  write(project.root, 'backlog/tasks/task-1 - Sample.md', task('TASK-1', 'To Do', 'TODO.md: Buy milk'));
  write(project.root, 'TODO.md', '- [ ] Buy milk\n');
  pipe(project.root, 'backlog/tasks/task-2 - Pipe.md');
  const result = run(project, script('survey.js'), ['--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).plans.list[0].points[0].recordedIn, ['TASK-1']);
});

pipeTest('init finishes with a pipe as a task, as launch.json, and as the config of the project beside it', () => {
  const root = aloneDir('agentdesk-pipes-');
  git(root, 'init', '-q', '-b', 'main', '.');
  const project = { root };
  for (const name of ['backlog/tasks/task-1 - Pipe.md', '.claude/launch.json', '../beside/.claude/monitor.json']) pipe(root, name);
  const result = run(project, CLI_FILE, ['init', '--name', 'trial', '--port', String(quietPort())]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /launch\.json could not be read \(ENOTFILE\)/);
});

pipeTest('a monitor.json that is a pipe is refused in one clear line, by a command and by a hook; one that is a link works', () => {
  const project = makeStartedProject();
  const elsewhere = path.join(tmpDir('elsewhere-'), 'monitor.json');
  fs.renameSync(project.configFile, elsewhere);
  fs.symlinkSync(elsewhere, project.configFile);
  const config = `console.log(JSON.stringify(require(${lib('config.js')}).loadConfig({ env: {} }).name))`;
  assert.equal(inNode(project, config), 'temp');
  pipe(project.root, '.claude/monitor.json');
  const command = run(project, CLI_FILE, ['status']);
  assert.equal(command.status, 2);
  assert.match(command.stderr, /cannot read monitor config .*monitor\.json': it is not a plain file/);
  assert.doesNotMatch(command.stderr, /\n\s+at /);
  const hook = guard(project, { hook_event_name: 'UserPromptSubmit', prompt: 'go on' });
  assert.equal(hook.status, 0);
  assert.match(hook.stdout + hook.stderr, /it is not a plain file/, 'not taken for a project without a monitor');
});

pipeTest('a .git that is a pipe: the config above it is still found, and a linked worktree still leads to its main folder', () => {
  const project = makeProject({ withGit: true });
  pipe(project.root, 'inner/.git');
  git(project.root, 'worktree', 'add', '-q', '../' + path.basename(project.root) + '-wt', '-b', 'wt');
  const from = (cwd) => { const result = run(project, '-e', [`console.log(require(${lib('config.js')}).findConfigFile(process.cwd()))`], { cwd }); return result.stdout.trim(); };
  assert.equal(from(path.join(project.root, 'inner')), project.configFile);
  assert.equal(from(`${project.root}-wt`), project.configFile);
  fs.rmSync(`${project.root}-wt`, { recursive: true, force: true });
});

pipeTest('the server still sees the other worktrees when one has a pipe as its .git', async (t) => {
  const project = makeProject({ withGit: true, config: { net: false } });
  for (const name of ['broken', 'whole']) git(project.root, 'worktree', 'add', '-q', `worktrees/${name}`, '-b', name);
  write(project.root, 'worktrees/whole/new.txt', 'x');
  pipe(project.root, 'worktrees/broken/.git');
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; });
  const { port } = readJson(project.configFile);
  await waitFor(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(2000) })).json()).workers.some((row) => row.name === 'whole' && row.changed === 1); } catch { return false; } }, { what: 'the row of the whole worktree', timeoutMs: 10000 });
});

pipeTest('a gate runs with a pipe as package.json; a pipe and a test file over 1 MB in the test folder only lose their names', () => {
  const suite = 'echo "✖ breaks (2.0ms)"; echo "✖ in the big file (2.0ms)"; exec sleep "$1"\n'; // node itself would wait on that package.json
  const project = makeProject({ withGit: true, config: { net: false, gate: { testDir: 'test', lanes: { full: { command: 'sh suite.sh 0' } } } }, files: { 'suite.sh': suite, 'test/t.test.js': "test('breaks', () => {});\n", 'test/big.test.js': `test('in the big file', () => {});\n${'/'.repeat(1024 * 1024)}` } });
  pipe(project.root, 'package.json');
  pipe(project.root, 'test/pipe.test.js');
  const env = { VERIFY_NO_PREFLIGHT: '1', NODE_OPTIONS: '' }; // with the --require of helpers.js node itself reads that package.json too
  const passed = run(project, script('verify.js'), ['MAIN'], { env });
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
  assert.match(passed.stdout, /^GATE-FAIL full t\.test\.js:1 "breaks"$/m);
  assert.match(passed.stdout, /^GATE-FAIL full unknown:0 "in the big file"$/m);
  assert.equal(readJson(path.join(project.stateDir, 'checks.json')).MAIN.result, 'passed');
  // the page's view of a gate reads the same folder
  const failures = inNode(project, `process.env.AGENTDESK_CONFIG = ${JSON.stringify(project.configFile)}; console.log(JSON.stringify(require(${lib('gate-live.js')}).snapshot().recent[0].failures))`, MONITOR_DIR);
  assert.deepEqual(failures.map((failure) => [failure.name, Boolean(failure.label)]), [['breaks', true], ['in the big file', false]]);
});

pipeTest('the node_modules check of a gate, the names of the tests and the price file: a pipe reads as no file', () => {
  const project = makeProject({ config: { gate: { testNames: 'names.json' } } });
  for (const name of ['names.json', 'prices.json', 'package.json']) pipe(project.root, name);
  const root = JSON.stringify(project.root);
  assert.deepEqual(inNode(project, `const root = ${root}; process.env.AGENTDESK_CONFIG = root + '/.claude/monitor.json'; console.log(JSON.stringify([require(${lib('gate-preflight.js')}).ensureNodeModules({ target: root, mainRepo: root }), require(${lib('test-names.js')}).NAMES, require(${lib('usage.js')}).readPrices(root + '/prices.json')]))`, MONITOR_DIR), [{ ok: true, line: '' }, {}, null]);
});

pipeTest('a pipe in the place of a file that follows an agent or of a kept question stops nothing', () => {
  const project = makeStartedProject();
  const agent = { agent_id: 'a1111111aa', agent_type: 'general-purpose' };
  const at = new Date().toISOString();
  write(project.stateDir, 'agents.json', JSON.stringify({ x: { id: 'x', agentId: agent.agent_id, status: 'working', recordedBy: 'hook', session: 's1', startedAt: at, updatedAt: at } }));
  for (const name of ['run/agents/a1111111aa.log', 'run/asked/s1.json', 'run/claude-code.json']) pipe(project.stateDir, name);
  assert.equal(inNode(project, `const { readBeat } = require(${lib('agent-beat')}); try { readBeat(${JSON.stringify(project.stateDir)}, 'a1111111aa'); } catch (e) { console.log(JSON.stringify(e.code)); }`), 'ENOTFILE', 'the sweep notes it and goes on');
  assert.equal(inNode(project, `const { readClaudeCode } = require(${lib('claude-code')}); console.log(JSON.stringify(readClaudeCode(${JSON.stringify(project.stateDir)})))`), null);
  assert.deepEqual(guard(project, { hook_event_name: 'Stop', last_assistant_message: 'Done.', background_tasks: [] }).status, 0);
  const sign = spawnSync('sh', [path.join(PLUGIN_DIR, 'hooks', 'on-agent-tool.sh'), 'start'], { cwd: project.root, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root, CLAUDE_PLUGIN_ROOT: PLUGIN_DIR }), input: JSON.stringify({ session_id: 's1', ...agent, tool_name: 'Read', tool_input: {} }) });
  assert.deepEqual([sign.signal, sign.status, sign.stderr], [null, 0, '']);
});
