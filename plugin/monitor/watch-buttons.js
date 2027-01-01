// Button watcher: prints each new pending request from state/requests.jsonl.
// Usage: node monitor/watch-buttons.js [--once]
//
// --once (the way to run it): waits until at least one request is pending (not picked or closed), counting the ones
// already pending when it starts, prints them and exits 0. Run it with Bash run_in_background: a background command has no
// 30-minute cap, and its exit is one notification per batch of clicks. Clicks made within BATCH_SETTLE_MS of the first one are
// printed in the same batch. Pick each request (monitor_request_close, status picked) before running it again: a request still
// pending is printed again at once. Lines the server did not write (UNVERIFIED) are printed but never end the wait, so a forged
// line cannot keep waking the session.
//
// A task that became ready ends the wait too, with a READY line (lib/ready-told.js; off with "readyReminder": false).
//
// A change in the running work ends it too (TASK-637, lib/work-told.js; off with "workWake": false): a batch the server started or ended,
// a branch a batch left out, a gate that started or ended, an agent of another session or of the Console credit that ended, a recorded wait
// that holds no more, ready work while nothing runs. `WORK <kind> …` lines, then `WORK now …` (what is true now). Those that came while no
// watcher ran are printed at the start, and end the wait at once.
//
// A changed setting also ends the wait: a pause that was lifted would otherwise reach an idle session only at the owner's next message.
// It needs no answer. One made after the last watcher ended and before this one started is printed at the start.
//
// Without --once (streaming): the watcher never ends by itself: no time limit, no exit when idle, and a look that fails is
// tried again 2 seconds later. What ends it is the tool that runs it: Claude Code's Monitor tool kills its command after
// timeout_ms (5 minutes unless set, 30 minutes at most); requests still waiting are printed again as OPEN by the next one.
//
// One line per request, every field on that one line:
//   NEW  <id> <type> <target> <choice> <note as a JSON string>     a click the monitor server recorded
//        … note: "<typed note>"                                    an option picked with the owner's typed note
//   NEW  <id> note <decision> "<typed note>"                       a note sent alone: the card stays open; close it with the answer as message
//   OPEN <id> …                                                    the same, for requests already waiting when the watcher started
//   DONE <id> <type> <target>                                      a defer/undefer, or a dismissed idea archived, the server already applied
//        … "<reason>"                                              a dismissed idea's reason, quoted as on a NEW line
//   (a «Later» or «Dismiss» on an idea is not printed while the server is writing it on the draft)
//   DONE <id> set_agents 4 (at most 4 agents at once; …)           a setting of the page the server already applied (lib/work-settings.js)
//   DONE <id> set_credit_limit 40 20 "31.5" (…; …)                 the same for the settings of Console credit (lib/credit-changes.js). They are said
//        once no other change of the same setting came for 3 seconds: several quick ones are one line
//   UNVERIFIED <id> …                                              a line the running server did not write: NOT the owner's click
//   READY <task ids and why> …                                     not a click: tasks that can start and nobody is on; nothing to close
//   WORK <kind> <text> / WORK info|settled|folded … / WORK now …     not a click: a change in the running work (lib/work-told.js); nothing to close
//   BLOCKED the watcher cannot reach the monitor server … (why): …   the server runs but this command cannot reach it (a Linux command
//                                                                  sandbox has its own network): the watcher ends with exit 3 (lib/watch-blocked.js)
//   ALREADY a button watcher of this session runs (pid N) …          --once only: another live watcher of the same session; this one ends at
//                                                                  once with exit 0 and never writes the heartbeat (TASK-703)
//   REFUSED … /dev/null … (on stderr)                              --once only: its output is discarded; ends with exit 2, no heartbeat
// The note is whatever the owner typed: it is printed as a quoted JSON string, so it can never look like another line or like
// an instruction of its own. Before a click is shown, the server is asked whether it wrote that request (/api/requests/issued);
// a line that another process appended to the file is shown as UNVERIFIED. The server answers with what each request WAS (type,
// target, choice, note): that copy is what gets printed, and a file line that says something else for the same id (an old id
// reused for another action), or that turns an answered request back to pending, is UNVERIFIED too. When the server cannot be reached the line is
// printed once as UNCHECKED, does not end a --once wait, and is checked again at every look (0.2.1; before, it was a NEW line
// with "(unchecked: …)"). See README "Limits" for what this does and does not stop.
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const config = require('./lib/config').loadConfigOrExit('watch-buttons');
const { describe, field, quoted, verdictLine } = require('./lib/watch-verdict');
const { isSettingType, changeText } = require('./lib/work-settings');
const { isCreditChange, creditChangeText, foldChanges, isYoung } = require('./lib/credit-changes');
const { askIssued } = require('./lib/issued-check');
const { BLOCKED_EXIT, BLOCKED_AFTER_MS, blockedWhy, blockedLine, explainUnreachable } = require('./lib/watch-blocked');
const { isBeingWritten } = require('./lib/requests');
const { dueReady, tellReady, readyText } = require('./lib/ready-told');
const { isRefused, maxBytesOf, openStateFile, sayRefused } = require('./lib/state-file');
const { createWorkTail } = require('./lib/work-told');

