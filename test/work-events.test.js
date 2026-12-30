// TASK-637: the running work the monitor knows, compared pass by pass (lib/work-events.js), so a change wakes the coordinator. The
// night of 2026-12-29 replayed: a batch that left three branches out, a recorded wait no batch held, ready work nobody started.
const test = require('node:test');
const assert = require('node:assert/strict');
const { workPass, nowText, isSettled, holdsOf, leftOutOf, IDLE_STEPS_MS } = require('../plugin/monitor/lib/work-events');
const { lineOf, createWorkTail } = require('../plugin/monitor/lib/work-told');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const heartbeat = require('../plugin/monitor/lib/watcher-heartbeat');

const T0 = Date.parse('2026-12-29T05:00:00Z');
const at = (minutes) => new Date(T0 + minutes * 60000).toISOString();
const SHA = (n) => String(n).repeat(40).slice(0, 40);
const facts = (extra = {}) => ({ status: 'suggest', ready: [], idle: [], agents: { running: 0, limit: 4, paused: false }, load: { level: 'safe' }, gatesRunning: [], mergeRunning: false, waits: {}, creditStarts: [], failed: [], ...extra });
// one pass at minute m over the given input, after `prev`
const passAt = (prev, minutes, input = {}) => workPass(prev, { agents: [], checks: {}, autoGate: {}, waits: {}, facts: facts(), coordinatorSession: 'coord', autoGateOn: true, autoGateWhy: '', now: T0 + minutes * 60000, settings: { wakeOnStart: true }, ...input });
const kinds = (events) => events.map((event) => `${event.kind}${event.act ? '' : ':info'}`);

const KEY = `TASK-623:task-623@${SHA(1)} TASK-629:task-629@${SHA(2)} TASK-636:credit/task-636-e@${SHA(3)}`;
const ended = { key: KEY, tasks: ['TASK-623', 'TASK-636', 'TASK-629'], at: at(11), lane: 'remote', outcome: 'none', endedAt: at(11.1), merged: [], failed: [], left: ['TASK-623', 'TASK-636', 'TASK-629'], pending: [], leftWhy: { 'TASK-623': 'conflict: CONFLICT (content) in server.js' } };

test('the first pass takes what is there as known; nothing is told', () => {
  const { events, state } = passAt(null, 0, { autoGate: { tried: [ended] } });
  assert.deepEqual(events, []);
  assert.ok(state.at);
});

test('a batch that started and ended between two passes: its end and one line per branch it left out, all waking; told once per tip', () => {
  const first = passAt(null, 10).state;
  const { events, state } = passAt(first, 12, { autoGate: { running: null, tried: [ended] } });
  assert.deepEqual(kinds(events), ['batch-start:info', 'batch-end', 'left-out', 'left-out', 'left-out']);
  assert.match(events[1].text, /^none: merged -; failing -; left out TASK-623, TASK-636, TASK-629; the monitor does not try these branches again until one of them moves$/);
  assert.equal(events[2].text, 'TASK-623 task-623@1111111 conflicts with main: merge main into task-623, then it can be gated again');
  assert.ok(events.filter((event) => event.kind !== 'batch-start').every((event) => event.urgent));
  assert.deepEqual(passAt(state, 13, { autoGate: { tried: [ended] } }).events, [], 'once');
  const moved = { ...ended, key: KEY.replace(SHA(1), SHA(4)), at: at(14), endedAt: at(14.1), left: ['TASK-623'] };
  assert.deepEqual(passAt(state, 15, { autoGate: { tried: [ended, moved] } }).events.filter((event) => event.kind === 'left-out').map((event) => event.task), ['TASK-623'], 'a new tip is new');
});

test('a batch start wakes (wakeOnStart) and says its tips, its lane and the reviewed tasks it left out; off: info', () => {
  const first = passAt(null, 0).state;
  const run = { key: `TASK-635:task-635@${SHA(5)}`, tasks: ['TASK-635'], at: at(1), lane: 'local', skipped: [{ task: 'TASK-630', why: 'a review verdict is changes' }] };
  const input = { autoGate: { running: { key: run.key, tasks: run.tasks, startedAt: run.at }, tried: [run] }, facts: facts({ ready: [{ item: 'TASK-631', action: 'task-gate' }] }) };
  const { events } = passAt(first, 1, input);
  assert.deepEqual(kinds(events), ['batch-start']);
  assert.equal(events[0].text, 'TASK-635 task-635@5555555; lane local; not in it: TASK-630 (a review verdict is changes), TASK-631 (listed for the gate, not picked)');
  assert.deepEqual(kinds(passAt(first, 1, { ...input, settings: { wakeOnStart: false } }).events), ['batch-start:info']);
});

