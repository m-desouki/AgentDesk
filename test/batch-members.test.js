// TASK-698: every task of a running batch is in the gate, not «stalled»; and «Remaining» says a recorded wait as the group «waiting».
// A batch files ONE checks.json record, under its last task, with `batch` naming all of them (lib/merge-batch.js); the server's own
// batch (auto-gate.json `running`) has no record during its quick checks, reruns and bisect (lib/gate-members.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, freshPort } = require('./helpers');
const { gateMembers, holdsForMerge, outOfRun, isOutdatedWait } = require('../plugin/monitor/lib/gate-members');
const { startOf, START_FORMAT } = require('../plugin/monitor/lib/platform');

const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
const live = (c) => c.result === 'running';

test('a live record holds every task of its batch; the one it is filed under has its own record', () => {
  const checks = { 'TASK-8': { task: 'TASK-8', result: 'running', startedAt: ago(5), batch: ['TASK-7', 'TASK-8', 'TASK-9'] }, 'TASK-7': { task: 'TASK-7', result: 'passed', finishedAt: ago(900) } };
  const held = gateMembers({ checks, gateRunning: live });
  assert.deepEqual([...held.keys()], ['TASK-7', 'TASK-9']);
  assert.equal(held.get('TASK-7').check, checks['TASK-8']);
  assert.equal(gateMembers({ checks: { 'TASK-8': { ...checks['TASK-8'], result: 'passed' } }, gateRunning: live }).size, 0, 'an ended gate holds nothing');
});

test('the server\'s batch between two gates: its tasks, less the ones put out, blamed or merged; a gate of it that runs names its record', () => {
  const batchRun = { key: 'k', tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'], startedAt: ago(60) };
  const checks = { 'TASK-3': { task: 'TASK-3', result: 'failed', finishedAt: ago(10) }, 'TASK-5': { task: 'TASK-5', result: 'failed', finishedAt: ago(3600) } };
  const outOfBatch = outOfRun('merge: something\nmerge: out of this run: TASK-2\nmerge: TASK-2 left out: conflict\n');
  const held = gateMembers({ checks, gateRunning: live, batchRun, outOfBatch, isMerged: (id) => id === 'TASK-4' });
  assert.deepEqual([...held.keys()], ['TASK-1', 'TASK-5'], 'TASK-2 left out, TASK-3 blamed by this batch, TASK-4 merged; an older failure is no blame');
  assert.deepEqual(held.get('TASK-1'), { since: batchRun.startedAt, gate: 'TASK-5' });
  // a bisect step on a prefix: its record names it, and the tasks after the prefix are still in the batch
  const step = { task: 'TASK-1', result: 'running', startedAt: ago(5), batch: ['TASK-1'] };
  const bisect = gateMembers({ checks: { 'TASK-1': step }, gateRunning: live, batchRun });
  assert.deepEqual([...bisect.keys()], ['TASK-2', 'TASK-3', 'TASK-4', 'TASK-5']);
  assert.equal(bisect.get('TASK-5').check, step);
  assert.equal(gateMembers({ checks: {}, gateRunning: live, batchRun: null }).size, 0);
  // the last task was put out: the next gate is filed under the last one still in the batch
  const shorter = gateMembers({ checks: {}, gateRunning: live, batchRun, outOfBatch: new Set(['TASK-5', 'TASK-2']) });
  assert.deepEqual([[...shorter.keys()], shorter.get('TASK-1').gate], [['TASK-1', 'TASK-3', 'TASK-4'], 'TASK-4']);
});

test('«waits for the merge» only for a task a gate or batch really holds or queues', () => {
  const gate = { task: 'TASK-8', result: 'running', startedAt: ago(5), batch: ['TASK-7', 'TASK-8'] };
  const checks = { 'TASK-8': gate };
  const members = gateMembers({ checks, gateRunning: live });
  const holds = (id, more = {}) => holdsForMerge(id, { checks, gateRunning: live, members, ...more });
  assert.deepEqual(['TASK-7', 'TASK-8', 'TASK-9'].map((id) => holds(id)), [true, true, false], 'a gate of other tasks holds nothing else');
  const batchRun = { key: 'k', tasks: ['TASK-1', 'TASK-2'], startedAt: ago(60) };
  const inBatch = gateMembers({ checks: {}, gateRunning: live, batchRun, outOfBatch: new Set(['TASK-2']) });
  assert.deepEqual(['TASK-1', 'TASK-2'].map((id) => holdsForMerge(id, { checks: {}, gateRunning: live, members: inBatch })), [true, false], 'a task the batch put out is not held');
  assert.equal(holdsForMerge('TASK-1', { checks: {}, gateRunning: live, members: gateMembers({ checks: {}, gateRunning: live, batchRun: null }) }), false, 'a batch whose process is gone holds nothing');
  const facts = { ready: [{ item: 'TASK-3', action: 'merge' }, { item: 'TASK-4', action: 'start-build' }] };
  const next = (id, more) => holdsForMerge(id, { checks: {}, gateRunning: live, facts, autoGateOn: true, ...more });
  assert.deepEqual([next('TASK-3'), next('TASK-4'), next('TASK-3', { autoGateOn: false }), next('TASK-3', { triedAlready: (id) => id === 'TASK-3' })], [true, false, false, false], 'the next batch, while autoGate is on and has not tried it');
});

test('a recorded wait is outdated by the same rule for the row and «Remaining»', () => {
  const wait = { on: 'other', at: ago(60) };
  assert.equal(isOutdatedWait(wait, { stepAt: Date.now() - 120000 }), false);
  assert.equal(isOutdatedWait(wait, { stepAt: Date.now() }), true, 'set before the latest step');
  assert.equal(isOutdatedWait({ ...wait, on: 'review' }, { step: 2 }), true, 'for a review the task is past');
  assert.equal(isOutdatedWait(wait, { inRunningGate: true }), true);
  assert.equal(isOutdatedWait(undefined), true);
});

test('the merge says at once which task is out of its run, and a stacked branch is in its gate\'s batch', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'merge-batch.js'), 'utf8');
  assert.match(source, /onOut: \(task\) => console\.error\(`merge: out of this run: \$\{task\}`\)/);
  assert.equal((source.match(/onOut\(/g) || []).length, 4, 'a tip that moved, a conflict, the quick checks and the full gate');
  assert.match(source, /gateOn\(steps\[k - 1\]\.task, steps\[k - 1\]\.commit, tasksIn\(steps\.slice\(0, k\)\)\)/);
  assert.deepEqual([...outOfRun('merge: out of this run: task-12\nmerge: out of this run: TASK-1.2')], ['TASK-12', 'TASK-1.2']);
});

