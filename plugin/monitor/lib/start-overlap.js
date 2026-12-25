// Whether starting a task now would put a second agent on work another one is doing: the running task it depends or waits on.
// monitor_decision_create asks before it makes a card (card.js). Followed from the task, through any number of steps: its open
// backlog dependencies (set aside when the coordinator said it waits on nothing), what the coordinator said it waits on, and its
// wait on a task (task-waits.json). Only what is recorded counts: two tasks on the same files with none of these are not seen.
// A state file that cannot be read gives no answer, so nothing is refused on it.
// Ids are compared without their leading zeros: with Backlog's zero_padded_ids, TASK-009 and TASK-9 are one task.
const fs = require('fs');
const path = require('path');
const { liveView, tasksOf } = require('./agent-tasks');
const { timeOf } = require('./backlog-time');
const { parseFrontmatter } = require('./frontmatter');
const { isJob } = require('./job-host');
const { readFolderFile } = require('./project-file');
const { readStateJsonOr } = require('./state-file');
const { taskIdOfFile } = require('./task-bases');
const { saidWaitOf } = require('./task-stage');
const { FILE: WAITS_FILE, waitsIn, splitWaits } = require('./task-waits');
const { taskRefs, taskRefOf, saysNone } = require('./waiting-on');

const plainId = (ref) => taskRefs(taskRefOf(ref))[0] || '';
const plainRow = (row) => ({ ...row, task: plainId(row.task) || row.task, alsoTasks: (Array.isArray(row.alsoTasks) ? row.alsoTasks : []).map(plainId) });
const plainWaits = (waits) => Object.fromEntries(Object.entries(waits).map(([id, wait]) => [plainId(id), { ...wait, target: plainId(wait.target) || null }]));

// tasks: Map TASK id -> { status, dependencies } of the main checkout; agents: agents.json; waits: task-waits.json.
// The id of the running task, or null: also for a task that is unknown, Done, or has an agent of its own.
const runningTaskBehind = (asked, { tasks, agents = {}, waits = {}, now = Date.now() }) => {
  const id = plainId(asked);
  const rows = Object.values(agents || {}).filter((row) => row && typeof row === 'object').map(plainRow);
  const statusOf = (task) => String(tasks.get(task)?.status || '');
  const isOpen = (task) => tasks.has(task) && statusOf(task) !== 'Done';
  const atWork = Object.values(liveView(rows, { isDone: (task) => statusOf(task) === 'Done' }))
    .filter((row) => row && row.status === 'working' && !isJob(row));
  const running = new Set(atWork.flatMap(tasksOf));
  if (!isOpen(id) || running.has(id)) return null;
  // a background job is no agent on its task, so it does not end a wait (the page reads it the same way)
  const agentRows = rows.filter((row) => !isJob(row));
  const { live } = splitWaits(plainWaits(waitsIn(waits)), { now, agents: agentRows, statusOf, ownStatusOf: statusOf, tags: null });
  const waitsOn = (task) => {
    const said = saidWaitOf(rows.filter((row) => tasksOf(row).includes(task)));
    const dependencies = saysNone(said) ? [] : [].concat(tasks.get(task).dependencies || []).map(plainId);
    return [live[task]?.target, plainId(said), ...dependencies].filter((other) => other && isOpen(other));
  };
  const seen = new Set([id]);
  const queue = [id];
  for (const task of queue) {
    for (const other of waitsOn(task)) {
      if (running.has(other)) return other;
      if (!seen.has(other)) { seen.add(other); queue.push(other); }
    }
  }
  return null;
};

// The tasks of the main checkout; of two files of one task the one written last counts.
const readTasks = (tasksDir) => {
  let names = [];
  try { names = fs.readdirSync(tasksDir).filter((name) => name.endsWith('.md')); } catch { /* no backlog */ }
  const stampOf = (task) => timeOf(task.updated_date) || timeOf(task.created_date) || 0;
  const tasks = new Map();
  for (const name of names) {
    const [id] = taskRefs(taskIdOfFile(name));
    if (!id) continue;
    let task;
    try { task = parseFrontmatter(readFolderFile(tasksDir, name) || ''); } catch { continue; }
    if (!tasks.has(id) || stampOf(task) > stampOf(tasks.get(id))) tasks.set(id, task);
  }
  return tasks;
};

// The first of these tasks that is behind a running one, as { task, running }, or null.
const startOverlap = (config, ids) => {
  if (!ids.length) return null;
  const state = {
    tasks: readTasks(path.join(config.backlogDir, 'tasks')),
    agents: readStateJsonOr(path.join(config.stateDir, 'agents.json'), {}),
    waits: readStateJsonOr(path.join(config.stateDir, WAITS_FILE), {}),
  };
  for (const task of ids) {
    const running = runningTaskBehind(task, state);
    if (running) return { task, running };
  }
  return null;
};

module.exports = { runningTaskBehind, startOverlap };
