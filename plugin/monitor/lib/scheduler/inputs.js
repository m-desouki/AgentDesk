// Builds the solver's snapshot from the monitor's state: the waiting items with their next step, the running
// work with its files, the load, the gates, and the medians the scores need. Pure: the server passes in what it read.
const { priorityOf, classOf, areasOf, hasLabel, LABEL, shortModel } = require('./rules');
const { DEFAULT_MINUTES } = require('./score');
const { stageFromRuns } = require('../task-stage');

const TASK_ID = /^TASK-\d+$/;
// An open task idle longer than this leaves the proposals, like the pipeline rows (server.js PIPE_IDLE_MS).
const IDLE_MS = 6 * 60 * 60 * 1000;
const RECENT_MS = 5 * 60 * 1000;
const PRIORITY_ORDER = ['high', 'medium', 'low'];
const ms = (iso) => Date.parse(String(iso || '')) || 0;
// A task's dependencies as a list: a one-value front-matter line is a string (0.2.41: it threw and stopped the whole strip).
const depsOf = (t) => (Array.isArray(t && t.dependencies) ? t.dependencies : t && t.dependencies ? [String(t.dependencies)] : []);
const median = (xs) => { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); if (!s.length) return 0; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- file areas ----
// The folder a file counts under: its first two path segments ("src/app/admin/x.tsx" -> "src/app").
const dirOf = (file) => { const parts = String(file).split('/').filter(Boolean); return parts.length > 2 ? parts.slice(0, 2).join('/') : parts.slice(0, -1).join('/') || parts[0] || ''; };
// Areas a set of files touches: configured path prefixes (scheduler.areaPaths) plus the folders learned from earlier merges
// of tasks that carried that area label (sched-areas.json). A folder must have been seen twice before it counts.
const areasFromFiles = (files, { areaPaths = {}, learned = {} } = {}) => {
  const out = new Set();
  for (const file of files || []) {
    for (const [area, prefixes] of Object.entries(areaPaths || {})) if ((prefixes || []).some((p) => String(file).startsWith(p))) out.add(area);
    const dir = dirOf(file);
    for (const [area, dirs] of Object.entries(learned || {})) if (dirs && dirs[dir] >= 2) out.add(area);
  }
  return [...out];
};
// After a merge: count the merged task's folders under each of its area labels.
const learnAreas = (learned, areas, files) => {
  const next = { ...(learned || {}) };
  const dirs = [...new Set((files || []).map(dirOf).filter(Boolean))];
  for (const area of areas || []) {
    next[area] = { ...(next[area] || {}) };
    for (const d of dirs) next[area][d] = (next[area][d] || 0) + 1;
  }
  return next;
};

// ---- durations (minutes) from the records ----
const durationsOf = ({ timing, gateRuns }) => {
  const out = { ...DEFAULT_MINUTES };
  const stage = (timing && timing.stage) || {};
  for (const [key, v] of Object.entries(stage)) {
    const [role, model] = key.split('|');
    if (!model || !v || !(v.n >= 3) || !(v.ms > 0)) continue;
    const kind = role === 'reviewer' ? 'review' : role === 'executor' ? 'build' : '';
    if (kind) out[`${kind}|${shortModel(model) || model}`] = Math.round((v.ms / 60000) * 10) / 10;
  }
  const lane = (name) => ((gateRuns && gateRuns[name]) || []).slice(-20).map((r) => Number(r.seconds)).filter((s) => s > 0);
  const fast = lane('fast'); const full = lane('full');
  if (fast.length >= 3) out.gateFast = Math.round((median(fast) / 60) * 10) / 10;
  if (full.length >= 3) out.gateFull = Math.round((median(full) / 60) * 10) / 10;
  return out;
};

// ---- the step a task waits on ----
// From the pipeline row when there is one (server.js buildPipeline: 0 build, 1 review, 2 task gate, 3 merge, 4 MAIN, 5 deploy);
// else from the task's own records: a passed or failed gate, then its latest build or review run (lib/task-stage.js).
// files: what the task's worktree changed. A task still To Do with no changed file has not been built, whatever ran on it (a run that
// only prepared the work is recorded as an executor too).
const stepOf = (task, row, agentsOfTask, files = []) => {
  if (row) return { step: row.step, state: row.state, since: row.since, local: !!row.local, commit: row.commit || '', rereview: !!row.rereview, fix: !!row.fix };
  const check = task.check;
  if (check && check.result === 'passed' && !task.merged) return { step: 3, state: 'wait', since: check.finishedAt };
  if (check && check.result === 'failed') return { step: 2, state: 'fail', since: check.finishedAt };
  const stage = task.status !== 'To Do' || files.length ? stageFromRuns(agentsOfTask) : null;
  if (stage) return { step: stage.step, state: stage.state, since: stage.since, rereview: stage.rereview, fix: stage.fix };
  return { step: 0, state: 'wait', since: task.updated_date || task.created_date || '' };
};
// (0.2.42) A failed merge, MAIN gate or deploy names its own stage: the fix is for that task, after what broke.
const FAILED_STAGE = ['build', 'review', 'gate', 'merge', 'main', 'deploy'];
const failedStageOf = (step) => FAILED_STAGE[step] || 'gate';

