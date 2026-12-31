// A subagent's real last activity, from the trail its own tool calls leave (lib/agent-beat.js): it moves while the agent works even when it
// never reports progress (such rows used to show "working" long after the agent had stopped).
// The server's sweep copies it into agents.json as `lastActivity` (plus `inTool` while a tool call has not answered yet), so the page and
// any stall watcher read one field instead of every agent's trail. The same pass takes over the model the agent's events name, ends
// a wait for a background job when the agent works again, and reopens a row the monitor had closed when its agent gives a new sign.
// Silent ("no updates", presumed gone: lib/agent-stall.js isPresumedGone):
//   - an agent inside a tool call that never answered: quiet for UPDATE_QUIET_MS (a long test run or foreground sub-agent sends
//     nothing until the tool answers); one that waits for a working agent of its own is not silent (isPresumedGone);
//   - a row recorded by hand with no trail: no updatedAt for UPDATE_QUIET_MS;
//   - a row the hooks recorded, with no sign of its agent yet: only after NO_SIGN_QUIET_MS. Its session may still run the hooks of an older
//     version, which give none: nothing can be said of that agent, so it is not hidden.
// A row with a trail that is merely quiet is NOT silent: it stays working and wears the stall badge (amber at half the stall limit, red
// past it, lib/agent-stall.js), and the sweep closes it as stopped after 60 min (lib/ended-agents.js).
const fs = require('fs');
const path = require('path');
const { readStateJson } = require('./state-file');
const { updateJson } = require('./safe-write');
const { adoptBeat, readBeat, unask } = require('./agent-beat');
const { readWaits } = require('./permission-wait');
const { isJob } = require('./job-host');
const { modelNameOf } = require('./model-name');

const ACTIVE_QUIET_MS = 12 * 60 * 1000; // longer than the longest foreground Bash call (10 min) between two events
const UPDATE_QUIET_MS = 45 * 60 * 1000;
const NO_SIGN_QUIET_MS = 12 * 60 * 60 * 1000;
const ADOPT_WITHIN_MS = 24 * 60 * 60 * 1000;

const timeOf = (iso) => Date.parse(iso || '') || 0;
const lastActivityMs = (agent) => Math.max(timeOf(agent.updatedAt), timeOf(agent.lastActivity));
const quietLimitOf = (agent) => {
  if (!agent.lastActivity) return agent.recordedBy === 'hook' ? NO_SIGN_QUIET_MS : UPDATE_QUIET_MS;
  return agent.inTool ? UPDATE_QUIET_MS : ACTIVE_QUIET_MS;
};
// Recorded by the hooks of an older version (they kept the transcript's path) and with no sign since: its silence says nothing.
const givesNoSign = (agent) => Boolean(agent.transcript) && !agent.lastActivity;
// (one that waits for the user's permission sends nothing until the answer, and is not silent)
const isSilent = (agent, now = Date.now()) => agent.status === 'working' && !agent.waitingPermission && now - lastActivityMs(agent) > quietLimitOf(agent);

// Closed by the monitor on what it saw, not by an event that says the agent ended ("transcript-…": older versions): a later sign of
// the agent is worth more. The verdict of a stop event, or of the coordinator, stays.
const closedByMonitor = (agent) => Boolean(agent) && agent.status !== 'working' && /^(?:monitor|transcript)-/.test(agent.endedBy || '');
const reopened = (agent) => { const { endedAt: _endedAt, endedBy: _endedBy, endReason: _endReason, ...row } = agent; return { ...row, status: 'working' }; };

