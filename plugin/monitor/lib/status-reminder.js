// Tasks whose backlog status does not match who works on them, for the session guard's reminder at a prompt:
//   behind   To Do, while a builder this session started has worked on it for BEHIND_MS;
//   idle     In Progress, with nobody on it and no change for IDLE_MS, and nothing that says why it waits.
// A wrong reminder costs more than a missed one, so whatever explains the status keeps it quiet: the owner put the task off, a mockup or a
// decision comes first, an open card names it, it waits on another task, or a worktree's copy of the task has another status.
// IDLE_MS is long on purpose: on real records most tasks left alone for an hour or two were built and waiting for a merge or a release.
// Reads files only: the monitor server may be off. No dependencies.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { parseFrontmatter } = require('./frontmatter');
const { tasksOf } = require('./agent-tasks');
const { taskRefOf, saysNone } = require('./waiting-on');
const { cardsOf } = require('./question-cards');
const { linkedWorktreesOf } = require('./shared-stash');
const { timeOf } = require('./backlog-time');
const { readFolderFile } = require('./project-file');
const { escapeRegExp } = require('./plain-name');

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
  return deferred.has(task.id) || labels.some((label) => HOLD_LABELS.includes(label)) || (labels.includes('visual') && !labels.includes('mockup-ok'));
};

const lastSignOf = (row) => Math.max(...[row.startedAt, row.updatedAt, row.lastActivity, row.progressAt, row.endedAt].map((at) => Date.parse(at || '') || 0));
const mentions = (text, id) => new RegExp(`(?:^|[^\\w-])${escapeRegExp(id)}(?!\\w|\\.\\d)`, 'i').test(String(text || ''));

const isBehind = (task, rows, sessionId, now) => rows.some((row) => row.status === 'working' && row.recordedBy === 'hook' && row.role === 'executor' && !row.sideOf
  && row.session === sessionId && tasksOf(row).includes(task.id) && now - Date.parse(row.startedAt || '') >= BEHIND_MS && now - lastSignOf(row) < LIVE_MS);

const isIdle = (task, rows, tasks, now) => {
  const own = rows.filter((row) => tasksOf(row).includes(task.id) || mentions(row.note, task.id));
  if (own.some((row) => row.status === 'working')) return false;
  const changedAt = timeOf(task.updated_date) || timeOf(task.created_date) || 0;
  if (!changedAt || now - Math.max(changedAt, ...own.map(lastSignOf)) < IDLE_MS) return false;
  const said = own.filter((row) => row.waitingOn).sort((a, b) => lastSignOf(b) - lastSignOf(a))[0]?.waitingOn || '';
  if (saysNone(said)) return true;
  const waits = [said, ...(Array.isArray(task.dependencies) ? task.dependencies : [])].map(taskRefOf);
  return !waits.some((ref) => ref !== task.id && tasks.has(ref) && tasks.get(ref).status !== 'Done');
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
  const deferred = new Set((Array.isArray(deferredIds) ? deferredIds : []).map(taskRefOf));
  const open = [...tasks.values()].filter((task) => !isHeld(task, deferred));
  const behind = open.filter((task) => task.status === 'To Do' && isBehind(task, rows, sessionId, now));
  let idle = open.filter((task) => task.status === 'In Progress' && isIdle(task, rows, tasks, now));
  if (idle.length) { // the cards are read only when a task needs them
    const cards = cardsOf(config).filter((card) => card.open);
    idle = idle.filter((task) => !cards.some((card) => mentions(`${card.title}\n${card.text}`, task.id)));
  }
  const idsOf = (list) => list.filter((task) => !movedInWorktree(config, task)).map((task) => task.id);
  return { behind: idsOf(behind), idle: idsOf(idle), tasks };
};

const namesOf = (ids) => `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` and ${ids.length - MAX_NAMED} more` : ''}`;
const behindText = (ids) => `AgentDesk reminder: ${namesOf(ids)} ${ids.length === 1 ? 'is' : 'are'} still "To Do" in the backlog while an agent works on ${ids.length === 1 ? 'it' : 'them'}. If the work has started, set the status: backlog task edit <n> -s "In Progress". Said once per task.`;
const idleText = (ids) => `AgentDesk reminder: ${namesOf(ids)} ${ids.length === 1 ? 'is' : 'are'} "In Progress", but nobody has worked on ${ids.length === 1 ? 'it' : 'them'} for over ${IDLE_MS / 3600000} hours and nothing says why. Start the next step, or record what it waits for (a dependency, a wait, or a card for the owner), or set it to "Done" if it is finished. Set it back to "To Do" only when the owner stopped it. Said once per task.`;

module.exports = { statusMismatches, behindText, idleText, BEHIND_MS, IDLE_MS };
