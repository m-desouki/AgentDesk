// Which launch an agent row comes from, and which tasks it stands for: a refused launch never names a later agent, a subagent's own
// helper sits under its parent's task only while the parent works, and one agent can be on two tasks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { PLUGIN_DIR, makeProject, runScript, startScript, waitFor, readJson, cpuMs, projectEnv, freshPort } = require('./helpers');
const { alsoTasksIn, tasksOf, namesTask, liveView } = require('../plugin/monitor/lib/agent-tasks');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const TYPE = 'general-purpose';
const MIN = 60 * 1000;
const fire = (project, event) => {
  const result = runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } });
  assert.equal(result.status, 0);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.updatedInput : null;
};
const launch = (project, id, description, extra = {}) => fire(project, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'Do it.', subagent_type: TYPE, model: 'sonnet' }, ...extra });
const start = (project, agentId, extra = {}) => fire(project, { hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: TYPE, ...extra });
const answered = (project, id, agentId, status = 'async_launched', extra = {}) => fire(project, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: id, tool_response: { agentId, status }, ...extra });
const launchesOf = (project) => readJson(path.join(project.stateDir, 'hook-launches.json'));
const agentsOf = (project) => readJson(path.join(project.stateDir, 'agents.json'));
const rowOf = (project, agentId) => Object.values(agentsOf(project)).find((row) => row.agentId === agentId);
const age = (project, id, ms) => {
  const launches = launchesOf(project);
  launches[id].at = new Date(Date.now() - ms).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'hook-launches.json'), JSON.stringify(launches));
};
const logOf = (project) => { try { return fs.readFileSync(path.join(project.stateDir, 'logs', 'hooks.log'), 'utf8'); } catch { return ''; } };

test('a launch refused earlier never gives its name or task to a later agent, and is removed after two hours', () => {
  const project = makeProject();
  launch(project, 'tool-refused', 'TASK-1 check the page'); // refused: no other event comes
  age(project, 'tool-refused', 30 * MIN);
  launch(project, 'tool-new', 'record existing work');
  start(project, 'agent-new00001');
  const row = rowOf(project, 'agent-new00001');
  assert.deepEqual([row.task, row.note, row.rowKey], ['', 'record existing work', launchesOf(project)['tool-new'].rowKey]);
  age(project, 'tool-refused', 121 * MIN);
  launch(project, 'tool-next', 'TASK-3 next');
  assert.deepEqual(Object.keys(launchesOf(project)), ['tool-new', 'tool-next']);
  assert.equal(logOf(project), '');
});

test('a launch refused a minute ago: the row carries no task of another, and settles with the agent\'s first progress report', () => {
  const project = makeProject();
  launch(project, 'tool-refused', 'TASK-1 check the page');
  launch(project, 'tool-new', '[review] TASK-2 read it, and TASK-3 list the gaps');
  start(project, 'agent-new00001');
  let row = rowOf(project, 'agent-new00001');
  assert.deepEqual([row.task, row.note, row.rowKey, row.model], ['', TYPE, undefined, 'sonnet'], 'only what both launches agree on');
  // the hook sees the report's command before it runs, so the command finds its row
  const command = ['--row', launchesOf(project)['tool-new'].rowKey, '--progress', '40'];
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'agent-new00001', agent_type: TYPE, tool_input: { command: `agentdesk agent ${command.join(' ')}` } };
  assert.equal(runScript(project, HOOK, ['seen'], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root } }).status, 0);
  const said = runScript(project, 'agent.js', command);
  assert.equal(said.status, 0, said.stderr);
  row = rowOf(project, 'agent-new00001');
  assert.deepEqual([row.role, row.task, row.alsoTasks, row.progress], ['reviewer', 'TASK-2', ['TASK-3'], 40]);
  // the call's own answer still closes it, and uses the launch up
  answered(project, 'tool-new', 'agent-new00001', 'completed');
  assert.equal(rowOf(project, 'agent-new00001').status, 'done');
  assert.deepEqual(Object.keys(launchesOf(project)), ['tool-refused']);
});