test('a gate alone: its start wakes with wakeOnStart, its pass and its fail wake; one inside a batch is said by the batch', () => {
  let state = passAt(null, 0).state;
  const running = { 'TASK-5': { task: 'TASK-5', result: 'running', lane: 'local', startedAt: at(1), commit: SHA(6) } };
  let out = passAt(state, 1, { checks: running });
  assert.deepEqual(kinds(out.events), ['gate-start']);
  assert.equal(out.events[0].text, 'TASK-5 gate started on 6666666, lane local');
  out = passAt(out.state, 2, { checks: { 'TASK-5': { ...running['TASK-5'], result: 'failed', finishedAt: at(2) } } });
  assert.deepEqual(kinds(out.events), ['gate-fail']);
  assert.equal(out.events[0].text, 'TASK-5 gate failed on 6666666, lane local');
  state = passAt(null, 0).state;
  const batch = { key: `TASK-5:task-5@${SHA(6)}`, tasks: ['TASK-5'], at: at(1) };
  out = passAt(state, 1, { checks: running, autoGate: { running: { key: batch.key, tasks: ['TASK-5'], startedAt: batch.at }, tried: [batch] } });
  assert.deepEqual(kinds(out.events), ['batch-start']);
});

test('an agent of another session or the credit wakes when it ends; one of the coordinator\'s own session is info', () => {
  const rows = (status) => [{ id: 'a', task: 'TASK-1', role: 'executor', status, session: 'other', startedAt: at(0) }, { id: 'b', task: 'TASK-2', role: 'reviewer', status, session: 'coord', startedAt: at(0) }, { id: 'c', task: 'TASK-3', role: 'executor', status, credit: true, startedAt: at(0) }];
  const first = passAt(null, 0, { agents: rows('working') }).state;
  const { events } = passAt(first, 1, { agents: rows('done') });
  assert.deepEqual(events.map((event) => [event.task, event.act]), [['TASK-1', true], ['TASK-2', false], ['TASK-3', true]]);
  assert.equal(events[2].text, 'TASK-3 executor done (Console credit)');
});

test('a wait "on checks" that no gate or batch holds becomes stale after 5 minutes, once; a running gate holds it; paused says nothing', () => {
  const waits = { 'TASK-634': { on: 'checks', at: at(0), why: 'goes into the next batch' } };
  let state = passAt(null, 0, { waits }).state;
  assert.deepEqual(passAt(state, 4, { waits }).events, []);
  const out = passAt(state, 5, { waits });
  assert.deepEqual(kinds(out.events), ['wait-stale']);
  assert.equal(out.events[0].text, 'TASK-634 waits "on checks" (recorded 05:00 UTC: goes into the next batch) but no gate or batch runs or is queued for it since 05:00 UTC: clear the wait or record what really holds it');
  assert.deepEqual(out.state.stale.map((one) => one.task), ['TASK-634']);
  assert.deepEqual(passAt(out.state, 6, { waits }).events, [], 'once per wait');
  state = passAt(null, 0, { waits }).state;
  const gate = { 'TASK-9': { task: 'TASK-9', result: 'running', startedAt: at(1) } };
  state = passAt(state, 1, { waits, checks: gate }).state;
  assert.deepEqual(passAt(state, 5, { waits, checks: gate }).events.filter((e) => e.kind === 'wait-stale'), [], 'held while a gate runs');
  const queued = passAt(passAt(null, 0, { waits }).state, 6, { waits, facts: facts({ ready: [{ item: 'TASK-634', action: 'task-gate' }] }), autoGateWhy: 'a gate ended a moment ago' });
  assert.deepEqual(queued.events.filter((e) => e.kind === 'wait-stale'), [], 'the monitor gates it in its next batch');
  const paused = passAt(passAt(null, 0, { waits }).state, 6, { waits, facts: facts({ agents: { running: 0, limit: 4, paused: true } }) });
  assert.deepEqual(paused.events, []);
});

