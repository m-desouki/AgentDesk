// Tasks whose backlog status does not match who works on them, for the session guard's reminder at a prompt:
//   behind   To Do, while a builder this session started has worked on it for BEHIND_MS;
//   idle     In Progress, with nobody on it and no change for IDLE_MS, and nothing that says why it waits.
// A wrong reminder costs more than a missed one, so whatever explains the status keeps it quiet: the owner put the task off, a mockup or a
// decision comes first, an open card names it, it waits on another task, or a worktree's copy of the task has another status.
// IDLE_MS is long on purpose: on real records most tasks left alone for an hour or two were built and waiting for a merge or a release.
//
// And the question at the end of a turn after an agent handed back (staleHandbacks): a builder's task that nothing was said about since.
// Reads files only: the monitor server may be off. TASK-3 on an agent row is the task whose file says TASK-003 (lib/task-id.js).
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { parseFrontmatter } = require('./frontmatter');
const { tasksOf } = require('./agent-tasks');
const { taskRefOf, saysNone } = require('./waiting-on');
const { keyOf, sameTask, taskIn } = require('./task-id');
const { cardsOf } = require('./question-cards');
const { linkedWorktreesOf } = require('./shared-stash');
const { timeOf } = require('./backlog-time');
const { readFolderFile } = require('./project-file');
const { escapeRegExp } = require('./plain-name');
const { waitsIn, splitWaits, FILE: WAITS_FILE } = require('./task-waits');
const { isJob } = require('./job-host');
const { isTakeoverPending } = require('./takeover');

const BEHIND_MS = 2 * 60 * 1000;
const IDLE_MS = 12 * 3600 * 1000;
const LIVE_MS = 2 * 3600 * 1000; // a working row with no sign of life for this long proves nothing: its agent may be gone
const MAX_NAMED = 5;
const HOLD_LABELS = ['later', 'needs-decision', 'mockup'];
const HEAD_CHARS = 4096;

