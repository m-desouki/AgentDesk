// Every open task is on the Work tab exactly once: in «Live operations» or in «Remaining». A task somebody edits in a worktree, and one
// whose agent failed or finished while its status stayed "To Do", were once in neither.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { git, makeProject, startScript, waitFor } = require('./helpers');
const { remainingTasks, drawnTaskIds } = require('../plugin/monitor/lib/remaining');
const { buildSnapshot } = require('../plugin/monitor/lib/scheduler/inputs');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const block = (name) => { const from = html.indexOf(`/* ${name}:begin */`); const to = html.indexOf(`/* ${name}:end */`); assert.ok(from > 0 && to > from, name); return html.slice(from, to); };
// The page's own rule for what its table draws: the rows of the pipeline, the side work (no task) and the other live agents.
const page = vm.runInNewContext(`const liveLoose = (s) => s.pipeline.loose; ${block('other-agents')}; ${block('ops-order')}; ({ otherLiveAgents, orderOps })`);
// the further tasks a row's own live agents name on it (alsoTasksChip)
const namedOn = (state, row) => [row.agent, ...(row.also || [])].filter((a) => a && state.workers.some((w) => w.name === a.id && w.active)).flatMap((a) => a.alsoTasks || []);
const drawnIds = (state) => page.orderOps(state.pipeline.rows, [], page.otherLiveAgents(state), () => 'run').flatMap(({ kind, item }) => (kind === 'agent' ? [item.taskId, ...(item.alsoTasks || [])] : [item.id, ...namedOn(state, item)])).map((id) => String(id).toUpperCase());

const places = (state) => {
  const drawn = drawnIds(state);
  const remaining = state.remaining.rows.map((row) => row.id);
  return new Map(state.tasks.filter((t) => t.status !== 'Done').map((t) => [t.id, [drawn.includes(t.id) ? 'live' : '', ...remaining.filter((id) => id === t.id)].filter(Boolean).length]));
};
const assertOnce = (state, label) => { for (const [id, n] of places(state)) assert.equal(n, 1, `${label}: ${id} is shown in ${n} lists`); };

// A small seeded generator: the same states on every run.
const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
test('over 3000 generated states every open task is in exactly one of the two lists', () => {
  const random = seeded(70);
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let round = 0; round < 3000; round++) {
    const ids = Array.from({ length: 1 + Math.floor(random() * 8) }, (_, i) => pick([`TASK-${i + 1}`, `TASK-${i + 1}.1`]));
    const tasks = [...new Set(ids)].map((id) => ({ id, title: id, status: pick(['To Do', 'To Do', 'In Progress', 'Done', 'Blocked', 'Review', '']), labels: pick([[], [], ['later'], ['needs-decision'], ['mockup']]), dependencies: random() < 0.4 ? [pick(ids)] : [], deferred: random() < 0.1, asked: pick(['', '', 'open', 'answered']), mergedUnclosed: random() < 0.1 }));
    const workers = Array.from({ length: Math.floor(random() * 6) }, (_, i) => ({ name: `a${i}`, taskId: pick([...ids, '', pick(ids).toLowerCase()]), role: pick(['executor', 'reviewer', 'planner', 'researcher']), active: random() < 0.6, startedAt: '2026-11-20T10:00:00Z', ...(random() < 0.3 ? { fromWorktree: true } : {}) }));
    for (const w of workers) if (w.taskId && !w.fromWorktree && random() < 0.4) w.alsoTasks = [pick(ids)].filter((id) => id !== w.taskId.toUpperCase());
    const all = (w) => [w.taskId.toUpperCase(), ...(w.alsoTasks || [])];
    const rows = tasks.filter((t) => t.status === 'In Progress' || random() < 0.2).map((t) => {
      const on = workers.filter((w) => w.active && !w.fromWorktree && all(w).includes(t.id)).map((w) => ({ id: w.name, alsoTasks: all(w).filter((id) => id !== t.id) }));
      const state = pick(['run', 'wait', 'fail', 'done']);
      return { id: t.id, step: 0, state, agent: random() < 0.7 && on.length ? on[0] : null, also: state === 'done' ? [] : on.slice(1) };
    });
    const liveTaskIds = new Set(workers.filter((w) => w.active && w.role === 'executor' && w.taskId).map((w) => w.taskId.toUpperCase()));
    const lastRunByTask = new Map(ids.map((id) => [id, pick(['', 'done', 'failed', 'stopped'])]));
    const decisions = random() < 0.4 ? [{ id: 'decision-1', title: `${pick(ids)}: which one?`, open: true }] : [];
    const remaining = remainingTasks({ tasks, decisions, workers, liveTaskIds, shownTaskIds: drawnTaskIds(workers, rows), lastRunByTask, pipelineRows: rows });
    assertOnce({ tasks, workers, pipeline: { rows, loose: [] }, remaining }, `state ${round}`);
  }
});

