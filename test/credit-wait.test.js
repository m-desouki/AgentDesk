// Work on Console credit while the service or the way to it fails (lib/credit-wait.js, lib/credit-service.js): it is no failed task, it waits and
// tries again by itself, and the limit holds all the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { waitFor, sleep, git, makeProject } = require('./helpers');
const { lookAtService } = require('../plugin/monitor/lib/credit-reach');
const { WAITS, MAX_WAITS, MAX_LOOKS, serviceEnd, mayHideAnswer, reasonOf, pauseMs } = require('../plugin/monitor/lib/credit-wait');
const { resumePromptOf } = require('../plugin/monitor/lib/credit-review');
const { reserveFor, writerOf } = require('../plugin/monitor/lib/credit-models');
const { creditFacts } = require('../plugin/monitor/lib/scheduler/service');
const spend = require('../plugin/monitor/lib/credit-spend');
const claims = require('../plugin/monitor/lib/credit-claims');
const { homeEnv, newRun, newOn } = require('./support/credit-work');

const SONNET = reserveFor('sonnet', writerOf('sonnet').capUsd);
const inPlan = (plan) => (t, more = {}) => { const made = newRun(t, 'done', { model: 'sonnet', ...more }); made.tools.plan(plan); return made; };
const recordOf = ({ project, env }) => spend.readCredit(project.root, env);
const waiting = (made) => waitFor(async () => (await made.service.state()).runs.find((run) => run.waits), { what: 'a task that waits', timeoutMs: 60000, progress: () => claudes(made) });
const claudes = ({ tools }) => tools.calls('claude').length;
// A clock that the test moves, and pauses as in earnest.
const clock = () => { const at = { ms: Date.now() }; return { now: () => at.ms, pass: (ms) => { at.ms += ms; } }; };

test('what an end of the service is called, from the facts of claude, else from its words', () => {
  const of = (facts) => serviceEnd({ status: null, ...facts });
  for (const status of [408, 429, 500, 502, 503, 529]) assert.equal(of({ status }), 'overloaded', String(status));
  for (const code of ['connection_failed', 'request_timeout', 'unexpected_response']) assert.equal(of({ code }), 'network', code);
  for (const text of ['API Error: Connection error.', 'API Error: Request timed out.', 'API Error: Unable to connect to API (ConnectionRefused)', 'API Error: fetch failed: ENOTFOUND']) assert.equal(of({ text }), 'network', text);
  assert.deepEqual([of({ stop: 'refusal' }), of({ text: 'API Error: Opus\'s safeguards flagged this message' })], ['declined', 'declined']);
  for (const facts of [{ status: 400, text: 'Request timed out' }, { status: 404 }, { status: 403 }, { text: 'something else' }, { text: 'tool failed: write EPIPE' }, { text: 'the database said ECONNREFUSED' }, { text: 'Connection refused by the proxy of the project' }, {}]) assert.equal(of(facts), '', JSON.stringify(facts));
});

const NO_TOKENS = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
const ONE = { ...NO_TOKENS, input_tokens: 300, output_tokens: 1 };
test('free only with proof for the whole run; whatever is missing or unclear may hide an answer', () => {
  const hides = (facts) => mayHideAnswer({ ended: 'network', text: 'x (ENOTFOUND)', retries: [], usage: NO_TOKENS, answers: [], isAborted: false, ...facts });
  assert.deepEqual([hides({}), hides({ retries: [{ status: null, error: 'ECONNREFUSED' }, { status: null, error: 'ENOTFOUND' }] })], [false, false]);
  for (const facts of [{ retries: [{ status: null, error: 'unknown' }] }, { retries: [{ status: null, error: 'undefined' }] }, { retries: [{ status: null, error: 'ECONNRESET' }, { status: null, error: 'ENOTFOUND' }] }, { retries: [{ status: 529, error: 'overloaded' }] },
    { text: 'x (ECONNRESET)' }, { text: 'Request timed out' }, { usage: undefined }, { usage: { input_tokens: 0 } }, { usage: ONE }, { answers: [ONE] }, { isAborted: true }]) assert.equal(hides(facts), true, JSON.stringify(facts));
  const busy = (facts) => hides({ ended: 'overloaded', text: 'x', ...facts });
  assert.deepEqual([busy({}), busy({ retries: [{ status: 529, error: 'overloaded' }] }), busy({ usage: { ...ONE, output_tokens: 20 }, answers: [ONE] })], [false, false, false], 'finished answers are counted already');
  for (const facts of [{ usage: ONE }, { usage: { ...ONE, input_tokens: 600 }, answers: [ONE] }, { isAborted: true }, { usage: undefined }, { retries: [{ status: null, error: 'unknown' }] }]) assert.equal(busy(facts), true, JSON.stringify(facts));
});

test('a reason is one short clean line, whoever wrote it', () => {
  assert.equal(reasonOf(' a\u202e b\u2066\n\u0007c\u2028d '), 'a b c d');
  assert.equal(reasonOf('x'.repeat(999)).length, 300);
  assert.equal(reasonOf(`k sk-ant-api03-${'Fake_Key-0123456789abcdef'.repeat(3)}`).includes('Fake_Key'), false);
});

test('the pauses grow, up to an hour, and end', () => {
  const minutes = Array.from({ length: MAX_WAITS }, (_, i) => pauseMs(i + 1) / 60000);
  assert.deepEqual(minutes, [1, 2, 5, 10, 20, 30, 60, 60, 60, 60, 60, 60]);
});

