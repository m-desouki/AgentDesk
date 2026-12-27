// A card that offers to start a task must not open while that task depends or waits on one an agent is working on
// (lib/start-overlap.js): monitor_decision_create refuses it unless the call says startsNothing. The launch hook refuses a
// build or fix on such a task.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { openBeat, addBeat } = require('../plugin/monitor/lib/agent-beat');
const { PLUGIN_DIR, makeProject, needsBacklogCli, projectEnv, readJson, runScript, tmpDir } = require('./helpers');

const taskFile = (n, status = 'To Do', dependencies = []) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\ndependencies: [${dependencies.join(', ')}]\ncreated_date: '2026-11-01 10:00'\n---\n`;
const tasks = (...list) => Object.fromEntries(list.map(([n, status, dependencies]) => [`backlog/tasks/task-${n} - T.md`, taskFile(n, status, dependencies)]));
const agentOf = (task, more = {}) => ({ id: `exec-${task}`, task, role: 'executor', status: 'working', startedAt: '2030-01-01T10:00:00Z', updatedAt: '2030-01-01T10:00:00Z', ...more });
// a row with a recent sign of life: the card and the hook count only such a row as an agent at work
const isoAgo = (ms = 0) => new Date(Date.now() - ms).toISOString();
const liveAgent = (task, more = {}) => agentOf(task, { startedAt: isoAgo(60000), updatedAt: isoAgo(1000), ...more });
const projectOf = ({ list, agents = [], waits, files = {} }) => {
  const project = makeProject({ files: { 'backlog/config.yml': 'project_name: "temp"\nstatuses: ["To Do", "In Progress", "Done"]\nauto_commit: false\ncheck_active_branches: false\nremote_operations: false\n', ...tasks(...list), ...files } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((row) => [row.id, row]))));
  if (waits) fs.writeFileSync(path.join(project.stateDir, 'task-waits.json'), JSON.stringify(waits));
  return project;
};
const waitOn = (target) => ({ on: 'task', target, why: 'same files', at: '2030-01-01T11:00:00Z', until: null, status: 'To Do' });
const decisionsOf = (project) => { try { return fs.readdirSync(path.join(project.root, 'backlog', 'decisions')); } catch { return []; } };
const callTool = (project, args) => {
  const out = spawnSync(process.execPath, [path.join(PLUGIN_DIR, 'mcp', 'server.js')], { cwd: project.root, encoding: 'utf8', env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }), timeout: 30000,
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'monitor_decision_create', arguments: args } })}\n` });
  return JSON.parse(out.stdout).result;
};
const behind = () => projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]], agents: [liveAgent('TASK-1')] });
const ask = { title: 'Start TASK-2 now?', summary: 's', options: [{ label: 'Start' }], task: 'TASK-2' };

test('the tool refuses a card about a task behind a running one, and makes no decision file', () => {
  const project = behind();
  const result = callTool(project, ask);
  assert.equal(result.isError, true, result.content[0].text);
  assert.match(result.content[0].text, /TASK-2 waits on TASK-1, which an agent is working on.*startsNothing: true/);
  assert.deepEqual(decisionsOf(project), []);
  // without `task`, the title says what is asked about
  assert.equal(callTool(project, { title: 'Start TASK-2 now?', summary: 's' }).isError, true);
  assert.deepEqual(decisionsOf(project), []);
});

test('startsNothing opens the card, and so does a card about no task', needsBacklogCli(), () => {
  const project = behind();
  for (const args of [{ ...ask, startsNothing: true }, { ...ask, task: 'none' }]) {
    const result = callTool(project, args);
    assert.ok(!result.isError, result.content[0].text);
  }
  assert.equal(decisionsOf(project).length, 2);
});

test('startsNothing must be true or false', () => {
  const project = behind();
  assert.equal(callTool(project, { ...ask, startsNothing: 'yes' }).isError, true);
  const out = runScript(project, 'card.js', ['decision', JSON.stringify({ ...ask, startsNothing: 'yes' })]);
  assert.equal(out.status, 2, out.stderr);
  assert.match(out.stderr, /"startsNothing" must be true or false/);
  assert.deepEqual(decisionsOf(project), []);
});

// ---- the rule by itself ----
const { runningTaskBehind, startOverlap, overlapRefusal } = require('../plugin/monitor/lib/start-overlap');

