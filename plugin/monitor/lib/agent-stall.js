// The stall signal for a silent agent. Time since the agent's last activity is an absolute clock reading
// (now minus lastActivity or the row's updatedAt). The feed notice counts it from the machine's last wake (awakeSince) at the
// earliest: the time it slept is not the agent's silence.
//   quiet for half the timeout  -> 'warn' (amber badge: a long silence)
//   quiet for the whole timeout -> 'bad'  (red badge, and one feed notice)
// An agent inside a long tool call (`inTool`: a test run or a build writes nothing until it answers) is never flagged;
// the coordinator's stall watcher gives it a longer limit of its own.
const fs = require('fs');
const crypto = require('crypto');
const { lastActivityMs, isSilent, givesNoSign } = require('./agent-activity');
const { isJob } = require('./job-host');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');

const MINUTE_MS = 60 * 1000;
const STALL_TIMEOUT_MS = Math.max(1, Number(process.env.AGENTDESK_STALL_MIN) || 30) * MINUTE_MS;

const stallOf = (agent, now = Date.now(), timeoutMs = STALL_TIMEOUT_MS, awakeSince = 0) => {
  if (!agent || agent.status !== 'working' || agent.inTool || agent.waitingPermission || givesNoSign(agent)) return null;
  const lastAt = lastActivityMs(agent);
  if (!lastAt) return null;
  const quietMs = Math.max(0, now - Math.max(lastAt, awakeSince));
  const level = quietMs >= timeoutMs ? 'bad' : quietMs >= timeoutMs / 2 ? 'warn' : null;
  if (!level) return null;
  return { level, quietMin: Math.floor(quietMs / MINUTE_MS), limitMin: Math.round(timeoutMs / MINUTE_MS) };
};

// An agent the monitor treats as gone ("silent", out of the live lists): only one inside a tool call that never answered, or a
// row recorded by hand with no trail. An agent with a trail that is merely quiet stays working and wears the stall badge instead.
// One that waits for an agent of its own sends nothing either: while such a child (parentAgentId, in `agents`) works and is not gone
// itself, the call has not died.
const MAX_DEPTH = 8;
const isPresumedGone = (agent, now = Date.now(), agents = {}, depth = 0) => {
  if (!isSilent(agent, now) || (!agent.inTool && agent.lastActivity)) return false;
  if (!agent.inTool || !agent.agentId || depth >= MAX_DEPTH) return true;
  return !Object.values(agents).some((child) => child && child.parentAgentId === agent.agentId && child.status === 'working' && !isPresumedGone(child, now, agents, depth + 1));
};

// A row recorded by hand has no hook and no trail to say it still runs: after a restart of the server, one that nobody has updated
// since (nor just before) is unconfirmed. Its next update takes that back; nothing is written.
const RESTART_GRACE_MS = 5 * MINUTE_MS;
const isUnconfirmed = (agent, startedMs) => Boolean(agent) && agent.status === 'working' && !agent.recordedBy && !agent.agentId && !agent.lastActivity
  && !agent.credit && !isJob(agent) && lastActivityMs(agent) < startedMs - RESTART_GRACE_MS;

// The quiet spell an agent is in, named by the time it started from: new activity then another silence is a new spell.
const spellOf = (agent) => new Date(lastActivityMs(agent)).toISOString();

// The agents that crossed the timeout and have not been announced for their current spell.
const stallNoticesDue = (agents, now = Date.now(), timeoutMs = STALL_TIMEOUT_MS, skip = () => false, awakeSince = 0) => Object.entries(agents || {})
  .filter(([, agent]) => stallOf(agent, now, timeoutMs, awakeSince)?.level === 'bad' && agent.stallNoticeFor !== spellOf(agent) && !skip(agent))
  .map(([id, agent]) => ({ id, spell: spellOf(agent), agent, stall: stallOf(agent, now, timeoutMs, awakeSince) }));

// Marks the due agents as announced (under the row lock) and returns the ones this call claimed.
const claimNotices = (file, due) => {
  const claimed = [];
  updateJson(file, (current) => {
    for (const notice of due) {
      const row = current[notice.id];
      if (!row || row.status !== 'working' || row.stallNoticeFor === notice.spell) continue;
      current[notice.id] = { ...row, stallNoticeFor: notice.spell };
      claimed.push(notice);
    }
  });
  return claimed;
};

// One feed notice per stall. The claim is written first and the post comes after, one agent at a time: a failed post loses that
// notice rather than repeating it on every sweep. `describe(notice)` gives the text; `post(entry)` appends it to the feed.
// `skip(agent)` leaves out rows that need no notice (ended, or their task is finished). Returns the ids announced.
const announceStalls = ({ file, now = Date.now(), describe, post, skip, timeoutMs = STALL_TIMEOUT_MS, awakeSince = 0 }) => {
  const agents = readStateJsonOr(file, null);
  if (!agents) return [];
  const due = stallNoticesDue(agents, now, timeoutMs, skip, awakeSince);
  if (!due.length) return [];
  const announced = [];
  for (const notice of claimNotices(file, due)) {
    try {
      const task = notice.agent.task || '';
      post({ id: crypto.randomBytes(6).toString('hex'), at: new Date(now).toISOString(), kind: 'need', ref: /^TASK-\d+(?:\.\d+)*$/i.test(task) ? task : '', text: describe(notice) });
      announced.push(notice.id);
    } catch (e) { console.error(`stall notice for ${notice.id} not posted: ${e && e.message}`); }
  }
  return announced;
};

module.exports = { stallOf, stallNoticesDue, announceStalls, isPresumedGone, isUnconfirmed, spellOf, STALL_TIMEOUT_MS };