const actionOf = ({ step, state, local, fix }, task) => {
  if (local && step >= 2) return '';
  // (0.2.42) A failed step 3-5 (merge, MAIN gate, deploy) needs a fix too: returning nothing left no item, so the strip hid.
  if (state === 'fail') return step <= 5 ? 'start-fix' : '';
  if (state !== 'wait') return '';
  // a review asked for changes: the build step is a fix
  if (fix) return 'start-fix';
  if (step === 0) return hasLabel(task.labels, LABEL.visual) && !hasLabel(task.labels, LABEL.mockupOk) ? 'start-mockup' : 'start-build';
  return ({ 1: 'start-review', 2: 'task-gate', 3: 'merge', 4: 'main-gate', 5: 'deploy' })[step] || '';
};

const roleAction = (role) => (role === 'reviewer' ? 'start-review' : 'start-build');

// state: the monitor's /api/state object. extra: { checks, gateRuns, filesByTask (Map), areaPaths, learned, now }.
const buildSnapshot = (state, extra = {}) => {
  const now = Number(extra.now) || Date.now();
  const tasks = (state.tasks || []).filter((t) => t && TASK_ID.test(String(t.id || '').toUpperCase()));
  const byId = new Map(tasks.map((t) => [String(t.id).toUpperCase(), t]));
  const rows = new Map(((state.pipeline && state.pipeline.rows) || []).map((r) => [r.id, r]));
  const workers = [...(state.workers || []), ...(state.archivedWorkers || [])].filter((w) => w && !w.fromWorktree);
  const filesByTask = extra.filesByTask instanceof Map ? extra.filesByTask : new Map(Object.entries(extra.filesByTask || {}));
  const areaCtx = { areaPaths: extra.areaPaths || {}, learned: extra.learned || {} };
  const areasFor = (task, files) => [...new Set([...(task ? areasOf(task) : []), ...areasFromFiles(files, areaCtx)])];

  // Running work: every live recorded agent (side jobs too: they hold a heavy slot), with its task's files.
  const running = [];
  const runningTasks = new Set();
  for (const w of (state.workers || []).filter((x) => x && x.active && !x.fromWorktree)) {
    const id = String(w.taskId || '').toUpperCase();
    const task = byId.get(id) || null;
    const files = task ? filesByTask.get(id) || [] : [];
    if (task) runningTasks.add(id);
    running.push({ item: task ? id : w.name, action: roleAction(w.role), model: shortModel(w.model), startedAt: w.startedAt || '', areas: areasFor(task, files), files });
  }
  const gatesRunning = [...new Set(((state.machine && state.machine.gateIds) || []).map(String))];
  for (const g of gatesRunning) if (TASK_ID.test(g)) runningTasks.add(g);

  // What started in the last 5 minutes (not in the load average yet).
  const recentStarts = [];
  for (const r of running) if (now - ms(r.startedAt) < RECENT_MS) recentStarts.push({ at: ms(r.startedAt), kind: 'agent', ...(r.model ? { model: r.model } : {}) });
  for (const c of Object.values(extra.checks || {})) {
    if (!c || c.result !== 'running' || !gatesRunning.includes(c.task)) continue;
    if (now - ms(c.startedAt) < RECENT_MS) recentStarts.push({ at: ms(c.startedAt), kind: c.task === 'MAIN' ? 'gateFull' : 'gateFast' });
  }

  const dependentsOf = new Map();
  for (const t of tasks) {
    if (t.status === 'Done') continue;
    for (const dep of depsOf(t)) { const d = String(dep).toUpperCase(); dependentsOf.set(d, (dependentsOf.get(d) || 0) + 1); }
  }

  const items = [];
  const mainCovers = [];
  let mainFix = '';
  const deployCovers = [];
  let deployCommit = '';
  for (const task of tasks) {
    const id = String(task.id).toUpperCase();
    if (task.status === 'Done' || runningTasks.has(id)) continue;
    const row = rows.get(id);
    if (row && (row.state === 'run' || row.state === 'done')) continue;
    const agentsOfTask = workers.filter((w) => String(w.taskId || '').toUpperCase() === id);
    const files = filesByTask.get(id) || [];
    const where = stepOf(task, row, agentsOfTask, files);
    const action = actionOf(where, task);
    if (!action) continue;
    // Same rule as the pipeline rows (server.js PIPE_IDLE_MS): a task parked for hours with nobody on it, nothing merged and no
    // gate running is not proposed again. Merge, MAIN and deploy steps are never dropped, nor a row waiting on another task (it stays
    // listed as held back, like its hourglass row stays on the page).
    const waitsOn = row && TASK_ID.test(String(row.waitingOn || '')) ? row.waitingOn : '';
    if (!waitsOn && agentsOfTask.length && where.state === 'wait' && !task.merged && !['main-gate', 'deploy', 'merge'].includes(action)) {
      const lastActivity = Math.max(ms(where.since), ...agentsOfTask.map((w) => ms(w.lastActivity)), 0);
      if (lastActivity && now - lastActivity > IDLE_MS) continue;
    }
    const priority = priorityOf(task);
    const cls = classOf(task);
    const base = {
      id, title: String(task.title || ''), action,
      priority: priority.value, prioritySource: priority.source, cls: cls.value, classSource: cls.source,
      ownerWait: hasLabel(task.labels, LABEL.ownerWait), held: hasLabel(task.labels, LABEL.hold),
      areas: areasFor(task, files), files,
      readyAt: ms(where.since) || ms(task.updated_date) || ms(task.created_date) || now,
      dependents: dependentsOf.get(id) || 0,
    };
    if (action === 'start-fix') base.failedStage = where.fix ? 'review' : failedStageOf(where.step);
    if (action === 'start-review' && where.rereview) base.rereview = true;
    // One failed MAIN gate marks every task its commit covers: one fix is proposed, the others are listed as waiting for it (0.2.42).
    if (action === 'start-fix' && base.failedStage === 'main') {
      if (mainFix) base.blocked = { code: 'deps', detail: { waitingFor: [mainFix] } };
      else mainFix = id;
    }
    if (action === 'main-gate') { mainCovers.push(base); continue; }
    if (action === 'deploy') { deployCovers.push(base); deployCommit = deployCommit || where.commit || ''; continue; }
    // Owner waits and dependencies (C8): only work that has not started yet is held back. The coordinator's "waits on nothing" on the
    // task's newest agent row (lib/waiting-on.js) sets the backlog dependencies aside.
    const newestRun = agentsOfTask.filter((w) => w.kind !== 'job').sort((a, b) => ms(b.startedAt) - ms(a.startedAt))[0];
    const waitingFor = newestRun && newestRun.waitsOnNothing ? [] : depsOf(task).map((d) => String(d).toUpperCase()).filter((d) => byId.has(d) && byId.get(d).status !== 'Done');
    if (action === 'start-build' || action === 'start-mockup') {
      if (task.deferred) base.blocked = { code: 'deferred' };
      else if (hasLabel(task.labels, LABEL.needsDecision)) base.blocked = { code: 'owner' };
      else if (waitingFor.length) base.blocked = { code: 'deps', detail: { waitingFor } };
    }
    // Without a pipeline row nobody worked out what the task waits on (the hourglass below), so its open dependencies hold a review or a fix too.
    if (!base.blocked && !row && ['start-review', 'start-fix'].includes(action) && waitingFor.length) base.blocked = { code: 'deps', detail: { waitingFor } };
    // A row the server marked as waiting on another open task (the hourglass) is not proposed at any step either: the
    // coordinator said so, or a backlog dependency holds it before its gate. Same reason as above, so the strip names the task.
    if (!base.blocked && waitsOn) base.blocked = { code: 'deps', detail: { waitingFor: [waitsOn] } };
    items.push(base);
  }
  const strongest = (list) => PRIORITY_ORDER.find((p) => list.some((c) => c.priority === p)) || 'medium';
  if (mainCovers.length) {
    items.push({ id: 'MAIN', title: 'MAIN Gate', action: 'main-gate', covers: mainCovers, priority: strongest(mainCovers), ownerWait: mainCovers.some((c) => c.ownerWait), readyAt: Math.min(...mainCovers.map((c) => c.readyAt)), dependents: 0, areas: [], files: [] });
  }
  if (deployCovers.length) {
    const main = (extra.checks || {}).MAIN;
    const commit = main && main.result === 'passed' ? String(main.commit || '').slice(0, 8) : '';
    items.push({ id: 'DEPLOY', title: 'Deploy', action: 'deploy', commit: commit || deployCommit, covers: deployCovers, held: deployCovers.some((c) => c.held), priority: strongest(deployCovers), ownerWait: deployCovers.some((c) => c.ownerWait), readyAt: Math.min(...deployCovers.map((c) => c.readyAt)), dependents: 0, areas: [], files: [] });
  }

  const spent = {};
  for (const m of (state.usage && state.usage.models) || []) {
    const short = shortModel(m.model);
    if (short) spent[short] = (spent[short] || 0) + (Number(m.week && m.week.costUsd) || 0);
  }
  const machine = state.machine || {};
  return {
    now,
    load: { one: Number(machine.one) || 0, five: Number(machine.five) || 0, fifteen: Number(machine.fifteen) || 0, cores: Number(machine.cores) || 0 },
    recentStarts,
    gatesRunning,
    running,
    items,
    durations: durationsOf({ timing: state.timing, gateRuns: extra.gateRuns }),
    spent,
  };
};

module.exports = { buildSnapshot, durationsOf, dirOf, areasFromFiles, learnAreas, stepOf, actionOf };
