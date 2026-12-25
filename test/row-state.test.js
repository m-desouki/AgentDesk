// What the server says of a task beside its step: ready for the release (lib/task-stage.js isReadyForRelease), a card about it that waits
// for the owner, and the usual time of a run on Console credit (lib/credit-times.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { git, makeProject, runScript, startScript, waitFor } = require('./helpers');
const { isReadyForRelease } = require('../plugin/monitor/lib/task-stage');
const { creditTimes } = require('../plugin/monitor/lib/credit-times');
const { creditRows } = require('../plugin/monitor/lib/credit-rows');
const { expectedTagOf, isExpectedMs } = require('../plugin/monitor/lib/expected-time');

const MIN = 60 * 1000;
const ago = (minutes) => new Date(Date.now() - minutes * MIN).toISOString();
const run = (id, role, started, extra = {}) => ({ id, role, status: 'done', model: 'sonnet', startedAt: ago(started), endedAt: ago(started - 5), updatedAt: ago(started - 5), ...extra });
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('ready for the release: only with a good verdict on record and nothing but the way out left', () => {
  const build = run('exec', 'executor', 60);
  const passed = run('review', 'reviewer', 30, { verdict: 'pass' });
  const isReady = (row, runs = [build, passed]) => isReadyForRelease({ row: { state: 'wait', local: false, ...row }, runs });
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((step) => isReady({ step })), [false, false, true, true, true, false], 'after its gate: the merge, the full gate and the deploy');
  assert.deepEqual([1, 2].map((step) => isReady({ step, local: true })), [false, true], 'a task with no branch has no gate of its own');
  assert.equal(isReady({ step: 3 }, [build, run('review', 'reviewer', 30)]), false, 'a review with no verdict proves nothing');
  assert.equal(isReady({ step: 3 }, [build, run('review', 'reviewer', 30, { verdict: 'changes' })]), false);
  assert.equal(isReady({ step: 3 }, [build, passed, run('fix', 'executor', 10)]), false, 'built again after the review');
  assert.equal(isReady({ step: 3 }, []), false);
  for (const change of [{ state: 'run' }, { state: 'fail' }, { stopped: true }, { staleGate: { commit: 'a', head: 'b' } }]) assert.equal(isReady({ step: 4, ...change }), false, JSON.stringify(change));
  assert.deepEqual([true, false].map((hasWayLeft) => isReadyForRelease({ row: { state: 'done', step: 6 }, hasWayLeft })), [true, false], 'a Done task: only while its way out is known to be open');
});

test('a result on credit is ready for the release once the second model found it good and nothing changed after that', () => {
  const rowOf = (more) => creditRows({ rows: [], results: [{ task: 'TASK-1', at: ago(9), endedAt: ago(5), closedAt: '', outcome: 'done', verdict: 'good', ...more }], tasks: new Map([['TASK-1', { id: 'TASK-1', title: 'x', status: 'To Do' }]]), waiting: new Set(['TASK-1']) })[0];
  assert.equal(rowOf({}).ready, true);
  for (const more of [{ verdict: 'changes' }, { verdict: 'unsure' }, { verdict: undefined, notReviewed: 'cap' }, { isFixUnreviewed: true }, { outcome: 'unknown' }, { outcome: 'cap' }]) assert.equal(rowOf(more).ready, undefined, JSON.stringify(more));
  const before = { id: 'TASK-1', state: 'wait', step: 1, ready: true };
  const [after] = creditRows({ rows: [before], results: [{ task: 'TASK-1', at: ago(9), endedAt: ago(5), closedAt: '', outcome: 'done', verdict: 'changes' }], tasks: new Map([['TASK-1', { id: 'TASK-1' }]]), waiting: new Set(['TASK-1']) });
  assert.equal(after.ready, undefined, 'what was ready before this run is not ready after it');
});

test('the usual time of a run on credit: the same model and kind from three runs on, else all of them, else nothing', () => {
  const past = (model, kind, minutes, more = {}) => ({ model, kind, at: ago(100), endedAt: new Date(Date.parse(ago(100)) + minutes * MIN).toISOString(), outcome: 'done', ...more });
  assert.deepEqual(creditTimes([]), { byKind: {}, all: null });
  assert.deepEqual(creditTimes(undefined), { byKind: {}, all: null });
  assert.deepEqual(creditTimes([past('sonnet', 'build', 4), past('sonnet', 'build', 6)]), { byKind: {}, all: null }, 'two runs say nothing');
  const round = ({ byKind, all }) => ({ byKind: Object.fromEntries(Object.entries(byKind).map(([key, { n, ms }]) => [key, [n, Math.round(ms / MIN)]])), all: all && [all.n, Math.round(all.ms / MIN)] });
  const runs = [past('sonnet', 'build', 4), past('sonnet', 'build', 6), past('sonnet', undefined, 20), past('opus', 'review', 2), past('sonnet', 'build', 90, { outcome: 'timeout' }), past('sonnet', 'build', 90, { outcome: 'owner' }), past('sonnet', 'build', 0), { model: 'sonnet', kind: 'build', outcome: 'done', at: ago(9) }];
  assert.deepEqual(round(creditTimes(runs)), { byKind: { 'sonnet|build': [3, 6] }, all: [4, 5] }, 'a run with no kind is a build; one that failed, was stopped or has no end is no measure');
});

