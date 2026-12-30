// The owner's picked "accepted" click on a decision whose resulting tasks are all Done is finished work: the monitor closes it
// (TASK-274), so it does not sit as picked for days. Only on proof. A resulting task is one marked as such: the label "decision-N",
// or a line "Decision: decision-N" of its own in the description, and made after the click or (TASK-664) made before it and merged on
// main after it ("Merge TASK-n" on main later than the click itself, to the second). There has to be at least one, and all of them Done.
// Any other mention, either way, proves nothing, and keeps the click open while that task is not Done. A task finished before the click
// (the research that made the card) is never proof: it would close the click at the moment it is picked.
//
// clickWaits (TASK-664) is the coordinator's side: what each picked click still waits on, for the Stop hook's reminder. It closes nothing.
const fs = require('fs');
const path = require('path');
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { readFolderFile } = require('./project-file');
const { timeOf } = require('./backlog-time');
const { decisionFile, decisionFacts, isChoiceStatus, isOfEarlierDecision } = require('./decisions');
const { taskRefs, saysNone } = require('./waiting-on');

const MINUTE_MS = 60 * 1000;
const UNLINKED_AFTER_MS = 30 * MINUTE_MS;
const MERGE_SUBJECT = /^Merge (?:task\/)?(TASK-\d+(?:\.\d+)*)/i;
const BACKLOG_MARKER = /backlog id (TASK-\d+(?:\.\d+)*)/i;
const TASK_TARGET = /^TASK-\d+(?:\.\d+)*$/i;
const DECISION_TARGET = /^decision-\d+$/i;
const TASK_FOLDERS = ['tasks', 'completed', path.join('archive', 'tasks')];

