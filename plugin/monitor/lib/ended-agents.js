// Safety net for agent rows the recorder hook opened but never closed: Claude Code sends no SubagentStop when an agent is interrupted, and
// none when it dies. An open row is closed when its trail (lib/agent-beat.js) says so:
//   'handback'   its last call delivered its final report (SubagentHandback), and nothing came for ENDED_QUIET_MS: done;
//   'finished'   its turn had ended, and at a later end of the main session's turn neither it nor its background job ran any more: done.
//                Also when it waited for its job and nothing was heard for LONG_QUIET_MS. One that delivered its final report ends this way
//                too, whatever else would have called it stopped;
//   'gone'       it was not among what still ran when the main session's turn ended, and gave no sign for ENDED_QUIET_MS: stopped;
//   'silent'     quiet for SILENT_QUIET_MS: stopped. Only after LONG_QUIET_MS while something explains the silence: it is inside a tool
//                call, it waits for its own background job, the last end of the main session's turn named it among what runs, or it
//                never gave a sign (its session may run the hooks of an older version).
//   'answered'   the call that started it answered "completed" while a background job of its own still ran: done (hooks/record-agent.js).
// The end of the session counts as an end of a turn at which nothing runs any more.
// Rows recorded by hand with no trail and background jobs, deploy-<commit> rows among them, are never touched. All of these are conclusions, so the row comes back
// when its agent gives a new sign (lib/agent-activity.js), and a stop event still has the last word (hooks/record-agent.js).
const fs = require('fs');
const path = require('path');
const { readStateJson } = require('./state-file');
const { updateJson } = require('./safe-write');
const { addBeat, adoptBeat, ask, has, readBeat, runningTasks, unask } = require('./agent-beat');
const { beatOf, closedByMonitor, reopened, NO_SIGN_QUIET_MS } = require('./agent-activity');
const { isJob } = require('./job-host');

const ENDED_QUIET_MS = 2 * 60 * 1000;
const SILENT_QUIET_MS = 60 * 60 * 1000;
const LONG_QUIET_MS = NO_SIGN_QUIET_MS;

const timeOf = (iso) => Date.parse(iso || '') || 0;

// Why this working row has ended, or '' while it may still be running. awakeSince: when the machine woke from sleep; the time it slept is
// not the agent's silence.
const endReasonOf = (agent, beat, now, awakeSince = 0) => {
  const lastAt = Math.max(beat && beat.proven ? beat.at : 0, timeOf(agent.lastActivity), timeOf(agent.updatedAt));
  if (beat && now - Math.max(beat.at, timeOf(agent.updatedAt)) >= ENDED_QUIET_MS) {
    if (beat.last === '!') return agent.waitingBackground || beat.reported ? 'finished' : 'gone';
    if (beat.handback) return 'handback';
  }
  if (agent.waitingPermission) return ''; // silent because the user has not answered
  const hasTrail = beat ? beat.proven : Boolean(agent.lastActivity);
  if (!hasTrail && agent.recordedBy !== 'hook') return '';
  const isExplained = !hasTrail || agent.inTool || beat?.inTool || agent.waitingBackground || beat?.listedAt;
  if (now - Math.max(lastAt, beat?.listedAt || 0, awakeSince) >= (isExplained ? LONG_QUIET_MS : SILENT_QUIET_MS)) return agent.waitingBackground || beat?.reported ? 'finished' : 'silent';
  return '';
};

// (0.2.42) When the agent really stopped: its last sign of life. The sweep runs up to an hour after that, and stamping its own time as
// endedAt stretched every duration and median built on it. Never before the start, never after now.
const lastActiveAtOf = (agent, beat, now) => {
  const sign = beat && beat.proven && beat.last !== '!' && beat.last !== 'x' ? beat.at : 0;
  const at = Math.max(sign, timeOf(agent.lastActivity)) || timeOf(agent.updatedAt) || now;
  return Math.min(now, Math.max(at, timeOf(agent.startedAt)));
};

// Not a background job: it has no trail, and its end is known otherwise (lib/background-jobs.js).
const isOpenRow = (agent) => Boolean(agent) && agent.status === 'working' && !isJob(agent);

// The row closed by the monitor itself.
const closedRow = (agent, reason, endedMs, now) => {
  const { waitingBackground: _waiting, inTool: _inTool, ...row } = agent;
  // endedAt: when it stopped working; updatedAt: when the monitor learned it.
  return { ...row, status: ['handback', 'finished', 'answered'].includes(reason) ? 'done' : 'stopped', endedBy: `monitor-${reason}`, endReason: reason, endedAt: new Date(endedMs).toISOString(), updatedAt: new Date(now).toISOString() };
};
// Its trail says so too, and asks for node at the agent's next event, if one comes.
const markClosed = (stateDir, agentId) => { if (!has(stateDir, agentId)) return; addBeat(stateDir, agentId, 'x'); ask(stateDir, agentId, 'wake'); };