test('ready work while nothing runs: told at 5, then 15, 30, 60, 60 minutes later; anything running starts it over; a sleep is not counted', () => {
  const input = { facts: facts({ ready: [{ item: 'TASK-630', action: 'start-fix' }] }) };
  let state = passAt(null, 0, input).state;
  const told = [];
  for (let minute = 1; minute <= 175; minute += 1) {
    const out = passAt(state, minute, input);
    state = out.state;
    for (const event of out.events) told.push(minute);
  }
  assert.deepEqual(told, [5, 20, 50, 110, 170]);
  assert.deepEqual(IDLE_STEPS_MS.map((step) => step / 60000), [5, 15, 30, 60]);
  const busy = passAt(state, 176, { ...input, agents: [{ id: 'x', status: 'working', task: 'TASK-1', session: 'coord' }] });
  assert.equal(busy.state.idle, null, 'starts over');
  // a computer asleep for 3 hours: one line after it wakes, not one per missed step
  let quiet = passAt(null, 0, input).state;
  quiet = passAt(quiet, 1, input).state;
  const woke = passAt(quiet, 181, input);
  assert.deepEqual(woke.events, [], 'the sleep is not idle time');
  assert.equal(kinds(passAt(woke.state, 185, input).events).join(), 'idle');
  assert.match(passAt(woke.state, 185, input).events[0].text, /^1 ready and nothing of the project runs for 5 min: TASK-630 fix$/);
});

test('a task waiting with a recorded wait is no idle work, unless that wait is stale; a reviewed branch counts only when autoGate will not take it', () => {
  const waits = { 'TASK-630': { on: 'checks', at: at(0) } };
  const input = { waits, facts: facts({ ready: [{ item: 'TASK-630', action: 'start-fix' }], waits }) };
  let state = passAt(null, 0, input).state;
  for (let minute = 1; minute <= 9; minute += 1) state = passAt(state, minute, input).state;
  const out = passAt(state, 10, input);
  assert.deepEqual(kinds(out.events), ['idle'], 'stale at 5, then idle 5 minutes later');
  const gateInput = (why) => ({ facts: facts({ ready: [{ item: 'TASK-7', action: 'task-gate' }] }), autoGateWhy: why });
  // the server passes at least once a minute; a longer gap is a sleep
  const until = (given, last) => { let kept = passAt(null, 0, given).state; const all = []; for (let minute = 1; minute <= last; minute += 1) { const one = passAt(kept, minute, given); kept = one.state; all.push(...one.events); } return all; };
  assert.deepEqual(until(gateInput('a gate ended a moment ago'), 6), []);
  assert.deepEqual(kinds(until(gateInput('tried already: TASK-7'), 6)), ['idle']);
});

test('the night of 2026-12-29: by 05:12 the batch end and its three left-outs, by 05:16 the stale wait, then idle', () => {
  const waits = { 'TASK-634': { on: 'checks', at: '2026-12-29T03:03:00.000Z', why: 'goes into the next batch after the running one' } };
  const ready = facts({ ready: [{ item: 'TASK-630', action: 'start-fix' }, { item: 'TASK-618', action: 'start-review' }], waits });
  const base = { waits, facts: ready, autoGateWhy: `tried already: TASK-623, TASK-636, TASK-629` };
  let state = passAt(null, 10, { ...base, autoGate: { running: { key: KEY, tasks: ended.tasks, startedAt: at(11) }, tried: [{ ...ended, outcome: undefined, endedAt: undefined }] }, waits: {} }).state;
  const timeline = [];
  for (let minute = 11.5; minute <= 40; minute += 0.5) {
    const out = passAt(state, minute, { ...base, autoGate: { running: null, tried: [ended] } });
    state = out.state;
    for (const event of out.events.filter((e) => e.act)) timeline.push([minute, event.kind]);
  }
  assert.deepEqual(timeline.slice(0, 5), [[11.5, 'batch-end'], [11.5, 'left-out'], [11.5, 'left-out'], [11.5, 'left-out'], [11.5, 'wait-stale']]);
  assert.deepEqual(timeline.slice(5), [[16.5, 'idle'], [31.5, 'idle']]);
  const now = nowText(state, { autoGate: { running: null }, facts: ready });
  assert.equal(now, 'no gate or batch runs; no agent works; ready: TASK-630 fix, TASK-618 review; waits that hold no more: TASK-634 on checks');
});

