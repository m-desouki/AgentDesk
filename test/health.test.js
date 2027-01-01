// The health list (lib/health.js, TASK-535): each check appears, stays silent while it has held for less than a minute, and clears by
// itself; one feed line when a problem shows; and the cases where the owner's rule "no false alarm" keeps it silent. Then the page's
// side: the list in the one alert strip, with the time each problem began. Every fact here is made up; nothing reads the live server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { tmpDir } = require('./helpers');
const health = require('../plugin/monitor/lib/health');
const i18n = require('../plugin/monitor/i18n');

const { HOLD_MS, checkAll, track, createHealth, undeliveredForHealth } = health;
const NOW = Date.parse('2026-12-27T12:00:00Z');
const MIN = 60 * 1000;
const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();

// A calm project: the server up for two hours, a coordinator at work (the owner wrote 2 minutes ago), the watcher alive, the janitor
// fine, nothing open. Each test changes only what it is about.
const calm = (more = {}) => ({
  now: NOW,
  startedMs: NOW - 120 * MIN,
  ownerSeen: { at: at(2) },
  nudges: {},
  watcher: { alive: true, graceLeftMs: 0 },
  lastSeenMs: NOW - 10 * 1000,
  janitor: { on: true, running: false, last: { at: at(5), result: 'ok' }, lastOkAt: at(5) },
  config: {},
  env: {},
  gitHookStale: false,
  undelivered: [],
  ready: [],
  tasks: [],
  waits: {},
  work: { paused: false, parallel: true, agents: 3 },
  running: 0,
  load: 'safe',
  sandboxed: false,
  ...more,
});
const kindsOf = (facts) => checkAll(facts).map((problem) => `${problem.level}:${problem.kind}${problem.id ? `:${problem.id}` : ''}`);

// appear, hold and clear through the tracker, the way the server runs it every 15 seconds
const shownAfter = (factsAt) => {
  let open = {};
  const seen = [];
  for (const minutes of [0, 0.5, 1, 1.5]) {
    const now = NOW + minutes * MIN;
    const result = track(open, checkAll({ ...factsAt(now), now }), now);
    open = result.open;
    seen.push(result.shown.map((item) => item.kind));
  }
  return seen;
};
const lifecycle = (name, problemFacts, kind) => {
  test(`${name}: silent for its first minute, then shown, and gone by itself when it is over`, () => {
    const seen = shownAfter(() => problemFacts);
    assert.deepEqual(seen.slice(0, 2), [[], []], 'held for less than a minute: nothing is shown');
    assert.ok(seen[2].includes(kind) && seen[3].includes(kind), 'held for a minute: shown');
    const shown = track({}, checkAll(problemFacts), NOW);
    const later = track(track(shown.open, checkAll(problemFacts), NOW + HOLD_MS).open, checkAll(calm({ now: NOW + 2 * MIN })), NOW + 2 * MIN);
    assert.deepEqual(later.shown.map((item) => item.kind), [], 'over: it leaves the list');
    assert.deepEqual(later.open, {}, 'and nothing of it is kept');
  });
};

test('a calm project has nothing on the list', () => {
  assert.deepEqual(kindsOf(calm()), []);
});

// ---- the button watcher ----
const watcherGone = calm({ watcher: { alive: false, graceLeftMs: 0 }, lastSeenMs: NOW - 20 * MIN });
lifecycle('the button watcher down', watcherGone, 'watcher');
test('the button watcher: red, since its last beat', () => {
  const [problem] = checkAll(watcherGone);
  assert.deepEqual([problem.level, problem.kind, problem.since], ['bad', 'watcher', at(20)]);
});
test('the button watcher: the gap between two batches is no alarm', () => {
  // it ended normally a moment ago and is being armed again (lib/watcher-heartbeat.js exit grace)
  assert.deepEqual(kindsOf(calm({ watcher: { alive: false, exited: true, graceLeftMs: 90 * 1000 }, lastSeenMs: NOW - 30 * 1000 })), []);
  // the grace is over, but it has been gone for less than 5 minutes
  assert.deepEqual(kindsOf(calm({ watcher: { alive: false, exited: true, graceLeftMs: 0 }, lastSeenMs: NOW - 3 * MIN })), []);
});
test('the button watcher: no coordinator session at work (the owner away) says nothing', () => {
  assert.deepEqual(kindsOf({ ...watcherGone, ownerSeen: {}, nudges: {} }), [], 'nothing on record');
  assert.deepEqual(kindsOf({ ...watcherGone, ownerSeen: { at: at(31) } }), [], 'the last message 31 minutes ago');
  // only /agentdesk:status was typed: a quiet turn is nobody at work
  assert.deepEqual(kindsOf({ ...watcherGone, ownerSeen: {}, nudges: { sessions: { s1: { turn: { at: at(1), quiet: true } } } } }), []);
  // a turn of a session (a background result came in) counts as work
  assert.deepEqual(kindsOf({ ...watcherGone, ownerSeen: {}, nudges: { sessions: { s1: { turn: { at: at(1) } } } } }), ['bad:watcher']);
});

