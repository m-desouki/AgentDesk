// One task however its id is written (lib/task-id.js): TASK-3 on an agent row is the task whose file says TASK-003, task-12 is TASK-12,
// and TASK-1 is never found inside TASK-1.2. Each place that compared ids as text, with what it got wrong.
delete process.env.AGENTDESK_CONFIG; // lib/janitor-rules.js loads the project config when required (as test/janitor.test.js)
process.env.MONITOR_CONFIG = process.env.MONITOR_CONFIG || require('path').join(__dirname, 'fixture-project', '.claude', 'monitor.json');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeProject, tmpDir } = require('./helpers');
const { taskIn } = require('../plugin/monitor/lib/task-id');
const { remainingTasks } = require('../plugin/monitor/lib/remaining');
const { waitsOf } = require('../plugin/monitor/lib/waiting-on');
const { statusMismatches } = require('../plugin/monitor/lib/status-reminder');
const { limitRefusal } = require('../plugin/monitor/lib/agent-limit');
const { changeWorkSettings } = require('../plugin/monitor/lib/work-settings');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');
const rules = require('../plugin/monitor/lib/janitor-rules');
const { taskFileOf } = require('../plugin/monitor/lib/task-status-events');
const { jobOf } = require('../plugin/monitor/lib/background-jobs');
const { holdsOf } = require('../plugin/monitor/lib/work-events');

const NOW = Date.now();
const iso = (ago = 0) => new Date(NOW - ago).toISOString();

test('taskIn finds a task of a Map whatever the spelling of either side', () => {
  const tasks = new Map([['TASK-003', { id: 'TASK-003' }], ['TASK-12', { id: 'TASK-12' }]]);
  assert.equal(taskIn(tasks, 'TASK-3').id, 'TASK-003');
  assert.equal(taskIn(tasks, 'task-012').id, 'TASK-12');
  assert.equal(taskIn(tasks, 'TASK-1'), undefined);
  tasks.set('TASK-0040', { id: 'TASK-0040' });
  assert.equal(taskIn(tasks, 'TASK-40').id, 'TASK-0040', 'a Map that grew is indexed again');
});

test('«Remaining»: a task with an agent on it under another spelling is not waiting for the owner, nor begun with nobody on it', () => {
  const tasks = [{ id: 'TASK-003', title: 'three', status: 'To Do', labels: ['needs-decision'] }];
  const { rows } = remainingTasks({ tasks, liveTaskIds: new Set(['TASK-3']), now: NOW });
  assert.notEqual(rows[0].reason, 'owner');
  assert.equal(rows[0].begun, undefined);
});

test('a wait said as TASK-3 finds the open task whose file says TASK-003', () => {
  const tasks = new Map([['TASK-003', { id: 'TASK-003', status: 'To Do' }], ['TASK-5', { id: 'TASK-5', status: 'In Progress' }]]);
  assert.deepEqual(waitsOf({ row: { id: 'TASK-5', state: 'wait' }, said: 'TASK-3', tasks }), ['TASK-3']);
  assert.deepEqual(waitsOf({ row: { id: 'TASK-005', state: 'wait' }, said: 'TASK-5', tasks }), [], 'never on itself');
});

test('the reminder: an In Progress task whose agent row spells it another way is not called idle', () => {
  const old = "'2026-01-01 10:00'";
  const project = makeProject({ files: { 'backlog/tasks/task-003 - three.md': `---\nid: TASK-003\ntitle: Three\nstatus: In Progress\ncreated_date: ${old}\nupdated_date: ${old}\nlabels: []\n---\n` } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ a: { id: 'a', role: 'executor', status: 'working', task: 'TASK-3', startedAt: iso(3600000), updatedAt: iso(60000) } }));
  const config = { ...project, backlogDir: path.join(project.root, 'backlog'), repo: project.root };
  assert.deepEqual(statusMismatches(config, 's1').idle, []);
});