test('settled: a stale wait cleared since, an idle spell that ended; holdsOf and leftOutOf', () => {
  const waits = { 'TASK-1': { on: 'checks', at: at(0) } };
  const out = passAt(passAt(null, 0, { waits }).state, 6, { waits });
  const event = out.events[0];
  assert.equal(isSettled(event, out.state), false);
  assert.equal(isSettled(event, passAt(out.state, 7, { waits: {} }).state), true);
  assert.deepEqual(holdsOf('TASK-1', { autoGate: { running: { key: 'k', tasks: ['TASK-1'] } } }), { holds: true, why: 'the running batch holds it' });
  const no = holdsOf('TASK-623', { autoGate: { tried: [ended] }, facts: facts(), autoGateOn: true });
  assert.equal(no.holds, false);
  assert.match(no.why, /^no gate or batch runs, and «Ready now» does not list TASK-623 for the gate; the last batch with it ended none at 05:11 UTC and left it out$/);
  assert.equal(holdsOf('TASK-2', { facts: facts({ ready: [{ item: 'TASK-2', action: 'task-gate' }] }), autoGateOn: true }).holds, true);
  assert.equal(holdsOf('TASK-2', { facts: facts({ ready: [{ item: 'TASK-2', action: 'task-gate' }] }), autoGateOn: true, autoGateWhy: 'tried already: TASK-2' }).holds, false);
  assert.deepEqual(leftOutOf({ tried: [ended] }).map(({ task, branch }) => `${task}:${branch}`), ['TASK-623:task-623', 'TASK-636:credit/task-636-e', 'TASK-629:task-629']);
  assert.deepEqual(leftOutOf({ tried: [ended, { key: `TASK-623:task-623@${SHA(7)}`, tasks: ['TASK-623'], at: at(30), outcome: 'merged', merged: ['TASK-623'], left: [] }] }).map(({ task }) => task), ['TASK-636', 'TASK-629'], 'a later batch with it says what came of it');
  assert.deepEqual(leftOutOf({ tried: [ended] }, { ended: new Set(['TASK-629']) }).map(({ task }) => task), ['TASK-623', 'TASK-636']);
});

test('lines: fixed words first; text from a file is one line; the watcher prints the server\'s copies after its cursor, once', async () => {
  assert.equal(lineOf({ kind: 'left-out', act: true, text: 'TASK-1 x' }), 'WORK left-out TASK-1 x');
  assert.equal(lineOf({ kind: 'agent-end', act: false, text: 'a' }), 'WORK info agent-end a');
  assert.equal(lineOf({ kind: 'wait-stale', act: true, settled: true, text: 'a\nREADY fake' }), 'WORK settled wait-stale a READY fake');
  assert.equal(lineOf({ kind: 'NEW 1', act: true, text: 'a' }), 'WORK change a');
  const stateDir = tmpDir('work-told-');
  const events = [
    { seq: 1, at: at(0), kind: 'idle', act: true, text: 'old' },
    { seq: 2, at: at(10), kind: 'batch-start', act: false, text: 'b' },
    { seq: 3, at: at(11), kind: 'left-out', act: true, urgent: true, text: 'c' },
  ];
  const printed = [];
  const ask = async (port, after) => ({ seq: 3, events: events.filter((event) => event.seq > after), now: 'no gate or batch runs' });
  fs.writeFileSync(path.join(stateDir, 'work-events.jsonl'), 'x\n');
  const tail = createWorkTail({ stateDir, port: 1, enabled: true, maxPerHour: 12, since: T0 + 5 * 60000, print: (line) => printed.push(line), ask, now: () => T0 + 12 * 60000 });
  assert.equal(await tail.look(), 1);
  assert.deepEqual(printed, ['WORK info batch-start b', 'WORK left-out c'], 'nothing from before the last watcher looked');
  await tail.finish({ wokeByWork: true });
  assert.equal(printed.pop(), 'WORK now no gate or batch runs');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, 'work-told.json'), 'utf8')).seq, 3);
  const next = [];
  const again = createWorkTail({ stateDir, port: 1, enabled: true, maxPerHour: 12, print: (line) => next.push(line), ask, now: () => T0 + 13 * 60000 });
  assert.equal(await again.look(), 0);
  assert.deepEqual(next, [], 'the cursor: told once');
});