// ---- the janitor ----
const janitorFailing = calm({ janitor: { on: true, running: false, last: { at: at(3), result: 'failed', reason: 'x' }, lastOkAt: at(40) } });
lifecycle('the janitor failing', janitorFailing, 'janitorFailed');
const janitorLate = calm({ janitor: { on: true, running: false, last: { at: at(45), result: 'ok' }, lastOkAt: at(45) } });
lifecycle('the janitor not run', janitorLate, 'janitorLate');
test('the janitor: off by the owner is not "failed", and a failure for a short while is no alarm', () => {
  assert.deepEqual(kindsOf(calm({ janitor: { on: false, running: false, last: { at: at(300), result: 'failed' }, lastOkAt: '' } })), [], 'turned off');
  assert.deepEqual(kindsOf(calm({ janitor: null })), [], 'a server that runs no janitor');
  assert.deepEqual(kindsOf(calm({ janitor: { on: true, running: false, last: { at: at(1), result: 'refused' }, lastOkAt: at(12) } })), [], 'one bad run after a good one 12 minutes ago');
  assert.deepEqual(kindsOf(calm({ janitor: { on: true, running: true, last: { at: at(50), result: 'failed' }, lastOkAt: at(90) } })), [], 'a run is under way');
  assert.deepEqual(kindsOf(calm({ startedMs: NOW - 10 * MIN, janitor: { on: true, running: false, last: null, lastOkAt: '' } })), [], 'a server that just started');
  assert.deepEqual(kindsOf(janitorFailing), ['warn:janitorFailed']);
  assert.deepEqual(kindsOf(janitorLate), ['warn:janitorLate']);
});

// ---- the guards ----
lifecycle('the git guard from another version', calm({ gitHookStale: true }), 'guardStale');
test('a guard off on purpose is info, never red; the stale git guard is amber', () => {
  assert.deepEqual(kindsOf(calm({ config: { editGuard: { enabled: false }, resultGuard: { enabled: true }, coordinatorReminders: { enabled: false } } })), ['info:guardOff', 'info:guardOff']);
  assert.deepEqual(checkAll(calm({ env: { AGENTDESK_LOAD_GUARD: 'off' } })).map((problem) => [problem.level, problem.name]), [['info', 'loadGuard']]);
  assert.deepEqual(kindsOf(calm({ gitHookStale: true })), ['warn:guardStale']);
  assert.deepEqual(kindsOf(calm({ config: { editGuard: { enabled: true } } })), []);
});