test('a run: which end it has, what it counts, and its reason without the key, on one short line', async (t) => {
  const end = async (plan) => { const { run } = inPlan(plan)(t); return run.done; };
  const offline = await end({ service: 'offline' });
  assert.deepEqual([offline.outcome, offline.basis, offline.spentUsd > 0.5, offline.worktree], ['network', 'highest', true, ''], 'claude tried more than once, and its events do not say why');
  for (const service of ['offlineOnce', 'offlineNamed']) { const one = await end({ service }); assert.deepEqual([one.outcome, one.spentUsd, one.basis], ['network', 0, 'reported'], service); }
  for (const service of ['cutThenOffline', 'resetThenOffline']) { const one = await end({ service }); assert.deepEqual([one.outcome, one.spentUsd > 0.5, one.basis], ['network', true, 'highest'], service); }
  for (const service of ['begunThenOverloaded', 'cutThenOverloaded']) { const one = await end({ service }); assert.deepEqual([one.outcome, one.spentUsd > 0.5, one.basis], ['overloaded', true, 'highest'], service); }
  const cut = await end({ service: 'cut' });
  assert.deepEqual([cut.outcome, cut.basis, cut.spentUsd > 0.5, cut.spentUsd <= SONNET], ['network', 'highest', true, true], 'an answer may have been on its way');
  const overloaded = await end({ service: 'overloaded' });
  assert.deepEqual([overloaded.outcome, overloaded.status, overloaded.spentUsd], ['overloaded', 529, 0]);
  const declined = await end({ service: 'declined' });
  assert.deepEqual([declined.outcome, /safeguards flagged/.test(declined.reason)], ['declined', true]);
  const odd = await end({ service: 'odd', leak: true });
  assert.deepEqual([odd.outcome, odd.status, odd.reason], ['error', 400, 'API Error: 400 something odd ***']);
  assert.equal(JSON.stringify([offline, cut, odd]).includes('Fake_Key'), false);
});

test('the time of a run was up while claude still tried to reach the service: that is the service, and one whole answer is counted', async (t) => {
  // the stop comes only once the run has heard claude: an event after the retries here, the answer itself in the second case
  const heard = async (more) => {
    let isHeard = false;
    const { run } = inPlan(more.plan || {})(t, { ...more.run, onEvent: () => { isHeard = true; } });
    await waitFor(() => isHeard, { what: 'claude to be heard', timeoutMs: 60000 });
    return run;
  };
  const run = await heard({ plan: { service: 'hanging' } });
  run.stop('timeout');
  const result = await run.done;
  assert.deepEqual([result.outcome, result.basis, result.spentUsd > 0.5], ['network', 'highest', true]);
  const slow = await heard({ run: { extraEnv: { FAKE_PLAN: 'hang' } } });
  slow.stop('timeout');
  assert.equal((await slow.done).outcome, 'timeout', 'one that was answered was only slow');
});

test('what a run had changed when the service cut it off is committed, and the next one can go on from it', async (t) => {
  const { run, project } = inPlan({ service: 'cut', partial: 'half.txt' })(t);
  const result = await run.done;
  assert.deepEqual([result.outcome, result.changed, Boolean(result.tip)], ['network', ['half.txt'], true]);
  assert.equal(git(result.worktree, 'status', '--porcelain'), '');
  assert.equal(git(project.root, 'show', `${result.branch}:half.txt`), 'half');
});

test('settings changed before the service failed still count as off limits', async (t) => {
  const { run } = inPlan({ service: 'cut', partial: '.env' })(t);
  assert.deepEqual([(await run.done).outcome, (await run.done).tip], ['off-limits', '']);
});

