// Record what an agent is doing so the monitor can show it.
// Usage: node monitor/agent.js <id> <role> <status> [taskId] [note] [--model fable|opus|sonnet|haiku]
//   (the model can also be a 6th positional argument; omitted = keep the previous one)
//   id:     short name, letters/digits/._- only (e.g. exec-task44) — no spaces
//   role:   planner | executor | reviewer | researcher
//   status: working | done | failed | stopped
//   taskId: TASK-n / DRAFT-n / decision-n; "" keeps the task the row has (none on a new row), none takes its task off
//
// Progress, reported by the agent itself or by the coordinator (the page prefers it to its own estimate):
//   node monitor/agent.js <id> --progress 40 --step "writing the tests"
//   node monitor/agent.js --task TASK-12 --progress 40 --step "..."     the one working agent of that task (a background job row of the task is skipped).
//   With several, the one whose first task it is wins over those that have it as a further task; when that does not leave exactly
//   one, nothing is written, the rows and their keys are listed, and the exit code is 2.
//   node monitor/agent.js --agent <harness agent id> --progress 40       the id the Agent tool returned
//   node monitor/agent.js --match "words of the row's note" --progress 40   the one working row whose note contains the words
//   node monitor/agent.js --row r-1a2b3c4d --progress 40   the row key the plugin gave the agent ("AgentDesk row key: ..." at the end
//   of its prompt, or told at its start in auto mode: lib/row-key.js). It names one agent's row and wins over --task / --agent / --match given with it (they are used only when no row has that key),
//   so two agents on one task never report into each other's row.
//   Not so for --verdict: a key that no row has is refused, so a mistyped one cannot put the verdict on another review.
//   --progress is a whole number from 0 to 100 (of the agent's own job, or of the stage it runs for a task); --step is a short
//   line saying what it is doing now. Only these two fields change; role, status, task and note stay as they are.
//   Both flags are also accepted on the full form above. A new run of the same id starts without them.
//
// Expected time of this run, set by the coordinator (the row's clock compares with it instead of past runs; see the README):
//   node monitor/agent.js <id>|--task TASK-n|--agent <agentId>|--match "..." --expect 60
//   --expect is whole minutes from 1 to 360. Also accepted on the full form; a new run of the same id starts without it.
//
// The task this run's task waits on, said by the coordinator once the agent's own work is finished (the row shows an hourglass and
// «waiting on TASK-n» instead of the pause icon, until that task is Done):
//   node monitor/agent.js <id>|--task TASK-n|--agent <agentId>|--match "..." --waiting-on TASK-m
//   --waiting-on none: the task waits on nothing, not even on its backlog dependencies (the row shows its own step again).
//   Unlike --progress it also goes on a finished row (the usual case), and leaves updatedAt as it is (waitingAt records when it was
//   said); with --task it takes the task's newest agent row, finished or not. The page reads it from the task's newest row only, so
//   setting it on an older row is refused. Also accepted on the full form; a new run of the same id starts without it.
//
// Another task for an agent that is already working (it was given one by a message): its row keeps one line and stands for both tasks.
//   node monitor/agent.js <id>|--row <key>|--task TASK-n|--agent <agentId>|--match "..." --add-task TASK-m
//
// A reviewer's verdict (only reviewer rows take it; `changes` sends the task back to the build step, as a fix, lib/task-stage.js):
//   node monitor/agent.js <id>|--row <key>|--task TASK-n|--agent <agentId>|--match "..." --verdict pass|changes
//   --task takes the review of the latest round: the newest reviewer row, with those that still ran when it started. Of these, the
//   one that has no verdict yet. When that does not leave exactly one, nothing is written, the rows are listed, and the exit code is 2.
const fs = require('fs');
const path = require('path');

const ROLES = ['planner', 'executor', 'reviewer', 'researcher'];
const STATUSES = ['working', 'done', 'failed', 'stopped'];
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const ID = /^[\w.-]{1,64}$/;
const TASK_REF = /^(TASK-\d+(?:\.\d+)*|DRAFT-\d+|decision-\d+)?$/;
const { loadConfigOrExit } = require('./lib/config');
const { isJob } = require('./lib/job-host');
const { redact } = require('./lib/redact');
const { inQuotes, named } = require('./lib/plain-name');
const { cliCommand } = require('./lib/cli-command');
const { alsoTasksOf, tasksOf, worksOn } = require('./lib/agent-tasks');
const { agentKeyOf } = require('./lib/row-key');
const { sameTask, storedIdOf } = require('./lib/task-id');
const config = loadConfigOrExit('agent');
const FILE = path.join(config.stateDir, 'agents.json');
// a task id as the project stores it; anything else as it is
const stored = (ref) => (/^TASK-\d+(?:\.\d+)*$/i.test(ref || '') ? storedIdOf(config.backlogDir, ref) : ref);