// ---- results not delivered ----
const undelivered = (more = {}) => calm({ undelivered: [{ task: 'TASK-41', at: at(15) }, { task: 'TASK-42', at: at(12) }], ...more });
lifecycle('results not delivered', undelivered(), 'undelivered');
test('results not delivered: red, one per task; under a few minutes, or settled, is no alarm', () => {
  assert.deepEqual(kindsOf(undelivered()), ['bad:undelivered:TASK-41', 'bad:undelivered:TASK-42']);
  assert.deepEqual(kindsOf(calm({ undelivered: [{ task: 'TASK-41', at: at(4) }] })), [], 'handed back 4 minutes ago');
  assert.deepEqual(kindsOf(calm({ undelivered: [{ task: 'TASK-41', at: at(40), settled: true }] })), [], 'settled');
  // with nobody at work it is still true: the result is waiting for the owner when they come back
  assert.deepEqual(kindsOf(undelivered({ ownerSeen: {} })), ['bad:undelivered:TASK-41', 'bad:undelivered:TASK-42']);
});
test('results not delivered: what counts as settled', () => {
  const open = new Map([['TASK-41', { agentId: 'a-rev', at: at(20) }]]);
  const tasks = [{ id: 'TASK-41', status: 'In Progress' }];
  const rows = (more) => ({ r1: { id: 'r1', agentId: 'a-rev', role: 'reviewer', task: 'TASK-41', status: 'done', startedAt: at(40), ...more } });
  assert.deepEqual(undeliveredForHealth({ undelivered: open, tasks, rows: rows() }), [{ task: 'TASK-41', at: at(20) }], 'nothing done since');
  assert.equal(undeliveredForHealth({ undelivered: open, tasks, rows: rows({ verdict: 'pass', verdictAt: at(19) }) })[0].settled, true, 'a reviewer whose verdict was relayed');
  assert.equal(undeliveredForHealth({ undelivered: open, tasks, rows: rows({ verdict: 'pass', verdictAt: at(30), resumedAt: at(25) }) })[0].settled, undefined, 'a verdict from before the reviewer was resumed does not count');
  const fix = { f1: { id: 'f1', agentId: 'a-fix', role: 'executor', task: 'TASK-41', status: 'done', startedAt: at(10) } };
  assert.equal(undeliveredForHealth({ undelivered: open, tasks, rows: { ...rows(), ...fix } })[0].settled, true, 'a newer run on the task');
  const working = { w1: { id: 'w1', agentId: 'a-w', role: 'executor', task: 'TASK-041', status: 'working', startedAt: at(60) } };
  assert.equal(undeliveredForHealth({ undelivered: open, tasks, rows: { ...rows(), ...working } })[0].settled, true, 'an agent at work on it (TASK-041 is TASK-41)');
  assert.equal(undeliveredForHealth({ undelivered: open, tasks, rows: rows(), waits: { 'TASK-41': { on: 'task', target: 'TASK-9' } } })[0].settled, true, 'a recorded wait');
  assert.deepEqual(undeliveredForHealth({ undelivered: new Map(), tasks, rows: rows() }), []);
});

// ---- ready tasks not started ----
const readyLine = (item, minutesAgo = 30, action = 'start-build') => ({ item, action, readyAt: at(minutesAgo) });
const readyTask = (id, more = {}) => ({ id, status: 'To Do', labels: [], ...more });
const readyFacts = (more = {}) => calm({ ready: [readyLine('TASK-43'), readyLine('TASK-48')], tasks: [readyTask('TASK-43'), readyTask('TASK-48')], ...more });
lifecycle('ready tasks not started', readyFacts(), 'ready');
test('ready tasks not started: amber, one per task', () => {
  assert.deepEqual(kindsOf(readyFacts()), ['warn:ready:TASK-43', 'warn:ready:TASK-48']);
});
test('ready tasks not started: silent while paused, at the agent limit, load in danger, or with nobody at work', () => {
  assert.deepEqual(kindsOf(readyFacts({ work: { paused: true, parallel: true, agents: 3 } })), [], 'paused');
  assert.deepEqual(kindsOf(readyFacts({ running: 3 })), [], 'three of three agents');
  assert.deepEqual(kindsOf(readyFacts({ work: { paused: false, parallel: false, agents: 3 }, running: 1 })), [], 'one at a time, and one runs');
  assert.deepEqual(kindsOf(readyFacts({ load: 'high' })), ['warn:ready:TASK-43', 'warn:ready:TASK-48'], 'a high load holds no start');
  assert.deepEqual(kindsOf(readyFacts({ load: 'danger' })), [], 'load in danger');
  assert.deepEqual(kindsOf(readyFacts({ ownerSeen: {} })), [], 'no coordinator session at work');
});
test('ready tasks not started: a task that waits on something recorded, or is held, is not "not started"', () => {
  const only = (task, more = {}) => kindsOf(readyFacts({ ready: [readyLine(task.id)], tasks: [task], ...more }));
  assert.deepEqual(only(readyTask('TASK-43'), { waits: { 'TASK-43': { on: 'release' } } }), [], 'monitor_task_wait');
  for (const label of ['needs-decision', 'later', 'hold', 'draft', 'mockup']) assert.deepEqual(only(readyTask('TASK-43', { labels: [label] })), [], label);
  assert.deepEqual(only(readyTask('TASK-43', { labels: ['visual'] })), [], 'a visual task without mockup-ok');
  assert.deepEqual(only(readyTask('TASK-43', { labels: ['visual', 'mockup-ok'] })), ['warn:ready:TASK-43'], 'a visual task with mockup-ok is ready');
  assert.deepEqual(only(readyTask('TASK-43', { deferred: true })), [], 'deferred by the owner');
  assert.deepEqual(only(readyTask('TASK-43', { status: 'In Progress' })), [], 'begun');
  assert.deepEqual(kindsOf(readyFacts({ ready: [readyLine('TASK-43', 5)] })), [], 'ready for only 5 minutes');
  assert.deepEqual(kindsOf(readyFacts({ ready: [readyLine('TASK-43', 30, 'merge')] })), [], 'a merge is not a task "not started"');
  assert.deepEqual(kindsOf(readyFacts({ ready: [readyLine('TASK-77')] })), [], 'a task the state does not know');
  assert.deepEqual(only({ ...readyTask('TASK-43'), resultUndelivered: { agentId: 'a1', at: at(60) } }), [], 'its result never reached the owner: nobody is offered to start it');
});