test('offline: nothing runs or is set aside in the pause, no other task starts, and it goes on by itself with the same yes', async (t) => {
  const time = clock();
  const made = await newOn(t, { tasks: ['TASK-1', 'TASK-2'], atOnce: 2, now: time.now, pauseOf: pauseMs });
  await made.call('stop', {}); // the plan below comes first
  await waitFor(async () => !(await made.service.state()).runs.some((run) => run.phase === 'working'), { what: 'nothing at work' });
  const asked = made.tools.asked().length;
  made.list.splice(0, 9, 'TASK-3', 'TASK-4');
  made.tools.plan({ service: 'offline' });
  await made.call('setting', { enabled: true });
  await waiting(made);
  await waitFor(async () => !recordOf(made).reservedUsd, { what: 'nothing set aside' });
  const calls = claudes(made);
  await sleep(400);
  assert.equal(claudes(made), calls, 'no try before the pause is over');
  const state = await made.service.state();
  assert.deepEqual([state.isReady, state.stopped, state.service.kind, state.reservedUsd], [true, '', 'network', 0]);
  assert.match(creditFacts(made.service.beside()).consoleCredit.join('\n'), /connection to Claude's service failed, so work on Console credit waits and tries again by itself.*do not ask the owner/);
  time.pass(61 * 1000);
  const longer = await waitFor(async () => { const { service } = await made.service.state(); return service.until !== state.service.until && service; }, { what: 'one more try, and a longer pause' });
  assert.deepEqual([claudes(made), Date.parse(longer.until) - time.now()], [calls + 1, 2 * 60 * 1000], 'one of the two went first');
  made.tools.plan({});
  time.pass(6 * 60 * 1000);
  await waitFor(async () => (await made.service.state()).runs.filter((run) => ['TASK-3', 'TASK-4'].includes(run.task) && run.phase === 'ended' && run.outcome === 'done').length === 2, { what: 'both tasks done', timeoutMs: 60000 });
  const after = await made.service.state();
  assert.deepEqual([after.service, after.stopped, made.tools.asked().length], [null, '', asked + 1], 'one window for the one yes');
  assert.equal(after.runs.find((run) => run.task === 'TASK-3').status, undefined);
});

test('a build that was cut off goes on in its folder, a review comes after it, and all of it is one task whose costs add up', async (t) => {
  const time = clock();
  const made = await newOn(t, { tasks: [], now: time.now, pauseOf: () => 300 });
  made.tools.plan({ service: 'cut', partial: 'half.txt' });
  made.list.push('TASK-1');
  const wait = await waiting(made);
  made.tools.plan({});
  time.pass(301);
  const [run] = await made.ended(1);
  assert.deepEqual([run.id, run.outcome, run.verdict, run.files], [wait.id, 'done', 'good', 2]);
  const record = recordOf(made).runs;
  assert.deepEqual(record.map(({ kind, outcome }) => [kind, outcome]), [['build', 'network'], ['build', 'done'], ['review', 'done']]);
  assert.deepEqual([record[1].of, record[0].files], [record[0].id, 2]);
  assert.ok(Math.abs(run.spentUsd - record.reduce((sum, one) => sum + one.spentUsd, 0)) < 1e-6);
  const second = made.tools.calls('claude')[1].input;
  assert.match(second, /^Go on with the task below/);
  assert.equal(/ECONNRESET|API Error/.test(made.tools.calls('claude').map(({ input }) => input).join()), false, 'the words of the error are in no prompt');
});

test('a review and a fix that were cut off come again, the same round, and are not failures', async (t) => {
  for (const serviceFor of ['review', 'fix']) {
    const time = clock();
    const made = await newOn(t, { tasks: [], now: time.now, pauseOf: () => 300 });
    made.tools.plan({ service: 'overloaded', serviceFor, reviews: ['changes'] });
    if (serviceFor === 'review') made.tools.plan({ service: 'overloaded', serviceFor });
    made.list.push('TASK-1');
    await waiting(made);
    made.tools.plan(serviceFor === 'fix' ? { reviews: ['changes'] } : {});
    time.pass(301);
    const [run] = await made.ended(1);
    assert.deepEqual([run.outcome, run.verdict, run.notReviewed], ['done', 'good', undefined], serviceFor);
    const cutOff = recordOf(made).runs.filter((one) => one.outcome === 'overloaded');
    assert.deepEqual([cutOff.length > 0, cutOff.every((one) => one.kind === serviceFor && one.status === 529), recordOf(made).stopped], [true, true, '']);
  }
});

test('the tries end: then the task has failed, the work on the credit is not stopped, and the task does not begin again', async (t) => {
  const made = await newOn(t, { tasks: [], pauseOf: () => 0 });
  made.tools.plan({ service: 'overloaded' });
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  await sleep(300);
  const { runs, stopped, tried } = recordOf(made);
  assert.deepEqual([run.outcome, run.status, runs.length, stopped, tried], ['overloaded', 529, MAX_WAITS + 1, '', ['TASK-1']]);
  assert.match(run.reason, /529 Overloaded/);
  assert.equal((await made.service.state()).isReady, true);
  assert.equal(made.lines.at(-1).text.includes('529'), true);
});

test('the limit is never passed, however often the connection is lost after money was spent', async (t) => {
  const made = await newOn(t, { tasks: ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4', 'TASK-5'], atOnce: 3, pauseOf: () => 0, plan: 'done' });
  made.tools.plan({ service: 'cut', partial: 'half.txt' });
  let most = 0;
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const { spentUsd, reservedUsd, capUsd } = recordOf(made);
    most = Math.max(most, spentUsd + reservedUsd);
    assert.ok(spentUsd + reservedUsd <= capUsd + 1e-6, `${spentUsd} + ${reservedUsd}`);
    if (!(await made.service.state()).runs.some((run) => run.phase === 'working') && spentUsd > 5) break;
    await sleep(20);
  }
  assert.ok(most > 5 && most <= 10 + 1e-6, String(most));
});

test('a try that broke off frees its place: the credit does not stand still until a restart', async (t) => {
  const broken = { on: false };
  const readTask = async (id) => { if (broken.on) { broken.on = false; throw new Error('the task could not be read'); } return { id, title: 'x', description: 'y', status: 'To Do', labels: ['credit-ok'] }; };
  const time = clock();
  const made = await newOn(t, { tasks: [], readTask, now: time.now, pauseOf: () => 300 });
  made.tools.plan({ service: 'offline' });
  made.list.push('TASK-1');
  await waiting(made);
  made.tools.plan({});
  broken.on = true;
  time.pass(301);
  await waitFor(() => !broken.on, { what: 'the try that breaks off' });
  made.list.splice(0, 1, 'TASK-2');
  await waitFor(async () => (await made.service.state()).runs.some((run) => run.task === 'TASK-2' && run.outcome === 'done'), { what: 'another task' });
});

test('the reason of an error is cleaned again when it is read back', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ service: 'odd' });
  made.list.push('TASK-1');
  await waitFor(async () => (await made.service.state()).runs.some((run) => run.phase === 'ended'), { what: 'an end' });
  await made.service.close();
  const file = path.join(made.project.stateDir, 'credit-errors.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const one of Object.values(all)) one.reason = 'odd\u202e\nrest\u0007 end';
  fs.writeFileSync(file, JSON.stringify(all));
  const next = await newOn(t, { tasks: [], project: made.project, env: made.env });
  assert.equal((await next.service.state()).runs.find((run) => run.outcome === 'error').reason, 'odd rest end');
});

test('a stop, turning it off and the monitor\'s end stop the waiting at once', async (t) => {
  for (const [how, isTried] of [[(made, run) => made.call('stop', { run: run.id }), true], [(made) => made.call('stop', {}), false], [(made) => made.call('setting', { enabled: false }), false], [(made) => made.service.close(), false]]) {
    const made = await newOn(t, { tasks: [], pauseOf: () => 60 * 60 * 1000 });
    made.tools.plan({ service: 'offline' });
    made.list.push('TASK-1');
    const run = await waiting(made);
    const calls = claudes(made);
    await how(made, run);
    await made.service.settled();
    assert.deepEqual([(await made.service.state()).runs[0].phase, recordOf(made).reservedUsd, recordOf(made).tried.includes('TASK-1')], ['ended', 0, isTried]);
    assert.equal(made.rows().some((row) => row.status === 'working'), false);
    await sleep(150);
    assert.equal(claudes(made), calls);
  }
});