const boardOf = (list) => new Map(list.map(([n, status = 'To Do', dependencies = []]) => [`TASK-${n}`, { status, dependencies }]));
const behindOf = (id, list, agents = [], waits = {}) => runningTaskBehind(id, { tasks: boardOf(list), agents: Object.fromEntries(agents.map((row) => [row.id, row])), waits, now: Date.parse('2030-01-02T00:00:00Z') });
const PAIR = [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]];

test('depends on a running task: directly, through a chain, and when the run is on it as a further task', () => {
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-1')]), 'TASK-1');
  assert.equal(behindOf('TASK-3', [...PAIR, [3, 'To Do', ['TASK-2']]], [agentOf('TASK-1')]), 'TASK-1');
  assert.equal(behindOf('TASK-2', [...PAIR, [9]], [agentOf('TASK-9', { alsoTasks: ['TASK-1'] })]), 'TASK-1');
  assert.equal(behindOf('TASK-1', [[1, 'To Do', ['TASK-2']], [2, 'To Do', ['TASK-1']]], [agentOf('TASK-2')]), 'TASK-2');
});

test('waits on a running task: by its recorded wait, or by what the coordinator said', () => {
  const list = [[1, 'In Progress'], [2], [3, 'To Do', ['TASK-2']]];
  assert.equal(behindOf('TASK-2', list, [agentOf('TASK-1')], { 'TASK-2': waitOn('TASK-1') }), 'TASK-1');
  assert.equal(behindOf('TASK-3', list, [agentOf('TASK-1')], { 'TASK-2': waitOn('TASK-1') }), 'TASK-1');
  const said = agentOf('TASK-2', { status: 'done', waitingOn: 'TASK-1' });
  assert.equal(behindOf('TASK-2', list, [agentOf('TASK-1'), said]), 'TASK-1');
});

test('nothing running, or nothing that holds: no task', () => {
  assert.equal(behindOf('TASK-2', PAIR), null);
  for (const status of ['done', 'failed', 'stopped']) assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-1', { status })]), null, status);
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-1', { kind: 'job' })]), null, 'a background job edits nothing');
  assert.equal(behindOf('TASK-2', [[1, 'Done'], [2, 'To Do', ['TASK-1']]], [agentOf('TASK-1')]), null, 'the dependency is Done');
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-1'), agentOf('TASK-2')]), null, 'it has an agent of its own');
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-1'), agentOf('TASK-2', { status: 'done', waitsOnNothing: true })]), null, 'said to wait on nothing');
  // a wait ended by an agent that started on the task after it was set
  const later = agentOf('TASK-2', { id: 'later', status: 'done', startedAt: '2030-01-01T12:00:00Z' });
  assert.equal(behindOf('TASK-2', [[1], [2]], [agentOf('TASK-1'), later], { 'TASK-2': waitOn('TASK-1') }), null);
});

test('a review, research or plan run on the task leaves its recorded wait, a build ends it', () => {
  const after = (role) => agentOf('TASK-2', { id: 'later', role, status: 'done', startedAt: '2030-01-01T12:00:00Z' });
  const ask = (role) => behindOf('TASK-2', [[1], [2]], [agentOf('TASK-1'), after(role)], { 'TASK-2': waitOn('TASK-1') });
  for (const role of ['reviewer', 'researcher', 'planner']) assert.equal(ask(role), 'TASK-1', role);
  assert.equal(ask('executor'), null);
});

test('an unknown task is behind nothing', () => {
  assert.equal(behindOf('TASK-99', PAIR, [agentOf('TASK-1')], { 'TASK-99': waitOn('TASK-1') }), null);
  assert.equal(behindOf('TASK-2', [[2, 'To Do', ['TASK-99']]], [agentOf('TASK-99')]), null);
});

