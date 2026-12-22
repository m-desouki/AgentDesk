// Where a task stands according to its runs (lib/task-stage.js), and what the scheduler suggests from it: for a task with no pipeline
// row (snapshot tests) and for the rows the server builds (one server test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor } = require('./helpers');
const { stageFromRuns } = require('../plugin/monitor/lib/task-stage');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');
const { remainingMinutes, DEFAULT_MINUTES } = require('../plugin/monitor/lib/scheduler/score');
const { plan } = require('../plugin/monitor/lib/scheduler/solve');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const run = (role, status, started, ended, extra = {}) => ({ name: `${role}-${started}`, role, status, model: 'claude-sonnet-5-5', active: false, taskId: 'TASK-1', startedAt: at(started), lastActivity: at(ended), ...extra });
const task = (id, extra = {}) => ({ id, title: id, status: 'To Do', labels: [], dependencies: [], created_date: at(600), ...extra });
const CHANGED = new Map([['TASK-1', ['src/a.js']]]);
const snapshotOf = ({ runs = [], files = new Map(), one = {}, two = {}, rows = [] }) => buildSnapshot(
  { machine: { one: 1, five: 1, gateIds: [] }, tasks: [task('TASK-1', one), task('TASK-2', { status: 'In Progress', ...two })], pipeline: { rows: [{ id: 'TASK-2', step: 0, state: 'run' }, ...rows] }, workers: runs },
  { now: NOW, filesByTask: files, checks: {} },
);
const first = (input) => snapshotOf(input).items.find((i) => i.id === 'TASK-1');
const stepAndState = (runs) => { const s = stageFromRuns(runs); return s && [s.step, s.state, s.rereview]; };
const DEPENDS = { dependencies: ['TASK-2'] };
const HELD = { code: 'deps', detail: { waitingFor: ['TASK-2'] } };

test('stage: executor and reviewer runs move the task, a stopped or failed run stays at its own step', () => {
  assert.deepEqual(stepAndState([run('executor', 'done', 60, 30)]), [1, 'wait', false]);
  assert.deepEqual(stepAndState([run('executor', 'stopped', 60, 30)]), [0, 'wait', false]);
  assert.deepEqual(stepAndState([run('executor', 'failed', 60, 30)]), [0, 'fail', false]);
  assert.deepEqual(stepAndState([run('reviewer', 'done', 60, 30)]), [2, 'wait', false]);
  assert.deepEqual(stepAndState([run('reviewer', 'stopped', 60, 30)]), [1, 'wait', false]);
  assert.deepEqual(stepAndState([run('reviewer', 'failed', 60, 30)]), [1, 'fail', false]);
  for (const role of ['planner', 'researcher']) assert.equal(stageFromRuns([run(role, 'done', 60, 30)]), null, role);
  assert.equal(stageFromRuns([]), null);
});

test('stage: the latest run is the one that started last; a builder row that closes after its reviewer asks for no new review', () => {
  const runs = [run('executor', 'done', 60, 5), run('reviewer', 'done', 30, 10)];
  assert.deepEqual(stepAndState(runs), [2, 'wait', false]);
  assert.equal(first({ runs, files: CHANGED }).action, 'task-gate');
});

test('stage: a background job that finishes after the review does not send the task back to review', () => {
  const runs = [run('executor', 'done', 60, 40), run('reviewer', 'done', 30, 20)];
  for (const job of [run('executor', 'done', 10, 5, { kind: 'job' }), run('executor', 'done', 10, 5, { name: 'job-gate-1' }), run('executor', 'done', 10, 5, { name: 'deploy-abc1234' })]) {
    assert.deepEqual(stepAndState([...runs, job]), [2, 'wait', false], job.name);
    assert.equal(first({ runs: [...runs, job], files: CHANGED }).action, 'task-gate');
  }
});

