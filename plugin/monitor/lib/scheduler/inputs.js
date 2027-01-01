// Builds the scheduler's snapshot from the monitor's state: every open task nobody is on, with its next step and what holds it, plus
// the running work and the machine. Pure: the service passes in what it read. ready.js turns the snapshot into the list.
const { priorityOf, areasOf, hasLabel, LABEL, PRIORITIES, shortModel } = require('./rules');
const { stageFromRuns, stageRuns, saidWaitOf } = require('../task-stage');
const { waitContext, startHold } = require('../remaining');
const { taskIn } = require('../task-id');

const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;
// Minutes, used until the records give a median (for the expected finish, lib/eta.js).
const DEFAULT_MINUTES = {
  'build|haiku': 1.5, 'build|sonnet': 2.8, 'build|opus': 14.7, 'build|fable': 7.9,
  'review|sonnet': 2.5, 'review|opus': 3.3, 'review|fable': 3.3, 'review|haiku': 1.5,
  gateFast: 1, gateFull: 9.6, deploy: 3, merge: 0.5,
};
// Backlog.md writes "2026-11-20 10:00", in UTC and without saying so; every other record is a full ISO time.
const BARE_DATE_TIME = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)$/;
const ms = (value) => { const text = String(value || '').trim(); const bare = BARE_DATE_TIME.exec(text); return Date.parse(bare ? `${bare[1]}T${bare[2]}Z` : text) || 0; };
const idOf = (task) => String((task && task.id) || '').toUpperCase();
// A task's dependencies as a list: a one-value front-matter line is a string.
const depsOf = (t) => (Array.isArray(t && t.dependencies) ? t.dependencies : String((t && t.dependencies) || '').split(',')).map((d) => String(d).trim().toUpperCase()).filter(Boolean);
// The open tasks its backlog dependencies still wait for. The coordinator's "waits on nothing" (lib/waiting-on.js) sets them aside.
// byId: Map id → task; said: what the coordinator said on the task.
const openDepsOf = (task, byId, said) => (said === 'none' ? [] : depsOf(task).filter((d) => d !== idOf(task) && byId.has(d) && byId.get(d).status !== 'Done'));
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- durations (minutes) from the records: medians once there are 3 samples ----
// has: { gate, deploy } (stagesOf); a stage the project does not have gets no minutes, so the expected finish leaves it out.
const durationsOf = ({ timing, gateRuns, has = { gate: true, deploy: true } }) => {
  const out = { ...DEFAULT_MINUTES };
  const round1 = (minutes) => Math.round(minutes * 10) / 10;
  for (const [key, v] of Object.entries((timing && timing.stage) || {})) {
    const [role, model] = key.split('|');
    if (!model || !v || !(v.n >= 3) || !(v.ms > 0)) continue;
    const kind = role === 'reviewer' ? 'review' : role === 'executor' ? 'build' : '';
    if (kind) out[`${kind}|${shortModel(model) || model}`] = round1(v.ms / 60000);
  }
  for (const [lane, key] of [['fast', 'gateFast'], ['full', 'gateFull']]) {
    const seconds = ((gateRuns && gateRuns[lane]) || []).slice(-20).map((r) => Number(r.seconds)).filter((s) => s > 0);
    if (seconds.length >= 3) out[key] = round1(median(seconds) / 60);
  }
  if (!has.gate) { delete out.gateFast; delete out.gateFull; }
  if (!has.deploy) delete out.deploy;
  return out;
};

const hasGateRecord = ({ gatesRunning, checks, gateRuns }) => gatesRunning.length > 0 || Object.keys(checks).length > 0 || Object.values(gateRuns || {}).some((runs) => Array.isArray(runs) && runs.length > 0);

// Which of these stages the project has: set up in monitor.json (gate, deploy: the config's blocks), or on record.
const stagesOf = ({ gate, deploy, gatesRunning = [], checks = {}, gateRuns, deploys = [] }) => ({
  gate: Boolean((gate && (gate.hasOwnLanes || (gate.jobCommands || []).length)) || hasGateRecord({ gatesRunning, checks, gateRuns })),
  deploy: Boolean((deploy && (deploy.defined || deploy.backupPattern)) || deploys.length),
});