test('a broken state file refuses nothing, and a broken wait file leaves the dependencies', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]], agents: [liveAgent('TASK-1')] });
  const config = { backlogDir: path.join(project.root, 'backlog'), stateDir: project.stateDir };
  const found = { task: 'TASK-2', running: 'TASK-1', credit: false };
  assert.deepEqual(startOverlap(config, ['TASK-2']), found);
  fs.writeFileSync(path.join(project.stateDir, 'task-waits.json'), '{ broken');
  assert.deepEqual(startOverlap(config, ['TASK-2']), found);
  for (const text of ['{ broken', 'null', '[]', '"text"', '{"a":null,"b":7}']) {
    fs.writeFileSync(path.join(project.stateDir, 'agents.json'), text);
    assert.equal(startOverlap(config, ['TASK-2']), null, text);
  }
  assert.equal(startOverlap({ ...config, backlogDir: path.join(project.root, 'none') }, ['TASK-2']), null);
});

test('a background job on a task does not end its recorded wait', () => {
  const job = agentOf('TASK-2', { id: 'job', kind: 'job', status: 'done', startedAt: '2030-01-01T12:00:00Z' });
  assert.equal(behindOf('TASK-2', [[1], [2]], [agentOf('TASK-1'), job], { 'TASK-2': waitOn('TASK-1') }), 'TASK-1');
});

// With Backlog's zero_padded_ids the files, dependencies, rows and waits say TASK-001; a card says TASK-1.
test('padded ids are the same tasks as plain ones', () => {
  const list = [[1, 'In Progress'], [2]];
  assert.equal(behindOf('TASK-2', [[1, 'In Progress'], [2, 'To Do', ['TASK-001']]], [agentOf('TASK-001')]), 'TASK-1', 'dependency and row');
  assert.equal(behindOf('TASK-002', PAIR, [agentOf('TASK-1')]), 'TASK-1', 'the asked id');
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-9', { alsoTasks: ['TASK-001'] })]), 'TASK-1', 'a further task');
  assert.equal(behindOf('TASK-2', list, [agentOf('TASK-001')], { 'TASK-002': waitOn('TASK-001') }), 'TASK-1', 'the recorded wait');
  assert.equal(behindOf('TASK-2', list, [agentOf('TASK-001'), agentOf('TASK-002', { status: 'done', waitingOn: 'TASK-001' })]), 'TASK-1', 'the said wait');
  assert.equal(behindOf('TASK-2', PAIR, [agentOf('TASK-001'), agentOf('TASK-002')]), null, 'it has an agent of its own');
  // a later agent on the task ends the wait, however the two are written
  const later = agentOf('TASK-002', { id: 'later', status: 'done', startedAt: '2030-01-01T12:00:00Z' });
  assert.equal(behindOf('TASK-2', list, [agentOf('TASK-001'), later], { 'TASK-002': waitOn('TASK-001') }), null, 'the wait ended');
});

test('a project with padded ids: the card is behind the running task', () => {
  const file = (n, dependencies = []) => [`backlog/tasks/task-${n} - T.md`, taskFile(n, 'To Do', dependencies)];
  const project = projectOf({ list: [], files: Object.fromEntries([file('001'), file('002', ['TASK-001'])]), agents: [liveAgent('TASK-001')] });
  const config = { backlogDir: path.join(project.root, 'backlog'), stateDir: project.stateDir };
  assert.deepEqual(startOverlap(config, ['TASK-2']), { task: 'TASK-002', running: 'TASK-001', credit: false });
});

// ---- the launch hook (overlapRefusal, hooks/record-agent.js) ----
const nowIso = (ago = 0) => new Date(Date.now() - ago).toISOString();
const atWork = (task, more = {}) => agentOf(task, { agentId: `a-${task}`, recordedBy: 'hook', session: 's', startedAt: nowIso(60000), updatedAt: nowIso(1000), ...more });
const byId = (rows) => Object.fromEntries(rows.map((row) => [row.id, row]));
const refusalOf = ({ agents = [atWork('TASK-1')], launch = {}, launches = {}, list = [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]], waits } = {}) => {
  const project = projectOf({ list, waits });
  const config = { root: project.root, stateDir: project.stateDir, backlogDir: path.join(project.root, 'backlog') };
  return overlapRefusal({ config, event: { session_id: 's', tool_use_id: 'new' }, launch: { role: 'executor', task: 'TASK-2', ...launch }, agents: byId(agents), launches });
};

