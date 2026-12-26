// The owner's picked "accepted" click on a decision whose resulting tasks are all Done is finished work: the monitor closes it
// (TASK-274), so it does not sit as picked for days. Only on proof, never on likeness of words. A resulting task is one that
//   - was made after the click and names the decision's id in its title, description, labels or references, or
//   - is named by id in the decision's title, "Decision" or "Consequences", and was made or changed after the click.
// There has to be at least one, and every task linked to the decision in either direction (with its sub-tasks) has to be Done.
const fs = require('fs');
const path = require('path');
const { parseFrontmatter, fieldOf } = require('./frontmatter');
const { readFolderFile } = require('./project-file');
const { timeOf } = require('./backlog-time');
const { decisionFile, decisionFacts, isChoiceStatus, isOfEarlierDecision } = require('./decisions');

const MINUTE_MS = 60 * 1000;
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
  for (const [id, status] of statuses) tasks.set(id, { said: '', text: '', created: NaN, updated: NaN, ...tasks.get(id), id, status });
  return tasks;
};

// The ids of the tasks that finished what the click asked for, or [] when that is not proven.
const resultsOf = ({ click, decisionText, tasks }) => {
  const clickedAt = Math.floor(Date.parse(click.createdAt || '') / MINUTE_MS) * MINUTE_MS; // Backlog.md dates are cut to the minute
  if (Number.isNaN(clickedAt)) return [];
  const named = new Set(taskIdsIn([fieldOf(parseFrontmatter(decisionText), 'title'), sectionOf(decisionText, 'Decision'), sectionOf(decisionText, 'Consequences')].join('\n')));
  const all = [...tasks.values()];
  const made = all.filter((task) => task.created >= clickedAt && names(task.said, click.target)).map((task) => task.id);
  const proof = new Set([...made, ...[...named].filter((id) => { const task = tasks.get(id); return task && (task.created >= clickedAt || task.updated >= clickedAt); })]);
  if (!proof.size) return [];
  const linked = new Set([...named, ...all.filter((task) => names(task.said, click.target) || (task.created >= clickedAt && names(task.text, click.target))).map((task) => task.id)]);
  for (const id of tasks.keys()) if ([...linked].some((parent) => id.startsWith(`${parent}.`))) linked.add(id);
  if ([...linked].some((id) => tasks.get(id)?.status !== 'Done')) return [];
  return [...proof].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
};

// clicks: the newest "decide" request of each decision. Returns [{ request, taskIds }] for the ones to close.
const finishedClicks = ({ backlogDir, clicks, statuses }) => {
  const done = [];
  let tasks = null;
  for (const click of clicks) {
    if (click.status !== 'picked' || click.choice !== 'accepted') continue;
    const facts = decisionFacts(backlogDir, click.target);
    if (!facts || !isChoiceStatus(facts.status, 'accepted') || isOfEarlierDecision(click, facts.date)) continue;
    const decisionText = readFolderFile(path.join(backlogDir, 'decisions'), decisionFile(backlogDir, click.target));
    if (decisionText === null) continue;
    tasks = tasks || allTasks(backlogDir, statuses);
    const taskIds = resultsOf({ click, decisionText, tasks });
    if (taskIds.length) done.push({ request: click, taskIds });
  }
  return done;
};

module.exports = { finishedClicks };