test('a task on credit that waited: neither the pause nor a run that the service cut off, nor the rest after it, is a usual time', () => {
  const past = (id, minutes, more = {}) => ({ id, model: 'sonnet', kind: 'build', at: ago(100), endedAt: new Date(Date.parse(ago(100)) + minutes * MIN).toISOString(), outcome: 'done', files: 2, ...more });
  const whole = [past('a', 6), past('b', 6), past('c', 6)];
  const cut = [past('d', 1, { outcome: 'network', files: 1 }), past('d2', 1, { of: 'd', outcome: 'overloaded', files: 0 }), past('d3', 1, { of: 'd' })];
  assert.deepEqual(creditTimes([...whole, ...cut]).all, { n: 3, ms: 6 * MIN }, 'the rest of a run is no whole run');
  const anew = [past('e', 1, { outcome: 'network', files: 0 }), past('e2', 8, { of: 'e' }), past('e3', 7, { of: 'e', kind: 'review' })];
  assert.equal(creditTimes([...whole, ...anew]).byKind['sonnet|build'].n, 4, 'one that began anew is');
  assert.equal(creditTimes([...cut, past('d4', 7, { of: 'd' }), ...whole]).all.n, 4, 'and so is what comes after the rest');
});

test('the time in a description: whole minutes from 1 to 360, taken out of the text; anything else stays', () => {
  assert.deepEqual(expectedTagOf('Fix the total [~45m] on the page'), { description: 'Fix the total on the page', expectedMs: 45 * MIN });
  for (const text of ['Fix [~0m] it', 'Fix [~400m] it', 'Fix [~2h] it', '']) assert.deepEqual(expectedTagOf(text), { description: text, expectedMs: 0 });
  assert.deepEqual([60000, 360 * MIN, 0, 61000, 361 * MIN, '60000'].map(isExpectedMs), [true, true, false, false, false, false]);
});

test('the server: ready, waiting for the owner, and Done with its branch still outside main', { skip: process.platform === 'win32' && 'runs git in a project in the temp folder and starts the server, which uses ps' }, async (t) => {
  const port = await freePort();
  const task = (n, status) => [`backlog/tasks/task-${n} - Work-${n}.md`, `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\ndependencies: []\n---\n\n## Description\n\nwork\n`];
  const project = makeProject({ withGit: true, config: { port, language: 'en' }, files: Object.fromEntries([task(1, 'In Progress'), task(2, 'In Progress'), task(3, 'In Progress'), task(4, 'Done'), task(5, 'Done'), task(6, 'Done')]) });
  for (const n of [4, 5, 6]) {
    git(project.root, 'checkout', '-q', '-b', `task-${n}`);
    git(project.root, 'commit', '-q', '--allow-empty', '-m', `TASK-${n} work`);
    git(project.root, 'checkout', '-q', 'main');
  }
  git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task-5', 'task-5');
  const agents = [1, 2, 3, 4, 5, 6].flatMap((n) => [run(`exec-${n}`, 'executor', n === 6 ? 20 : 60, { task: `TASK-${n}` }), ...(n === 6 ? [] : [run(`review-${n}`, 'reviewer', 30, { task: `TASK-${n}`, ...(n === 2 ? {} : { verdict: 'pass' }) })])]);
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((one) => [one.id, one]))));
  const opened = runScript(project, 'card.js', ['action-open', JSON.stringify({ id: 'try-it', title: 'TASK-3: try it on a phone', detail: 'Open the page on a phone and say what you see.' })]);
  assert.equal(opened.status, 0, opened.stderr);
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const rowsNow = async () => { try { return (await (await fetch(`${base}/api/state`)).json()).pipeline.rows; } catch { return null; } };
  const rows = await waitFor(async () => { const now = await rowsNow(); return now?.length === 6 && now; }, { what: 'the six rows', timeoutMs: 20000 });
  const said = Object.fromEntries(rows.map((row) => [row.id, [row.state, Boolean(row.ready), Boolean(row.asks), row.unreviewed]]));
  assert.deepEqual(said, { 'TASK-1': ['wait', true, false, undefined], 'TASK-2': ['wait', false, false, undefined], 'TASK-3': ['wait', true, true, undefined], 'TASK-4': ['done', true, false, undefined], 'TASK-5': ['done', false, false, undefined], 'TASK-6': ['done', true, false, 'branch'] }, 'TASK-6 is Done and nobody reviewed it: ready, and no review is claimed');
});
