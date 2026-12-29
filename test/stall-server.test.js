// What the server sends for a quiet agent. A transcript agent that is only quiet stays on its task row (state 'run') and
// wears the stall badge; it does not turn "silent" and drop out. Only an agent inside a never-answered tool call, or a row recorded
// by hand, is presumed gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeProject, startScript, waitFor, freshPort } = require('./helpers');
const { fileOf } = require('../plugin/monitor/lib/agent-beat');

const MIN = 60 * 1000;
const taskFile = (n) => `---\nid: TASK-${n}\ntitle: Work ${n}\nstatus: In Progress\ncreated_date: '2026-11-19T10:00:00Z'\nlabels: []\n---\n\n## Description\n\nwork\n`;
const agentRow = (id, task, quietMin, extra = {}) => {
  const at = new Date(Date.now() - quietMin * MIN).toISOString();
  return { id, role: 'executor', status: 'working', task, note: `note ${id}`, model: 'sonnet', startedAt: new Date(Date.now() - 120 * MIN).toISOString(), updatedAt: at, lastActivity: at, ...extra };
};

const stateWith = async (agents, t) => {
  const port = freshPort();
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

test('a transcript agent quiet for 20 minutes keeps its task row running and carries the amber stall', async (t) => {
  const state = await stateWith([agentRow('exec-quiet', 'TASK-7', 20)], t);
  const row = rowOf(state, 'TASK-7');
  assert.equal(row.state, 'run');
  assert.equal(row.agent.id, 'exec-quiet');
  assert.equal(row.agent.stall.level, 'warn');
  const worker = state.workers.find((w) => w.name === 'exec-quiet');
  assert.equal(worker.status, 'working', 'the Agents list agrees with the row');
  assert.equal(worker.active, true);
});

test('a transcript agent quiet for 35 minutes is red, and still on its row', async (t) => {
  const state = await stateWith([agentRow('exec-stalled', 'TASK-7', 35)], t);
  assert.equal(rowOf(state, 'TASK-7').state, 'run');
  assert.equal(rowOf(state, 'TASK-7').agent.stall.level, 'bad');
});

test('between 12 and 15 minutes quiet nothing flickers: no badge yet, and the agent stays on its task row and in the live list', async (t) => {
  const state = await stateWith([agentRow('exec-mid', 'TASK-7', 13), agentRow('side-mid', '', 13), agentRow('side-late', '', 20)], t);
  const row = rowOf(state, 'TASK-7');
  assert.equal(row.state, 'run');
  assert.equal(row.agent.stall, undefined);
  const loose = Object.fromEntries(state.pipeline.loose.map((a) => [a.id, a]));
  assert.ok(loose['side-mid'] && loose['side-mid'].live, 'the side job is still listed');
  assert.equal(loose['side-mid'].stall, undefined);
  assert.equal(loose['side-late'].stall.level, 'warn');
});

test('an agent inside a tool call that never answered, or a hand-recorded row, is still presumed gone after 45 minutes', async (t) => {
  const handRecorded = agentRow('hand-old', '', 50);
  delete handRecorded.lastActivity;
  const state = await stateWith([agentRow('exec-tool', 'TASK-7', 50, { inTool: true }), handRecorded], t);
  assert.notEqual(rowOf(state, 'TASK-7').state, 'run');
  assert.equal(state.pipeline.loose.some((a) => a.id === 'hand-old'), false);
});

test('the reported progress and step reach the task row, the side-work row and the Agents list', async (t) => {
  const state = await stateWith([agentRow('exec-rep', 'TASK-7', 1, { progress: 40, step: 'writing tests' }), agentRow('side-rep', '', 1, { progress: 55, step: 'sketching' })], t);
  assert.deepEqual([rowOf(state, 'TASK-7').agent.progress, rowOf(state, 'TASK-7').agent.step], [40, 'writing tests']);
  const side = state.pipeline.loose.find((a) => a.id === 'side-rep');
  assert.deepEqual([side.progress, side.step], [55, 'sketching']);
  const worker = state.workers.find((w) => w.name === 'exec-rep');
  assert.deepEqual([worker.progress, worker.step], [40, 'writing tests']);
});

// The time the machine slept is not silence, and a start of the server is no sleep: it was silent before it, and is told at once.
test('a server started again tells at once of an agent that has been quiet past the limit', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, language: 'en' } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'by-hand': agentRow('by-hand', '', 45) }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const feed = () => { try { return fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'); } catch { return ''; } };
  await waitFor(() => /by-hand/.test(feed()), { what: 'the notice at the first sweep', timeoutMs: 20000 });
});

test('no silence notice for an agent that handed its report back and only waits on its background command', async (t) => {
  const port = freshPort();
  const project = makeProject({ withGit: true, config: { port, language: 'en' } });
  fs.mkdirSync(project.stateDir, { recursive: true });
  const trail = fileOf(project.stateDir, 'agent-back01');
  fs.mkdirSync(path.dirname(trail), { recursive: true });
  fs.writeFileSync(trail, 'j bjob1\n+ SubagentHandback m\n- SubagentHandback m\n=\n');
  const quietSince = (Date.now() - 45 * MIN) / 1000;
  fs.utimesSync(trail, quietSince, quietSince);
  const back = agentRow('handed-back', '', 45, { agentId: 'agent-back01', waitingBackground: 1, recordedBy: 'hook' });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify({ 'handed-back': back, 'by-hand': agentRow('by-hand', '', 45) }));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const feed = () => { try { return fs.readFileSync(path.join(project.stateDir, 'feed.jsonl'), 'utf8'); } catch { return ''; } };
  await waitFor(() => /by-hand/.test(feed()), { what: 'the sweep that tells of the other one', timeoutMs: 20000 });
  assert.doesNotMatch(feed(), /handed-back/);
});
