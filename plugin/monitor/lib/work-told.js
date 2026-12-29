// The button watcher's side of the wake on changes in the running work (lib/work-events.js, lib/work-watch.js, TASK-637). The server
// appends each change to <state>/work-events.jsonl; the watcher sees the file grow (a stat per look, no read) and asks the server for
// the events after its cursor (/api/work/events). It prints the server's copies only, so a line another process appends is never
// printed. Its cursor and its last wakes are kept in <state>/work-told.json = { seq, wakes: [ISO] }: events made while no watcher ran
// (the coordinator was mid-turn) are printed by the next one, which then ends at once.
//   WORK <kind> <text>            a change that asks for a look: it ends a --once wait (after WORK_SETTLE_MS, so one wake carries a batch end
//                                 and what it freed)
//   WORK info <kind> <text>       a change that needs nothing (a start of your own work, an agent of yours that ended): printed, never ends a wait
//   WORK settled <kind> <text>    told before, its cause settled since (a wait cleared): printed, never ends a wait
//   WORK now <text>               last line of a wake: what is true now (what runs, what is ready, waits that hold no more)
//   WORK folded <text>            more than workWake.maxPerHour wakes in the last hour: only urgent kinds still end a wait
const fs = require('fs');
const path = require('path');
const http = require('http');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');

const TOLD_FILE = 'work-told.json';
const EVENTS_FILE = 'work-events.jsonl';
const ASK_TIMEOUT_MS = 1500;
const ASK_AGAIN_MS = 30 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const KIND = /^[a-z-]{2,20}$/;

const askEvents = (port, after, { fresh = false, timeoutMs = ASK_TIMEOUT_MS } = {}) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: `/api/work/events?after=${after}${fresh ? '&fresh=1' : ''}`, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}` } }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => {
      try {
        const answer = JSON.parse(body);
        resolve(response.statusCode === 200 && Array.isArray(answer.events) ? answer : null);
      } catch { resolve(null); }
    });
  });
  const deadline = setTimeout(() => { request.destroy(); resolve(null); }, timeoutMs + 500);
  request.on('close', () => clearTimeout(deadline));
  request.on('timeout', () => { request.destroy(); resolve(null); });
  request.on('error', () => resolve(null));
});

// One line for an event: fixed words, then the server's text (already one cleaned line).
const lineOf = (event, { folded = false } = {}) => {
  const kind = KIND.test(String(event.kind)) ? event.kind : 'change';
  const text = String(event.text || '').replace(/[\r\n]+/g, ' ');
  if (event.settled) return `WORK settled ${kind} ${text}`;
  if (!event.act || folded) return `WORK info ${kind} ${text}`;
  return `WORK ${kind} ${text}`;
};

// opts: { stateDir, port, enabled, maxPerHour, since (ms: print only events after this when there is no cursor yet), print, ask, now }
const createWorkTail = (opts) => {
  const print = opts.print || ((line) => console.log(line));
  const ask = opts.ask || askEvents;
  const now = opts.now || (() => Date.now());
  const toldFile = path.join(opts.stateDir, TOLD_FILE);
  const eventsFile = path.join(opts.stateDir, EVENTS_FILE);
  const told = readStateJsonOr(toldFile, null) || {};
  let cursor = Number.isInteger(told.seq) ? told.seq : null;
  let size = -1;
  let askedAt = 0;
  let printed = 0;
  let foldedSaid = false;
  const act = [];
  let lastNow = '';

  const wakesInHour = () => (Array.isArray(told.wakes) ? told.wakes : []).filter((at) => now() - Date.parse(at) < HOUR_MS).length;
  const isCapped = () => wakesInHour() >= (opts.maxPerHour || 12);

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
  };

  // A look: asks the server only when the event file grew (or now and then, for settled marks and a missed growth).
  const look = async ({ force = false } = {}) => {
    if (!opts.enabled) return 0;
    let grown = false;
    try { const stat = fs.statSync(eventsFile, { throwIfNoEntry: false }); const next = stat ? stat.size : 0; grown = next !== size; size = next; } catch { grown = false; }
    if (!force && !grown && now() - askedAt < ASK_AGAIN_MS) return act.length;
    askedAt = now();
    take(await ask(opts.port, cursor ?? 0));
    return act.length;
  };
  const hasAct = () => act.length > 0;

  // The end of a --once wait: what is there now, the line of what is true now, the cursor (and the wake, when work ended it).
  const finish = async ({ wokeByWork = false } = {}) => {
    if (!opts.enabled) return;
    const answer = await ask(opts.port, cursor ?? 0, { fresh: true });
    take(answer);
    if (printed) print(`WORK now ${String(lastNow || 'the monitor did not answer').replace(/[\r\n]+/g, ' ')}`);
    try {
      updateJson(toldFile, (stored) => {
        const wakes = (Array.isArray(stored.wakes) ? stored.wakes : []).filter((at) => now() - Date.parse(at) < HOUR_MS);
        return { seq: Math.max(Number(stored.seq) || 0, cursor ?? 0), wakes: wokeByWork ? [...wakes, new Date(now()).toISOString()] : wakes };
      }, {}, { onCorrupt: 'reset' });
    } catch { /* the state folder is unwritable for a moment: the next watcher prints these again */ }
  };
  return { look, hasAct, finish, printedCount: () => printed };
};

module.exports = { createWorkTail, lineOf, askEvents, TOLD_FILE };
