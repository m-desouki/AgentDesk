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
const { translate } = require('./i18n-safe');
const { parseFrontmatter } = require('./frontmatter');
const { isJob } = require('./job-host');
const { readFolderFile } = require('./project-file');
const { readStateJson, readStateJsonOr } = require('./state-file');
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
const viewOf = ({ tasks, agents = {}, waits = {}, now = Date.now(), counts = () => true, isOwn = () => true }) => {
  const rows = Object.values(agents || {}).filter((row) => row && typeof row === 'object').map(plainRow);
  const statusOf = (task) => String(tasks.get(task)?.status || '');
  const isOpen = (task) => tasks.has(task) && statusOf(task) !== 'Done';
  const atWork = Object.values(liveView(rows, { isDone: (task) => statusOf(task) === 'Done' }))
    .filter((row) => row && row.status === 'working' && !isJob(row) && counts(row));
  const running = new Set(atWork.flatMap(tasksOf));
  const own = new Set(atWork.filter(isOwn).flatMap(tasksOf));
  // a background job is no agent on its task, so it does not end a wait (the page reads it the same way)
  const agentRows = rows.filter((row) => !isJob(row));
  const { live } = splitWaits(plainWaits(waitsIn(waits)), { now, agents: agentRows, statusOf, ownStatusOf: statusOf, tags: null });
  return { tasks, rows, isOpen, running, own, live };
};