test('a launch that expired while its call waited for approval is made again from the answer; one that ended with no start is dropped', () => {
  const project = makeProject();
  const input = { description: 'TASK-4 build it', prompt: 'Do it.\n\nAgentDesk row key: r-0a1b2c3d (x)', subagent_type: TYPE };
  start(project, 'agent-late0001');
  fire(project, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tool-late', tool_input: input, tool_response: { agentId: 'agent-late0001', status: 'async_launched' } });
  assert.deepEqual([rowOf(project, 'agent-late0001').task, rowOf(project, 'agent-late0001').rowKey], ['TASK-4', 'r-0a1b2c3d']);
  launch(project, 'tool-quiet', 'read a page');
  answered(project, 'tool-quiet', 'agent-quiet001', 'completed');
  assert.deepEqual(launchesOf(project), {});
});

test('a subagent\'s own helper is recorded under its parent\'s task and marked; one that names another task stands on its own', () => {
  const project = makeProject();
  const by = { agent_id: 'agent-parent01', agent_type: TYPE };
  launch(project, 'tool-parent', 'TASK-5 build');
  start(project, 'agent-parent01');
  answered(project, 'tool-parent', 'agent-parent01');
  const cases = [['tool-c1', 'agent-child001', 'read the old code', 'TASK-5', 'TASK-5'], ['tool-c2', 'agent-child002', 'TASK-5 [review] second look', 'TASK-5', 'TASK-5'], ['tool-c3', 'agent-child003', 'TASK-6 build', 'TASK-6', undefined]];
  for (const [tool, agentId, description, task, sideOf] of cases) {
    launch(project, tool, description, by);
    start(project, agentId);
    for (const step of ['start', 'answer']) {
      const row = rowOf(project, agentId);
      assert.deepEqual([row.task, row.sideOf, row.parentAgentId], [task, sideOf, 'agent-parent01'], `${description} (${step})`);
      if (step === 'start') answered(project, tool, agentId, 'async_launched', by);
    }
  }
  assert.equal(rowOf(project, 'agent-parent01').parentAgentId, undefined);
  // progress by task goes to the parent, not to its newer helper
  assert.match(runScript(project, 'agent.js', ['--task', 'TASK-5', '--progress', '10']).stdout, /^exec-task-5-agentp/);
});

test('a description binds a further task only when it is clearly work', () => {
  const cases = {
    'TASK-1 and TASK-2 search': 'TASK-2', 'TASK-1, TASK-2: small faults': 'TASK-2', 'Review TASK-1 and TASK-2 code': 'TASK-2', 'TASK-1, TASK-2, and TASK-3 merge': 'TASK-2 TASK-3',
    'TASK-64 [~50m] tasks without git, and TASK-65 bind a session to a monitor': 'TASK-65', 'TASK-1 one page, plus TASK-2 models': 'TASK-2',
    'دمج TASK-1 وTASK-2 وTASK-3 والنشر': 'TASK-2 TASK-3',
    // the form the coordinator skill teaches: every id first, the tags among or after them; one in brackets later on is a reference
    'TASK-1, TASK-2 [~30m] verdict by task, and the wrong token line': 'TASK-2', 'TASK-1 [~30m], TASK-2 and TASK-3 [exec] three faults': 'TASK-2 TASK-3',
    'TASK-1 [~30m] verdict by task, and the wrong token line (TASK-2)': '',
    'TASK-5 review the fix from TASK-3': '', 'TASK-1 build, after TASK-2 and TASK-3': '', 'fix what is left after TASK-1 and TASK-2': '', 'TASK-1 tabs + avatar fix (TASK-2)': '',
    'TASK-1 and TASK-2 are done': '', 'TASK-1 fix the lock, and TASK-3 is blocked': '', 'TASK-5 depends on TASK-2, and TASK-3 too': '', 'TASK-1 to TASK-4 merge': '',
    'TASK-5 compare docs, rules, and TASK-3 notes': '', 'TASK-1 update + TASK-2 nits': '', 'TASK-1 again TASK-1': '', 'مراجعة TASK-1 بعد TASK-2': '',
  };
  for (const [description, also] of Object.entries(cases)) assert.equal(alsoTasksIn(description).join(' '), also, description);
  assert.ok(cpuMs(() => { alsoTasksIn(`TASK-1 ${' '.repeat(100000)}, and TASK-2 x`); alsoTasksIn('TASK-1, '.repeat(20000)); }) < 500);
});

test('liveView: a helper leaves the task when its parent ends; an agent whose main task is done stands under the open one', () => {
  const rows = (parentStatus) => ({ p: { agentId: 'p', status: parentStatus, task: 'TASK-1' }, c: { agentId: 'c', status: 'working', task: 'TASK-1', sideOf: 'TASK-1', parentAgentId: 'p' }, g: { agentId: 'g', status: 'working', task: 'TASK-1', sideOf: 'TASK-1', parentAgentId: 'c' } });
  assert.deepEqual(Object.values(liveView(rows('working'))).map((r) => r.task), ['TASK-1', 'TASK-1', 'TASK-1']);
  assert.deepEqual(Object.values(liveView(rows('done'))).map((r) => r.task), ['TASK-1', '', '']);
  const two = { a: { status: 'working', task: 'TASK-1', alsoTasks: ['TASK-2'] } };
  assert.deepEqual(tasksOf(liveView(two, { isDone: (id) => id === 'TASK-1' }).a), ['TASK-2', 'TASK-1']);
  assert.equal(liveView(two).a, two.a);
});

const callTool = async (project, args) => {
  const child = require('child_process').spawn(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { MONITOR_CONFIG: project.configFile, CLAUDE_PROJECT_DIR: project.root }) });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_agent', arguments: args } })}\n`);
  await waitFor(() => out.includes('\n'), { what: 'the tool to answer' });
  child.kill();
  return JSON.parse(out).result;
};

