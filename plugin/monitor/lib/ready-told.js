// What the record of ready tasks (lib/scheduler/ready-watch.js) says to the coordinator and to the page. A task is told once per
// readiness, by whoever comes first: the button watcher or the prompt hook (<state>/ready-told.json: { "TASK-9": from }).
//   told at once       a task that became ready by the end of its last dependency or recorded wait
//   told after IDLE_MS any other ready task, while an agent place has been free for that long
// Nothing is told while the owner paused the work, or from a record the server has not written for FRESH_MS.
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { tasksOf } = require('./agent-tasks');
const { sameTask } = require('./task-id');

const FILE = 'ready-tasks.json';
const TOLD_FILE = 'ready-told.json';
const IDLE_MS = 30 * 60 * 1000;
const FRESH_MS = 3 * 60 * 1000;
const MAX_NAMED = 8;
const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;

const readyLedger = (stateDir) => readStateJsonOr(path.join(stateDir, FILE), {}) || {};

// Rows of «Remaining» with `readySince`, for a task that became ready by the end of a wait and is ready still.
const withReadySince = (rows, ledger) => rows.map((row) => {
  const entry = (ledger.tasks || {})[row.id];
  return entry && entry.line && entry.since ? { ...row, readySince: entry.from } : row;
});

// [{ id, ended }]: the ready tasks not told yet, marked told. ended: its dependency or wait just ended (else: idle places).
const takeReady = (stateDir, now = Date.now()) => {
  const ledger = readyLedger(stateDir);
  if (ledger.paused || !(now - Date.parse(ledger.at || '') <= FRESH_MS)) return [];
  const toldFile = path.join(stateDir, TOLD_FILE);
  const told = readStateJsonOr(toldFile, {}) || {};
  const due = Object.entries(ledger.tasks || {}).filter(([id, entry]) => TASK_ID.test(id) && entry && entry.since && told[id] !== entry.from
    && (entry.line || now - Date.parse(entry.freeSince || '') >= IDLE_MS));
  if (!due.length) return [];
  // the record is up to a minute old: a run that began since then has started the task
  const rows = Object.values(readStateJsonOr(path.join(stateDir, 'agents.json'), {}) || {}).filter((row) => row && typeof row === 'object');
  const isStarted = (id, entry) => rows.some((row) => (row.status === 'working' || Date.parse(row.startedAt) > Date.parse(entry.from)) && tasksOf(row).some((task) => sameTask(task, id)));
  const given = [];
  updateJson(toldFile, (stored) => {
    for (const id of Object.keys(stored)) if (!(ledger.tasks || {})[id]?.from) delete stored[id];
    for (const [id, entry] of due) {
      if (stored[id] === entry.from) continue;
      stored[id] = entry.from;
      if (!isStarted(id, entry)) given.push({ id, ended: Boolean(entry.line) });
    }
    return stored;
  }, {}, { onCorrupt: 'reset' });
  return given;
};

const named = (ids) => `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;
const readyText = (tasks) => {
  const ended = tasks.filter((t) => t.ended).map((t) => t.id);
  const idle = tasks.filter((t) => !t.ended).map((t) => t.id);
  return [
    ...(ended.length ? [`${named(ended)} ${ended.length === 1 ? 'is' : 'are'} ready: the last dependency or wait ended.`] : []),
    ...(idle.length ? [`${named(idle)} ${idle.length === 1 ? 'has' : 'have'} been ready for over ${IDLE_MS / 60000} minutes while an agent place was free.`] : []),
    'Start what may start, or record what holds it (a wait, a label or a card).',
  ].join(' ');
};

module.exports = { FILE, IDLE_MS, FRESH_MS, readyLedger, withReadySince, takeReady, readyText };
