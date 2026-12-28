// A planner or a researcher working on a task nobody else moves: the task is one running row that shows it. It moves no step, hides
// no failure and nothing of the merge chain, and the row is itself again once it ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { MONITOR_DIR, git, makeProject, startScript, waitFor } = require('./helpers');
const { computeEta } = require('../plugin/monitor/lib/eta');
const i18n = require('../plugin/monitor/i18n');

const MIN = 60 * 1000;
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * MIN).toISOString();
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, extra = '') => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n${extra}---\n\n## Description\n\nwork\n`;
const agent = (id, role, extra = {}) => ({ id, role, status: 'working', task: 'TASK-7', note: `note ${id}`, model: 'sonnet', startedAt: iso(20), updatedAt: iso(1), lastActivity: iso(1), ...extra });
const built = (extra = {}) => agent('exec-a', 'executor', { status: 'done', startedAt: iso(14 * 60), updatedAt: iso(13 * 60), lastActivity: iso(13 * 60), ...extra });
const research = (extra = {}) => agent('research-a', 'researcher', { progress: 60, step: 'comparing', ...extra });

const rowFor = async (t, agents, { check, merged, dependencies } = {}) => {
  const port = await freePort();
  const files = { 'backlog/tasks/task-7 - Work-7.md': taskFile(7, dependencies ? `dependencies: [${dependencies}]\n` : ''), 'backlog/tasks/task-9 - Work-9.md': taskFile(9) };
  const project = makeProject({ withGit: true, config: { port }, files });
  if (merged) {
    git(project.root, 'checkout', '-q', '-b', 'task-7');
    git(project.root, 'commit', '-q', '--allow-empty', '-m', 'TASK-7 work');
    git(project.root, 'checkout', '-q', 'main');
    git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task-7', 'task-7');
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((a) => [a.id, a]))));
  if (check) fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { task: 'TASK-7', startedAt: iso(12 * 60), finishedAt: iso(11 * 60), ...check } }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await (await fetch(`${base}/api/state`)).json();
  const rows = state.pipeline.rows.filter((r) => r.id === 'TASK-7');
  assert.equal(rows.length, 1, 'one row per task');
  return rows[0];
};
const alsoIds = (row) => (row.also || []).map((a) => a.id);
const shape = (row) => [row.state, row.step, row.agent?.id || null, !!row.aside, alsoIds(row)];

test('the builder has finished and a researcher works: one running row that shows the researcher, listed once', async (t) => {
  const searcher = research();
  const row = await rowFor(t, [built(), searcher]);
  assert.deepEqual(shape(row), ['run', 1, 'research-a', true, []]);
  assert.deepEqual([row.agent.progress, row.agent.step, row.since], [60, 'comparing', searcher.startedAt]);
});

test('the researcher has ended: the row is waiting for its review again', async (t) => {
  const row = await rowFor(t, [built(), research({ status: 'done' })]);
  assert.deepEqual(shape(row), ['wait', 1, null, false, []]);
});

test('a planner on a task nobody has built runs the row at the build step', async (t) => {
  const row = await rowFor(t, [agent('plan-a', 'planner')]);
  assert.deepEqual(shape(row), ['run', 0, 'plan-a', true, []]);
});

test('several of them: one that still reports beats a silent one, then the latest started; the others are sub-rows', async (t) => {
  const row = await rowFor(t, [
    built(),
    research({ id: 'research-old', startedAt: iso(30) }),
    agent('plan-new', 'planner', { startedAt: iso(10) }),
    research({ id: 'research-silent', startedAt: iso(9), updatedAt: iso(40), lastActivity: iso(40) }),
  ]);
  assert.deepEqual([row.agent.id, alsoIds(row)], ['plan-new', ['research-old', 'research-silent']]);
});

for (const role of ['executor', 'reviewer']) {
  test(`beside a live ${role} a researcher stays a sub-row`, async (t) => {
    const row = await rowFor(t, [agent('mover', role), research({ startedAt: iso(2) })]);
    assert.deepEqual(shape(row), ['run', role === 'reviewer' ? 1 : 0, 'mover', false, ['research-a']]);
  });
}

test('a background job alone leaves the row waiting', async (t) => {
  const job = agent('job-wait-1', 'executor', { kind: 'job', note: 'waiting for a build' });
  const row = await rowFor(t, [built(), job]);
  assert.deepEqual(shape(row), ['wait', 1, null, false, ['job-wait-1']]);
});

test('a failed gate stays red under a researcher', async (t) => {
  const row = await rowFor(t, [built(), research()], { check: { result: 'failed' } });
  assert.deepEqual(shape(row), ['fail', 2, null, false, ['research-a']]);
});

test('a failed run stays red under a researcher', async (t) => {
  const row = await rowFor(t, [built({ status: 'failed' }), research()]);
  assert.deepEqual(shape(row), ['fail', 0, 'exec-a', false, ['research-a']]);
});

