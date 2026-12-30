// Which tasks just became ready (TASK-537): a task whose last open dependency or recorded wait ended, and that the list «Ready now»
// (ready.js) says can start. The server writes one feed line for it; lib/ready-told.js tells the coordinator and gives the page its age.
// It also keeps since when a ready task has had a free agent place, for the reminder about ready work beside idle places.
//
// <state>/ready-tasks.json: { at, paused, free, places, tasks: { "TASK-9": entry } }, rewritten when a pass changes more than `at`, or
// `at` is REWRITE_MS old (the page's state is built again at each write). free: an agent could start
// now (a place, a load not in danger, no pause, the plan's limit not reached); places: how many could.
//   { on: [ids], waited?, waitOn? }        it waits (on: the awaited tasks, [] for a wait on something else), or it is free of them
//                                          but held: the line comes when the hold ends
//   { from, since?, freeSince?, rank?, line?, due?, clock?, quiet? }
//                                          ready since `from`; since: left out while something holds it for a while, so `from` stays the
//                                          one readiness and nothing is said twice; line: it became ready by the end of a wait;
//                                          freeSince: ready beside a free agent place since then;
//                                          quiet: never told (what was ready at the first pass); due: its feed line waits for `free`;
//                                          rank: its place in «Ready now»; clock: `from` moved on by the time the work was paused
// Nothing is announced that was not seen waiting, so a first start, or a restart, says nothing about what was ready before.
// waited: the task's status while a recorded wait held it. A wait that goes with a move to another status than In Progress or Done
// (lib/task-waits.js drops it) did not end: nothing is said of it.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('../safe-write');
const { readStateJsonOr } = require('../state-file');
const { openDepsOf, depsOf } = require('./inputs');
const { waitContext, lastRunsOf } = require('../remaining');
const { labelsOf } = require('./rules');
const { taskRefOf } = require('../waiting-on');
const { saidWaitOf } = require('../task-stage');
const { sameTask } = require('../task-id');
const { tasksOf } = require('../agent-tasks');
const { FILE } = require('../ready-told');

const START_ACTIONS = new Set(['start-build', 'start-fix', 'start-review']);
const HOLD_LABELS = ['needs-decision', 'later', 'hold', 'mockup'];
const STALE_MS = 5 * 60 * 1000; // a longer gap means the server was down: free places are counted anew
const LOCK_WAIT_MS = 100; // the next pass tries again
// under STALE_MS and under the age ready-told.js still tells from, with a pass a minute on top
const REWRITE_MS = 90 * 1000;

const idOf = (task) => String((task && task.id) || '').toUpperCase();
const isHeld = (task, cards) => {
  const labels = labelsOf(task);
  return Boolean(task.deferred) || cards.has(taskRefOf(task.id)) || labels.some((label) => HOLD_LABELS.includes(label)) || (labels.includes('visual') && !labels.includes('mockup-ok'));
};
const startsOf = (lines) => (lines || []).filter((line) => START_ACTIONS.has(line.action)).map((line) => String(line.item).toUpperCase());

