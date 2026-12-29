// The record in a task's details drawer (lib/task-log.js): what it says comes from records only, the oldest first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { git, makeProject, startScript, waitFor, readJson } = require('./helpers');
const { taskLog } = require('../plugin/monitor/lib/task-log');

const t0 = (minute) => `2026-11-20T10:${String(minute).padStart(2, '0')}:00.000Z`;
const run = (id, role, start, end, extra = {}) => ({ id, role, task: 'TASK-7', status: 'done', model: 'sonnet', startedAt: t0(start), endedAt: t0(end), ...extra });

test('build, gates, review, merge and news of one task, the oldest first', () => {
  const log = taskLog({
    id: 'TASK-7',
    agents: [
      run('review-1', 'reviewer', 30, 36, { model: 'opus', verdict: 'changes' }),
      run('exec-1', 'executor', 1, 27),
      run('exec-2', 'executor', 40, 40, { status: 'working' }),
      run('job-gate-x', 'executor', 2, 3, { kind: 'job' }), // a background job is no build
      run('helper', 'executor', 2, 3, { sideOf: 'exec-1' }),
      run('other', 'executor', 2, 3, { task: 'TASK-70' }),
    ],
    checks: { 'TASK-9': { task: 'TASK-9', batch: ['TASK-9', 'TASK-7'], lane: 'fast', result: 'passed', commit: 'bbb', finishedAt: t0(28), seconds: 38 } },
    ledger: [{ task: 'TASK-7', result: 'fail', commit: 'aaa', at: t0(27) }, { task: 'TASK-9', batch: ['TASK-7'], result: 'pass', commit: 'bbb', at: t0(28) }],
    merge: { date: t0(50) },
    feed: [{ ref: 'TASK-7', at: t0(31), text: 'with the reviewer' }, { ref: 'TASK-7', at: t0(32), text: 'waits', routine: true }, { ref: 'TASK-8', at: t0(33), text: 'no' }],
  });
  assert.deepEqual(log.map((e) => [e.kind, e.role || e.result || e.text || '', e.ms]), [
    ['start', 'executor', undefined], ['end', 'executor', 26 * 60000], ['gate', 'failed', undefined], ['gate', 'passed', 38000],
    ['start', 'reviewer', undefined], ['news', 'with the reviewer', undefined], ['end', 'reviewer', 6 * 60000], ['start', 'executor', undefined], ['merge', '', undefined],
  ]);
  assert.equal(log[6].verdict, 'changes');
  assert.deepEqual(taskLog({ id: 'TASK-1' }), []);
});

test('a batch gate filed under each of its tasks is one line', () => {
  const record = { batch: ['TASK-7', 'TASK-8'], batchGate: 'TASK-7', lane: 'fast', result: 'passed', commit: 'bbb', finishedAt: t0(28), seconds: 38 };
  const log = taskLog({ id: 'TASK-7', checks: { 'TASK-7': { ...record, task: 'TASK-7' }, 'TASK-8': { ...record, task: 'TASK-8' } }, ledger: [{ task: 'TASK-7', batch: record.batch, result: 'pass', commit: 'bbb', at: t0(28) }] });
  assert.deepEqual(log.map((e) => [e.kind, e.result, e.ms]), [['gate', 'passed', 38000]]);
});

test('a resumed run is marked, keeps its own length, and drops the verdict of the round before', () => {
  const resumed = (extra) => run('review-1', 'reviewer', 40, 42, { resumedAt: t0(40), verdict: 'changes', ...extra });
  const old = taskLog({ id: 'TASK-7', agents: [resumed({ verdictAt: t0(30) })] });
  assert.deepEqual(old.map((e) => [e.kind, e.resumed, e.verdict, e.ms]), [['start', true, undefined, undefined], ['end', true, undefined, 2 * 60000]]);
  assert.equal(taskLog({ id: 'TASK-7', agents: [resumed({ verdictAt: t0(43) })] })[1].verdict, 'changes');
  assert.equal(taskLog({ id: 'TASK-7', agents: [run('exec-1', 'executor', 1, 2)] })[0].resumed, undefined);
});

test('the details of a task carry its record, the archived runs too', async (t) => {
  const project = makeProject({ config: { language: 'en' }, withGit: true, files: { 'backlog/tasks/task-7 - Work.md': "---\nid: TASK-7\ntitle: Work\nstatus: In Progress\ncreated_date: '2026-11-20 09:00'\nlabels: []\ndependencies: []\n---\n\nbody\n" } });
  git(project.root, 'checkout', '-q', '-b', 'task-7');
  fs.writeFileSync(path.join(project.root, 'work.txt'), 'x\n');
  git(project.root, 'add', '-A');
  git(project.root, 'commit', '-q', '-m', 'work');
  git(project.root, 'checkout', '-q', 'main');
  git(project.root, 'merge', '-q', '--no-ff', 'task-7', '-m', 'Merge TASK-7: branch task-7');
  const state = project.stateDir;
  fs.mkdirSync(path.join(state, 'archive'), { recursive: true });
  fs.writeFileSync(path.join(state, 'archive', 'agents-before-20261120.json'), JSON.stringify({ old: run('exec-old', 'executor', 1, 5), back: run('review-old', 'reviewer', 6, 8, { resumedAt: t0(6), verdict: 'pass', verdictAt: t0(3) }) }));
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const url = `http://127.0.0.1:${readJson(project.configFile).port}/api/item/TASK-7`;
  const item = await waitFor(async () => { try { return await (await fetch(url)).json(); } catch { return null; } }, { what: 'the server to answer', timeoutMs: 15000 });
  assert.deepEqual(item.log.map((e) => [e.kind, e.role, e.resumed, e.verdict, e.ms]), [['start', 'executor', undefined, undefined, undefined], ['end', 'executor', undefined, undefined, 4 * 60000],
    ['start', 'reviewer', true, undefined, undefined], ['end', 'reviewer', true, undefined, 2 * 60000], ['merge', undefined, undefined, undefined, undefined]]);
});
