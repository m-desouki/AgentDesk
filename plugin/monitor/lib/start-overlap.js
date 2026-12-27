// Whether starting a task now would put a second agent on work another one is doing: the running task it depends or waits on.
// monitor_decision_create asks before it makes a card (card.js), and the launch hook before an executor starts
// (hooks/record-agent.js, overlapRefusal). Followed from the task, through any number of steps: its open
// backlog dependencies (set aside when the coordinator said it waits on nothing), what the coordinator said it waits on, and its
// wait on a task (task-waits.json). Only what is recorded counts: two tasks on the same files with none of these are not seen.
// A state file that cannot be read gives no answer, so nothing is refused on it.
// Ids are compared by number (lib/task-id.js) and printed as the project stores them.
const fs = require('fs');
const path = require('path');
const { idOf, startingLaunches, workingRowOf } = require('./agent-limit');
const { liveView, tasksOf } = require('./agent-tasks');
const { timeOf } = require('./backlog-time');
const { cliCommand } = require('./cli-command');
const { parseFrontmatter } = require('./frontmatter');
const { isJob } = require('./job-host');
const { readFolderFile } = require('./project-file');
const { readStateJsonOr } = require('./state-file');
const { taskIdOfFile } = require('./task-bases');
const { keyOf } = require('./task-id');
const { saidWaitOf } = require('./task-stage');
const { FILE: WAITS_FILE, waitsIn, splitWaits } = require('./task-waits');
const { saysNone } = require('./waiting-on');

const plainId = keyOf;
const plainRow = (row) => ({ ...row, task: plainId(row.task) || row.task, alsoTasks: (Array.isArray(row.alsoTasks) ? row.alsoTasks : []).map(plainId) });
const plainWaits = (waits) => Object.fromEntries(Object.entries(waits).map(([id, wait]) => [plainId(id), { ...wait, target: plainId(wait.target) || null }]));

// tasks: Map TASK id -> { status, dependencies } of the main checkout; agents: agents.json; waits: task-waits.json.
// { running, chain, how }, or null: chain is the ids from the asked task to the running one, how the kinds of its first link ('wait',
// 'said', 'dependency'). Null also for a task that is unknown, Done, or has an agent of its own.
// counts: which working rows are agents at work. isOwn: which of those on the asked task itself make it one that has its agent.
const pathBehind = (asked, { tasks, agents = {}, waits = {}, now = Date.now(), counts = () => true, isOwn = () => true }) => {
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
  const linksOf = (task) => {
    const said = saidWaitOf(rows.filter((row) => tasksOf(row).includes(task)));
    const dependencies = saysNone(said) ? [] : [].concat(tasks.get(task).dependencies || []).map(plainId);
    return [['wait', live[task]?.target], ['said', plainId(said)], ...dependencies.map((other) => ['dependency', other])]
      .filter(([, other]) => other && isOpen(other));
  };
  const chains = new Map([[id, [id]]]);
  const queue = [id];
  for (const task of queue) {
    for (const [, other] of linksOf(task)) {
      const chain = [...chains.get(task), other];
      if (running.has(other)) return { running: other, chain, how: linksOf(id).filter(([, next]) => next === chain[1]).map(([kind]) => kind) };
      if (!chains.has(other)) { chains.set(other, chain); queue.push(other); }
    }
  }
  return null;
};
const runningTaskBehind = (asked, state) => pathBehind(asked, state)?.running || null;

// The tasks of the main checkout; of two files of one task the one written last counts.
const readTasks = (tasksDir) => {
  let names = [];
  try { names = fs.readdirSync(tasksDir).filter((name) => name.endsWith('.md')); } catch { /* no backlog */ }
  const stampOf = (task) => timeOf(task.updated_date) || timeOf(task.created_date) || 0;
  const tasks = new Map();
  for (const name of names) {
    const storedId = taskIdOfFile(name);
    const id = keyOf(storedId);
    if (!id) continue;
    let task;
    try { task = parseFrontmatter(readFolderFile(tasksDir, name) || ''); } catch { continue; }
    if (!tasks.has(id) || stampOf(task) > stampOf(tasks.get(id))) tasks.set(id, { ...task, storedId });
  }
  return tasks;
};

