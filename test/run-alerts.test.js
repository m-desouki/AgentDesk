// The alerts of failed runs on Console credit: the words and the colour from how a run really ended, one alert for a refused key, and the
// × that keeps an alert hidden. The last test is the page in a real browser; its spend record is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const inspector = require('inspector');
const vm = require('node:vm');
const { waitFor } = require('./helpers');
const { KEY, newOn, newService } = require('./support/credit-work');
const { SKIP, WAIT_MS, openPage } = require('./support/browser-page');
const { forScript } = require('./support/for-script');
const { fromHost } = require('../plugin/monitor/lib/credit-from-host');
const claims = require('../plugin/monitor/lib/credit-claims');
const spend = require('../plugin/monitor/lib/credit-spend');
const { creditRows } = require('../plugin/monitor/lib/credit-rows');
const i18n = require('../plugin/monitor/i18n');
const { createKeyOwner } = require('../plugin/monitor/lib/key-owners');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const { computeAlerts, verdictOf } = vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ computeAlerts, verdictOf })`);
const alertText = vm.runInNewContext(`${between('const failedWork = (role) =>', 'const ALERT_ICON')}; alertText`,
  { tx: (name, vars) => i18n.translate('en', name, vars), FAIL_TEXT: {}, WORKER_STATUS: { failed: 'Failed' }, isolated: String, problemWords: String, creditWhy: (code) => i18n.translate('en', 'credit.refusals')[code] });

const NOW = Date.parse('2026-01-02T12:00:00Z');
const failed = (id, credit, more = {}) => ({ id, step: 0, state: 'fail', gate: '', agent: null, since: '2026-01-02T11:00:00Z', credit: { id: `run-${id}`, endedAt: '2026-01-02T11:00:00Z', basis: 'reported', spentUsd: 1, ...credit }, ...more });
const said = (rows, more = {}) => Array.from(computeAlerts({ rows, now: NOW, ...more }), (alert) => [alert.level, alert.kind, alertText(alert)]);
const CAP = failed('TASK-12', { outcome: 'cap', review: 'waits' });
const NO_KEY = failed('TASK-13', { outcome: 'bad-key', spentUsd: 0 });
const STOPPED_BY_KEY = failed('TASK-14', { outcome: 'owner', endedBy: 'bad-key', basis: 'highest' });

test('each end of a run has its own words and colour; a stop the owner asked for has no alert', () => {
  assert.deepEqual(said([CAP]), [['warn', 'run', 'TASK-12 · Stopped at its cost cap; its unfinished work waits for review']]);
  for (const [outcome, words] of Object.entries({ cap: 'at its cost cap', turns: 'at the limit of steps', timeout: 'at the time limit', server: 'when the monitor closed', lost: 'when the monitor closed' })) {
    assert.deepEqual(said([failed('TASK-12', { outcome, review: 'unchanged' })]), [['warn', 'run', `TASK-12 · Stopped ${words}`]], `${outcome}: a stop is not red`);
  }
  assert.deepEqual(said([failed('TASK-12', { outcome: 'no-result', review: 'waits' })]), [['bad', 'run', 'TASK-12 · Claude ended without a result']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'error', status: 400 })]), [['bad', 'run', 'TASK-12 · an error from Claude (400)']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner', endedBy: 'tampered' })]), [['bad', 'run', 'TASK-12 · The work stopped: a task changed the git link of its folder']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner', review: 'waits' })]), []);
  // a newer failure of a subscription agent, or of a gate, is not the run's
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner' }, { agent: { role: 'reviewer' } })]), [['bad', 'stepFailed', 'TASK-12 · Review failed']]);
});

test('a passing trouble of the service is neutral, below what needs the owner, and alone leaves the header neutral', () => {
  const network = failed('TASK-12', { outcome: 'network', spentUsd: 0 }), busy = failed('TASK-13', { outcome: 'overloaded', review: 'waits' });
  assert.deepEqual(said([network, busy]), [['info', 'run', "TASK-12 · the connection to Claude's service failed"], ['info', 'run', "TASK-13 · Claude's service is overloaded"]]);
  assert.equal(verdictOf(computeAlerts({ rows: [network, busy], now: NOW })), 'info');
  assert.deepEqual(said([network, failed('TASK-14', { outcome: 'no-credit' }), failed('TASK-15', { outcome: 'cap' })]).map(([level]) => level), ['bad', 'warn', 'info']);
});

test('a run that never began says so and why, not that a build failed', () => {
  const row = failed('TASK-12', null, { credit: null, agent: { id: 'credit-aaaaaa12', credit: true, role: 'executor', notStarted: 'no-worktree' } });
  const words = `TASK-12 · The work did not start: ${i18n.translate('en', 'credit.refusals')['no-worktree']}`;
  assert.deepEqual(said([row]), [['bad', 'run', words]]);
  // an older run of the task keeps its own result: the alert is about the one that never began
  assert.deepEqual(said([{ ...row, credit: { id: 'old', outcome: 'cap', review: 'waits' } }]), [['bad', 'run', words]]);
  const [alert] = computeAlerts({ rows: [row], now: NOW });
  assert.deepEqual(said([row], { hidden: Array.from(alert.marks) }), []);
});

test('a refused key is one red alert with the tasks it stopped, gone once the key is accepted', () => {
  const rows = [CAP, NO_KEY, STOPPED_BY_KEY];
  assert.deepEqual(said(rows, { creditStop: 'bad-key' }), [
    ['bad', 'key', 'Console refused the key · TASK-13 · The work did not start: Console refused the key · TASK-14 · Stopped because the key was refused; its cost is not proven'],
    ['warn', 'run', 'TASK-12 · Stopped at its cost cap; its unfinished work waits for review'],
  ]);
  assert.deepEqual(said(rows, { creditStop: 'bad-key', keyAccepted: true }).map(([, kind]) => kind), ['run']);
});

test('a run that the key stopped keeps that through the credit host, and has its alert', () => {
  const at = '2026-01-02T11:00:00Z';
  const ended = { id: 'aaaaaa14', task: 'TASK-14', at, endedAt: at, outcome: 'owner', endedBy: 'bad-key', basis: 'highest', spentUsd: 1 };
  const clean = fromHost({ worktreesDir: '/wt', reviewsFile: '/state/reviews.json' });
  const [run] = clean.view({ beside: { left: [] }, parts: { folders: [], ended: [ended] } }).parts.ended;
  assert.deepEqual([run.endedBy, clean.reply('state', { runs: [ended] }).runs[0].endedBy], ['bad-key', 'bad-key']);
  const rows = creditRows({ rows: [], results: [run], tasks: new Map(), waiting: new Set() });
  assert.deepEqual(said(rows, { now: NOW }).map(([level, kind]) => [level, kind]), [['bad', 'key']]);
});

test('a hidden alert stays hidden, and the next failure of the same task shows', () => {
  const rows = [CAP, NO_KEY, STOPPED_BY_KEY];
  const hidden = Array.from(computeAlerts({ rows, now: NOW })).flatMap((alert) => Array.from(alert.marks));
  assert.equal(hidden.length, 3);
  assert.deepEqual(said(rows, { hidden, creditStop: 'bad-key' }), [], 'the line that the work stopped does not take the hidden alert\'s place');
  const again = failed('TASK-13', { outcome: 'bad-key', spentUsd: 0, id: 'run-new', endedAt: '2026-01-02T11:30:00Z' });
  assert.deepEqual(said([CAP, again, STOPPED_BY_KEY], { hidden }).map(([, kind, text]) => [kind, text.includes('TASK-13'), text.includes('TASK-14')]), [['key', true, false]]);
});

test('a run that the refused key stopped beside it is recorded as such, not as the owner\'s stop', async (t) => {
  const made = await newOn(t, { plan: 'hang', tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 } });
  await made.working(1);
  made.now.FAKE_PLAN = 'badkey';
  made.list.push('TASK-2');
  const runs = await made.ended(2);
  const of = (list, task) => list.find((run) => run.task === task);
  assert.deepEqual([of(runs, 'TASK-1').outcome, of(runs, 'TASK-1').endedBy, of(runs, 'TASK-2').outcome, of(runs, 'TASK-2').endedBy], ['bad-key', 'bad-key', 'bad-key', undefined]);
  await made.service.settled();
  assert.equal(of(spend.readCredit(made.project.root, made.env).runs, 'TASK-1').endedBy, 'bad-key', 'it holds after a restart');
  assert.equal((await made.service.state()).key.refused, true, 'the stopped run says nothing of the key');
  const [row] = creditRows({ rows: [], results: [of(made.service.results(), 'TASK-1')], tasks: new Map(), waiting: new Set() });
  assert.deepEqual([row.credit.endedBy, row.credit.basis === 'reported'], ['bad-key', false]);
});

// The alerts of the page for what the service says now.
const alertsOf = async (made) => {
  await made.service.settled();
  const { stopped, key } = await made.service.state();
  const rows = creditRows({ rows: [], results: made.service.results(), tasks: new Map(), waiting: new Set() });
  return said(rows, { now: Date.now(), creditStop: stopped, keyAccepted: key.saved && !key.refused });
};

test('a key that is refused during the review is what the task ends with, and it has its alert', async (t) => {
  const made = await newOn(t, { tasks: [] });
  made.tools.plan({ runs: { review: 'badkey' } });
  made.now.FAKE_PLAN = 'file:work.txt';
  made.list.push('TASK-1');
  const [run] = await made.ended(1);
  assert.deepEqual([run.outcome, run.notReviewed], ['bad-key', 'run']);
  assert.equal((await made.service.state()).key.refused, true);
  assert.deepEqual(await alertsOf(made), [['bad', 'key', 'Console refused the key · TASK-1 · The work stopped: Console refused the key']]);
  const [result] = made.service.results();
  assert.deepEqual([result.outcome, result.isCommitted], ['bad-key', true], 'the work itself is all committed');
  const later = newService(t, { project: made.project, env: made.env, tasks: [] });
  const [after] = (await later.service.state()).runs;
  assert.deepEqual([after.outcome, after.notReviewed], ['bad-key', 'run'], 'it holds after a restart');
});

test('the line that the work stopped gives way only to an alert that says it', () => {
  assert.deepEqual(said([], { creditStop: 'bad-key', keyAccepted: true }).map(([, kind]) => kind), ['creditStopped']);
  assert.deepEqual(said([NO_KEY], { creditStop: 'bad-key' }).map(([, kind]) => kind), ['key']);
});

test('a task the key stopped keeps what stopped it while its folder waits for review', async (t) => {
  const made = await newOn(t, { plan: 'hang', tasks: ['TASK-1'], atOnce: 2, work: { parallel: true, agents: 3 } });
  await made.working(1);
  made.now.FAKE_PLAN = 'badkey';
  made.list.push('TASK-2');
  const runs = await made.ended(2);
  await made.service.settled();
  const one = runs.find((run) => run.task === 'TASK-1');
  fs.mkdirSync(path.join(made.project.root, 'worktrees', `credit-TASK-1-${one.id}`), { recursive: true });
  const result = made.service.results().find((run) => run.task === 'TASK-1');
  assert.deepEqual([result.review, result.endedBy, result.basis], ['waits', 'bad-key', 'highest']);
  const [[, kind, text]] = await alertsOf(made);
  assert.equal(kind, 'key');
  assert.match(text, /TASK-1 · Stopped because the key was refused; its cost is not proven/);
});

test('only an answered and counted request that ended after the refusal takes the key back', async (t) => {
  const made = newService(t, { tasks: [] });
  await made.consoleKey.save(KEY);
  const { project, env } = made;
  spend.changeCredit(project.root, { enabled: true }, env);
  const from = Date.now() + 1000;
  // id, outcome, basis, spentUsd, ended
  const ends = [['bbbbbb01', 'done', 'reported', 1, 10], ['bbbbbb02', 'bad-key', 'reported', 0, 20], ['bbbbbb03', 'network', 'reported', 0, 30], ['bbbbbb04', 'overloaded', 'reported', 0, 31],
    ['bbbbbb05', 'lost', 'lost', 1, 32], ['bbbbbb06', 'owner', 'highest', 1, 33], ['bbbbbb07', 'done', 'reported', 1, 40]];
  ends.forEach(([id], i) => spend.reserve(project.root, { id, task: `TASK-${i + 1}`, model: 'sonnet', reserveUsd: 1, agreedUsd: 10 }, env, from + i));
  const settle = ([id, outcome, basis, spentUsd, at]) => spend.settle(project.root, id, { outcome, basis, spentUsd }, env, from + at * 1000);
  ends.slice(0, -1).forEach(settle);
  assert.equal((await made.service.state()).key.refused, true);
  settle(ends.at(-1));
  assert.equal((await made.service.state()).key.refused, false);
});

const stops = {
  'a key that was changed': ['key-changed', 'Stopped because the key was changed', (made) => made.consoleKey.save(KEY)],
  'a debugger that was opened': ['debugger', 'Stopped because a debugger was open', (made, t) => { inspector.open(0, '127.0.0.1'); t.after(() => inspector.close()); }],
};
for (const [what, [outcome, words, act]] of Object.entries(stops)) {
  test(`a run stopped for ${what} says so in a yellow line, and is no stop of the owner`, async (t) => {
    const made = await newOn(t, { plan: 'hang', tasks: ['TASK-1'] });
    await made.working(1);
    await act(made, t);
    const [run] = await made.ended(1);
    assert.equal(run.outcome, outcome);
    assert.deepEqual(await alertsOf(made), [['warn', 'run', `TASK-1 · ${words}`]]);
    assert.equal(JSON.parse(fs.readFileSync(spend.creditFile(made.project.root, made.env), 'utf8')).failures, 0, 'no failure of the work');
  });
}

const taskFile = (n) => [`backlog/tasks/task-${n} - Fix.md`, `---\nid: TASK-${n}\ntitle: Fix ${n}\nstatus: To Do\nlabels: []\n---\n`];
const lines = "[...document.querySelectorAll('#alerts .al')].map((line) => line.textContent)";
// what asks the owner (a refused key, a lost yes) is a line of the «Needs you» box (TASK-685): its whole text is the first paragraph of its details
const asks = "[...document.querySelectorAll('#decisions .ny-it .ny-ad > p:first-child')].map((p) => p.textContent)";

test('in the browser: × is a button of its own, and what it hid stays hidden after a reload', { skip: SKIP, timeout: 120000 }, async (t) => {
  const page = await openPage(t, {}, { files: Object.fromEntries([12, 13, 14, 15].map(taskFile)) });
  const { project, env, run, load, eventually } = page;
  spend.changeCredit(project.root, { enabled: true }, env);
  const ends = [['aaaaaa12', 'TASK-12', 'cap', 'reported', 2], ['aaaaaa13', 'TASK-13', 'bad-key', 'reported', 0], ['aaaaaa14', 'TASK-14', 'owner', 'highest', 1]];
  for (const [id, task] of ends) spend.reserve(project.root, { id, task, model: 'sonnet', reserveUsd: 1, agreedUsd: 10 }, env);
  for (const [id, , outcome, basis, spentUsd] of ends) spend.settle(project.root, id, { outcome, basis, spentUsd, files: outcome === 'cap' ? 1 : 0 }, env);
  spend.note(project.root, 'aaaaaa14', { endedBy: 'bad-key' }, env);
  fs.mkdirSync(path.join(project.root, 'worktrees', 'credit-TASK-12-aaaaaa12'), { recursive: true });
  claims.takeTask(project.stateDir, { id: 'aaaaaa15', task: 'TASK-15', model: 'sonnet' });
  claims.endTask(project.stateDir, 'aaaaaa15', 'failed', { notStarted: 'no-worktree' });
  // the server sees no change of the record by itself: a task file written again makes it read everything anew
  for (const [name, text] of [12, 13, 14, 15].map(taskFile)) fs.writeFileSync(path.join(project.root, name), `${text}\n`);
  await load();
  // the server may have read the record while it was still being written: the page is waited for until it says all of it
  await eventually(`/waits for review/.test(${lines}.join(' ')) && /TASK-13[\\s\\S]*TASK-14/.test(${asks}.join(' '))`, 'the two alerts');
  await eventually(`/did not start: a folder/.test(${lines}.join(' '))`, 'the run that never began');
  assert.equal((await run(lines)).length, 2);
  const [never, cap] = await run(lines);
  assert.match(never, /TASK-15 · The work did not start: a folder for the task could not be made/);
  assert.match(cap, /TASK-12 · Stopped at its cost cap; its unfinished work waits for review/);
  const [key] = await run(asks);
  assert.match(key, /Console refused the key.*TASK-13.*TASK-14/s, 'the refused key asks the owner: the box has it');
  assert.deepEqual(await run("[...document.querySelectorAll('#alerts .al')].map((line) => [line.classList.contains('bad'), line.classList.contains('info'), line.lastElementChild.matches('button.al-x[aria-label]')])"), [[true, false, true], [false, true, true]], 'the stop at the cap asks nothing: info');
  await run("store.set(HIDDEN_ALERTS_KEY, JSON.stringify(['hidden-in-another-tab']))");
  await run("document.querySelector('#alerts .al.info .al-x').click()");
  assert.equal(await run("storedHiddenAlerts().includes('hidden-in-another-tab') && storedHiddenAlerts().length === 2"), true, 'the other tab\'s × is not erased');
  assert.equal((await run(lines)).length, 1);
  await load();
  await waitFor(async () => (await run(lines)).length === 1 && (await run(asks)).length === 1, { what: 'one alert and the key after the reload', timeoutMs: WAIT_MS });
  assert.match((await run(lines)).join(' '), /did not start: a folder/);
  await run("document.querySelector('#alerts .al-x').click()");
  await run("document.querySelector('#decisions .ny-it [data-hide-alert]').click()");
  await load();
  await waitFor(async () => !!(await run("typeof lastState !== 'undefined' && !!lastState")), { what: 'the page again', timeoutMs: WAIT_MS });
  assert.deepEqual([await run(lines), await run(asks)], [[], []]);
});

test('a yes on Console credit that a stop took: one amber line that × hides for good', () => {
  const at = '2026-12-26T10:00:00.000Z';
  const [alert] = computeAlerts({ rows: [], now: NOW, creditLostAt: at });
  assert.deepEqual([alert.level, alert.kind, alert.go], ['warn', 'creditLost', 'credit']);
  assert.deepEqual(said([], { creditLostAt: at, hidden: Array.from(alert.marks) }), []);
  assert.equal(said([], { creditLostAt: '2026-12-26T12:00:00.000Z', hidden: Array.from(alert.marks) }).length, 1, 'the next stop is told again');
  assert.deepEqual(said([], { creditLostAt: '' }), []);
});

test('in the browser: the lost yes is said in both languages, another tab follows ×, and the owner\'s own stop is not amber', { skip: SKIP, timeout: 120000 }, async (t) => {
  for (const language of ['ar', 'en']) {
    const { project, env, run, load, eventually } = await openPage(t, { language });
    const at = '2026-12-26T10:00:00.000Z';
    // with no key held the server takes the yes back at its next look at the key: a typed one stays held
    createKeyOwner({ root: project.root, name: '', env }).takeTyped(KEY);
    spend.changeCredit(project.root, { enabled: true, yesAt: at }, env);
    await load();
    await eventually(`${asks}.some((line) => line.includes(${forScript(i18n.translate(language, 'alert.creditLost'))}))`, 'the alert').catch(async (error) => {
      // what the page knew, to tell a read that never answered from an alert that was not drawn
      throw new Error(`${error.message} (${language}); credit: ${await run('JSON.stringify(credit)')}; alerts: ${await run(`JSON.stringify(${asks})`)}`);
    });
    assert.equal(await run("document.querySelectorAll('#decisions .ny-it [data-hide-alert]').length"), 1, 'a line of the «Needs you» box, with its «Hide»');
    // the × of another tab: it writes the store, and this tab hears of it
    await run(`(() => { store.set(HIDDEN_ALERTS_KEY, JSON.stringify(['creditLost:${at}'])); dispatchEvent(new StorageEvent('storage', { key: HIDDEN_ALERTS_KEY })); })()`);
    assert.deepEqual(await run(asks), []);
    assert.deepEqual(await run("[{ outcome: 'owner' }, { outcome: 'owner', endedBy: 'bad-key' }, { outcome: 'cap' }].map((one) => runWords({ phase: 'ended', basis: 'reported', spentUsd: 1, ...one })[0])"), ['', 'warn', 'warn']);
  }
});
