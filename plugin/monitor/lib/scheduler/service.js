// The scheduler inside the monitor server: reads the inputs, works out the list "Ready now" (ready.js) and the expected finish
// (lib/eta.js), and answers GET /api/schedule and /api/schedule/next. It never starts, merges or deploys anything.
// It writes one file, ready-log.jsonl (ready-log.js). The sched-* files of older versions are not read; old-files.js
// deletes them a month after their last change.
const fs = require('fs');
const path = require('path');
const { buildSnapshot, durationsOf } = require('./inputs');
const { readyList, compactList } = require('./ready');
const { append, listEntry } = require('./ready-log');
const { computeEta } = require('../eta');
const { movesTask } = require('../task-stage');
const { readStateJsonOr } = require('../state-file');
const { countAgents, workFacts } = require('../work-settings');

const TASK_BRANCH = /^(?:task\/)?(TASK-\d+(?:\.\d+)*)$/i;
const CURRENT_TTL_MS = 10 * 1000;
const CHANGES_TTL_MS = 60 * 1000;
const REFRESH_MS = 60 * 1000; // with no page open the log still follows the list

// deps: { stateDir, config (the scheduler block), mainBranch, project, getState, git, listWorktrees, mainMerges, workSettings, writeEnabled, now }
const createScheduler = (deps) => {
  const cfg = deps.config;
  const now = deps.now || (() => Date.now());
  const stateFile = (name) => readStateJsonOr(path.join(deps.stateDir, name), {});
  let cache = { at: 0, value: null };
  let loggedList = '';
  let timer = null;
  const changesCache = new Map(); // worktree path -> { at, changed }

  const hasChanges = async (worktree) => {
    const cached = changesCache.get(worktree);
    if (cached && now() - cached.at < CHANGES_TTL_MS) return cached.changed;
    const base = (await deps.git(worktree, ['merge-base', deps.mainBranch, 'HEAD'])).trim();
    const changed = !!base && !!((await deps.git(worktree, ['diff', '--name-only', base])).trim() || (await deps.git(worktree, ['ls-files', '--others', '--exclude-standard'])).trim());
    changesCache.set(worktree, { at: now(), changed });
    return changed;
  };
  // The To Do tasks somebody worked on that have no pipeline row: whether their worktree changed anything since it left main,
  // committed or not. Only these need it (inputs.js stepOf), so git runs for few tasks or none.
  const changedTasks = async (state) => {
    const rows = new Set(((state.pipeline && state.pipeline.rows) || []).map((r) => r.id));
    const ran = new Set([...(state.workers || []), ...(state.archivedWorkers || [])].filter(movesTask).map((w) => String(w.taskId || '').toUpperCase()));
    const asked = new Set((state.tasks || []).filter((t) => t.status === 'To Do').map((t) => String(t.id).toUpperCase()).filter((id) => ran.has(id) && !rows.has(id)));
    const changed = new Set();
    if (!asked.size) return changed;
    for (const worktree of await deps.listWorktrees()) {
      const found = String(worktree.branch || '').match(TASK_BRANCH) || path.basename(worktree.path || '').match(TASK_BRANCH);
      const id = found ? found[1].toUpperCase() : '';
      if (asked.has(id) && await hasChanges(worktree.path)) changed.add(id);
    }
    return changed;
  };
  const optional = async (read, fallback) => { try { return await read(); } catch (e) { console.error('scheduler: git read failed', e && e.message); return fallback; } };

  const logList = (list, facts) => {
    if (!deps.writeEnabled) return;
    const entry = listEntry(list, facts);
    const signature = JSON.stringify(entry);
    if (signature === loggedList) return;
    try { append(deps.stateDir, { at: list.at, ...entry }); loggedList = signature; } catch (e) { console.error('scheduler: the list was not logged', e && e.message); }
  };

  const compute = async () => {
    const state = await deps.getState();
    const t = now();
    const at = new Date(t).toISOString();
    const gateRuns = stateFile('gate-runs.json');
    const eta = computeEta({ rows: (state.pipeline && state.pipeline.rows) || [], durations: durationsOf({ timing: state.timing, gateRuns }), timing: state.timing, now: t, load: state.machine, highLoad: cfg.loadStart || undefined });
    if (cfg.mode === 'off') return { at, status: 'off', ready: [], idle: [], waiting: [], eta };
    const merges = await optional(deps.mainMerges, []);
    const mergedAt = new Map(merges.filter((m) => m.backlogId).reverse().map((m) => [m.backlogId, m.date])); // newest first: the last one set wins
    const snapshot = buildSnapshot(state, { now: t, checks: stateFile('checks.json'), gateRuns, mergedAt, changed: await optional(() => changedTasks(state), new Set()) });
    const list = { at, ...readyList(snapshot, cfg), eta };
    const listed = new Set(list.ready.map((line) => line.item));
    logList(list, { openDeps: snapshot.items.filter((i) => i.openDeps.length && listed.has(i.id)).map((i) => i.id), gates: snapshot.gatesRunning });
    return list;
  };

  const current = async ({ fresh = false } = {}) => {
    if (!fresh && cache.value && now() - cache.at < CURRENT_TTL_MS) return cache.value;
    const value = await compute();
    cache = { at: now(), value };
    return value;
  };

  // The coordinator's copy (monitor_status asks for it, through monitor/next.js). Every read is logged: ready-stats counts them.
  const next = async () => {
    const list = await current({ fresh: true });
    if (deps.writeEnabled && cfg.mode !== 'off') append(deps.stateDir, { at: new Date(now()).toISOString(), read: true });
    // the owner's settings are said with the list turned off too: they are about starting work, not about the list
    const short = compactList(list);
    return { ...short, room: { ...workFacts(deps.workSettings(), countAgents((await deps.getState()).workers)), ...short.room } };
  };

  const start = () => {
    if (cfg.mode === 'off' || !deps.writeEnabled) return;
    timer = setInterval(() => { current().catch((e) => console.error('scheduler refresh failed', e && e.message)); }, REFRESH_MS);
    timer.unref?.();
  };
  const stop = () => clearInterval(timer);

  return { current, next, start, stop };
};

module.exports = { createScheduler };