// The next record and the ids to announce. state: /api/state; list: ready.js's answer; monitorStarts: tasks the monitor starts by itself
// on the owner's Console credit; hasPlace: an agent could start now.
const passOf = (before, { state, list, now, hasPlace, places, paused, monitorStarts = [] }) => {
  const at = new Date(now).toISOString();
  const tasks = (state.tasks || []).filter((t) => t && taskRefOf(t.id));
  if (!tasks.length) return { record: { ...before, at, paused, free: hasPlace, places }, announced: [] };
  const byId = new Map(tasks.map((t) => [idOf(t), t]));
  const runs = new Map();
  for (const w of [...(state.workers || []), ...(state.archivedWorkers || [])]) {
    if (!w || w.fromWorktree) continue;
    for (const task of tasksOf({ task: w.taskId, alsoTasks: w.alsoTasks })) {
      const id = String(task).toUpperCase();
      runs.set(id, [...(runs.get(id) || []), w]);
    }
  }
  // every open card holds what it names, also one that was set aside or answered
  const { cardsByTask } = waitContext({ tasks, decisions: state.decisions, userActions: state.userActions, waits: () => true });
  // put away: only a Done one has ended; a cancelled one (archived in another status) never does
  const finished = new Set((state.archivedTasks || []).filter((t) => t.status === 'Done').map(idOf));
  const cancelled = new Set((state.archivedTasks || []).filter((t) => t.status !== 'Done').map(idOf));
  const lastRuns = [...lastRunsOf([...runs].flatMap(([task, list]) => list.map((w) => ({ ...w, task, alsoTasks: [] }))))];
  const hasFailed = (id) => lastRuns.some(([key, status]) => (status === 'failed' || status === 'stopped') && sameTask(key, id));
  const isFirst = !before.tasks;
  const waits = Object.entries(state.taskWaits || {});
  const ready = new Set(startsOf(list.ready));
  const startable = new Set([...ready, ...startsOf(list.idle)]);
  for (const id of monitorStarts) startable.delete(String(id).toUpperCase());
  // a task whose next step is a gate, a merge or a deploy is past starting
  const pastStart = new Set([...(list.ready || []), ...(list.idle || []), ...(list.waiting || [])].filter((l) => !START_ACTIONS.has(l.action)).map((l) => String(l.item).toUpperCase()));
  const isStale = !(now - Date.parse(before.at || '') <= STALE_MS);
  const order = [...(list.ready || []), ...(list.idle || [])].map((l) => String(l.item).toUpperCase());
  const pausedMs = before.paused ? Math.max(0, now - Date.parse(before.at || '') || 0) : 0;
  const record = { at, paused, free: hasPlace, places, tasks: {} };
  const announced = [];
  for (const task of tasks) {
    const id = idOf(task);
    if (task.status === 'Done') continue;
    const was = (before.tasks || {})[id] || {};
    const own = runs.get(id) || [];
    const said = saidWaitOf(own) || '';
    const awaited = taskRefOf(said);
    const recorded = waits.find(([key]) => sameTask(key, id));
    const target = (recorded && recorded[1].target) || '';
    // an awaited task that is cancelled, or that cannot be read now, has not ended
    const lost = (said === 'none' ? [] : [...depsOf(task), awaited, was.waitOn])
      .filter((ref) => ref && ref !== id && !byId.has(ref) && !finished.has(ref) && (cancelled.has(ref) || (was.on || []).includes(ref)));
    const isAwaitedOpen = awaited && awaited !== id && byId.has(awaited) && byId.get(awaited).status !== 'Done';
    const on = [...new Set([...openDepsOf(task, byId, said), ...lost, ...(isAwaitedOpen ? [awaited] : []), ...(target && byId.get(target)?.status !== 'Done' && !finished.has(target) ? [target] : [])])];
    if (on.length || recorded) {
      // lib/task-waits.js drops a wait on a put-away task: what was awaited is kept here until it really ends
      const kept = recorded ? { waited: task.status, ...(target ? { waitOn: target } : {}) } : on.includes(was.waitOn) ? { waited: was.waited, waitOn: was.waitOn } : {};
      record.tasks[id] = { on, ...kept };
      continue;
    }
    const isFree = startable.has(id) && !isHeld(task, cardsByTask);
    // what is ready at the first pass was not seen waiting: it counts as told
    if (isFirst) { record.tasks[id] = { from: at, quiet: true, ...(isFree ? { since: at } : {}) }; continue; }
    // somebody is on it, or was since it became ready: it was started
    if (pastStart.has(id) || own.some((w) => w.active || (was.from && Date.parse(w.startedAt) > Date.parse(was.from)))) continue;
    const isMoved = was.waited !== undefined && task.status !== was.waited && !['In Progress', 'Done'].includes(task.status);
    let entry = null;
    if (was.on && isMoved) entry = { from: at, quiet: true, ...(isFree ? { since: at } : {}) };
    else if (was.on) entry = isFree ? { from: at, since: at, line: true, due: true } : { on: was.on, ...(was.waited !== undefined ? { waited: was.waited } : {}) };
    else if (was.from) entry = { from: was.from, ...(was.line ? { line: true } : {}), ...(was.due ? { due: true } : {}), ...(was.quiet ? { quiet: true } : {}), ...(isFree ? { since: was.since || at } : {}) };
    else if (isFree && ready.has(id)) entry = { from: at, since: at };
    if (!entry) continue;
    if (entry.line) entry.clock = was.clock ? new Date(Math.min(now, Date.parse(was.clock) + pausedMs)).toISOString() : at;
    // the feed line waits, as the reminder does, until an agent could start
    if (entry.due && isFree && hasPlace) { delete entry.due; announced.push(id); }
    // how long it has been left alone beside a free place; a task whose last run failed or was stopped is not asked for again
    const isListed = entry.line ? startable.has(id) : ready.has(id) && !hasFailed(id);
    if (entry.from && !entry.quiet && isFree && isListed && hasPlace) {
      // an edit of the task's file does not start the time over: only starting it, holding it or a full house does
      Object.assign(entry, { freeSince: !isStale && was.freeSince ? was.freeSince : at, rank: order.indexOf(id) });
    }
    record.tasks[id] = entry;
  }
  return { record, announced };
};

const bodyOf = ({ at: _at, ...body }) => JSON.stringify(body);

// One pass, kept in the state folder. isOn false forgets everything, so turning it on again announces nothing old.
// stamp: written whatever changed (GET /api/schedule/ready-pass: its asker knows its own server by the new `at`).
const recordReady = (stateDir, { isOn, state, list, now, settings, running, isPlanReached = false, monitorStarts, stamp = false, announce = () => {} }) => {
  const file = path.join(stateDir, FILE);
  if (!isOn) { fs.rmSync(file, { force: true }); return []; }
  const paused = Boolean(settings.paused);
  const limit = settings.parallel ? settings.agents : 1;
  const hasPlace = !paused && !settings.problem && running < limit && list.room?.load.level !== 'danger' && !isPlanReached;
  const places = hasPlace ? limit - running : 0;
  let announced = [];
  const passed = (stored) => passOf(stored, { state, list, now, hasPlace, places, paused, monitorStarts });
  const kept = readStateJsonOr(file, null);
  const age = kept ? now - Date.parse(kept.at || '') : NaN;
  // a record stamped ahead of the clock is not fresh: it is written again, or no pass would be recorded until the clock passes it
  if (!stamp && kept && age >= 0 && age < REWRITE_MS && bodyOf(passed(kept).record) === bodyOf(kept)) return [];
  updateJson(file, (stored) => {
    const lead = Date.parse(stored.at || '') - now;
    if (lead > 0 && lead < REWRITE_MS) return stored; // a later pass wrote already (further ahead is a wrong clock, not a later pass)
    const pass = passed(stored);
    announced = pass.announced;
    return pass.record;
  }, {}, { waitMs: LOCK_WAIT_MS, onCorrupt: 'reset' });
  // after the record: a line that cannot be written is lost, never written twice
  for (const id of announced) announce(id);
  return announced;
};

module.exports = { passOf, recordReady };
