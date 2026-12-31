// The "diagnostics" text of a problem report: what a maintainer needs to see why the page showed what it showed, in numbers and
// fixed words, plus the last error messages. The report window puts it in the GitHub link unless the owner turns its switch off, and
// shows it under "Read the full text" first; `cli/agentdesk.js diagnostics` prints it. Nothing sends it without the owner's click.
//
// It is meant for a public page, so it is built from what is known to be harmless and not cleaned afterwards: ids are TASK-n only,
// numbers are numbers, and every state, role, model and code goes through a fixed list; anything else prints `other`. Titles, notes,
// agent names, branches, gate ids, paths and URLs are never read into it. Only error messages are free text: cleaned twice
// (lib/problem-report.js, lib/strict-clean.js). A new line here must keep to this.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readProblems, aboutThisInstall, HOOK_SOURCES, HOOK_EVENTS } = require('./problem-report');
const { SERVER_LOG } = require('./server-errors');
const { strictClean, namesPattern } = require('./strict-clean');
const { readClaudeCode } = require('./claude-code');
const { taskRefOf } = require('./waiting-on');
const { isJob } = require('./job-host');
const { tasksOf } = require('./agent-tasks');
const { readStateJsonOr, readStateTextOr } = require('./state-file');
const { latestRequests } = require('./open-requests');

const MAX_TASKS = 15;
const MAX_NEEDS = 6;
const MAX_AGENTS = 3;
const FUTURE_SLACK_MS = 5 * 60 * 1000;

const TASK_STATUS = { 'To Do': 'todo', 'In Progress': 'doing', Done: 'done' };
const AGENT_STATUS = ['working', 'done', 'failed', 'stopped'];
const GIT_TROUBLE = ['missing', 'owner', 'failed'];
const PAGE_STATUS = [...AGENT_STATUS, 'silent'];
const ROLES = ['planner', 'executor', 'reviewer', 'researcher', 'deploy'];
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const GATE_RESULTS = ['passed', 'failed', 'running', 'stopped'];
const STEPS = ['build', 'review', 'gate', 'merge', 'main-gate', 'deploy', 'live-check'];
const STEPS_LOCAL = ['build', 'review', 'done']; // a task with no branch: nothing to gate, merge or deploy
const ROW_STATES = ['run', 'wait', 'fail', 'done'];
const REMAINING_GROUPS = ['owner', 'review', 'notStarted', 'waiting', 'stalled', 'deferred'];
// The scheduler's own words: the actions of lib/scheduler/inputs.js, the hold codes of lib/remaining.js startHold and lib/scheduler/ready.js.
const ACTIONS = ['start-build', 'start-fix', 'start-review', 'task-gate', 'merge', 'main-gate', 'deploy'];
const HOLDS = ['owner', 'answered', 'deferred', 'deps', 'cycle', 'mockup', 'status', 'held', 'main', 'noGatePassed', 'area', 'credit'];
const HOOKS = HOOK_SOURCES;
const EVENTS = HOOK_EVENTS;
const ENTRYPOINTS = { 'claude-desktop': 'desktop app', cli: 'terminal', 'claude-vscode': 'IDE extension' };

const HEADING = 'AgentDesk diagnostics (numbers and states, and cleaned error messages; ages in m, h, d)';
const PAGE_LINE = 'Page: not included here'; // the report window puts its own line in place of this one, and of the next
const PAGE_ERRORS_LINE = 'Page errors: not included here';

const oneOf = (value, list) => (list.includes(value) ? value : 'other');
const wordOf = (value, words) => (typeof value === 'string' && Object.hasOwn(words, value) ? words[value] : 'other');
const count = (value) => (Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '?');
const listOf = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
const yesNo = (value) => (value ? 'yes' : 'no');
const taskNumber = (id) => Number(id.slice('TASK-'.length));

const span = (ms) => {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 120) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};
const ageOf = (iso, now) => {
  const age = now - Date.parse(typeof iso === 'string' ? iso : '');
  return age >= -FUTURE_SLACK_MS ? span(age) : '?';
};