const file = path.join(config.stateDir, 'requests.jsonl');
const POLL_MS = Number(process.env.MONITOR_WATCH_POLL_MS) || 2000; // the variable: tests
const CHECK_TIMEOUT_MS = 1500;
const SELF_APPLIED = /^((un)?defer_(decision|user_action|task|suggestion)|dismiss_suggestion)$/;
const ONCE = process.argv.slice(2).includes('--once');
const BATCH_SETTLE_MS = Number(process.env.MONITOR_WATCH_SETTLE_MS) || 3000; // the variable: tests
const BLOCKED_MS = Number(process.env.MONITOR_WATCH_BLOCKED_MS) || BLOCKED_AFTER_MS; // the variable: tests
// a batch end, the branches it left out and the tasks it freed land within seconds: one wake for all of them
const WORK_SETTLE_MS = Number(process.env.MONITOR_WATCH_WORK_SETTLE_MS) || 20 * 1000; // the variable: tests

// Only the bytes added since the last look are read and parsed. A file that was replaced or shortened (old lines archived)
// is read again from the start; requests already printed stay printed once (`seen`).
const tail = { ino: 0, size: 0, carry: '', decoder: new StringDecoder('utf8'), byId: new Map() };
const readNewRows = () => {
  let fd, stat;
  try { ({ fd, stat } = openStateFile(file, { maxBytes: maxBytesOf(file) })); } catch (e) { if (isRefused(e)) sayRefused(e); return; }
  try {
    if (stat.ino !== tail.ino || stat.size < tail.size) Object.assign(tail, { ino: stat.ino, size: 0, carry: '', decoder: new StringDecoder('utf8'), byId: new Map() });
    if (stat.size === tail.size) return;
    const chunk = Buffer.alloc(stat.size - tail.size);
    const read = fs.readSync(fd, chunk, 0, chunk.length, tail.size);
    tail.size += read;
    const lines = (tail.carry + tail.decoder.write(chunk.subarray(0, read))).split('\n');
    tail.carry = lines.pop(); // a half-written last line waits for the next look
    for (const line of lines) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || typeof row.id !== 'string') continue;
      const before = tail.byId.get(row.id) || {};
      // a request only ever moves pending -> picked -> closed: a later "pending" line for an answered id is not the server's
      const answered = before.answered || (before.status !== undefined && before.status !== 'pending');
      tail.byId.set(row.id, { ...before, ...row, answered, reopened: before.reopened || (answered && row.status === 'pending') });
    }
  } finally { fs.closeSync(fd); }
};


const askServer = async (ids) => explainUnreachable(await askIssued(config.port, ids, CHECK_TIMEOUT_MS), { stateDir: config.stateDir });