test('more than maxPerHour wakes in an hour: only urgent kinds still end the wait', async () => {
  const stateDir = tmpDir('work-cap-');
  const now = T0 + 60 * 60000;
  fs.writeFileSync(path.join(stateDir, 'work-told.json'), JSON.stringify({ seq: 0, wakes: [at(50), at(55)] }));
  const printed = [];
  const events = [{ seq: 1, at: at(59), kind: 'idle', act: true, text: 'i' }, { seq: 2, at: at(59), kind: 'gate-fail', act: true, urgent: true, text: 'g' }];
  const tail = createWorkTail({ stateDir, port: 1, enabled: true, maxPerHour: 2, print: (line) => printed.push(line), ask: async () => ({ seq: 2, events, now: '' }), now: () => now });
  assert.equal(await tail.look(), 1);
  assert.match(printed[0], /^WORK folded 2 wakes in the last hour/);
  assert.deepEqual(printed.slice(1), ['WORK info idle i', 'WORK gate-fail g']);
});

test('a gate of a task whose batch ended is a gate alone: its fail wakes (the follow-up of a left-out branch)', () => {
  const batch = { key: `TASK-1:task-1@${SHA(1)}`, tasks: ['TASK-1'], at: at(0.5), outcome: 'none', endedAt: at(1), merged: [], failed: [], left: ['TASK-1'], pending: [] };
  let state = passAt(null, 0).state;
  state = passAt(state, 2, { autoGate: { tried: [batch] } }).state;
  const gate = { task: 'TASK-1', result: 'running', lane: 'local', startedAt: at(60), commit: SHA(2) };
  let out = passAt(state, 60, { autoGate: { tried: [batch] }, checks: { 'TASK-1': gate } });
  assert.deepEqual(kinds(out.events), ['gate-start']);
  out = passAt(out.state, 61, { autoGate: { tried: [batch] }, checks: { 'TASK-1': { ...gate, result: 'failed', finishedAt: at(61) } } });
  assert.deepEqual(kinds(out.events), ['gate-fail']);
  // one that started while the batch ran is the batch's
  const inside = { ...gate, startedAt: at(0.7) };
  const during = passAt(passAt(null, 0, { checks: { 'TASK-1': inside } }).state, 2, { autoGate: { tried: [batch] }, checks: { 'TASK-1': { ...inside, result: 'failed' } } });
  assert.deepEqual(kinds(during.events).filter((kind) => kind.startsWith('gate')), []);
});

test('task ids are compared whole: a batch of TASK-1 does not hide a gate of TASK-10, nor hold TASK-10', () => {
  const run = { key: `TASK-1:task-1@${SHA(1)}`, tasks: ['TASK-1'], at: at(1) };
  const autoGate = { running: { key: run.key, tasks: ['TASK-1'], startedAt: run.at }, tried: [run] };
  const gate = { 'TASK-10': { task: 'TASK-10', result: 'running', startedAt: at(2), commit: SHA(3) } };
  const out = passAt(passAt(null, 0).state, 2, { autoGate, checks: gate });
  assert.deepEqual(kinds(out.events), ['batch-start', 'gate-start']);
  assert.equal(holdsOf('TASK-10', { autoGate: { running: autoGate.running } }).holds, false);
  assert.equal(holdsOf('TASK-1', { checks: gate }).holds, true, 'another gate may be a batch the coordinator runs');
});

test('while a batch of other tasks runs, the refusal says that batch does not hold the task', () => {
  const running = { key: `TASK-2:task-2@${SHA(2)}`, tasks: ['TASK-2'], startedAt: at(0) };
  const gates = { 'TASK-2': { task: 'TASK-2', result: 'running', startedAt: at(0) } };
  const answer = holdsOf('TASK-3', { autoGate: { running }, checks: gates, facts: facts(), autoGateOn: true });
  assert.equal(answer.holds, false);
  assert.match(answer.why, /^the running batch \(TASK-2\) does not hold it, and «Ready now» does not list TASK-3 for the gate$/);
});

test('with no coordinator session known (the role line off, no watcher heard), a row of a session is info; a credit run still wakes', () => {
  const rows = (status) => [{ id: 'a', task: 'TASK-1', role: 'executor', status, session: 's1', startedAt: at(0) }, { id: 'c', task: 'TASK-3', role: 'executor', status, credit: true, startedAt: at(0) }];
  const first = passAt(null, 0, { agents: rows('working'), coordinatorSession: '' }).state;
  const { events } = passAt(first, 1, { agents: rows('done'), coordinatorSession: '' });
  assert.deepEqual(events.map((event) => [event.task, event.act]), [['TASK-1', false], ['TASK-3', true]]);
  // the watcher's heartbeat names its session, which the server takes when the role line is off
  const stateDir = tmpDir('work-session-');
  heartbeat.beat(stateDir, { session: 'abc-123' });
  assert.equal(heartbeat.watcherSession(stateDir), 'abc-123');
  heartbeat.markExited(stateDir);
  assert.equal(heartbeat.watcherSession(stateDir), 'abc-123', 'kept after the watcher ended');
  heartbeat.beat(stateDir, { session: 'bad id; rm' });
  assert.equal(heartbeat.watcherSession(stateDir), '');
});

