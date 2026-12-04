// Which tasks a deploy closes (plugin/monitor/lib/merged-tasks.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { closableTaskIds } = require('../plugin/monitor/lib/merged-tasks');

const created = { 754: '2026-11-28T10:00:00Z', 755: '2026-11-28T11:00:00Z', 757: '2026-11-28T17:39:00Z' };
const createdOf = (id) => created[id] || '';

test('only merge subjects count, task/ prefix allowed, a mention in another subject does not close anything', () => {
  const { ids } = closableTaskIds([
    { subject: 'Merge TASK-755: page', date: '2026-11-28T12:00:00Z' },
    { subject: 'Merge task/TASK-754', date: '2026-11-28T12:00:00Z' },
    { subject: 'TASK-300: fix (see TASK-301)', date: '2026-11-28T12:00:00Z' },
    { subject: 'Revert "Merge TASK-302"', date: '2026-11-28T12:00:00Z' },
  ], createdOf);
  assert.deepEqual(ids, ['755', '754']);
});

test('(backlog id TASK-n) names the real task and wins over the branch number and the date check', () => {
  const { ids } = closableTaskIds([{ subject: 'Merge TASK-755: page (backlog id TASK-754)', date: '2026-11-28T12:00:00Z' },
    { subject: 'Merge TASK-900 (backlog id TASK-757)', date: '2026-11-28T09:00:00Z' }], createdOf);
  assert.deepEqual(ids, ['754', '757']);
});

test('a task created after the merge is skipped and reported; a merge in the same minute as the creation still counts', () => {
  const r = closableTaskIds([{ subject: 'Merge TASK-757: pin', date: '2026-11-28T15:00:00Z' }, { subject: 'Merge TASK-755', date: '2026-11-28T11:00:00Z' }], createdOf);
  assert.deepEqual(r.ids, ['755']);
  assert.deepEqual(r.skipped, [{ id: '757', reason: 'created after the merge' }]);
});

test('unknown creation date never blocks; duplicates collapse', () => {
  const r = closableTaskIds([{ subject: 'Merge TASK-1', date: 'x' }, { subject: 'Merge TASK-1 again', date: 'x' }]);
  assert.deepEqual(r.ids, ['1']);
});

test('the minute of creation counts, the minute before does not', () => {
  const r = closableTaskIds([{ subject: 'Merge TASK-755', date: '2026-11-28T10:59:59Z' }], createdOf);
  assert.deepEqual(r.skipped, [{ id: '755', reason: 'created after the merge' }]);
});

test('a task that names its commit is closed by that merge and by no other', () => {
  const refs = new Map([['754', '1a2b3c4'], ['755', '5d6e7f8']]);
  const r = closableTaskIds([
    { sha: '1a2b3c47aa', subject: 'Merge TASK-755: page', date: '2026-11-28T12:00:00Z' },
    { sha: '5d6e7f8f00', subject: 'Merge TASK-756: cities', date: '2026-11-28T12:30:00Z' },
    { sha: '1111111111', subject: 'Merge TASK-755: again', date: '2026-11-28T13:00:00Z' },
  ], createdOf, refs);
  assert.deepEqual(r.ids, ['754', '755']);
  assert.deepEqual(r.skipped, [{ id: '755', reason: 'names another commit' }]);
});
