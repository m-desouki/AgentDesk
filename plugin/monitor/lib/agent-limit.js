// The owner's limit on agents at once (lib/work-settings.js), applied to a launch from the main session (hooks/record-agent.js).
// The count is the page's and monitor_status's (countAgents), taken from the record alone: the hook cannot count on a running
// server, so it reads each row with its trail and leaves out what the server would show as ended. Every doubt lets the launch through,
// for a wrong refusal stops the coordinator and a wrong pass costs one agent more. So these take no place here, though the page may show them:
//   - an agent that has delivered its report and only waits on a background command of its own;
//   - one with no sign of life for ACTIVE_QUIET_MS (UPDATE_QUIET_MS inside a tool call of this session): its session may have died without
//     a word, and nobody could end it from here.
// A finished agent that a message wakes is no launch and is not asked about; while it works it takes a place like any other.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { beatOf, withBeat, givesNoSign, ACTIVE_QUIET_MS, UPDATE_QUIET_MS } = require('./agent-activity');
const { endReasonOf } = require('./ended-agents');
const { TASK_ID, tasksOf } = require('./agent-tasks');
const { timeOf } = require('./backlog-time');
const { isJob } = require('./job-host');
const { readWorkSettings, agentLimitOf, countAgents } = require('./work-settings');
const { isTakeoverPending } = require('./takeover');
const { refIn, roleTagOf } = require('./launch-text');
const { sameTask } = require('./task-id');
const { taskIdOfFile } = require('./task-bases');
const { recentAway } = require('./agent-away');

// From a launch to its row. Short on purpose: a launch that the permission check refused, or that was cancelled, stays on record, and no
// event says so. Launches of one answer come within moments; an agent that may start has its row a moment later.
const STARTING_MS = 10 * 1000;

// Whether the backlog has this task as Done, and the agent started before that change (a later one is new work that names it).
// TASK-7 on the row finds the file of TASK-007 (zero-padded ids), and a file named "task-7.md" too.
const isDoneSince = (config, task, startedAt) => {
  for (const folder of ['tasks', 'completed']) {
    try {
      const dir = path.join(config.backlogDir, folder);
      const name = fs.readdirSync(dir).find((file) => sameTask(taskIdOfFile(file), task));
      if (!name) continue;
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      const field = (key) => (new RegExp(`^${key}:[ \\t]*['"]?([^'"\\r\\n]*)`, 'm').exec(text) || [])[1] || '';
      return field('status').trim() === 'Done' && !(Date.parse(startedAt || 0) > timeOf(field('updated_date') || field('created_date')));
    } catch { /* not readable: the agent counts */ }
  }
  return false;
};

// A date more than this ahead of now would never get old (a clock that was wrong, a file from elsewhere): it says nothing.
const AHEAD_MS = 60 * 1000;
const isAhead = (at, now) => at - now > AHEAD_MS;
const lastSignOf = (row, now) => Math.max(0, ...[row.updatedAt, row.lastActivity].map((at) => Date.parse(at || '')).filter((at) => at && !isAhead(at, now)));
const quietLimitOf = (row, session) => (row.inTool && row.session === session ? UPDATE_QUIET_MS : ACTIVE_QUIET_MS);
// When the machine woke, for a row that still showed life as it went away (lib/agent-away.js); else 0.
const wokeFor = (row, session, away, now) => (away && lastSignOf(row, now) >= away.from - quietLimitOf(row, session) ? away.to : 0);
const isQuiet = (row, session, now, woke) => now - Math.max(lastSignOf(row, now), woke) > quietLimitOf(row, session);

// The stored row with its trail while it shows a sign of an agent at work, or null. Its task's status is not asked here.
const workingRowOf = (config, stored, session, now) => {
  if (!stored || typeof stored !== 'object' || !stored.id) return null;
  const beat = stored.agentId && !isJob(stored) ? beatOf(config.stateDir, stored) : null;
  const row = withBeat(stored, beat);
  const woke = wokeFor(row, session, recentAway(config.stateDir, now), now);
  if (row.status !== 'working' || givesNoSign(row) || isQuiet(row, session, now, woke) || endReasonOf(row, beat, now, woke)) return null;
  return row.waitingBackground && beat?.reported ? null : row;
};

const rowsAtWork = (config, agents, session, now) => Object.values(agents).map((stored) => {
  const row = workingRowOf(config, stored, session, now);
  const task = String(row?.task || '');
  return task && isDoneSince(config, task.toUpperCase(), row.startedAt) ? null : row;
}).filter(Boolean);

