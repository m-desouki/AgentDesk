// Why a task waits, when no agent works on it: <state>/task-waits.json, one wait for each task
//   { "TASK-9": { on, target, why, at, until, status, tags? } }
//   on      task, release, checks, review, time, owner or other (owner: a step of theirs with no card; the list «Ready now» leaves it out)
//   target  the awaited task for "task", else null; until: the moment for "time", else null
//   status  the task's status in the main checkout when the wait was set; tags: for "release", the release tags there were then.
//           Both are only evidence for the end of the wait: a file's date changes with any edit, and a tag may carry its commit's date.
// A status set In Progress is no such evidence: it is often set for a review, research or plan run before that run has a row, and a
// build that starts is seen by its own row.
// A wait ends by evidence, worked out when it is read (hasEnded). Of the agent runs on the task only a build or a fix started after it is
// one. The server then takes it out of the file, or it would come back once the row that ended it is archived.
const fs = require('fs');
const path = require('path');
const { tasksOf } = require('./agent-tasks');
const { timeOf } = require('./backlog-time');
const { parseFrontmatter } = require('./frontmatter');
const { readFolderFile } = require('./project-file');
const { redact } = require('./redact');
const { updateJson } = require('./safe-write');
const { readStateJson } = require('./state-file');
const { taskIdOfFile } = require('./task-bases');
const { keyOf, sameTask } = require('./task-id');

const FILE = 'task-waits.json';
const KINDS = ['task', 'release', 'checks', 'review', 'time', 'owner', 'other'];
const MAX_WHY = 200;
const GONE_AFTER_MS = 10 * 60 * 1000; // a task made a moment ago may not be read yet
const SERVER_LOCK_WAIT_MS = 100; // the server tries again at its next build
const TASK_ID = /^TASK-\d{1,6}(?:\.\d{1,6}){0,4}$/;
const MOMENT = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
const UNSAFE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u; // control characters, line breaks and what turns the direction of a text

class WaitError extends Error {}
const refuse = (message) => { throw new WaitError(message); };
const shown = (value) => JSON.stringify(String(value).slice(0, 60));

// ---- what is given ----
const taskIdOf = (value) => {
  const id = String(value ?? '').toUpperCase();
  return TASK_ID.test(id) ? id : refuse(`expected a task id such as TASK-9, got ${shown(value ?? '')}`);
};
const momentOf = (text, now) => {
  const [, year, month, day] = MOMENT.exec(text) || [];
  const ms = Date.parse(text);
  if (!year || Number.isNaN(ms) || Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()) refuse(`expected a time with its zone, such as time:2030-01-31T18:00:00Z, got ${shown(text)}`);
  if (ms <= now) refuse(`the time ${shown(text)} has passed`);
  return new Date(ms).toISOString();
};
// "task:TASK-8", "time:<ISO>", or one of the other words alone
const parseOn = (value, id, now = Date.now()) => {
  const text = String(value ?? '');
  const colon = text.indexOf(':');
  const on = colon < 0 ? text : text.slice(0, colon);
  const rest = colon < 0 ? '' : text.slice(colon + 1);
  if (!KINDS.includes(on)) refuse(`it can wait on task:TASK-n, release, checks, review, time:<ISO>, owner or other, got ${shown(text)}`);
  if (on === 'time') return { on, target: null, until: momentOf(rest, now) };
  if (on !== 'task') return colon < 0 ? { on, target: null, until: null } : refuse(`nothing can follow "${on}", got ${shown(text)}`);
  const target = taskIdOf(rest);
  if (sameTask(target, id)) refuse(`${id} cannot wait on itself`);
  return { on, target, until: null };
};
const parseWhy = (value) => {
  const text = String(value ?? '').trim();
  if (!text) refuse('say why it waits');
  if (UNSAFE.test(text)) refuse('the reason holds a line break or a control character');
  const why = redact(text, { prose: true });
  const length = Math.max([...text].length, [...why].length); // a masked secret can be shorter or longer than it was
  return length > MAX_WHY ? refuse(`the reason is ${length} characters, the limit is ${MAX_WHY}`) : why;
};

// ---- the file ----
const fileOf = (stateDir) => path.join(stateDir, FILE);
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isTime = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isWait = (id, wait) => TASK_ID.test(id) && isPlain(wait) && KINDS.includes(wait.on) && isTime(wait.at)
  && typeof wait.why === 'string' && [...wait.why].length <= MAX_WHY && !UNSAFE.test(wait.why)
  && (wait.on !== 'task' || TASK_ID.test(wait.target)) && (wait.on !== 'time' || isTime(wait.until));