// BLOCKED (lib/watch-blocked.js): the server runs but this command cannot reach it (a Linux command sandbox has its own network).
// Waiting would never end, so the watcher says so in one line and ends with BLOCKED_EXIT. Its clicks stay UNCHECKED.
let refusedSince = null;
let blocked = '';
const noteReach = (check) => {
  if (!check.unreachable) { refusedSince = null; blocked = ''; return check; }
  refusedSince = check.cause === 'refused' ? (refusedSince ?? Date.now()) : null;
  if (!blocked) blocked = blockedWhy(check, { stateDir: config.stateDir, refusedMs: refusedSince === null ? 0 : Date.now() - refusedSince, afterMs: BLOCKED_MS });
  return check;
};
// At the start too, before any click: a session should learn at once that its watcher cannot work from where it runs. While the port
// refuses and the server's process is alive (a server starting, or a sandbox), it looks again until that is settled either way.
const probeReach = async () => {
  for (;;) {
    const check = noteReach(await askServer([]));
    if (blocked || !check.serverRuns) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
};
const sayBlocked = () => {
  const waiting = [...shownUnchecked].filter((id) => !seen.has(id)).length;
  console.log(blockedLine(config.port, blocked, waiting));
  process.exitCode = BLOCKED_EXIT;
};

// Prints the rows; resolves to how many of them are real clicks to act on (not UNVERIFIED, not UNCHECKED).
// While the server does not answer, a line is printed once as UNCHECKED and stays unseen: every later look asks again, and
// once the server answers the line is printed with its real verdict (a NEW click, or UNVERIFIED).
const seen = new Set();
const shownUnchecked = new Set();
// A setting the server vouches for, with what it means.
const wordsOf = (row) => (isCreditChange(row.type) ? creditChangeText(row) : isSettingType(row.type) ? changeText(row.type, row.target) : '');
const withChange = (row, line) => { const text = line.startsWith('DONE ') ? wordsOf(row) : ''; return text ? `${line} (${text}; set on the page, nothing to close)` : line; };
const announce = async (label, rows) => {
  if (!rows.length) return 0;
  const ids = rows.map((row) => row.id).filter((id) => /^[0-9a-f]{8,32}$/.test(id));
  const check = ids.length ? await askServer(ids) : { known: new Set() };
  if (ids.length) noteReach(check);
  if (check.unreachable) {
    for (const row of rows.filter((entry) => !shownUnchecked.has(entry.id))) { shownUnchecked.add(row.id); console.log(verdictLine(label, row, check)); }
    return 0;
  }
  for (const row of rows) seen.add(row.id);
  // Only what the server vouches for is folded, in the server's words: a forged line can neither hide a change nor alter one.
  const isVouched = (row) => isCreditChange(row.type) && verdictLine(label, row, check).startsWith(`${label} `);
  const folded = foldChanges(rows.filter(isVouched).map((row) => ({ ...row, ...check.requests[row.id] })));
  const lines = [...rows.filter((row) => !isVouched(row)).map((row) => withChange(row, verdictLine(label, row, check))), ...folded.map((row) => withChange(row, `${label} ${describe(row)}`))];
  for (const line of lines) console.log(line);
  return lines.filter((line) => !line.startsWith('UNVERIFIED')).length;
};

// The reason of a dismissed idea the server archived, id -> text, taken from the server's copy only: the file can be written by
// any local process, so a reason it alone holds is not printed. Server down, id unknown or a copy that differs: no reason.
const serverReasons = async (rows) => {
  const asked = rows.filter((row) => row.type === 'dismiss_suggestion' && String(row.note || '').trim() && /^[0-9a-f]{8,32}$/.test(row.id));
  if (!asked.length) return new Map();
  let check;
  try { check = await askServer(asked.map((row) => row.id)); } catch { return new Map(); }
  if (!check || check.unreachable) return new Map();
  const copyOf = (row) => (check.known?.has(row.id) ? check.requests?.[row.id] : null);
  const vouched = asked.filter((row) => { const copy = copyOf(row); return copy && copy.type === row.type && copy.target === row.target && String(copy.note || '').trim(); });
  return new Map(vouched.map((row) => [row.id, String(copyOf(row).note).trim()]));
};

// async: an error thrown while reading (the file is unreadable for a moment) is a failed look, not the end of the watcher
// isLast: this watcher does not look again, so nothing is left for later.
const look = async (label, { isLast = false } = {}) => {
  readNewRows();
  const rows = [...tail.byId.values()];
  const pending = rows.filter((row) => row.type && row.status === 'pending' && !isBeingWritten(row) && !seen.has(row.id));
  // Defer/undefer clicks are applied by the server and logged as done; they are printed too so the coordinator sees them.
  const applied = rows.filter((row) => SELF_APPLIED.test(row.type || '') && row.status === 'done' && !seen.has(row.id));
  // At the start only those made since the last watcher ended are told; they never end the wait.
  const told = applied.filter((row) => label === 'NEW' || Date.parse(row.createdAt) > lastWatchedAt);
  for (const row of applied) seen.add(row.id);
  const reasons = await serverReasons(told);
  for (const row of told) console.log(`DONE ${field(row.id)} ${field(row.type)} ${field(row.target)}${reasons.has(row.id) ? ` ${quoted(reasons.get(row.id))}` : ''}`);
  const settings = rows.filter((row) => (isSettingType(row.type) || isCreditChange(row.type)) && row.status === 'done' && !seen.has(row.id));
  if (label === 'OPEN') for (const row of settings) if (!(Date.parse(row.createdAt) > lastWatchedAt)) seen.add(row.id);
  const now = Date.now();
  const isSettling = ({ type }) => !isLast && isCreditChange(type) && settings.some((row) => row.type === type && isYoung(row, now));
  return await announce('DONE', settings.filter((row) => !seen.has(row.id) && !isSettling(row))) + await announce(label, pending);
};

// A task that became ready wakes the coordinator too (lib/ready-told.js): each one once, whoever says it first, this or the prompt hook.
// Said after the clicks of the same look, from a pass the server makes then: a pause printed just before already counts.
const announceReady = async () => {
  if (!config.readyReminder.enabled) return 0;
  try {
    const ready = await tellReady(config.stateDir, config.port);
    if (ready.length) console.log(`READY ${readyText(ready)}`);
    return ready.length;
  } catch (e) { if (isRefused(e)) sayRefused(e); return 0; }
};
const isReadyDue = () => config.readyReminder.enabled && dueReady(config.stateDir).length > 0;

// Heartbeat (lib/watcher-heartbeat.js): the session hooks tell the coordinator when no watcher is alive, so an expired one
// is re-armed instead of clicks sitting unseen. Best effort: a heartbeat that cannot be written never stops the watcher.
const heartbeat = require('./lib/watcher-heartbeat');
const startedAt = new Date().toISOString();
const lastWatchedAt = heartbeat.lastSeenAt(config.stateDir) ?? Infinity; // no watcher before this one: the session reads the settings from monitor_status
const work = createWorkTail({ stateDir: config.stateDir, port: config.port, enabled: config.workWake.enabled, saveEach: !ONCE, maxPerHour: config.workWake.maxPerHour, since: lastWatchedAt });
const lookWork = () => work.look().catch(() => 0);
let lastBeat = 0;
const beatNow = () => {
  if (Date.now() - lastBeat < heartbeat.HEARTBEAT_EVERY_MS) return;
  lastBeat = Date.now();
  try { heartbeat.beat(config.stateDir, { startedAt, sandbox: Boolean(process.env.SANDBOX_RUNTIME), session: process.env.CLAUDE_CODE_SESSION_ID }); } catch { /* the state folder is unwritable for a moment */ }
};
// the heartbeat goes first, then the signal is raised again: the process still ends by that signal, as before
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => { heartbeat.clear(config.stateDir); process.kill(process.pid, signal); });
// a normal end (a --once batch printed): the record stays with its exit time, so the hooks give the coordinator a moment to re-arm
process.on('exit', () => heartbeat.markExited(config.stateDir, { blocked: Boolean(blocked) }));