// ---- the sandbox ----
lifecycle('the server in the sandbox', calm({ sandboxed: true }), 'sandbox');
test('the server in the sandbox: amber, since the server started', () => {
  const [problem] = checkAll(calm({ sandboxed: true }));
  assert.deepEqual([problem.level, problem.kind, problem.since], ['warn', 'sandbox', at(120)]);
});

test('a check that throws takes only itself out', () => {
  const errors = [];
  const shown = checkAll({ ...calm({ sandboxed: true }), janitor: { get on() { throw new Error('boom'); } } }, (name) => errors.push(name));
  assert.deepEqual(shown.map((problem) => problem.kind), ['sandbox']);
  assert.deepEqual(errors, ['checkJanitor']);
});

// ---- the server's side: the file, the feed line, the clearing ----
test('one feed line per new problem, marked as the monitor\'s own; none again after a restart; again after it cleared and came back', () => {
  const stateDir = tmpDir('agentdesk-health-');
  const feed = () => (fs.existsSync(path.join(stateDir, 'feed.jsonl')) ? fs.readFileSync(path.join(stateDir, 'feed.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const problem = calm({ watcher: { alive: false, graceLeftMs: 0 }, lastSeenMs: NOW - 20 * MIN, undelivered: [{ task: 'TASK-41', at: at(15) }], config: { editGuard: { enabled: false } } });
  const first = createHealth({ stateDir, language: 'en', everyMs: MIN }); // runs here are a minute apart: no wake
  assert.deepEqual(first.run(problem), [], 'seen, not held yet');
  assert.deepEqual(feed(), []);
  const shown = first.run({ ...problem, now: NOW + HOLD_MS });
  assert.deepEqual(shown.map((item) => item.kind), ['watcher', 'undelivered', 'guardOff']);
  assert.deepEqual(feed().map((line) => [line.kind, line.ref, line.text, line.auto]), [
    ['warn', '', 'The button watcher is down: the coordinator did not re-arm it, so your clicks do not reach it. Type any message to the coordinator; if its session is closed, run /agentdesk:start', true],
    ['warn', 'TASK-41', 'TASK-41: its result came back from the agent and has not reached you', true],
  ], 'a guard off on purpose has no feed line');
  first.run({ ...problem, now: NOW + 2 * MIN });
  const again = createHealth({ stateDir, language: 'en', everyMs: MIN }); // a restarted server
  assert.deepEqual(again.run({ ...problem, now: NOW + 3 * MIN }).map((item) => item.kind), ['watcher', 'undelivered', 'guardOff'], 'shown at once: it held before');
  assert.equal(feed().length, 2, 'said once');
  assert.deepEqual(again.run(calm({ now: NOW + 4 * MIN })), [], 'cleared by itself');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, health.HEALTH_FILE), 'utf8')), { open: {} });
  again.run({ ...problem, now: NOW + 5 * MIN });
  again.run({ ...problem, now: NOW + 6 * MIN });
  assert.equal(feed().length, 4, 'back again: one new line each');
});