test('stage: build, review, fix is a second review; a later review clears it, and a review older than every build does not count', () => {
  const fixed = [run('executor', 'done', 90, 80), run('reviewer', 'done', 70, 60), run('executor', 'done', 50, 40)];
  assert.deepEqual(stepAndState(fixed), [1, 'wait', true]);
  assert.deepEqual(stepAndState([...fixed, run('reviewer', 'done', 30, 20)]), [2, 'wait', false]);
  assert.deepEqual(stepAndState([run('reviewer', 'done', 90, 80), run('executor', 'done', 50, 40)]), [1, 'wait', false], 'a plan review');
  assert.deepEqual(stepAndState([fixed[0], run('reviewer', 'stopped', 70, 60), fixed[2]]), [1, 'wait', false], 'the review never finished');

  const s = snapshotOf({ runs: fixed, files: CHANGED });
  const said = (language) => plan(s, {}, { language }).suggestions.find((x) => x.item === 'TASK-1');
  assert.equal(said('en').action, 'start-review');
  assert.match(said('en').reason, /^Review again on Sonnet: the fix after the last review is done/);
  assert.match(said('ar').reason, /^إعادة المراجعة على Sonnet: انتهى الإصلاح بعد المراجعة السابقة/);
  assert.equal(first({ runs: fixed, files: CHANGED, one: { status: 'Done' } }), undefined, 'Done clears it');
  const plain = plan(snapshotOf({ runs: fixed.slice(0, 1), files: CHANGED }), {}, { language: 'en' }).suggestions.find((x) => x.item === 'TASK-1');
  assert.match(plain.reason, /^Review on Sonnet: the build is done/);
});

test('score: the time left after a fix counts its second review', () => {
  assert.equal(remainingMinutes('start-fix', 'sonnet', {}), remainingMinutes('start-build', 'sonnet', {}));
  assert.ok(remainingMinutes('start-fix', 'sonnet', {}) > DEFAULT_MINUTES['build|sonnet'] + DEFAULT_MINUTES['review|sonnet'] + DEFAULT_MINUTES.gateFull);
});

test('no row: a To Do task whose worktree changed nothing is still to be built, and its open dependency holds it', () => {
  const runs = [run('executor', 'done', 60, 30)];
  const held = first({ runs, one: DEPENDS });
  assert.deepEqual([held.action, held.blocked], ['start-build', HELD]);
  const r = plan(snapshotOf({ runs, one: DEPENDS }), {}, { language: 'en' });
  assert.ok(r.deferred.some((d) => d.item === 'TASK-1' && d.code === 'deps') && !r.suggestions.some((x) => x.item === 'TASK-1'));
  const free = first({ runs, one: DEPENDS, two: { status: 'Done' } });
  assert.deepEqual([free.action, free.blocked], ['start-build', undefined]);
  assert.equal(first({ runs, files: new Map([['TASK-1', []]]) }).action, 'start-build', 'an unchanged worktree');
  assert.equal(first({ runs, files: CHANGED }).action, 'start-review', 'changed files: it was built');
});

test('no row: an open dependency holds a review and a fix back too, unless the coordinator said the task waits on nothing', () => {
  for (const [status, action] of [['done', 'start-review'], ['failed', 'start-fix']]) {
    const runs = [run('executor', status, 60, 30)];
    const held = first({ runs, files: CHANGED, one: DEPENDS });
    assert.deepEqual([held.action, held.blocked], [action, HELD]);
    const none = first({ runs: [{ ...runs[0], waitsOnNothing: true }], files: CHANGED, one: DEPENDS });
    assert.deepEqual([none.action, none.blocked], [action, undefined]);
    assert.equal(first({ runs, files: CHANGED, one: DEPENDS, two: { status: 'Done' } }).blocked, undefined);
  }
});

test('with a row: the row decides what the task waits on, its backlog dependencies do not hold a review', () => {
  const row = { id: 'TASK-1', step: 1, state: 'wait', since: at(30) };
  const input = { runs: [run('executor', 'done', 60, 30)], one: { status: 'In Progress', ...DEPENDS } };
  assert.equal(first({ ...input, rows: [row] }).blocked, undefined, 'the row names no wait');
  assert.deepEqual(first({ ...input, rows: [{ ...row, waitingOn: 'TASK-2' }] }).blocked, HELD);
});