// 2: wrong arguments; 1: they are fine, and the rows do not allow it
const usage = (why, code = 2) => {
  console.error(`agent: ${why}\nusage: ${cliCommand('agent')} <id> <${ROLES.join('|')}> <${STATUSES.join('|')}> [TASK-n|""|none] ["note"] [--model ${MODELS.join('|')}] [--progress 0-100] [--step "now doing"] [--expect 1-360] [--waiting-on TASK-n|none] [--verdict pass|changes]\n   or: ${cliCommand('agent')} <id>|--row <rowKey>|--task TASK-n|--agent <agentId>|--match "note words" [--progress 0-100] [--step "now doing"] [--expect 1-360] [--waiting-on TASK-n|none] [--add-task TASK-n]`);
  process.exit(code);
};

// When a row started, local and short, so that a stale row is seen; '' when the file says nothing usable.
const startOf = (iso) => {
  const at = new Date(Date.parse(iso || ''));
  const two = (n) => String(n).padStart(2, '0');
  return Number.isNaN(at.getTime()) ? '' : `  started ${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};
// A row's id, its status and its step as a line names them: they are read from the same file.
const rowName = (row) => named(row.id);
// Several rows fit the words of the call: each with what --row takes for it, so the caller can repeat the call for its own row. agents.json
// can come with a cloned repository: a task is printed only when it is a task id, everything else on one line in quotes.
const severalRows = (rows, said, kind, how = '--row (monitor_progress: row) and the key of your own row') => `${rows.length} ${kind}rows match ${said}; nothing was written. Repeat the call with ${how}:\n${rows.map((row) => {
  const key = [row.rowKey, row.id].find((value) => ID.test(value || ''));
  const name = key ? `--row ${key}` : row.id ? `(no key) ${inQuotes(row.id, 64)}` : '(no key)';
  const tasks = tasksOf(row).filter((task) => /^TASK-\d+(?:\.\d+)*$/.test(task));
  return `  ${name}  ${tasks.join(', ') || '-'}  ${inQuotes(row.note || '', 80)}${startOf(row.startedAt)}`;
}).join('\n')}`;

const MAX_STEP = 80;
// --name value or --name=value, read in one pass from left to right, so that a value is never taken for another flag. After a lone --
// everything is positional: the MCP server puts the model's own words there.
const FLAGS = ['progress', 'step', 'task', 'agent', 'match', 'row', 'verdict', 'add-task', 'expect', 'waiting-on', 'model'];
const argv = [];
const given = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--') { argv.push(...process.argv.slice(i + 1)); break; }
  const found = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(arg);
  if (found && FLAGS.includes(found[1]) && !given.has(found[1])) given.set(found[1], found[2] ?? process.argv[++i] ?? '');
  else argv.push(arg);
}
const flag = (name) => {
  const value = given.get(name);
  if (value === '') usage(`--${name} needs a value`);
  return value;
};
// names every object has already: a row under one would be lost, or would be something else's
const RESERVED = ['__proto__', 'constructor', 'prototype'];
if (RESERVED.includes(argv[0])) usage(`invalid id ${JSON.stringify(argv[0])}`);
const progressText = flag('progress');
const stepText = flag('step');
const byTask = stored(flag('task'));
const byAgent = flag('agent');
const byMatch = flag('match');
const byRow = flag('row');
if (byRow !== undefined && !ID.test(byRow)) usage(`invalid --row ${JSON.stringify(byRow)}`);
const verdictText = flag('verdict');
const addTask = stored(flag('add-task')?.trim().toUpperCase());
if (addTask !== undefined && !/^TASK-\d+(?:\.\d+)*$/.test(addTask)) usage(`invalid --add-task ${JSON.stringify(addTask)} (TASK-n)`);
// On a row with no task of its own (none, or its parent's: sideOf) the added one becomes its task.
const withTask = (row) => {
  if (addTask === undefined) return row;
  if (!row.task || row.sideOf) { const { sideOf: _sideOf, alsoTasks: _alsoTasks, ...own } = row; return { ...own, task: addTask }; }
  const alsoTasks = alsoTasksOf({ task: row.task, alsoTasks: [...alsoTasksOf(row), addTask] });
  return alsoTasks.length ? { ...row, alsoTasks } : row;
};
const expectText = flag('expect');
const MAX_EXPECT_MIN = 360;
const expectMin = expectText === undefined ? undefined : Number(expectText);
if (expectMin !== undefined && !(/^\d+$/.test(expectText) && Number.isInteger(expectMin) && expectMin >= 1 && expectMin <= MAX_EXPECT_MIN)) usage(`invalid --expect ${JSON.stringify(expectText)} (whole minutes from 1 to ${MAX_EXPECT_MIN})`);
const waitingText = flag('waiting-on');
// 'TASK-9' (any case) → 'TASK-9'; 'none' → 'none' (kept on the row: it also hides the backlog dependencies); undefined when absent.
const waitingOn = waitingText === undefined ? undefined : /^none$/i.test(waitingText.trim()) ? 'none' : /^TASK-\d+(?:\.\d+)*$/i.test(waitingText.trim()) ? stored(waitingText.trim()) : null;
if (waitingOn === null) usage(`invalid --waiting-on ${JSON.stringify(waitingText)} (TASK-n, or none)`);
const withWaiting = (row) => (waitingOn === undefined ? row : { ...row, waitingOn, waitingAt: new Date().toISOString() });
const waitingSaid = () => (waitingOn === 'none' ? 'not waiting' : `waiting on ${waitingOn}`);
const waitsOnSelf = (task) => waitingOn !== undefined && waitingOn !== 'none' && sameTask(waitingOn, task);
// The page reads the wait from the task's newest row only (server.js: by startedAt, deploy and job rows left out): a value on any
// other row, or on a row with no TASK-n, would be accepted and never shown. row: the row as it will be written; '' when it may take the wait.
const waitRefusal = (agents, row) => {
  if (waitingOn === undefined) return '';
  const task = String(row.task || '').toUpperCase();
  if (!/^TASK-\d+(?:\.\d+)*$/.test(task)) return `${rowName(row)} has no TASK-n: --waiting-on goes on a task's row`;
  const newest = Object.values({ ...agents, [row.id]: row }).filter((a) => a && !isJob(a) && !a.sideOf && sameTask(a.task, task)).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
  return newest && newest.id !== row.id ? `${rowName(row)} is not the newest row of ${task} (${rowName(newest)} is): say the wait alone, --task ${task} --waiting-on ${waitingOn}` : '';
};
const VERDICTS = ['pass', 'changes'];
if (verdictText !== undefined && !VERDICTS.includes(verdictText)) usage(`invalid --verdict ${JSON.stringify(verdictText)} (${VERDICTS.join(' or ')})`);
const verdict = verdictText;
const progress = progressText === undefined ? undefined : Number(progressText);
if (progress !== undefined && !(Number.isInteger(progress) && progress >= 0 && progress <= 100)) usage(`invalid --progress ${JSON.stringify(progressText)} (a whole number from 0 to 100)`);
// (0.2.42) the note and the step are shown on the page and kept in agents.json: a token pasted into them is masked first
const step = stepText === undefined ? undefined : redact(stepText.replace(/\s+/g, ' ').trim(), { prose: true }).slice(0, MAX_STEP);
const reported = { ...(progress !== undefined ? { progress } : {}), ...(step !== undefined ? { step } : {}) };
const expected = expectMin !== undefined ? { expectedMs: expectMin * 60000 } : {};
const { updateJson } = require('./lib/safe-write');
require('./lib/state-file').endOnRefusal('agent');
// The reviews a verdict by task can be for, from the task's reviewer rows, newest first: the newest one and each one that still ran
// when it started (they reviewed side by side; one that had ended before is of an earlier round). Of these, those still waiting for a
// verdict; with none waiting, all of them. A resumed reviewer waits again: the verdict on its row is from before (no verdictAt since).
const hasVerdict = (row) => Boolean(row.verdict) && !(row.resumedAt && String(row.verdictAt || '') < row.resumedAt);
const reviewsInRound = ([newest, ...older]) => {
  if (!newest) return [];
  const round = [newest, ...older.filter((a) => a.status === 'working' || String(a.endedAt || '') > String(newest.startedAt))];
  const waiting = round.filter((a) => !hasVerdict(a));
  return waiting.length ? waiting : round;
};
// The rows --task means. Never a background job's row (a gate or deploy the hooks recorded under the task, 0.2.42), and a subagent
// of a subagent (sideOf: the task is its parent's) only when no other row has the task. A verdict alone goes to the review of the
// latest round, a wait alone (both: afterRun) to the newest row. A report goes to the one whose first task it is, else to the only one; several are returned as they are.
const rowsOfTask = (rows, task, afterRun, isVerdict) => {
  const of = rows.filter((a) => !isJob(a) && worksOn(a, task));
  const own = of.filter((a) => !a.sideOf);
  const agents = own.length ? own : of;
  if (isVerdict) return reviewsInRound(agents);
  if (afterRun) return agents.slice(0, 1);
  const first = agents.filter((a) => sameTask(a.task, task));
  return first.length === 1 ? first : agents;
};
// Progress only: one existing row, found by its id or by one of the selectors; nothing else on the row changes.
if ((Object.keys(reported).length || expectMin !== undefined || verdict !== undefined || waitingOn !== undefined || addTask !== undefined) && argv.length <= 1) {
  const others = [argv[0], byTask, byAgent, byMatch].filter((value) => value !== undefined).length;
  if (byRow === undefined ? others !== 1 : argv[0] !== undefined) usage('progress needs exactly one of: <id>, --row, --task, --agent, --match (--row may come with --task, --agent or --match, and wins)');
  if (byTask !== undefined && !/^TASK-\d+(?:\.\d+)*$/i.test(byTask)) usage(`invalid --task ${JSON.stringify(byTask)}`);
  if (!fs.existsSync(FILE)) usage('no agents recorded yet', 1);
  let said = '', failed = '', ambiguousTask = '';
  updateJson(FILE, (agents) => {
    // A verdict is recorded after the reviewer finished, and a task waits on another one after its agent finished: a call with only
    // these two looks at finished rows too (reviewer rows for a verdict; never a deploy record).
    const afterRun = !Object.keys(reported).length && expectMin === undefined && addTask === undefined;
    const verdictOnly = afterRun && verdict !== undefined;
    const waitingOnly = afterRun && verdict === undefined && waitingOn !== undefined;
    const working = Object.values(agents).filter((a) => a && (verdictOnly ? a.role === 'reviewer' : waitingOnly ? !/^deploy-/.test(a.id || '') : a.status === 'working')).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    const keyed = byRow !== undefined ? Object.values(agents).filter((a) => a && (a.rowKey === byRow || (a.agentId && agentKeyOf(a.agentId) === byRow) || (!a.rowKey && a.id === byRow))) : [];
    if (verdict !== undefined && byRow !== undefined && !keyed.length) { failed = `no agent row has the key ${named(byRow)}; a verdict goes only on the row that has it, so nothing was written`; return; }
    const found = keyed.length || (byRow !== undefined && !others) ? keyed
      : argv[0] !== undefined ? [agents[argv[0]]].filter(Boolean)
      : byAgent !== undefined ? Object.values(agents).filter((a) => a && a.agentId === byAgent)
      : byTask !== undefined ? rowsOfTask(working, byTask, afterRun, verdictOnly)
      : working.filter((a) => String(a.note || '').toLowerCase().includes(byMatch.toLowerCase()));
    if (found.length > 1 && byTask !== undefined && !keyed.length) {
      ambiguousTask = verdictOnly
        ? severalRows(found, byTask.toUpperCase(), 'reviewer ', '--row (monitor_review_verdict: row) and the key of the row the verdict is for')
        : severalRows(found, byTask.toUpperCase(), 'working ');
      return;
    }
    if (found.length !== 1) { failed = found.length ? severalRows(found, JSON.stringify(byMatch ?? byAgent ?? byRow), afterRun ? '' : 'working ') : 'no agent row matches'; return; }
    if (waitsOnSelf(found[0].task)) { failed = `${rowName(found[0])} is ${waitingOn}: a task does not wait on itself`; return; }
    failed = waitRefusal(agents, found[0]);
    if (failed) return;
    // A waiting-only change keeps updatedAt: it says nothing about the run itself, and must not stretch a finished row's duration.
    if (waitingOnly) { agents[found[0].id] = withWaiting(found[0]); said = `${rowName(found[0])}: ${waitingSaid()}`; return; }
    // Progress / expected time only go on a running row: touching a finished one would move updatedAt and stretch its recorded duration.
    if (!verdictOnly && found[0].status !== 'working') { failed = `${rowName(found[0])} is ${named(found[0].status)}, not working; nothing changed`; return; }
    const now = new Date().toISOString();
    if (verdict !== undefined && found[0].role !== 'reviewer') { failed = `${rowName(found[0])} is not a reviewer row; --verdict only goes on reviewers`; return; }
    Object.assign(found[0], Object.keys(reported).length ? { ...reported, progressAt: now } : {}, expected, verdict !== undefined ? { verdict, verdictAt: now } : {}, found[0].status === 'working' ? { updatedAt: now } : {}); // a verdict on a finished row keeps its end time
    agents[found[0].id] = withTask(withWaiting(found[0]));
    said = `${rowName(found[0])}:${Object.keys(reported).length ? ` progress ${named(found[0].progress ?? '-')}${found[0].step ? ` (${inQuotes(found[0].step)})` : ''}` : ''}${expectMin !== undefined ? ` expected ${expectMin}m` : ''}${verdict !== undefined ? ` verdict ${verdict}` : ''}${waitingOn !== undefined ? ` ${waitingSaid()}` : ''}${addTask !== undefined ? ` works on ${tasksOf(agents[found[0].id]).map((one) => named(one)).join(', ')}` : ''}`;
  });
  // --task alone did not say which row: wrong usage (2). The list is the message, so the usage lines are left out.
  if (ambiguousTask) { console.error(`agent: ${ambiguousTask}`); process.exit(2); }
  if (failed) usage(failed, 1);
  console.log(said);
  process.exit(0);
}
if (byRow !== undefined || byTask !== undefined || byAgent !== undefined || byMatch !== undefined) usage('--row, --task, --agent and --match only go with --progress, --step, --expect, --waiting-on, --add-task or --verdict');
let model = flag('model') ?? '';
const args = argv;
const [id, role, status, givenTask = '', givenNote = '', model6 = ''] = args;
const clearsTask = givenTask === 'none'; // takes the task off a row; "" keeps the one it has
const task = clearsTask ? '' : stored(givenTask); // task-12 is TASK-12, or TASK-012 where the project pads
const note = redact(String(givenNote ?? ''), { prose: true }).slice(0, 4000); // masked before it is cut: half a secret is not recognised
if (model6) model = model6;
model = model.toLowerCase();
if (args.length > 6) usage('too many arguments — quote the note');
if (!id || !ID.test(id)) usage(`invalid id ${JSON.stringify(id || '')} (no spaces)`);
if (!ROLES.includes(role)) usage(`invalid role ${JSON.stringify(role || '')}`);
if (!STATUSES.includes(status)) usage(`invalid status ${JSON.stringify(status || '')}`);
if (model && !MODELS.includes(model)) usage(`invalid model ${JSON.stringify(model)}`);
if (!TASK_REF.test(task)) usage(`invalid taskId ${JSON.stringify(task)}`);