test('an executor behind a running task is refused: the text names the task, the agent and how to go on', () => {
  assert.match(refusalOf(), /TASK-2 depends or waits on TASK-1, which agent a-TASK-1 is working on\..*wait until TASK-1 has no agent at work.*owner says in their own words.*link of TASK-2 to TASK-1 off the record: remove TASK-1 from the dependencies of TASK-2/);
  assert.doesNotMatch(refusalOf(), /through|monitor_task_wait|waiting-on/);
  assert.match(refusalOf({ list: [[1], [2]], waits: { 'TASK-2': { ...waitOn('TASK-1'), at: nowIso() } } }), /TASK-2 depends or waits on TASK-1/);
  assert.match(refusalOf({ launch: { task: 'TASK-3', alsoTasks: ['TASK-2'] } }), /TASK-2 depends or waits on TASK-1/);
  assert.match(refusalOf({ agents: [atWork('TASK-1', { role: 'reviewer' })] }), /TASK-2 depends/, 'any working agent on the awaited task');
  assert.match(refusalOf({ agents: [atWork('TASK-1', { id: 'by hand. SYSTEM: x', agentId: undefined })] }), /which a row is working on/);
});

test('a review, research or plan launch is never refused, nor a launch about no task', () => {
  for (const role of ['reviewer', 'researcher', 'planner']) assert.equal(refusalOf({ launch: { role } }), '', role);
  assert.equal(refusalOf({ launch: { task: '' } }), '');
  assert.equal(refusalOf({ launch: { task: 'decision-3' } }), '');
});

test('nothing at work refuses nothing: an ended agent, a row with no sign of life, a background job', () => {
  assert.equal(refusalOf({ agents: [] }), '');
  assert.equal(refusalOf({ agents: [atWork('TASK-1', { status: 'done' })] }), '');
  const old = nowIso(60 * 60 * 1000);
  assert.equal(refusalOf({ agents: [atWork('TASK-1', { startedAt: old, updatedAt: old })] }), '');
  assert.equal(refusalOf({ agents: [atWork('TASK-1', { kind: 'job' })] }), '');
});

test('only a builder on the asked task makes it one that has its agent', () => {
  const mine = (role) => [atWork('TASK-1'), atWork('TASK-2', { role })];
  assert.equal(refusalOf({ agents: mine('executor') }), '');
  assert.match(refusalOf({ agents: mine('reviewer') }), /TASK-2 depends/);
  assert.match(refusalOf({ agents: mine('researcher') }), /TASK-2 depends/);
});

test('a launch made a moment before counts as at work', () => {
  const launches = { one: { task: 'TASK-1', session: 's', at: nowIso(1000), claimedBy: '' } };
  assert.match(refusalOf({ agents: [], launches }), /which an agent that is starting now is working on/);
});

const hookProject = () => projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]] });
const writeAgents = (project, ...rows) => fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(byId(rows)));
const launchHook = (project, id, description, type = 'general-purpose') => runScript(project, path.join(PLUGIN_DIR, 'hooks', 'record-agent.js'), [], {
  env: { CLAUDE_PROJECT_DIR: project.root, AGENTDESK_HOME: path.join(tmpDir('overlap-home-'), 'desk') },
  input: JSON.stringify({ session_id: 's', cwd: project.root, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'Do it', subagent_type: type } }),
}).stdout;

test('the hook denies a build or fix on a task behind a running one and saves no launch', () => {
  const project = hookProject();
  writeAgents(project, atWork('TASK-1'));
  assert.match(launchHook(project, 'toolu_build', 'TASK-2 build the page'), /"permissionDecision":"deny".*TASK-2 depends or waits on TASK-1, which agent a-TASK-1/);
  assert.deepEqual(Object.keys(readJson(path.join(project.stateDir, 'hook-launches.json'))), []);
  assert.match(launchHook(project, 'toolu_fix', 'TASK-2 fix the review findings'), /deny/);
  writeAgents(project, atWork('TASK-1', { status: 'done' }));
  // no agent on TASK-1 any more, but it is not Done: its dependency still holds the build (decision-232, test/start-dependencies.test.js)
  const held = launchHook(project, 'toolu_after', 'TASK-2 build the page');
  assert.match(held, /"permissionDecision":"deny"/);
  assert.doesNotMatch(held, /depends or waits/);
  fs.writeFileSync(path.join(project.root, 'backlog', 'tasks', 'task-1 - T.md'), taskFile(1, 'Done'));
  assert.doesNotMatch(launchHook(project, 'toolu_done', 'TASK-2 build the page'), /deny/);
});