const STATUSES = ['To Do', 'In Progress', 'Blocked'];
const RUNS = ['', 'working', 'failed', 'done', 'stopped'];
const ROLES = ['executor', 'reviewer', 'planner'];
test('the server: every status with every end of its last run, and a fresh commit in a worktree nobody is recorded on', async (t) => {
  const cases = STATUSES.flatMap((status) => RUNS.flatMap((run) => (run ? ROLES : ['']).map((role) => ({ status, run, role })))).map((c, i) => ({ ...c, id: `TASK-${i + 1}` }));
  const tree = { status: 'To Do', run: 'worktree', role: '', id: `TASK-${cases.length + 1}` };
  const project = makeProject({ withGit: true, config: { language: 'en' }, files: Object.fromEntries([...cases, tree].map(({ id, status }) => [
    path.join('backlog', 'tasks', `${id.toLowerCase()} - Work.md`), `---\nid: ${id}\ntitle: Work on ${id}\nstatus: ${status}\ncreated_date: '2026-11-20 10:00'\nlabels: []\ndependencies: []\n---\n\nbody\n`,
  ])) });
  const folder = path.join(project.root, 'worktrees', tree.id);
  git(project.root, 'worktree', 'add', '-q', '-b', `task/${tree.id}`, folder);
  fs.writeFileSync(path.join(folder, 'work.txt'), 'x\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', `${tree.id}: work`);
  const now = new Date().toISOString();
  const agents = Object.fromEntries(cases.filter((c) => c.run).map((c) => [`a-${c.id}`, { id: `a-${c.id}`, role: c.role, task: c.id, status: c.run, startedAt: now, updatedAt: now, note: '' }]));
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents));

  const server = startScript(project, 'server.js');
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const { port } = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
  const read = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); } catch { return null; } };
  const state = await waitFor(async () => { const s = await read(); return s && s.workers.some((w) => w.fromWorktree && w.active) ? s : null; }, { what: 'the worktree to be seen', timeoutMs: 30000 });

  assert.equal(state.tasks.length, cases.length + 1);
  assertOnce(state, 'server');
  assert.equal(state.remaining.rows.find((r) => r.id === tree.id).reason, 'notStarted', 'the task edited in a worktree is listed');
  const find = (status, run, role) => cases.find((c) => c.status === status && c.run === run && c.role === role).id;
  const reason = (id) => state.remaining.rows.find((r) => r.id === id)?.reason;
  for (const status of ['To Do', 'In Progress', 'Blocked']) for (const role of ['executor', 'reviewer']) {
    assert.equal(state.pipeline.rows.find((r) => r.id === find(status, 'failed', role))?.state, 'fail', `${status}, failed ${role}: red`);
  }
  assert.equal(reason(find('To Do', 'done', 'executor')), 'ran');
  assert.equal(reason(find('To Do', 'stopped', 'executor')), 'runStopped');
  assert.equal(reason(find('To Do', 'failed', 'planner')), 'runFailed');
  assert.equal(reason(find('To Do', '', '')), 'notStarted');
});

test('a status of the project\'s own is no build to offer; the reason names it', () => {
  const task = (id, status) => ({ id, title: id, status, labels: [], dependencies: [], created_date: '2026-11-20 10:00' });
  const { items } = buildSnapshot({ machine: { one: 1, five: 1, gateIds: [] }, tasks: [task('TASK-1', 'Blocked'), task('TASK-2', 'To Do'), task('TASK-3', 'Review')], pipeline: { rows: [] }, workers: [] }, { now: Date.parse('2026-11-20T12:00:00Z'), changed: new Set(), gateRuns: {} });
  const blocked = (id) => items.find((i) => i.id === id)?.blocked;
  assert.deepEqual(blocked('TASK-1'), { code: 'status', status: 'Blocked' });
  assert.deepEqual(blocked('TASK-3'), { code: 'status', status: 'Review' });
  assert.equal(blocked('TASK-2') || null, null);
});

test('sub-tasks: listed after their parent, with their own cards and their own dependencies', () => {
  const task = (id, extra = {}) => ({ id, title: id, status: 'To Do', labels: [], ...extra });
  const { rows } = remainingTasks({ tasks: [task('TASK-10'), task('TASK-1.10'), task('TASK-1.2', { dependencies: ['TASK-1.10'] }), task('TASK-1')], decisions: [{ id: 'decision-1', title: 'TASK-1.10: which one?', open: true }], shownTaskIds: new Set(['TASK-10']) });
  assert.deepEqual(rows.map((r) => [r.id, r.group, r.waitingOn || '']), [['TASK-1.10', 'owner', ''], ['TASK-1', 'notStarted', ''], ['TASK-1.2', 'notStarted', 'TASK-1.10']]);
});
