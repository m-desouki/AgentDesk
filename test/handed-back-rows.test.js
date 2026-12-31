// What a waiting row of «Running now» is told about a review (server.js buildPipeline): handedAt after a run that handed back,
// the recorded wait of any kind, neither where no record says either. The words are in page.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, freshPort } = require('./helpers');

const MIN = 60 * 1000;
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * MIN).toISOString();
const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`;
const run = (task, role, extra = {}) => ({ id: `${role}-${task}`, role, status: 'done', task: `TASK-${task}`, model: 'sonnet', startedAt: iso(30), updatedAt: iso(4), ...extra });
const reviewed = (task, extra) => [run(task, 'executor', { startedAt: iso(60), updatedAt: iso(40) }), run(task, 'reviewer', extra)];
// recorded after the run and the gate below ended, unless a case says another time
const wait = (on, extra = {}) => ({ on, target: null, why: 'recorded by the test', at: iso(0.5), until: null, status: 'In Progress', ...extra });
const LATER = iso(-24 * 60);

const CASES = {
  1: { agents: [run(1, 'executor')] },
  2: { agents: [run(2, 'executor')], wait: wait('review') },
  3: { agents: [run(3, 'executor')], wait: wait('checks') },
  4: { agents: reviewed(4) },
  5: { agents: reviewed(5, { verdict: 'pass' }) },
  6: { agents: reviewed(6, { verdict: 'changes' }) },
  7: { agents: reviewed(7, { status: 'stopped' }) },
  8: { agents: [run(8, 'executor', { startedAt: iso(400), updatedAt: iso(350) }), run(8, 'reviewer', { status: 'working', startedAt: iso(300), updatedAt: iso(290) })] }, // no sign for hours: silent
  9: { agents: [run(9, 'executor')], check: { result: 'passed', startedAt: iso(3), finishedAt: iso(1) } },
  10: { agents: [run(10, 'executor')], wait: wait('release', { tags: [] }) },
  11: { agents: [run(11, 'executor')], wait: wait('time', { until: LATER }) },
  12: { agents: [run(12, 'executor')], wait: wait('other') },
  13: { agents: [run(13, 'executor')], wait: wait('task', { target: 'TASK-1' }) },
  14: { agents: [run(14, 'executor')], check: { result: 'passed', startedAt: iso(3), finishedAt: iso(1) }, wait: wait('checks') },
  15: { agents: reviewed(15, { verdict: 'pass' }), wait: wait('review') }, // the row is past the review
  16: { agents: [run(16, 'executor')], wait: wait('checks', { at: iso(10) }) }, // recorded before the build ended
  17: { agents: reviewed(17, { verdict: 'pass' }), wait: wait('other'), check: { result: 'running', startedAt: iso(0), batch: ['TASK-17', 'TASK-18'], task: 'TASK-17' } },
  18: { agents: reviewed(18, { verdict: 'pass' }), wait: wait('checks') }, // in the batch gate filed under TASK-17
};

test('a waiting row says a hand-back or a recorded wait for a review, and never one the records do not hold', async (t) => {
  const port = freshPort();
  const numbers = Object.keys(CASES);
  const project = makeProject({ withGit: true, config: { port }, files: Object.fromEntries(numbers.map((n) => [`backlog/tasks/task-${n} - Work-${n}.md`, taskFile(n)])) });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(project.stateDir, name), JSON.stringify(value));
  write('agents.json', Object.fromEntries(numbers.flatMap((n) => CASES[n].agents).map((a) => [a.id, a])));
  write('task-waits.json', Object.fromEntries(numbers.filter((n) => CASES[n].wait).map((n) => [`TASK-${n}`, CASES[n].wait])));
  write('checks.json', Object.fromEntries(numbers.filter((n) => CASES[n].check).map((n) => [`TASK-${n}`, { task: `TASK-${n}`, ...CASES[n].check, ...(CASES[n].check.result === 'running' ? { startedAt: new Date().toISOString() } : {}) }])));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const rows = new Map((await (await fetch(`${base}/api/state`)).json()).pipeline.rows.map((r) => [r.id, r]));
  const told = (n) => { const r = rows.get(`TASK-${n}`); return [r.step, r.state, r.recordedWait ? r.recordedWait.on : r.handedAt ? 'handed' : r.stopped ? 'stopped' : '']; };

  assert.deepEqual(told(1), [1, 'wait', 'handed'], 'the builder handed back');
  assert.equal(rows.get('TASK-1').handedAt, CASES[1].agents[0].updatedAt);
  assert.deepEqual(told(2), [1, 'wait', 'review'], 'a wait for a review is recorded');
  assert.deepEqual(told(3), [1, 'wait', 'checks'], 'a wait for something else claims no review');
  assert.deepEqual(told(4), [2, 'wait', 'handed'], 'a review with no verdict on record says no more than that it was handed back');
  assert.deepEqual(told(5), [2, 'wait', ''], 'a good review: the next step');
  assert.deepEqual(told(6), [0, 'wait', ''], 'changes asked: the build');
  assert.deepEqual(told(7), [1, 'wait', 'stopped'], 'a stopped review');
  assert.deepEqual(told(8), [1, 'wait', ''], 'a reviewer that went silent handed nothing back');
  assert.deepEqual(told(9), [3, 'wait', ''], 'a passed gate is its own record');
  for (const [n, on] of [[10, 'release'], [11, 'time'], [12, 'other'], [13, 'task']]) assert.deepEqual(told(n), [1, 'wait', on], on);
  assert.deepEqual(told(14), [3, 'wait', 'checks'], 'a recorded wait past the gate too');
  assert.deepEqual(rows.get('TASK-11').recordedWait, { on: 'time', target: null, why: 'recorded by the test', until: LATER });
  assert.equal(rows.get('TASK-13').recordedWait.target, 'TASK-1');
  assert.deepEqual(told(15), [2, 'wait', ''], 'a wait for a review ends where the row is past it');
  assert.deepEqual(told(16), [1, 'wait', 'handed'], 'a wait recorded before the latest step is left out');
  assert.equal(rows.get('TASK-17').state, 'run');
  assert.equal(rows.get('TASK-17').recordedWait, undefined, 'its own gate runs');
  // TASK-698: a task in a batch whose gate is filed under another of its tasks is in that gate, not waiting for it: the row runs at the
  // gate step and names the gate's task, and its recorded wait is still left out
  assert.deepEqual(told(18), [2, 'run', ''], 'the gate of the batch includes it');
  assert.equal(rows.get('TASK-18').gate, 'TASK-17');
});