// ---- the real server ----
const taskFile = (n, status = 'In Progress') => [`backlog/tasks/task-${n} - Work-${n}.md`, `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`];

const serve = async (t, { tasks, before = () => {} }) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port }, files: Object.fromEntries(tasks.map(([n, status]) => taskFile(n, status))) });
  fs.mkdirSync(path.join(project.stateDir, 'logs'), { recursive: true });
  before(project);
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 30000 });
  const write = (name, value) => fs.writeFileSync(path.join(project.stateDir, name), typeof value === 'string' ? value : JSON.stringify(value));
  const until = async (fn, what) => {
    let found = null;
    await waitFor(async () => { found = fn(await (await fetch(`${base}/api/state`)).json()); return found; }, { what, timeoutMs: 15000 });
    return found;
  };
  return { project, write, until, base };
};
const rowOf = (state, id) => state.pipeline.rows.find((r) => r.id === id) || null;

test('a batch filed under its last task: the other task is at the gate step with that gate, not in «Remaining», and its details show the gate', async (t) => {
  const { write, until, base } = await serve(t, { tasks: [[7, 'To Do'], [8]] });
  const startedAt = ago(1);
  write('checks.json', { 'TASK-8': { task: 'TASK-8', result: 'running', startedAt, queuedAt: ago(2), lane: 'full', commit: 'abc1234', batch: ['TASK-7', 'TASK-8'] } });
  const [member, filed, listed] = await until((state) => rowOf(state, 'TASK-7')?.gate && [rowOf(state, 'TASK-7'), rowOf(state, 'TASK-8'), state.remaining.rows.map((r) => r.id)], 'TASK-7 in the gate');
  assert.deepEqual([member.step, member.state, member.gate, member.lane, member.since], [2, 'run', 'TASK-8', 'full', startedAt]);
  assert.deepEqual([filed.step, filed.state, filed.gate], [2, 'run', 'TASK-8']);
  assert.ok(!listed.includes('TASK-7') && !listed.includes('TASK-8'), String(listed));
  const details = await (await fetch(`${base}/api/item/TASK-7`)).json();
  assert.deepEqual([details.check.result, details.check.batch], ['running', ['TASK-7', 'TASK-8']]);
});

