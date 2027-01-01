// The scheduler (lib/scheduler), the list «Ready now»: its order, the fold, what holds an item, the load warning, the inputs from the
// monitor's state, the coordinator's copy (monitor_status), the log with its three numbers, old projects and the endpoints.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { makeProject, startScript, runScript, projectEnv, waitFor, tmpDir, git, freshPort } = require('./helpers');
const { readyList, compactList } = require('../plugin/monitor/lib/scheduler/ready');
const { buildSnapshot, durationsOf } = require('../plugin/monitor/lib/scheduler/inputs');
const { priorityOf, areasOf } = require('../plugin/monitor/lib/scheduler/rules');
const { awaitingReview } = require('../plugin/monitor/lib/scheduler/credit-fit');
const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
const { LOG_FILE, append, readLog } = require('../plugin/monitor/lib/scheduler/ready-log');
const { readyStats } = require('../plugin/monitor/ready-stats');
const { loadConfig } = require('../plugin/monitor/lib/config');

const NOW = Date.parse('2026-11-20T12:00:00Z');
const MIN = 60000;
const HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
const GATED = { fast: [{ task: 'TASK-90', seconds: 60, at: ago(48 * HOUR) }] }; // the project has recorded a gate
const task = (n, extra = {}) => ({ id: `TASK-${n}`, title: `Work ${n}`, status: 'To Do', labels: [], dependencies: [], created_date: ago(30 * MIN), ...extra });
const row = (n, step, state = 'wait', extra = {}) => ({ id: `TASK-${n}`, step, state, since: ago(10 * MIN), ...extra });
const worker = (n, extra = {}) => ({ name: `exec-${n}`, role: 'executor', status: 'working', active: true, model: 'claude-sonnet-5-6', taskId: `TASK-${n}`, startedAt: ago(5 * MIN), lastActivity: ago(MIN), ...extra });
const listOf = ({ tasks, rows = [], workers = [], machine = {}, extra = {}, config = {} }) => readyList(buildSnapshot(
  { tasks, workers, pipeline: { rows }, machine: { one: 2, cores: 10, gateIds: [], ...machine } },
  { now: NOW, gateRuns: GATED, ...extra },
), config);
const names = (lines) => lines.map((line) => `${line.item}:${line.action}`);
const holdOf = (list, n) => (list.waiting.find((line) => line.item === `TASK-${n}`) || {}).hold;

test('a task whose result never reached the owner is not listed to be built, nor given to the coordinator', () => {
  const lost = { agentId: 'a1', at: ago(HOUR) };
  const list = listOf({ tasks: [task(1, { resultUndelivered: lost }), task(2), task(3, { resultUndelivered: lost })], rows: [row(3, 1)] });
  // only the build is held back: what is left of TASK-3 goes on
  assert.deepEqual(names([...list.ready, ...list.idle, ...list.waiting]).sort(), ['TASK-2:start-build', 'TASK-3:start-review']);
  assert.ok(!compactList(list).ready.some((line) => line.startsWith('TASK-1:')));
});

// ---------- the expected finish counts only the stages the project has ----------

// A scheduler over one project: its monitor.json and the records in its state folder.
const etaProject = ({ config = {}, records = {}, rows = [row(1, 2)], gateIds = [] } = {}) => {
  const loaded = loadConfig({ cwd: makeProject({ config }).root, env: {} });
  const stateDir = tmpDir();
  const record = (name, value) => fs.writeFileSync(path.join(stateDir, name), JSON.stringify(value));
  for (const [name, value] of Object.entries(records)) record(name, value);
  const state = { tasks: [task(1)], workers: [], pipeline: { rows }, machine: { one: 1, cores: 10, gateIds } };
  const scheduler = createScheduler({ stateDir, config: loaded.scheduler, gate: loaded.gate, deploy: loaded.deploy, mainBranch: 'main', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: false, agents: 2, paused: false }), writeEnabled: false });
  const eta = async () => (await scheduler.current({ fresh: true })).eta;
  const kinds = async () => ((await eta()).stages || []).map((stage) => stage.kind);
  return { eta, kinds, record, list: () => scheduler.current({ fresh: true }) };
};
const DEPLOYED = { deployedAt: ago(HOUR), commit: 'abc1234', history: [] };

test('expected finish: a project with neither a gate nor a deploy counts the merge only', async () => {
  const project = etaProject({ records: { 'deploy.json': { history: [] }, 'checks.json': {} } });
  assert.deepEqual(await project.kinds(), ['merge']);
  assert.equal((await project.eta()).minutes, 0.5);
  assert.deepEqual(await etaProject({ rows: [row(1, 4)] }).eta(), { idle: true }, 'merged: nothing is left to time');
});

test('expected finish: a gate only, set up or on record or running, and no deploy', async () => {
  const gated = ['gateFast', 'merge', 'main'];
  assert.deepEqual(await etaProject({ config: { gate: { lanes: { full: { command: 'make check' } } } } }).kinds(), gated);
  assert.deepEqual(await etaProject({ records: { 'gate-runs.json': GATED } }).kinds(), gated);
  assert.deepEqual(await etaProject({ records: { 'checks.json': { 'TASK-9': { result: 'passed' } } } }).kinds(), gated);
  assert.deepEqual(await etaProject({ gateIds: ['TASK-9'] }).kinds(), gated);
});

test('expected finish: a gate and a deploy, set up or on record', async () => {
  const all = ['gateFast', 'merge', 'main', 'deploy'];
  assert.deepEqual(await etaProject({ records: { 'gate-runs.json': GATED, 'deploy.json': DEPLOYED } }).kinds(), all);
  assert.deepEqual(await etaProject({ records: { 'gate-runs.json': GATED }, config: { deploy: { backupPattern: 'backup-{stamp}' } } }).kinds(), all);
});

test('expected finish: the deploy counts once the first one is recorded', async () => {
  const project = etaProject({ records: { 'deploy.json': { history: [] } } });
  assert.deepEqual(await project.kinds(), ['merge']);
  project.record('deploy.json', DEPLOYED);
  assert.deepEqual(await project.kinds(), ['merge', 'deploy']);
});

// ---------- beside the agents: runs on the owner's Console credit ----------

test('a task a run on Console credit is on is not listed, its area is taken, and it is no heavy agent', () => {
  const tasks = [task(1, { labels: ['area:cart'] }), task(2, { labels: ['area:cart'] }), task(3)];
  const free = listOf({ tasks });
  const list = listOf({ tasks, workers: [{ name: 'credit-ab12cd34', role: 'executor', status: 'working', active: true, credit: true, model: 'sonnet', taskId: 'TASK-1' }] });
  assert.ok(names(free.ready).includes('TASK-1:start-build'));
  assert.deepEqual(names(list.ready), ['TASK-3:start-build']);
  assert.deepEqual([holdOf(list, 2).code, holdOf(list, 2).on, holdOf(list, 1), list.room.heavy.running], ['area', ['TASK-1'], undefined, 0]);
});

