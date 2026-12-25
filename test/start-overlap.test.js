// A card that offers to start a task must not open while that task depends or waits on one an agent is working on
// (lib/start-overlap.js): monitor_decision_create refuses it unless the call says startsNothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PLUGIN_DIR, makeProject, needsBacklogCli, projectEnv, runScript } = require('./helpers');

const taskFile = (n, status = 'To Do', dependencies = []) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\ndependencies: [${dependencies.join(', ')}]\ncreated_date: '2026-11-01 10:00'\n---\n`;
const tasks = (...list) => Object.fromEntries(list.map(([n, status, dependencies]) => [`backlog/tasks/task-${n} - T.md`, taskFile(n, status, dependencies)]));
const agentOf = (task, more = {}) => ({ id: `exec-${task}`, task, role: 'executor', status: 'working', startedAt: '2030-01-01T10:00:00Z', updatedAt: '2030-01-01T10:00:00Z', ...more });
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
const behind = () => projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]], agents: [agentOf('TASK-1')] });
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
const { runningTaskBehind, startOverlap } = require('../plugin/monitor/lib/start-overlap');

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

test('an unknown task is behind nothing', () => {
  assert.equal(behindOf('TASK-99', PAIR, [agentOf('TASK-1')], { 'TASK-99': waitOn('TASK-1') }), null);
  assert.equal(behindOf('TASK-2', [[2, 'To Do', ['TASK-99']]], [agentOf('TASK-99')]), null);
});

test('a broken state file refuses nothing, and a broken wait file leaves the dependencies', () => {
  const project = projectOf({ list: [[1, 'In Progress'], [2, 'To Do', ['TASK-1']]], agents: [agentOf('TASK-1')] });
  const config = { backlogDir: path.join(project.root, 'backlog'), stateDir: project.stateDir };
  const found = { task: 'TASK-2', running: 'TASK-1' };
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
  const project = projectOf({ list: [], files: Object.fromEntries([file('001'), file('002', ['TASK-001'])]), agents: [agentOf('TASK-001')] });
  const config = { backlogDir: path.join(project.root, 'backlog'), stateDir: project.stateDir };
  assert.deepEqual(startOverlap(config, ['TASK-2']), { task: 'TASK-2', running: 'TASK-1' });
});