test('the agent limit: a row on TASK-7 whose task file (task-007) is Done takes no place', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { root, stateDir: path.join(root, 'state'), backlogDir: path.join(root, 'backlog') };
  const env = { AGENTDESK_HOME: path.join(tmpDir('limit-home-'), 'desk') };
  changeWorkSettings(root, { agents: 3 }, env); // parallel work stays off: the limit is 1
  fs.mkdirSync(path.join(config.backlogDir, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(config.backlogDir, 'tasks', 'task-007 - done.md'), "---\nid: TASK-007\nstatus: Done\nupdated_date: '2999-01-01 00:00'\n---\n");
  const agents = { 'exec-task-7': { id: 'exec-task-7', agentId: 'a7', task: 'TASK-7', status: 'working', recordedBy: 'hook', session: 's', startedAt: iso(5000), updatedAt: iso(1000) } };
  const ask = () => limitRefusal({ config, env, now: NOW, agents, launches: {}, event: { session_id: 's', tool_use_id: 'new' } });
  assert.equal(ask(), '');
  fs.writeFileSync(path.join(config.backlogDir, 'tasks', 'task-007 - done.md'), "---\nid: TASK-007\nstatus: In Progress\n---\n");
  assert.match(ask(), /1 agent works now/, 'not Done: it counts');
});

test('«Ready now»: a run\'s other task written task-12 is TASK-12', () => {
  const snapshot = buildSnapshot({
    tasks: [{ id: 'TASK-11', status: 'In Progress', labels: [] }, { id: 'TASK-12', status: 'To Do', labels: [] }],
    workers: [{ name: 'exec-11', role: 'executor', status: 'working', active: true, taskId: 'TASK-11', alsoTasks: ['task-12'], startedAt: iso(60000) }],
    pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] },
  }, { now: NOW });
  assert.deepEqual(snapshot.running[0].also, ['TASK-12']);
});

test('the janitor: worktrees/task-5 and a gate started as task-5 are TASK-5\'s', { skip: process.platform === 'win32' && 'asks the closing janitor, which is off on Windows' }, () => {
  const cwd = `${rules.PROJECT_ROOT}/worktrees/task-5`;
  assert.equal(rules.taskOf({ cwd, command: 'node server.js' }), 'TASK-5');
  const checks = { 'task-5': { task: 'task-5', result: 'running', startedAt: iso(60000) } };
  assert.deepEqual(rules.runningGates(checks, { now: NOW, maxSeconds: 3600 }), ['TASK-5']);
  const [item] = rules.plan({ procs: [{ pid: 1001, ppid: 1, etimeSec: 3600, cpu: 1, uid: 501, command: `node ${cwd}/scripts/qa-fixture-server.js 4311`, cwd }], cwds: { 1001: cwd }, ports: {}, agents: {}, sims: [], gateTasks: ['TASK-5'], selfPid: 1, currentUid: 501, now: NOW });
  assert.equal(item.task, 'TASK-5');
  assert.match(item.why, /gate running for TASK-5/);
});

test('a task file named only "task-12.md" is TASK-12\'s file for the status move too', () => {
  const project = makeProject({ files: { 'backlog/tasks/task-12.md': '---\nid: TASK-12\nstatus: To Do\n---\n' } });
  assert.equal(taskFileOf(path.join(project.root, 'backlog'), 'TASK-12'), path.join(project.root, 'backlog', 'tasks', 'task-12.md'));
});

test('a gate job run in a worktree whose name holds its task (credit-TASK-12-…, fix-task-12) is that task\'s', () => {
  for (const folder of ['credit-TASK-12-ab12cd34', 'fix-task-12', 'task-12']) {
    assert.equal(jobOf('npm run gate', 'en', [], ['npm run gate'], `/p/worktrees/${folder}`)?.task, 'TASK-12', folder);
  }
  assert.equal(jobOf('npm run gate', 'en', [], ['npm run gate'], '/p/worktrees/task-120')?.task, 'TASK-120');
});

test('"tried already: TASK-1.2" says nothing of TASK-1', () => {
  const facts = { ready: [{ item: 'TASK-1', action: 'task-gate' }], idle: [] };
  assert.equal(holdsOf('TASK-1', { facts, autoGateOn: true, autoGateWhy: 'tried already: TASK-1.2' }).holds, true);
  assert.equal(holdsOf('TASK-1', { facts, autoGateOn: true, autoGateWhy: 'tried already: TASK-3, TASK-1' }).holds, false);
});

test('a run on credit gets a folder only for a TASK-n id, the one the folder pattern knows', () => {
  const { creditFolderName, isCreditFolder } = require('../plugin/monitor/lib/credit-folder');
  assert.equal(creditFolderName('TASK-12.3', 'ab12cd34'), 'credit-TASK-12.3-ab12cd34');
  assert.ok(isCreditFolder(creditFolderName('TASK-12', 'ab12cd34')));
  assert.throws(() => creditFolderName('PROJ-12', 'ab12cd34'), /only TASK-n ids get a credit folder/);
});