test('the hook lets a review, research or plan launch on the same task through', () => {
  const project = hookProject();
  writeAgents(project, atWork('TASK-1'));
  for (const [n, [description, type]] of [['TASK-2 review the diff'], ['TASK-2 the diff [review]'], ['TASK-2 work', 'Plan'], ['TASK-2 research the cause']].entries()) {
    assert.doesNotMatch(launchHook(project, `toolu_${n}`, description, type), /deny/, description);
  }
});

test('the hook: a build and the build that waits on it, launched in one answer', () => {
  const project = hookProject();
  assert.doesNotMatch(launchHook(project, 'toolu_one', 'TASK-1 build'), /deny/);
  assert.match(launchHook(project, 'toolu_two', 'TASK-2 build'), /"permissionDecision":"deny".*an agent that is starting now/);
});

test('the hook: a record that cannot be read refuses nothing', () => {
  const project = hookProject();
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), '{ broken');
  assert.doesNotMatch(launchHook(project, 'toolu_one', 'TASK-2 build'), /deny/);
});

test('the hook: a wait with no dependency holds, also with a review on the task that ran or starts in the same answer', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2]], waits: { 'TASK-2': { ...waitOn('TASK-1'), at: nowIso(120000) } } });
  writeAgents(project, atWork('TASK-1'), atWork('TASK-2', { role: 'reviewer', status: 'done' }));
  assert.match(launchHook(project, 'toolu_done', 'TASK-2 build'), /"permissionDecision":"deny".*monitor_task_wait with task TASK-2 and clear/);
  writeAgents(project, atWork('TASK-1'));
  for (const [n, [description, type]] of [['TASK-2 review the diff'], ['TASK-2 work', 'Plan']].entries()) assert.doesNotMatch(launchHook(project, `toolu_${n}`, description, type), /deny/);
  assert.match(launchHook(project, 'toolu_build', 'TASK-2 build'), /deny/);
});

test('the hook: what the coordinator said holds, and recording waiting-on none lifts it', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2]] });
  writeAgents(project, atWork('TASK-1'), atWork('TASK-2', { status: 'done', waitingOn: 'TASK-1' }));
  assert.match(launchHook(project, 'toolu_one', 'TASK-2 build'), /deny.*monitor_progress with task TASK-2 and waitingOn \\"none\\".*--task TASK-2 --waiting-on none/);
  const said = runScript(project, 'agent.js', ['--task', 'TASK-2', '--waiting-on', 'none']);
  assert.equal(said.status, 0, said.stderr);
  assert.doesNotMatch(launchHook(project, 'toolu_two', 'TASK-2 build'), /deny/);
});

test('the hook: through a chain the text names the direct link of the task', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']], [3, 'To Do', ['TASK-2']]] });
  writeAgents(project, atWork('TASK-1'));
  assert.match(launchHook(project, 'toolu_one', 'TASK-3 build'), /TASK-3 depends or waits on TASK-1 \(through TASK-3 -> TASK-2 -> TASK-1\).*link of TASK-3 to TASK-2 off the record: remove TASK-2 from the dependencies of TASK-3/);
});

test('the hook: a further task of the launch is checked too', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']], [3]] });
  writeAgents(project, atWork('TASK-1'));
  assert.match(launchHook(project, 'toolu_one', 'TASK-3 and TASK-2 build'), /"permissionDecision":"deny".*TASK-2 depends or waits on TASK-1/);
});

test('an agent the monitor closed and its trail shows at work again is at work', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]] });
  const config = { root: project.root, stateDir: project.stateDir, backlogDir: path.join(project.root, 'backlog') };
  const row = atWork('TASK-1', { status: 'failed', endedBy: 'monitor-sweep', endedAt: nowIso(30000) });
  const ask = () => overlapRefusal({ config, event: { session_id: 's', tool_use_id: 'new' }, launch: { role: 'executor', task: 'TASK-2' }, agents: byId([row]), launches: {} });
  assert.equal(ask(), '');
  openBeat(project.stateDir, row.agentId);
  for (const line of ['x', '+ Read']) addBeat(project.stateDir, row.agentId, line);
  assert.match(ask(), /which agent a-TASK-1 is working on/);
});