test('a running agent is given another task: agent.js --add-task and monitor_agent addTask; a finished row and a bad id are refused', async () => {
  const project = makeProject();
  launch(project, 'tool-1', 'TASK-1 build');
  start(project, 'agent-more0001');
  assert.match(runScript(project, 'agent.js', ['--task', 'TASK-1', '--add-task', 'task-2']).stdout, /works on TASK-1, TASK-2/);
  assert.ok(!(await callTool(project, { agentId: 'agent-more0001', addTask: 'TASK-3' })).isError);
  assert.ok((await callTool(project, { agentId: 'agent-more0001' })).isError, 'role and status, or addTask');
  answered(project, 'tool-1', 'agent-more0001');
  assert.deepEqual(rowOf(project, 'agent-more0001').alsoTasks, ['TASK-2', 'TASK-3'], 'kept when the call answers');
  assert.match(runScript(project, 'agent.js', ['--task', 'TASK-3', '--progress', '5']).stdout, /progress 5/);
  assert.equal(runScript(project, 'agent.js', ['--task', 'TASK-1', '--add-task', 'nothing']).status, 2);
  fire(project, { hook_event_name: 'SubagentStop', agent_id: 'agent-more0001', agent_type: TYPE });
  assert.equal(runScript(project, 'agent.js', ['--agent', 'agent-more0001', '--add-task', 'TASK-4']).status, 1);
});

