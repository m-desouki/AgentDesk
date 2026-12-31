// The scheduler inside the monitor server: reads the inputs, works out the list "Ready now" (ready.js) and the expected finish
// (lib/eta.js), and answers GET /api/schedule and /api/schedule/next. It never starts, merges or deploys anything.
// It writes one file, ready-log.jsonl (ready-log.js). The sched-* files of older versions are not read; old-files.js
// deletes them a month after their last change.
const fs = require('fs');
const path = require('path');
const { buildSnapshot, durationsOf, stagesOf } = require('./inputs');
const { deployRecords } = require('../today');
const { shownPath } = require('../cli-command');
const { readyList, compactList } = require('./ready');
const { append, listEntry } = require('./ready-log');
const { recordReady } = require('./ready-watch');
const { creditTasks, awaitingReview } = require('./credit-fit');
const { unfinishedTasks } = require('./unfinished');
const { stopText } = require('../credit-stop');
const { computeEta } = require('../eta');
const { movesTask } = require('../task-stage');
const { readStateJsonOr } = require('../state-file');
const { countAgents, workFacts } = require('../work-settings');
const { gateHoldOf, reviewedOf, mergeUnderWay } = require('../auto-gate');
const { tasksOf } = require('../agent-tasks');
const { lastRunsOf } = require('../remaining');

const TASK_BRANCH = /^(?:task\/)?(TASK-\d+(?:\.\d+)*)$/i;
const CURRENT_TTL_MS = 10 * 1000;
const CHANGES_TTL_MS = 60 * 1000;
const REFRESH_MS = 60 * 1000; // with no page open the log still follows the list

// The work on the owner's Console credit, as facts for the coordinator. The words are fixed; the ids and the folder are ours.
const firstOf = (ids) => `${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}`;
const nameOfModel = (model) => (model ? `${model[0].toUpperCase()}${model.slice(1)}` : 'another model');
const resultFacts = ({ id, task, worktree, branch, outcome, status, isCommitted, hasCommits, spentUsd = null, verdict, reviewedBy, findings = 0, notReviewed = '', isFixUnreviewed = false }, reviewsFile) => {
  const cost = Number.isFinite(spentUsd) ? `, our estimate $${spentUsd.toFixed(2)}` : '';
  const said = verdict ? `. A second run (${nameOfModel(reviewedBy)}) looked at ${isFixUnreviewed ? 'the work before the last fix' : 'it'}: ${verdict}${findings ? `, ${findings} ${findings === 1 ? 'finding' : 'findings'} in ${shownPath(reviewsFile)} under ${id}` : ''}. That is an opinion and approves nothing${isFixUnreviewed ? '. The fix after it was not reviewed' : ''}` : notReviewed ? '. No second run reviewed it' : '';
  return `${task}: a run on Console credit ended (${outcome}${status ? ` ${status}` : ''}${cost}); its work waits for your review, ${isCommitted ? 'committed' : hasCommits ? 'partly committed' : 'uncommitted'}, in ${shownPath(worktree)} on branch ${branch}${said}`;
};
const serviceFacts = ({ kind, until, waiting }) => `${kind === 'overloaded' ? 'Claude\'s service is overloaded' : 'the connection to Claude\'s service failed'}, so work on Console credit waits and tries again by itself, next at ${until}${waiting.length ? ` (${firstOf(waiting)}: cut off, no failed ${waiting.length === 1 ? 'task' : 'tasks'})` : ''}. Nothing is spent meanwhile and no new yes is needed: leave it alone, and do not ask the owner`;
const creditFacts = ({ isOn, stop = '', service = null, isHeld = false, atOnce = 0, running, left, next = [], yours = [], share = null, unlabelled = 0, tooDear = [], wrongLabel = [], reviewsFile = '' }) => (isOn || stop || running.length || left.length ? {
  consoleCredit: [
    ...(stop ? [stopText(stop)] : []),
    ...(service ? [serviceFacts(service)] : []),
    ...running.map(({ task, isHeld: isLabelled }) => (isLabelled ? `${task}: its work on Console credit waits because a label holds the task (needs-decision, hold, later or mockup); once the label is off it goes on by itself. Start no agent on it` : `${task}: a run on the owner's Console credit is on it; start no agent on it`)),
    ...(isHeld ? [`credit work is held until results are reviewed: ${left.length} wait for review (${left.map(({ task }) => task).join(', ')}). A result counts until its worktree is removed (or git shows its work in the main branch), so when its commit was taken over, remove the worktree`] : []),
    ...(share ? [`the owner wants ${share.ofTen} of every 10 tasks started on Console credit and the others on the subscription; of the last ${share.started} started, ${share.credit} were on credit. A task that no line here names is yours as usual`] : []),
    ...(next.length ? [`${firstOf(next)}: labelled credit-ok, the monitor starts them on the owner's Console credit by itself${share ? ' when their turn in the share comes' : ''}${atOnce ? `, at most ${atOnce} at once beside your agents` : ''}; leave them to it`] : []),
    ...(yours.length ? [`${firstOf(yours)}: labelled credit-ok, but the subscription's turn in the share: yours to start`] : []),
    ...(unlabelled ? [`${unlabelled} ready ${unlabelled === 1 ? 'task has' : 'tasks have'} no credit-ok label: add it to those that need only reading and editing files, no command and no test`] : []),
    ...(tooDear.length ? [`${firstOf(tooDear)}: what is left of the owner's limit does not cover the model of the label, so it does not start on the credit. Do not put a weaker label on it for that; yours to start if it should not wait`] : []),
    ...(wrongLabel.length ? [`${firstOf(wrongLabel)}: an unknown model label, or two of them, so Sonnet would do it. Give one of credit-haiku, credit-opus, credit-fable, or none for Sonnet`] : []),
    ...left.map((run) => resultFacts(run, reviewsFile)),
  ],
} : {});