// ---- after the computer slept: the timers stood still, so no wait counts the sleep ----
// The server runs the list every 15 seconds; the sleep is a gap of two hours between two runs. Every fact still says what it said before
// the sleep (the janitor's last run, the watcher's last beat, a result, a ready task), as on a real wake.
const afterSleep = (before, more = {}) => {
  const it = createHealth({ stateDir: tmpDir('agentdesk-health-'), language: 'en', writes: false, everyMs: 15 * 1000 });
  it.run({ ...before, now: NOW });
  const woke = NOW + 120 * MIN;
  const shownAt = (minutes) => { let shown = []; for (let t = woke; t <= woke + minutes * MIN; t += 15 * 1000) shown = it.run({ ...before, ...more, ownerSeen: { at: new Date(t - MIN).toISOString() }, now: t }); return shown.map((item) => item.kind); };
  return { it, woke, shownAt };
};
test('after a sleep: the janitor that could not run while the computer slept is no alarm for 30 minutes after the wake', () => {
  const before = calm({ janitor: { on: true, running: false, last: { at: at(5), result: 'ok' }, lastOkAt: at(5) } });
  const { it, woke, shownAt } = afterSleep(before);
  assert.deepEqual(shownAt(10), [], 'ten minutes after the wake: silent, though the last run is 2 hours old');
  assert.equal(it.wokeAt(), woke, 'the gap was seen as a wake');
  assert.deepEqual(afterSleep(before).shownAt(32), ['janitorLate'], 'still no run 31 minutes after the wake: now it is said');
  const failing = calm({ janitor: { on: true, running: false, last: { at: at(1), result: 'failed' }, lastOkAt: at(20) } });
  assert.deepEqual(afterSleep(failing).shownAt(10), [], 'a failed run before the sleep waits its 30 minutes from the wake too');
});
test('after a sleep: the watcher, a result and a ready task count from the wake too', () => {
  const watcher = calm({ watcher: { alive: false, graceLeftMs: 0 }, lastSeenMs: NOW - MIN });
  assert.deepEqual(afterSleep(watcher).shownAt(4), [], 'the watcher has 5 minutes after the wake to beat again');
  assert.deepEqual(afterSleep(watcher).shownAt(7), ['watcher'], 'and is said when it does not');
  const result = calm({ undelivered: [{ task: 'TASK-41', at: at(2) }] });
  assert.deepEqual(afterSleep(result).shownAt(8), [], 'a result handed back just before the sleep');
  assert.deepEqual(afterSleep(result).shownAt(12), ['undelivered']);
  const ready = calm({ ready: [readyLine('TASK-43', 5)], tasks: [readyTask('TASK-43')] });
  assert.deepEqual(afterSleep(ready).shownAt(13), [], 'a task that became ready just before the sleep');
  assert.deepEqual(afterSleep(ready).shownAt(17), ['ready']);
});
test('runs 15 seconds apart are no wake', () => {
  const it = createHealth({ stateDir: tmpDir('agentdesk-health-'), language: 'en', writes: false, everyMs: 15 * 1000 });
  for (let t = NOW; t < NOW + 5 * MIN; t += 15 * 1000) it.run(calm({ now: t }));
  assert.ok(!Number.isFinite(it.wokeAt()));
  it.run(calm({ now: NOW + 4 * MIN + 45 * 1000 + 29 * 1000 }));
  assert.ok(!Number.isFinite(it.wokeAt()), 'a run late by less than twice the interval is none either');
});

test('a replay or reader instance computes the list and writes nothing', () => {
  const stateDir = tmpDir('agentdesk-health-');
  const reader = createHealth({ stateDir, language: 'en', writes: false });
  reader.run(calm({ sandboxed: true }));
  assert.deepEqual(reader.run(calm({ sandboxed: true, now: NOW + HOLD_MS })).map((item) => item.kind), ['sandbox']);
  assert.deepEqual(fs.readdirSync(stateDir), []);
});

test('since: when the problem began, as its check knows it, else when it was first seen', () => {
  const first = track({}, checkAll(calm({ sandboxed: true, ready: [readyLine('TASK-43', 40)], tasks: [readyTask('TASK-43')] })), NOW);
  const held = track(first.open, checkAll(calm({ now: NOW + HOLD_MS, sandboxed: true, ready: [readyLine('TASK-43', 41)], tasks: [readyTask('TASK-43')] })), NOW + HOLD_MS);
  assert.deepEqual(held.shown.map((item) => [item.kind, item.since]), [['ready', at(41)], ['sandbox', at(120)]]);
  const noTime = track({ x: {} }, [{ key: 'x', kind: 'watcher', level: 'bad', since: '' }], NOW);
  assert.deepEqual(track(noTime.open, [{ key: 'x', kind: 'watcher', level: 'bad', since: '' }], NOW + HOLD_MS).shown[0].since, at(0));
});

