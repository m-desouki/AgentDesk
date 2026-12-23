// A crashed agent sends no SubagentStop. Any open row with a trail that is not inside a tool call and has been quiet for an hour is closed
// as stopped ("silent"), hook row or not; an agent inside a tool call stays open. The other ends: agent-trail.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MONITOR_DIR, makeProject } = require('./helpers');
const { closeEndedAgents } = require(path.join(MONITOR_DIR, 'lib', 'ended-agents'));
const { fileOf } = require(path.join(MONITOR_DIR, 'lib', 'agent-beat'));

const MIN = 60 * 1000;
const NOW = Date.now();
const agoIso = (minutes) => new Date(NOW - minutes * MIN).toISOString();

const setup = (rows) => {
  const project = makeProject();
  const agents = {};
  for (const [id, { quietMin, trail = '+ Read m\n- Read m\n', ...row }] of Object.entries(rows)) {
    agents[id] = { id, role: 'executor', status: 'working', task: 'TASK-7', startedAt: agoIso(800), updatedAt: agoIso(quietMin), agentId: `agent-${id}`, ...row };
    if (!trail) continue;
    const file = fileOf(project.stateDir, `agent-${id}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, trail);
    fs.utimesSync(file, (NOW - quietMin * MIN) / 1000, (NOW - quietMin * MIN) / 1000);
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents));
  return project;
};
const rowsOf = (project) => JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'));
const close = (project) => closeEndedAgents({ stateDir: project.stateDir, now: NOW });

test('a hook row and a hand-recorded row with a trail, quiet for 70 minutes, are closed as stopped (silent)', () => {
  const project = setup({ 'hook-row': { quietMin: 70, recordedBy: 'hook' }, 'hand-row': { quietMin: 70 }, 'fresh-row': { quietMin: 20 } });
  assert.deepEqual(close(project).sort(), ['hand-row', 'hook-row']);
  const rows = rowsOf(project);
  for (const id of ['hook-row', 'hand-row']) assert.deepEqual([rows[id].status, rows[id].endReason, rows[id].endedBy], ['stopped', 'silent', 'monitor-silent']);
  assert.equal(rows['fresh-row'].status, 'working', 'quiet for 20 minutes is a stall badge, not an end');
});

test('an agent inside a tool call stays open however long it is quiet', () => {
  const project = setup({ 'tool-row': { quietMin: 200, recordedBy: 'hook', trail: '+ Bash m\n' } });
  assert.deepEqual(close(project), []);
  assert.equal(rowsOf(project)['tool-row'].status, 'working');
});

test('a row recorded by hand with no trail, and deploy rows, are never closed', () => {
  const project = setup({ 'manual-row': { quietMin: 790, trail: '' }, 'deploy-abc': { quietMin: 790, recordedBy: 'hook' } });
  assert.deepEqual(close(project), []);
});

test('a row closed by the sweep ends when its agent went quiet, not at the sweep time (0.2.42)', () => {
  const project = setup({ 'late-row': { quietMin: 70, recordedBy: 'hook' } });
  assert.deepEqual(close(project), ['late-row']);
  const row = rowsOf(project)['late-row'];
  assert.equal(Math.round((NOW - Date.parse(row.endedAt)) / MIN), 70, 'endedAt is the last event');
  assert.equal(row.updatedAt, new Date(NOW).toISOString(), 'updatedAt is when the monitor learned it');
});