// deps: { stateDir, config (the scheduler block), gate and deploy (the config's blocks), mainBranch, project, getState, git, gitRun (dir, args -> { ok, out }), listWorktrees, mainMerges, workSettings, beside (the work on Console credit: { isOn, stop, service, isHeld, atOnce, running, left, next, yours, share, unlabelled, tooDear, wrongLabel, reviewsFile }), writeEnabled, now,
// readyReminder: false turns it off; announceReady(id): writes the feed line «TASK-n is ready», isPlanReached(): the whole plan's usage limit is reached (ready-watch.js) }
const createScheduler = (deps) => {
  const cfg = deps.config;
  const beside = deps.beside || (() => ({ isOn: false, running: [], left: [] }));
  const now = deps.now || (() => Date.now());
  const stateFile = (name) => readStateJsonOr(path.join(deps.stateDir, name), {});
  let cache = { at: 0, value: null, credit: '' };
  const creditNow = () => { const { running, left } = beside(); return JSON.stringify([running, left].map((runs) => runs.map((run) => run.task))); };
  let loggedList = '';
  let timer = null;
  const changesCache = new Map(); // worktree path -> { at, changed }

  const hasChanges = async (worktree) => {
    const cached = changesCache.get(worktree);
    if (cached && now() - cached.at < CHANGES_TTL_MS) return cached.changed;
    const isSome = (out) => out === null || out.trim() !== ''; // null: not known (server.js gitIn), so it may hold work
    const found = await deps.git(worktree, ['merge-base', deps.mainBranch, 'HEAD']);
    const base = (found || '').trim();
    const changed = found === null || (!!base && (isSome(await deps.git(worktree, ['diff', '--name-only', base])) || isSome(await deps.git(worktree, ['ls-files', '--others', '--exclude-standard']))));
    changesCache.set(worktree, { at: now(), changed });
    return changed;
  };
  // The To Do tasks somebody worked on that have no pipeline row: whether their worktree changed anything since it left main,
  // committed or not. Only these need it (inputs.js stepOf), so git runs for few tasks or none.
  const changedTasks = async (state) => {
    const rows = new Set(((state.pipeline && state.pipeline.rows) || []).map((r) => r.id));
    const ran = new Set([...(state.workers || []), ...(state.archivedWorkers || [])].filter(movesTask).map((w) => String(w.taskId || '').toUpperCase()));
    const asked = new Set((state.tasks || []).filter((t) => t.status === 'To Do').map((t) => String(t.id).toUpperCase()).filter((id) => ran.has(id) && !rows.has(id)));
    // an ended run on Console credit leaves a worktree only when it changed something
    const changed = new Set(beside().left.map(({ task }) => task).filter((id) => asked.has(id)));
    if (!asked.size) return changed;
    for (const worktree of await deps.listWorktrees()) {
      const found = String(worktree.branch || '').match(TASK_BRANCH) || path.basename(worktree.path || '').match(TASK_BRANCH);
      const id = found ? found[1].toUpperCase() : '';
      if (asked.has(id) && !changed.has(id) && await hasChanges(worktree.path)) changed.add(id);
    }
    return changed;
  };
  // For the tasks whose gate record decides their step (inputs.js stepOf: no pipeline row): whether the branch moved past the gated
  // commit. A merge's commit holds the branch it merged, so that is no move. Left out when git cannot tell (inputs.js isGateStale).
  const movedSinceGate = async (state) => {
    const rows = new Set(((state.pipeline && state.pipeline.rows) || []).map((r) => r.id));
    const moved = new Map();
    for (const task of state.tasks || []) {
      const id = String(task.id).toUpperCase();
      const commit = String((task.check && task.check.commit) || '');
      if (!deps.gitRun || task.status === 'Done' || rows.has(id) || !/^[0-9a-f]{7,64}$/.test(commit) || !task.branch || task.branch === deps.mainBranch) continue;
      const { ok, out } = await deps.gitRun(deps.project, ['rev-list', '--max-count=1', `${commit}..refs/heads/${task.branch}`, '--']);
      if (ok) moved.set(id, out.trim() !== '');
    }
    return moved;
  };
  const optional = async (read, fallback) => { try { return await read(); } catch (e) { console.error('scheduler: git read failed', e && e.message); return fallback; } };

  const logList = (list, facts) => {
    if (!deps.writeEnabled) return;
    const entry = listEntry(list, facts);
    const signature = JSON.stringify(entry);
    if (signature === loggedList) return;
    try { append(deps.stateDir, { at: list.at, ...entry }); loggedList = signature; } catch (e) { console.error('scheduler: the list was not logged', e && e.message); }
  };

  // Which tasks just became ready (ready-watch.js). Its failure never costs the list.
  const watchReady = (state, list, t, stamp) => {
    if (!deps.writeEnabled) return;
    try {
      recordReady(deps.stateDir, { isOn: deps.readyReminder !== false, state, list, now: t, settings: deps.workSettings(), running: countAgents(state.workers), isPlanReached: Boolean(deps.isPlanReached?.()), monitorStarts: beside().next || [], stamp, announce: deps.announceReady });
    } catch (e) { console.error('ready tasks were not recorded', e && e.message); }
  };

  const snapshotOf = async (state, t, gateRuns) => {
    const merges = await optional(deps.mainMerges, []);
    const mergedAt = new Map(merges.filter((m) => m.backlogId).reverse().map((m) => [m.backlogId, m.date])); // newest first: the last one set wins
    const { running, left } = beside();
    const isOver = (worker) => worker.credit && worker.active && !running.some((run) => run.task === worker.taskId);
    const workers = (state.workers || []).map((worker) => (isOver(worker) ? { ...worker, active: false } : worker)); // the state is read a moment later
    const credit = { onCredit: running.map((run) => run.task), creditResults: awaitingReview(left, [...workers, ...(state.archivedWorkers || [])]) };
    const { deploy: hasDeploy } = stagesOf({ deploy: deps.deploy, deploys: deployRecords(stateFile('deploy.json')) });
    return buildSnapshot({ ...state, workers }, { ...credit, hasDeploy, now: t, checks: stateFile('checks.json'), gateRuns, mergedAt, changed: await optional(() => changedTasks(state), new Set()), moved: await optional(() => movedSinceGate(state), new Map()) });
  };
  const compute = async (stamp) => {
    const state = await deps.getState();
    const t = now();
    const at = new Date(t).toISOString();
    const gateRuns = stateFile('gate-runs.json');
    const has = stagesOf({ gate: deps.gate, deploy: deps.deploy, gatesRunning: (state.machine && state.machine.gateIds) || [], checks: stateFile('checks.json'), gateRuns, deploys: deployRecords(stateFile('deploy.json')) });
    const eta = computeEta({ rows: (state.pipeline && state.pipeline.rows) || [], durations: durationsOf({ timing: state.timing, gateRuns, has }), timing: state.timing, now: t, load: state.machine, highLoad: cfg.loadStart || undefined });
    if (cfg.mode === 'off') return { at, status: 'off', ready: [], idle: [], waiting: [], eta };
    const snapshot = await snapshotOf(state, t, gateRuns);
    const list = { at, ...readyList(snapshot, cfg), eta };
    const listed = new Set(list.ready.map((line) => line.item));
    logList(list, { openDeps: snapshot.items.filter((i) => i.openDeps.length && listed.has(i.id)).map((i) => i.id), gates: snapshot.gatesRunning });
    watchReady(state, list, t, stamp);
    return list;
  };

  // One computation at a time: who asks while one runs gets its list; who asks for a fresh one gets the one made after it, with the
  // others who asked meanwhile.
  let running = null; // { promise, credit }
  let following = null; // { promise, stamp }
  // fresh: git is asked again too. A tick that looked while a builder had only made its worktree kept "changed nothing" for a minute.
  const begin = (credit, stamp, fresh) => {
    if (fresh) changesCache.clear();
    const promise = compute(stamp).then((value) => { cache = { at: now(), value, credit }; return value; }).finally(() => { running = null; });
    running = { promise, credit };
    return promise;
  };
  // stamp: ready-tasks.json is written whatever changed (ready-watch.js)
  const current = ({ fresh = false, stamp = false } = {}) => {
    const credit = creditNow(); // a run that began or ended changes the list at once
    if (!fresh && cache.value && cache.credit === credit && now() - cache.at < CURRENT_TTL_MS) return Promise.resolve(cache.value);
    if (!running) return begin(credit, stamp, fresh);
    if (!fresh && running.credit === credit) return running.promise;
    if (!following) {
      const next = { stamp: false, fresh: false };
      // after a short wait, the one that runs may be newer than this ask: begun by somebody between the two
      next.promise = running.promise.catch(() => {}).then(() => { following = null; return running && !next.stamp ? running.promise : begin(creditNow(), next.stamp, next.fresh); });
      following = next;
    }
    following.stamp = following.stamp || stamp;
    following.fresh = following.fresh || fresh;
    return following.promise;
  };

  // The tasks that may start by themselves on the owner's Console credit (credit-fit.js), also with the list turned off for the page.
  const fitForCredit = async (left) => {
    const state = await deps.getState();
    const { ready, idle } = readyList(await snapshotOf(state, now(), stateFile('gate-runs.json')), cfg);
    const lines = [...ready, ...idle];
    const unfinished = await unfinishedTasks({
      workers: [...(state.workers || []), ...(state.archivedWorkers || [])], records: stateFile('agents.json'), ids: new Set(lines.map((line) => String(line.item).toUpperCase())),
      git: deps.gitRun, root: deps.project, mainBranch: deps.mainBranch,
    });
    return creditTasks({ lines, state, left, unfinished });
  };

  // The coordinator's copy (monitor_status asks for it, through monitor/next.js). Every read is logged: ready-stats counts them.
  const next = async () => {
    const list = await current({ fresh: true });
    if (deps.writeEnabled && cfg.mode !== 'off') {
      // a log that cannot be written (a full disk) never costs the list
      try { append(deps.stateDir, { at: new Date(now()).toISOString(), read: true }); } catch (e) { console.error('scheduler: the read was not logged', e && e.message); }
    }
    // the owner's settings are said with the list turned off too: they are about starting work, not about the list
    const short = compactList(list);
    return { ...short, ...creditFacts(beside()), room: { ...workFacts(deps.workSettings(), countAgents((await deps.getState()).workers)), ...short.room } };
  };

  // The facts the Stop hook needs to see work that waits while nothing runs (hooks/session-guard.js, lib/idle-stop.js): the same list as
  // next(), as fields and not words, with what runs and the owner's settings. Read only: no log line, no change.
  const stopFacts = async () => {
    const list = await current();
    const state = await deps.getState();
    const settings = deps.workSettings();
    const workers = (state.workers || []).filter((worker) => worker && worker.active && !worker.fromWorktree);
    // A line for the gate goes only by the rules the server's own batch gate uses (lib/auto-gate.js): its row waits for no machine, was
    // not stopped on purpose and waits on no task, no hold label, and before a gate every review since the last build said `pass`.
    const rows = new Map(((state.pipeline && state.pipeline.rows) || []).map((row) => [String(row.id).toUpperCase(), row]));
    const tasks = new Map((state.tasks || []).map((task) => [String(task.id).toUpperCase(), task]));
    const agents = Object.values(stateFile('agents.json')).filter((agent) => agent && typeof agent === 'object');
    const gateHeld = [];
    const fit = (line) => {
      if (!['task-gate', 'merge'].includes(line.action)) return true;
      const id = String(line.item).toUpperCase();
      const beforeGate = line.action === 'task-gate' || line.noGate;
      const why = gateHoldOf(rows.get(id), tasks.get(id)) || (beforeGate ? reviewedOf(agents.filter((agent) => tasksOf(agent).includes(id))).why || '' : '');
      if (why) gateHeld.push({ item: line.item, why });
      return !why;
    };
    const lines = (from) => (from || []).filter(fit).map(({ item, action }) => ({ item, action }));
    // A `merge` building or testing in a temporary worktree (lib/merge-guarded.js, merge-batch.js) is a gate too, also one whose tests run
    // remotely and take no local gate lock. A list that could not be read counts as one running.
    let porcelain = null;
    try { porcelain = await deps.git(deps.project, ['worktree', 'list', '--porcelain']); } catch { porcelain = null; }
    const mergeRunning = porcelain === null || mergeUnderWay(porcelain);
    return {
      status: list.status,
      mergeRunning,
      ready: lines(list.ready),
      idle: lines(list.idle), // ready, and nobody moved it for 6 hours
      gateHeld,
      load: list.room ? { level: list.room.load.level, high: list.room.load.high } : null,
      gatesRunning: (state.machine && state.machine.gateIds) || [],
      working: workers.map((worker) => ({ name: worker.name, ...(worker.kind ? { kind: worker.kind } : {}), ...(worker.credit ? { credit: true } : {}) })),
      agents: { running: countAgents(state.workers), limit: settings.parallel ? settings.agents : 1, paused: Boolean(settings.paused), ...(settings.problem ? { problem: settings.problem } : {}) },
      creditStarts: beside().next || [],
      // the tasks whose last run failed or was stopped: not asked for again (lib/idle-stop.js startableOf), as in ready-watch.js
      failed: [...lastRunsOf([...(state.workers || []), ...(state.archivedWorkers || [])].filter((worker) => worker && !worker.fromWorktree).map((worker) => ({ ...worker, task: worker.taskId })))].filter(([, status]) => status === 'failed' || status === 'stopped').map(([id]) => id),
      // lib/places-line.js: the tasks that wait for another of their area, and the credit's places
      waiting: (list.waiting || []).filter((line) => line.hold.code === 'area').map((line) => ({ item: line.item, area: line.hold.area, behind: line.hold.on[0] })),
      ...(beside().isOn ? { credit: { atOnce: beside().atOnce, running: beside().running.length } } : {}),
      waits: state.taskWaits || {},
    };
  };

  const start = () => {
    if (cfg.mode === 'off' || !deps.writeEnabled) return;
    timer = setInterval(() => { current().catch((e) => console.error('scheduler refresh failed', e && e.message)); }, REFRESH_MS);
    timer.unref?.();
  };
  const stop = () => clearInterval(timer);

  return { current, next, stopFacts, creditTasks: fitForCredit, start, stop };
};

module.exports = { createScheduler, creditFacts };
