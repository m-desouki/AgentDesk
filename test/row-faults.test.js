// What a task's row says when the records are unusual: a merge made by hand, a failed gate, a later agent beside a builder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { git, makeProject, startScript, waitFor } = require('./helpers');

const MIN = 60 * 1000;
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * MIN).toISOString();
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n, status = 'In Progress', extra = '') => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: ${status}\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n${extra}---\n\n## Description\n\nwork\n`;
const agent = (id, role, extra = {}) => ({ id, role, status: 'done', task: 'TASK-7', note: `note ${id}`, model: 'sonnet', startedAt: iso(14 * 60), updatedAt: iso(13 * 60), ...extra });

// TASK-7 as the server tells it: its pipeline row and its line of «Remaining». prepare: git work done first, returning the
// commit the gate record carries.
const view = async (t, { agents = [], check, prepare, status, extra } = {}) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-7 - Work-7.md': taskFile(7, status, extra), 'backlog/tasks/task-9 - Work-9.md': taskFile(9, 'To Do') } });
  const commit = prepare ? prepare(project.root) : '';
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((a) => [a.id, a]))));
  if (check) fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify({ 'TASK-7': { task: 'TASK-7', startedAt: iso(12 * 60), finishedAt: iso(11 * 60), ...(commit ? { commit } : {}), ...check } }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const state = await (await fetch(`${base}/api/state`)).json();
  return { row: state.pipeline.rows.find((r) => r.id === 'TASK-7'), left: state.remaining.rows.find((r) => r.id === 'TASK-7') };
};

// A gate record's commit does not say that the task's work is merged. An attempt to read a merge from it gave these two false
// «merged» rows: whoever tries again meets them here.
const commitOn = (root, message) => git(root, 'commit', '-q', '--allow-empty', '-m', message);
const head = (root) => git(root, 'rev-parse', '--short', 'HEAD');

test('a clean new worktree gated on main\'s own head, then another branch merges main and main fast-forwards to it: not merged', async (t) => {
  const prepare = (root) => {
    git(root, 'branch', 'other');
    commitOn(root, 'main moves');
    const commit = head(root); // the new worktree of TASK-7 starts here and is gated with nothing of its own
    git(root, 'branch', 'my-work');
    git(root, 'checkout', '-q', 'other');
    commitOn(root, 'other work');
    git(root, 'merge', '-q', '--no-ff', '-m', "Merge branch 'main' into other", 'main');
    git(root, 'checkout', '-q', 'main');
    git(root, 'merge', '-q', '--ff-only', 'other');
    return commit;
  };
  const { row } = await view(t, { prepare, agents: [agent('exec-a', 'executor', { startedAt: iso(60), updatedAt: iso(40) })], check: { result: 'passed', startedAt: iso(30), finishedAt: iso(20) } });
  assert.deepEqual([row.step, row.state, row.commit === ''], [3, 'wait', false]);
});

test('part one merged by hand from an unrecognised branch, then a builder starts part two: the row runs the builder', async (t) => {
  const prepare = (root) => {
    git(root, 'checkout', '-q', '-b', 'my-work');
    commitOn(root, 'part one');
    const commit = head(root);
    git(root, 'checkout', '-q', 'main');
    git(root, 'merge', '-q', '--no-ff', '-m', 'bring it in', 'my-work');
    return commit;
  };
  const builder = agent('exec-b', 'executor', { status: 'working', startedAt: iso(-1), updatedAt: iso(0), lastActivity: iso(0) });
  const { row } = await view(t, { prepare, agents: [builder], check: { result: 'passed', startedAt: iso(30), finishedAt: iso(20) } });
  assert.deepEqual([row.step, row.state, row.agent?.id], [0, 'run', 'exec-b']);
});

test('a To Do task whose gate failed: «Remaining» says its check failed, not that it has no prerequisites', async (t) => {
  const { row, left } = await view(t, { status: 'To Do', check: { result: 'failed' } });
  assert.equal(row, undefined);
  assert.deepEqual([left.group, left.reason], ['notStarted', 'checkFailed']);
});

test('a build that came after the failed gate is what «Remaining» tells of', async (t) => {
  const { left } = await view(t, { status: 'To Do', check: { result: 'failed' }, agents: [agent('exec-a', 'executor', { startedAt: iso(3 * 60), updatedAt: iso(2 * 60) })] });
  assert.equal(left.reason, 'ran');
});

const waiter = (extra = {}) => agent('exec-a', 'executor', { waitingOn: 'TASK-9', startedAt: iso(90), updatedAt: iso(60), ...extra });
const later = (role, extra = {}) => agent('later-a', role, { startedAt: iso(30), updatedAt: iso(20), ...extra });

for (const role of ['researcher', 'planner']) {
  test(`a ${role} started after the builder does not drop what the builder said it waits on`, async (t) => {
    const { row } = await view(t, { agents: [waiter(), later(role)] });
    assert.equal(row.waitingOn, 'TASK-9');
  });
}

test('a newer builder that declares no wait clears it, and «none» said by a later researcher does too', async (t) => {
  assert.equal((await view(t, { agents: [waiter(), later('executor')] })).row.waitingOn, undefined);
  assert.equal((await view(t, { agents: [waiter(), later('researcher', { waitingOn: 'none' })] })).row.waitingOn, undefined);
});

test('an idle task that waits only on a dependency: «Remaining» names it once the row has left', async (t) => {
  const { row, left } = await view(t, { agents: [agent('exec-a', 'executor')], extra: 'dependencies: [TASK-9]\n' });
  assert.equal(row, undefined);
  assert.deepEqual([left.group, left.waitingOn], ['stalled', 'TASK-9']);
});

for (const [name, records] of [['past its gate', { check: { result: 'passed' } }], ['left by a stopped run', {}]]) {
  test(`an idle task ${name} waits on no dependency`, async (t) => {
    const status = name === 'past its gate' ? 'done' : 'stopped';
    const { left } = await view(t, { ...records, agents: [agent('exec-a', 'executor', { status })], extra: 'dependencies: [TASK-9]\n' });
    // no wait is named; a stopped run is the reason on record, a finished one records none
    assert.deepEqual([left.reason, left.waitingOn], [status === 'stopped' ? 'runStopped' : 'idle', undefined]);
  });
}

// A dependency the task does not get back is no cycle, whatever ended on the task.
for (const status of ['To Do', 'Blocked']) {
  for (const [name, records, run] of [['its last run was stopped', {}, 'stopped'], ['its gate passed', { check: { result: 'passed' } }, 'done'], ['its gate failed', { check: { result: 'failed' } }, 'done']]) {
    test(`a ${status} task with an open dependency after ${name}: it waits on it, no cycle`, async (t) => {
      const { left } = await view(t, { ...records, status, agents: [agent('exec-a', 'executor', { status: run })], extra: 'dependencies: [TASK-9]\n' });
      assert.deepEqual([left.waitingOn, left.cycleWith, left.reason === 'cycle'], ['TASK-9', undefined, false]);
      assert.equal(left.checkFailed, records.check?.result === 'failed' ? true : undefined, 'the failed check is said beside the wait');
    });
  }
}