test('what must stop at once still does: a refused key after a pause ends it, and nothing tries again', async (t) => {
  const time = clock();
  const made = await newOn(t, { tasks: [], now: time.now, pauseOf: () => 300 });
  made.tools.plan({ service: 'offline' });
  made.list.push('TASK-1');
  await waiting(made);
  made.now.FAKE_PLAN = 'badkey';
  made.tools.plan({});
  time.pass(301);
  const [run] = await made.ended(1);
  const calls = claudes(made);
  await sleep(300);
  assert.deepEqual([run.outcome, recordOf(made).stopped, (await made.service.state()).isReady, claudes(made)], ['bad-key', 'bad-key', false, calls]);
});

test('the record: a run again only right after one that the service cut off, of the same kind and round, and not without end', () => {
  const env = homeEnv(); const { root } = makeProject();
  spend.changeCredit(root, { enabled: true, capUsd: 100 }, env);
  const take = (id, kind, of, round = 0) => spend.reserve(root, { id, task: 'TASK-1', model: 'sonnet', reserveUsd: 1, agreedUsd: 100, kind, of, round }, env);
  const end = (id, outcome, more) => spend.settle(root, id, { spentUsd: 0.1, basis: 'reported', outcome, ...more }, env);
  const isChain = (e) => e.code === 'chain';
  take('b0', 'build', ''); assert.throws(() => take('b1', 'build', 'b0'), isChain, 'the first is still at work');
  end('b0', 'error'); assert.throws(() => take('b1', 'build', 'b0'), isChain, 'an error of the work is none of the service');
  const { root: other } = makeProject();
  spend.changeCredit(other, { enabled: true, capUsd: 100 }, env);
  const again = (id, kind, of, round = 0) => spend.reserve(other, { id, task: 'TASK-1', model: 'sonnet', reserveUsd: 1, agreedUsd: 100, kind, of, round }, env);
  const over = (id, outcome) => spend.settle(other, id, { spentUsd: 0.1, basis: 'reported', outcome }, env);
  again('b0', 'build', ''); over('b0', 'network');
  assert.throws(() => again('r', 'review', 'b0'), isChain);
  for (let i = 1; i <= MAX_WAITS; i += 1) { again(`b${i}`, 'build', 'b0'); assert.equal(over(`b${i}`, WAITS[i % 2]), '', 'never a stop'); }
  assert.throws(() => again('more', 'build', 'b0'), isChain);
  assert.ok(Math.abs(spend.readCredit(other, env).spentUsd - 0.1 * (MAX_WAITS + 1)) < 1e-6, 'every try counts');
});

test('the text of the next prompt says that a run was cut off, and nothing of the error', () => {
  const text = resumePromptOf({ id: 'TASK-1', title: 'x' }, '+half');
  assert.match(text, /cut off by a lost connection/);
  assert.match(text, /----- diff [0-9a-f]{24} begins -----\n\+half/);
  assert.equal(resumePromptOf({ id: 'TASK-1', title: 'x' }, '').includes('----- diff'), false);
});

// A server of its own that is killed with force while the task waits.
const SERVER = `const { createCreditService } = require(process.argv[1] + '/plugin/monitor/lib/credit-service'); const { createConsoleKey } = require(process.argv[1] + '/plugin/monitor/lib/console-key');
  const [, , root, stateDir, dir] = process.argv; const env = process.env; const path = require('path'); const at = (name) => path.join(dir, name);
  const service = createCreditService({ root, repo: root, stateDir, worktreesDir: path.join(root, 'worktrees'), base: 'main', language: 'en', env, claude: at('claude'), lookMs: 50, reach: async () => 'yes', pauseOf: () => 3600000,
    consoleKey: createConsoleKey({ root, env, platform: 'darwin', programs: { security: at('security'), osascript: at('osascript') } }), work: () => ({ paused: false }), post: () => {},
    findTasks: async () => ({ fit: ['TASK-1'], unlabelled: 0, builds: 1 }), readTask: async (id) => ({ id, title: 'x', description: 'y', status: 'To Do', labels: ['credit-ok'] }) });
  service.handle('setting', { enabled: true }, { hasCookie: true }); setInterval(() => {}, 1000);`;
test('a server killed during a pause: nothing stays set aside, what was spent counts, and after a new yes the task goes on or its work waits', async (t) => {
  for (const partial of ['', 'half.txt']) {
    const made = await newOn(t, { tasks: [] });
    await made.service.close();
    made.tools.plan({ service: 'cut', ...(partial && { partial }) });
    const child = spawn(process.execPath, ['-e', SERVER, path.join(__dirname, '..'), made.project.root, made.project.stateDir, made.tools.dir], { env: { ...process.env, ...made.env }, stdio: 'ignore' });
    t.after(() => { try { child.kill('SIGKILL'); } catch { /* over */ } });
    const isWaiting = () => { try { return made.rows().some((row) => row.step === 'Waiting'); } catch { return false; } }; // no row was written yet
    await waitFor(isWaiting, { what: 'the task waits', timeoutMs: 30000 });
    const before = recordOf(made);
    assert.deepEqual([before.reservedUsd, before.spentUsd > 0], [0, true]);
    child.kill('SIGKILL');
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => { child.on('exit', resolve); });
    made.tools.plan({});
    const next = await newOn(t, { tasks: ['TASK-1'], project: made.project, env: made.env });
    assert.ok(recordOf(next).spentUsd >= before.spentUsd, 'the money stays counted');
    if (partial) {
      await sleep(400);
      assert.deepEqual([next.started().length, next.service.beside().left.map(({ task, outcome }) => [task, outcome])], [0, [['TASK-1', 'network']]], 'its folder waits for somebody');
    } else await waitFor(async () => (await next.service.state()).runs.some((run) => run.task === 'TASK-1' && run.outcome === 'done'), { what: 'the task begins anew and is done' });
    assert.ok(recordOf(next).spentUsd + recordOf(next).reservedUsd <= 10);
  }
});

