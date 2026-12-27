// Two cases of the agents audit, replayed from the hook events with fake times: an agent that waits for its own foreground agent, and an
// agent resumed after its finished row moved to the archive.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { MONITOR_DIR, makeStartedProject, readJson, runScript, startScript, waitFor } = require('./helpers');
const { session, agentsOf, rowOf, age } = require('./support/hook-events');
const { refreshActivity } = require('../plugin/monitor/lib/agent-activity');
const { isPresumedGone } = require('../plugin/monitor/lib/agent-stall');
const { liveView } = require('../plugin/monitor/lib/agent-tasks');

const A = { id: 'a1111111aa' };
const B = { id: 'b2222222bb' };
const C = { id: 'c3333333cc' };

// A runs an agent of its own in the foreground: its Agent call stays open while the child works.
const nested = () => {
  const project = makeStartedProject();
  const s = session(project);
  s.launch('toolu_a', { description: 'TASK-1 build' }); s.start(A);
  s.before(A, 'Agent', { description: 'helper' });
  s.launch('toolu_b', { description: 'helper' }, A); s.start(B);
  s.before(B, 'Bash');
  return { project, s };
};
const seen = (project) => {
  refreshActivity({ stateDir: project.stateDir });
  const agents = agentsOf(project);
  const gone = (row) => isPresumedGone(row, Date.now(), agents);
  return { a: rowOf(project, A), b: rowOf(project, B), gone, view: liveView(agents, { isGone: gone }) };
};

test('an agent that waits more than 45 minutes for its own foreground agent is not gone, and the child keeps its task', () => {
  const { project, s } = nested();
  refreshActivity({ stateDir: project.stateDir });
  age(project, A, 50);
  s.after(B, 'Bash'); s.before(B, 'Read');
  const { a, b, gone, view } = seen(project);
  assert.equal(a.inTool, true);
  assert.equal(b.parentAgentId, A.id);
  assert.equal(gone(a), false);
  assert.equal(view[b.id].task, 'TASK-1');
});

test('the same two levels down: the agent at the top waits while the one at the bottom works', () => {
  const { project, s } = nested();
  s.before(B, 'Agent', { description: 'deeper' });
  s.launch('toolu_c', { description: 'deeper' }, B); s.start(C);
  s.before(C, 'Read');
  refreshActivity({ stateDir: project.stateDir });
  age(project, A, 50); age(project, B, 50);
  const { a, b, gone } = seen(project);
  assert.deepEqual([gone(a), gone(b)], [false, false]);
});

test('when the child is gone too, both are', () => {
  const { project } = nested();
  refreshActivity({ stateDir: project.stateDir });
  age(project, A, 50); age(project, B, 50);
  const { a, b, gone } = seen(project);
  assert.deepEqual([gone(a), gone(b)], [true, true]);
});

const freePort = () => new Promise((resolve) => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

test('the page shows the waiting agent and its child as working', async (t) => {
  const port = await freePort();
  const project = makeStartedProject({ withGit: true, config: { port }, files: { 'backlog/tasks/task-1 - Work.md': '---\nid: TASK-1\ntitle: Work\nstatus: In Progress\nlabels: []\n---\n' } });
  const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const row = (id, extra) => ({ id, agentId: id, role: 'executor', status: 'working', task: 'TASK-1', note: id, startedAt: at(60), updatedAt: at(50), recordedBy: 'hook', ...extra });
  const rows = { parent: row('parent', { inTool: true, lastActivity: at(50) }), child: row('child', { sideOf: 'TASK-1', parentAgentId: 'parent', lastActivity: at(1) }) };
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(rows));
  const server = startScript(project, 'server.js', []);
  t.after(async () => { server.child.kill('SIGTERM'); await server.exited; });
  const state = () => fetch(`http://127.0.0.1:${port}/api/state`);
  await waitFor(async () => { try { return (await state()).ok; } catch { return false; } }, { what: 'the server to answer', timeoutMs: 15000 });
  const { workers, pipeline } = await (await state()).json();
  assert.deepEqual(workers.map((one) => [one.name, one.status, one.taskId]).sort(), [['child', 'working', 'TASK-1'], ['parent', 'working', 'TASK-1']]);
  assert.equal(pipeline.rows[0].agent.id, 'parent');
});

// The row is finished, a day passes and the sweep moves it out of agents.json.
const archived = () => {
  const project = makeStartedProject();
  const s = session(project);
  s.launch('toolu_a', { description: 'TASK-1 build' }); s.start(A);
  s.answer('toolu_a', A, 'async_launched');
  s.agentStop(A);
  const { id, note } = rowOf(project, A);
  age(project, A, 25 * 60);
  assert.equal(runScript(project, path.join(MONITOR_DIR, 'lib', 'archive-agents.js')).status, 0);
  assert.equal(rowOf(project, A), undefined);
  return { project, s, id, note };
};
const archivedRows = (project) => fs.readdirSync(path.join(project.stateDir, 'archive')).flatMap((name) => Object.values(readJson(path.join(project.stateDir, 'archive', name))));

test('an agent resumed after its row was archived gets its own row back, not a waiting launch of the same type', () => {
  const { project, s, id, note } = archived();
  s.launch('toolu_n', { description: 'TASK-9 build' });
  s.start(A);
  const back = rowOf(project, A);
  assert.deepEqual([back.id, back.task, back.note, back.status], [id, 'TASK-1', note, 'working']);
  assert.deepEqual(archivedRows(project), [], 'it is not counted twice');
  s.start(B);
  assert.equal(rowOf(project, B).task, 'TASK-9', 'the launch is still there for its own agent');
});

test('the same when the answer to the message comes before the start, and it names another task', () => {
  const { project, s } = archived();
  s.after(null, 'SendMessage', { to: A.id, summary: 'TASK-7: build the export', message: 'Go on.' }, { success: true, resumedAgentId: A.id });
  s.start(A);
  assert.equal(rowOf(project, A).task, 'TASK-7');
  assert.deepEqual(Object.values(agentsOf(project)).map((row) => row.task).sort(), ['TASK-1', 'TASK-7']);
});
