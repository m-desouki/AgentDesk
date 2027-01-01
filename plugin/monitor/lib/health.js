// The health list (TASK-535, decision-242): problems the monitor finds by itself, beside the alerts the page works out from the state.
// /api/state carries the list (`health.items`); the page draws each in the one alert strip, with the time it began. A problem shows only
// after it has held for HOLD_MS, gets one feed line when it shows, and leaves the list by itself when it is over.
//
// The owner's rule is "no false alarm": a missed problem costs less than a wrong one. So every check is silent where it cannot be sure:
//   watcher     the button watcher is gone (lib/watcher-heartbeat.js), for WATCHER_GONE_MS past its last beat or normal end, while a
//               coordinator session is at work (an owner message or a turn in the last PRESENT_MS). Nobody at work: nothing is said.
//   janitor     the server's own janitor runs (lib/janitor-runs.js) failed, or did not run, for JANITOR_LATE_MS. Turned off: nothing.
//   guard       a guard that is off: one the owner turned off in .claude/monitor.json or the server's environment is info (on purpose);
//               the git guard in the repository from another AgentDesk version is amber.
//   undelivered a TASK agent's result has not reached the owner (lib/result-delivery.js) for DELIVERY_GRACE_MS, and nothing was done on
//               the task since (no newer run, no agent on it, no recorded wait), and it is not a reviewer whose verdict is on record.
//   ready       a task in «Ready now» that only needs its build started, ready for READY_GRACE_MS, while a coordinator is at work, work is
//               not paused, the agent limit is not reached and the load is not in danger; not a task held by a label, a recorded wait, a
//               deferral, or a visual task without mockup-ok.
//   codeGone    the folder the server runs from is gone: a plugin update deleted it (lib/page-health.js).
//   sandbox     the server was started where it may not list processes (a command sandbox).
// No dependencies beyond the monitor's own lib.
const path = require('path');
const crypto = require('crypto');
const { readStateJsonOr } = require('./state-file');
const { writeJsonAtomic, appendFeedLine } = require('./safe-write');
const { keyOf } = require('./task-id');
const { tasksOf } = require('./agent-tasks');
const i18n = require('./i18n-safe');

const HOLD_MS = 60 * 1000;
const PRESENT_MS = 30 * 60 * 1000;
const WATCHER_GONE_MS = 5 * 60 * 1000;
const JANITOR_LATE_MS = 30 * 60 * 1000;
const DELIVERY_GRACE_MS = 10 * 60 * 1000;
const READY_GRACE_MS = 15 * 60 * 1000;
const HOLD_LABELS = ['needs-decision', 'later', 'hold', 'draft', 'mockup'];
const GUARD_SWITCHES = ['editGuard', 'resultGuard', 'coordinatorReminders'];
const HEALTH_FILE = 'health.json';
const KINDS = ['codeGone', 'watcher', 'undelivered', 'janitorFailed', 'janitorLate', 'guardStale', 'ready', 'sandbox', 'guardOff'];

const ms = (value) => { const at = Date.parse(value || ''); return Number.isFinite(at) ? at : NaN; };
const iso = (at) => new Date(at).toISOString();
const newest = (...values) => Math.max(0, ...values.filter(Number.isFinite));

// When a coordinator session was last at work: the owner's last message (owner-seen.json) or the newest turn of a session
// (hook-nudges.json), not a turn that was only /agentdesk:status or /agentdesk:stop. 0 when none is on record.
const lastAtWork = ({ ownerSeen = {}, nudges = {} } = {}) => newest(
  ms(ownerSeen.at),
  ...Object.values(nudges.sessions || {}).map((session) => (session && session.turn && !session.turn.quiet ? ms(session.turn.at) : NaN)),
);
const isAtWork = (facts, now) => { const at = lastAtWork(facts); return at > 0 && now - at <= PRESENT_MS; };

// ---- the checks: each gives [{ key, kind, level, since, ...words }] ----
// A timer does not run while the computer sleeps (macOS stops setInterval with it): the janitor, the watcher's beat and the coordinator
// all stood still too. So a wait is counted from the computer's last wake (wokeMs, createHealth) when that is later than where it began;
// the line still says when the problem began.
const counted = (began, wokeMs) => (Number.isFinite(wokeMs) && wokeMs > began ? wokeMs : began);

