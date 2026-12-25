// Whether starting a task now would put a second agent on work another one is doing: the running task it depends or waits on.
// monitor_decision_create asks before it makes a card (card.js), and the launch hook before an executor starts
// (hooks/record-agent.js, overlapRefusal). Followed from the task, through any number of steps: its open
// backlog dependencies (set aside when the coordinator said it waits on nothing), what the coordinator said it waits on, and its
// wait on a task (task-waits.json). Only what is recorded counts: two tasks on the same files with none of these are not seen.
// A state file that cannot be read gives no answer, so nothing is refused on it.
// Ids are compared without their leading zeros: with Backlog's zero_padded_ids, TASK-009 and TASK-9 are one task.
const fs = require('fs');
const path = require('path');
const { idOf, startingLaunches, workingRowOf } = require('./agent-limit');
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
// counts: which working rows are agents at work. isOwn: which of those on the asked task itself make it one that has its agent.
const runningTaskBehind = (asked, { tasks, agents = {}, waits = {}, now = Date.now(), counts = () => true, isOwn = () => true }) => {
  const id = plainId(asked);
  const rows = Object.values(agents || {}).filter((row) => row && typeof row === 'object').map(plainRow);
  const statusOf = (task) => String(tasks.get(task)?.status || '');
  const isOpen = (task) => tasks.has(task) && statusOf(task) !== 'Done';
  const atWork = Object.values(liveView(rows, { isDone: (task) => statusOf(task) === 'Done' }))
    .filter((row) => row && row.status === 'working' && !isJob(row) && counts(row));
  const running = new Set(atWork.flatMap(tasksOf));
  if (!isOpen(id) || atWork.filter(isOwn).flatMap(tasksOf).includes(id)) return null;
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

const readRecord = (config) => ({
  tasks: readTasks(path.join(config.backlogDir, 'tasks')),
  waits: readStateJsonOr(path.join(config.stateDir, WAITS_FILE), {}),
});

const firstBehind = (ids, state) => {
  for (const task of ids) {
    const running = runningTaskBehind(task, state);
    if (running) return { task, running };
  }
  return null;
};

// The first of these tasks that is behind a running one, as { task, running }, or null.
const startOverlap = (config, ids) => (ids.length
  ? firstBehind(ids, { ...readRecord(config), agents: readStateJsonOr(path.join(config.stateDir, 'agents.json'), {}) })
  : null);

// Why this launch must not start, or ''. Only an executor (a build or a fix) is refused: a review, research or plan run passes.
// launch: { role, task, alsoTasks }; agents: agents.json; launches: the launches on record.
// As with the owner's limit, a doubt lets the launch through, so a row with no sign of life blocks nothing. A launch made a moment
// before (two in one answer) counts as at work. A reviewer or researcher on the asked task does not make it one that has its agent.
// Only task ids and an id of one word are printed, never a text of the record.
const overlapRefusal = ({ config, event, launch, agents, launches, now = Date.now() }) => {
  const ids = launch.role === 'executor' ? tasksOf(launch).map(plainId).filter(Boolean) : [];
  if (!ids.length) return '';
  const starting = startingLaunches(launches, agents, event, now)
    .map((one, n) => ({ id: `starting-${n}`, task: one.task, alsoTasks: one.alsoTasks, status: 'working', startedAt: one.at, starting: true }));
  const atWork = new Map([
    ...Object.values(agents).map((row) => workingRowOf(config, row, event.session_id, now)).filter(Boolean),
    ...starting,
  ].map((row) => [row.id, row]));
  const found = firstBehind(ids, {
    ...readRecord(config), now, agents: { ...agents, ...Object.fromEntries(starting.map((row) => [row.id, row])) },
    counts: (row) => atWork.has(row.id),
    isOwn: (row) => !row.starting && (!row.role || row.role === 'executor'),
  });
  if (!found) return '';
  const row = [...atWork.values()].find((one) => !isJob(one) && tasksOf(plainRow(one)).includes(found.running));
  const who = !row || row.starting ? 'an agent that is starting now' : row.agentId ? idOf('agent', row.agentId) : idOf('row', row.id);
  return `AgentDesk: ${found.task} depends or waits on ${found.running}, which ${who} is working on. Do not start a build or fix on ${found.task} now: wait until ${found.running} has no agent at work, then start this one. Only when the owner says in their own words to start it now: first take the link off the record (the task's dependency, or its recorded wait with monitor_task_wait clear), then start it.`;
};

module.exports = { runningTaskBehind, startOverlap, overlapRefusal };