const taskFile = (n, status) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`;
const row = (id, role, task, extra = {}) => {
  const at = new Date(Date.now() - 2 * MIN).toISOString();
  return { id, agentId: id, role, status: 'working', task, note: id, model: 'sonnet', startedAt: new Date(Date.now() - 20 * MIN).toISOString(), updatedAt: at, lastActivity: at, ...extra };
};
const boardOf = async (t, statuses, rows, prepare = () => {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: Object.fromEntries(Object.entries(statuses).map(([n, status]) => [`backlog/tasks/task-${n} - Work-${n}.md`, taskFile(n, status)])) });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(rows.map((r) => [r.id, r]))));
  prepare(project);
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const get = async (route) => (await fetch(`http://127.0.0.1:${port}${route}`)).json();
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await get('/api/state');
  const plan = await get('/api/schedule');
  return { state, rows: state.pipeline.rows.map((r) => r.id), remaining: state.remaining.rows.map((r) => r.id), ready: [...plan.ready, ...plan.waiting, ...plan.idle].map((r) => r.item) };
};

test('one agent on two tasks: one row in Live operations, and neither task is left over, ready or stalled', async (t) => {
  const statuses = { 1: 'In Progress', 2: 'In Progress', 3: 'To Do', 4: 'In Progress' };
  const board = await boardOf(t, statuses, [row('exec-a', 'executor', 'TASK-1', { alsoTasks: ['TASK-2', 'TASK-3'] })]);
  assert.deepEqual(board.rows, ['TASK-1']);
  assert.deepEqual(board.state.pipeline.rows[0].agent.alsoTasks, ['TASK-2', 'TASK-3']);
  assert.deepEqual(board.state.workers.map((w) => [w.taskId, w.alsoTasks]), [['TASK-1', ['TASK-2', 'TASK-3']]]);
  assert.deepEqual(board.remaining, ['TASK-4']);
  assert.deepEqual(board.ready.filter((id) => id !== 'TASK-4'), []);
});

// TASK-659: a build started past the credit with [sub: kind: what] carries the reason to the page, on its task row and in the workers
test('an agent started past the credit with [sub: kind: what] brings its reason to the page', async (t) => {
  const board = await boardOf(t, { 1: 'In Progress', 2: 'In Progress' }, [row('exec-a', 'executor', 'TASK-1', { creditReason: 'browser: mockup pictures of the box' }), row('exec-b', 'executor', 'TASK-2')]);
  const agentOf = (id) => board.state.pipeline.rows.find((r) => r.id === id).agent;
  assert.equal(agentOf('TASK-1').creditReason, 'browser: mockup pictures of the box');
  assert.equal(agentOf('TASK-2').creditReason, undefined);
  assert.deepEqual(board.state.workers.map((w) => [w.taskId, w.creditReason]).sort(), [['TASK-1', 'browser: mockup pictures of the box'], ['TASK-2', undefined]]);
});

test('the main task is closed first: the agent goes on under the other one and is not shown as finished', async (t) => {
  const board = await boardOf(t, { 1: 'Done', 2: 'In Progress' }, [row('exec-a', 'executor', 'TASK-1', { alsoTasks: ['TASK-2'] })]);
  const second = board.state.pipeline.rows.find((r) => r.id === 'TASK-2');
  assert.deepEqual([second.state, second.agent.id], ['run', 'exec-a']);
  assert.deepEqual(board.state.workers.map((w) => [w.taskId, w.active]), [['TASK-2', true]]);
});

test('a helper of a working agent rides on the parent\'s row without moving its stage; once the parent ended the task has nobody', async (t) => {
  const helper = row('review-h', 'reviewer', 'TASK-1', { sideOf: 'TASK-1', parentAgentId: 'exec-a' });
  const live = await boardOf(t, { 1: 'In Progress' }, [row('exec-a', 'executor', 'TASK-1'), helper]);
  const own = live.state.pipeline.rows[0];
  assert.deepEqual([own.step, own.agent.id, own.also.map((a) => [a.id, a.sideOf])], [0, 'exec-a', [['review-h', 'TASK-1']]]);
  const at = new Date(Date.now() - 30 * 60 * MIN).toISOString();
  const left = await boardOf(t, { 1: 'In Progress' }, [row('exec-a', 'executor', 'TASK-1', { status: 'stopped', updatedAt: at, startedAt: at, lastActivity: at, endedAt: at }), helper]);
  assert.deepEqual(left.rows, []);
  assert.deepEqual(left.remaining, ['TASK-1'], 'nobody works on it');
  assert.deepEqual(left.state.pipeline.loose.map((a) => a.id), ['review-h'], 'the helper itself still shows, as side work');
});