const stream = async () => {
  await probeReach().catch(() => {});
  // one look at a time: a slow server makes a look outlast the interval, and two side by side would print the same click twice
  let busy = false;
  const tick = async (label) => {
    if (busy) return;
    busy = true;
    try { await (blocked ? look(label) : look(label).then(announceReady).then(lookWork)); } catch { /* tried again at the next look */ } finally { busy = false; }
  };
  let timer = null;
  const stopIfBlocked = () => { if (!blocked) return; clearInterval(timer); timer = null; sayBlocked(); };
  tick('OPEN').finally(() => {
    stopIfBlocked();
    if (!blocked) timer = setInterval(() => { beatNow(); tick('NEW').finally(() => { if (timer) stopIfBlocked(); }); }, POLL_MS);
  });
};

// --once: the heartbeat keeps going while it waits, so the session hooks count it as a live watcher. It ends by letting the
// event loop empty (process.exit could cut stdout short when it is a pipe) and the exit handler marks the heartbeat as exited.
const waitForBatch = async () => {
  await probeReach().catch(() => {});
  let clicks = await look('OPEN').catch(() => 0); // when BLOCKED already: its clicks are shown as UNCHECKED first
  if (blocked) return sayBlocked();
  await lookWork(); // what changed while no watcher ran (the coordinator was in a turn): printed now, and it ends the wait at once
  const timer = setInterval(beatNow, POLL_MS);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let wokeByWork = false;
  for (;;) {
    let hasWaited = false;
    while (!clicks && !blocked && !isReadyDue() && !work.hasAct()) { await sleep(POLL_MS); clicks = await look('NEW').catch(() => 0); await lookWork(); hasWaited = true; }
    if (blocked) { clearInterval(timer); return sayBlocked(); }
    // the owner often clicks a few cards in a row, and a batch end comes with what it freed: one wake-up for all of them
    if (hasWaited) await sleep(work.hasAct() && !clicks ? WORK_SETTLE_MS : BATCH_SETTLE_MS);
    const late = await look('NEW', { isLast: true }).catch(() => 0); // what was still settling too: the next watcher takes everything before this end as said
    await lookWork();
    wokeByWork = work.hasAct();
    if (await announceReady() + clicks + late + (wokeByWork ? 1 : 0)) break;
    await sleep(POLL_MS); // what looked due is not, as the server sees it now: keep waiting
  }
  clearInterval(timer);
  await work.finish({ wokeByWork }).catch(() => {});
  process.exitCode = 0;
};

