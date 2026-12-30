// The button watcher's side of the wake on changes in the running work (lib/work-events.js, lib/work-watch.js, TASK-637). The server
// appends each change to <state>/work-events.jsonl; the watcher sees the file grow (a stat per look, no read) and asks the server for
// the events after its cursor (/api/work/events). It prints the server's copies only, so a line another process appends is never
// printed. Its cursor and its last wakes are kept in <state>/work-told.json = { seq, epoch, wakes: [ISO] }: events made while no watcher ran
// (the coordinator was mid-turn) are printed by the next one, which then ends at once. A server whose state was lost numbers its events
// from 0 again, under another epoch: the cursor starts again too. A streaming watcher (saveEach) saves the cursor after each batch it
// prints, a --once one at its end.
//   WORK <kind> <text>            a change that asks for a look: it ends a --once wait (after WORK_SETTLE_MS, so one wake carries a batch end
//                                 and what it freed)
//   WORK info <kind> <text>       a change that needs nothing (a start of your own work, an agent of yours that ended): printed, never ends a wait
//   WORK settled <kind> <text>    told before, its cause settled since (a wait cleared): printed, never ends a wait
//   WORK now <text>               last line of a wake: what is true now (what runs, what is ready, waits that hold no more)
//   WORK folded <text>            more than workWake.maxPerHour wakes in the last hour: only urgent kinds still end a wait
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { getAnswer } = require('./http-answer');

const TOLD_FILE = 'work-told.json';
const EVENTS_FILE = 'work-events.jsonl';
const ASK_TIMEOUT_MS = 1500;
const ASK_AGAIN_MS = 30 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const KIND = /^[a-z-]{2,20}$/;