test('an agent\'s name holds a task by its whole number, and an id that is not one is in no name', () => {
  const held = [['exec-task-1-page', 'TASK-1'], ['exec-task-1.2-page', 'TASK-1.2'], ['review-TASK2', 'TASK-2'], ['exec-task-1.', 'TASK-1'], ['task-3-and-task-1.2.3', 'TASK-1.2.3'], ['subtask-4', 'TASK-4']];
  for (const [name, id] of held) assert.equal(namesTask(name, id), true, `${name} ${id}`);
  const other = [['exec-task-1.2-page', 'TASK-1'], ['exec-task-12', 'TASK-1'], ['exec-task-1', 'TASK-1.2'], ['exec-task-1.2.3', 'TASK-1.2'], ['exec-task-1x2', 'TASK-1.2'], ['exec-task-01', 'TASK-1'], ['page', 'TASK-1']];
  for (const [name, id] of other) assert.equal(namesTask(name, id), false, `${name} ${id}`);
  for (const id of ['TASK-1\\', 'TASK-1\\d', 'TASK-.*', 'TASK-(1+)+', 'TASK-1|x', 'X-1', 'TASK', '', undefined]) assert.equal(namesTask('exec-task-1-page', id), false, String(id));
});

// Every wait has a limit and the server is killed, not asked: a server that hangs fails this test, it does not hold it up.
test('a task file in a linked worktree with a made-up id: the board still answers, and a real id still ties a worktree to its agent', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-1 - Work-1.md': taskFile(1, 'To Do') } });
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' });
  const madeUp = `X-${'('.repeat(8)}[^!]+${')+'.repeat(8)}!`;
  for (const [branch, id] of [['layout', madeUp], ['search', 'TASK-5']]) {
    const dir = path.join(project.root, 'worktrees', branch);
    git(project.root, 'worktree', 'add', '-q', '-b', branch, dir);
    fs.writeFileSync(path.join(dir, 'backlog', 'tasks', `${branch}.md`), taskFile(5, 'In Progress').replace('id: TASK-5', () => `id: ${id}`));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'Work');
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  const name = 'exec-task-5-search-page';
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ [name]: row(name, 'executor', '') }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; });
  const board = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(3000) })).json(); } catch { return {}; } };
  const workers = await waitFor(async () => {
    const list = (await board()).workers || [];
    return list.some((w) => w.name === 'layout') && list.some((w) => (w.worktrees || []).includes('search')) && list;
  }, { what: 'both worktrees on the board', timeoutMs: 20000 });
  assert.deepEqual(workers.map((w) => [w.name, w.worktrees || []]).sort(), [[name, ['search']], ['layout', []]]);
});

test('a run whose row moved to the day archive still means the task was begun', async (t) => {
  const old = new Date(Date.now() - 10 * 24 * 60 * MIN).toISOString();
  const archived = { 'exec-old': { id: 'exec-old', role: 'executor', status: 'done', task: 'TASK-1', startedAt: old, updatedAt: old } };
  const board = await boardOf(t, { 1: 'To Do', 2: 'To Do' }, [], (project) => {
    fs.mkdirSync(path.join(project.stateDir, 'archive'), { recursive: true });
    fs.writeFileSync(path.join(project.stateDir, 'archive', 'agents-before-20260101.json'), JSON.stringify(archived));
  });
  assert.deepEqual(board.state.remaining.rows.map((r) => [r.id, r.group, r.begun === true]), [['TASK-2', 'notStarted', false], ['TASK-1', 'stalled', true]]);
});
