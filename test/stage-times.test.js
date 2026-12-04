// Time per pipeline step: only what the records say, nothing guessed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { stageTimes, runTime, gateTime } = require('../plugin/monitor/lib/stage-times');

const T0 = Date.parse('2026-11-19T10:00:00Z');
const iso = (minutes) => new Date(T0 + minutes * 60000).toISOString();
const agent = (id, role, status, start, end, extra = {}) => ({ id, role, status, startedAt: iso(start), ...(end === null ? {} : { endedAt: iso(end) }), updatedAt: iso(end ?? start), ...extra });
const MIN = 60000;

test('stage times: build and review are the run time of finished agents; a working agent is not counted yet', () => {
  const agents = [agent('exec-1', 'executor', 'done', 0, 12), agent('exec-2', 'executor', 'failed', 20, 25), agent('rev-1', 'reviewer', 'done', 30, 34), agent('rev-2', 'reviewer', 'working', 40, null)];
  const times = stageTimes({ agents });
  assert.deepEqual(times, [17 * MIN, 4 * MIN, null, null, null, null, null]);
  assert.equal(runTime([agent('x', 'executor', 'working', 0, null)]), null);
  assert.equal(runTime([{ id: 'x', role: 'executor', status: 'done' }]), null, 'no timestamps, no time');
  assert.equal(runTime([{ id: 'x', role: 'executor', status: 'done', startedAt: iso(10), endedAt: iso(5) }]), null, 'an end before the start is not a duration');
  // an older row without endedAt: the last update is when it ended
  assert.equal(runTime([{ id: 'x', role: 'executor', status: 'done', startedAt: iso(0), updatedAt: iso(3) }]), 3 * MIN);
});

test('stage times: gates from their recorded seconds, merge from the gate end to the merge commit, deploy from the deploy agent', () => {
  const agents = [agent('exec-1', 'executor', 'done', 0, 10), agent('rev-1', 'reviewer', 'done', 11, 15), agent('deploy-12', 'executor', 'done', 60, 63)];
  const check = { result: 'passed', seconds: 41.4, finishedAt: iso(20) };
  const times = stageTimes({ agents, check, merge: { date: iso(26) }, fullGate: { result: 'passed', seconds: 292 } });
  assert.deepEqual(times, [10 * MIN, 4 * MIN, 41400, 6 * MIN, 292000, 3 * MIN, null], 'the live check has no record of its own');
  // missing or unusable records give nothing
  assert.deepEqual(stageTimes({ agents: [], check: { result: 'running', seconds: 5 }, merge: { date: iso(1) } }), [null, null, null, null, null, null, null]);
  assert.equal(stageTimes({ check: { result: 'failed', seconds: 30, finishedAt: iso(20) }, merge: { date: iso(26) } })[3], null, 'a failed gate does not start the wait for a merge');
  assert.equal(stageTimes({ check: { result: 'passed', seconds: 30, finishedAt: iso(30) }, merge: { date: iso(26) } })[3], null, 'a merge before the gate ended is not a wait');
  assert.equal(stageTimes({ check, merge: { date: '' } })[3], null);
  assert.equal(stageTimes({ check, merge: { date: iso(26) }, fullGate: null })[4], null, 'no full gate that contains the merge');
  assert.deepEqual([gateTime({ result: 'passed' }), gateTime({ result: 'passed', seconds: -1 }), gateTime(null)], [null, null, null]);
});

test('stage times: a local task has build and review only', () => {
  const agents = [agent('exec-1', 'executor', 'done', 0, 7), agent('rev-1', 'reviewer', 'done', 8, 9)];
  assert.deepEqual(stageTimes({ agents, local: true, check: { result: 'passed', seconds: 30, finishedAt: iso(10) } }), [7 * MIN, 1 * MIN, null]);
});