// ---- the step a task waits on ----
// A gate says nothing about work that changed since, nor against a review that began after it and asked for changes that are still owed,
// with a new commit or without. moved: whether the task's branch holds commits the gated commit lacks (service.js asks git); undefined
// when that is not known, then any build or review that STARTED after the gate did. Not one that ended after it: a builder often runs
// the gate itself and closes its row afterwards.
const isGateStale = (check, runs, moved) => {
  if (moved) return true;
  const began = ms(check.startedAt) || ms(check.finishedAt) - (Number(check.seconds) || 0) * 1000; // the finished record has no start in every version
  const since = stageRuns(runs).filter((run) => ms(run.startedAt) > began);
  if (since.some((run) => run.role === 'reviewer' && run.verdict === 'changes') && stageFromRuns(runs)?.fix) return true;
  return moved === undefined && since.length > 0;
};
// From the pipeline row when there is one (server.js buildPipeline: 0 build, 1 review, 2 task gate, 3 merge, 4 MAIN, 5 deploy);
// else from the task's own records: a passed or failed gate, unless the work changed since (isGateStale), then its latest build or review
// run (lib/task-stage.js).
// A task still To Do whose worktree changed nothing has not been built, whatever ran on it (a run that only prepared the work is
// recorded as an executor too).
const stepOf = (task, row, runs, hasChanges, moved) => {
  if (row) return { step: row.step, state: row.state, since: row.since, local: !!row.local, commit: row.commit || '', gatedCommit: row.gatedCommit || '', rereview: !!row.rereview, fix: !!row.fix };
  const check = task.check && !isGateStale(task.check, runs, moved) ? task.check : null;
  if (check && check.result === 'passed' && task.merged === false) return { step: 3, state: 'wait', since: check.finishedAt };
  if (check && check.result === 'failed') return { step: 2, state: 'fail', since: check.finishedAt };
  const stage = task.status !== 'To Do' || hasChanges ? stageFromRuns(runs) : null;
  if (stage) return { step: stage.step, state: stage.state, since: stage.since, rereview: stage.rereview, fix: stage.fix };
  return { step: 0, state: 'wait', since: '' };
};
const STAGES = ['build', 'review', 'gate', 'merge', 'main', 'deploy'];
const ACTIONS = ['start-build', 'start-review', 'task-gate', 'merge', 'main-gate', 'deploy'];

// What to do next, or '' when there is nothing to start. gates: the project has recorded a gate run. One that never did goes from the
// review to the merge (the item says so), and has no MAIN gate to run or commit to deploy.
const actionOf = ({ step, state, local, fix }, gates) => {
  if (local && step >= 2) return '';
  if (state === 'fail') return step < ACTIONS.length ? 'start-fix' : '';
  if (state !== 'wait') return '';
  if (fix) return 'start-fix'; // a review asked for changes
  if (!gates && step === 2) return 'merge';
  if (!gates && step >= 4) return '';
  return ACTIONS[step] || '';
};

