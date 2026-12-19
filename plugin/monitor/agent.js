// Record what an agent is doing so the monitor can show it.
// Usage: node monitor/agent.js <id> <role> <status> [taskId] [note] [--model fable|opus|sonnet|haiku]
//   (the model can also be a 6th positional argument; omitted = keep the previous one)
//   id:     short name, letters/digits/._- only (e.g. exec-task44) — no spaces
//   role:   planner | executor | reviewer | researcher
//   status: working | done | failed | stopped
//   taskId: TASK-n / DRAFT-n / decision-n, or "" for none
//
// Progress, reported by the agent itself or by the coordinator (the page prefers it to its own estimate):
//   node monitor/agent.js <id> --progress 40 --step "writing the tests"
//   node monitor/agent.js --task TASK-12 --progress 40 --step "..."     the working agent of that task (the newest one)
//   node monitor/agent.js --agent <harness agent id> --progress 40       the id the Agent tool returned
//   node monitor/agent.js --match "words of the row's note" --progress 40   the one working row whose note contains the words
//   --progress is a whole number from 0 to 100 (of the agent's own job, or of the stage it runs for a task); --step is a short
//   line saying what it is doing now. Only these two fields change; role, status, task and note stay as they are.
//   Both flags are also accepted on the full form above. A new run of the same id starts without them.
//
// Expected time of this run, set by the coordinator (the row's clock compares with it instead of past runs; see the README):
//   node monitor/agent.js <id>|--task TASK-n|--agent <agentId>|--match "..." --expect 60
//   --expect is whole minutes from 1 to 360. Also accepted on the full form; a new run of the same id starts without it.
//
// A reviewer's verdict (feeds the scheduler's learning data; only reviewer rows take it):
//   node monitor/agent.js <id>|--task TASK-n|--agent <agentId>|--match "..." --verdict pass|changes
const fs = require('fs');
const path = require('path');

const ROLES = ['planner', 'executor', 'reviewer', 'researcher'];
const STATUSES = ['working', 'done', 'failed', 'stopped'];
const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const ID = /^[\w.-]{1,64}$/;
const TASK_REF = /^(TASK-\d+|DRAFT-\d+|decision-\d+)?$/;
const { loadConfigOrExit } = require('./lib/config');
const FILE = path.join(loadConfigOrExit('agent.js').stateDir, 'agents.json');

const usage = (why) => {
  console.error(`agent.js: ${why}\nusage: agent.js <id> <${ROLES.join('|')}> <${STATUSES.join('|')}> [TASK-n|""] ["note"] [--model ${MODELS.join('|')}] [--progress 0-100] [--step "now doing"] [--expect 1-360] [--verdict pass|changes]\n   or: agent.js <id>|--task TASK-n|--agent <agentId>|--match "note words" [--progress 0-100] [--step "now doing"] [--expect 1-360]`);
  process.exit(1);
};

