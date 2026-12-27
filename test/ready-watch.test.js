// «TASK-n is ready» (TASK-537): the transition from waiting to ready, one feed line, one reminder to the coordinator, the age on
// «Remaining», and what never says anything: held tasks, what was ready before, a restart, a paused project, the switch off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { tmpDir, makeProject, makeStartedProject, startScript, waitFor, PLUGIN_DIR, projectEnv } = require('./helpers');
const { createScheduler } = require('../plugin/monitor/lib/scheduler/service');
const { takeReady, readyText, readyLedger, withReadySince, tellReady, IDLE_MS, GRACE_MS } = require('../plugin/monitor/lib/ready-told');
const { loadConfig } = require('../plugin/monitor/lib/config');
const i18n = require('../plugin/monitor/i18n');
const { changeWorkSettings } = require('../plugin/monitor/lib/work-settings');

const MIN = 60000;
const START = Date.parse('2026-11-20T12:00:00Z');
const at = (ms) => new Date(ms).toISOString();
const task = (n, extra = {}) => ({ id: `TASK-${n}`, title: `Work ${n}`, status: 'To Do', labels: [], dependencies: [], created_date: at(START - 60 * MIN), ...extra });
const worker = (n, extra = {}) => ({ name: `exec-${n}`, role: 'executor', status: 'working', active: true, model: 'claude-sonnet-5-6', taskId: `TASK-${n}`, startedAt: at(START), lastActivity: at(START), ...extra });

// One scheduler over a state that the test changes; a pass each call, a minute apart. `again` is the server after a restart.
const world = ({ stateDir = tmpDir(), readyReminder = true, settings = { parallel: true, agents: 3, paused: false } } = {}) => {
  const config = loadConfig({ cwd: makeStartedProject().root, env: {} });
  const state = { tasks: [task(1, { status: 'In Progress' }), task(2, { dependencies: ['TASK-1'] })], workers: [], decisions: [], userActions: [], archivedTasks: [], taskWaits: {}, pipeline: { rows: [] }, machine: { one: 1, cores: 10, gateIds: [] } };
  const said = [];
  let now = START;
  const scheduler = createScheduler({ stateDir, config: config.scheduler, gate: config.gate, deploy: config.deploy, mainBranch: 'main', getState: async () => state, git: async () => '', listWorktrees: async () => [], mainMerges: async () => [], workSettings: () => settings, writeEnabled: true, now: () => now, readyReminder, announceReady: (id) => said.push(id) });
  const pass = async (minutes = 1) => { now += minutes * MIN; await scheduler.current({ fresh: true }); return said.splice(0); };
  const done = (n) => { state.tasks = state.tasks.map((t) => (t.id === `TASK-${n}` ? { ...t, status: 'Done', updated_date: at(now) } : t)); };
  const change = (n, extra) => { state.tasks = state.tasks.map((t) => (t.id === `TASK-${n}` ? { ...t, ...extra } : t)); };
  const take = (later = 0) => takeReady(stateDir, now + later);
  // passes every minute until the grace of a task that became ready is over
  const settle = async () => { const lines = []; for (let i = 0; i <= GRACE_MS / MIN; i++) lines.push(...await pass()); return lines; };
  return { stateDir, state, pass, settle, done, change, take, clock: () => now };
};
const ids = (list) => list.map((one) => one.id);

test('the last dependency ends: one line, once, and nothing again after a restart', async () => {
  const w = world();
  w.state.tasks.push(task(3, { status: 'In Progress' }));
  w.change(2, { dependencies: ['TASK-1', 'TASK-3'] });
  assert.deepEqual(await w.pass(), []);
  w.done(1);
  assert.deepEqual(await w.pass(), [], 'one dependency is still open');
  w.done(3);
  assert.deepEqual(await w.pass(), ['TASK-2']);
  assert.deepEqual(await w.pass(), []);
  const restarted = world({ stateDir: w.stateDir });
  restarted.state.tasks = w.state.tasks;
  assert.deepEqual(await restarted.pass(10), []);
});

test('what was ready before the first pass is not announced, and never reminded of', async () => {
  const w = world();
  w.done(1);
  assert.deepEqual(await w.pass(), []);
  for (let i = 0; i < 20; i++) await w.pass(2);
  assert.deepEqual(w.take(), []);
});