const behindIn = ({ tasks, rows, isOpen, running, own, live }, asked) => {
  const id = plainId(asked);
  if (!isOpen(id) || own.has(id)) return null;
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
const pathBehind = (asked, state) => behindIn(viewOf(state), asked);
const runningTaskBehind = (asked, state) => pathBehind(asked, state)?.running || null;

// The frontmatter of each task file, parsed again only when the file changed: the page's state asks on every build, and hundreds of
// files read and parsed each time hold up the server. path -> { stamp, fields }. The stamp is of the file a link leads to, so a link put
// in a file's place is checked by readFolderFile again. A file that cannot be read is not kept.
const parsed = new Map();
const taskFields = (tasksDir, name) => {
  const file = path.join(tasksDir, name);
  const stat = fs.statSync(file);
  const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  if (parsed.get(file)?.stamp !== stamp) parsed.set(file, { stamp, fields: parseFrontmatter(readFolderFile(tasksDir, name) || '') });
  return parsed.get(file).fields;
};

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
    try { task = taskFields(tasksDir, name); } catch { continue; }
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

// The rows of agents.json as the launch hook and the card both read them: atWork, the rows with a sign of an agent at work (workingRowOf,
// lib/agent-limit.js: a row left "working" after its agent died, or quiet for long, is not at work), and rows, every row with those in
// their place (a row the monitor closed and its trail shows at work again counts). starting: launches with no row yet, as rows.
const liveRows = ({ config, agents, session = '', now = Date.now(), starting = [] }) => {
  const atWork = new Map([
    ...Object.values(agents || {}).map((row) => workingRowOf(config, row, session, now)).filter(Boolean),
    ...starting,
  ].map((row) => [row.id, row]));
  const rows = Object.fromEntries(Object.entries(agents || {}).map(([key, row]) => [key, atWork.get(row?.id) || row]));
  return { atWork, rows: { ...rows, ...Object.fromEntries(starting.map((row) => [row.id, row])) } };
};
// Only a builder on the asked task makes it one that has its agent: a review, research or plan run there, or a launch not yet started, does not.
const isOwnBuild = (row) => !row.starting && (!row.role || row.role === 'executor');
// The row at work on the running task, of an agent, never a background job.
const rowOn = (atWork, running) => [...atWork.values()].find((one) => !isJob(one) && tasksOf(plainRow(one)).includes(running));
const isCreditRun = (row) => Boolean(row) && row.credit === true;

// The first of these tasks that is behind a running one, as { task, running, credit }, or null. credit: the run on the running task is
// one on the owner's Console credit. As in the launch hook, only a row with a sign of an agent at work holds (a doubt refuses nothing).
// session: the asking session (a quiet row of its own inside a tool call is given longer).
const startOverlap = (config, ids, { session = '', now = Date.now() } = {}) => {
  const read = ids.length ? overlapState(config, { session, now }) : null;
  if (!read) return null;
  const { record, atWork, state } = read;
  const found = firstBehind(ids, state);
  return found && { task: shownId(record.tasks, plainId(found.task)), running: shownId(record.tasks, found.running), credit: isCreditRun(rowOn(atWork, found.running)) };
};

// What the rule reads, or null when agents.json cannot be read as rows.
const overlapState = (config, { session = '', now }) => {
  const record = readRecord(config);
  const agents = readStateJsonOr(path.join(config.stateDir, 'agents.json'), {});
  if (!agents || typeof agents !== 'object' || Array.isArray(agents)) return null;
  const { atWork, rows } = liveRows({ config, agents, session, now });
  return { record, atWork, state: { ...record, now, agents: rows, counts: (row) => atWork.has(row.id), isOwn: isOwnBuild } };
};

// The same rule for many tasks, the record read once (the page's state): Map of each asked id that is behind a running task -> that task.
const behindEach = (config, ids, { now = Date.now() } = {}) => {
  const read = ids.length ? overlapState(config, { now }) : null;
  if (!read) return new Map();
  const view = viewOf(read.state);
  const found = ids.map((id) => [id, behindIn(view, id)?.running]).filter(([, running]) => running);
  return new Map(found.map(([id, running]) => [id, shownId(read.record.tasks, running)]));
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
  const { atWork, rows } = liveRows({ config, agents, session: event.session_id, now, starting });
  const record = readRecord(config);
  const found = firstBehind(ids, { ...record, now, agents: rows, counts: (row) => atWork.has(row.id), isOwn: isOwnBuild });
  if (!found) return '';
  const row = rowOn(atWork, found.running);
  // a run on Console credit has no agent id and is closed by its own server, never with monitor_agent: it is named as what it is
  const who = !row || row.starting ? 'an agent that is starting now' : isCreditRun(row) ? "a run on the owner's Console credit" : row.agentId ? idOf('agent', row.agentId) : idOf('row', row.id);
  const chain = found.chain.map((id) => shownId(record.tasks, id));
  const [task, next] = chain;
  const [asked, running] = [shownId(record.tasks, found.task), chain[chain.length - 1]];
  const through = chain.length > 2 ? ` (through ${chain.join(' -> ')})` : '';
  const unlink = found.how.map((kind) => UNLINK[kind](task, next)).join(', and ');
  return `AgentDesk: ${asked} depends or waits on ${running}${through}, which ${who} is working on. Do not start a build or fix on ${asked} now: wait until ${running} has no agent at work, then start this one. Only when the owner says in their own words to start it now: first take the link of ${task} to ${next} off the record: ${unlink}. Then start it.`;
};

// ---- a build does not start before the tasks recorded before it are Done ----
// Such a start is refused outright. At the start of a build, every task in the `dependencies:` of its task must be Done, whether
// an agent works on it or not; a task with none starts as usual. Only the first start of the work is held: once a build (an executor
// row, or a run on Console credit) is on record for the task, in agents.json or its archive, a fix, a merge or a gate on it goes on, and a
// review, research or plan run is never held. A dependency in backlog/completed is Done. One in backlog/archive/tasks was put away, not
// done, and one with no file at all cannot be finished: neither holds the start (it would hold it for ever), and both are named in a note.
// As everywhere here, a record that cannot be read holds nothing.

// key -> the id as its file spells it, of the task files in a folder of the backlog
const idsInFolder = (backlogDir, folder) => {
  let names = [];
  try { names = fs.readdirSync(path.join(backlogDir, folder)).filter((name) => name.endsWith('.md')); } catch { /* no such folder */ }
  return new Map(names.map(taskIdOfFile).filter(Boolean).map((storedId) => [keyOf(storedId), storedId]).filter(([id]) => id));
};

const readDependencyRecord = (backlogDir) => ({
  tasks: readTasks(path.join(backlogDir, 'tasks')),
  completed: idsInFolder(backlogDir, 'completed'),
  archived: idsInFolder(backlogDir, path.join('archive', 'tasks')),
});

// { open, archived, missing }: the dependencies of a task that are not Done, as the project spells them. A task that is unknown or Done has none.
const dependenciesOf = (asked, record) => {
  const id = plainId(asked);
  const task = record.tasks.get(id);
  const found = { open: [], archived: [], missing: [] };
  if (!task || String(task.status || '') === 'Done') return found;
  const ids = [...new Set([].concat(task.dependencies || []).map(plainId).filter((other) => other && other !== id))];
  for (const other of ids) {
    const dependency = record.tasks.get(other);
    if (dependency) { if (String(dependency.status || '') !== 'Done') found.open.push(dependency.storedId || other); }
    else if (record.completed.has(other)) continue;
    else if (record.archived.has(other)) found.archived.push(record.archived.get(other));
    else found.missing.push(other);
  }
  return found;
};

const ARCHIVED_AGENTS = /^agents-before-\d{8}\.json$/;
// Whether a build of the task is on record: a row of an executor (a row with no role was one) or of a run on Console credit, in any state.
const builtIn = (agents, id) => Object.values(agents || {}).some((row) => row && typeof row === 'object' && !isJob(row)
  && (row.credit === true || !row.role || row.role === 'executor') && tasksOf(plainRow(row)).includes(id));
const hasBuild = (config, agents, id) => {
  if (builtIn(agents, id)) return true;
  const folder = path.join(config.stateDir, 'archive');
  let names = [];
  try { names = fs.readdirSync(folder).filter((name) => ARCHIVED_AGENTS.test(name)).sort().reverse(); } catch { return false; }
  return names.some((name) => { try { return builtIn(readStateJson(path.join(folder, name)), id); } catch { return false; } });
};

const listOf = (ids) => ids.join(', ');

// { refusal, note }, each '' when there is nothing to say. launch: { role, task, alsoTasks }; agents: agents.json.
// refusal: why this launch must not start (the first of its tasks with an unfinished dependency). note: the dependencies that are
// archived or missing, of tasks that start. Only task ids are printed, never a text of the record. In the project's language.
const dependencyRefusal = ({ config, launch, agents }) => {
  const none = { refusal: '', note: '' };
  const ids = launch.role === 'executor' ? [...new Set(tasksOf(launch).map(plainId).filter(Boolean))] : [];
  if (!ids.length) return none;
  const record = readDependencyRecord(config.backlogDir);
  const notes = [];
  for (const id of ids) {
    const { open, archived, missing } = dependenciesOf(id, record);
    if (!open.length && !archived.length && !missing.length) continue;
    if (hasBuild(config, agents, id)) continue;
    const task = shownId(record.tasks, id);
    const putAway = [
      archived.length ? translate(config.language, 'startDeps.archived', { task, list: listOf(archived) }) : '',
      missing.length ? translate(config.language, 'startDeps.missing', { task, list: listOf(missing) }) : '',
    ].filter(Boolean);
    if (open.length) return { refusal: [translate(config.language, 'startDeps.refused', { task, list: listOf(open) }), ...putAway].join(' '), note: '' };
    notes.push(...putAway);
  }
  return notes.length ? { refusal: '', note: notes.join('\n') } : none;
};

module.exports = { runningTaskBehind, startOverlap, behindEach, overlapRefusal, dependencyRefusal, dependenciesOf, readDependencyRecord, hasBuild, plainId };