// ---- the look before a start (lib/credit-reach.js) ----
const MINUTE = 60 * 1000;
// answer.now: what the look finds. looks: when, in minutes since the first one, and with which settings
const line = (time, first = 'no') => { const answer = { now: first, looks: [], envs: [] }; return { answer, reach: async (env) => { answer.looks.push(time.now()); answer.envs.push(env); return answer.now; } }; };
const lookedAt = ({ looks }) => looks.map((at) => Math.round((at - looks[0]) / MINUTE));
const passed = async (time, answer, until) => { while (time.now() < until) { const { length } = answer.looks; time.pass(MINUTE); await sleep(answer.looks.length > length ? 0 : 5); } };

test('offline from the start for hours: claude is not started, nothing is counted or set aside, and the task starts by itself when the service is back', async (t) => {
  const time = clock(); const { answer, reach } = line(time);
  const made = await newOn(t, { tasks: ['TASK-1'], now: time.now, pauseOf: pauseMs, reach, lookMs: 10 });
  const isLooked = (count) => waitFor(() => answer.looks.length >= count, { what: `look ${count}` });
  await isLooked(1);
  for (const minutes of [1, 2, 5, 10, 20, 30, 60, 60, 60, 60, 60, 60, 60, 60, 60]) {
    const { length } = answer.looks;
    await waitFor(async () => Date.parse((await made.service.state()).service?.until) === answer.looks.at(-1) + minutes * MINUTE, { what: `a pause of ${minutes} minutes` });
    time.pass(minutes * MINUTE - 1000); await sleep(40);
    assert.equal(answer.looks.length, length, 'no look before its time');
    time.pass(1000); await isLooked(length + 1);
  }
  const { service, runs, isReady, stopped } = await made.service.state(); const { spentUsd, reservedUsd, tried, runs: record } = recordOf(made);
  assert.deepEqual([service.kind, runs.length, isReady, stopped, spentUsd, reservedUsd, tried, record.length, claudes(made)], ['network', 0, true, '', 0, 0, [], 0, 0], 'more looks than a task has pauses, and the task has not even begun');
  assert.deepEqual(made.service.beside().next, ['TASK-1'], 'it waits, kept for the credit');
  assert.match(creditFacts(made.service.beside()).consoleCredit.join('\n'), /connection to Claude's service failed.*tries again by itself/);
  answer.now = 'yes'; time.pass(60 * MINUTE);
  const [run] = await made.ended(1);
  assert.deepEqual([run.task, run.outcome, (await made.service.state()).service], ['TASK-1', 'done', null]);
});

test('the connection goes between two steps: the review waits without a run, uses up no pause of the task, and comes when the service is back', async (t) => {
  const time = clock(); const { answer, reach } = line(time, 'yes');
  const made = await newOn(t, { tasks: [], now: time.now, pauseOf: pauseMs, reach: async (env) => (claudes(made) ? reach(env) : 'yes'), lookMs: 10 });
  answer.now = 'no'; made.list.push('TASK-1');
  const run = await waiting(made); const spent = recordOf(made).spentUsd;
  await passed(time, answer, time.now() + 15 * 60 * MINUTE);
  const now = recordOf(made);
  assert.ok(answer.looks.length > MAX_WAITS, String(answer.looks.length));
  assert.deepEqual([claudes(made), now.spentUsd, now.reservedUsd, now.runs.length, (await made.service.state()).service.kind], [1, spent, 0, 1, 'network']);
  answer.now = 'yes'; time.pass(61 * MINUTE);
  const [ended] = await made.ended(1);
  assert.deepEqual([ended.id, ended.outcome, ended.verdict, ended.notReviewed], [run.id, 'done', 'good', undefined]);
});

test('a task that waits and is given to the owner to decide does not begin, and begins once the label is off', async (t) => {
  const labels = ['credit-ok'];
  const readTask = async (id) => ({ id, title: 'x', description: 'y', status: 'To Do', labels: [...labels] });
  const time = clock();
  const made = await newOn(t, { tasks: [], readTask, now: time.now, pauseOf: () => 300 });
  made.tools.plan({ service: 'offlineOnce' }); made.list.push('TASK-1');
  await waiting(made);
  labels.push('needs-decision'); made.tools.plan({});
  time.pass(301);
  await waitFor(async () => !(await made.service.state()).runs.some((run) => run.phase === 'working'), { what: 'the task lets go' });
  const calls = claudes(made); await sleep(400);
  assert.deepEqual([claudes(made), recordOf(made).tried], [calls, []]);
  labels.pop();
  await waitFor(async () => (await made.service.state()).runs.some((run) => run.outcome === 'done'), { what: 'the task is done', timeoutMs: 30000 });
});

// The labels of each task are the test's. comes: from which reading on: the 1st is the start, the 2nd comes when the build has ended.
const labelled = async (t, options = {}) => {
  const labels = {}; const reads = {};
  const readTask = async (id) => {
    reads[id] = (reads[id] || 0) + 1;
    const { comes = 0, list = [] } = labels[id] || {};
    return { id, title: 'x', description: 'y', status: 'To Do', ...options.details?.[id], labels: ['credit-ok', ...(reads[id] >= comes ? list : [])] };
  };
  return { labels, ...await newOn(t, { tasks: [], ...options, readTask }) };
};
const runOf = async (made, task) => (await made.service.state()).runs.find((run) => run.task === task);
const heldAt = (made, task) => waitFor(async () => { const run = await runOf(made, task); return run?.waits?.kind === 'owner' && run; }, { what: `${task} waits for the owner` });

test('a label put on while the build runs stops nothing, holds the review and the fix without money or a place, and they go on once it is off', async (t) => {
  for (const [label, kind] of [['needs-decision', 'review'], ['later', 'fix']]) {
    const made = await labelled(t, {});
    made.tools.plan(kind === 'fix' ? { reviews: ['changes'], fix: 'done' } : {});
    made.labels['TASK-1'] = { list: [label], comes: kind === 'fix' ? 3 : 2 };
    made.list.push('TASK-1');
    const held = await heldAt(made, 'TASK-1');
    const record = recordOf(made); const calls = claudes(made);
    assert.deepEqual([record.reservedUsd, record.runs.at(-1).outcome, held.phase, held.outcome], [0, 'done', 'working', 'done'], 'the run at work ended well');
    assert.deepEqual([fs.existsSync(held.worktree), made.rows().at(-1).step, made.rows().at(-1).stepKind, made.rows().at(-1).status, made.rows().at(-1).hasWaited], [true, 'Waits for you', 'owner', 'working', true]);
    assert.match(creditFacts(made.service.beside()).consoleCredit.join('\n'), /TASK-1: its work on Console credit waits because a label holds the task/);
    // one task at once, and still another one is done meanwhile
    made.list.splice(0, 1, 'TASK-2');
    await waitFor(async () => (await runOf(made, 'TASK-2'))?.phase === 'ended', { what: 'another task', timeoutMs: 60000 });
    assert.equal(made.tools.calls('claude').slice(calls).some(({ input }) => input.includes('TASK-1')), false);
    delete made.labels['TASK-1'];
    const run = await waitFor(async () => { const one = await runOf(made, 'TASK-1'); return one.phase === 'ended' && one; }, { what: 'the task goes on', timeoutMs: 60000 });
    assert.deepEqual([run.id, run.outcome, run.verdict, run.notReviewed, recordOf(made).reservedUsd], [held.id, 'done', 'good', undefined, 0], label);
  }
});

test('two tasks whose label comes off at once go on one after the other', async (t) => {
  const made = await labelled(t, { atOnce: 2 });
  for (const id of ['TASK-1', 'TASK-2']) { made.labels[id] = { list: ['needs-decision'], comes: 2 }; made.list.push(id); }
  await heldAt(made, 'TASK-1'); await heldAt(made, 'TASK-2');
  await made.call('setting', { atOnce: 1 });
  let most = 0; const counting = setInterval(() => { most = Math.max(most, recordOf(made).runs.filter((run) => !run.outcome).length); }, 5);
  t.after(() => clearInterval(counting));
  for (const id of ['TASK-1', 'TASK-2']) delete made.labels[id];
  const runs = await made.ended(2);
  assert.deepEqual([runs.map((run) => run.verdict), most], [['good', 'good'], 1]);
});

test('a task held by a label ends its waiting when it is stopped, turned off or closed, and its work stays', async (t) => {
  const ends = { stop: (made, { id }) => made.call('stop', { run: id }), off: (made) => made.call('setting', { enabled: false }), closed: (made, run, details) => { details.status = 'Done'; } };
  for (const [name, end] of Object.entries(ends)) {
    const details = {};
    const made = await labelled(t, { details: { 'TASK-1': details } });
    made.labels['TASK-1'] = { list: ['hold'], comes: 2 }; made.list.push('TASK-1');
    const held = await heldAt(made, 'TASK-1'); const calls = claudes(made);
    await end(made, held, details);
    const [run] = await made.ended(1);
    assert.deepEqual([run.outcome, run.notReviewed, run.waits, fs.existsSync(held.worktree), claudes(made)], ['done', name === 'closed' ? 'changed' : 'stopped', undefined, true, calls], name);
  }
});

test('a task that is closed while its build runs, or in a pause, gets no other run, and its work stays', async (t) => {
  for (const [name, closed] of Object.entries({ done: { status: 'Done' }, archived: { archived: true } })) {
    let reads = 0;
    const made = await newOn(t, { tasks: ['TASK-1'], readTask: async (id) => { reads += 1; return { id, title: 'x', description: 'y', status: 'To Do', labels: ['credit-ok'], ...(reads > 1 ? closed : {}) }; } });
    const [run] = await made.ended(1);
    assert.deepEqual([run.outcome, run.notReviewed, run.waits, fs.existsSync(run.worktree), claudes(made), recordOf(made).reservedUsd], ['done', 'changed', undefined, true, 1, 0], name);
  }
  const details = {};
  const time = clock();
  const made = await labelled(t, { details: { 'TASK-1': details }, now: time.now, pauseOf: () => 300 });
  made.tools.plan({ service: 'cut', partial: 'half.txt' }); made.list.push('TASK-1');
  const { worktree } = await waitFor(async () => { const run = await runOf(made, 'TASK-1'); return run?.waits && run; }, { what: 'the pause' });
  const calls = claudes(made); details.status = 'Done'; made.tools.plan({});
  time.pass(301);
  await made.ended(1);
  assert.deepEqual([claudes(made), fs.existsSync(worktree)], [calls, true]);
});

test('once the label is off the task no longer says that it waits for the owner, also while the connection is looked at', async (t) => {
  let isAsked = false; let answer = () => {};
  t.after(() => answer('yes'));
  const made = await labelled(t, { reach: async () => (claudes(made) ? new Promise((resolve) => { isAsked = true; answer = resolve; }) : 'yes') });
  made.labels['TASK-1'] = { list: ['needs-decision'], comes: 2 }; made.list.push('TASK-1');
  await heldAt(made, 'TASK-1'); isAsked = false; delete made.labels['TASK-1'];
  await waitFor(() => isAsked, { what: 'the look' });
  assert.equal((await runOf(made, 'TASK-1')).waits, undefined);
  answer('yes');
  assert.equal((await made.ended(1))[0].verdict, 'good');
});

test('work that the service cut off waits for the owner too, and goes on from what was done', async (t) => {
  const time = clock();
  const made = await labelled(t, { now: time.now, pauseOf: () => 200 });
  made.tools.plan({ service: 'cut', partial: 'half.txt' }); made.labels['TASK-1'] = { list: ['needs-decision'], comes: 2 }; made.list.push('TASK-1');
  await waitFor(async () => (await runOf(made, 'TASK-1'))?.waits, { what: 'the pause' });
  made.tools.plan({});
  time.pass(201);
  await heldAt(made, 'TASK-1'); const calls = claudes(made);
  assert.equal((await made.service.state()).service, null, 'the service is not what it waits for');
  await sleep(500);
  assert.equal(claudes(made), calls);
  delete made.labels['TASK-1'];
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.verdict, run.files], ['done', 'good', 2]);
});