const argv = process.argv.slice(2);
const MAX_STEP = 80;
// --name value or --name=value, taken out of argv; undefined when the flag is not there.
const flag = (name) => {
  const at = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (at < 0) return undefined;
  const value = argv[at].includes('=') ? argv.splice(at, 1)[0].slice(name.length + 3) : (argv.splice(at, 2)[1] ?? '');
  if (value === '') usage(`--${name} needs a value`);
  return value;
};
const progressText = flag('progress');
const stepText = flag('step');
const byTask = flag('task');
const byAgent = flag('agent');
const byMatch = flag('match');
const verdictText = flag('verdict');
const expectText = flag('expect');
const MAX_EXPECT_MIN = 360;
const expectMin = expectText === undefined ? undefined : Number(expectText);
if (expectMin !== undefined && !(/^\d+$/.test(expectText) && Number.isInteger(expectMin) && expectMin >= 1 && expectMin <= MAX_EXPECT_MIN)) usage(`invalid --expect ${JSON.stringify(expectText)} (whole minutes from 1 to ${MAX_EXPECT_MIN})`);
const VERDICTS = ['pass', 'changes'];
if (verdictText !== undefined && !VERDICTS.includes(verdictText)) usage(`invalid --verdict ${JSON.stringify(verdictText)} (${VERDICTS.join(' or ')})`);
const verdict = verdictText;
const progress = progressText === undefined ? undefined : Number(progressText);
if (progress !== undefined && !(Number.isInteger(progress) && progress >= 0 && progress <= 100)) usage(`invalid --progress ${JSON.stringify(progressText)} (a whole number from 0 to 100)`);
const step = stepText === undefined ? undefined : stepText.replace(/\s+/g, ' ').trim().slice(0, MAX_STEP);
const reported = { ...(progress !== undefined ? { progress } : {}), ...(step !== undefined ? { step } : {}) };
const expected = expectMin !== undefined ? { expectedMs: expectMin * 60000 } : {};
const { updateJson } = require('./lib/safe-write');
// Progress only: one existing row, found by its id or by one of the selectors; nothing else on the row changes.
if ((Object.keys(reported).length || expectMin !== undefined || verdict !== undefined) && argv.length <= 1) {
  if ([argv[0], byTask, byAgent, byMatch].filter((value) => value !== undefined).length !== 1) usage('progress needs exactly one of: <id>, --task, --agent, --match');
  if (byTask !== undefined && !/^TASK-\d+$/i.test(byTask)) usage(`invalid --task ${JSON.stringify(byTask)}`);
  if (!fs.existsSync(FILE)) usage('no agents recorded yet');
  let said = '', failed = '';
  updateJson(FILE, (agents) => {
    // A verdict is recorded after the reviewer finished, so a verdict-only call looks at finished reviewer rows too.
    const verdictOnly = verdict !== undefined && !Object.keys(reported).length && expectMin === undefined;
    const working = Object.values(agents).filter((a) => a && (verdictOnly ? a.role === 'reviewer' : a.status === 'working')).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    const found = argv[0] !== undefined ? [agents[argv[0]]].filter(Boolean)
      : byAgent !== undefined ? Object.values(agents).filter((a) => a && a.agentId === byAgent)
      : byTask !== undefined ? working.filter((a) => String(a.task || '').toUpperCase() === byTask.toUpperCase()).slice(0, 1)
      : working.filter((a) => String(a.note || '').toLowerCase().includes(byMatch.toLowerCase()));
    if (found.length !== 1) { failed = found.length ? `${found.length} working rows match ${JSON.stringify(byMatch)}: ${found.map((a) => a.id).join(', ')}` : 'no agent row matches'; return; }
    // Progress / expected time only go on a running row: touching a finished one would move updatedAt and stretch its recorded duration.
    if (!verdictOnly && found[0].status !== 'working') { failed = `${found[0].id} is ${found[0].status}, not working; nothing changed`; return; }
    const now = new Date().toISOString();
    if (verdict !== undefined && found[0].role !== 'reviewer') { failed = `${found[0].id} is not a reviewer row; --verdict only goes on reviewers`; return; }
    Object.assign(found[0], Object.keys(reported).length ? { ...reported, progressAt: now } : {}, expected, verdict !== undefined ? { verdict } : {}, { updatedAt: now });
    said = `${found[0].id}:${Object.keys(reported).length ? ` progress ${found[0].progress ?? '-'}${found[0].step ? ` (${found[0].step})` : ''}` : ''}${expectMin !== undefined ? ` expected ${expectMin}m` : ''}${verdict !== undefined ? ` verdict ${verdict}` : ''}`;
  });
  if (failed) usage(failed);
  console.log(said);
  process.exit(0);
}
if (byTask !== undefined || byAgent !== undefined || byMatch !== undefined) usage('--task, --agent and --match only go with --progress, --step, --expect or --verdict');
let model = '';
const mi = argv.findIndex((a) => a === '--model' || a.startsWith('--model='));
if (mi >= 0) {
  if (argv[mi].includes('=')) model = argv.splice(mi, 1)[0].slice('--model='.length);
  else { model = argv[mi + 1] || ''; argv.splice(mi, 2); }
  if (!model) usage('--model needs a value');
}
const args = argv;
const [id, role, status, task = '', note = '', model6 = ''] = args;
if (model6) model = model6;
model = model.toLowerCase();
if (args.length > 6) usage('too many arguments — quote the note');
if (!id || !ID.test(id)) usage(`invalid id ${JSON.stringify(id || '')} (no spaces)`);
if (!ROLES.includes(role)) usage(`invalid role ${JSON.stringify(role || '')}`);
if (!STATUSES.includes(status)) usage(`invalid status ${JSON.stringify(status || '')}`);
if (model && !MODELS.includes(model)) usage(`invalid model ${JSON.stringify(model)}`);
if (!TASK_REF.test(task)) usage(`invalid taskId ${JSON.stringify(task)}`);

fs.mkdirSync(path.dirname(FILE), { recursive: true });

let line = '';
updateJson(FILE, (agents) => {
  const now = new Date().toISOString();
  const prev = agents[id] || { startedAt: now };
  // The same id starting again after it finished (done/failed/stopped) is a new run: its clock starts now.
  const restarted = status === 'working' && prev.status && prev.status !== 'working';
  // endedAt: when the run finished (first done/failed/stopped after working); a later note edit keeps it, a new run clears it.
  const { endedAt: prevEnded, ...kept } = prev;
  // a new run starts with no reported progress
  const { progress: _progress, step: _step, progressAt: _progressAt, verdict: _verdict, expectedMs: _expectedMs, lastActivity: _lastActivity, inTool: _inTool, stallNoticeFor: _stallNoticeFor, ...fresh } = kept;
  const rest = restarted ? fresh : kept;
  const ended = status === 'working' ? {} : { endedAt: prev.status === 'working' || !prevEnded ? now : prevEnded };
  agents[id] = { ...rest, ...(restarted ? { startedAt: now } : {}), id, role, status, task: task || prev.task || '', note: note || prev.note || '', ...(model ? { model } : {}), ...(Object.keys(reported).length ? { ...reported, progressAt: now } : {}), ...expected, ...(verdict !== undefined && role === 'reviewer' ? { verdict } : {}), ...ended, updatedAt: now };
  line = `${id}: ${role} ${status} ${agents[id].task}`;
});
console.log(line);