// ---- agents ----
const modelOf = (model) => (!model ? 'none' : MODELS.find((name) => String(model).toLowerCase().includes(name)) || 'other');
const endOf = (agent) => agent.endedAt || agent.updatedAt;
const timeOf = (agent) => Date.parse(agent.startedAt || agent.updatedAt || '') || 0;
const agentWord = (agent, { now, shownStatus }) => {
  const status = oneOf(agent.status, AGENT_STATUS);
  const shown = shownStatus.get(agent.id);
  const parts = [isJob(agent) ? 'job' : oneOf(agent.role, ROLES), modelOf(agent.model),
    shown && shown !== status ? `${status}(page:${shown})` : status, ageOf(status === 'working' ? agent.startedAt : endOf(agent), now)];
  return [...parts, ...(agent.recordedBy || isJob(agent) ? [] : ['by-hand'])].join('/');
};
// The last three, the oldest of them first; how many there are when that is more.
const agentWords = (agents, context) => {
  if (!agents.length) return 'none';
  const last = [...agents].sort((a, b) => timeOf(a) - timeOf(b)).slice(-MAX_AGENTS);
  return `${agents.length > MAX_AGENTS ? `(${agents.length}) ` : ''}${last.map((agent) => agentWord(agent, context)).join(' ')}`;
};

// ---- tasks ----
// The scheduler's next step for a task: the only place that reads the scheduler's answer (GET /api/schedule). 'unknown' when there is
// no answer, 'off' when the project turned it off. The MAIN gate and the deploy are one line each, for the tasks it `covers`.
const nextStepOf = (plan, id) => {
  if (!plan || ![plan.ready, plan.idle, plan.waiting].every(Array.isArray)) return 'unknown';
  if (plan.status === 'off') return 'off';
  const isIt = (line) => line && (taskRefOf(line.item) === id || (Array.isArray(line.covers) && line.covers.some((covered) => taskRefOf(covered) === id)));
  const ready = plan.ready.find(isIt);
  if (ready) return oneOf(ready.action, ACTIONS);
  const idle = plan.idle.find(isIt);
  if (idle) return `${oneOf(idle.action, ACTIONS)}(idle)`;
  const waiting = plan.waiting.find(isIt);
  return waiting ? `${oneOf(waiting.action, ACTIONS)}(held:${oneOf(waiting.hold?.code, HOLDS)})` : 'none';
};

const rowPlace = (row) => {
  const state = oneOf(row.state, ROW_STATES);
  if (state === 'done') return 'live:done/done';
  const step = (row.local ? STEPS_LOCAL : STEPS)[row.step] || 'other';
  const waitsOn = taskRefOf(row.waitingOn);
  return `live:${step}/${state}${state === 'wait' && waitsOn ? `(on ${waitsOn})` : row.stopped ? '(stopped)' : ''}`;
};

// Where the page shows each task: TASK-n -> 'live:<step>/<state>', 'live:agent' or 'remaining:<group>'. In the page's order.
const placesOf = (state) => {
  const places = new Map();
  const put = (id, place) => { const task = taskRefOf(id); if (task && !places.has(task)) places.set(task, place); };
  for (const row of listOf(state.pipeline?.rows)) put(row.id, rowPlace(row));
  for (const worker of listOf(state.workers)) if (worker.active && !worker.fromWorktree) for (const id of [worker.taskId, ...(worker.alsoTasks || [])]) put(id, 'live:agent');
  for (const row of listOf(state.remaining?.rows)) put(row.id, `remaining:${oneOf(row.group, REMAINING_GROUPS)}`);
  return places;
};

const needsOf = (task, tasksById) => {
  const named = Array.isArray(task.dependencies) ? task.dependencies : String(task.dependencies || '').split(',');
  const ids = [...new Set(named.map(taskRefOf).filter(Boolean))];
  const words = ids.slice(0, MAX_NEEDS).map((id) => `${id}:${tasksById.has(id) ? wordOf(tasksById.get(id).status, TASK_STATUS) : 'missing'}`);
  return words.length ? `${words.join(',')}${ids.length > MAX_NEEDS ? `,+${ids.length - MAX_NEEDS}` : ''}` : 'none';
};

const taskLine = (id, { tasksById, places, plan, agentsByTask, ...context }) => {
  const task = tasksById.get(id);
  const gate = task.check && typeof task.check === 'object' ? oneOf(task.check.result, GATE_RESULTS) : 'none';
  const merged = task.merged || task.mergedOnMain || ['pending', 'deployed'].includes(task.deployState);
  return [`${id} ${wordOf(task.status, TASK_STATUS)}`, `needs ${needsOf(task, tasksById)}`, `page ${places.get(id) || 'none'}`, `next ${nextStepOf(plan, id)}`,
    `branch ${yesNo(task.branch)}, gate ${gate}, merged ${yesNo(merged)}`, `agents ${agentWords(agentsByTask.get(id) || [], context)}`].join(' | ');
};

const totals = (items, words) => {
  const seen = new Map(words.map((word) => [word, 0]));
  for (const item of items) seen.set(item, (seen.get(item) || 0) + 1);
  return [...seen].map(([word, n]) => `${word} ${n}`).join(', '); // `other` shows only when there is one
};

