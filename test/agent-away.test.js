// TASK-676 (audit P3-F13): after a sleep of the machine the limit on agents at once still counts the agents that were at work.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tmpDir } = require('./helpers');
const { noteAway } = require('../plugin/monitor/lib/agent-away');
const { limitRefusal } = require('../plugin/monitor/lib/agent-limit');
const { openBeat, addBeat, fileOf } = require('../plugin/monitor/lib/agent-beat');
const { changeWorkSettings } = require('../plugin/monitor/lib/work-settings');

const MINUTE = 60 * 1000;
const NOW = Date.now();
const iso = (ago) => new Date(NOW - ago).toISOString();
const rowOf = (n, ago) => ({ id: `exec-task-${n}`, agentId: `a${n}`, task: `TASK-${n}`, status: 'working', recordedBy: 'hook', session: 's', startedAt: iso(ago + MINUTE), updatedAt: iso(ago) });
const table = (...rows) => Object.fromEntries(rows.map((row) => [row.id, row]));
const trail = (stateDir, agentId, ago) => {
  openBeat(stateDir, agentId);
  addBeat(stateDir, agentId, '+ Bash');
  addBeat(stateDir, agentId, '- Bash');
  fs.utimesSync(fileOf(stateDir, agentId), new Date(NOW - ago), new Date(NOW - ago));
};
const setup = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'away-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { root, stateDir: path.join(root, 'state'), backlogDir: path.join(root, 'backlog') };
  fs.mkdirSync(config.stateDir);
  const env = { AGENTDESK_HOME: path.join(tmpDir('away-home-'), 'desk') };
  changeWorkSettings(root, { parallel: true, agents: 2 }, env);
  const ask = (agents, now = NOW) => limitRefusal({ config, env, now, agents, launches: {}, event: { session_id: 's', tool_use_id: 'new' } });
  return { config, ask };
};

test('two agents at work before a 30 minute sleep the server saw still take their places, for 12 minutes', (t) => {
  const { config, ask } = setup(t);
  const agents = table(rowOf(1, 30 * MINUTE), rowOf(2, 31 * MINUTE));
  trail(config.stateDir, 'a1', 30 * MINUTE);
  trail(config.stateDir, 'a2', 31 * MINUTE);
  noteAway(config.stateDir, NOW - 30 * MINUTE, NOW - MINUTE);
  assert.match(ask(agents), /2 agents work now/);
  assert.equal(ask(agents, NOW + 12 * MINUTE), '', 'no sign since the wake: as before');
});

test('an agent that wrote its trail right after the wake does not hide the other one', (t) => {
  const { config, ask } = setup(t);
  const agents = table(rowOf(1, 0), rowOf(2, 30 * MINUTE));
  trail(config.stateDir, 'a1', 0);
  trail(config.stateDir, 'a2', 30 * MINUTE);
  noteAway(config.stateDir, NOW - 30 * MINUTE, NOW - MINUTE);
  assert.match(ask(agents), /2 agents work now/);
});

test('quiet on an awake machine is no sleep; an agent silent before the machine went away is not brought back', (t) => {
  const { config, ask } = setup(t);
  trail(config.stateDir, 'a1', 30 * MINUTE);
  trail(config.stateDir, 'a2', 31 * MINUTE);
  assert.equal(ask(table(rowOf(1, 30 * MINUTE), rowOf(2, 31 * MINUTE))), '', 'two agents that died while the Mac was awake hold no place');
  trail(config.stateDir, 'a2', 90 * MINUTE);
  noteAway(config.stateDir, NOW - 30 * MINUTE, NOW - MINUTE);
  assert.equal(ask(table(rowOf(1, 30 * MINUTE), rowOf(2, 90 * MINUTE))), '', 'only one of the two was at work');
});