test('a task that passed its gate keeps waiting for the merge', async (t) => {
  const row = await rowFor(t, [built(), research()], { check: { result: 'passed' } });
  assert.deepEqual(shape(row), ['wait', 3, null, false, ['research-a']]);
});

test('a merged task stays on the merge chain', async (t) => {
  const row = await rowFor(t, [built(), research({ startedAt: iso(0) })], { merged: true });
  assert.deepEqual([row.state, row.step, !!row.aside], ['wait', 4, false]);
});

test('a researcher on a task with an unfinished dependency: it runs, and waits on nothing while the researcher works', async (t) => {
  const row = await rowFor(t, [research()], { dependencies: 'TASK-9' });
  assert.deepEqual([row.state, row.agent.id, row.waitingOn], ['run', 'research-a', undefined]);
});

const asideRow = { id: 'TASK-7', title: 'Work 7', state: 'run', step: 1, aside: true, local: false, since: iso(20), agent: { id: 'research-a', role: 'researcher', model: 'sonnet', progress: 60, note: 'n', startedAt: iso(20), expectedMs: MIN } };
const plainRow = { id: 'TASK-7', title: 'Work 7', state: 'wait', step: 1, local: false, since: iso(13 * 60), agent: null };

test('the finish estimate times the task as waiting at its step, not as that step running', () => {
  const durations = { 'build|sonnet': 3, 'review|sonnet': 3, gateFast: 1, gateFull: 9, merge: 0.5, deploy: 3 };
  const now = Date.now();
  assert.deepEqual(computeEta({ rows: [asideRow], durations, now }), computeEta({ rows: [plainRow], durations, now }));
  assert.deepEqual(computeEta({ rows: [{ ...asideRow, step: 0 }], durations, now }), { idle: true });
});

// ---- what the page draws ----
const html = fs.readFileSync(path.join(MONITOR_DIR, 'index.html'), 'utf8');
const between = (begin, end) => { const from = html.indexOf(begin); const to = html.indexOf(end, from); assert.ok(from > 0 && to > from, `${begin} … ${end} is in the page`); return html.slice(from, to); };
const page = () => {
  const tx = (key, vars) => i18n.translate('en', key, vars);
  const text = (value) => String(value);
  return vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}
${between('const waitingIds = (row)', 'const ROLE_ICON')}
${between('const opsRow =', '// Side work (agents')}
; ({ opsRow, rowUsual, computeAlerts })`, {
    tx, txn: (key, _n, vars) => tx(key, vars), STEPS: tx('pipe.steps'), STEPS_LOCAL: tx('pipe.stepsLocal'), RUN_TEXT: tx('pipe.run'), WAIT_TEXT: tx('pipe.wait'), FAIL_TEXT: tx('pipe.fail'),
    lastState: null, gates: null, progressSources: new Map(), DASH: '—', NO_MODEL: '—', esc: text, bdi: text, bdiDir: () => '', ico: () => '', stIcon: () => '', taskSign: () => '', bugBefore: () => '', idCell: () => '', alsoRow: () => '', alsoTasksChip: () => '', waitingOnChip: () => '', resultTagOf: () => '',
    creditMark: () => '', stallBadge: () => '', stallClass: () => '', segs: () => '', sinceC: () => '', elapsedCell: (_since, usual) => `usual=${usual.ms}`, modelDot: (model) => `model=${model}`, laneIcon: () => '', pctCell: (_key, p) => `pct=${p.pct};`,
  });
};
const caption = (row) => page().opsRow(row).match(/<span class="sn">[^<]*<\/span> · ([^<]*)/)[1];

test('the row shows the researcher\'s own progress, model, clock and step, and says what it does when it reported no step', () => {
  const drawn = page().opsRow(asideRow);
  assert.match(drawn, /pct=60;/);
  assert.match(drawn, /model=sonnet/);
  assert.match(drawn, /usual=60000/);
  assert.equal(caption(asideRow), 'Researching');
  assert.equal(caption({ ...asideRow, agent: { ...asideRow.agent, step: 'comparing' } }), 'comparing');
});

test('a researcher past its usual time raises no late alert, at any step', () => {
  const { rowUsual, computeAlerts } = page();
  assert.equal(rowUsual({ ...asideRow, step: 2 }, null, null).ms, MIN);
  assert.equal(computeAlerts({ rows: [asideRow], now: Date.now() }).filter((a) => a.kind === 'late').length, 0);
});

test('a row that waits on another task is not captioned with a step nobody is on', () => {
  assert.equal(caption({ ...plainRow, waitingOn: 'TASK-9' }), 'Waiting on TASK-9');
  assert.equal(caption(plainRow), 'No agent on it right now', 'nobody on the review, and no wait for one on record');
});
