// An agent's last activity from its own transcript (plugin/monitor/lib/agent-activity.js): copied into agents.json by the
// server's sweep, and the base of the "silent" verdict (busy but quiet is not silent; a dead run is silent in ~12 min).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR, MONITOR_DIR, makeProject, runScript, readJson, tmpDir } = require('./helpers');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const { refreshActivity, transcriptActivityOf, isSilent, lastActivityMs, ACTIVE_QUIET_MS, UPDATE_QUIET_MS } = require(path.join(MONITOR_DIR, 'lib', 'agent-activity'));
const MIN = 60 * 1000;

const startAgent = (project, agentId) => {
  const transcriptDir = tmpDir('agentdesk-activity-');
  const fire = (event) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: project.root }).status, 0);
  fire({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { description: 'TASK-9 build it', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire({ hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: 'general-purpose', transcript_path: path.join(transcriptDir, 's1.jsonl') });
  return Object.values(readJson(path.join(project.stateDir, 'agents.json'))).find((row) => row.agentId === agentId);
};
const writeTranscript = (file, entries, mtimeMs) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
};
const toolCall = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } };
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } };
const rowOf = (project, id) => readJson(path.join(project.stateDir, 'agents.json'))[id];

test('AA1: the sweep copies the transcript time into the row as lastActivity; nothing is written while it has not moved', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact1');
  assert.deepEqual(refreshActivity({ stateDir: project.stateDir, root: project.root }), [], 'no transcript yet: nothing to copy');
  const at = Date.now() - 2 * MIN;
  writeTranscript(row.transcript, [toolCall, toolResult], at);
  assert.deepEqual(refreshActivity({ stateDir: project.stateDir, root: project.root }), [row.id]);
  const updated = rowOf(project, row.id);
  assert.ok(Math.abs(Date.parse(updated.lastActivity) - at) < 1000);
  assert.equal(updated.inTool, undefined, 'the newest line is a tool result: the agent is thinking, not in a tool');
  assert.equal(updated.updatedAt, row.updatedAt, 'updatedAt stays the row\'s own (progress / status) time');
  assert.deepEqual(refreshActivity({ stateDir: project.stateDir, root: project.root }), [], 'unchanged: no write');
});

test('AA2: a quiet transcript after a tool result is silent after 12 min (network cut, no SubagentStop); a busy one is not', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact2');
  const now = Date.now();
  writeTranscript(row.transcript, [toolCall, toolResult], now - 30 * 1000);
  refreshActivity({ stateDir: project.stateDir, root: project.root });
  const busy = rowOf(project, row.id);
  assert.equal(isSilent(busy, now), false, 'wrote 30 s ago: active, even with no progress reported');
  assert.equal(isSilent(busy, now + ACTIVE_QUIET_MS - MIN), false);
  assert.equal(isSilent(busy, now + ACTIVE_QUIET_MS + MIN), true, 'dead: marked in ~12 min, not 45');
  assert.ok(ACTIVE_QUIET_MS <= 15 * MIN && UPDATE_QUIET_MS === 45 * MIN);
});

test('AA3: an agent inside a long tool call (its last line is the call) gets the old 45 min before it is silent', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact3');
  const now = Date.now();
  writeTranscript(row.transcript, [toolResult, toolCall], now - 20 * MIN);
  refreshActivity({ stateDir: project.stateDir, root: project.root });
  const inTool = rowOf(project, row.id);
  assert.equal(inTool.inTool, true);
  const old = { ...inTool, updatedAt: new Date(now - 60 * MIN).toISOString() };
  assert.equal(isSilent(old, now), false, 'in a tool for 20 minutes (a long test run) is not a stall');
  assert.equal(isSilent(old, now + 30 * MIN), true, 'in a tool with no line for 50 minutes is');
  // the call answered: the flag goes
  writeTranscript(row.transcript, [toolResult, toolCall, toolResult], now);
  refreshActivity({ stateDir: project.stateDir, root: project.root });
  assert.equal(rowOf(project, row.id).inTool, undefined);
});