// watcher: { alive, graceLeftMs } from watcherStatus; lastSeenMs from lastSeenAt (null: never ran here)
const checkWatcher = ({ watcher, lastSeenMs, atWork, startedMs, wokeMs, now }) => {
  if (!atWork || !watcher || watcher.alive || watcher.graceLeftMs > 0) return [];
  const goneSince = Number.isFinite(lastSeenMs) && lastSeenMs > 0 ? lastSeenMs : startedMs;
  if (!Number.isFinite(goneSince) || now - counted(goneSince, wokeMs) < WATCHER_GONE_MS) return [];
  return [{ key: 'watcher', kind: 'watcher', level: 'bad', since: iso(goneSince) }];
};

// janitor: janitorRuns.status() ({ on, running, last: { at, result }, lastOkAt }), or null where the server runs none
const checkJanitor = ({ janitor, startedMs, wokeMs, now }) => {
  if (!janitor || !janitor.on || janitor.running) return [];
  const last = janitor.last || null;
  const lastOk = ms(janitor.lastOkAt);
  if (last && last.result !== 'ok') {
    const since = Number.isFinite(lastOk) ? lastOk : startedMs;
    if (Number.isFinite(since) && now - counted(since, wokeMs) >= JANITOR_LATE_MS) return [{ key: 'janitor', kind: 'janitorFailed', level: 'warn', since: iso(since) }];
    return [];
  }
  const lastAt = last ? ms(last.at) : NaN;
  const since = Number.isFinite(lastAt) ? lastAt : startedMs;
  if (!Number.isFinite(startedMs) || now - counted(startedMs, wokeMs) < JANITOR_LATE_MS || !Number.isFinite(since) || now - counted(since, wokeMs) < JANITOR_LATE_MS) return [];
  return [{ key: 'janitor', kind: 'janitorLate', level: 'warn', since: iso(since) }];
};

// config: the loaded config; env: the server's environment; gitHookStale: our git hook is from another version (lib/guard-install.js)
const checkGuards = ({ config = {}, env = {}, gitHookStale = false, startedMs }) => {
  const since = iso(Number.isFinite(startedMs) ? startedMs : 0);
  const off = GUARD_SWITCHES.filter((name) => config[name] && config[name].enabled === false);
  if (env.AGENTDESK_LOAD_GUARD === 'off') off.push('loadGuard');
  return [
    ...(gitHookStale ? [{ key: 'guard:git', kind: 'guardStale', level: 'warn', since }] : []),
    ...off.map((name) => ({ key: `guard:${name}`, kind: 'guardOff', level: 'info', name, since })),
  ];
};

// The open results of lib/result-delivery.js (keyOf(task) -> { agentId, at }) with what was done since: settled when a newer run on the
// task started or one is at work on it, a wait is recorded for it, or the result is a reviewer's whose verdict is on its row
// (lib/agent.js --verdict; a resumed reviewer's older verdict does not count). rows: agents.json; waits: state.taskWaits.
const hasVerdict = (row) => Boolean(row.verdict) && !(row.resumedAt && String(row.verdictAt || '') < String(row.resumedAt));
const undeliveredForHealth = ({ undelivered = new Map(), tasks = [], rows = {}, waits = {} }) => {
  if (!undelivered.size) return [];
  const all = Object.entries(rows && typeof rows === 'object' ? rows : {}).filter(([, row]) => row && typeof row === 'object');
  const waiting = new Set(Object.keys(waits || {}).map(keyOf));
  return tasks.filter((task) => task && undelivered.has(keyOf(task.id))).map((task) => {
    const key = keyOf(task.id);
    const open = undelivered.get(key);
    const at = ms(open.at);
    const own = (all.find(([id, row]) => String(row.agentId || id) === String(open.agentId)) || [])[1];
    const later = all.some(([, row]) => row !== own && tasksOf(row).some((id) => keyOf(id) === key) && (row.status === 'working' || ms(row.startedAt) > at));
    const verdictSaid = Boolean(own) && own.role === 'reviewer' && hasVerdict(own);
    return { task: task.id, at: open.at, ...(later || verdictSaid || waiting.has(key) ? { settled: true } : {}) };
  });
};