test('a row whose task waits holds the task for longer than a day', () => {
  const { stateDir } = makeProject(); fs.mkdirSync(stateDir, { recursive: true }); const old = new Date(Date.now() - 30 * 60 * MINUTE).toISOString();
  const file = path.join(stateDir, 'agents.json');
  fs.writeFileSync(file, JSON.stringify({ 'credit-ab': { id: 'credit-ab', status: 'working', task: 'TASK-1', credit: true, serverPid: 1, startedAt: old, stepAt: old, updatedAt: old } }));
  const read = () => claims.creditRunOn(JSON.parse(fs.readFileSync(file, 'utf8')), ['TASK-1'])?.id || '';
  claims.touchTask(stateDir, 'ab'); assert.equal(read(), '', 'a run is never that long');
  claims.touchTask(stateDir, 'ab', true); assert.equal(read(), 'credit-ab');
});

test('several tasks that wait make one look, not one each', async (t) => {
  const time = clock(); const { answer, reach } = line(time, 'yes');
  const made = await newOn(t, { tasks: ['TASK-1', 'TASK-2', 'TASK-3'], atOnce: 3, now: time.now, pauseOf: pauseMs, reach: (env) => (claudes(made) < 3 ? Promise.resolve('yes') : reach(env).then(async (found) => { await sleep(60); return found; })), plan: 'done', lookMs: 10 });
  made.tools.plan({ service: 'offlineOnce' }); answer.now = 'no';
  await waitFor(async () => (await made.service.state()).runs.filter((run) => run.waits).length >= 2, { what: 'tasks that wait', timeoutMs: 30000 });
  await waitFor(() => !recordOf(made).reservedUsd, { what: 'nothing at work' });
  answer.looks.length = 0; const calls = claudes(made);
  for (let i = 1; i <= 3; i += 1) {
    time.pass(61 * MINUTE);
    await waitFor(() => answer.looks.length >= i, { what: 'a look' }); await sleep(100);
    assert.equal(answer.looks.length, i, 'one for all of them');
  }
  assert.equal(claudes(made), calls);
});