const boardLines = ({ state, agents, plan, now }) => {
  const tasks = listOf(state.tasks);
  const tasksById = new Map(tasks.filter((task) => taskRefOf(task.id)).map((task) => [taskRefOf(task.id), task]));
  const rows = listOf(agents && typeof agents === 'object' ? Object.values(agents) : []);
  const workers = [...listOf(state.workers), ...listOf(state.archivedWorkers)];
  const agentsByTask = new Map();
  for (const agent of rows) for (const id of tasksOf(agent).length ? tasksOf(agent).map(taskRefOf) : ['']) agentsByTask.set(id, [...(agentsByTask.get(id) || []), agent]);
  const context = { now, tasksById, plan, agentsByTask, places: placesOf(state), shownStatus: new Map(workers.map((worker) => [worker.name, oneOf(worker.status, PAGE_STATUS)])) };
  const isOpen = (id) => tasksById.get(id).status !== 'Done';
  const known = [...new Set([...context.places.keys(), ...tasksById.keys()])].filter((id) => tasksById.has(id));
  const relevant = [...known.filter(isOpen), ...known.filter((id) => !isOpen(id) && context.places.has(id))]; // the finished ones give way first
  const listed = relevant.slice(0, MAX_TASKS).sort((a, b) => taskNumber(a) - taskNumber(b));
  const live = [...context.places.values()].filter((place) => place.startsWith('live:')).length;
  const working = listOf(state.workers).filter((worker) => worker.active).length;
  const silent = listOf(state.workers).filter((worker) => worker.status === 'silent').length;
  const machine = state.machine || {};
  const waitingGates = Array.isArray(machine.gateWaitIds) ? machine.gateWaitIds.length : 0;
  const runningGates = Number.isFinite(machine.gates) ? machine.gates - waitingGates : machine.gates;
  const warningsOf = (...kinds) => listOf(state.stateWarnings).filter((warning) => kinds.includes(warning.kind || 'stateFile'));
  const backlogTrouble = warningsOf('backlogRead', 'backlogElsewhere').length;
  const [gitTrouble] = warningsOf('git');
  return [
    `State: built in ${count(state.computeMs)} ms, unreadable files ${warningsOf('stateFile').length}${backlogTrouble ? `, backlog folders not read in full ${backlogTrouble}` : ''}${gitTrouble ? `, git ${oneOf(gitTrouble.name, GIT_TROUBLE)}` : ''}`,
    `Load: ${count(machine.one)} on ${count(machine.cores)} cores, gates running ${count(runningGates)}${waitingGates ? `, waiting for their turn ${waitingGates}` : ''}`,
    `Tasks: ${totals(tasks.map((task) => wordOf(task.status, TASK_STATUS)), Object.values(TASK_STATUS))}; page: live ${live}, remaining ${listOf(state.remaining?.rows).length}, waiting on owner ${count(state.ownerWaiting?.count)}`,
    `Agents: ${totals(rows.map((agent) => oneOf(agent.status, AGENT_STATUS)), AGENT_STATUS)}; page: ${working} working${silent ? `, ${silent} silent` : ''}`,
    `Agents with no task, last ${MAX_AGENTS}: ${agentWords(agentsByTask.get('') || [], context)}`,
    '',
    `Open tasks and those on the page (${listed.length} of ${relevant.length}):`,
    ...listed.map((id) => taskLine(id, context)),
  ];
};

// ---- errors ----
const errorLines = (heading, problems, { now, pattern, sourceOf }) => {
  if (!problems.length) return [`${heading}: none`];
  return [`${heading}, last ${problems.length}:`, ...problems.map((problem) => {
    const message = strictClean(problem.message, pattern);
    return `- ${ageOf(problem.at, now)} ${sourceOf(problem)}${problem.count > 1 ? ` x${problem.count}` : ''}${message ? `: ${message}` : ''}`;
  })];
};
const hookName = ({ source, event }) => `${oneOf(source, HOOKS)}${event ? ` ${oneOf(event, EVENTS)}` : ''}`;