test('a recorded wait ends: a line, also for a wait on something that is no task', async () => {
  const w = world();
  w.change(2, { dependencies: [] });
  w.state.taskWaits = { 'TASK-2': { on: 'release', target: null } };
  assert.deepEqual(await w.pass(), []);
  w.state.taskWaits = {};
  assert.deepEqual(await w.pass(), ['TASK-2']);
});

test('what the coordinator said it waits on ends the same way', async () => {
  const w = world();
  w.change(2, { dependencies: [] });
  w.state.workers = [worker(2, { active: false, status: 'done', waitingOn: 'TASK-1' })];
  assert.deepEqual(await w.pass(), []);
  w.done(1);
  assert.deepEqual(await w.pass(), ['TASK-2']);
});

test('a dependency that cannot be read, or was cancelled, has not ended; an archived Done one has', async () => {
  for (const [status, expected] of [['To Do', []], ['In Progress', []], ['Done', ['TASK-2']]]) {
    const w = world();
    await w.pass();
    const [first] = w.state.tasks;
    w.state.tasks = w.state.tasks.slice(1);
    assert.deepEqual(await w.pass(), []);
    w.state.archivedTasks = [{ ...first, status }];
    assert.deepEqual(await w.pass(), expected, status);
    await w.settle();
    assert.equal(w.take().length, expected.length, status);
  }
  const later = world();
  later.done(1);
  await later.pass();
  later.state.archivedTasks = [task(7, { status: 'To Do' })];
  later.state.tasks.push(task(3, { dependencies: ['TASK-7'] }));
  for (let i = 0; i < 20; i++) await later.pass(2);
  assert.deepEqual(later.take(), [], 'also one cancelled before its dependent was seen');
});

test('a recorded wait dropped by a move to another status did not end', async () => {
  for (const [status, expected] of [['To Do', []], ['Blocked', []], ['In Progress', ['TASK-2']]]) {
    const w = world();
    const start = status === 'In Progress' ? 'To Do' : 'In Progress';
    w.change(2, { dependencies: [], status: start });
    w.state.taskWaits = { 'TASK-2': { on: 'other', target: null } };
    await w.pass();
    w.change(2, { status });
    w.state.taskWaits = {};
    assert.deepEqual(await w.pass(), expected, status);
  }
});

test('a wait on a cancelled task did not end', async () => {
  const w = world();
  w.change(2, { dependencies: [] });
  w.state.taskWaits = { 'TASK-2': { on: 'task', target: 'TASK-1' } };
  await w.pass();
  w.state.archivedTasks = [{ ...w.state.tasks[0], status: 'To Do' }];
  w.state.tasks = w.state.tasks.slice(1);
  w.state.taskWaits = {};
  assert.deepEqual(await w.pass(), []);
});

test('told only after 3 minutes with a free place, a safe load and the task untouched', async () => {
  const w = world({ settings: { parallel: true, agents: 1, paused: false } });
  await w.pass();
  w.done(1);
  assert.deepEqual(await w.pass(), ['TASK-2'], 'the feed line is at once');
  assert.deepEqual(w.take(), [], 'not seconds after the wait ended');
  w.state.workers = [worker(9)];
  await w.settle();
  assert.deepEqual(w.take(), [], 'at the agent limit');
  w.state.workers = [];
  w.state.machine = { one: 100, cores: 10, gateIds: [], level: 'danger' };
  await w.settle();
  assert.deepEqual(w.take(), [], 'under high load');
  w.state.machine = { one: 1, cores: 10, gateIds: [] };
  await w.pass();
  await w.pass(2);
  w.change(2, { updated_date: at(w.clock()) });
  await w.pass();
  assert.deepEqual(w.take(), [], 'touched: the time starts over');
  await w.settle();
  assert.deepEqual(ids(w.take()), ['TASK-2']);
});

test('the 30-minute reminder skips a task whose last run failed or was stopped', async () => {
  for (const status of ['failed', 'stopped']) {
    const w = world();
    w.done(1);
    await w.pass();
    w.state.tasks.push(task(3));
    w.state.workers = [worker(3, { active: false, status })];
    for (let i = 0; i < 20; i++) await w.pass(2);
    assert.deepEqual(w.take(), [], status);
  }
});