// Closes the ended rows in agents.json; returns their ids. Reads first and locks only when there is something to close.
const closeEndedAgents = ({ stateDir, now = Date.now(), awakeSince = 0 }) => {
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = readStateJson(file); } catch { return []; }
  const reasonOf = (agent) => (isOpenRow(agent) ? endReasonOf(agent, beatOf(stateDir, agent), now, awakeSince) : '');
  const ended = Object.keys(agents).filter((id) => reasonOf(agents[id]));
  if (!ended.length) return [];
  const closed = [];
  updateJson(file, (current) => {
    for (const id of ended) {
      const reason = reasonOf(current[id]); // asked again: closed meanwhile (that verdict stays), or a new sign came
      if (!reason) continue;
      current[id] = closedRow(current[id], reason, lastActiveAtOf(current[id], beatOf(stateDir, current[id]), now), now);
      closed.push(id);
      markClosed(stateDir, current[id].agentId);
    }
  });
  return closed;
};

// The end of the main session's turn names everything that still runs in the background, agents by their id. One that is named runs, however
// quiet it is, and its row comes back if the monitor had closed it. A working agent of this session that is not named has ended without a
// word. It is only marked here ("!"): the sweep closes the row when no sign follows.
// Nothing is concluded when the list is missing (an older version), while it holds something that may run agents of its own (a workflow, a
// team), for an agent whose own job still runs, for one started by an agent that is still at work, or for one that may have been: its launch
// is not certain yet, and another agent runs.
const noteRunningAgents = ({ stateDir }, event) => {
  const running = runningTasks(event);
  if (!running) return;
  const listed = new Set(running.filter((task) => task.type === 'subagent').map((task) => String(task.id)));
  if (!listed.size) return;
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = readStateJson(file); } catch { return; }
  const rows = Object.values(agents).filter((agent) => agent && listed.has(agent.agentId) && (agent.status === 'working' || closedByMonitor(agent)));
  for (const agent of rows) { adoptBeat(stateDir, agent.agentId); ask(stateDir, agent.agentId, 'listed'); }
  if (rows.some(closedByMonitor)) updateJson(file, (current) => { for (const { id } of rows) if (closedByMonitor(current[id])) current[id] = reopened(current[id]); });
};
const PLAIN_TYPES = ['shell', 'subagent', 'monitor'];
const noteMissingAgents = ({ stateDir }, event) => {
  const running = runningTasks(event);
  if (!running || !event.session_id || running.some((task) => !PLAIN_TYPES.includes(task.type))) return [];
  let agents;
  try { agents = readStateJson(path.join(stateDir, 'agents.json')); } catch { return []; }
  const listed = new Set(running.map((task) => String(task.id)));
  const working = Object.values(agents).filter((agent) => isOpenRow(agent) && agent.agentId && agent.session === event.session_id);
  const missing = working.filter((agent) => !listed.has(agent.agentId));
  const mayBeNested = (agent) => has(stateDir, agent.agentId, 'unsure') && working.some((other) => listed.has(other.agentId));
  const isGone = (agent) => missing.includes(agent) && !mayBeNested(agent) && !working.some((parent) => parent !== agent && parent.agentId === agent.parentAgentId && !isGone(parent));
  const marked = [];
  for (const agent of missing.filter(isGone)) {
    adoptBeat(stateDir, agent.agentId);
    const beat = readBeat(stateDir, agent.agentId);
    unask(stateDir, agent.agentId, 'listed');
    if (!beat || beat.last === '!' || beat.jobs.some((id) => listed.has(id))) continue;
    addBeat(stateDir, agent.agentId, '!');
    marked.push(agent.id);
  }
  return marked;
};

// The session ended, and the agents that worked in it with it: also one that died inside a tool call, and one that waited for a job. After /clear
// and /resume the window goes on, and so may its background agents.
const noteSessionEnd = ({ stateDir }, event) => {
  if (!event.session_id || ['clear', 'resume'].includes(event.reason)) return;
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = readStateJson(file); } catch { return; }
  const isLeft = (agent) => isOpenRow(agent) && agent.agentId && agent.recordedBy === 'hook' && agent.session === event.session_id;
  const left = Object.values(agents).filter(isLeft);
  for (const { agentId } of left) { adoptBeat(stateDir, agentId); unask(stateDir, agentId, 'listed'); addBeat(stateDir, agentId, '!'); }
  if (left.some((agent) => agent.waitingBackground)) updateJson(file, (current) => { for (const { id } of left) if (isLeft(current[id])) delete current[id].waitingBackground; });
};

module.exports = { closeEndedAgents, noteRunningAgents, noteMissingAgents, noteSessionEnd, endReasonOf, closedRow, markClosed, ENDED_QUIET_MS, SILENT_QUIET_MS, LONG_QUIET_MS };