test('the server\'s batch during its quick checks: every task at the gate step until the merge says one is out of the run', async (t) => {
  const { write, until } = await serve(t, { tasks: [[7], [8]] });
  // a live pid: this test's own process stands for the merge
  write('auto-gate.json', { running: { pid: process.pid, key: 'TASK-7:a|TASK-8:b', tasks: ['TASK-7', 'TASK-8'], startedAt: ago(30) }, tried: [] });
  const rows = await until((state) => ['TASK-7', 'TASK-8'].every((id) => rowOf(state, id)?.gate) && ['TASK-7', 'TASK-8'].map((id) => rowOf(state, id)), 'both rows in the gate');
  for (const row of rows) assert.deepEqual([row.step, row.state, row.gate, row.lane], [2, 'run', 'TASK-8', 'full'], row.id);
  write('logs/auto-gate.log', 'merge: out of this run: TASK-7\n');
  write('checks.json', {}); // a write the server watches: it builds again
  const left = await until((state) => !rowOf(state, 'TASK-7')?.gate && state, 'TASK-7 out of the gate');
  assert.equal(rowOf(left, 'TASK-8').gate, 'TASK-8');
  assert.ok(left.remaining.rows.some((r) => r.id === 'TASK-7'), 'a branch the batch left out is not in the gate');
});

test('«Remaining»: a recorded wait puts an idle In Progress task in «waiting»; a gate of another task does not make a wait for the checks «waits for the merge»', async (t) => {
  const { write, until } = await serve(t, { tasks: [[9], [10], [11]] });
  const at = ago(120);
  write('task-waits.json', {
    'TASK-9': { on: 'other', target: null, why: 'volunteers on Windows', at, until: null, status: 'In Progress' },
    'TASK-10': { on: 'checks', target: null, why: 'after the running gate', at, until: null, status: 'In Progress' },
  });
  const rows = await until((state) => state.remaining.rows.filter((r) => r.group === 'waiting').length === 2 && state.remaining.rows, 'the waits in «waiting»');
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual(byId['TASK-9'].recordedWait, { on: 'other', target: null, why: 'volunteers on Windows', until: null });
  assert.equal(byId['TASK-10'].recordedWait.held, undefined, 'no gate or batch runs: nothing holds it');
  assert.equal(byId['TASK-11'].group, 'stalled', 'no wait on record');
  write('checks.json', { 'TASK-11': { task: 'TASK-11', result: 'running', startedAt: ago(1), lane: 'fast', commit: 'abc1234' } });
  const later = await until((state) => rowOf(state, 'TASK-11')?.gate && state, 'TASK-11 in its gate');
  assert.ok(!later.remaining.rows.some((r) => r.id === 'TASK-11'), 'the task in the gate is a row of Live operations');
  assert.equal(later.remaining.rows.find((r) => r.id === 'TASK-10').recordedWait.held, undefined, 'a gate of another task does not hold it');
});

test('a batch record whose pid now belongs to another process is no batch: its tasks are not in the gate', { skip: !startOf(process.pid) && 'the system does not say when a process started' }, async (t) => {
  const running = (procStart, startFormat) => ({ running: { pid: process.pid, procStart, startFormat, key: 'TASK-7:a|TASK-8:b', tasks: ['TASK-7', 'TASK-8'], startedAt: ago(30) }, tried: [] });
  const before = (project) => fs.writeFileSync(path.join(project.stateDir, 'auto-gate.json'), JSON.stringify(running('Mon Jan  1 00:00:00 2001', START_FORMAT)));
  const { write, until } = await serve(t, { tasks: [[7], [8]], before });
  const state = await until((s) => s.remaining.rows.some((r) => r.id === 'TASK-7') && s, 'the tasks in «Remaining»');
  assert.ok(!rowOf(state, 'TASK-7') && !rowOf(state, 'TASK-8'));
  // the same pid with its own start time is the batch (the look is kept 30 s: a new record is a new look)
  write('auto-gate.json', { ...running(startOf(process.pid), START_FORMAT), running: { ...running(startOf(process.pid), START_FORMAT).running, startedAt: ago(20) } });
  await until((s) => rowOf(s, 'TASK-7')?.gate === 'TASK-8' && s, 'TASK-7 in the batch');
});
