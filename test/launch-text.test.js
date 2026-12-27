// The pure text helpers of the hook recorder (plugin/monitor/lib/launch-text.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { firstLine, clip, refIn, taskRefOf, roleOf, roleTagOf, askedModelOf, worktreesNamedIn, recordIdOf, rowKeyIn, rowKeyLine, withRowKey } = require('../plugin/monitor/lib/launch-text');

test('firstLine skips blank lines, clip counts characters and marks the cut', () => {
  assert.equal(firstLine('\n   \nsecond\nthird'), 'second');
  assert.equal(firstLine(undefined), '');
  assert.equal(clip('  short  ', 10), 'short');
  assert.equal(clip('😀😀😀😀', 3), '😀😀…');
});

test('a task id comes from the description, else from a Task: line of the prompt, never from a mention', () => {
  assert.equal(refIn('fix task-12.1 now'), 'TASK-12.1');
  assert.equal(refIn('about Decision-7'), 'decision-7');
  assert.equal(taskRefOf('TASK-2 build', 'Task: TASK-3'), 'TASK-2');
  assert.equal(taskRefOf('build', '- **Task:** TASK-3'), 'TASK-3');
  assert.equal(taskRefOf('build', 'TASK-1 is Done, so go on'), '');
});

test('roleOf: the opening word, a noun near the start, a check, the agent type, else executor', () => {
  assert.equal(roleOf('general-purpose', 'TASK-12 review the diff'), 'reviewer');
  assert.equal(roleOf('general-purpose', 'TASK-10, TASK-11 and TASK-12 review the diffs'), 'reviewer');
  assert.equal(roleOf('general-purpose', 'Security review of TASK-3'), 'reviewer');
  assert.equal(roleOf('general-purpose', 'TASK-12 fix the review findings'), 'executor');
  assert.equal(roleOf('general-purpose', 'check the release notes'), 'researcher');
  assert.equal(roleOf('Explore', 'look around'), 'researcher');
  assert.equal(roleOf('Plan', 'the sign-in'), 'planner');
  assert.equal(roleOf('general-purpose', 'build the plan page'), 'executor');
});

test('roleTagOf takes the tag out of the description', () => {
  assert.deepEqual(roleTagOf('TASK-1 [Review] the diff'), { description: 'TASK-1 the diff', role: 'reviewer' });
  assert.deepEqual(roleTagOf('TASK-1 [executor] go'), { description: 'TASK-1 go', role: 'executor' });
  assert.deepEqual(roleTagOf('TASK-1 go'), { description: 'TASK-1 go', role: '' });
});

test('askedModelOf: a fork and a call without a model name none', () => {
  assert.equal(askedModelOf({ subagent_type: 'fork', model: 'opus' }), '');
  assert.equal(askedModelOf({ subagent_type: 'general-purpose' }), '');
});

test('worktreesNamedIn keeps folder names inside the worktrees folder only', () => {
  const root = path.resolve('/p');
  const config = { root, repo: root, worktreesDir: path.join(root, 'worktrees') };
  const text = `work in worktrees/one/src/a.js, then ${path.join(root, 'worktrees', 'two')}. Not src/three or worktrees/../x.`;
  assert.deepEqual(worktreesNamedIn(config, {}, text, 'again worktrees/one'), ['one', 'two']);
});

test('recordIdOf grows the suffix until no other agent has the id', () => {
  assert.equal(recordIdOf('reviewer', 'TASK-4', 'x', 'abcdef123'), 'review-task-4-abcdef');
  assert.equal(recordIdOf('executor', '', 'general-purpose', 'abcdef123', { 'exec-general-purpose-abcdef': { agentId: 'other' } }), 'exec-general-purpose-abcdef1');
  assert.equal(recordIdOf('planner', 'TASK-4', 'x', 'abcdef', { 'plan-task-4-abcdef': { agentId: 'other' } }), 'plan-task-4-abcdef-2');
});

test('the row-key line is added once, replacing an earlier one, and the last key is read back', () => {
  const input = { description: 'd', prompt: `do it\n\n${rowKeyLine('r-00000001')}` };
  const next = withRowKey(input, 'r-00000002');
  assert.equal(next.description, 'd');
  assert.equal(next.prompt, `do it\n\n${rowKeyLine('r-00000002')}`);
  assert.equal(rowKeyIn(next.prompt), 'r-00000002');
  assert.equal(rowKeyIn(`${rowKeyLine('r-00000001')}\n${rowKeyLine('r-00000003')}`), 'r-00000003');
  assert.equal(rowKeyIn('nothing'), '');
});
