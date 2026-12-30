// When the machine was away (asleep): no agent could give a sign then, so its silence over that time says nothing about it. Without this
// the limit on agents at once (lib/agent-limit.js) counted nobody after a sleep of more than 12 minutes (TASK-676, audit P3-F13).
// <state>/machine-away.json holds { from, to }, the last time away. Only the server writes it, when its sweep timer comes that late: the
// agents' own quiet cannot tell a sleep from agents that died or hang on an awake machine.
const path = require('path');
const { readStateJson } = require('./state-file');
const { updateJson } = require('./safe-write');
const { ACTIVE_QUIET_MS } = require('./agent-activity');

const awayFile = (stateDir) => path.join(stateDir, 'machine-away.json');
const read = (stateDir) => { try { return readStateJson(awayFile(stateDir)) || {}; } catch { return {}; } };

// Never throws: it must not stop the sweep.
const noteAway = (stateDir, from, to) => {
  if (!(to - from > ACTIVE_QUIET_MS)) return;
  try { updateJson(awayFile(stateDir), () => ({ from, to }), {}, { onCorrupt: 'reset' }); } catch { /* the limit then reads the agents' signs as they are */ }
};

// The last time away, while it is so recent that an agent may not have given a sign since; else null.
const recentAway = (stateDir, now = Date.now()) => {
  const { from, to } = read(stateDir);
  return Number(from) > 0 && to <= now && now - to < ACTIVE_QUIET_MS ? { from, to } : null;
};

module.exports = { noteAway, recentAway };
