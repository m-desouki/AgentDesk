// What the record of ready tasks (lib/scheduler/ready-watch.js) says to the coordinator and to the page. A task is told, and again every
// IDLE_MS while it stays unstarted, by whoever comes first: the button watcher or the prompt hook
// (<state>/ready-told.json: { "TASK-9": { from, at } }).
// No more are named than agents could start, the closest to done first: one told and not yet started keeps its place for IDLE_MS.
//   told after GRACE_MS  a task that became ready by the end of its last dependency or recorded wait
//   told after IDLE_MS   any other ready task
// Both times count only while an agent place is free and the load is not in danger. Before anything is said, the server
// is asked for a pass of its own (askPass), so a pause, a hold or a full house of a moment ago counts. Nothing is told while the owner
// paused the work, or from a record the server has not written for FRESH_MS.
const http = require('http');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { tasksOf } = require('./agent-tasks');
const { sameTask } = require('./task-id');

const FILE = 'ready-tasks.json';
const TOLD_FILE = 'ready-told.json';
const GRACE_MS = 3 * 60 * 1000;
const IDLE_MS = 5 * 60 * 1000;
const PASS_MS = 4000;
const RETRY_MS = 6000;
const MAX_RETRY_MS = 60 * 1000;
const FRESH_MS = 3 * 60 * 1000;
const MAX_NAMED = 8;
const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;

const readyLedger = (stateDir) => readStateJsonOr(path.join(stateDir, FILE), {}) || {};

// Rows of «Remaining» with `readySince`, for a task that became ready by the end of a wait and is ready still. Only a row that says
// no more than that it was not started: a begun task, or one that says what happened to it, keeps its words. Nothing while no agent
// could start it (isBlocked: paused or every place taken, now; ledger.free: also the load and the plan's limit).
const withReadySince = (rows, ledger, isBlocked = false) => rows.map((row) => {
  const entry = (ledger.tasks || {})[row.id];
  const isPlain = row.reason === 'notStarted' && !row.begun && !row.waitingOn;
  return isPlain && !isBlocked && !ledger.paused && ledger.free !== false && entry && entry.line && entry.since ? { ...row, readySince: entry.clock || entry.from } : row;
});

// The ready tasks that may be told now, as the record stands: [[id, entry]].
const dueReady = (stateDir, now = Date.now()) => {
  const ledger = readyLedger(stateDir);
  if (ledger.paused || !(now - Date.parse(ledger.at || '') <= FRESH_MS)) return [];
  const told = readStateJsonOr(path.join(stateDir, TOLD_FILE), {}) || {};
  const entries = Object.entries(ledger.tasks || {}).filter(([id, entry]) => TASK_ID.test(id) && entry && entry.since);
  const isTold = ([id, entry]) => told[id]?.from === entry.from;
  const isFresh = (one) => isTold(one) && now - Date.parse(told[one[0]].at) < IDLE_MS;
  const taken = entries.filter(isFresh).length;
  const due = entries.filter((one) => !isFresh(one) && !one[1].quiet && now - Date.parse(one[1].freeSince || '') >= (one[1].line ? GRACE_MS : IDLE_MS));
  return due.sort((a, b) => (a[1].rank ?? 0) - (b[1].rank ?? 0)).slice(0, Math.max(0, (ledger.places ?? 1) - taken));
};

// The server's pass now, from what the files say now. True only when this state folder's record was written by it: a server that is
// down, or another project's on the port, leaves it as it was.
const askPass = (stateDir, port) => new Promise((resolve) => {
  const startedAt = Date.now();
  const done = () => resolve(Date.parse(readyLedger(stateDir).at || '') >= startedAt);
  const request = http.get({ host: '127.0.0.1', port, path: '/api/schedule/ready-pass', timeout: PASS_MS }, (response) => { response.resume(); response.on('end', done); });
  request.on('timeout', () => request.destroy(new Error('timeout')));
  request.on('error', () => resolve(false));
});

// [{ id, ended }]: the ready tasks that are due, marked told. ended: its dependency or wait ended, said the first time (else: still unstarted).
const takeReady = (stateDir, now = Date.now()) => {
  const ledger = readyLedger(stateDir);
  const toldFile = path.join(stateDir, TOLD_FILE);
  const due = dueReady(stateDir, now);
  if (!due.length) return [];
  // the record is up to a minute old: a run that began since then has started the task
  const rows = Object.values(readStateJsonOr(path.join(stateDir, 'agents.json'), {}) || {}).filter((row) => row && typeof row === 'object');
  const isStarted = (id, entry) => rows.some((row) => (row.status === 'working' || Date.parse(row.startedAt) > Date.parse(entry.from)) && tasksOf(row).some((task) => sameTask(task, id)));
  const given = [];
  updateJson(toldFile, (stored) => {
    for (const id of Object.keys(stored)) if (!(ledger.tasks || {})[id]?.from) delete stored[id];
    for (const [id, entry] of due) {
      const before = stored[id]?.from === entry.from ? stored[id] : null;
      if (before && now - Date.parse(before.at) < IDLE_MS) continue;
      stored[id] = { from: entry.from, at: new Date(now).toISOString() };
      if (!isStarted(id, entry)) given.push({ id, ended: !before && Boolean(entry.line) });
    }
    return stored;
  }, {}, { onCorrupt: 'reset' });
  return given;
};

// takeReady after a fresh pass of the server; the pass is asked for only when something is due. After one that failed, the watcher
// waits before it asks again: longer each time.
const retry = { at: 0, wait: 0 };
const tellReady = async (stateDir, port, ask = askPass) => {
  if (Date.now() < retry.at || !dueReady(stateDir).length) return [];
  if (!await ask(stateDir, port)) {
    retry.wait = Math.min(MAX_RETRY_MS, retry.wait * 2 || RETRY_MS);
    retry.at = Date.now() + retry.wait;
    return [];
  }
  Object.assign(retry, { at: 0, wait: 0 });
  return takeReady(stateDir);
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

module.exports = { FILE, GRACE_MS, IDLE_MS, readyLedger, withReadySince, dueReady, takeReady, tellReady, readyText };