// The waits of a file that was read; an entry that is not one is left out, and of two spellings of one task (TASK-2, TASK-002) the
// one set last counts.
const waitsIn = (record) => {
  const byTask = new Map();
  for (const [id, wait] of Object.entries(isPlain(record) ? record : {})) {
    if (!isWait(id, wait)) continue;
    const other = byTask.get(keyOf(id));
    if (!other || Date.parse(wait.at) >= Date.parse(other[1].at)) byTask.set(keyOf(id), [id, wait]);
  }
  return Object.fromEntries(byTask.values());
};
const change = (stateDir, work, options) => updateJson(fileOf(stateDir), (stored) => { const waits = isPlain(stored) ? stored : {}; work(waits); return waits; }, {}, options);

// one wait for each task, also when an earlier one was written with another spelling of its number
const dropTask = (waits, id) => Object.keys(waits).filter((key) => key === id || sameTask(key, id)).map((key) => delete waits[key]).length > 0;

const setWait = (stateDir, id, { on, target, until, why, status = '', tags }, now = Date.now()) => {
  const wait = { on, target, why, at: new Date(now).toISOString(), until, status, ...(tags ? { tags } : {}) };
  change(stateDir, (waits) => { dropTask(waits, id); waits[id] = wait; });
  return wait;
};
// true when there was one
const clearWait = (stateDir, id) => {
  if (!fs.existsSync(fileOf(stateDir))) return false;
  let had = false;
  change(stateDir, (waits) => { had = dropTask(waits, id); });
  return had;
};
// ended: [[id, at]]; a wait set anew in between has another time and stays. An older entry of the same task under another spelling
// goes with it, or it would count again.
// The server can have `ended` from an older, good value of the file. A file that is no JSON object now (broken, or half edited) is left
// as it is: the write would put the .prev copy over it.
const forgetEnded = (stateDir, ended) => {
  try { if (!isPlain(readStateJson(fileOf(stateDir)))) return; } catch { return; }
  change(stateDir, (waits) => {
    for (const [id, at] of ended) {
      if (waits[id]?.at !== at) continue;
      for (const key of Object.keys(waits)) if (key === id || (sameTask(key, id) && !(Date.parse(waits[key]?.at) > Date.parse(at)))) delete waits[key];
    }
  }, { waitMs: SERVER_LOCK_WAIT_MS });
};

// ---- the evidence ----
// The status in the task's own file of the main checkout, '' when there is none to read. Of two files the one written last counts.
const statusInFolder = (tasksDir, id) => {
  let names = [];
  try { names = fs.readdirSync(tasksDir).filter((name) => name.endsWith('.md') && sameTask(taskIdOfFile(name), id)); } catch { /* no backlog */ }
  const rows = names.map((name) => { try { return parseFrontmatter(readFolderFile(tasksDir, name) || ''); } catch { return {}; } });
  const stampOf = (row) => timeOf(row.updated_date) || timeOf(row.created_date) || 0;
  return String(rows.sort((a, b) => stampOf(b) - stampOf(a))[0]?.status || '');
};
// A review, research or plan run leaves the task waiting, and so does a helper of another run (sideOf). A row with no role is a build.
const isBuild = (agent) => !agent.sideOf && (!agent.role || agent.role === 'executor');

// facts: { now, agents: rows, statusOf(id): on the board, ownStatusOf(id): in the main checkout, tags: the release tags (lib/shipped.js), null when not known,
//   isGone(id) }.
// isGone(id), when given: no folder holds a file of the task (deleted, not archived). What is not known ends nothing.
const hasEnded = (id, wait, { now, agents, statusOf, ownStatusOf, tags, isGone = () => false }) => {
  if (statusOf(id) === 'Done') return true;
  if (now - Date.parse(wait.at) > GONE_AFTER_MS && (isGone(id) || (wait.on === 'task' && isGone(wait.target)))) return true;
  const runs = agents.filter((agent) => tasksOf(agent).some((task) => sameTask(task, id)));
  const startedAfter = (agent) => Date.parse(agent.startedAt) > Date.parse(wait.at);
  const status = ownStatusOf(id);
  if (status && wait.status && status !== wait.status && status !== 'In Progress') return true;
  if (runs.some((agent) => isBuild(agent) && startedAfter(agent))) return true;
  if (wait.on === 'task') return statusOf(wait.target) === 'Done';
  if (wait.on === 'time') return Date.parse(wait.until) <= now;
  if (wait.on === 'release') return Array.isArray(tags) && Array.isArray(wait.tags) && tags.some((tag) => !wait.tags.includes(tag));
  return false;
};
// { live: { id: { on, target, why, at, until } }, ended: [[id, at]] }
const splitWaits = (waits, facts) => {
  const live = {};
  const ended = [];
  for (const [id, wait] of Object.entries(waits)) {
    const { on, target = null, why, at, until = null } = wait;
    if (hasEnded(id, wait, facts)) ended.push([id, at]); else live[id] = { on, target, why, at, until };
  }
  return { live, ended };
};

module.exports = { FILE, MAX_WHY, WaitError, taskIdOf, parseOn, parseWhy, waitsIn, setWait, clearWait, forgetEnded, statusInFolder, splitWaits };