// The launches that have no row yet. An unclaimed one whose agent has started is told by a row of its session, begun after it,
// that no launch has claimed (several of one type that start together claim none until they answer); a row that a message woke came from
// no launch. The same work launched again is the refused launch sent once more, not a second agent.
const startingLaunches = (launches, agents, event, now) => {
  const rows = Object.values(agents).filter(Boolean);
  const claimed = new Set(Object.values(launches).map((launch) => launch?.claimedBy).filter(Boolean));
  const free = rows.filter((row) => row.recordedBy === 'hook' && !row.resumedAt && !claimed.has(row.agentId));
  const input = event.tool_input || {};
  const isSentAgain = (launch) => !launch.claimedBy && Boolean(input.prompt) && launch.brief === briefOf(input);
  return Object.entries(launches)
    .filter(([id, launch]) => id !== event.tool_use_id && launch && launch.session === (event.session_id || '') && now - Date.parse(launch.at) <= STARTING_MS && !isAhead(Date.parse(launch.at), now) && !isSentAgain(launch))
    .sort(([, a], [, b]) => Date.parse(a.at) - Date.parse(b.at))
    .filter(([, launch]) => {
      if (launch.claimedBy) return !rows.some((row) => row.agentId === launch.claimedBy);
      const found = free.findIndex((row) => row.session === launch.session && Date.parse(row.startedAt) >= Date.parse(launch.at));
      if (found < 0) return true;
      free.splice(found, 1);
      return false;
    })
    .map(([, launch]) => launch);
};

// What tells whether two launches are the same one: a short hash, so nothing of the brief is kept. The row key's line is not part of it.
const briefOf = ({ subagent_type: type = '', description = '', prompt = '' }) => crypto.createHash('sha256')
  .update(JSON.stringify([type, description, String(prompt).replace(/(?:^|(?<!\n)\n+)AgentDesk row key: \S+[^\n]*/g, '')])).digest('hex').slice(0, 16);

// Claude reads the refusal, and the two files can come with a cloned repository: only a task id and an id of one word are printed, never
// a text of theirs.
const MAX_NAMED = 10;
const listed = (names, separator) => `${names.slice(0, MAX_NAMED).join(separator)}${names.length > MAX_NAMED ? `${separator}and ${names.length - MAX_NAMED} more` : ''}`;
const nameOf = (row) => listed(tasksOf(row).filter((id) => id.length <= 40 && TASK_ID.test(id)), ', ') || 'no task';
const idOf = (word, id) => (/^[\w.:-]{1,64}$/.test(id) ? `${word} ${id}` : `${word === 'agent' ? 'an' : 'a'} ${word}`);

// The one launch that records the work from before the setup (the coordinator skill, "Taking over existing work": a [research] run with no
// task): the agents that were running then take no place against it, or with parallel work off it could never start.
const isTakeoverSurvey = (config, event) => {
  const description = event.tool_input?.description;
  return roleTagOf(String(description || '')).role === 'researcher' && !refIn(description) && isTakeoverPending(config);
};

// Why this launch must not start, or ''. agents: agents.json; launches: the launches on record.
const limitRefusal = ({ config, event, agents, launches, env = process.env, now = Date.now() }) => {
  if (event.agent_id) return ''; // a subagent's own launch
  const limit = agentLimitOf(config.root, env);
  if (!limit) return '';
  const isSurvey = isTakeoverSurvey(config, event);
  const rows = rowsAtWork(config, agents, event.session_id, now).filter((row) => !(isSurvey && row.adopted));
  const starting = startingLaunches(launches, agents, event, now);
  const asWorker = (row) => ({ active: true, name: row.id, kind: isJob(row) ? 'job' : undefined, credit: row.credit === true });
  const counted = rows.filter((row) => countAgents([asWorker(row)]));
  const running = counted.length + starting.length;
  if (running < limit) return '';
  const hintOf = (row) => {
    if (!row.agentId) return `${idOf('row', row.id)}, recorded by hand: when it has ended, close it with monitor_agent`;
    if (row.session !== event.session_id) return `${idOf('agent', row.agentId)}, of another session: it frees its place by itself after ${ACTIVE_QUIET_MS / 60000} minutes without a sign`;
    return `${idOf('agent', row.agentId)}${row.waitingBackground ? ', its turn has ended and it waits on a background command of its own: if you have its result, end it with TaskStop' : ''}`;
  };
  const list = [
    ...counted.map((row) => `${nameOf(row)} (${hintOf(row)})`),
    ...starting.map((launch) => `${nameOf(launch)} (starting now)`),
  ];
  const why = readWorkSettings(config.root, env).parallel ? `the owner's limit is ${limit}` : 'parallel work is off on the page, so the limit is 1';
  return `AgentDesk: ${running} ${running === 1 ? 'agent works' : 'agents work'} now and ${why}: ${listed(list, '; ')}. Do not start another: wait until one has finished, or end a finished one (TaskStop), then start this one.`;
};

module.exports = { limitRefusal, briefOf, isAhead, idOf, startingLaunches, workingRowOf, STARTING_MS };