test('a held task gets no line and no reminder; the line comes when the hold ends', async () => {
  const holds = [
    { labels: ['needs-decision'] }, { labels: ['later'] }, { labels: ['hold'] }, { labels: ['visual'] }, { labels: ['mockup'] }, { deferred: true },
  ];
  for (const hold of holds) {
    const w = world();
    w.change(2, hold);
    await w.pass();
    w.done(1);
    assert.deepEqual(await w.pass(), [], JSON.stringify(hold));
    assert.deepEqual(w.take(IDLE_MS), [], JSON.stringify(hold));
    w.change(2, { labels: [], deferred: false });
    assert.deepEqual(await w.pass(), ['TASK-2'], JSON.stringify(hold));
  }
});

test('an open card that names the task holds it, a set-aside one too', async () => {
  for (const cards of [{ decisions: [{ id: 'decision-1', title: 'TASK-2?', open: true, deferred: true }] }, { userActions: [{ id: 'a-1', task: 'TASK-2', title: 'sign', status: 'open' }] }]) {
    const w = world();
    Object.assign(w.state, cards);
    await w.pass();
    w.done(1);
    assert.deepEqual(await w.pass(), [], JSON.stringify(cards));
  }
});

test('visual with mockup-ok is not held', async () => {
  const w = world();
  w.change(2, { labels: ['visual', 'mockup-ok'] });
  await w.pass();
  w.done(1);
  assert.deepEqual(await w.pass(), ['TASK-2']);
});

test('a task somebody is on when its wait ends was started: no line', async () => {
  const w = world();
  await w.pass();
  w.state.workers = [worker(2)];
  w.done(1);
  assert.deepEqual(await w.pass(), []);
  assert.deepEqual(w.take(IDLE_MS), []);
});

test('the coordinator is told once, and not of a task started since the last pass', async () => {
  const w = world();
  await w.pass();
  w.done(1);
  await w.settle();
  assert.deepEqual(w.take(), [{ id: 'TASK-2', ended: true }]);
  assert.deepEqual(w.take(), []);
  await w.pass();
  assert.deepEqual(w.take(), []);

  const started = world();
  await started.pass();
  started.done(1);
  await started.settle();
  await started.pass();
  fs.writeFileSync(path.join(started.stateDir, 'agents.json'), JSON.stringify({ a: { id: 'a', status: 'working', task: 'TASK-2', startedAt: at(started.clock()) } }));
  assert.deepEqual(started.take(), []);
});

test('a hold that comes and goes does not make a second line or reminder', async () => {
  const w = world();
  await w.pass();
  w.done(1);
  await w.settle();
  await w.pass();
  assert.deepEqual(ids(w.take()), ['TASK-2']);
  w.change(2, { labels: ['hold'] });
  assert.deepEqual(await w.pass(), []);
  w.change(2, { labels: [] });
  assert.deepEqual(await w.pass(), []);
  assert.deepEqual(w.take(), []);
});

test('a new wait and its end are a new readiness', async () => {
  const w = world();
  await w.pass();
  w.done(1);
  await w.settle();
  await w.pass();
  assert.deepEqual(ids(w.take()), ['TASK-2']);
  w.state.taskWaits = { 'TASK-2': { on: 'checks', target: null } };
  await w.pass();
  w.state.taskWaits = {};
  assert.deepEqual(await w.pass(), ['TASK-2']);
  await w.settle();
  assert.deepEqual(ids(w.take()), ['TASK-2']);
});

test('ready beside a free agent place for 30 minutes: told once, with no feed line', async () => {
  const w = world();
  w.done(1);
  await w.pass();
  w.state.tasks.push(task(3));
  assert.deepEqual(await w.pass(), []);
  for (let i = 0; i < 14; i++) await w.pass(2);
  assert.deepEqual(w.take(), []);
  await w.pass(2);
  assert.deepEqual(w.take(), [{ id: 'TASK-3', ended: false }]);
  assert.deepEqual(w.take(), []);
});

