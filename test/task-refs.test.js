// Which branch and merge a task is about (plugin/monitor/lib/task-refs.js), beyond branches named task/TASK-n.
const test = require('node:test');
const assert = require('node:assert/strict');
const { taskRefsOf, mergedBranchOf, taskBranchOf, taskMergeOf } = require('../plugin/monitor/lib/task-refs');

test('a task names its branch and commit in its frontmatter or in a body line; anything that is not a ref is ignored', () => {
  assert.deepEqual(taskRefsOf('---\nid: TASK-3\n---\n\nnotes\n', { branch: 'fix/parser', commit: 'ABCDEF1' }), { refBranch: 'fix/parser', refCommit: 'abcdef1' });
  assert.deepEqual(taskRefsOf('---\nid: TASK-3\n---\n\n## Implementation Notes\n- **Branch:** `fix/login`\nCommit: 0123456789\n'), { refBranch: 'fix/login', refCommit: '0123456789' });
  assert.deepEqual(taskRefsOf('---\nbranch: x\n---\nBranch: ../etc\nCommit: not-a-sha\n'), { refBranch: '', refCommit: '' }, 'the frontmatter is not read as body, and bad values are dropped');
  assert.deepEqual(taskRefsOf('', { branch: ['list'], commit: 42 }), { refBranch: '', refCommit: '' });
});

test('the branch a merge subject names: GitHub pull requests and plain git merges', () => {
  assert.equal(mergedBranchOf('Merge pull request #29 from someone/fix/accuracy'), 'fix/accuracy');
  assert.equal(mergedBranchOf("Merge branch 'feature/x' into main"), 'feature/x');
  assert.equal(mergedBranchOf("Merge remote-tracking branch 'origin/fix/y'"), 'fix/y');
  assert.equal(mergedBranchOf('Merge TASK-5: thing'), '');
});

test('the task branch: named after the task first, then what the task says, then a worktree its agents declared', () => {
  const tips = new Map([['task/TASK-1', 'a1'], ['fix/two', 'b2'], ['wt-branch', 'c3']]);
  const worktrees = [{ path: '/p', branch: 'main' }, { path: '/p/worktrees/accuracy', branch: 'wt-branch' }, { path: '/p/worktrees/other', branch: 'other' }];
  const names = (id) => [`task/${id}`, id];
  assert.equal(taskBranchOf({ id: 'TASK-1', names: names('TASK-1'), task: { refBranch: 'fix/two' }, tips, worktrees }), 'task/TASK-1');
  assert.equal(taskBranchOf({ id: 'TASK-2', names: names('TASK-2'), task: { refBranch: 'fix/two' }, tips, worktrees }), 'fix/two');
  const agents = [{ task: 'TASK-3', worktrees: ['accuracy'] }, { task: 'TASK-4', worktrees: ['other'] }];
  assert.equal(taskBranchOf({ id: 'TASK-3', names: names('TASK-3'), task: {}, tips, agents, worktrees }), 'wt-branch');
  assert.equal(taskBranchOf({ id: 'TASK-5', names: names('TASK-5'), task: {}, tips, agents, worktrees }), '', 'another task\'s worktree is not this one\'s');
  assert.equal(taskBranchOf({ id: 'TASK-6', names: names('TASK-6'), task: { refBranch: 'main' }, tips, worktrees }), '', 'main is never a task branch');
});

test('the task merge: its own commit, else its branch tip, else the merge that names its (deleted) branch, else its id', () => {
  const merges = [
    { sha: 'm3', tip: 't3', subject: 'Merge pull request #29 from someone/fix/accuracy', backlogId: '' },
    { sha: 'm2', tip: 't2', subject: 'Merge TASK-2', backlogId: 'TASK-2' },
    { sha: 'abcdef123', tip: 't1', subject: 'Merge something', backlogId: '' },
  ];
  assert.equal(taskMergeOf({ id: 'TASK-9', branch: 'fix/accuracy', merges }).sha, 'm3', 'the pull request merge of a branch that is gone');
  assert.equal(taskMergeOf({ id: 'TASK-9', branch: 'fix/accuracy', tip: 'new-tip', merges }), null, 'a branch that still exists counts by its tip only');
  assert.equal(taskMergeOf({ id: 'TASK-9', branch: 'fix/accuracy', tip: 't3', merges }).sha, 'm3');
  assert.equal(taskMergeOf({ id: 'TASK-9', refCommit: 'abcdef1', merges }).sha, 'abcdef123');
  assert.equal(taskMergeOf({ id: 'TASK-2', merges }).sha, 'm2');
  assert.equal(taskMergeOf({ id: 'TASK-7', merges }), null);
});