// ---- the page: the same strip, one list ----
const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const { computeAlerts, verdictOf, countedAlerts } = vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ computeAlerts, verdictOf, countedAlerts })`);
const translate = (lang) => (name, vars) => i18n.translate(lang, name, vars);
const alertTextIn = (lang) => vm.runInNewContext(`${between('const failedWork = (role) =>', 'const ALERT_ICON')}; alertText`,
  { tx: translate(lang), txn: (name, n, vars) => i18n.plural(lang, name, n, vars), FAIL_TEXT: {}, WORKER_STATUS: { failed: 'Failed' }, isolated: String, problemWords: String, creditWhy: String });

test('the page: the health list joins the one alert strip, red first, each with the time it began; the header counts them', () => {
  const items = [
    { key: 'watcher', kind: 'watcher', level: 'bad', since: at(12) },
    { key: 'undelivered:TASK-41', kind: 'undelivered', level: 'bad', id: 'TASK-41', since: at(51) },
    { key: 'undelivered:TASK-42', kind: 'undelivered', level: 'bad', id: 'TASK-42', since: at(40) },
    { key: 'janitor', kind: 'janitorFailed', level: 'warn', since: at(1560) },
    { key: 'ready:TASK-43', kind: 'ready', level: 'warn', id: 'TASK-43', since: at(42) },
    { key: 'ready:TASK-48', kind: 'ready', level: 'warn', id: 'TASK-48', since: at(30) },
    { key: 'sandbox', kind: 'sandbox', level: 'warn', since: at(8) },
    { key: 'guard:editGuard', kind: 'guardOff', level: 'info', name: 'editGuard', since: at(120) },
    { key: 'other', kind: 'notAKind', level: 'bad', since: at(1) },
  ];
  const failedRow = { id: 'TASK-46', step: 2, state: 'fail', gate: 'TASK-46', since: at(34) };
  const alerts = computeAlerts({ rows: [failedRow], now: NOW, health: items });
  const en = alertTextIn('en');
  assert.deepEqual(JSON.parse(JSON.stringify(alerts.map((alert) => [alert.level, alert.kind, en(alert), alert.since]))), [
    ['bad', 'stepFailed', 'TASK-46 · Failed', at(34)],
    ['bad', 'watcher', 'The button watcher is down: the coordinator did not re-arm it, so your clicks do not reach it. Type any message to the coordinator; if its session is closed, run /agentdesk:start', at(12)],
    ['bad', 'undelivered', '2 results not delivered: TASK-41, TASK-42 came back from their agents and have not reached you', at(51)],
    ['warn', 'janitorFailed', 'The janitor is not working: its runs fail', at(1560)],
    ['warn', 'ready', '2 ready tasks have not started: TASK-43, TASK-48', at(42)],
    ['warn', 'sandbox', 'The monitor server was started inside the command sandbox (sandbox): some commands will not work', at(8)],
    ['info', 'guardOff', 'The edit guard (editGuard) is off, set so on purpose', at(120)],
  ]);
  assert.equal(verdictOf(alerts), 'bad');
  assert.equal(verdictOf(computeAlerts({ now: NOW, health: [items.at(-2)] })), 'ok', 'a guard off on purpose alone leaves the header healthy');
  assert.equal(verdictOf(computeAlerts({ now: NOW, health: [items.at(-2), items[6]] })), 'warn', 'beside a real problem it does not change the colour');
  assert.equal(countedAlerts(computeAlerts({ now: NOW, health: [items.at(-2), items[6]] })).length, 1, 'nor the number');
  const ar = alertTextIn('ar');
  assert.equal(ar(alerts[2]), 'نتيجتان لم تسلما: TASK-41، TASK-42 عادتا من مساعديهما ولم تصلا إليك');
  assert.equal(ar(alerts[1]), 'مراقب الأزرار متوقف: المنسق لم يعد تشغيله، فنقراتك لا تصل إليه. اكتب أي رسالة للمنسق، وإن كانت جلسته مغلقة شغل /agentdesk:start');
  assert.equal(en(computeAlerts({ now: NOW, health: [items[4]] })[0]), '1 ready task has not started: TASK-43');
  assert.deepEqual(computeAlerts({ now: NOW }).length, 0, 'no list, no line');
});

test('the page: the lines that existed before keep their words and now carry when they began', () => {
  const gate = { id: 'MAIN', result: 'failed', finishedAt: at(20), commit: 'abc1234', fail: 2 };
  const [alert] = computeAlerts({ now: NOW, gatesRecent: [gate], mainHead: 'abc1234' });
  assert.deepEqual([alert.kind, alert.since], ['gateFailed', at(20)]);
  const [problem] = computeAlerts({ now: NOW, problems: [{ key: 'p1', source: 'server', at: at(9) }] });
  assert.equal(problem.since, at(9));
});