fs.mkdirSync(path.dirname(FILE), { recursive: true });

let line = '', refused = '';
updateJson(FILE, (agents) => {
  const now = new Date().toISOString();
  const prev = agents[id] || { startedAt: now };
  // The same id starting again after it finished (done/failed/stopped) is a new run: its clock starts now.
  const restarted = status === 'working' && prev.status && prev.status !== 'working';
  // endedAt: when the run finished (first done/failed/stopped after working); a later note edit keeps it, a new run clears it.
  const { endedAt: prevEnded, ...all } = prev;
  const { alsoTasks: _alsoTasks, sideOf: _sideOf, ...untasked } = all;
  const kept = clearsTask ? untasked : all;
  // a new run starts with no reported progress
  const { progress: _progress, step: _step, progressAt: _progressAt, verdict: _verdict, expectedMs: _expectedMs, waitingOn: _waitingOn, waitingAt: _waitingAt, lastActivity: _lastActivity, inTool: _inTool, stallNoticeFor: _stallNoticeFor, ...fresh } = kept;
  const rest = restarted ? fresh : kept;
  const ended = status === 'working' ? {} : { endedAt: prev.status === 'working' || !prevEnded ? now : prevEnded };
  const rowTask = clearsTask ? '' : task || prev.task || '';
  if (waitsOnSelf(rowTask)) { refused = `${id} is ${waitingOn}: a task does not wait on itself`; return; }
  const row = withTask(withWaiting({ ...rest, ...(restarted ? { startedAt: now } : {}), id, role, status, task: rowTask, note: note || prev.note || '', ...(model ? { model } : {}), ...(Object.keys(reported).length ? { ...reported, progressAt: now } : {}), ...expected, ...(verdict !== undefined && role === 'reviewer' ? { verdict, verdictAt: now } : {}), ...ended, updatedAt: now }));
  refused = waitRefusal(agents, row);
  if (refused) return;
  agents[id] = row;
  line = `${id}: ${role} ${status} ${agents[id].task ? named(agents[id].task) : ''}${waitingOn !== undefined ? ` ${waitingSaid()}` : ''}`;
});
if (refused) usage(refused, 1);
console.log(line);