// undelivered: [{ task, at, settled }] from undeliveredForHealth
const checkUndelivered = ({ undelivered = [], wokeMs, now }) => undelivered
  .filter((one) => one && one.task && !one.settled && Number.isFinite(ms(one.at)) && now - counted(ms(one.at), wokeMs) >= DELIVERY_GRACE_MS)
  .map((one) => ({ key: `undelivered:${keyOf(one.task) || one.task}`, kind: 'undelivered', level: 'bad', id: one.task, since: iso(ms(one.at)) }));

const labelsOf = (task) => (Array.isArray(task && task.labels) ? task.labels : []).map((label) => String(label).toLowerCase());
const isHeldTask = (task) => {
  const labels = labelsOf(task);
  return !task || task.status !== 'To Do' || task.deferred || HOLD_LABELS.some((label) => labels.includes(label)) || (labels.includes('visual') && !labels.includes('mockup-ok'));
};
// ready: the lines of «Ready now» (lib/scheduler/ready.js); tasks: state.tasks; waits: state.taskWaits; work: { paused, parallel, agents };
// running: the agents that count (lib/work-settings.js countAgents); load: machine.level
const checkReady = ({ ready = [], tasks = [], waits = {}, work = {}, running = 0, load = 'safe', atWork, wokeMs, now }) => {
  if (!atWork || work.paused || load === 'danger') return [];
  const limit = work.parallel ? Number(work.agents) || 1 : 1;
  if (running >= limit) return [];
  const byKey = new Map(tasks.filter(Boolean).map((task) => [keyOf(task.id), task]));
  const waiting = new Set(Object.keys(waits || {}).map(keyOf));
  return ready
    .filter((line) => line && line.action === 'start-build' && Number.isFinite(ms(line.readyAt)) && now - counted(ms(line.readyAt), wokeMs) >= READY_GRACE_MS)
    .filter((line) => !waiting.has(keyOf(line.item)) && !isHeldTask(byKey.get(keyOf(line.item))) && !byKey.get(keyOf(line.item))?.resultUndelivered)
    .map((line) => ({ key: `ready:${keyOf(line.item)}`, kind: 'ready', level: 'warn', id: line.item, since: line.readyAt }));
};

const checkSandbox = ({ sandboxed, startedMs }) => (sandboxed && Number.isFinite(startedMs) ? [{ key: 'sandbox', kind: 'sandbox', level: 'warn', since: iso(startedMs) }] : []);

// The server's own code folder was deleted (a plugin update). Nothing else is looked at then (server.js healthFacts).
const checkCodeGone = ({ codeGone, now }) => (codeGone ? [{ key: 'codeGone', kind: 'codeGone', level: 'bad', since: iso(now) }] : []);

// Every check over one set of facts. A check that throws takes only itself out.
const checkAll = (facts, onError = () => {}) => {
  if (facts.codeGone) return checkCodeGone(facts);
  const atWork = isAtWork(facts, facts.now);
  const all = [];
  for (const check of [checkWatcher, checkJanitor, checkGuards, checkUndelivered, checkReady, checkSandbox]) {
    try { all.push(...check({ ...facts, atWork })); } catch (e) { onError(check.name, e); }
  }
  return all;
};

