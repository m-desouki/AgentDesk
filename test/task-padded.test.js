// With Backlog's zero_padded_ids a task is stored as TASK-003: every way of writing its number names it, and what is printed
// and recorded is the stored form.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { CLI_FILE, makeStartedProject, readJson, runScript, startScript, waitFor } = require('./helpers');
const { overlapRefusal, startOverlap } = require('../plugin/monitor/lib/start-overlap');
const { waitsIn, splitWaits, forgetEnded } = require('../plugin/monitor/lib/task-waits');

const taskFile = (n, status = 'To Do', dependencies = []) => `---\nid: TASK-${n}\ntitle: Task ${n}\nstatus: ${status}\ndependencies: [${dependencies.join(', ')}]\ncreated_date: '2026-11-01 10:00'\n---\n`;
const FILES = {
  'backlog/tasks/task-003 - A.md': taskFile('003', 'In Progress'),
  'backlog/tasks/task-004 - B.md': taskFile('004', 'To Do', ['TASK-003']),
  'backlog/tasks/task-005 - C.md': taskFile('005'),
};
const row = (id, task, more = {}) => ({ id, task, role: 'executor', status: 'working', startedAt: '2030-01-01T10:00:00Z', updatedAt: '2030-01-01T10:00:00Z', ...more });
const projectOf = ({ agents = [], waits, config } = {}) => {
  const project = makeStartedProject({ withGit: true, files: FILES, ...(config ? { config } : {}) });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((one) => [one.id, one]))));
  if (waits) fs.writeFileSync(path.join(project.stateDir, 'task-waits.json'), JSON.stringify(waits));
  return project;
};
const configOf = (project) => ({ backlogDir: path.join(project.root, 'backlog'), stateDir: project.stateDir });
const waitsFile = (project) => readJson(path.join(project.stateDir, 'task-waits.json'));
const rows = (project) => readJson(path.join(project.stateDir, 'agents.json'));
const stored = { on: 'other', target: null, why: 'a reason', at: '2030-01-01T11:00:00Z', until: null, status: 'To Do' };
const wait = (project, ...args) => runScript(project, CLI_FILE, ['wait', ...args]);
const agent = (project, ...args) => runScript(project, CLI_FILE, ['agent', ...args]);

test('the overlap refusal names tasks as the project stores them', () => {
  const now = new Date().toISOString();
  const project = projectOf({ agents: [row('exec-a', 'TASK-003', { startedAt: now, updatedAt: now })] });
  assert.deepEqual(startOverlap(configOf(project), ['TASK-4']), { task: 'TASK-004', running: 'TASK-003', credit: false });
  const text = overlapRefusal({ config: configOf(project), event: { session_id: 's' }, launch: { role: 'executor', task: 'TASK-4' }, agents: rows(project), launches: [] });
  assert.match(text, /TASK-004 depends or waits on TASK-003,/);
  assert.match(text, /remove TASK-003 from the dependencies of TASK-004/);
});

test('clear takes off a wait stored as TASK-005, however the number is written', () => {
  for (const [key, asked] of [['TASK-005', 'TASK-5'], ['TASK-5', 'TASK-005']]) {
    const project = projectOf({ waits: { [key]: stored } });
    assert.equal(wait(project, asked, '--clear').status, 0);
    assert.deepEqual(waitsFile(project), {}, `${key} cleared as ${asked}`);
  }
});

test('a wait is recorded under the stored ids, with the status of the task, and replaces the old one', () => {
  const project = projectOf({ waits: { 'TASK-4': stored } });
  const out = wait(project, 'TASK-4', '--on', 'task:TASK-5', '--why', 'x');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /TASK-004 waits on TASK-005/);
  assert.deepEqual(Object.keys(waitsFile(project)), ['TASK-004']);
  assert.equal(waitsFile(project)['TASK-004'].target, 'TASK-005');
  assert.equal(waitsFile(project)['TASK-004'].status, 'To Do');
  assert.equal(wait(project, 'TASK-5', '--on', 'task:TASK-005', '--why', 'x').status, 2, 'a task does not wait on itself');
});