test('off, stop and a new key end the waiting of a task that the look holds back', async (t) => {
  const ends = { off: (made) => made.call('setting', { enabled: false }), stop: (made) => made.call('stop', {}), key: async (made) => { await sleep(5); await made.consoleKey.save(`${'sk-ant-api03-'}${'Other_Key-0123456789abcd'.repeat(3)}`); } };
  for (const [name, end] of Object.entries(ends)) {
    const made = await newOn(t, { tasks: ['TASK-1'], pauseOf: () => 60 * MINUTE, reach: async () => (claudes(made) ? 'no' : 'yes') });
    await waiting(made); const calls = claudes(made);
    await end(made);
    const [run] = await made.ended(1); await sleep(200);
    assert.deepEqual([run.outcome, claudes(made), recordOf(made).reservedUsd, (await made.service.state()).service], ['done', calls, 0, null], name);
  }
});

test('off, stop and a new key also end the waiting when no task has begun, and a yes looks again at once', async (t) => {
  const { answer, reach } = line(clock());
  const made = await newOn(t, { tasks: ['TASK-1'], pauseOf: () => 60 * MINUTE, reach });
  await waitFor(async () => (await made.service.state()).service, { what: 'the waiting' });
  await made.call('setting', { enabled: false });
  assert.equal((await made.service.state()).service, null);
  answer.now = 'yes'; await sleep(200);
  assert.equal(claudes(made), 0);
  await made.call('setting', { enabled: true });
  assert.equal((await made.ended(1))[0].outcome, 'done');
});

test('a look that is unclear or breaks holds nothing back, and after a day without a connection one start goes all the same', async (t) => {
  for (const reach of [async () => 'unclear', async () => { throw new Error('x'); }]) assert.equal((await (await newOn(t, { tasks: ['TASK-1'], reach })).ended(1))[0].outcome, 'done');
  const { answer, reach } = line(clock());
  const made = await newOn(t, { tasks: ['TASK-1', 'TASK-2'], pauseOf: () => 0, reach, lookMs: 10 });
  const runs = await made.ended(2);
  assert.deepEqual(runs.map((run) => run.outcome), ['done', 'done'], 'claude got through, so the look was wrong and holds nothing back any more');
  assert.ok(answer.looks.length > MAX_LOOKS && answer.looks.length < MAX_LOOKS + 8, String(answer.looks.length));
  const minutes = Array.from({ length: MAX_LOOKS }, (_, i) => pauseMs(i + 1) / MINUTE).reduce((sum, one) => sum + one, 0);
  assert.ok(minutes > 22 * 60 && minutes < 25 * 60, String(minutes));
});

test('the service lost right after the look keeps the rule for a lost connection', async (t) => {
  const made = await newOn(t, { tasks: [], pauseOf: () => 60 * MINUTE });
  made.tools.plan({ service: 'offline' }); made.list.push('TASK-1');
  await waiting(made);
  assert.ok(recordOf(made).spentUsd > 0.5);
});