test('no free place, or a gap in the passes, starts the 30 minutes over', async () => {
  const full = world({ settings: { parallel: false, agents: 3, paused: false } });
  full.done(1);
  await full.pass();
  full.state.tasks.push(task(3));
  full.state.workers = [worker(9)];
  for (let i = 0; i < 20; i++) await full.pass(2);
  assert.deepEqual(full.take(), []);

  const away = world();
  away.done(1);
  await away.pass();
  away.state.tasks.push(task(3));
  await away.pass();
  await away.pass(60);
  assert.deepEqual(away.take(), []);
});

test('paused work, a stale record and the switch off say nothing', async () => {
  const paused = world({ settings: { parallel: true, agents: 3, paused: true } });
  await paused.pass();
  paused.done(1);
  await paused.settle();
  assert.deepEqual(paused.take(), []);

  const stale = world();
  await stale.pass();
  stale.done(1);
  await stale.settle();
  assert.deepEqual(stale.take(10 * MIN), []);

  const off = world({ readyReminder: false });
  await off.pass();
  off.done(1);
  assert.deepEqual(await off.pass(), []);
  assert.deepEqual(readyLedger(off.stateDir), {});
});

test('«Remaining» gets the moment it became ready: only where the row says no more than not started, and not while paused', async () => {
  const w = world();
  await w.pass();
  w.done(1);
  await w.pass();
  const ledger = readyLedger(w.stateDir);
  const row = (extra) => ({ id: 'TASK-2', reason: 'notStarted', ...extra });
  assert.deepEqual(withReadySince([row()], ledger), [row({ readySince: at(w.clock()) })]);
  for (const other of [row({ begun: true }), row({ reason: 'ran' }), row({ reason: 'idle' }), row({ waitingOn: 'TASK-1' })]) assert.deepEqual(withReadySince([other], ledger), [other]);
  assert.deepEqual(withReadySince([row()], ledger, true), [row()]);
  assert.deepEqual(withReadySince([row()], { ...ledger, paused: true }), [row()]);
});

test('the words name the tasks and why', () => {
  assert.match(readyText([{ id: 'TASK-2', ended: true }, { id: 'TASK-3', ended: false }]), /^TASK-2 is ready: the last dependency or wait ended\. TASK-3 has been ready for over 30 minutes/);
});