const readJson = (file, fallback) => readStateJsonOr(file, null) || fallback;
const namesIn = (dir) => { try { return fs.readdirSync(dir).filter((name) => name.endsWith('.md')); } catch { return []; } };
const fieldIn = (text, pattern) => ((pattern.exec(text.slice(0, HEAD_CHARS)) || [])[1] || '').trim().replace(/^['"]|['"]$/g, '');
const statusIn = (text) => fieldIn(text, /^status:[ \t]*(.*)$/m);

// Every task of the main checkout, by id: { id, status } and, for an open one, its front matter.
const readTasks = (tasksDir) => {
  const tasks = new Map();
  for (const name of namesIn(tasksDir)) {
    let text = null;
    try { text = readFolderFile(tasksDir, name); } catch { /* unreadable */ }
    if (text === null) continue;
    const status = statusIn(text);
    const id = taskRefOf(fieldIn(text, /^id:[ \t]*(.*)$/m));
    if (id) tasks.set(id, { ...(status === 'Done' ? {} : parseFrontmatter(text)), id, status });
  }
  return tasks;
};

const isHeld = (task, deferred) => {
  const labels = Array.isArray(task.labels) ? task.labels : [];
  return deferred.has(keyOf(task.id)) || labels.some((label) => HOLD_LABELS.includes(label)) || (labels.includes('visual') && !labels.includes('mockup-ok'));
};

const worksOn = (row, id) => tasksOf(row).some((own) => sameTask(own, id));
const lastSignOf = (row) => Math.max(...[row.startedAt, row.updatedAt, row.lastActivity, row.progressAt, row.endedAt].map((at) => Date.parse(at || '') || 0));
const mentions = (text, id) => new RegExp(`(?:^|[^\\w-])${escapeRegExp(id)}(?!\\w|\\.\\d)`, 'i').test(String(text || ''));

const isBehind = (task, rows, sessionId, now) => rows.some((row) => row.status === 'working' && row.recordedBy === 'hook' && row.role === 'executor' && !row.sideOf
  && row.session === sessionId && worksOn(row, task.id) && now - Date.parse(row.startedAt || '') >= BEHIND_MS && now - lastSignOf(row) < LIVE_MS);

const isIdle = (task, rows, tasks, now) => {
  const own = rows.filter((row) => worksOn(row, task.id) || mentions(row.note, task.id));
  if (own.some((row) => row.status === 'working')) return false;
  const changedAt = timeOf(task.updated_date) || timeOf(task.created_date) || 0;
  if (!changedAt || now - Math.max(changedAt, ...own.map(lastSignOf)) < IDLE_MS) return false;
  const said = own.filter((row) => row.waitingOn).sort((a, b) => lastSignOf(b) - lastSignOf(a))[0]?.waitingOn || '';
  if (saysNone(said)) return true;
  const waits = [said, ...(Array.isArray(task.dependencies) ? task.dependencies : [])].map(taskRefOf);
  return !waits.some((ref) => ref && !sameTask(ref, task.id) && Boolean(taskIn(tasks, ref)) && taskIn(tasks, ref).status !== 'Done');
};

// Does a worktree's copy of the task say another status? Its agent may have moved it there, and the page then shows that one.
const movedInWorktree = (config, task) => {
  const inside = path.relative(config.repo, path.join(config.backlogDir, 'tasks'));
  const prefix = `${task.id.toLowerCase()} `;
  return linkedWorktreesOf(config.repo).some((worktree) => namesIn(path.join(worktree, inside)).some((name) => {
    if (!name.toLowerCase().startsWith(prefix)) return false;
    try { const text = readFolderFile(path.join(worktree, inside), name); return text !== null && statusIn(text) !== task.status; } catch { return false; }
  }));
};

// { behind: [ids], idle: [ids], tasks: Map }
const statusMismatches = (config, sessionId, now = Date.now()) => {
  const tasks = readTasks(path.join(config.backlogDir, 'tasks'));
  const rows = Object.values(readJson(path.join(config.stateDir, 'agents.json'), {})).filter((row) => row && typeof row === 'object');
  const deferredIds = readJson(path.join(config.stateDir, 'deferred-tasks.json'), []);
  const deferred = new Set((Array.isArray(deferredIds) ? deferredIds : []).map(keyOf));
  const open = [...tasks.values()].filter((task) => !isHeld(task, deferred));
  const behind = open.filter((task) => task.status === 'To Do' && isBehind(task, rows, sessionId, now));
  // old tasks are not asked about before the existing work is recorded (lib/takeover.js): nobody has said yet what runs on them
  let idle = isTakeoverPending(config) ? [] : open.filter((task) => task.status === 'In Progress' && isIdle(task, rows, tasks, now));
  if (idle.length) { // the cards are read only when a task needs them
    const cards = cardsOf(config).filter((card) => card.open);
    idle = idle.filter((task) => !cards.some((card) => mentions(`${card.title}\n${card.text}`, task.id)));
  }
  const idsOf = (list) => list.filter((task) => !movedInWorktree(config, task)).map((task) => task.id);
  return { behind: idsOf(behind), idle: idsOf(idle), tasks };
};

// ---- after a hand-back ----
const dateOf = (task) => timeOf(task.updated_date) || timeOf(task.created_date) || 0;
const toMinute = (ms) => ms - (ms % 60000); // Backlog.md writes no seconds

// A copy in a worktree that says something else and is newer than main's. An older one is only the copy the worktree was made with.
const newerInWorktree = (config, task) => {
  const inside = path.relative(config.repo, path.join(config.backlogDir, 'tasks'));
  const prefix = `${task.id.toLowerCase()} `;
  return linkedWorktreesOf(config.repo).some((worktree) => namesIn(path.join(worktree, inside)).some((name) => {
    if (!name.toLowerCase().startsWith(prefix)) return false;
    try {
      const text = readFolderFile(path.join(worktree, inside), name);
      return text !== null && statusIn(text) !== task.status && dateOf(parseFrontmatter(text)) > dateOf(task);
    } catch { return false; }
  }));
};

// The hand-backs that may be asked about: for each task the newest run on it, when that is a builder of this session which ended
// done, and whose result the coordinator has had: the turn began after it, or the launch's own call returned it (`returned`).
// A review, research or plan leaves the status as it was. Nothing while any agent or job of the session works.
// The key is the run's start: the agent's id moves to a new row when it is continued on another task, and a late stop moves endedAt.
const handbacksOf = (rows, sessionId, turnAt, now) => {
  if (!turnAt || rows.some((row) => row.status === 'working' && row.session === sessionId)) return [];
  const newest = new Map();
  for (const row of rows) {
    if (row.sideOf || isJob(row)) continue;
    // TASK-3 and TASK-003 are one task: the newest run of either spelling, named as that run names it
    for (const id of tasksOf(row)) {
      const at = keyOf(id) || id;
      if (!newest.has(at) || Date.parse(row.startedAt) > Date.parse(newest.get(at).row.startedAt)) newest.set(at, { id, row });
    }
  }
  return [...newest.values()].map(({ id, row }) => [id, row]).filter(([, row]) => {
    const endedAt = Date.parse(row.endedAt || '') || 0;
    return row.status === 'done' && row.recordedBy === 'hook' && row.session === sessionId && (row.role || 'executor') === 'executor'
      && endedAt && now - endedAt < IDLE_MS && (row.returned || endedAt < turnAt);
  }).map(([id, row]) => ({ id, key: `${row.startedAt}:${id}`, endedAt: Date.parse(row.endedAt) }));
};

// [{ id, status, key }]: the handed-back tasks whose status nothing explains. asked: the keys already asked about.
const staleHandbacks = (config, sessionId, { turnAt, asked = {}, now = Date.now() }) => {
  const rows = Object.values(readJson(path.join(config.stateDir, 'agents.json'), {})).filter((row) => row && typeof row === 'object');
  const handed = handbacksOf(rows, sessionId, turnAt, now).filter(({ key }) => !asked[key]);
  if (!handed.length) return [];
  const tasks = readTasks(path.join(config.backlogDir, 'tasks'));
  const deferredIds = readJson(path.join(config.stateDir, 'deferred-tasks.json'), []);
  const deferred = new Set((Array.isArray(deferredIds) ? deferredIds : []).map(keyOf));
  const statusOf = (id) => taskIn(tasks, id)?.status || '';
  const waits = splitWaits(waitsIn(readJson(path.join(config.stateDir, WAITS_FILE), {})), { now, agents: rows, statusOf, ownStatusOf: statusOf, tags: null }).live;
  const isOpen = (ref) => Boolean(taskIn(tasks, ref)) && statusOf(ref) !== 'Done';
  const explained = (task, endedAt) => {
    if (isHeld(task, deferred) || waits[task.id] || dateOf(task) >= toMinute(endedAt)) return true;
    if ([...tasks.keys()].some((id) => keyOf(id).startsWith(`${keyOf(task.id)}.`) && isOpen(id))) return true;
    const own = rows.filter((row) => worksOn(row, task.id) || mentions(row.note, task.id));
    if (own.some((row) => row.status === 'working')) return true;
    const said = own.filter((row) => row.waitingOn).sort((a, b) => lastSignOf(b) - lastSignOf(a))[0]?.waitingOn || '';
    const awaited = saysNone(said) ? [] : [said, ...(Array.isArray(task.dependencies) ? task.dependencies : [])].map(taskRefOf);
    return awaited.some((ref) => ref && !sameTask(ref, task.id) && isOpen(ref));
  };
  let stale = handed.flatMap(({ id, key, endedAt }) => {
    const task = taskIn(tasks, id);
    // named as the task's file has it (TASK-003 for a row's TASK-3): the idle reminder is kept off under that id
    return task && ['To Do', 'In Progress'].includes(task.status) && !explained(task, endedAt) ? [{ id: task.id, said: id, key, status: task.status, task }] : [];
  });
  if (stale.length) {
    const cards = cardsOf(config).filter((card) => card.open);
    const named = (card, ids) => ids.some((one) => mentions(`${card.title}\n${card.text}`, one));
    stale = stale.filter(({ id, said, task }) => !cards.some((card) => named(card, [id, said])) && !newerInWorktree(config, task));
  }
  return stale.map(({ id, key, status }) => ({ id, key, status }));
};

const namesOf = (ids) => `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;
const behindText = (ids) => `AgentDesk reminder: ${namesOf(ids)} ${ids.length === 1 ? 'is' : 'are'} still "To Do" in the backlog while an agent works on ${ids.length === 1 ? 'it' : 'them'}. If the work has started, set the status: backlog task edit <n> -s "In Progress". Said once per task.`;
const idleText = (ids) => `AgentDesk reminder: ${namesOf(ids)} ${ids.length === 1 ? 'is' : 'are'} "In Progress", but nobody has worked on ${ids.length === 1 ? 'it' : 'them'} for over ${IDLE_MS / 3600000} hours and nothing says why. Start the next step, or record what it waits for (a dependency, a wait, or a card for the owner), or set it to "Done" if it is finished. Set it back to "To Do" only when the owner stopped it. Said once per task.`;

// waitCommand: how to run `wait` here
const handbackText = (stale, waitCommand) => `AgentDesk: before this turn ends, make the page true. An agent handed back and nothing was recorded since for ${namesOf(stale.map(({ id, status }) => `${id} ("${status}")`))}. For each: start the next step, or record what it waits for (${waitCommand}), or set its status ("Done" if it is finished). If the status is right as it is, leave it. Asked once per hand-back.`;

module.exports = { readTasks, statusMismatches, staleHandbacks, handbackText, behindText, idleText, BEHIND_MS, IDLE_MS };
