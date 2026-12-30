// The "Today" card: counts since local midnight, from the records only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { todaySummary, startOfLocalDay, deployRecords } = require('../plugin/monitor/lib/today');

const now = new Date(2026, 10, 19, 15, 30, 0).getTime(); // local time: the day boundary is the machine's own midnight
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();

test('today: everything is counted from local midnight, and yesterday is not today', () => {
  assert.equal(new Date(startOfLocalDay(now)).getHours(), 0);
  assert.equal(startOfLocalDay(now), new Date(2026, 10, 19, 0, 0, 0).getTime());
  const summary = todaySummary({
    now,
    agents: { a: { startedAt: at(1) }, b: { startedAt: at(15) }, c: { startedAt: at(16) }, d: {}, e: null },
    gateRuns: { fast: [{ at: at(2) }, { at: at(3) }, { at: at(20) }], full: [{ at: at(1) }, { at: 'not a date' }] },
    checks: { MAIN: { result: 'failed', finishedAt: at(1) }, 'TASK-1': { result: 'failed', finishedAt: at(30) }, 'TASK-2': { result: 'passed', finishedAt: at(1) }, 'TASK-3': { result: 'running' } },
    decisions: [{ closed: true, changedMs: now - HOUR }, { closed: true, changedMs: now - 20 * HOUR }, { closed: false, changedMs: now }, { closed: true, changedMs: NaN }],
    deploys: [{ deployedAt: at(1), commit: 'abc1234' }, { deployedAt: at(5), commit: 'abc1233' }, { deployedAt: at(40), commit: 'abc1232' }],
    deployedTasks: ['TASK-9', 'TASK-8', 'TASK-9'],
    usage: { totals: { today: { costUsd: 10.81, costPartial: true } } },
  });
  assert.deepEqual(summary, { since: new Date(2026, 10, 19).toISOString(), agents: 2, gatesPassed: 3, gatesFailed: 1, decisionsClosed: 1, deploys: 2, deployedTasks: ['TASK-9', 'TASK-8'], costUsd: 10.81, costPartial: true });
  const empty = todaySummary({ now });
  assert.deepEqual([empty.agents, empty.gatesPassed, empty.gatesFailed, empty.decisionsClosed, empty.deploys, empty.deployedTasks.length, 'costUsd' in empty], [0, 0, 0, 0, 0, 0, false], 'no usage summary, no cost: not a zero');
  assert.equal('costUsd' in todaySummary({ now, usage: { totals: { today: { total: 5 } } } }), false);
});

test('today: deploy.json is the last deploy and its history, newest first', () => {
  assert.deepEqual(deployRecords({ release: 'r3', commit: 'c3', deployedAt: at(1), history: [{ release: 'r2', commit: 'c2', deployedAt: at(30) }, { release: 'broken' }] }).map((record) => record.commit), ['c3', 'c2']);
  assert.deepEqual(deployRecords({}), []);
  assert.deepEqual(deployRecords(null), []);
});

// The Today card left the page (TASK-670): its numbers are the «Whole project» panel of the Agents tab, test/project-totals.test.js.
// The server still counts the day: the Deploys panel says what went out today.

test('today: agents exclude job rows, gates failed counts runs, decisions closed come from the server list', () => {
  const agents = {
    'exec-1': { startedAt: at(1) }, 'rev-2': { startedAt: at(2) },
    'job-gate-main-aaa': { id: 'job-gate-main-aaa', status: 'failed', startedAt: at(3), updatedAt: at(2) },
    'job-gate-main-bbb': { id: 'job-gate-main-bbb', status: 'failed', startedAt: at(2), updatedAt: at(1) },
    'job-gate-main-ccc': { id: 'job-gate-main-ccc', status: 'done', startedAt: at(1), updatedAt: at(1) },
    'job-gate-main-old': { id: 'job-gate-main-old', status: 'failed', startedAt: at(40), updatedAt: at(39) },
    'deploy-abc12345': { startedAt: at(1) }, 'merge-wait': { startedAt: at(1) },
  };
  const summary = todaySummary({ now, agents, checks: { MAIN: { result: 'failed', finishedAt: at(1) }, 'TASK-7': { result: 'failed', finishedAt: at(1) } } });
  assert.equal(summary.agents, 2, 'only real subagents');
  assert.equal(summary.gatesFailed, 3, 'two MAIN runs (the latest record is the same gate, not a third) + TASK-7 with no job row');
});

test('today: a closed decision counts from the owner\'s decide click, the file time only when there was no click', () => {
  const { decisionClosedAt } = require('../plugin/monitor/lib/today');
  const fileMs = now - HOUR; // touched today
  assert.equal(decisionClosedAt({ choice: 'accepted', createdAt: at(72) }, fileMs), now - 72 * HOUR);
  assert.equal(decisionClosedAt({ choice: 'rejected', createdAt: at(2) }, fileMs), now - 2 * HOUR);
  assert.equal(decisionClosedAt(undefined, fileMs), fileMs, 'closed in chat: the file time');
  assert.equal(decisionClosedAt({ choice: 'later', createdAt: at(72) }, fileMs), fileMs, 'not a decide answer');
  assert.equal(decisionClosedAt({ choice: 'accepted', createdAt: 'garbage' }, fileMs), fileMs);
});
