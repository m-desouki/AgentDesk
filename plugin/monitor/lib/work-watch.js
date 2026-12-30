// The server's side of the coordinator's wake on changes in the running work (lib/work-events.js, TASK-637). After a rebuild (at most
// every MIN_GAP_MS) and once a minute it reads the work as it is, compares it with the last pass (<state>/work-state.json, so a restart
// tells nothing twice) and appends each change to <state>/work-events.jsonl. The button watcher notices the file grow and asks the
// server for the events after its cursor (/api/work/events): it prints the server's copies, never the file's lines, so a line another
// process appends is never printed. Off with "workWake": false.
const fs = require('fs');
const path = require('path');
const { workPass, nowText, isSettled, holdsOf, leftOutOf } = require('./work-events');
const { writeJsonAtomic, writeTextAtomic } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');

const STATE_FILE = 'work-state.json';
const EVENTS_FILE = 'work-events.jsonl';
const TICK_MS = 60 * 1000;
const MIN_GAP_MS = 15 * 1000; // agents.json is written at every progress line: at most one pass (and one look at «Ready now») in this time
const MAX_EVENTS_BYTES = 1024 * 1024;
// a restart reads the time of the last write as the time it went down: written each minute, a restart is not taken for a sleep of up to
// 10 minutes that put the idle wake off (TASK-672, audit P6-L20)
const REWRITE_MS = 60 * 1000;

// deps: { stateDir, minGapMs (tests), enabled() -> bool, settings() -> { wakeOnStart }, readInputs() -> Promise<the input of workPass, without now and settings>,
//   now() -> ms, log(text) }
const createWorkWatch = (deps) => {
  const now = deps.now || (() => Date.now());
  const stateFile = path.join(deps.stateDir, STATE_FILE);
  const eventsFile = path.join(deps.stateDir, EVENTS_FILE);
  let state = readStateJsonOr(stateFile, null);
  let lastInput = null;
  let running = null;
  let lastAt = 0;
  let queued = null;
  let timer = null;
  let written = { body: '', at: 0 };

  const append = (events) => {
    if (!events.length) return;
    try {
      const stat = fs.statSync(eventsFile, { throwIfNoEntry: false });
      if (stat && stat.size > MAX_EVENTS_BYTES) { // the older half goes: the events the watcher asks for come from the state, not this file
        const lines = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean);
        writeTextAtomic(eventsFile, `${lines.slice(Math.floor(lines.length / 2)).join('\n')}\n`);
      }
      fs.appendFileSync(eventsFile, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    } catch (e) { deps.log(`work events not written: ${e && e.message}`); }
  };

  const pass = async () => {
    if (!deps.enabled()) return [];
    if (running) return running;
    running = (async () => {
      try {
        const input = await deps.readInputs();
        lastInput = input;
        const result = workPass(state, { ...input, now: now(), settings: deps.settings() });
        state = result.state;
        // written when something besides the time changed, or every REWRITE_MS (a restart then sees how long it was down)
        const { at: _at, ...kept } = state;
        const body = JSON.stringify(kept);
        append(result.events); // first: a state that cannot be written must not lose them, for they are not made again
        if (body !== written.body || now() - written.at >= REWRITE_MS) {
          try { writeJsonAtomic(stateFile, state); written = { body, at: now() }; } catch (e) { deps.log(`work state not written: ${e && e.message}`); }
        }
        return result.events;
      } catch (e) { deps.log(`work pass failed: ${e && e.message}`); return []; }
      finally { running = null; lastAt = now(); }
    })();
    return running;
  };
  // after a rebuild: at most one pass in MIN_GAP_MS, the last change of a burst included
  const soon = () => {
    if (queued) return;
    queued = setTimeout(() => { queued = null; pass(); }, Math.max(0, (deps.minGapMs ?? MIN_GAP_MS) - (now() - lastAt)));
    queued.unref?.();
  };
  const begin = (everyMs = TICK_MS) => { pass(); timer = setInterval(pass, everyMs); timer.unref?.(); };
  const stop = () => { clearInterval(timer); clearTimeout(queued); };

  // { epoch, seq, events, now }: the events after `after`, with settled marked, and what is true now. notYet: no pass has succeeded,
  // so there is no numbering to compare a cursor with
  const eventsAfter = async (after, { fresh = false } = {}) => {
    if (fresh || !state) await pass();
    const recent = (state && state.recent) || [];
    const events = recent.filter((event) => event.seq > after).map((event) => (isSettled(event, state) ? { ...event, settled: true } : event));
    return { epoch: (state && state.epoch) || '', seq: (state && state.seq) || 0, events, now: nowText(state, lastInput || {}), ...(state ? {} : { notYet: true }) };
  };
  const holds = async (task) => holdsOf(task, await deps.readInputs());
  const staleWaits = () => ((state && state.stale) || []).map((one) => one.task);
  const leftOut = () => leftOutOf((lastInput && lastInput.autoGate) || {}, { ended: new Set(((lastInput && lastInput.doneTasks) || []).map(String)) });
  return { pass, soon, begin, stop, eventsAfter, holds, staleWaits, leftOut };
};

module.exports = { createWorkWatch, STATE_FILE, EVENTS_FILE, TICK_MS };
