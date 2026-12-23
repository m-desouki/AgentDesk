// An agent's last activity (plugin/monitor/lib/agent-activity.js): copied from its trail into agents.json by the server's sweep, and the
// base of the "silent" verdict (busy but quiet is not silent; a dead run is silent in ~12 min). How a trail is written:
// agent-trail.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PLUGIN_DIR, MONITOR_DIR, makeProject, runScript, readJson } = require('./helpers');

const HOOK = path.join(PLUGIN_DIR, 'hooks', 'record-agent.js');
const { refreshActivity, isSilent, lastActivityMs, ACTIVE_QUIET_MS, UPDATE_QUIET_MS } = require(path.join(MONITOR_DIR, 'lib', 'agent-activity'));
const { fileOf } = require(path.join(MONITOR_DIR, 'lib', 'agent-beat'));
const MIN = 60 * 1000;

const startAgent = (project, agentId) => {
  const fire = (event) => assert.equal(runScript(project, HOOK, [], { input: JSON.stringify({ session_id: 's1', cwd: project.root, ...event }), env: { CLAUDE_PROJECT_DIR: project.root }, cwd: project.root }).status, 0);
  fire({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `t-${agentId}`, tool_input: { description: 'TASK-9 build it', subagent_type: 'general-purpose', model: 'sonnet' } });
  fire({ hook_event_name: 'SubagentStart', agent_id: agentId, agent_type: 'general-purpose' });
  return Object.values(readJson(path.join(project.stateDir, 'agents.json'))).find((row) => row.agentId === agentId);
};
const CALL = '+ Bash claude-sonnet-5-6';
const ANSWER = '- Bash claude-sonnet-5-6';
const writeTrail = (project, row, lines, atMs) => {
  const file = fileOf(project.stateDir, row.agentId);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  fs.utimesSync(file, atMs / 1000, atMs / 1000);
};
const sweep = (project) => refreshActivity({ stateDir: project.stateDir });
const rowOf = (project, id) => readJson(path.join(project.stateDir, 'agents.json'))[id];

test('AA1: the sweep copies the time of the agent\'s last event into the row as lastActivity; nothing is written while it has not moved', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact1');
  assert.deepEqual(sweep(project), [], 'no event yet: nothing to copy');
  const at = Date.now() - 2 * MIN;
  writeTrail(project, row, [CALL, ANSWER], at);
  assert.deepEqual(sweep(project), [row.id]);
  const updated = rowOf(project, row.id);
  assert.ok(Math.abs(Date.parse(updated.lastActivity) - at) < 1000);
  assert.equal(updated.inTool, undefined, 'the call has answered: the agent is thinking, not in a tool');
  assert.equal(updated.updatedAt, row.updatedAt, 'updatedAt stays the row\'s own (progress / status) time');
  assert.deepEqual(sweep(project), [], 'unchanged: no write');
});

test('AA2: no event after a tool\'s answer is silent after 12 min (network cut, no SubagentStop); a busy agent is not', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact2');
  const now = Date.now();
  writeTrail(project, row, [CALL, ANSWER], now - 30 * 1000);
  sweep(project);
  const busy = rowOf(project, row.id);
  assert.equal(isSilent(busy, now), false, 'an event 30 s ago: active, even with no progress reported');
  assert.equal(isSilent(busy, now + ACTIVE_QUIET_MS - MIN), false);
  assert.equal(isSilent(busy, now + ACTIVE_QUIET_MS + MIN), true, 'dead: marked in ~12 min, not 45');
  assert.ok(ACTIVE_QUIET_MS <= 15 * MIN && UPDATE_QUIET_MS === 45 * MIN);
});

test('AA3: an agent inside a long tool call gets the old 45 min before it is silent', () => {
  const project = makeProject();
  const row = startAgent(project, 'agentact3');
  const now = Date.now();
  writeTrail(project, row, [CALL, ANSWER, CALL], now - 20 * MIN);
  sweep(project);
  const inTool = rowOf(project, row.id);
  assert.equal(inTool.inTool, true);
  const old = { ...inTool, updatedAt: new Date(now - 60 * MIN).toISOString() };
  assert.equal(isSilent(old, now), false, 'in a tool for 20 minutes (a long test run) is not a stall');
  assert.equal(isSilent(old, now + 30 * MIN), true, 'in a tool with no event for 50 minutes is');
  // the call answered: the flag goes
  writeTrail(project, row, [CALL, ANSWER, CALL, ANSWER], now);
  sweep(project);
  assert.equal(rowOf(project, row.id).inTool, undefined);
});

test('AA4: a row with no trail keeps the 45-minute rule on updatedAt; progress (updatedAt) also counts as activity', () => {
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
  writeTrail(project, row, [CALL], Date.now());
  assert.deepEqual(sweep(project), []);
  assert.equal(rowOf(project, row.id).lastActivity, undefined);
});

test('AA9: a trail that cannot be read is logged once and does not stop the sweep for the others', () => {
  const project = makeProject();
  const bad = startAgent(project, 'agentact9a');
  const good = startAgent(project, 'agentact9b');
  const file = fileOf(project.stateDir, bad.agentId);
  fs.rmSync(file);
  fs.mkdirSync(file); // EISDIR
  writeTrail(project, good, [CALL], Date.now());
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    assert.deepEqual(sweep(project), [good.id]);
    sweep(project);
  } finally { console.error = original; }
  assert.equal(logged.length, 1, 'reported once, not on every sweep');
  assert.equal(rowOf(project, good.id).inTool, true);
});