test('a merge never belongs to a task created after it, unless the merge names the task with (backlog id TASK-n)', () => {
  const { mergeFitsTask, claimMerges } = require('../plugin/monitor/lib/task-refs');
  const merge = { sha: 'm1', tip: 't1', subject: 'Merge TASK-757', backlogId: 'TASK-757', date: '2026-11-28T15:00:00Z' };
  const late = { id: 'TASK-757', created_date: '2026-11-28T17:39:00Z' };
  const early = { id: 'TASK-757', created_date: '2026-11-28T09:00:00Z' };
  assert.equal(taskMergeOf({ id: 'TASK-757', merges: [merge], task: late }), null);
  assert.equal(taskMergeOf({ id: 'TASK-757', merges: [merge], task: early }).sha, 'm1');
  assert.equal(taskMergeOf({ id: 'TASK-757', merges: [{ ...merge, annotated: true }], task: late }).sha, 'm1', 'an explicit marker wins');
  assert.equal(mergeFitsTask(merge, null), true);
  assert.equal(mergeFitsTask(merge, { created_date: '' }), true, 'unknown date never blocks');
  const claimed = claimMerges([merge, { ...merge, sha: 'm2', backlogId: 'TASK-9' }], [late, { id: 'TASK-9', created_date: '2026-11-01T00:00:00Z' }]);
  assert.deepEqual(claimed.map((m) => m.backlogId), ['', 'TASK-9']);
  assert.equal(mergeFitsTask(merge, { created_date: '2026-11-28T15:00:00Z' }), true, 'the creation minute itself fits');
  assert.equal(mergeFitsTask(merge, { created_date: '2026-11-28T15:00:01Z' }), false);
});

test('a task\'s own commit claims its merge, whatever the subject says; that task gets no other merge by id', () => {
  const { claimMerges } = require('../plugin/monitor/lib/task-refs');
  const merges = [
    { sha: '5d6e7f8f00', tip: 'a', subject: 'Merge TASK-756', backlogId: 'TASK-756', date: '2026-11-28T12:30:00Z' },
    { sha: '1a2b3c47aa', tip: 'b', subject: 'Merge TASK-755', backlogId: 'TASK-755', date: '2026-11-28T12:00:00Z' },
    { sha: '9999999999', tip: 'c', subject: 'Merge TASK-754', backlogId: 'TASK-754', date: '2026-11-28T11:00:00Z' },
  ];
  const tasks = [
    { id: 'TASK-754', created_date: '2026-11-28T10:00:00Z', refCommit: '1a2b3c4' },
    { id: 'TASK-755', created_date: '2026-11-28T10:00:00Z', refCommit: '5d6e7f8' },
    { id: 'TASK-756', created_date: '2026-11-28T10:00:00Z' },
  ];
  assert.deepEqual(claimMerges(merges, tasks).map((m) => m.backlogId), ['TASK-755', 'TASK-754', ''], 'the last merge names TASK-754, which already holds another commit');
});

test('a created_date without a zone is UTC, whatever zone the machine is in', () => {
  const lib = require('path').join(__dirname, '..', 'plugin', 'monitor', 'lib');
  const script = `const { mergeFitsTask } = require('./task-refs'); const { suggestionSettled } = require('./owner-wait');
    const fits = (date) => mergeFitsTask({ date }, { created_date: '2026-11-28 15:00' });
    const settled = (createdAt) => suggestionSettled({ created_date: '2026-11-28 15:00' }, { type: 'dismiss_suggestion', status: 'done', createdAt }, { now: Date.parse('2026-11-28T18:00:00Z'), staleAfterMs: 1e12 });
    console.log(JSON.stringify([fits('2026-11-28T14:59:00Z'), fits('2026-11-28T15:01:00Z'), settled('2026-11-28T14:59:00Z'), settled('2026-11-28T15:01:00Z')]))`;
  for (const TZ of ['UTC', 'America/New_York', 'Asia/Tokyo'])
    assert.deepEqual(JSON.parse(require('child_process').execFileSync(process.execPath, ['-e', script], { cwd: lib, encoding: 'utf8', env: { ...process.env, TZ } })), [false, true, false, true], TZ);
});

test('the task a branch is named for: task-N, task-N-words, credit/task-N-words, task/TASK-N and TASK-N', () => {
  const { taskIdOfBranch } = require('../plugin/monitor/lib/task-refs');
  for (const name of ['task-9', 'task-9-short-words', 'credit/task-9-more-words', 'credit/task-9', 'task/TASK-9', 'TASK-9']) assert.equal(taskIdOfBranch(name), 'TASK-9', name);
  assert.equal(taskIdOfBranch('task-1.2'), 'TASK-1.2');
  assert.equal(taskIdOfBranch('task-9-2fa'), 'TASK-9', 'words may start with a digit when they hold a letter');
  assert.equal(taskIdOfBranch('credit/task-9-98e47249'), 'TASK-9');
  for (const name of ['task-9-3', 'fix/task-9', 'credit/task/TASK-9', 'task-', 'main', '']) assert.equal(taskIdOfBranch(name), '', name);
});