test('a result on credit that nobody has looked at is not ready but held, until an agent takes the task over or its worktree is gone', () => {
  const at = ago(20 * MIN);
  const left = [{ task: 'TASK-1', at }, { task: 'TASK-2', at: '' }];
  const run = worker(1, { name: 'credit-ab12cd34', credit: true, active: false, status: 'done', startedAt: at });
  const reviewer = (extra) => worker(1, { name: 'rev-1', role: 'reviewer', ...extra });
  assert.deepEqual([...awaitingReview(left, [run])], ['TASK-1', 'TASK-2']);
  assert.deepEqual([...awaitingReview(left, [run, reviewer({ startedAt: ago(40 * MIN) })])], ['TASK-1', 'TASK-2'], 'an agent from before the run has not seen it');
  assert.deepEqual([...awaitingReview(left, [run, reviewer({ startedAt: ago(5 * MIN) })])], ['TASK-2']);
  assert.deepEqual([...awaitingReview([], [run])], []);

  const tasks = [task(1), task(2), task(3), task(4, { dependencies: ['TASK-1'] })];
  const list = listOf({ tasks, workers: [run], extra: { onCredit: ['TASK-3'], creditResults: new Set(['TASK-1', 'TASK-2']) } });
  assert.deepEqual([names(list.ready), holdOf(list, 1), holdOf(list, 2), holdOf(list, 3), holdOf(list, 4).code], [[], { code: 'credit' }, { code: 'credit' }, undefined, 'deps']);
  assert.match(compactList(list).waiting.join('\n'), /TASK-1: review waits on you: it is a result from the owner's Console credit, see consoleCredit/);
  const reviewed = listOf({ tasks: [task(1)], workers: [run, reviewer({ active: false, status: 'done', startedAt: ago(5 * MIN) })], extra: { changed: new Set(['TASK-1']) } });
  assert.deepEqual(names(reviewed.ready), ['TASK-1:task-gate'], 'the usual way after the review');
  assert.deepEqual(names(listOf({ tasks: [task(1)], workers: [run] }).ready), ['TASK-1:start-build'], 'thrown away: ready again');
});

test('the list follows the end of a run at once, before the state has it', async () => {
  const at = ago(5 * MIN);
  const state = { tasks: [task(1)], workers: [worker(1, { credit: true, startedAt: at })], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  let now = { isOn: true, running: [{ task: 'TASK-1' }], left: [] };
  const scheduler = createScheduler({ stateDir: tmpDir(), config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: false, agents: 2, paused: false }), beside: () => now, writeEnabled: false });
  const list = async () => { const { ready, waiting } = await scheduler.current(); return [names(ready), waiting.map((line) => line.hold.code)]; };
  assert.deepEqual(await list(), [[], []]);
  now = { isOn: true, running: [], left: [{ task: 'TASK-1', at }] };
  assert.deepEqual(await list(), [[], ['credit']]);
});