// The project's name as folders, branches and packages write it: "My App", my-app, my_app, myapp.
const spellings = (name) => { const words = String(name || '').split(/[\s_-]+/).filter(Boolean); return ['-', '_', ' ', ''].map((joint) => words.join(joint)); };
const userName = (identity) => { try { return identity?.user ?? os.userInfo().username; } catch { return ''; } };
// names: what this project calls its branches, agents, tasks ... (taken out of the messages).
const errorsOf = (config, { names = [], now, identity }) => {
  const pattern = namesPattern([...names, userName(identity), ...[config.name, path.basename(config.root)].flatMap(spellings)]);
  const hooks = readProblems(config, { now, identity });
  const server = readProblems(config, { now, identity, log: SERVER_LOG });
  const hasServerLog = fs.existsSync(path.join(config.stateDir, 'logs', SERVER_LOG.file)); // a server run by hand writes to its terminal
  return [
    ...errorLines('Hook errors, 24 h', hooks, { now, pattern, sourceOf: hookName }),
    ...(hasServerLog ? errorLines('Server errors, 24 h', server, { now, pattern, sourceOf: ({ source }) => source }) : ['Server errors, 24 h: no log file']),
  ];
};

// ---- Claude Code: its version and where it runs, as the last session start noted them (lib/claude-code.js) ----
const claudeCodeLine = (stateDir) => {
  const { version, entrypoint } = readClaudeCode(stateDir) || {};
  return /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(version) ? `Claude Code ${version}, ${wordOf(entrypoint, ENTRYPOINTS)}` : 'Claude Code version unknown';
};

// ---- the button watcher: can clicks reach the session (issue 19: a watcher in a Linux command sandbox never could) ----
// Sandbox: whether SANDBOX_RUNTIME is set for the process that builds this text, and for the last watcher (its heartbeat says).
const watcherLine = (stateDir, { now, env = process.env }) => {
  const beat = readStateJsonOr(path.join(stateDir, 'run', 'button-watcher.json'), null);
  const sandboxOf = (value) => (typeof value === 'boolean' ? (value ? 'set' : 'not set') : 'unknown');
  const end = !beat ? '' : beat.blocked ? ', exited BLOCKED' : beat.exitedAt ? ', exited' : '';
  const watcher = beat && typeof beat.at === 'string' ? `heartbeat ${ageOf(beat.at, now)}${end}, its sandbox ${sandboxOf(beat.sandbox)}` : 'no heartbeat';
  const pending = latestRequests(readStateTextOr(path.join(stateDir, 'requests.jsonl'), '')).filter((row) => row.type && row.status === 'pending');
  const oldest = Math.min(...pending.map((row) => Date.parse(row.createdAt || '')).filter(Number.isFinite));
  const clicks = `clicks pending ${pending.length}${Number.isFinite(oldest) ? `, oldest ${span(Math.max(0, now - oldest))}` : ''}`;
  return `Watcher: ${watcher}; ${clicks}; sandbox here ${env.SANDBOX_RUNTIME ? 'set' : 'not set'}`;
};

const headLines = ({ about, uptime, stateDir }) => [HEADING, `AgentDesk ${about.version || '?'}, ${uptime}`, about.system, claudeCodeLine(stateDir), PAGE_LINE];

// state: the server's own state, null while it cannot be built (buildFailure then says since when); agents: agents.json as it is.
const diagnosticsText = ({ config, state, agents, plan = null, names = [], buildFailure = null, uptimeMs, about = aboutThisInstall(), now = Date.now(), identity }) => {
  const failing = buildFailure ? [`State: the build fails now, ${count(buildFailure.count)} times since ${ageOf(buildFailure.since, now)}: ${strictClean(buildFailure.message, namesPattern(names))}`] : [];
  return [
    ...headLines({ about, uptime: `server up ${uptimeMs < 60000 ? '0m' : span(uptimeMs)}`, stateDir: config.stateDir }), '',
    ...errorsOf(config, { names, now, identity }), PAGE_ERRORS_LINE,
    watcherLine(config.stateDir, { now }), '',
    ...failing, ...(state ? boardLines({ state, agents, plan, now }) : ['State: not built']),
  ].join('\n');
};

// The server does not answer. processState: 'running' | 'gone' | 'unknown' | 'elsewhere' (recordState in control.js); portState: a fixed sentence of the caller.
const offlineText = ({ config, processState, portState, names = [], about = aboutThisInstall(), now = Date.now(), identity }) => [
  ...headLines({ about, uptime: 'the server does not answer', stateDir: config.stateDir }), '',
  `Server process: ${oneOf(processState, ['running', 'gone', 'unknown', 'elsewhere'])}; port: ${portState}`, '',
  ...errorsOf(config, { names, now, identity }), PAGE_ERRORS_LINE,
  watcherLine(config.stateDir, { now }),
].join('\n');

module.exports = { diagnosticsText, offlineText, watcherLine, nextStepOf, ACTIONS, HOLDS, claudeCodeLine, PAGE_LINE, PAGE_ERRORS_LINE, MAX_TASKS };
