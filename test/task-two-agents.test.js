// Two agents working on one task at once: the row names the chosen one in its cells and lists the other as `also`,
// so no working agent is counted in the header but missing from the table.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { makeProject, startScript, waitFor } = require('./helpers');

const MIN = 60 * 1000;
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`;
const agent = (id, role, task, model, extra = {}) => {
  const at = new Date(Date.now() - 2 * MIN).toISOString();
  return { id, role, status: 'working', task, note: `note ${id}`, model, startedAt: new Date(Date.now() - 20 * MIN).toISOString(), updatedAt: at, lastActivity: at, ...extra };
};
const stateWith = async (agents, t) => {
  const port = await freePort();
  const project = makeProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-7 - Work-7.md': taskFile(7) } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(Object.fromEntries(agents.map((a) => [a.id, a]))));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  return (await fetch(`${base}/api/state`)).json();
};
const rowOf = (state, id) => state.pipeline.rows.find((r) => r.id === id);

test('an executor and a reviewer working on one task: one row, the reviewer is shown too, with model, note, progress and step', async (t) => {
  const state = await stateWith([
    agent('exec-a', 'executor', 'TASK-7', 'sonnet', { progress: 40, step: 'running the MAIN check' }),
    agent('rev-a', 'reviewer', 'TASK-7', 'fable', { progress: 10, step: 'reading the diff' }),
  ], t);
  const rows = state.pipeline.rows.filter((r) => r.id === 'TASK-7');
  assert.equal(rows.length, 1, 'still one row per task');
  const row = rows[0];
  const seen = [row.agent, ...(row.also || [])].filter(Boolean);
  assert.deepEqual(seen.map((a) => a.id).sort(), ['exec-a', 'rev-a'], 'every working agent is on the row');
  assert.equal(new Set(seen.map((a) => a.id)).size, 2, 'none twice');
  const other = seen.find((a) => a !== row.agent);
  assert.equal(row.also.length, 1);
  assert.equal(other.id, row.also[0].id);
  const byId = Object.fromEntries(seen.map((a) => [a.id, a]));
  assert.deepEqual([byId['rev-a'].model, byId['rev-a'].note, byId['rev-a'].progress, byId['rev-a'].step], ['fable', 'note rev-a', 10, 'reading the diff']);
  assert.deepEqual([byId['exec-a'].model, byId['exec-a'].progress, byId['exec-a'].step], ['sonnet', 40, 'running the MAIN check']);
});

test('one working agent: no `also`; an agent that already finished is not listed', async (t) => {
  const state = await stateWith([agent('exec-a', 'executor', 'TASK-7', 'sonnet'), agent('rev-old', 'reviewer', 'TASK-7', 'fable', { status: 'done' })], t);
  const row = rowOf(state, 'TASK-7');
  assert.equal(row.agent.id, 'exec-a');
  assert.equal(row.also, undefined);
});

test('three working agents on one task: the chosen one plus two in `also`', async (t) => {
  const state = await stateWith([agent('exec-a', 'executor', 'TASK-7', 'sonnet'), agent('exec-b', 'executor', 'TASK-7', 'opus'), agent('rev-a', 'reviewer', 'TASK-7', 'fable')], t);
  const row = rowOf(state, 'TASK-7');
  assert.equal(1 + row.also.length, 3);
  assert.equal(new Set([row.agent.id, ...row.also.map((a) => a.id)]).size, 3);
});

test('the page draws a sub-row for each agent in `also`, under the task row', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
  assert.match(html, /\(r\.also \|\| \[\]\)\.map\(\(x\) => alsoRow\(r, x\)\)/);
  const row = /const alsoRow = \(r, a\) => \{[\s\S]*?\n\};/.exec(html)[0];
  for (const part of ['modelDot(a.model)', 'a.note', 'pctCell(key, verb)', 'barCell(verb, a.credit)', 'a.step']) assert.ok(row.includes(part), part);
});