test('a worktree that git may not be asked about counts as one that holds work', async () => {
  const state = { tasks: [task(1)], workers: [worker(1, { active: false, status: 'done', startedAt: ago(5 * MIN) })], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const doable = async (git) => names((await createScheduler({ stateDir: tmpDir(), config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', getState: async () => state, git, listWorktrees: async () => [{ path: '/w/credit-TASK-1-0a1b2c3d', branch: 'TASK-1' }], mainMerges: async () => [], workSettings: () => ({ parallel: false, agents: 2, paused: false }), beside: () => ({ isOn: false, running: [], left: [] }), writeEnabled: false }).current()).idle);
  assert.deepEqual([await doable(async () => null), await doable(async () => '')], [['TASK-1:start-review'], ['TASK-1:start-build']]);
});

test('monitor_status says which tasks run on the credit and what waits for review, and counts no agent for them', async () => {
  const state = { tasks: [task(1)], workers: [], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const facts = async (beside) => createScheduler({ stateDir: tmpDir(), config: loadConfig({ cwd: makeProject({}).root, env: {} }).scheduler, mainBranch: 'main', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: true, agents: 2, paused: true }), beside, writeEnabled: false }).next();
  const said = await facts(() => ({ isOn: true, next: ['TASK-3'], unlabelled: 2, running: [{ task: 'TASK-1' }], left: [{ task: 'TASK-2', worktree: '/w/credit-TASK-2-ab', branch: 'credit/task-2-ab', outcome: 'done' }] }));
  assert.deepEqual([said.ready, said.room.agents.startsWith('0 of 2'), said.consoleCredit.length], [[], true, 4]);
  assert.match(said.consoleCredit[0], /^TASK-1: a run .* start no agent on it$/);
  assert.match(said.consoleCredit[1], /^TASK-3: labelled credit-ok, .* leave them to it$/);
  assert.match(said.consoleCredit[2], /^2 ready tasks have no credit-ok label/);
  assert.match(said.consoleCredit[3], /^TASK-2: .*waits for your review, uncommitted, in "\/w\/credit-TASK-2-ab" on branch credit\/task-2-ab$/);
  const held = await facts(() => ({ isOn: true, tooDear: ['TASK-6'], wrongLabel: ['TASK-7'], reviewsFile: '/s/credit-reviews.json', running: [], left: [{ id: 'ab', task: 'TASK-2', worktree: '/w/x', branch: 'credit/task-2-ab', outcome: 'done', isCommitted: true, spentUsd: 1.2, verdict: 'changes', reviewedBy: 'opus', findings: 1 }] }));
  assert.match(held.consoleCredit.join('\n'), /^TASK-6: .*owner's limit does not cover.*\nTASK-7: an unknown model label.*\nTASK-2: .*\(done, our estimate \$1\.20\).*, committed, in .*A second run \(Opus\) looked at it: changes, 1 finding in .*credit-reviews\.json.* under ab\. That is an opinion and approves nothing$/);
  const shared = await facts(() => ({ isOn: true, atOnce: 3, next: ['TASK-3'], yours: ['TASK-4', 'TASK-5'], share: { ofTen: 3, credit: 2, started: 10 }, running: [], left: [] }));
  assert.match(shared.consoleCredit.join('\n'), /^the owner wants 3 of every 10 .* of the last 10 started, 2 were on credit.*\nTASK-3: .* when their turn in the share comes, at most 3 at once beside your agents; leave them to it\nTASK-4, TASK-5: .* yours to start$/);
  const left = [1, 2, 3, 4, 5, 6].map((n) => ({ task: `TASK-${n}`, worktree: `/w/${n}`, branch: `credit/${n}`, outcome: 'done' }));
  const full = await facts(() => ({ isOn: true, isHeld: true, running: [], left }));
  assert.match(full.consoleCredit[0], /^credit work is held until results are reviewed: 6 wait for review \(TASK-1, TASK-2, TASK-3, TASK-4, TASK-5, TASK-6\)\. .*until its worktree is removed.*remove the worktree$/);
  assert.equal('consoleCredit' in await facts(() => ({ isOn: false, running: [], left: [] })), false);
});

// ---------- order ----------

test('order: the step first (closest to done, the deploy last), then priority, then how many wait on it, then who waited longest', () => {
  const steps = listOf({
    tasks: [1, 2, 3, 4, 5, 6].map((n) => task(n, { status: 'In Progress', priority: n === 1 ? 'high' : 'low' })),
    rows: [row(2, 1), row(3, 2), row(4, 3), row(5, 4), row(6, 5, 'wait', { commit: 'abc12345' })],
  });
  assert.deepEqual(names(steps.ready), ['MAIN:main-gate', 'TASK-4:merge', 'TASK-3:task-gate', 'TASK-2:start-review', 'TASK-1:start-build', 'DEPLOY:deploy']);

  const one = listOf({ tasks: [
    task(1, { created_date: ago(5 * HOUR) }), task(2, { priority: 'low', created_date: ago(5 * HOUR) }), task(3, { created_date: ago(2 * HOUR) }), task(4, { priority: 'high', created_date: ago(HOUR) }),
    task(5, { created_date: ago(HOUR) }), task(6, { dependencies: ['TASK-5'] }), task(7, { dependencies: ['TASK-5'] }),
  ] });
  assert.deepEqual(names(one.ready), ['TASK-4:start-build', 'TASK-5:start-build', 'TASK-1:start-build', 'TASK-3:start-build', 'TASK-2:start-build']);
  assert.equal(one.ready[1].dependents, 2);
});

test('a failed step is listed as a fix at the step that broke; one fix covers a failed MAIN gate, the other tasks wait for it', () => {
  const list = listOf({ tasks: [1, 2, 3, 4, 5].map((n) => task(n, { status: 'In Progress' })), rows: [row(1, 3, 'fail'), row(2, 4, 'fail'), row(3, 4, 'fail'), row(4, 0, 'fail'), row(5, 5, 'fail')] });
  assert.deepEqual(list.ready.map((l) => [l.item, l.action, l.failedStage]), [['TASK-5', 'start-fix', 'deploy'], ['TASK-2', 'start-fix', 'main'], ['TASK-1', 'start-fix', 'merge'], ['TASK-4', 'start-fix', 'build']]);
  assert.deepEqual(holdOf(list, 3), { code: 'deps', on: ['TASK-2'] });
});

// ---------- the fold ----------

test('the fold: over 6 hours without a move, a task with no agent rows included; a finished dependency or a merge starts the clock again', () => {
  const old = { created_date: ago(3 * 24 * HOUR) };
  const list = listOf({
    tasks: [task(1, old), task(2, { created_date: ago(5 * HOUR) }), task(3, { ...old, updated_date: ago(HOUR) }), task(4, { ...old, dependencies: ['TASK-5'] }), task(5, { status: 'Done', updated_date: ago(20 * MIN) }), task(6, { ...old, status: 'In Progress' }), task(7, { ...old, status: 'In Progress' })],
    rows: [row(6, 1, 'wait', { since: ago(9 * HOUR) }), row(7, 4, 'wait', { since: '' })],
    workers: [worker(6, { active: false, status: 'done', startedAt: ago(10 * HOUR), lastActivity: ago(9 * HOUR) })],
    extra: { mergedAt: new Map([['TASK-7', ago(30 * MIN)]]) },
  });
  assert.deepEqual(names(list.idle), ['TASK-6:start-review', 'TASK-1:start-build']);
  assert.deepEqual(names(list.ready), ['MAIN:main-gate', 'TASK-2:start-build', 'TASK-3:start-build', 'TASK-4:start-build']);
  const all = listOf({ tasks: [task(1, old)] });
  assert.deepEqual([all.status, all.ready.length, all.idle.length], ['waiting', 0, 1]);
});

test('a bare Backlog.md date ("2026-11-20 05:30") is read as UTC, whatever the zone of the machine', () => {
  const list = listOf({ tasks: [task(1, { created_date: '2026-11-20 06:30' }), task(2, { created_date: '2026-11-20 05:30' })] });
  assert.deepEqual([names(list.ready), names(list.idle)], [['TASK-1:start-build'], ['TASK-2:start-build']]);
});

// ---------- holds ----------

test('holds: dependencies, the owner, a task set aside, a held merge; "waits on nothing" sets the dependencies aside', () => {
  const list = listOf({
    tasks: [task(1), task(2, { dependencies: 'TASK-1' }), task(3, { labels: ['needs-decision'] }), task(4, { deferred: true }), task(5, { status: 'In Progress', labels: ['hold'] }), task(6, { status: 'In Progress' }), task(7, { dependencies: ['TASK-1'] })],
    rows: [row(5, 3), row(6, 1, 'wait', { waitingOn: 'TASK-1' })],
    workers: [worker(7, { active: false, status: 'stopped', waitsOnNothing: true })],
  });
  assert.deepEqual(names(list.ready), ['TASK-1:start-build', 'TASK-7:start-build']);
  assert.deepEqual([2, 3, 4, 5, 6].map((n) => holdOf(list, n)), [{ code: 'deps', on: ['TASK-1'] }, { code: 'owner' }, { code: 'deferred' }, { code: 'held' }, { code: 'deps', on: ['TASK-1'] }]);
});

test('while the MAIN gate runs, merges and the next MAIN gate wait; builds and reviews do not', () => {
  const input = { tasks: [1, 2, 3].map((n) => task(n, { status: 'In Progress' })).concat(task(4)), rows: [row(1, 3), row(2, 4), row(3, 1)] };
  assert.deepEqual(names(listOf(input).ready), ['MAIN:main-gate', 'TASK-1:merge', 'TASK-3:start-review', 'TASK-4:start-build']);
  const busy = listOf({ ...input, machine: { gateIds: ['MAIN'] } });
  assert.deepEqual(names(busy.ready), ['TASK-3:start-review', 'TASK-4:start-build']);
  assert.deepEqual(names(busy.waiting), ['MAIN:main-gate', 'TASK-1:merge']);
  assert.deepEqual(busy.waiting.map((l) => l.hold.code), ['main', 'main']);
  assert.equal(busy.room.main.running, true);
  assert.equal(compactList(busy).room.mainGate, 'running');
  const queued = listOf({ ...input, machine: { gateIds: ['MAIN'], gateWaitIds: ['MAIN'] } });
  assert.deepEqual([queued.room.main.running, compactList(queued).room.mainGate, names(queued.waiting)], [true, 'waiting for its turn', names(busy.waiting)]);
});

test('areas come from labels only: a build waits for running work or an earlier ready build of its area, never for an idle one, and a review never does', () => {
  const area = { labels: ['area:search'] };
  const input = { tasks: [task(1, area), task(2, { ...area, priority: 'high' }), task(3, { labels: ['area:docs'] }), task(4, { ...area, status: 'In Progress' })], rows: [row(4, 1)] };
  const free = listOf(input);
  assert.deepEqual(names(free.ready), ['TASK-4:start-review', 'TASK-2:start-build', 'TASK-3:start-build']);
  assert.deepEqual(holdOf(free, 1), { code: 'area', on: ['TASK-2'], area: 'search' });
  const busy = listOf({ ...input, tasks: [...input.tasks, task(9, { ...area, status: 'In Progress' })], workers: [worker(9)] });
  assert.deepEqual([holdOf(busy, 1), holdOf(busy, 2)], [1, 2].map(() => ({ code: 'area', on: ['TASK-9'], area: 'search' })));
  const parked = listOf({ tasks: [task(1, area), task(2, { ...area, priority: 'high', created_date: ago(50 * HOUR) })] });
  assert.deepEqual([names(parked.ready), names(parked.idle)], [['TASK-1:start-build'], ['TASK-2:start-build']]);
});

test('gates: a project that never recorded one goes from the review to the merge and says so; a deploy needs a commit the MAIN gate passed', () => {
  const input = { tasks: [1, 2].map((n) => task(n, { status: 'In Progress' })), rows: [row(1, 2), row(2, 4)] };
  const none = listOf({ ...input, extra: { gateRuns: {} } });
  assert.deepEqual([names(none.ready), none.ready[0].noGate], [['TASK-1:merge'], true]);
  assert.deepEqual(names(listOf(input).ready), ['MAIN:main-gate', 'TASK-1:task-gate']);
  const deploy = (extra, checks) => listOf({ tasks: [task(3, { status: 'In Progress' })], rows: [row(3, 5, 'wait', extra)], extra: { checks } });
  assert.deepEqual(deploy({}, {}).waiting[0].hold, { code: 'noGatePassed' });
  const passed = deploy({}, { MAIN: { result: 'passed', commit: 'def56789aa' } }).ready[0];
  assert.deepEqual([passed.item, passed.commit, passed.covers], ['DEPLOY', 'def56789', ['TASK-3']]);
});

test('a project with no deploy, neither set up nor on record, lists no DEPLOY for its merged tasks', async () => {
  const records = { 'gate-runs.json': GATED, 'checks.json': { MAIN: { result: 'passed', commit: 'def56789aa' } }, 'deploy.json': { history: [] } };
  const listed = async (options) => {
    const list = await etaProject({ rows: [row(1, 5)], ...options }).list();
    return names([...list.ready, ...list.idle, ...list.waiting]);
  };
  assert.deepEqual(await listed({ records }), []);
  assert.deepEqual(await listed({ records: { ...records, 'deploy.json': DEPLOYED } }), ['DEPLOY:deploy']);
  assert.deepEqual(await listed({ records, config: { deploy: { backupPattern: 'backup-{stamp}.tar' } } }), ['DEPLOY:deploy']);
  // a "deploy" block with no backups is still a deploy: its first one has to be listed
  assert.deepEqual(await listed({ records, config: { deploy: {} } }), ['DEPLOY:deploy']);
  assert.deepEqual(await listed({ records, config: { deploy: null } }), []);
});

test('running work, a running gate, done tasks and a local task past its review are not listed; a visual change waits for its mockup', () => {
  const list = listOf({
    tasks: [task(1, { status: 'In Progress' }), task(2), task(3, { status: 'Done' }), task(4, { status: 'In Progress' }), task(5, { labels: ['visual'] }), task(6, { labels: ['visual', 'mockup-ok'] })],
    rows: [row(1, 0, 'run'), row(4, 2, 'wait', { local: true })], workers: [worker(1)], machine: { gateIds: ['TASK-2'] },
  });
  assert.deepEqual(names(list.ready), ['TASK-6:start-build']);
  assert.deepEqual([list.waiting.length, holdOf(list, 5)], [1, { code: 'mockup' }]);
});

// ---------- one rule with «Remaining» ----------

const { remainingTasks } = require('../plugin/monitor/lib/remaining');
const HELD_TASKS = {
  tasks: [
    task(1), task(2), task(3, { labels: ['later'] }), task(4, { labels: ['mockup'] }), task(5, { labels: ['visual'] }), task(6, { dependencies: ['TASK-1'] }),
    task(7, { dependencies: ['TASK-8'] }), task(8, { dependencies: ['TASK-7'] }), task(9, { dependencies: ['TASK-10'] }), task(10, { dependencies: ['TASK-11'] }), task(11, { dependencies: ['TASK-9'] }),
    task(12), task(13), task(14, { labels: ['needs-decision'] }), task(15, { dependencies: 'TASK-90, TASK-1' }), task(16, { deferred: true }), task(17, { dependencies: ['TASK-17'] }), task(18, { labels: ['visual', 'mockup-ok'] }),
  ],
  decisions: [{ id: 'decision-1', title: 'TASK-2: which layout', open: true }, { id: 'decision-2', title: 'TASK-12: closed', open: false }],
  userActions: [{ id: 'ua-1', task: 'TASK-13', title: 'try it on a phone', status: 'open' }, { id: 'ua-2', task: 'TASK-12', title: 'set aside', status: 'open', deferred: true }],
};
const listOfState = (state) => readyList(buildSnapshot({ workers: [], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] }, ...state }, { now: NOW, gateRuns: GATED }));

test('a task with an open card, labelled later, waiting for a mockup or a dependency, or in a cycle is never offered, and never against «Remaining»', () => {
  const list = listOfState(HELD_TASKS);
  assert.deepEqual(list.ready.map((l) => l.item), ['TASK-1', 'TASK-12', 'TASK-17', 'TASK-18']);
  const holds = Object.fromEntries(list.waiting.map((l) => [l.item, `${l.hold.code} ${(l.hold.on || []).join()}`.trim()]));
  assert.deepEqual(holds, {
    'TASK-2': 'owner', 'TASK-3': 'deferred', 'TASK-4': 'mockup', 'TASK-5': 'mockup', 'TASK-6': 'deps TASK-1', 'TASK-7': 'cycle TASK-8', 'TASK-8': 'cycle TASK-7',
    'TASK-9': 'deps TASK-10', 'TASK-10': 'deps TASK-11', 'TASK-11': 'deps TASK-9', 'TASK-13': 'owner', 'TASK-14': 'owner', 'TASK-15': 'deps TASK-1', 'TASK-16': 'deferred',
  });
  // the same answer from «Remaining»: offered exactly when it gives no reason to wait
  const free = remainingTasks(HELD_TASKS).rows.filter((r) => r.group === 'notStarted' && r.reason === 'notStarted').map((r) => r.id);
  assert.deepEqual([...list.ready.map((l) => l.item)].sort(), [...free, 'TASK-17'].filter((id, i, all) => all.indexOf(id) === i).sort());
  assert.equal(JSON.stringify(compactList(list)).includes('undefined'), false);
});

test('a card, "later" and an open dependency hold a review or a merge too; the click that settles the card frees it', () => {
  const state = (card) => ({ tasks: [1, 2, 3, 4].map((n) => task(n, { status: 'In Progress', ...(n === 2 ? { labels: ['later'] } : {}), ...(n === 3 ? { dependencies: ['TASK-4'] } : {}) })), pipeline: { rows: [row(1, 1), row(2, 1), row(3, 3), row(4, 1)] }, userActions: [{ id: 'ua-1', task: 'TASK-1', title: 'x', status: 'open', ...card }] });
  const held = listOfState(state({}));
  assert.deepEqual([names(held.ready), [1, 2, 3].map((n) => holdOf(held, n).code)], [['TASK-4:start-review'], ['owner', 'deferred', 'deps']]);
  assert.deepEqual(names(listOfState(state({ ownerSettled: true })).ready), ['TASK-4:start-review', 'TASK-1:start-review']);
});

test('needs-decision holds the build, fix, review and merge of a task until it is taken off', () => {
  const state = (labels, extra = {}) => ({
    tasks: [task(1, { labels, ...extra }), ...[2, 3, 4].map((n) => task(n, { status: 'In Progress', labels, ...extra }))],
    pipeline: { rows: [row(2, 1, 'fail'), row(3, 1), row(4, 3)] },
  });
  const held = listOfState(state(['needs-decision']));
  assert.deepEqual([names(held.ready), [1, 2, 3, 4].map((n) => holdOf(held, n).code)], [[], ['owner', 'owner', 'owner', 'owner']]);
  assert.deepEqual(names(listOfState(state([])).ready).sort(), ['TASK-1:start-build', 'TASK-2:start-fix', 'TASK-3:start-review', 'TASK-4:merge']);
  // the owner's click frees the build it asked about, nothing of a begun task
  assert.deepEqual(names(listOfState(state(['needs-decision'], { ownerSettled: true })).ready), ['TASK-1:start-build']);
});

test('needs-decision holds the review of a result from the Console credit, with the reason of the label', () => {
  const tasks = [task(1, { labels: ['needs-decision'] }), task(2, { status: 'In Progress', labels: ['needs-decision'] })];
  const list = listOf({ tasks, extra: { creditResults: new Set(['TASK-1', 'TASK-2']) } });
  assert.deepEqual([names(list.ready), holdOf(list, 1).code, holdOf(list, 2).code], [[], 'owner', 'owner']);
});

test('needs-decision leaves the MAIN gate and the deploy of merged work as they are', () => {
  const nd = { status: 'In Progress', labels: ['needs-decision'] };
  const list = listOf({ tasks: [task(1, nd), task(2, nd)], rows: [row(1, 4), row(2, 5)], extra: { checks: { MAIN: { result: 'passed', commit: 'def56789aa' } } } });
  assert.deepEqual(names(list.ready).sort(), ['DEPLOY:deploy', 'MAIN:main-gate']);
});

// ---------- load and room ----------

test('load: a warning from the core count that never shortens the list; loadStart moves it; heavy agents are only counted', () => {
  const tasks = [task(1), task(2)];
  const heavy = [4, 5, 6, 7].map((n) => worker(n, { model: n % 2 ? 'claude-opus-5-6' : 'claude-fable-5-2' }));
  const list = listOf({ tasks: [...tasks, ...[4, 5, 6, 7].map((n) => task(n, { status: 'In Progress' }))], workers: heavy, machine: { one: 25 } });
  assert.deepEqual(names(list.ready), ['TASK-1:start-build', 'TASK-2:start-build'], 'load 25 of 10 and 4 of 3 heavy agents hold nothing back');
  assert.deepEqual(list.room, { heavy: { running: 4, limit: 3 }, load: { one: 25, limit: 10, danger: 30, cores: 10, level: 'high', high: true }, main: { running: false } });
  const high = (one, config, machine = {}) => { const { load } = listOf({ tasks, machine: { one, ...machine }, config }).room; return [load.limit, load.high]; };
  assert.deepEqual(high(9.9, {}), [10, false]);
  assert.deepEqual(high(5, { loadStart: 4 }), [4, true]);
  assert.deepEqual(high(5, {}, { cores: 0 }), [8, false], 'an unknown core count');
  const room = (machine) => listOf({ tasks, machine }).room.load;
  assert.equal(room({ one: 31 }).level, 'danger', 'above 3n from the reading alone');
  assert.equal(room({ one: 26, level: 'danger' }).level, 'danger', 'the server\'s level (time rule) wins over the reading');
  assert.equal(room({ one: 7, cores: 8 }).danger, 24);
  const words = (one) => compactList(listOf({ tasks, machine: { one, level: 'danger' } })).room.load;
  assert.match(words(8.5), /^8\.5 of 10 \(fallen from the danger level/, 'the guard waits out its hold');
  assert.match(words(24), /^24 of 10 \(danger, above 30/);
});

// ---------- inputs ----------

test('labels: priority and area with their defaults', () => {
  assert.deepEqual([{ priority: 'High' }, { labels: ['priority:low'] }, {}, { priority: 'urgent' }].map(priorityOf), ['high', 'low', 'medium', 'medium']);
  assert.deepEqual(areasOf({ labels: ['area:search+admin', 'area:Data', 'x'] }), ['search', 'admin', 'data']);
  assert.deepEqual(areasOf(null), []);
});

test('durations: medians from the records once there are 3 samples, the built-in numbers before', () => {
  const d = durationsOf({ timing: { stage: { 'executor|opus': { n: 5, ms: 20 * MIN }, 'reviewer|sonnet': { n: 2, ms: MIN } } }, gateRuns: { full: [{ seconds: 600 }, { seconds: 540 }, { seconds: 660 }] } });
  assert.deepEqual([d['build|opus'], d['review|sonnet'], d.gateFull, d.gateFast], [20, 2.5, 10, 1]);
});

// ---------- the coordinator's copy ----------

test('a load that is not known (Windows) is said so, and is never high', () => {
  const list = listOf({ tasks: [], machine: { one: null, cores: 8 } });
  assert.deepEqual(list.room.load, { one: null, limit: 8, danger: 24, cores: 8, level: 'safe', high: false });
  assert.equal(compactList(list).room.load, 'not known on this system');
});

test('the compact list: steps, holds and room in short English lines, no titles, long lists capped', () => {
  const list = listOf({
    tasks: [task(1, { status: 'In Progress', priority: 'high' }), task(2, { dependencies: ['TASK-1'] }), task(3, { created_date: ago(9 * HOUR) }), ...Array.from({ length: 15 }, (_t, i) => task(20 + i))],
    rows: [row(1, 1, 'wait', { rereview: true })], machine: { one: 12.4 },
  });
  const compact = compactList(list);
  assert.equal(compact.ready[0], 'TASK-1: review (again, after the fix), high priority, 1 waiting on it');
  assert.deepEqual([compact.ready.length, compact.ready.at(-1)], [13, '+4 more']);
  assert.deepEqual(compact.waiting, ['TASK-2: build waits on TASK-1']);
  assert.deepEqual(compact.idleOver6h, ['TASK-3: build']);
  assert.deepEqual(compact.room, { heavyAgents: '0 of 3', load: '12.4 of 10 (high: gates and full test suites wait, tasks still start)', mainGate: 'free' });
  assert.equal(JSON.stringify(compact).includes('Work '), false, 'no titles');
  assert.deepEqual(Object.keys(compactList({ status: 'off' })), ['off']);
});

// ---------- the log and its numbers ----------

test('the log stays under its cap by dropping the oldest half, and a broken line is skipped', () => {
  const dir = tmpDir();
  for (let i = 0; i < 100; i += 1) append(dir, { at: ago((200 - i) * MIN), ready: [`TASK-${i}:start-build`] }, 2000);
  const file = path.join(dir, LOG_FILE);
  assert.ok(fs.statSync(file).size <= 2000);
  assert.deepEqual(readLog(dir).at(-1).ready, ['TASK-99:start-build']);
  fs.appendFileSync(file, 'not json\n');
  assert.deepEqual(readLog(dir).at(-1).ready, ['TASK-99:start-build']);
  assert.deepEqual(readLog(tmpDir()), []);
});

test('ready-stats: starts in the top three, wrong items, and starts that came after a read', () => {
  const agent = (n, role, minutesAgo) => ({ id: `${role}-${n}-${minutesAgo}`, role, status: 'done', task: `TASK-${n}`, startedAt: ago(minutesAgo * MIN) });
  const log = [
    { at: ago(120 * MIN), ready: ['TASK-1:start-review', 'TASK-2:start-build', 'TASK-3:start-build', 'TASK-4:start-build', 'TASK-6:start-review'], idle: ['TASK-5:start-build'], openDeps: ['TASK-3'] },
    { at: ago(100 * MIN), read: true },
    { at: ago(60 * MIN), ready: ['TASK-3:start-build'], idle: [], gates: ['TASK-6'] },
  ];
  const agents = [
    agent(1, 'reviewer', 95), // in the top three, after a read
    agent(4, 'executor', 90), // listed fourth, after the same read
    agent(5, 'executor', 70), // under the fold; the read is too old
    agent(9, 'executor', 65), // never listed: not a candidate
    agent(2, 'executor', 130), // before the log began
    { ...agent(1, 'executor', 80), kind: 'job' },
  ];
  const stats = readyStats({ log, agents, gateRuns: {} });
  assert.deepEqual([stats.topThree.count, stats.topThree.of, stats.topThree.met], [1, 3, false]);
  // 5 episodes; TASK-3 has an open dependency, and TASK-6 was listed for review but its next start was its gate
  assert.deepEqual([stats.wrong.count, stats.wrong.of, stats.wrong.met], [2, 5, false]);
  assert.deepEqual([stats.reads.count, stats.reads.of, stats.reads.met], [2, 4, true]);
  // the same gate in gate-runs.json is counted once
  const twice = readyStats({ log: [{ at: ago(120 * MIN), ready: ['TASK-6:task-gate'] }, { at: ago(60 * MIN), ready: [], gates: ['TASK-6'] }], agents: [], gateRuns: { fast: [{ task: 'TASK-6', at: ago(59 * MIN), seconds: 90 }] } });
  assert.deepEqual([twice.topThree.count, twice.topThree.of], [1, 1]);
  assert.deepEqual(readyStats({ log: [], agents, gateRuns: {} }).topThree, { count: 0, of: 0, share: null, met: null });
});

// ---------- old projects ----------

const OLD_KEYS = { loadHard: 12, maxGates: 'two', batchMax: 3, timeCapMs: 0, intervalSeconds: 5, budget: { opus: -1 }, costPerRun: 7, impact: 'x', areaPaths: [], learning: { mode: 'nonsense', shadowHours: -4 } };

test('config: mode, maxHeavy and loadStart; the keys of older versions are ignored without an error', () => {
  const schedulerOf = (scheduler) => loadConfig({ cwd: makeProject({ config: { scheduler } }).root, env: {} }).scheduler;
  assert.deepEqual(schedulerOf(undefined), { mode: 'suggest', maxHeavy: 3, loadStart: null });
  assert.deepEqual(schedulerOf({ ...OLD_KEYS, maxHeavy: '5', loadStart: '9.5' }), { mode: 'suggest', maxHeavy: 5, loadStart: 9.5 });
  assert.deepEqual(schedulerOf({ maxHeavy: 'many', loadStart: 0 }), { mode: 'suggest', maxHeavy: 3, loadStart: null });
  assert.throws(() => schedulerOf({ mode: 'auto' }), /scheduler.mode/);
});

// ---------- the server ----------

const taskFile = (n, extra = '') => `---\nid: TASK-${n}\ntitle: Secret work ${n}\nstatus: To Do\nlabels: []\ndependencies: []\ncreated_date: '${new Date().toISOString()}'\n${extra}---\n\nbody\n`;
const startServer = async (t, { scheduler, state = {}, files } = {}) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, ...(scheduler ? { scheduler } : {}) }, files: files || {
    'backlog/tasks/task-1 - Work-1.md': taskFile(1, 'priority: high\n'),
    'backlog/tasks/task-2 - Work-2.md': taskFile(2).replace('dependencies: []', 'dependencies: [TASK-1]'),
  } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  for (const [name, text] of Object.entries(state)) fs.writeFileSync(path.join(project.stateDir, name), text);
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 15000 });
  return { project, base, server };
};
const mcpCall = (project, name, args = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'plugin', 'mcp', 'server.js')], { cwd: project.root, env: projectEnv(project, { CLAUDE_PROJECT_DIR: project.root }) });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', () => resolve(JSON.parse(out)));
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}\n`);
});

test('the state files of the old scheduler go a month after their last change; nothing else in the folder does', () => {
  const { removeOldFiles } = require('../plugin/monitor/lib/scheduler/old-files');
  const dir = tmpDir('agentdesk-sched-');
  const now = Date.now();
  const write = (name, days) => { const file = path.join(dir, name); fs.writeFileSync(file, 'x'); const at = new Date(now - days * 86400000); fs.utimesSync(file, at, at); };
  const unused = ['sched-suggestions.jsonl', 'sched-samples.jsonl', 'sched-overrides.jsonl', 'sched-learned-history.jsonl', 'sched-snapshots-20200101.jsonl', 'sched-areas.json', 'sched-learned.json', 'sched-learned-20200101.json', 'sched-learned-20200101-2.json', 'sched-outcomes.json', 'sched-ignore.json', 'sched-backfill.json', 'sched-samples.jsonl.123.tmp'];
  const kept = ['ready-log.jsonl', 'agents.json', 'sched-notes.json', 'my-sched-areas.json', 'sched-snapshots-mine.jsonl'];
  for (const name of [...unused, ...kept]) write(name, 31);
  write('sched-snapshots-20200102.jsonl', 29); // changed less than a month ago
  fs.mkdirSync(path.join(dir, 'sched-snapshots-20200103.jsonl')); // a folder is not one of them
  assert.deepEqual(removeOldFiles(dir, { now }).sort(), [...unused].sort());
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, 'sched-snapshots-20200102.jsonl', 'sched-snapshots-20200103.jsonl'].sort());
  assert.deepEqual(removeOldFiles(dir, { now }), []);
  assert.deepEqual(removeOldFiles(path.join(dir, 'missing'), { now }), []);
});

test('an old project: its keys and state files change nothing, the files stay as they were, removed endpoints answer 410', async (t) => {
  const state = { 'sched-learned.json': '{ broken', 'sched-suggestions.jsonl': '{"at":"2020-01-01T00:00:00Z"}\n', 'sched-samples.jsonl': '{"at":"2020-01-01T00:00:00Z"}\n', 'sched-areas.json': '[]', 'sched-snapshots-20200101.jsonl': 'x\n' };
  const { project, base, server } = await startServer(t, { scheduler: { ...OLD_KEYS, mode: 'suggest' }, state });
  const list = await (await fetch(`${base}/api/schedule`)).json();
  assert.deepEqual([list.status, names(list.ready), names(list.waiting), list.eta.idle], ['ok', ['TASK-1:start-build'], ['TASK-2:start-build'], true]);
  for (const route of ['compare?days=7', 'learned']) {
    const res = await fetch(`${base}/api/schedule/${route}`);
    assert.deepEqual([res.status, (await res.json()).error], [410, 'removed'], route);
  }
  assert.equal((await fetch(`${base}/api/schedule`, { method: 'POST' })).status, 405);
  for (const [name, text] of Object.entries(state)) assert.equal(fs.readFileSync(path.join(project.stateDir, name), 'utf8'), text, name);
  assert.deepEqual(fs.readdirSync(project.stateDir).filter((name) => name.startsWith('sched-')).sort(), Object.keys(state).sort(), 'no new sched-* file');
  // a machine without ping (a container image) logs that once
  assert.equal(server.errors().replace(/^\S+ net probe failed spawn ping ENOENT\n/, ''), '');
});

test('monitor_status gives the coordinator the list and logs the read, without titles; a server that is down or another project is said, not thrown', async (t) => {
  const { project, server } = await startServer(t);
  const status = async (p) => JSON.parse((await mcpCall(p, 'monitor_status')).result.content[0].text);
  const { next } = await status(project);
  assert.deepEqual(next.ready, ['TASK-1: build, high priority, 1 waiting on it']);
  assert.deepEqual(next.waiting, ['TASK-2: build waits on TASK-1']);
  assert.deepEqual(Object.keys(next.room), ['agents', 'heavyAgents', 'load', 'mainGate']);
  const log = fs.readFileSync(path.join(project.stateDir, LOG_FILE), 'utf8');
  assert.deepEqual(readLog(project.stateDir).map((e) => (e.read ? 'read' : e.ready.join())), ['TASK-1:start-build', 'read']);
  assert.equal(/Secret/.test(log), false);

  const other = makeProject({ config: { port: loadConfig({ cwd: project.root, env: {} }).port } });
  assert.match((await status(other)).next.unavailable, /answered by another project/);
  server.child.kill('SIGTERM');
  await server.exited;
  const down = await status(project);
  assert.match(down.next.unavailable, /not running/);
  assert.equal(down.project, 'temp', 'the rest of the status is there');
  assert.match(runScript(project, 'ready-stats.js').stdout, /Starts that were in the top three\s+no data yet/);
  assert.equal(JSON.parse(runScript(project, 'ready-stats.js', ['--json']).stdout).wrong.of, 1);
  assert.equal(runScript(project, 'ready-stats.js', ['--days', 'x']).status, 2);
  assert.match((await mcpCall(project, 'monitor_sched_why', { item: 'TASK-1', code: 'owner' })).error.message, /unknown tool/);
});

test('a real card holds its task in the list, the same moment «Remaining» puts it with the owner', async (t) => {
  const { project, base } = await startServer(t);
  const opened = runScript(project, 'card.js', ['action-open', JSON.stringify({ id: 'try-it', title: 'Try it on a phone', detail: 'Open the page on a phone and say what you see', task: 'TASK-1' })]);
  assert.equal(opened.status, 0, opened.stderr);
  const list = await waitFor(async () => { const l = await (await fetch(`${base}/api/schedule?fresh=1`)).json(); return l.ready.length === 0 && l; }, { what: 'the card in the list', timeoutMs: 15000 });
  assert.deepEqual(list.waiting.map((l) => [l.item, l.hold.code]), [['TASK-1', 'owner'], ['TASK-2', 'deps']]);
  const { remaining } = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(remaining.rows.map((r) => [r.id, r.reason]), [['TASK-1', 'owner'], ['TASK-2', 'dep']]);
});

test('a card reaches the list while a state file is written again and again, without a pause', async (t) => {
  const { project, base } = await startServer(t);
  // as ready-tasks.json is while the list is asked often: each write comes before the watcher's pause is over
  const writes = setInterval(() => fs.writeFileSync(path.join(project.stateDir, 'owner-seen.json'), '{}'), 50);
  t.after(() => clearInterval(writes));
  const opened = runScript(project, 'card.js', ['action-open', JSON.stringify({ id: 'try-it', title: 'Try it on a phone', detail: 'Open the page on a phone and say what you see', task: 'TASK-1' })]);
  assert.equal(opened.status, 0, opened.stderr);
  // shorter than the server's 30-second refresh, which would read the card whatever the watcher does
  await waitFor(async () => (await (await fetch(`${base}/api/schedule?fresh=1`)).json()).ready.length === 0, { what: 'the card in the list', timeoutMs: 10000 });
});

test('mode off: no list and no log, the expected finish is still there', async (t) => {
  const { project, base } = await startServer(t, { scheduler: { mode: 'off' } });
  const list = await (await fetch(`${base}/api/schedule`)).json();
  assert.deepEqual([list.status, list.ready, list.room, list.eta.idle], ['off', [], undefined, true]);
  assert.deepEqual(Object.keys(await (await fetch(`${base}/api/schedule/next`)).json()), ['off', 'room'], 'how many agents may work is said without the list too');
  assert.equal(fs.existsSync(path.join(project.stateDir, LOG_FILE)), false);
});

test('a To Do task somebody ran on: a worktree that changed something is ready for review, an unchanged one for its build', async (t) => {
  const done = (n) => ({ id: `exec-${n}`, role: 'executor', status: 'done', task: `TASK-${n}`, model: 'sonnet', startedAt: new Date(Date.now() - 9 * HOUR).toISOString(), updatedAt: new Date(Date.now() - 8 * HOUR).toISOString(), endedAt: new Date(Date.now() - 8 * HOUR).toISOString() });
  const { project, base } = await startServer(t, { state: { 'agents.json': JSON.stringify({ 'exec-1': done(1), 'exec-2': done(2) }) }, files: { 'backlog/tasks/task-1 - Work-1.md': taskFile(1), 'backlog/tasks/task-2 - Work-2.md': taskFile(2) } });
  const worktree = (n) => { const dir = path.join(loadConfig({ cwd: project.root, env: {} }).worktreesDir, `TASK-${n}`); git(project.root, 'worktree', 'add', '-q', '-b', `task/TASK-${n}`, dir); return dir; };
  fs.writeFileSync(path.join(worktree(1), 'new.txt'), 'x');
  worktree(2);
  const list = await (await fetch(`${base}/api/schedule?fresh=1`)).json();
  const action = (n) => [...list.ready, ...list.idle].find((l) => l.item === `TASK-${n}`).action;
  assert.deepEqual([action(1), action(2)], ['start-review', 'start-build']);
});

test('a fresh look looks at the worktrees again: a look taken before the work was written does not hide it', async (t) => {
  const done = { id: 'exec-1', role: 'executor', status: 'done', task: 'TASK-1', model: 'sonnet', startedAt: new Date(Date.now() - 9 * HOUR).toISOString(), updatedAt: new Date(Date.now() - 8 * HOUR).toISOString(), endedAt: new Date(Date.now() - 8 * HOUR).toISOString() };
  const { project, base } = await startServer(t, { state: { 'agents.json': JSON.stringify({ 'exec-1': done }) }, files: { 'backlog/tasks/task-1 - Work-1.md': taskFile(1) } });
  const dir = path.join(loadConfig({ cwd: project.root, env: {} }).worktreesDir, 'TASK-1');
  git(project.root, 'worktree', 'add', '-q', '-b', 'task/TASK-1', dir);
  const action = async (query) => { const list = await (await fetch(`${base}/api/schedule${query}`)).json(); return [...list.ready, ...list.idle].find((l) => l.item === 'TASK-1').action; };
  assert.equal(await action('?fresh=1'), 'start-build', 'the server\'s own tick may look now, before the builder wrote anything');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'x');
  assert.equal(await action('?fresh=1'), 'start-review');
});

test('a declared wait is read by one rule: a later researcher neither drops it from «Ready now» nor from «Remaining»', () => {
  const builder = worker(2, { name: 'exec-a', active: false, status: 'done', waitingOn: 'TASK-1', startedAt: ago(90 * MIN) });
  const later = (role, extra = {}) => worker(2, { name: 'later-a', role, active: false, status: 'done', startedAt: ago(30 * MIN), ...extra });
  const held = (workers) => holdOf(listOfState({ tasks: [task(1), task(2, { status: 'In Progress' })], workers }), 2);
  for (const role of ['researcher', 'planner']) assert.deepEqual(held([builder, later(role)]), { code: 'deps', on: ['TASK-1'] }, role);
  assert.equal(held([builder, later('executor')]), undefined, 'a newer builder that declares none clears it');
  assert.equal(held([builder, later('researcher', { waitsOnNothing: true })]), undefined);
});

// TASK-647 (R26): a gate record says nothing about work that changed after the gate.
test('without a known commit, a gate counts unless a build or review started after it did: a row that closes after its gate is no rebuild', () => {
  const done = (startAgo, endAgo, extra = {}) => worker(5, { active: false, status: 'done', startedAt: ago(startAgo), updatedAt: ago(endAgo), lastActivity: ago(endAgo), ...extra });
  const step = (result, runs) => {
    const check = { result, startedAt: ago(8 * HOUR), finishedAt: ago(8 * HOUR - 10 * MIN) };
    const list = listOf({ tasks: [task(5, { status: 'In Progress', check, merged: false })], workers: runs });
    return names([...list.ready, ...list.idle]);
  };
  // the builder ran its own gate and its row closed seconds after it
  const own = done(9 * HOUR, 8 * HOUR - 11 * MIN);
  assert.deepEqual(step('passed', [own]), ['TASK-5:merge']);
  assert.deepEqual(step('failed', [own]), ['TASK-5:start-fix']);
  // a real rebuild
  for (const result of ['passed', 'failed']) assert.deepEqual(step(result, [own, done(3 * HOUR, 2 * HOUR)]), ['TASK-5:start-review'], result);
  // a researcher builds nothing
  assert.deepEqual(step('passed', [own, done(3 * HOUR, 2 * HOUR, { name: 'res-5', role: 'researcher' })]), ['TASK-5:merge']);
});

test('with a known commit, the gate counts as long as the branch holds nothing the gated commit lacks', async () => {
  const root = tmpDir();
  git(root, 'init', '-q', '-b', 'main');
  const commit = (name) => { fs.writeFileSync(path.join(root, name), name); git(root, 'add', name); git(root, 'commit', '-qm', name); return git(root, 'rev-parse', '--short', 'HEAD'); };
  commit('base');
  git(root, 'checkout', '-qb', 'task-5');
  const gated = commit('work');
  const config = loadConfig({ cwd: makeProject().root, env: {} });
  // a run that started after the gate: with a commit it decides nothing
  const later = worker(5, { active: false, status: 'done', startedAt: ago(2 * HOUR), updatedAt: ago(HOUR) });
  const state = { tasks: [task(5, { status: 'In Progress', branch: 'task-5', merged: false, check: { result: 'passed', commit: gated, startedAt: ago(8 * HOUR), finishedAt: ago(7 * HOUR) } })], workers: [later], pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const gitRun = async (dir, args) => { try { return { ok: true, out: git(dir, ...args) }; } catch { return { ok: false, out: '' }; } };
  const scheduler = createScheduler({ stateDir: tmpDir(), config: config.scheduler, gate: config.gate, deploy: config.deploy, mainBranch: 'main', project: root, getState: async () => state, git: async () => '', gitRun, listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => ({ parallel: false, agents: 2, paused: false }), writeEnabled: false, now: () => NOW });
  const step = async () => { const list = await scheduler.current({ fresh: true }); return names([...list.ready, ...list.idle]); };
  assert.deepEqual(await step(), ['TASK-5:merge']);
  // a review after the gate that asks for changes counts, with no commit yet
  const review = (startAgo, verdict) => worker(5, { name: `rev-${startAgo}`, role: 'reviewer', active: false, status: 'done', verdict, startedAt: ago(startAgo), updatedAt: ago(startAgo - MIN) });
  state.workers = [later, review(30 * MIN, 'changes')];
  assert.deepEqual(await step(), ['TASK-5:start-fix']);
  // one that a later review took back, or that passed, does not
  state.workers = [later, review(30 * MIN, 'changes'), review(20 * MIN, 'pass')];
  assert.deepEqual(await step(), ['TASK-5:merge']);
  // nor does one the gate already came after
  state.workers = [review(9 * HOUR, 'changes')];
  assert.deepEqual(await step(), ['TASK-5:merge']);
  state.workers = [later];
  commit('rebuilt');
  assert.deepEqual(await step(), ['TASK-5:start-review']);
  // a commit git does not know: the times decide
  state.tasks[0].check.commit = 'abcdef1234';
  assert.deepEqual(await step(), ['TASK-5:start-review']);
  state.workers = [];
  assert.deepEqual(await step(), ['TASK-5:merge']);
});

// TASK-676 (audit P4-F28): a one-value front-matter line is a string
test('labels given as one string are read, not thrown on', () => {
  const { labelsOf, hasLabel } = require('../plugin/monitor/lib/scheduler/rules');
  assert.deepEqual(labelsOf({ labels: 'Hold' }), ['hold']);
  assert.equal(hasLabel({ labels: 'hold' }, 'hold'), true);
  assert.deepEqual(labelsOf({}), []);
});