test('a finished planner or researcher and a stopped builder never lead to a review', () => {
  for (const status of ['To Do', 'In Progress']) {
    for (const role of ['planner', 'researcher']) assert.equal(first({ runs: [run(role, 'done', 60, 30)], files: CHANGED, one: { status } }).action, 'start-build', `${role}, ${status}`);
    assert.equal(first({ runs: [run('executor', 'stopped', 60, 30)], files: CHANGED, one: { status } }).action, 'start-build', `stopped, ${status}`);
  }
});

test('a review that asked for changes sends the task back to the build step as a fix; a later passing review moves it on', () => {
  const asked = [run('executor', 'done', 90, 80), run('reviewer', 'done', 70, 60, { verdict: 'changes' })];
  assert.deepEqual(stepAndState(asked), [0, 'wait', false]);
  const item = first({ runs: asked, files: CHANGED });
  assert.deepEqual([item.action, item.failedStage], ['start-fix', 'review']);
  const fixed = [...asked, run('executor', 'done', 50, 40)];
  assert.deepEqual(stepAndState(fixed), [1, 'wait', true]);
  assert.deepEqual(stepAndState([...fixed, run('reviewer', 'done', 30, 20, { verdict: 'pass' })]), [2, 'wait', false]);
});

test('a fix run that was stopped, failed or went silent is still a fix', () => {
  const asked = [run('executor', 'done', 90, 80), run('reviewer', 'done', 70, 60, { verdict: 'changes' })];
  for (const status of ['stopped', 'silent', 'working', 'failed']) {
    for (const runs of [[...asked, run('executor', status, 50, 40)], [...asked, run('executor', 'stopped', 50, 40), run('executor', status, 30, 20)]]) {
      const stage = stageFromRuns(runs);
      assert.deepEqual([stage.step, stage.fix], [0, true], status);
      assert.equal(first({ runs, files: CHANGED }).action, 'start-fix', status);
    }
  }
  // without a review that asked for changes, or once a fix was finished, a stopped or silent builder is no fix
  assert.equal(stageFromRuns([run('executor', 'silent', 50, 40)]), null);
  assert.equal(stageFromRuns([...asked, run('executor', 'done', 50, 40), run('executor', 'stopped', 30, 20)]).fix, false);
  assert.equal(stageFromRuns([asked[0], run('reviewer', 'done', 70, 60, { verdict: 'pass' }), run('executor', 'stopped', 50, 40)]).fix, false);
});

test('a reviewer that went silent leaves the task waiting at review', () => {
  for (const status of ['silent', 'working']) assert.deepEqual(stepAndState([run('executor', 'done', 200, 190), run('reviewer', status, 180, 90)]), [1, 'wait', false], status);
  assert.equal(first({ runs: [run('executor', 'done', 200, 190), run('reviewer', 'silent', 180, 90)], files: CHANGED }).action, 'start-review');
});

