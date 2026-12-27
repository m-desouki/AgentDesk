// A gate that waits for the machine lock (phase 'queued', no startedAt yet) is no run: its pipeline row waits, with the clock of the
// wait, and says that the gate has not started. A gate that runs is still a running row with its own start (TASK-453).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { git, makeProject, startScript, waitFor } = require('./helpers');
const i18n = require('../plugin/monitor/i18n');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`;
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();

// The row of TASK-7 once the server is up; checks.json is written then, so a record a few seconds old still counts as running.
const rowFor = async (t, checksOf, { merged } = {}) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-7 - Work-7.md': taskFile(7) } });
  if (merged) {
    git(project.root, 'checkout', '-q', '-b', 'task-7');
    git(project.root, 'commit', '-q', '--allow-empty', '-m', 'TASK-7 work');
    git(project.root, 'checkout', '-q', 'main');
    git(project.root, 'merge', '-q', '--no-ff', '-m', 'Merge task-7', 'task-7');
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 30000 });
  const head = git(project.root, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(project.stateDir, 'checks.json'), JSON.stringify(checksOf(head)));
  let row = null;
  await waitFor(async () => {
    const state = await (await fetch(`${base}/api/state`)).json();
    row = state.pipeline.rows.find((r) => r.id === 'TASK-7') || null;
    return row && row.gate;
  }, { what: 'the row to show the gate', timeoutMs: 15000 });
  return row;
};

test('a queued task gate: the row waits at the gate step, since it was queued, marked queued', async (t) => {
  const queuedAt = ago(2);
  const row = await rowFor(t, () => ({ 'TASK-7': { task: 'TASK-7', result: 'running', phase: 'queued', queuedAt, lane: 'fast', commit: 'abc1234' } }));
  assert.deepEqual([row.state, row.step, row.gate, row.lane, row.since, row.queued], ['wait', 2, 'TASK-7', 'fast', queuedAt, true]);
});

test('a running task gate is still a running row, since its own start, not marked queued', async (t) => {
  const startedAt = ago(1);
  const row = await rowFor(t, () => ({ 'TASK-7': { task: 'TASK-7', result: 'running', queuedAt: ago(30), startedAt, lane: 'fast', commit: 'abc1234' } }));
  assert.deepEqual([row.state, row.step, row.since, row.queued], ['run', 2, startedAt, undefined]);
});

test('a queued MAIN gate over a merged task: the row waits at the MAIN gate step, since it was queued', async (t) => {
  const queuedAt = ago(2);
  const row = await rowFor(t, (head) => ({
    'TASK-7': { task: 'TASK-7', result: 'passed', startedAt: ago(600), finishedAt: ago(500), commit: head },
    MAIN: { task: 'MAIN', result: 'running', phase: 'queued', queuedAt, lane: 'full', commit: head },
  }), { merged: true });
  assert.deepEqual([row.state, row.step, row.gate, row.since, row.queued], ['wait', 4, 'MAIN', queuedAt, true]);
});

test('the page says that the gate waits for its turn and has not started, in Arabic and in English', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  assert.match(html, /const pipeWhat = \(r\) => r\.queued && r\.state === 'wait' \? tx\('pipe\.queued'\)/);
  assert.equal(i18n.translate('ar', 'pipe.queued'), 'الفحص ينتظر دوره على الجهاز ولم يبدأ بعد');
  assert.equal(i18n.translate('en', 'pipe.queued'), 'The gate waits for its turn on the machine and has not started yet');
});