const askEvents = (port, after, { fresh = false, timeoutMs = ASK_TIMEOUT_MS } = {}) => getAnswer(
  { host: '127.0.0.1', port, path: `/api/work/events?after=${after}${fresh ? '&fresh=1' : ''}`, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}` } },
  { deadlineMs: timeoutMs + 500 },
).then(({ status, body }) => {
  const answer = JSON.parse(body);
  return status === 200 && Array.isArray(answer.events) ? answer : null;
}).catch(() => null);

// One line for an event: fixed words, then the server's text (already one cleaned line).
const lineOf = (event, { folded = false } = {}) => {
  const kind = KIND.test(String(event.kind)) ? event.kind : 'change';
  const text = String(event.text || '').replace(/[\r\n]+/g, ' ');
  if (event.settled) return `WORK settled ${kind} ${text}`;
  if (!event.act || folded) return `WORK info ${kind} ${text}`;
  return `WORK ${kind} ${text}`;
};

// opts: { stateDir, port, enabled, saveEach, maxPerHour, since (ms: print only events after this when there is no cursor yet), print, ask, now }
const createWorkTail = (opts) => {
  const print = opts.print || ((line) => console.log(line));
  const ask = opts.ask || askEvents;
  const now = opts.now || (() => Date.now());
  const toldFile = path.join(opts.stateDir, TOLD_FILE);
  const eventsFile = path.join(opts.stateDir, EVENTS_FILE);
  const told = readStateJsonOr(toldFile, null) || {};
  let cursor = Number.isInteger(told.seq) ? told.seq : null;
  let epoch = typeof told.epoch === 'string' ? told.epoch : '';
  let restarted = false; // the numbering started again and the file still holds the old cursor
  let saved = `${epoch}:${cursor}`;
  let size = -1;
  let askedAt = 0;
  let printed = 0;
  let foldedSaid = false;
  const act = [];
  let lastNow = '';

  const wakesInHour = () => (Array.isArray(told.wakes) ? told.wakes : []).filter((at) => now() - Date.parse(at) < HOUR_MS).length;
  const isCapped = () => wakesInHour() >= (opts.maxPerHour || 12);

  const save = ({ wake = false } = {}) => {
    try {
      updateJson(toldFile, (stored) => {
        const wakes = (Array.isArray(stored.wakes) ? stored.wakes : []).filter((at) => now() - Date.parse(at) < HOUR_MS);
        const isSameNumbering = !restarted && (!stored.epoch || stored.epoch === epoch);
        return { seq: isSameNumbering ? Math.max(Number(stored.seq) || 0, cursor ?? 0) : cursor ?? 0, ...(epoch ? { epoch } : {}), wakes: wake ? [...wakes, new Date(now()).toISOString()] : wakes };
      }, {}, { onCorrupt: 'reset' });
      restarted = false;
      saved = `${epoch}:${cursor}`;
    } catch { /* the state folder is unwritable for a moment: the next watcher prints these again */ }
  };

  const take = (answer) => {
    if (!answer) return;
    lastNow = typeof answer.now === 'string' ? answer.now : lastNow;
    if (cursor === null) { // no cursor yet: what came after the last watcher looked (opts.since) is said, nothing older
      const since = Number.isFinite(opts.since) ? opts.since : Infinity;
      const older = answer.events.filter((event) => !(Date.parse(event.at) > since));
      cursor = older.length ? Math.max(...older.map((event) => event.seq)) : answer.events.length ? Math.min(...answer.events.map((event) => event.seq)) - 1 : Number(answer.seq) || 0;
    }
    const fresh = answer.events.filter((event) => event && Number.isInteger(event.seq) && event.seq > cursor);
    for (const event of fresh.sort((a, b) => a.seq - b.seq)) {
      const capped = event.act && !event.settled && !event.urgent && isCapped();
      if (capped && !foldedSaid) { print(`WORK folded ${wakesInHour()} wakes in the last hour (workWake.maxPerHour): until the hour turns, only a batch end, a left-out branch, a failed gate, a wait that holds no more or a click ends the wait`); foldedSaid = true; }
      print(lineOf(event, { folded: capped }));
      printed += 1;
      if (event.act && !event.settled && !capped) act.push(event);
      cursor = event.seq;
    }
    if (answer.epoch) epoch = answer.epoch;
    if (opts.saveEach && cursor !== null && `${epoch}:${cursor}` !== saved) save();
  };

  // The server's numbering started again (its work-state.json was lost): the cursor belongs to the old one, and would hide every new event.
  const isRestarted = (answer) => cursor !== null && ((Boolean(epoch && answer.epoch) && answer.epoch !== epoch) || answer.seq < cursor);
  const pull = async (options) => {
    let answer = await ask(opts.port, cursor ?? 0, options);
    if (!answer || answer.off || answer.notYet) return;
    if (isRestarted(answer)) {
      print('WORK info change the monitor numbers its work changes from the start again (its saved work state was lost)');
      cursor = 0;
      epoch = answer.epoch || '';
      restarted = true;
      answer = await ask(opts.port, cursor, options);
    }
    take(answer);
  };

  // A look: asks the server only when the event file grew (or now and then, for settled marks and a missed growth).
  const look = async ({ force = false } = {}) => {
    if (!opts.enabled) return 0;
    let grown = false;
    try { const stat = fs.statSync(eventsFile, { throwIfNoEntry: false }); const next = stat ? stat.size : 0; grown = next !== size; size = next; } catch { grown = false; }
    if (!force && !grown && now() - askedAt < ASK_AGAIN_MS) return act.length;
    askedAt = now();
    await pull();
    return act.length;
  };
  const hasAct = () => act.length > 0;

  // The end of a --once wait: what is there now, the line of what is true now, the cursor (and the wake, when work ended it).
  const finish = async ({ wokeByWork = false } = {}) => {
    if (!opts.enabled) return;
    await pull({ fresh: true });
    if (printed) print(`WORK now ${String(lastNow || 'the monitor did not answer').replace(/[\r\n]+/g, ' ')}`);
    save({ wake: wokeByWork });
  };
  return { look, hasAct, finish, printedCount: () => printed };
};

module.exports = { createWorkTail, lineOf, askEvents, TOLD_FILE };
