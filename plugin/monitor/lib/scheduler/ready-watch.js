// Which tasks just became ready (TASK-537): a task whose last open dependency or recorded wait ended, and that the list «Ready now»
// (ready.js) says can start. The server writes one feed line for it; lib/ready-told.js tells the coordinator and gives the page its age.
// It also keeps since when a ready task has had a free agent place, for the reminder about ready work beside idle places.
//
// <state>/ready-tasks.json: { at, paused, tasks: { "TASK-9": entry } }, rewritten at each pass.
//   { on: [ids] }                          it waits (on: the awaited tasks, [] for a wait on something else), or it is free of them
//                                          but held: the line comes when the hold ends
//   { from, since?, freeSince?, line? }    ready since `from`; since: left out while something holds it for a while, so `from` stays the
//                                          one readiness and nothing is said twice; line: it became ready by the end of a wait
// Nothing is announced that was not seen waiting, so a first start, or a restart, says nothing about what was ready before.
const fs = require('fs');
const path = require('path');
const { updateJson } = require('../safe-write');
const { openDepsOf, depsOf } = require('./inputs');
const { waitContext } = require('../remaining');
const { taskRefOf } = require('../waiting-on');
const { saidWaitOf } = require('../task-stage');
const { sameTask } = require('../task-id');
const { tasksOf } = require('../agent-tasks');
const { FILE } = require('../ready-told');

const START_ACTIONS = new Set(['start-build', 'start-fix', 'start-review']);
const HOLD_LABELS = ['needs-decision', 'later', 'hold', 'mockup'];
const STALE_MS = 5 * 60 * 1000; // a longer gap means the server was down: free places are counted anew
const LOCK_WAIT_MS = 100; // the next pass tries again

const idOf = (task) => String((task && task.id) || '').toUpperCase();
const isHeld = (task, cards) => {
  const labels = task.labels || [];
  return Boolean(task.deferred) || cards.has(taskRefOf(task.id)) || labels.some((label) => HOLD_LABELS.includes(label)) || (labels.includes('visual') && !labels.includes('mockup-ok'));
};
const startsOf = (lines) => (lines || []).filter((line) => START_ACTIONS.has(line.action)).map((line) => String(line.item).toUpperCase());

// The next record and the ids to announce. state: /api/state; list: ready.js's answer; monitorStarts: tasks the monitor starts by itself
// on the owner's Console credit; hasPlace: an agent could start now.
const passOf = (before, { state, list, now, hasPlace, paused, monitorStarts = [] }) => {
  const at = new Date(now).toISOString();
  const tasks = (state.tasks || []).filter((t) => t && taskRefOf(t.id));
  if (!tasks.length) return { record: { ...before, at, paused }, announced: [] };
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
  const archived = new Set((state.archivedTasks || []).map(idOf));
  const waits = Object.entries(state.taskWaits || {});
  const ready = new Set(startsOf(list.ready));
  const startable = new Set([...ready, ...startsOf(list.idle)]);
  for (const id of monitorStarts) startable.delete(String(id).toUpperCase());
  // a task whose next step is a gate, a merge or a deploy is past starting
  const pastStart = new Set([...(list.ready || []), ...(list.idle || []), ...(list.waiting || [])].filter((l) => !START_ACTIONS.has(l.action)).map((l) => String(l.item).toUpperCase()));
  const isStale = !(now - Date.parse(before.at || '') <= STALE_MS);
  const record = { at, paused, tasks: {} };
  const announced = [];
  for (const task of tasks) {
    const id = idOf(task);
    if (task.status === 'Done') continue;
    const was = (before.tasks || {})[id] || {};
    const own = runs.get(id) || [];
    const said = saidWaitOf(own) || '';
    // a dependency that was awaited and cannot be read now has not ended: only Done or archived ends it
    const lost = said === 'none' ? [] : (was.on || []).filter((ref) => !byId.has(ref) && !archived.has(ref) && depsOf(task).includes(ref));
    const awaited = taskRefOf(said);
    const isAwaitedOpen = awaited && awaited !== id && byId.has(awaited) && byId.get(awaited).status !== 'Done';
    const recorded = waits.find(([key]) => sameTask(key, id));
    const on = [...new Set([...openDepsOf(task, byId, said), ...lost, ...(isAwaitedOpen ? [awaited] : []), ...(recorded && recorded[1].target ? [recorded[1].target] : [])])];
    if (on.length || recorded) { record.tasks[id] = { on }; continue; }
    // somebody is on it, or was since it became ready: it was started
    if (pastStart.has(id) || own.some((w) => w.active || (was.from && Date.parse(w.startedAt) > Date.parse(was.from)))) continue;
    const isFree = startable.has(id) && !isHeld(task, cardsByTask);
    let entry = null;
    if (was.on) {
      entry = isFree ? { from: at, since: at, line: true } : { on: was.on };
      if (isFree) announced.push(id);
    } else if (was.from) entry = { from: was.from, ...(was.line ? { line: true } : {}), ...(isFree ? { since: was.since || at } : {}) };
    else if (isFree && ready.has(id)) entry = { from: at, since: at };
    if (!entry) continue;
    if (isFree && ready.has(id) && hasPlace) entry.freeSince = (!isStale && was.freeSince) || at;
    record.tasks[id] = entry;
  }
  return { record, announced };
};

// One pass, kept in the state folder. isOn false forgets everything, so turning it on again announces nothing old.
const recordReady = (stateDir, { isOn, state, list, now, settings, running, monitorStarts, announce = () => {} }) => {
  const file = path.join(stateDir, FILE);
  if (!isOn) { fs.rmSync(file, { force: true }); return []; }
  const paused = Boolean(settings.paused);
  const limit = settings.parallel ? settings.agents : 1;
  const hasPlace = !paused && !settings.problem && running < limit && !list.room?.load.high;
  let announced = [];
  updateJson(file, (stored) => {
    if (Date.parse(stored.at || '') > now) return stored; // a later pass wrote already
    const pass = passOf(stored, { state, list, now, hasPlace, paused, monitorStarts });
    announced = pass.announced;
    return pass.record;
  }, {}, { waitMs: LOCK_WAIT_MS, onCorrupt: 'reset' });
  // after the record: a line that cannot be written is lost, never written twice
  for (const id of announced) announce(id);
  return announced;
};

module.exports = { passOf, recordReady };