const readRecord = (config) => ({
  tasks: readTasks(path.join(config.backlogDir, 'tasks')),
  waits: readStateJsonOr(path.join(config.stateDir, WAITS_FILE), {}),
});

const firstBehind = (ids, state) => {
  for (const task of ids) {
    const behind = pathBehind(task, state);
    if (behind) return { task, ...behind };
  }
  return null;
};

const shownId = (tasks, id) => tasks.get(id)?.storedId || id;

// The first of these tasks that is behind a running one, as { task, running }, or null.
const startOverlap = (config, ids) => {
  if (!ids.length) return null;
  const record = readRecord(config);
  const found = firstBehind(ids, { ...record, agents: readStateJsonOr(path.join(config.stateDir, 'agents.json'), {}) });
  return found && { task: shownId(record.tasks, plainId(found.task)), running: shownId(record.tasks, found.running) };
};

// How the coordinator takes one kind of link from `task` to `next` off the record.
const UNLINK = {
  wait: (task) => `clear its recorded wait (monitor_task_wait with task ${task} and clear)`,
  said: (task) => `record that it waits on nothing (monitor_progress with task ${task} and waitingOn "none", or ${cliCommand(`agent --task ${task} --waiting-on none`)})`,
  dependency: (task, next) => `remove ${next} from the dependencies of ${task} in the backlog`,
};

// Why this launch must not start, or ''. Only an executor (a build or a fix) is refused: a review, research or plan run passes.
// launch: { role, task, alsoTasks }; agents: agents.json; launches: the launches on record, each with its role.
// As with the owner's limit, a doubt lets the launch through, so a row with no sign of life blocks nothing. A launch made a moment
// before (two in one answer) counts as at work. A reviewer or researcher on the asked task does not make it one that has its agent.
// The text names the link of the asked task itself, the one to take off, and the whole chain when there are tasks in between.
// Only task ids and an id of one word are printed, never a text of the record.
const overlapRefusal = ({ config, event, launch, agents, launches, now = Date.now() }) => {
  const ids = launch.role === 'executor' ? tasksOf(launch).map(plainId).filter(Boolean) : [];
  if (!ids.length) return '';
  const starting = startingLaunches(launches, agents, event, now)
    .map((one, n) => ({ id: `starting-${n}`, task: one.task, alsoTasks: one.alsoTasks, role: one.role, status: 'working', startedAt: one.at, starting: true }));
  const atWork = new Map([
    ...Object.values(agents).map((row) => workingRowOf(config, row, event.session_id, now)).filter(Boolean),
    ...starting,
  ].map((row) => [row.id, row]));
  // a row the monitor closed and its trail shows at work again counts, so the rows are read as workingRowOf gives them
  const rows = Object.fromEntries(Object.entries(agents).map(([key, row]) => [key, atWork.get(row?.id) || row]));
  const record = readRecord(config);
  const found = firstBehind(ids, {
    ...record, now, agents: { ...rows, ...Object.fromEntries(starting.map((row) => [row.id, row])) },
    counts: (row) => atWork.has(row.id),
    isOwn: (row) => !row.starting && (!row.role || row.role === 'executor'),
  });
  if (!found) return '';
  const row = [...atWork.values()].find((one) => !isJob(one) && tasksOf(plainRow(one)).includes(found.running));
  const who = !row || row.starting ? 'an agent that is starting now' : row.agentId ? idOf('agent', row.agentId) : idOf('row', row.id);
  const chain = found.chain.map((id) => shownId(record.tasks, id));
  const [task, next] = chain;
  const [asked, running] = [shownId(record.tasks, found.task), chain[chain.length - 1]];
  const through = chain.length > 2 ? ` (through ${chain.join(' -> ')})` : '';
  const unlink = found.how.map((kind) => UNLINK[kind](task, next)).join(', and ');
  return `AgentDesk: ${asked} depends or waits on ${running}${through}, which ${who} is working on. Do not start a build or fix on ${asked} now: wait until ${running} has no agent at work, then start this one. Only when the owner says in their own words to start it now: first take the link of ${task} to ${next} off the record: ${unlink}. Then start it.`;
};

module.exports = { runningTaskBehind, startOverlap, overlapRefusal };
