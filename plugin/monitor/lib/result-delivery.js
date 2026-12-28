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
//   - a task that is Done or archived is neither marked on the page nor asked about any more.
// A task is named as TASK-n (any hyphen, zero-padded or not, lib/task-id.js keyOf), #n, or n standing alone ("task 536 is ready", "| 536 |"):
// a false block costs more than a missed one. A feed line the monitor writes by itself (`auto: true`: a gate's result, a background job)
// does not count: the owner was told nothing.
// Off with "resultGuard": false in .claude/monitor.json. No report text is kept.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr, readStateTextOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { tasksOf } = require('./agent-tasks');
const { keyOf } = require('./task-id');

const UNDELIVERED = 'not delivered';
const DELIVERED = 'delivered';
const MAX_ASKS = 2;
const MAX_NAMED = 5;
const SLACK_MS = 5000; // a feed line or card written in the same seconds as the hand-back counts

const AGENTS_FILE = 'agents.json';
const FEED_FILE = 'feed.jsonl';

// The tasks a text names, as keys. Hyphens: -, U+2010, U+2011. A bare number is one standing alone: not part of a longer number, a decimal,
// a version, a time, a date or another id. Only Latin letters, digits and _ next to it refuse it: Arabic writes a one-letter word
// (and, to, for) joined to the next one, as in "wTASK-537" with the Arabic letter waw.
const TASK_TOKEN = /(?<![A-Za-z0-9_])TASK[-\u2010\u2011](\d+(?:\.\d+)*)(?![A-Za-z0-9_]|\.\d)/giu;
const HASH_TOKEN = /(?<![A-Za-z0-9_&])#(\d+)(?![A-Za-z0-9_]|[.,]\d)/gu;
const BARE_TOKEN = /(?<![A-Za-z0-9_.,#/:\-\u2010\u2011])(\d+)(?![A-Za-z0-9_]|[.,:/\-\u2010\u2011]\d)/gu;
const namedKeys = (text) => {
  const said = String(text || '');
  const keys = new Set([...said.matchAll(TASK_TOKEN)].map((found) => keyOf(`TASK-${found[1]}`)));
  for (const found of [...said.matchAll(HASH_TOKEN), ...said.matchAll(BARE_TOKEN)]) keys.add(keyOf(`TASK-${found[1]}`));
  keys.delete('');
  return keys;
};
const namesAny = (text, ids) => { const keys = namedKeys(text); return ids.some((id) => keys.has(keyOf(id))); };
const timeOf = (value) => { const ms = Date.parse(value || ''); return Number.isFinite(ms) ? ms : 0; };

// A run whose result the owner should get: a TASK agent the main session started (the hook recorded it, no parent agent, not a side run
// under another's task, not a background job).
const tracksResult = (row) => Boolean(row) && typeof row === 'object' && row.recordedBy === 'hook' && !row.parentAgentId && !row.sideOf
  && !row.jobLinked && tasksOf(row).length > 0;

// The fields a finished run gets, or {} when it is not tracked. A run that is continued and ends again starts afresh.
const resultMarkOf = (row, at) => (tracksResult(row) ? { result: UNDELIVERED, resultAt: at, resultAsks: 0 } : {});

const isOpenResult = (row) => tracksResult(row) && row.result === UNDELIVERED && row.status === 'done';

// How the result reached the owner: 'feed', 'card', 'message', or ''. feed: [{ at, ref, text, auto }]; cards: [{ title, text, madeMs, atMs,
// closedAt }] from lib/question-cards.js cardsOf; message: the last message of the turn (a hook is given no other, and opens no transcript).
const deliveryOf = (row, { feed = [], cards = [], message = '' } = {}) => {
  const since = timeOf(row.resultAt) - SLACK_MS;
  const ids = tasksOf(row);
  const names = (text) => namesAny(text, ids);
  if (feed.some((entry) => entry && !entry.auto && timeOf(entry.at) >= since && (names(entry.ref) || names(entry.text)))) return 'feed';
  if (cards.some((card) => Math.max(card.madeMs || 0, card.atMs || 0, card.closedAt || 0) >= since && names(`${card.id || ''}\n${card.title || ''}\n${card.text || ''}`))) return 'card';
  if (message && names(message)) return 'message';
  return '';
};

const readFeedLines = (stateDir) => readStateTextOr(path.join(stateDir, FEED_FILE), '').split('\n').flatMap((line) => {
  if (!line.trim()) return [];
  try { const entry = JSON.parse(line); return entry && typeof entry === 'object' ? [entry] : []; } catch { return []; } // a torn line
});
// The feed and the cards, open ones and those closed since sinceMs (the oldest open hand-back): a card closed during the turn counts too.
// question-cards is loaded only here: record-agent, which the credit host loads, needs only resultMarkOf (test/credit-host-files.json).
const sourcesOf = ({ backlogDir, stateDir }, sinceMs = 0) => ({ feed: readFeedLines(stateDir), cards: require('./question-cards').cardsOf({ backlogDir, stateDir }, Math.max(0, sinceMs - SLACK_MS)) });
const oldestOf = (rows) => Math.min(...rows.map((row) => timeOf(row.resultAt) || Date.now()));

// Whether the task is Done or archived, from the backlog's files: Done in tasks/, or only in completed/ or archive/tasks/. A task with
// no file at all is taken as open.
const STATUS_LINE = /^status:[ \t]*['"]?([^'"\n]*?)['"]?[ \t]*$/m;
const closedTasks = (backlogDir) => {
  const seen = new Map();
  const look = (folder) => {
    let names = [];
    try { names = fs.readdirSync(path.join(backlogDir, folder)); } catch { return new Map(); }
    return new Map(names.map((name) => [keyOf((/^(task-\d+(?:\.\d+)*)/i.exec(name) || [])[1]), name]).filter(([key]) => key));
  };
  const open = look('tasks');
  const away = new Map([...look('completed'), ...look(path.join('archive', 'tasks'))]);
  return (id) => {
    const key = keyOf(id);
    if (!key) return false;
    if (!seen.has(key)) {
      let closed = false;
      if (open.has(key)) {
        try { closed = (STATUS_LINE.exec(fs.readFileSync(path.join(backlogDir, 'tasks', open.get(key)), 'utf8')) || [])[1] === 'Done'; } catch { closed = false; }
      } else closed = away.has(key);
      seen.set(key, closed);
    }
    return seen.get(key);
  };
};
const anyClosed = (row, isClosed) => tasksOf(row).some(isClosed);

const rowsOf = (agents) => Object.entries(agents && typeof agents === 'object' ? agents : {}).filter(([, row]) => row && typeof row === 'object');

// TASK-n -> { agentId, at }: tasks whose newest tracked run still has its result open. Read lazily: the feed and the cards only when one is.
// isClosed(id): the task is Done or archived; then it is not marked.
const undeliveredByTask = (agents, readSources, isClosed = () => false) => {
  const newest = new Map();
  for (const [key, row] of rowsOf(agents)) {
    if (!tracksResult(row) || row.status === 'working') continue;
    for (const id of tasksOf(row)) if (!newest.has(id) || timeOf(row.startedAt) > timeOf(newest.get(id).row.startedAt)) newest.set(id, { key, row });
  }
  const open = [...newest].filter(([id, { row }]) => isOpenResult(row) && !isClosed(id));
  if (!open.length) return new Map();
  const sources = readSources(oldestOf(open.map(([, { row }]) => row)));
  return new Map(open.filter(([, { row }]) => !deliveryOf(row, sources)).map(([id, { key, row }]) => [id, { agentId: String(row.agentId || key), at: row.resultAt }]));
};

// At the end of a turn: open results that were delivered are marked so, whichever session's agent it was (the owner may have been told in
// another session). With `ask`, this session's own that are still open, whose task is not Done or archived, and that were asked about
// fewer than MAX_ASKS times are counted once more and returned: [{ key, tasks }]. Writes agents.json only when something changed.
const settleResults = (config, sessionId, { message = '', ask = false } = {}) => {
  const file = path.join(config.stateDir, AGENTS_FILE);
  const allOpen = (agents) => rowsOf(agents).filter(([, row]) => isOpenResult(row));
  const before = allOpen(readStateJsonOr(file, {}));
  if (!before.length) return [];
  const sources = { ...sourcesOf(config, oldestOf(before.map(([, row]) => row))), message };
  const isClosed = closedTasks(config.backlogDir);
  const asked = [];
  updateJson(file, (agents) => {
    const now = new Date().toISOString();
    for (const [key, row] of allOpen(agents)) {
      const by = deliveryOf(row, sources);
      if (by) { agents[key] = { ...row, result: DELIVERED, deliveredBy: by, deliveredAt: now }; continue; }
      const asks = Number(row.resultAsks) || 0;
      if (!ask || row.session !== sessionId || asks >= MAX_ASKS || anyClosed(row, isClosed)) continue;
      agents[key] = { ...row, resultAsks: asks + 1 };
      asked.push({ key, tasks: tasksOf(row) });
    }
  });
  return asked;
};

const resultText = (asked) => {
  const ids = [...new Set(asked.flatMap(({ tasks }) => tasks.slice(0, 1)))];
  const named = `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;
  return `AgentDesk: the result of ${named} came back from ${ids.length === 1 ? 'its agent' : 'their agents'} and has not reached the owner yet (the page marks ${ids.length === 1 ? 'it' : 'them'} "result not delivered"). Look at it and tell the owner what it found: name the task (${ids[0]}) in your message, as only the last message of the turn is read, or post a feed line or a card with the task's ref. Asked at most ${MAX_ASKS} times per hand-back.`;
};

module.exports = { UNDELIVERED, DELIVERED, MAX_ASKS, namedKeys, tracksResult, resultMarkOf, isOpenResult, deliveryOf, sourcesOf, undeliveredByTask, settleResults, resultText };