test('--task finds the row of TASK-005, and --waiting-on records the stored id', () => {
  const project = projectOf({ agents: [row('exec-c', 'TASK-005', { status: 'done' })] });
  let out = agent(project, '--task', 'TASK-5', '--waiting-on', 'TASK-3');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(rows(project)['exec-c'].waitingOn, 'TASK-003');
  out = agent(project, '--task', 'TASK-5', '--waiting-on', 'none');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(rows(project)['exec-c'].waitingOn, 'none');
  assert.equal(agent(project, '--task', 'TASK-005', '--waiting-on', 'TASK-5').status, 1, 'a task does not wait on itself');
});

test('a status set In Progress leaves the wait, before the row of its run exists too; a build ends it', () => {
  const at = '2030-01-01T11:00:00Z';
  const live = (agents, status = 'In Progress') => 'TASK-005' in splitWaits({ 'TASK-005': { ...stored, at } }, {
    now: Date.parse('2030-01-02T00:00:00Z'), agents, tags: null, statusOf: () => status, ownStatusOf: () => status,
  }).live;
  for (const role of ['reviewer', 'researcher', 'planner']) {
    assert.equal(live([row('r', 'TASK-005', { role, startedAt: '2030-01-01T12:00:00Z', status: 'done' })]), true, role);
  }
  assert.equal(live([row('r', 'TASK-005', { role: 'reviewer' })]), true, 'a review that was already running');
  assert.equal(live([]), true, 'the status is set, the reviewer has no row yet');
  assert.equal(live([row('r', 'TASK-005', { role: 'reviewer', status: 'done' })]), true, 'an earlier review says nothing either');
  assert.equal(live([row('e', 'TASK-5', { startedAt: '2030-01-01T12:00:00Z' })]), false, 'a build started after the wait');
  assert.equal(live([row('r', 'TASK-005', { role: 'reviewer' })], 'Blocked'), false, 'another status');
});

test('of two entries for one task, TASK-2 and TASK-002, the one set last is the wait, and it ends with both', () => {
  const older = { ...stored, why: 'older' };
  const newer = { ...stored, why: 'newer', at: '2030-01-01T12:00:00Z' };
  for (const record of [{ 'TASK-002': newer, 'TASK-2': older }, { 'TASK-2': older, 'TASK-002': newer }]) {
    assert.deepEqual(waitsIn(record), { 'TASK-002': newer });
  }
  const project = projectOf({ waits: { 'TASK-002': newer, 'TASK-2': older, 'TASK-3': older } });
  forgetEnded(project.stateDir, [['TASK-002', newer.at]]);
  assert.deepEqual(Object.keys(waitsFile(project)), ['TASK-3'], 'the older entry does not come back');
});

test('the page joins rows and waits to their task however the number is written', async (t) => {
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const now = new Date().toISOString();
  const fresh = { startedAt: now, updatedAt: now, recordedBy: 'hook' };
  const project = projectOf({
    config: { port },
    agents: [row('exec-b', 'TASK-3', { ...fresh, alsoTasks: ['TASK-5'] })],
    waits: { 'TASK-4': { ...stored, at: now, on: 'task', target: 'TASK-5' } },
  });
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const read = async () => { try { const answer = await fetch(`http://127.0.0.1:${port}/api/state`); return answer.ok ? await answer.json() : null; } catch { return null; } };
  const state = await waitFor(read, { what: 'the server', timeoutMs: 60000 });
  const [worker] = state.workers;
  assert.equal(worker.taskId, 'TASK-003');
  assert.deepEqual(worker.alsoTasks, ['TASK-005']);
  assert.equal(worker.task?.id, 'TASK-003');
  assert.equal(state.pipeline.rows.find((one) => one.id === 'TASK-003')?.agent?.id, 'exec-b');
  assert.deepEqual(Object.keys(state.taskWaits), ['TASK-004']);
  assert.equal(state.taskWaits['TASK-004'].target, 'TASK-005');
});