// The text of a "## Title" section, its marker lines left in (they hold no task or decision id).
const sectionOf = (body, title) => {
  const rest = body.split(new RegExp(`^##[ \\t]+${title}[ \\t]*$`, 'im'))[1];
  return rest === undefined ? '' : rest.split(/^##[ \t]/m)[0];
};
const taskIdsIn = (text) => (text.match(/\bTASK-\d+(?:\.\d+)*/gi) || []).map((id) => id.toUpperCase());
// "decision-15" is not named by "decision-156".
const names = (text, id) => new RegExp(`(?<![\\w-])${id.replace(/[^\w-]/g, '')}(?![\\w-])`, 'i').test(text);

// Task files read once and kept while they stay the same.
const cache = new Map(); // file -> { stamp, task }
const readTask = (dir, name) => {
  const file = path.join(dir, name);
  try {
    const { mtimeMs, ctimeMs, size, ino } = fs.statSync(file);
    const stamp = [mtimeMs, ctimeMs, size, ino].join();
    if (cache.get(file)?.stamp === stamp) return cache.get(file).task;
    const text = readFolderFile(dir, name);
    if (text === null) return null;
    const front = parseFrontmatter(text);
    const lists = [front.labels, front.references].flat().filter(Boolean);
    const task = {
      id: fieldOf(front, 'id').toUpperCase(), status: fieldOf(front, 'status'), created: timeOf(fieldOf(front, 'created_date')), updated: timeOf(fieldOf(front, 'updated_date')),
      said: [fieldOf(front, 'title'), sectionOf(text, 'Description'), ...lists].join('\n'), text,
      labels: [front.labels].flat().filter(Boolean).map((label) => String(label).toLowerCase()), description: sectionOf(text, 'Description'),
    };
    cache.set(file, { stamp, task });
    return task;
  } catch { return null; }
};
// Every task of the project by id. statuses: what the monitor shows for the board's tasks (worktree copies counted), which wins;
// a task in completed/ is finished whatever its file says.
const allTasks = (backlogDir, statuses) => {
  const tasks = new Map();
  for (const folder of TASK_FOLDERS) {
    const dir = path.join(backlogDir, folder);
    let files = [];
    try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.md')); } catch { continue; }
    for (const name of files) {
      const task = readTask(dir, name);
      if (task && task.id && !tasks.has(task.id)) tasks.set(task.id, folder === 'completed' ? { ...task, status: 'Done' } : task);
    }
  }
  // a task only a branch has is known by its status alone: enough to keep its parent's click open
  for (const [id, status] of statuses) tasks.set(id, { said: '', text: '', labels: [], description: '', created: NaN, ...tasks.get(id), id, status });
  return tasks;
};

const isMarked = (task, id) => task.labels.includes(id.toLowerCase())
  || new RegExp(`^[ \\t]*Decision:[ \\t]*${id.replace(/[^\w-]/g, '')}[ \\t]*$`, 'im').test(task.description);

// The newest merge on main of each task: Map TASK-n -> ms. rows: the server's mainMerges() ({ backlogId, subject, date, undone }) or
// plain commits ({ subject, date }); the task is the backlog id the server gave, else "(backlog id TASK-n)", else "Merge TASK-n".
const mergeTimesOf = (rows) => {
  const times = new Map();
  for (const { backlogId = '', subject = '', date = '', undone = false } of rows || []) {
    if (undone) continue;
    const id = String(backlogId || (subject.match(BACKLOG_MARKER) || [])[1] || (subject.match(MERGE_SUBJECT) || [])[1] || '').toUpperCase();
    const at = Date.parse(date);
    if (id && Number.isFinite(at) && !(times.get(id) >= at)) times.set(id, at);
  }
  return times;
};

const clickTimes = (click) => {
  const exact = Date.parse(click.createdAt || '');
  return { exact, minute: Math.floor(exact / MINUTE_MS) * MINUTE_MS }; // Backlog.md dates are cut to the minute
};
const mergedAfter = (mergedAt, id, exact) => (mergedAt.get(id) > exact ? mergedAt.get(id) : 0);
const withSubTasks = (ids, tasks) => {
  const all = new Set(ids);
  for (const id of tasks.keys()) if ([...all].some((parent) => id.startsWith(`${parent}.`))) all.add(id);
  return all;
};

// The ids of the tasks that finished what the click asked for, or [] when that is not proven.
const resultsOf = ({ click, decisionText, tasks, mergedAt = new Map() }) => {
  const { exact, minute: clickedAt } = clickTimes(click);
  if (Number.isNaN(clickedAt)) return [];
  const named = new Set(taskIdsIn([fieldOf(parseFrontmatter(decisionText), 'title'), sectionOf(decisionText, 'Decision'), sectionOf(decisionText, 'Consequences')].join('\n')));
  const all = [...tasks.values()];
  const isResult = (task) => task.created >= clickedAt || Boolean(mergedAfter(mergedAt, task.id, exact));
  const proof = all.filter((task) => isMarked(task, click.target) && isResult(task)).map((task) => task.id);
  if (!proof.length) return [];
  const mentions = (task) => names(task.said, click.target) || (task.created >= clickedAt && names(task.text, click.target));
  const linked = withSubTasks([...proof, ...named, ...all.filter(mentions).map((task) => task.id)], tasks);
  if ([...linked].some((id) => tasks.get(id)?.status !== 'Done')) return [];
  return proof.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
};

// clicks: the newest "decide" request of each decision. Returns [{ request, taskIds }] for the ones to close.
// mergedAt: mergeTimesOf the merges on main (TASK-664); without it only tasks made after the click are proof.
const finishedClicks = ({ backlogDir, clicks, statuses = new Map(), mergedAt = new Map() }) => {
  const done = [];
  let tasks = null;
  for (const click of clicks) {
    if (click.status !== 'picked' || click.choice !== 'accepted') continue;
    const facts = decisionFacts(backlogDir, click.target);
    if (!facts || !isChoiceStatus(facts.status, 'accepted') || isOfEarlierDecision(click, facts.date)) continue;
    const decisionText = readFolderFile(path.join(backlogDir, 'decisions'), decisionFile(backlogDir, click.target));
    if (decisionText === null) continue;
    tasks = tasks || allTasks(backlogDir, statuses);
    const taskIds = resultsOf({ click, decisionText, tasks, mergedAt });
    if (taskIds.length) done.push({ request: click, taskIds });
  }
  return done;
};

// ---- TASK-664: what a picked click still waits on ----------------------------------------------------------------------------
// The tasks of a click: for a decision, its marked tasks (label or own "Decision:" line) and the tasks its card asks about (about:
// { decision-N: [TASK-n] }, from details.json); for a task, that task. Sub-tasks belong to their parent. Anything else has none.
// Map TASK-n -> { viaAbout }: viaAbout when the card alone names it (or its parent), not a label nor the click's own target.
const linkedIdsOf = (click, tasks, about) => {
  const target = String(click.target || '');
  const linked = new Map();
  const add = (ids, viaAbout) => { for (const id of withSubTasks(ids, tasks)) if (!linked.has(id) || !viaAbout) linked.set(id, { viaAbout }); };
  if (TASK_TARGET.test(target)) add([target.toUpperCase()], false);
  else if (DECISION_TARGET.test(target)) {
    add([...tasks.values()].filter((task) => isMarked(task, target)).map((task) => task.id), false);
    add((Array.isArray(about[target]) ? about[target] : []).map((id) => String(id).toUpperCase()), true);
  }
  return linked;
};

// The tasks each card asks about, from details.json's "task" (TASK-n, several, or "none"): { decision-N: [TASK-n] }.
const aboutOfDetails = (details) => {
  const about = {};
  for (const [id, card] of Object.entries(details && typeof details === 'object' ? details : {})) {
    const said = card && typeof card.task === 'string' ? card.task.trim() : '';
    if (said) about[id] = saysNone(said) ? [] : taskRefs(said);
  }
  return about;
};

// clicks: the latest line of each request. Returns [{ request, state, tasks: [{ id, status, mergedAt }] }] for each picked click
//   ended     every task of its work is finished: Done, or merged on main after the click
//   unlinked  no task does its work and it was clicked more than unlinkedAfterMs ago. A task finished before the click (Done, made
//             before it, no merge after it, and last changed before it or named by the card alone: the research behind the card, whose
//             notes the coordinator may still add to) is background, not its work
// A click whose work still runs is left out: nothing to say.
const clickWaits = ({ backlogDir, clicks, statuses = new Map(), mergedAt = new Map(), about = {}, now = Date.now(), unlinkedAfterMs = UNLINKED_AFTER_MS }) => {
  const waits = [];
  let tasks = null;
  for (const click of clicks) {
    if (click.status !== 'picked' || !click.type) continue;
    const { exact, minute } = clickTimes(click);
    if (Number.isNaN(exact)) continue;
    tasks = tasks || allTasks(backlogDir, statuses);
    const facts = [...linkedIdsOf(click, tasks, about)].filter(([id]) => tasks.has(id)).map(([id, { viaAbout }]) => {
      const task = tasks.get(id);
      return { id, status: task.status || '', mergedAt: mergedAfter(mergedAt, id, exact), created: task.created, updated: task.updated, viaAbout };
    });
    const isBackground = (one) => one.status === 'Done' && !one.mergedAt && one.created < minute && (one.viaAbout || !(one.updated >= minute));
    const work = facts.filter((one) => !isBackground(one)).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const shown = work.map(({ id, status, mergedAt: at }) => ({ id, status, mergedAt: at }));
    if (work.length && work.every((one) => one.status === 'Done' || one.mergedAt)) waits.push({ request: click, state: 'ended', tasks: shown });
    else if (!work.length && now - exact > unlinkedAfterMs) waits.push({ request: click, state: 'unlinked', tasks: [] });
  }
  return waits;
};

// Which picked clicks wait on each task: Map TASK-n -> [click], for the batch-end line (lib/work-events.js).
const clicksByTask = ({ backlogDir, clicks, statuses = new Map(), about = {} }) => {
  const byTask = new Map();
  const picked = clicks.filter((click) => click.status === 'picked' && click.type);
  if (!picked.length) return byTask;
  const tasks = allTasks(backlogDir, statuses);
  for (const click of picked) for (const id of linkedIdsOf(click, tasks, about).keys()) byTask.set(id, [...(byTask.get(id) || []), click]);
  return byTask;
};

module.exports = { finishedClicks, clickWaits, clicksByTask, mergeTimesOf, aboutOfDetails, UNLINKED_AFTER_MS };