const isTool = (beat) => beat.last === '+' || beat.last === '-';
// The row as its trail says it is now; the same object when nothing changes.
const withBeat = (agent, beat) => {
  if (closedByMonitor(agent)) return beat && beat.back ? withBeat(reopened(agent), beat) : agent;
  if (agent.status !== 'working' || !beat) return agent;
  const { lastActivity, inTool, waitingBackground, ...rest } = agent;
  const isSign = beat.last !== '!' && beat.last !== 'x';
  const at = !beat.proven ? '' : isSign || !lastActivity ? new Date(beat.at).toISOString() : lastActivity;
  const model = modelNameOf(beat.model) || agent.model;
  const next = { ...rest, ...(model ? { model } : {}), ...(waitingBackground && !isTool(beat) ? { waitingBackground } : {}), ...(at ? { lastActivity: at } : {}), ...(beat.proven && beat.inTool ? { inTool: true } : {}) };
  const same = next.lastActivity === lastActivity && Boolean(next.inTool) === Boolean(inTool) && next.model === agent.model && next.waitingBackground === waitingBackground;
  return same ? agent : next;
};

// A failure for one row must not stop the sweep for the others; each is reported once, not every sweep.
const reported = new Set();
const beatOf = (stateDir, agent) => {
  try { return readBeat(stateDir, agent.agentId); }
  catch (error) {
    const key = `${agent.agentId}:${error.code || error.message}`;
    if (!reported.has(key)) { reported.add(key); console.error(`agent activity: cannot read the trail of ${agent.id}: ${error.code || error.message}`); }
    return null;
  }
};

// The row with the permission it waits for now (lib/permission-wait.js), or without one.
const withWait = (agent, wait) => {
  const held = agent.waitingPermission;
  const next = wait && agent.status === 'working' ? { at: wait.at, tool: wait.tool } : undefined;
  if (held?.at === next?.at && held?.tool === next?.tool) return agent;
  const { waitingPermission: _held, ...rest } = agent;
  return next ? { ...rest, waitingPermission: next } : rest;
};

// Updates the rows from their trails and waits; returns the ids it changed. Locks only when something changed. only: one agent's id.
const refreshActivity = ({ stateDir, now = Date.now(), only = '' }) => {
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = readStateJson(file); } catch { return []; }
  const rows = Object.entries(agents).filter(([, agent]) => agent && agent.agentId && !isJob(agent) && (!only || agent.agentId === only) && (agent.status === 'working' || closedByMonitor(agent) || agent.waitingPermission));
  const waits = new Map(readWaits(stateDir, now).filter((wait) => wait.agent).map((wait) => [wait.agent, wait]));
  const asItIs = (agent, beat) => withWait(withBeat(agent, beat), waits.get(agent.agentId));
  const moved = rows.filter(([, agent]) => {
    const beat = beatOf(stateDir, agent);
    // no trail: its start was recorded by an older version, or by hand. From now on its events count.
    if (!beat && agent.status === 'working' && now - timeOf(agent.startedAt) < ADOPT_WITHIN_MS) { try { adoptBeat(stateDir, agent.agentId); } catch { /* it stays without one */ } }
    return asItIs(agent, beat) !== agent;
  }).map(([id]) => id);
  if (!moved.length) return [];
  const written = [];
  updateJson(file, (current) => {
    for (const id of moved) {
      if (!current[id]) continue;
      const next = asItIs(current[id], beatOf(stateDir, current[id])); // read again: the row or its trail may have moved meanwhile
      if (next === current[id]) continue;
      current[id] = next;
      written.push(id);
    }
  });
  return written;
};

// An event of the agent itself reached node (.wake): its row is brought up to date at once, not at the next sweep.
// A late failure of a call that ended with the agent changes nothing, and the next event is still waited for.
const noteSeen = (stateDir, agentId) => {
  if (readBeat(stateDir, agentId)?.last !== 'x') unask(stateDir, agentId, 'wake');
  return refreshActivity({ stateDir, only: agentId });
};

module.exports = { refreshActivity, noteSeen, withBeat, closedByMonitor, reopened, beatOf, givesNoSign, isSilent, lastActivityMs, ACTIVE_QUIET_MS, UPDATE_QUIET_MS, NO_SIGN_QUIET_MS };