test('the look itself: one connection without a request, through the proxy of the run, and only what is plainly no connection says no', async (t) => {
  const heard = [];
  const listen = async (answer) => {
    const server = net.createServer((socket) => { const at = heard.push('') - 1; socket.on('error', () => {}); socket.on('data', (chunk) => { heard[at] += chunk; answer?.(socket); }); });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); }); t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
  };
  const look = (env) => lookAtService(env, { timeoutMs: 300 });
  const service = await listen(); const { port: closed } = new URL(await (async () => { const server = net.createServer(); await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); }); const { port } = server.address(); await new Promise((resolve) => { server.close(resolve); }); return `http://127.0.0.1:${port}`; })());
  assert.equal(await look({ ANTHROPIC_BASE_URL: service }), 'yes'); await sleep(50);
  assert.deepEqual(heard, [''], 'nothing is sent');
  assert.deepEqual([await look({ ANTHROPIC_BASE_URL: `http://127.0.0.1:${closed}` }), await look({ ANTHROPIC_BASE_URL: 'http://no-such-host.invalid' }), await look({ ANTHROPIC_BASE_URL: 'not an address' })], ['no', 'no', 'unclear']);
  const says = (text) => listen((socket) => socket.end(text));
  for (const [text, found] of [['HTTP/1.1 200 Connection established\r\n\r\n', 'yes'], ['HTTP/1.1 502 Bad Gateway\r\n\r\n', 'no'], ['HTTP/1.1 504 x\r\n\r\n', 'no'], ['HTTP/1.1 407 x\r\n\r\n', 'unclear'], ['HTTP/1.1 403 x\r\n\r\n', 'unclear'], ['hello\r\n', 'unclear'], ['', 'unclear']]) {
    assert.equal(await look({ HTTPS_PROXY: await says(text) }), found, JSON.stringify(text));
  }
  assert.equal(await look({ HTTPS_PROXY: await listen() }), 'no', 'a proxy that never answers');
  assert.equal(await look({ HTTPS_PROXY: `http://127.0.0.1:${closed}` }), 'no');
  heard.length = 0;
  const proxy = await says('HTTP/1.1 200 x\r\n\r\n');
  await look({ HTTPS_PROXY: proxy.replace('//', '//me:p%40ss@') }); await look({ HTTP_PROXY: proxy });
  assert.deepEqual(heard, [`CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\nProxy-Authorization: Basic ${Buffer.from('me:p@ss').toString('base64')}\r\n\r\n`, 'CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\n\r\n']);
  heard.length = 0;
  const own = { ANTHROPIC_BASE_URL: service, HTTP_PROXY: proxy };
  for (const [list, found] of [['127.0.0.1', 'yes'], ['*', 'yes'], ['a.example, 127.0.0.1', 'yes'], [`127.0.0.1:${new URL(service).port}`, 'unclear']]) assert.equal(await look({ ...own, NO_PROXY: list }), found, list);
  assert.equal(heard.join(''), '', 'the proxy is not asked for a host that goes without it');
  assert.equal(await look({ HTTPS_PROXY: proxy, NO_PROXY: 'anthropic.com' }), 'unclear', 'programs differ in what that means');
});

test('whatever goes wrong inside the look ends as unclear, and never as an error that would end the server', async (t) => {
  const heard = [];
  const server = net.createServer((socket) => { socket.on('error', () => {}); socket.on('data', (chunk) => { heard.push(String(chunk)); socket.end('HTTP/1.1 200 x\r\n\r\n'); }); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); }); t.after(() => server.close());
  assert.equal(await lookAtService({ HTTPS_PROXY: `http://us%20er:p%zz@127.0.0.1:${server.address().port}` }), 'yes', 'a bare % in the sign-in');
  assert.equal(Buffer.from(/Basic (\S+)/.exec(heard[0])[1], 'base64').toString(), 'us er:p%zz');
  const fail = () => { throw new Error('x'); };
  const direct = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }; const proxied = { HTTPS_PROXY: 'http://127.0.0.1:9' };
  // the fake socket, what happens on it, and what the look says
  const cases = {
    'open, through a proxy': [proxied, { write: fail }, (socket, open) => open(), 'unclear'],
    data: [proxied, {}, (socket, open) => { open(); socket.emit('data', { toString: fail }); }, 'unclear'],
    error: [direct, {}, (socket) => socket.emit('error', { get code() { return fail(); } }), 'unclear'],
    'an error that is nothing': [direct, {}, (socket) => socket.emit('error', null), 'unclear'],
    'closing the socket after open': [direct, { destroy: fail }, (socket, open) => open(), 'yes'],
    'closing it after close': [direct, { destroy: fail }, (socket) => socket.emit('close'), 'unclear'],
    'closing it when the time is up': [direct, { destroy: fail }, () => {}, 'no'],
    'the listeners': [direct, { on: fail }, () => {}, 'unclear'],
  };
  for (const [name, [env, parts, happens, found]] of Object.entries(cases)) {
    const mocked = t.mock.method(net, 'connect', (options, open) => { const socket = Object.assign(new EventEmitter(), { write() {}, destroy() {} }, parts); setImmediate(() => happens(socket, open)); return socket; });
    assert.equal(await lookAtService(env, { timeoutMs: 60 }), found, name);
    await sleep(80); // nothing comes afterwards either
    mocked.mock.restore();
  }
});

test('the look gets the proxy that the run gets', async (t) => {
  const { answer, reach } = line(clock(), 'yes');
  const made = await newOn(t, { tasks: ['TASK-1'], reach, env: { ...homeEnv(), HTTPS_PROXY: 'http://127.0.0.1:9' } });
  await made.ended(1);
  assert.equal(answer.envs[0].HTTPS_PROXY, 'http://127.0.0.1:9');
  assert.equal(Object.values(answer.envs[0]).some((value) => String(value).includes('sk-ant')), false);
});