// ---- the server and the page ----
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, status, deps = '') => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\nlabels: []\ndependencies: [${deps}]\ncreated_date: '${new Date().toISOString()}'\n---\n\nbody\n`;

test('the server writes the line in the project language and gives «Remaining» the moment', async (t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-1 - A.md': taskFile(1, 'In Progress'), 'backlog/tasks/task-2 - B.md': taskFile(2, 'To Do', 'TASK-1') } });
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  const get = async (route) => { try { const res = await fetch(`${base}${route}`); return res.ok ? await res.json() : null; } catch { return null; } };
  const lines = () => { try { return fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.ref === 'TASK-2'); } catch { return []; } };
  await waitFor(() => get('/api/state'), { what: 'the server', timeoutMs: 60000 });
  await waitFor(async () => (await get('/api/schedule?fresh=1')) && readyLedger(project.stateDir).tasks?.['TASK-2'], { what: 'the wait to be seen', timeoutMs: 60000 });
  fs.writeFileSync(path.join(project.root, 'backlog/tasks/task-1 - A.md'), taskFile(1, 'Done'));
  await waitFor(async () => { await get('/api/schedule?fresh=1'); return lines().length > 0; }, { what: 'the line', timeoutMs: 90000 });
  await get('/api/schedule?fresh=1');
  assert.deepEqual(lines().map((l) => [l.text, l.auto]), [['المهمة TASK-2 جاهزة', true]]);
  await waitFor(async () => (await get('/api/state'))?.remaining.rows.find((r) => r.id === 'TASK-2')?.readySince, { what: 'the age on the page', timeoutMs: 60000 });
});

test('the page says how long it has been ready and not started, in both languages', () => {
  const html = fs.readFileSync(path.join(PLUGIN_DIR, 'monitor', 'index.html'), 'utf8');
  const block = html.slice(html.indexOf('/* remaining:begin */'), html.indexOf('/* remaining:end */'));
  const remReason = block.slice(block.indexOf('const remReason ='), block.indexOf('const remRow ='));
  const say = (language, row) => vm.runInNewContext(`${remReason}\nremReason(row)`, { row, Date, tx: (key, vars) => i18n.translate(language, key, vars), txn: (key, n, vars) => i18n.plural(language, key, n, { n, ...vars }), waitingIds: () => 'TASK-1' });
  const row = (minutes, extra = {}) => ({ group: 'notStarted', reason: 'notStarted', readySince: new Date(Date.now() - minutes * MIN - 1000).toISOString(), ...extra });
  assert.equal(say('en', row(12)), 'Ready, not started for 12 minutes');
  assert.equal(say('en', row(0)), 'Ready, not started for 1 minute');
  assert.equal(say('ar', row(2)), 'جاهزة ولم تبدأ منذ دقيقتين');
  assert.equal(say('ar', row(5)), 'جاهزة ولم تبدأ منذ 5 دقائق');
  assert.equal(say('en', row(5, { waitingOn: 'TASK-1' })), i18n.translate('en', 'pipe.waitingOn', { id: 'TASK-1' }), 'a wait that shows again wins');
});

// ---- the two channels, against a real server ----
// A record whose grace is over: the pass the server makes before anything is said keeps it, unless something holds the task by now.
const toldProject = async (t, { config = {}, labels = '' } = {}) => {
  const port = await freePort();
  const file = taskFile(2, 'To Do').replace('labels: []', `labels: [${labels}]`);
  const project = makeProject({ withGit: true, config: { port, scheduler: { loadStart: 1000 }, ...config }, files: { 'backlog/tasks/task-2 - B.md': file } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'action-token'), 'x\n', { mode: 0o600 });
  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/state`)).ok; } catch { return false; } }, { what: 'the server', timeoutMs: 60000 });
  const seed = () => {
    const now = new Date().toISOString();
    const old = new Date(Date.now() - GRACE_MS - MIN).toISOString();
    fs.writeFileSync(path.join(project.stateDir, 'ready-tasks.json'), JSON.stringify({ at: now, paused: false, tasks: { 'TASK-2': { from: old, since: old, freeSince: old, mark: '', line: true } } }));
  };
  return { project, seed };
};
const prompt = async (project) => {
  const hook = startScript(project, path.join(PLUGIN_DIR, 'hooks', 'session-guard.js'), [], { env: { CLAUDE_PROJECT_DIR: project.root }, input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: project.root, prompt: 'go on' }) });
  const { stdout } = await hook.exited;
  return stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext : '';
};

test('the next prompt says it once', async (t) => {
  const { project, seed } = await toldProject(t);
  seed();
  assert.match(await prompt(project), /TASK-2 is ready/);
  assert.doesNotMatch(await prompt(project), /TASK-2/);
});

test('a hold or a pause put on since the last pass is seen before anything is said', async (t) => {
  const held = await toldProject(t, { labels: 'hold' });
  held.seed();
  assert.doesNotMatch(await prompt(held.project), /TASK-2/);

  const paused = await toldProject(t);
  changeWorkSettings(paused.project.root, { paused: true }, projectEnv(paused.project));
  paused.seed();
  assert.doesNotMatch(await prompt(paused.project), /TASK-2/);
});

test('the button watcher prints it and ends, and the prompt does not say it again', async (t) => {
  const { project, seed } = await toldProject(t);
  seed();
  const watched = await startScript(project, 'watch-buttons.js', ['--once']).exited;
  assert.equal(watched.status, 0);
  assert.match(watched.stdout, /^READY TASK-2 is ready/m);
  assert.doesNotMatch(await prompt(project), /TASK-2/);
});

test('with no server to ask, nothing is said', async () => {
  const project = makeStartedProject();
  const old = new Date(Date.now() - GRACE_MS - MIN).toISOString();
  fs.writeFileSync(path.join(project.stateDir, 'ready-tasks.json'), JSON.stringify({ at: new Date().toISOString(), tasks: { 'TASK-2': { from: old, since: old, freeSince: old, line: true } } }));
  assert.deepEqual(await tellReady(project.stateDir, loadConfig({ cwd: project.root, env: {} }).port), []);
});