test('a queued gate that starts is the same gate: no second start, no false failure; its real end is told', () => {
  const queued = { task: 'TASK-5', result: 'running', phase: 'queued', lane: 'local', queuedAt: at(1), commit: SHA(6) };
  let out = passAt(passAt(null, 0).state, 1, { checks: { 'TASK-5': queued } });
  assert.deepEqual(kinds(out.events), ['gate-start']);
  const started = { task: 'TASK-5', result: 'running', lane: 'local', queuedAt: at(1), startedAt: at(3), commit: SHA(6) };
  const running = passAt(out.state, 3, { checks: { 'TASK-5': started } });
  assert.deepEqual(running.events, []);
  // verify.js's finished record has neither startedAt nor queuedAt
  const finished = (result) => ({ 'TASK-5': { task: 'TASK-5', result, lane: 'local', commit: SHA(6), finishedAt: at(9) } });
  assert.deepEqual(kinds(passAt(running.state, 9, { checks: finished('passed') }).events), ['gate-end']);
  assert.deepEqual(kinds(passAt(running.state, 9, { checks: finished('failed') }).events), ['gate-fail']);
  // one that never got its turn
  assert.deepEqual(kinds(passAt(out.state, 9, { checks: finished('failed') }).events), ['gate-fail']);
  assert.match(passAt(running.state, 9, { checks: {} }).events[0].text, /ended with no result/);
});

test('a gate run again between two passes is no failure: an info line for the earlier run, the new one starts', () => {
  const gate = (n, minute) => ({ MAIN: { task: 'MAIN', result: 'running', lane: 'local', startedAt: at(minute), commit: SHA(n) } });
  const first = passAt(passAt(null, 0).state, 1, { checks: gate(1, 1) });
  const { events } = passAt(first.state, 2, { checks: gate(2, 2) });
  assert.deepEqual(kinds(events), ['gate-start', 'gate-end:info']);
  assert.match(events[1].text, /a newer run replaced it/);
});

// TASK-647 (R27): a gate that was killed leaves its record at "running" until the janitor corrects it.
test('the record of a dead gate counts as no running gate: idle and stale waits are still told, and it holds nothing', () => {
  const checks = { 'TASK-5': { task: 'TASK-5', result: 'running', lane: 'local', startedAt: at(0), commit: SHA(6) } };
  const gateRunning = () => false;
  const ready = facts({ ready: [{ item: 'TASK-9', action: 'start-build' }] });
  const input = { checks, gateRunning, facts: ready, waits: { 'TASK-5': { on: 'checks', at: at(0), why: 'its gate' } } };
  let out = passAt(passAt(null, 0, input).state, 4, input);
  out = passAt(out.state, 9, input);
  assert.deepEqual(kinds(out.events).sort(), ['idle', 'wait-stale']);
  assert.match(nowText(out.state, { facts: ready }), /no gate or batch runs/);
  assert.equal(holdsOf('TASK-5', { checks, gateRunning }).holds, false);
  assert.equal(holdsOf('TASK-5', { checks, gateRunning: () => true }).holds, true);
});

test('TASK-664: a batch end names the picked clicks still open on what it merged, and asks to close each with a message', () => {
  const first = passAt(null, 10).state;
  const merged = { ...ended, outcome: 'merged', merged: ['TASK-623', 'TASK-629'], left: ['TASK-636'] };
  const openClicks = { 'TASK-623': ['d8f1589df9bbb255 decide decision-367'], 'TASK-636': ['aaaaaaaaaaaaaaaa decide decision-1'] };
  const { events } = passAt(first, 12, { autoGate: { tried: [merged] }, openClicks });
  const end = events.find((event) => event.kind === 'batch-end');
  assert.match(end.text, /open clicks on what merged: d8f1589df9bbb255 decide decision-367 \(TASK-623\); close each with monitor_request_close and a message/);
  assert.doesNotMatch(end.text, /decision-1\b/, 'a task left out is not merged');
  assert.doesNotMatch(passAt(passAt(null, 10).state, 12, { autoGate: { tried: [merged] } }).events.find((event) => event.kind === 'batch-end').text, /open clicks/);
});