// TASK-703: two refusals of --once, both before the first heartbeat, so that neither can look like a live watcher to the session hooks.
// Output to /dev/null (`watch --once > /dev/null &` in a foreground shell): no session would ever read its lines, yet the hooks would count it
// alive and stop asking for a real one. Another live watcher of the same session (lib/watcher-heartbeat.js otherLiveWatcher): a second one
// would only print the same clicks twice. A stale heartbeat, a dead pid or another session's watcher refuses nothing.
const NULL_OUTPUT_EXIT = 2;
const outputIsDiscarded = () => {
  if (process.platform === 'win32') return false;
  try { const out = fs.fstatSync(1); return out.isCharacterDevice() && out.rdev === fs.statSync('/dev/null').rdev; } catch { return false; }
};
const refusedStart = () => {
  if (!ONCE) return false;
  if (outputIsDiscarded()) {
    console.error('REFUSED the watcher\'s output goes to /dev/null, so no session would read its lines while the hooks counted it as a live watcher. Run it with Bash run_in_background: true, not with & in a foreground shell.');
    process.exitCode = NULL_OUTPUT_EXIT;
    return true;
  }
  const other = heartbeat.otherLiveWatcher(config.stateDir, { session: process.env.CLAUDE_CODE_SESSION_ID });
  if (!other) return false;
  console.log(`ALREADY a button watcher of this session runs (pid ${other.pid}); this one ends without watching. Nothing to re-arm: that one's batch comes as its own notification. If it is not among this session's background tasks, stop pid ${other.pid} and run this again.`);
  process.exitCode = 0;
  return true;
};

if (!refusedStart()) { beatNow(); if (ONCE) waitForBatch(); else stream(); }