// ---------- the rows the server builds ----------

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('server rows: the same rule, and the suggestions follow them', async (t) => {
  const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const row = (id, role, status, n, started, ended, extra = {}) => ({ id, role, status, task: `TASK-${n}`, note: id, model: 'sonnet', startedAt: ago(started), updatedAt: ago(ended), endedAt: ago(ended), lastActivity: ago(ended), ...extra });
  const agents = [
    row('plan-1', 'planner', 'done', 1, 60, 30),
    row('research-2', 'researcher', 'done', 2, 60, 30),
    row('exec-3', 'executor', 'stopped', 3, 60, 30),
    row('exec-4', 'executor', 'done', 4, 60, 5), row('review-4', 'reviewer', 'done', 4, 30, 10),
    row('exec-5', 'executor', 'done', 5, 90, 80), row('review-5', 'reviewer', 'done', 5, 70, 60), row('fix-5', 'executor', 'done', 5, 50, 40),
    row('exec-6', 'executor', 'done', 6, 60, 40), row('review-6', 'reviewer', 'done', 6, 30, 20), row('job-gate-6', 'executor', 'done', 6, 10, 5, { kind: 'job', model: '' }),
    row('exec-7', 'executor', 'done', 7, 60, 30, { waitingOn: 'none' }),
    row('exec-8', 'executor', 'done', 8, 60, 30),
    row('plan-9', 'planner', 'working', 9, 10, 1),
    row('exec-10', 'executor', 'done', 10, 60, 40), row('review-10', 'reviewer', 'done', 10, 30, 20), row('research-10', 'researcher', 'working', 10, 10, 1),
    row('exec-11', 'executor', 'done', 11, 60, 40), row('job-11', 'executor', 'working', 11, 10, 1, { kind: 'job', model: '' }),
    row('exec-12', 'executor', 'done', 12, 60, 40), row('review-12', 'reviewer', 'done', 12, 30, 20, { verdict: 'changes' }),
    row('exec-13', 'executor', 'done', 13, 200, 190),
    // recorded by hand (no transcript) and quiet past the limit: presumed gone
    row('review-13', 'reviewer', 'working', 13, 180, 90, { endedAt: undefined, lastActivity: undefined }),
  ];
  const dependsOn3 = (n) => (n === 7 || n === 8 ? '[TASK-3]' : '[]');
  const files = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => [`backlog/tasks/task-${n} - Work-${n}.md`, `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\ndependencies: ${dependsOn3(n)}\n---\n\n## Description\n\nwork\n`]));
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port, language: 'en' }, files });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((a) => [a.id, a]))));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await (await fetch(`${base}/api/state`)).json();
  const rows = Object.fromEntries(state.pipeline.rows.map((r) => [r.id, r]));
  const where = (n) => [rows[`TASK-${n}`].step, rows[`TASK-${n}`].state, Boolean(rows[`TASK-${n}`].rereview)];
  assert.deepEqual(where(1), [0, 'wait', false], 'only planned');
  assert.deepEqual(where(2), [0, 'wait', false], 'only researched');
  assert.deepEqual(where(3), [0, 'wait', false], 'its builder was stopped');
  assert.equal(rows['TASK-3'].stopped, true);
  assert.deepEqual(where(4), [2, 'wait', false], 'the builder row closed after the review');
  assert.deepEqual(where(5), [1, 'wait', true], 'fixed after its review');
  assert.deepEqual(where(6), [2, 'wait', false], 'a job ended after the review');
  assert.deepEqual([rows['TASK-7'].waitingOn, rows['TASK-8'].waitingOn], [undefined, 'TASK-3']);
  assert.deepEqual([9, 10, 11].map(where), [[0, 'wait', false], [2, 'wait', false], [1, 'wait', false]], 'a planner, a researcher and a job build nothing');
  assert.deepEqual([9, 10, 11].map((n) => [rows[`TASK-${n}`].agent, rows[`TASK-${n}`].also.map((a) => a.id)]), [[null, ['plan-9']], [null, ['research-10']], [null, ['job-11']]], 'still shown under the row');
  assert.deepEqual(where(12), [0, 'wait', false], 'the review asked for changes');
  assert.deepEqual(where(13), [1, 'wait', false], 'its reviewer went silent');
  assert.equal(state.workers.find((w) => w.name === 'review-13').status, 'silent');
  assert.equal(state.workers.find((w) => w.name === 'job-gate-6').kind, 'job');
  assert.equal(state.workers.find((w) => w.name === 'exec-7').waitsOnNothing, true);

  const schedule = await (await fetch(`${base}/api/schedule`)).json();
  const listed = [...schedule.suggestions, ...schedule.deferred];
  const actionOf = (n) => (listed.find((x) => x.item === `TASK-${n}`) || {}).action;
  assert.deepEqual([1, 2, 3, 5, 7, 8].map(actionOf), ['start-build', 'start-build', 'start-build', 'start-review', 'start-review', 'start-review']);
  assert.deepEqual([4, 6].map(actionOf), [undefined, undefined], 'a local task has nothing after its review');
  assert.deepEqual([9, 10, 11].map(actionOf), [undefined, undefined, undefined], 'someone is on it: nothing to start');
  assert.deepEqual([12, 13].map(actionOf), ['start-fix', 'start-review']);
  // read from the snapshot, not the plan: on a busy machine the plan defers everything for the load
  const blocked = Object.fromEntries(buildSnapshot(state, { now: Date.now() }).items.map((i) => [i.id, i.blocked && i.blocked.detail.waitingFor]));
  assert.deepEqual([blocked['TASK-7'], blocked['TASK-8']], [undefined, ['TASK-3']]);
});