// state: the monitor's /api/state object. extra: { now, checks, gateRuns, changed (Set of task ids whose worktree has changes),
// mergedAt (Map of task id -> when it was merged), moved (Map of task id -> isGateStale's), onCredit, creditResults (Sets of task ids: a run on the owner's Console credit is on it;
// its result waits for a review), hasDeploy (stagesOf's deploy; false: no DEPLOY line) }.
const buildSnapshot = (state, extra = {}) => {
  const now = Number(extra.now) || Date.now();
  const checks = extra.checks || {};
  const changed = extra.changed || new Set();
  const moved = extra.moved || new Map();
  const mergedAt = extra.mergedAt || new Map();
  const creditResults = extra.creditResults || new Set();
  const tasks = (state.tasks || []).filter((t) => TASK_ID.test(idOf(t)));
  const byId = new Map(tasks.map((t) => [idOf(t), t]));
  // a result of Console credit that was taken or dropped shows as finished for a while (lib/credit-rows.js); its task may be free again
  const rows = new Map(((state.pipeline && state.pipeline.rows) || []).filter((r) => !(r.credit && r.state === 'done')).map((r) => [r.id, r]));
  const workers = [...(state.workers || []), ...(state.archivedWorkers || [])].filter((w) => w && !w.fromWorktree);
  const machine = state.machine || {};
  const gatesRunning = [...new Set((machine.gateIds || []).map(String))];
  const gatesWaiting = (machine.gateWaitIds || []).map(String); // those of them that only wait for their turn: they hold all the same
  const gates = hasGateRecord({ gatesRunning, checks, gateRuns: extra.gateRuns });

  // Running work: every live recorded agent (side jobs too: they are heavy or not like any other).
  const running = (state.workers || []).filter((w) => w && w.active && !w.fromWorktree).map((w) => {
    const task = taskIn(byId, String(w.taskId || '').toUpperCase());
    const also = (w.alsoTasks || []).map((id) => taskIn(byId, String(id).toUpperCase())).filter(Boolean); // task-12 and TASK-012 are TASK-12
    return { item: task ? idOf(task) : w.name, ...(also.length ? { also: also.map(idOf) } : {}), model: shortModel(w.model), areas: [...new Set([...areasOf(task), ...also.flatMap(areasOf)])] };
  });
  const busy = new Set([...running.flatMap((r) => [r.item, ...(r.also || [])]), ...gatesRunning, ...(extra.onCredit || [])]);

  const dependents = new Map();
  for (const t of tasks) if (t.status !== 'Done') for (const dep of depsOf(t)) if (dep !== idOf(t)) dependents.set(dep, (dependents.get(dep) || 0) + 1);

  // Why a task must not start is the rule of «Remaining» (lib/remaining.js), and what the coordinator said a task waits on is read
  // by one rule too (lib/task-stage.js).
  const runsOf = new Map();
  // each run filed under its task's id as the task list spells it, however the row wrote it
  const runKey = (id) => idOf(taskIn(byId, String(id || '').toUpperCase())) || String(id || '').toUpperCase();
  for (const w of workers) for (const id of [w.taskId, ...(w.alsoTasks || [])].map(runKey)) runsOf.set(id, [...(runsOf.get(id) || []), w]);
  const saidByTask = new Map([...runsOf].map(([id, runs]) => [id, saidWaitOf(runs)]));
  const holds = waitContext({ tasks, decisions: state.decisions, userActions: state.userActions, saidByTask, waits: (card) => !card.deferred && !card.ownerSettled && !card.withCoordinator });

  const onOwner = new Set(Object.entries(state.taskWaits || {}).filter(([, wait]) => wait.on === 'owner').map(([id]) => id.toUpperCase()));

  const items = [];
  const mainCovers = [];
  const deployCovers = [];
  let mainFix = '';
  let deployCommit = '';
  let gatedCommit = ''; // newer than the MAIN record for the rows that carry it (server.js buildPipeline)
  for (const task of tasks) {
    const id = idOf(task);
    const row = rows.get(id);
    if (task.status === 'Done' || task.mergedUnclosed || busy.has(id) || (row && ['run', 'done'].includes(row.state))) continue;
    const runs = runsOf.get(id) || [];
    const where = stepOf(task, row, runs, changed.has(id), moved.get(id));
    // the work is there and nobody has looked at it: the review is next, however the run ended
    const isCreditResult = creditResults.has(id) && where.step <= 1;
    const action = isCreditResult ? 'start-review' : actionOf(where, gates);
    // a result the owner never got: offered to nobody to start again (the page's chip, TASK-712)
    if (!action || (action === 'start-build' && task.resultUndelivered)) continue;
    const deps = depsOf(task).filter((d) => byId.has(d));
    const openDeps = openDepsOf(task, byId, saidByTask.get(id));
    // Ready since: its last step ended, it was merged, or (not started yet) it was last written or its last dependency was finished.
    const written = ms(task.updated_date) || ms(task.created_date);
    const freed = Math.max(written, ...deps.filter((d) => byId.get(d).status === 'Done').map((d) => ms(byId.get(d).updated_date)));
    const readyAt = ms(where.since) || (where.step >= 4 && ms(mergedAt.get(id))) || freed || now;
    const item = {
      id, title: String(task.title || ''), action, step: where.step, priority: priorityOf(task), dependents: dependents.get(id) || 0, areas: areasOf(task),
      readyAt, movedAt: Math.max(readyAt, ...runs.map((w) => ms(w.lastActivity))), openDeps,
    };
    if (hasLabel(task, LABEL.hold)) item.held = true;
    if (action === 'start-review' && where.rereview) item.rereview = true;
    if (action === 'merge' && where.step === 2) item.noGate = true;
    if (action === 'start-fix') {
      item.failedStage = where.fix ? 'review' : STAGES[where.step];
      item.step = STAGES.indexOf(item.failedStage);
    }
    if (action === 'main-gate') { mainCovers.push(item); continue; }
    if (action === 'deploy') {
      if (extra.hasDeploy === false) continue; // the project has no deploy (stagesOf): a merged task has nothing left to start
      deployCovers.push(item); deployCommit = deployCommit || where.commit; gatedCommit = gatedCommit || where.gatedCommit || '';
      continue;
    }

    // What holds it back. Only work that is already merged goes on whatever its dependencies say; a mockup holds the build only. A row the
    // server marked as waiting on another open task (the hourglass) is held at every step listed for the task itself; the MAIN gate and
    // the deploy, taken out above, are never held by it.
    const merged = where.step >= 4;
    const hold = startHold(task, holds);
    const waitsOn = row && TASK_ID.test(String(row.waitingOn || '')) ? row.waitingOn : '';
    // a result from the credit of a labelled task is not for review yet: it gets the holds of any other task
    if (onOwner.has(id) && !merged) item.blocked = { code: 'owner' }; // recorded with monitor_task_wait (TASK-633)
    else if (isCreditResult && !hasLabel(task, LABEL.needsDecision)) item.blocked = { code: 'credit' };
    else if (hold && !(merged && (hold.on || hold.code === 'status')) && !(hold.code === 'mockup' && action !== 'start-build')) item.blocked = hold;
    else if (waitsOn) item.blocked = { code: 'deps', on: [waitsOn] };
    // the label holds until it is taken off; the owner's start click frees only the build it asked about
    else if (hasLabel(task, LABEL.needsDecision) && !(action === 'start-build' && task.ownerSettled)) item.blocked = { code: 'owner' };
    // One failed MAIN gate marks every task its commit covers: one fix is listed, the others wait for it.
    if (item.failedStage === 'main' && !item.blocked) {
      if (mainFix) item.blocked = { code: 'deps', on: [mainFix] };
      else mainFix = id;
    }
    items.push(item);
  }

  // The MAIN gate and the deploy are one row each, for all the merged tasks they cover.
  const shared = (id, action, step, covers) => ({
    id, title: '', action, step, covers: covers.map((c) => c.id), priority: PRIORITIES.find((p) => covers.some((c) => c.priority === p)), dependents: 0, areas: [], openDeps: [],
    readyAt: Math.min(...covers.map((c) => c.readyAt)), movedAt: Math.max(...covers.map((c) => c.movedAt)),
  });
  if (mainCovers.length) items.push(shared('MAIN', 'main-gate', 4, mainCovers));
  if (deployCovers.length) {
    const passed = checks.MAIN && checks.MAIN.result === 'passed' ? String(checks.MAIN.commit || '').slice(0, 8) : '';
    items.push({ ...shared('DEPLOY', 'deploy', 5, deployCovers), commit: gatedCommit || passed || deployCommit, ...(deployCovers.some((c) => c.held) ? { held: true } : {}) });
  }

  const one = machine.one === null ? null : Number(machine.one) || 0; // null: not known (Windows)
  return { now, load: { one, cores: Number(machine.cores) || 0, ...(machine.level ? { level: machine.level } : {}) }, gatesRunning, gatesWaiting, running, items };
};

module.exports = { buildSnapshot, durationsOf, stagesOf, openDepsOf, depsOf, DEFAULT_MINUTES };