test('AA4: a row with no transcript keeps the 45-minute rule on updatedAt; progress (updatedAt) also counts as activity', () => {
  const now = Date.now();
  const byHand = { status: 'working', updatedAt: new Date(now - 30 * MIN).toISOString() };
  assert.equal(isSilent(byHand, now), false);
  assert.equal(isSilent({ ...byHand, updatedAt: new Date(now - 46 * MIN).toISOString() }, now), true);
  assert.equal(isSilent({ ...byHand, status: 'done', updatedAt: new Date(now - 99 * MIN).toISOString() }, now), false, 'only working rows');
  const reported = { status: 'working', lastActivity: new Date(now - 20 * MIN).toISOString(), updatedAt: new Date(now - MIN).toISOString() };
  assert.equal(isSilent(reported, now), false, 'a fresh progress report keeps it active');
  assert.equal(lastActivityMs(reported), now - MIN);
});

test('AA5: a finished row is left alone by the sweep', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact5');
  const file = path.join(project.stateDir, 'agents.json');
  const agents = readJson(file);
  agents[row.id] = { ...agents[row.id], status: 'done' };
  fs.writeFileSync(file, JSON.stringify(agents));
  writeTranscript(row.transcript, [toolResult], Date.now());
  assert.deepEqual(refreshActivity({ stateDir: project.stateDir, root: project.root }), []);
  assert.equal(rowOf(project, row.id).lastActivity, undefined);
});

const callOf = (id) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
const answerOf = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const inToolOf = (project, row, entries) => {
  writeTranscript(row.transcript, entries, Date.now());
  return transcriptActivityOf(row, project.root).inTool;
};

test('AA6: harness lines written between a tool call and its answer do not hide the open call', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact6');
  for (const type of ['data-flow-records', 'api-request', 'api-request-blob', 'attachment']) {
    assert.equal(inToolOf(project, row, [callOf('a'), { type, records: [] }]), true, `${type} after the call: still in the tool`);
    assert.equal(inToolOf(project, row, [callOf('a'), { type }, answerOf('a'), { type }]), false, `${type} after the answer: not in a tool`);
  }
});

test('AA7: parallel calls: one answered while another still runs is still in a tool', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact7');
  assert.equal(inToolOf(project, row, [callOf('a'), callOf('b'), answerOf('a')]), true, 'b has no answer');
  assert.equal(inToolOf(project, row, [callOf('a'), callOf('b'), answerOf('a'), answerOf('b')]), false);
  assert.equal(inToolOf(project, row, [callOf('a'), callOf('b'), answerOf('b'), answerOf('a')]), false, 'answers in any order');
});

test('AA8: a last line that cannot be parsed (a tool call over the 16 KB tail) counts as in a tool', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact8');
  const huge = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'big', name: 'Write', input: { text: 'x'.repeat(40 * 1024) } }] } });
  fs.mkdirSync(path.dirname(row.transcript), { recursive: true });
  fs.writeFileSync(row.transcript, [JSON.stringify(answerOf('old')), huge].join('\n') + '\n');
  assert.equal(transcriptActivityOf(row, project.root).inTool, true);
});

test('AA9: a stat error on one row (not ENOENT) is logged once and does not stop the sweep for the others', () => {
  const project = makeProject();
  const bad = startAgent(project, 'agentact9a');
  const good = startAgent(project, 'agentact9b');
  const blocker = path.join(tmpDir('agentdesk-blocker-'), 'file');
  fs.writeFileSync(blocker, 'x');
  const file = path.join(project.stateDir, 'agents.json');
  const agents = readJson(file);
  agents[bad.id] = { ...agents[bad.id], transcript: path.join(blocker, 'agent.jsonl') }; // ENOTDIR
  fs.writeFileSync(file, JSON.stringify(agents));
  writeTranscript(good.transcript, [toolCall], Date.now());
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    assert.deepEqual(refreshActivity({ stateDir: project.stateDir, root: project.root }), [good.id]);
    refreshActivity({ stateDir: project.stateDir, root: project.root });
  } finally { console.error = original; }
  assert.equal(logged.length, 1, 'reported once, not on every sweep');
  assert.equal(rowOf(project, good.id).inTool, true);
});
