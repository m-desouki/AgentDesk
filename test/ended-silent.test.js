// A crashed agent sends no SubagentStop. Any open row with a transcript trail that is not inside a tool call and has
// been quiet for an hour is closed as stopped ("silent"), hook row or not; an agent inside a tool call stays open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MONITOR_DIR, makeProject, tmpDir } = require('./helpers');
const { closeEndedAgents, endReasonOf } = require(path.join(MONITOR_DIR, 'lib', 'ended-agents'));

const MIN = 60 * 1000;
const NOW = Date.now();
const agoIso = (minutes) => new Date(NOW - minutes * MIN).toISOString();

const setup = (rows) => {
  const project = makeProject();
  const dir = tmpDir('agentdesk-ended-');
  const agents = {};
  for (const [id, { quietMin, withFile = true, ...row }] of Object.entries(rows)) {
    const transcript = path.join(dir, `${id}.jsonl`);
    if (withFile) { fs.writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } })}\n`); fs.utimesSync(transcript, (NOW - quietMin * MIN) / 1000, (NOW - quietMin * MIN) / 1000); }
    agents[id] = { id, role: 'executor', status: 'working', task: 'TASK-7', startedAt: agoIso(300), updatedAt: agoIso(quietMin), ...(withFile ? { transcript } : {}), ...row };
  }
  fs.mkdirSync(project.stateDir, { recursive: true });
  fs.writeFileSync(path.join(project.stateDir, 'agents.json'), JSON.stringify(agents));
  return project;
};
const rowsOf = (project) => JSON.parse(fs.readFileSync(path.join(project.stateDir, 'agents.json'), 'utf8'));

test('a hook row and a hand-recorded row with a transcript, quiet for 70 minutes, are closed as stopped (silent)', () => {
  const project = setup({ 'hook-row': { quietMin: 70, recordedBy: 'hook' }, 'hand-row': { quietMin: 70 }, 'fresh-row': { quietMin: 20 } });
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root, now: NOW }).sort(), ['hand-row', 'hook-row']);
  const rows = rowsOf(project);
  for (const id of ['hook-row', 'hand-row']) assert.deepEqual([rows[id].status, rows[id].endReason, rows[id].endedBy], ['stopped', 'silent', 'transcript-silent']);
  assert.equal(rows['fresh-row'].status, 'working', 'quiet for 20 minutes is a stall badge, not an end');
});

test('an agent inside a tool call stays open however long it is quiet', () => {
  const project = setup({ 'tool-row': { quietMin: 200, recordedBy: 'hook', inTool: true, lastActivity: agoIso(200) } });
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root, now: NOW }), []);
  assert.equal(rowsOf(project)['tool-row'].status, 'working');
});

test('rows with no transcript trail, and deploy rows, are never closed; the interrupt-line rule still applies to hook rows', () => {
  const project = setup({ 'manual-row': { quietMin: 500, withFile: false }, 'deploy-abc': { quietMin: 500, recordedBy: 'hook' } });
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root, now: NOW }), []);
  const interrupted = setup({ 'int-row': { quietMin: 10, recordedBy: 'hook' } });
  const row = rowsOf(interrupted)['int-row'];
  fs.writeFileSync(row.transcript, `${JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })}\n`);
  fs.utimesSync(row.transcript, (NOW - 10 * MIN) / 1000, (NOW - 10 * MIN) / 1000);
  assert.equal(endReasonOf(row, interrupted.root, NOW), 'interrupted');
  assert.equal(endReasonOf({ ...row, recordedBy: '' }, interrupted.root, NOW), '', 'only hook rows use the interrupt line');
});

test('a row closed by the sweep ends when its transcript went quiet, not at the sweep time (0.2.42)', () => {
  const project = setup({ 'late-row': { quietMin: 70, recordedBy: 'hook' } });
  assert.deepEqual(closeEndedAgents({ stateDir: project.stateDir, root: project.root, now: NOW }), ['late-row']);
  const row = rowsOf(project)['late-row'];
  assert.equal(Math.round((NOW - Date.parse(row.endedAt)) / MIN), 70, 'endedAt is the last transcript write');
  assert.equal(row.updatedAt, new Date(NOW).toISOString(), 'updatedAt is when the monitor learned it');
});