// ---- holding, the feed line, and clearing ----
// open: { key: { seenAt, since, said } } (kept in <state>/health.json, so a restarted server neither says a problem twice nor waits again
// for one it already showed). Returns { open, shown, said }: shown are the problems held for HOLD_MS (with since: when it began, as the
// check knows it, else when it was first seen); said are the ones that showed now for the first time.
const track = (open, problems, now) => {
  const next = {};
  const shown = [], said = [];
  for (const problem of problems) {
    const before = open && open[problem.key];
    const seenAt = before && Number.isFinite(ms(before.seenAt)) ? ms(before.seenAt) : now;
    const began = Math.min(seenAt, Number.isFinite(ms(problem.since)) ? ms(problem.since) : seenAt);
    const held = now - seenAt >= HOLD_MS;
    const isNew = held && !(before && before.said);
    next[problem.key] = { seenAt: iso(seenAt), ...(held || (before && before.said) ? { said: true } : {}) };
    if (!held && !(before && before.said)) continue;
    const item = { ...problem, since: iso(began) };
    shown.push(item);
    if (isNew) said.push(item);
  }
  shown.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || String(a.key).localeCompare(String(b.key), 'en', { numeric: true }));
  return { open: next, shown, said };
};

// The feed line of a problem that just showed, in the project's language; info (a guard off on purpose) has none.
const FEED_TEXT = {
  codeGone: (language) => i18n.translate(language, 'server.health.codeGone'),
  watcher: (language) => i18n.translate(language, 'server.health.watcher'),
  undelivered: (language, id) => i18n.translate(language, 'server.health.undelivered', { id }),
  janitorFailed: (language) => i18n.translate(language, 'server.health.janitorFailed'),
  janitorLate: (language) => i18n.translate(language, 'server.health.janitorLate'),
  guardStale: (language) => i18n.translate(language, 'server.health.guardStale'),
  ready: (language, id) => i18n.translate(language, 'server.health.ready', { id }),
  sandbox: (language) => i18n.translate(language, 'server.health.sandbox'),
};
const feedLineOf = (item, language) => {
  if (item.level === 'info' || !FEED_TEXT[item.kind]) return null;
  return { kind: item.level === 'bad' ? 'warn' : 'info', ref: item.id || '', text: FEED_TEXT[item.kind](language, item.id || '') };
};

// The server's side: run() takes the facts, keeps the file, writes the feed lines and returns the list for /api/state.
// writes: false on a replay or reader instance (it computes, writes nothing). everyMs: how often the server runs it; a gap of more than
// twice that between two runs is the computer waking from sleep (wokeMs, kept for the checks above; a slow look only delays an alarm).
const createHealth = ({ stateDir, language = 'en', writes = true, everyMs = 15 * 1000, onError = (what, e) => console.error(`health: ${what} failed`, e && e.message) }) => {
  const file = path.join(stateDir, HEALTH_FILE);
  let open = readStateJsonOr(file, {}).open || {};
  let items = [];
  let lastRunMs = NaN;
  let wokeMs = NaN;
  const run = (facts) => {
    if (Number.isFinite(lastRunMs) && facts.now - lastRunMs > 2 * everyMs) wokeMs = facts.now;
    lastRunMs = facts.now;
    const result = track(open, checkAll({ ...facts, wokeMs }, onError), facts.now);
    const changed = JSON.stringify(result.open) !== JSON.stringify(open);
    open = result.open;
    items = result.shown;
    if (!writes) return items;
    if (changed) { try { writeJsonAtomic(file, { open }); } catch (e) { onError('write', e); } }
    for (const item of result.said) {
      const line = feedLineOf(item, language);
      if (!line) continue;
      // auto: the monitor wrote it, the owner was told nothing by the coordinator (lib/result-delivery.js does not count it)
      // routine: «ready» alone; every other line here warns of a fault, and the page never folds those
      try { appendFeedLine(path.join(stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: iso(facts.now), kind: line.kind, ref: line.ref, text: line.text, auto: true, ...(item.kind === 'ready' ? { routine: true } : {}) }); } catch (e) { onError('feed', e); }
    }
    return items;
  };
  return { run, items: () => items, wokeAt: () => wokeMs };
};

module.exports = {
  HOLD_MS, PRESENT_MS, WATCHER_GONE_MS, JANITOR_LATE_MS, DELIVERY_GRACE_MS, READY_GRACE_MS, HEALTH_FILE, KINDS,
  lastAtWork, isAtWork, undeliveredForHealth, checkWatcher, checkJanitor, checkGuards, checkUndelivered, checkReady, checkSandbox, checkAll, track, feedLineOf, createHealth,
};
