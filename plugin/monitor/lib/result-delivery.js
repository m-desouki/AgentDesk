// Whether a TASK agent's result has reached the owner (TASK-536, decision-235).
//
// The coordinator is told when a result comes back (lib/coordinator-role.js HANDBACK_REMINDER), but nothing kept track of whether it
// then passed the result on. Here:
//   - at the agent's SubagentHandback, else its SubagentStop (hooks/record-agent.js finish), the row of a TASK agent that the main session
//     started gets `result: "not delivered"` and `resultAt`. A helper with no task, an agent started by another agent, and a job are left out;
//   - it is delivered (`result: "delivered"`, `deliveredBy`: feed, card or message) by a later feed line or card that names one of its tasks,
//     or when the last message of a turn of the session names it (hooks/session-guard.js Stop);
//   - while one is open, Stop blocks the end of the turn, at most MAX_ASKS times per row (`resultAsks`);
//   - the page marks the task (server.js resultUndelivered, from undeliveredByTask).
// A feed line the monitor writes by itself (`auto: true`: a gate's result, a background job) does not count: the owner was told nothing.
// Off with "resultGuard": false in .claude/monitor.json. No report text is kept.
const path = require('path');
const { readStateJsonOr, readStateTextOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { tasksOf } = require('./agent-tasks');
const { escapeRegExp } = require('./plain-name');

const UNDELIVERED = 'not delivered';
const DELIVERED = 'delivered';
const MAX_ASKS = 2;
const MAX_NAMED = 5;

const AGENTS_FILE = 'agents.json';
const FEED_FILE = 'feed.jsonl';

const mentions = (text, id) => new RegExp(`(?:^|[^\\w-])${escapeRegExp(id)}(?!\\w|\\.\\d)`, 'i').test(String(text || ''));
const timeOf = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : 0; };

// A run whose result the owner should get: a TASK agent the main session started (the hook recorded it, no parent agent, not a side run
// under another's task, not a background job).
const tracksResult = (row) => Boolean(row) && typeof row === 'object' && row.recordedBy === 'hook' && !row.parentAgentId && !row.sideOf
  && !row.jobLinked && tasksOf(row).length > 0;

// The fields a finished run gets, or {} when it is not tracked. A run that is continued and ends again starts afresh.
const resultMarkOf = (row, at) => (tracksResult(row) ? { result: UNDELIVERED, resultAt: at, resultAsks: 0 } : {});

const isOpenResult = (row) => tracksResult(row) && row.result === UNDELIVERED && row.status === 'done';

// How the result reached the owner: 'feed', 'card', 'message', or ''. feed: [{ at, ref, text, auto }]; cards: [{ title, text, madeMs, atMs }]
// from lib/question-cards.js cardsOf; message: the last message of the turn.
const deliveryOf = (row, { feed = [], cards = [], message = '' } = {}) => {
  const since = timeOf(row.resultAt);
  const ids = tasksOf(row);
  const names = (text) => ids.some((id) => mentions(text, id));
  if (feed.some((entry) => entry && !entry.auto && timeOf(entry.at) >= since && (names(entry.ref) || names(entry.text)))) return 'feed';
  if (cards.some((card) => Math.max(card.madeMs || 0, card.atMs || 0) >= since && names(`${card.id || ''}\n${card.title || ''}\n${card.text || ''}`))) return 'card';
  if (message && names(message)) return 'message';
  return '';
};

const readFeedLines = (stateDir) => readStateTextOr(path.join(stateDir, FEED_FILE), '').split('\n').flatMap((line) => {
  if (!line.trim()) return [];
  try { const entry = JSON.parse(line); return entry && typeof entry === 'object' ? [entry] : []; } catch { return []; } // a torn line
});
// question-cards is loaded only here: record-agent, which the credit host loads, needs only resultMarkOf (test/credit-host-files.json).
const sourcesOf = ({ backlogDir, stateDir }) => ({ feed: readFeedLines(stateDir), cards: require('./question-cards').cardsOf({ backlogDir, stateDir }) });

const rowsOf = (agents) => Object.entries(agents && typeof agents === 'object' ? agents : {}).filter(([, row]) => row && typeof row === 'object');

// TASK-n -> { agentId, at }: tasks whose newest tracked run still has its result open. Read lazily: the feed and the cards only when one is.
const undeliveredByTask = (agents, readSources) => {
  const newest = new Map();
  for (const [key, row] of rowsOf(agents)) {
    if (!tracksResult(row) || row.status === 'working') continue;
    for (const id of tasksOf(row)) if (!newest.has(id) || timeOf(row.startedAt) > timeOf(newest.get(id).row.startedAt)) newest.set(id, { key, row });
  }
  const open = [...newest].filter(([, { row }]) => isOpenResult(row));
  if (!open.length) return new Map();
  const sources = readSources();
  return new Map(open.filter(([, { row }]) => !deliveryOf(row, sources)).map(([id, { key, row }]) => [id, { agentId: String(row.agentId || key), at: row.resultAt }]));
};

// At the end of a turn of the session: its open results that were delivered are marked so. With `ask`, the ones still open that were asked
// about fewer than MAX_ASKS times are counted once more and returned: [{ key, tasks }]. Writes agents.json only when something changed.
const settleResults = (config, sessionId, { message = '', ask = false } = {}) => {
  const file = path.join(config.stateDir, AGENTS_FILE);
  const ownOpen = (agents) => rowsOf(agents).filter(([, row]) => row.session === sessionId && isOpenResult(row));
  if (!ownOpen(readStateJsonOr(file, {})).length) return [];
  const sources = { ...sourcesOf(config), message };
  const asked = [];
  updateJson(file, (agents) => {
    const now = new Date().toISOString();
    for (const [key, row] of ownOpen(agents)) {
      const by = deliveryOf(row, sources);
      if (by) { agents[key] = { ...row, result: DELIVERED, deliveredBy: by, deliveredAt: now }; continue; }
      const asks = Number(row.resultAsks) || 0;
      if (!ask || asks >= MAX_ASKS) continue;
      agents[key] = { ...row, resultAsks: asks + 1 };
      asked.push({ key, tasks: tasksOf(row) });
    }
  });
  return asked;
};

const resultText = (asked) => {
  const ids = [...new Set(asked.flatMap(({ tasks }) => tasks.slice(0, 1)))];
  const named = `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;
  return `AgentDesk: the result of ${named} came back from ${ids.length === 1 ? 'its agent' : 'their agents'} and has not reached the owner yet (the page marks ${ids.length === 1 ? 'it' : 'them'} "result not delivered"). Look at it and tell the owner what it found, naming the task in your message, or post a feed line or a card with the task's ref. Asked at most ${MAX_ASKS} times per hand-back.`;
};

module.exports = { UNDELIVERED, DELIVERED, MAX_ASKS, tracksResult, resultMarkOf, isOpenResult, deliveryOf, sourcesOf, undeliveredByTask, settleResults, resultText };
