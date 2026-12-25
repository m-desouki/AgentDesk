// The alerts of failed runs on Console credit: the words and the colour from how a run really ended, one alert for a refused key, and the
// × that keeps an alert hidden. The last test is the page in a real browser; its spend record is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { waitFor } = require('./helpers');
const { newOn } = require('./support/credit-work');
const { SKIP, openPage } = require('./support/browser-page');
const spend = require('../plugin/monitor/lib/credit-spend');
const { creditRows } = require('../plugin/monitor/lib/credit-rows');
const i18n = require('../plugin/monitor/i18n');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const { computeAlerts } = vm.runInNewContext(`${between('/* ops-logic:begin */', '/* ops-logic:end */')}; ({ computeAlerts })`);
const alertText = vm.runInNewContext(`${between('const failedWork = (role) =>', 'const ALERT_ICON')}; alertText`,
  { tx: (name, vars) => i18n.translate('en', name, vars), FAIL_TEXT: {}, WORKER_STATUS: { failed: 'Failed' }, isolated: String, problemWords: String });

const NOW = Date.parse('2026-01-02T12:00:00Z');
const failed = (id, credit, more = {}) => ({ id, step: 0, state: 'fail', gate: '', agent: null, since: '2026-01-02T11:00:00Z', credit: { id: `run-${id}`, endedAt: '2026-01-02T11:00:00Z', basis: 'reported', spentUsd: 1, ...credit }, ...more });
const said = (rows, more = {}) => Array.from(computeAlerts({ rows, now: NOW, ...more }), (alert) => [alert.level, alert.kind, alertText(alert)]);
const CAP = failed('TASK-12', { outcome: 'cap', review: 'waits' });
const NO_KEY = failed('TASK-13', { outcome: 'bad-key', spentUsd: 0 });
const STOPPED_BY_KEY = failed('TASK-14', { outcome: 'owner', endedBy: 'bad-key', basis: 'highest' });

test('each end of a run has its own words and colour; a stop the owner asked for has no alert', () => {
  assert.deepEqual(said([CAP]), [['warn', 'run', 'TASK-12 · Stopped at its cost cap; its unfinished work waits for review']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'cap', review: 'unchanged' })]), [['bad', 'run', 'TASK-12 · Stopped at its cost cap']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'no-result', review: 'waits' })]), [['bad', 'run', 'TASK-12 · Claude ended without a result']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'error', status: 400 })]), [['bad', 'run', 'TASK-12 · an error from Claude (400)']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner', endedBy: 'tampered' })]), [['bad', 'run', 'TASK-12 · The work stopped: a task changed the git link of its folder']]);
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner', review: 'waits' })]), []);
  // a newer failure of a subscription agent, or of a gate, is not the run's
  assert.deepEqual(said([failed('TASK-12', { outcome: 'owner' }, { agent: { role: 'reviewer' } })]), [['bad', 'stepFailed', 'TASK-12 · Review failed']]);
});

test('a refused key is one red alert with the tasks it stopped, gone once the key is accepted', () => {
  const rows = [CAP, NO_KEY, STOPPED_BY_KEY];
  assert.deepEqual(said(rows, { creditStop: 'bad-key' }), [
    ['bad', 'key', 'Console refused the key · TASK-13 · The work did not start: Console refused the key · TASK-14 · Stopped because the key was refused; its cost is not proven'],
    ['warn', 'run', 'TASK-12 · Stopped at its cost cap; its unfinished work waits for review'],
  ]);
  assert.deepEqual(said(rows, { creditStop: 'bad-key', keyAccepted: true }).map(([, kind]) => kind), ['run']);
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
  assert.deepEqual([of(runs, 'TASK-1').outcome, of(runs, 'TASK-1').endedBy, of(runs, 'TASK-2').outcome, of(runs, 'TASK-2').endedBy], ['owner', 'bad-key', 'bad-key', undefined]);
  await made.service.settled();
  assert.equal(of(spend.readCredit(made.project.root, made.env).runs, 'TASK-1').endedBy, 'bad-key', 'it holds after a restart');
  assert.equal((await made.service.state()).key.refused, true, 'the stopped run says nothing of the key');
  const [row] = creditRows({ rows: [], results: [of(made.service.results(), 'TASK-1')], tasks: new Map(), waiting: new Set() });
  assert.deepEqual([row.credit.endedBy, row.credit.basis === 'reported'], ['bad-key', false]);
});

const taskFile = (n) => [`backlog/tasks/task-${n} - Fix.md`, `---\nid: TASK-${n}\ntitle: Fix ${n}\nstatus: To Do\nlabels: []\n---\n`];
const lines = "[...document.querySelectorAll('#alerts .al')].map((line) => line.textContent)";

test('in the browser: × is a button of its own, and what it hid stays hidden after a reload', { skip: SKIP, timeout: 120000 }, async (t) => {
  const page = await openPage(t, {}, { files: Object.fromEntries([12, 13, 14].map(taskFile)) });
  const { project, env, run, load, eventually } = page;
  spend.changeCredit(project.root, { enabled: true }, env);
  const ends = [['aaaaaa12', 'TASK-12', 'cap', 'reported', 2], ['aaaaaa13', 'TASK-13', 'bad-key', 'reported', 0], ['aaaaaa14', 'TASK-14', 'owner', 'highest', 1]];
  for (const [id, task] of ends) spend.reserve(project.root, { id, task, model: 'sonnet', reserveUsd: 1, agreedUsd: 10 }, env);
  for (const [id, , outcome, basis, spentUsd] of ends) spend.settle(project.root, id, { outcome, basis, spentUsd, files: outcome === 'cap' ? 1 : 0 }, env);
  spend.note(project.root, 'aaaaaa14', { endedBy: 'bad-key' }, env);
  fs.mkdirSync(path.join(project.root, 'worktrees', 'credit-TASK-12-aaaaaa12'), { recursive: true });
  // the server sees no change of the record by itself: a task file written again makes it read everything anew
  for (const [name, text] of [12, 13, 14].map(taskFile)) fs.writeFileSync(path.join(project.root, name), `${text}\n`);
  await load();
  // the server may have read the record while it was still being written: the page is waited for until it says all of it
  await eventually(`/TASK-13[\\s\\S]*TASK-14[\\s\\S]*waits for review/.test(${lines}.join(' '))`, 'the two alerts');
  assert.equal((await run(lines)).length, 2);
  const [key, cap] = await run(lines);
  assert.match(key, /Console refused the key.*TASK-13.*TASK-14/s);
  assert.match(cap, /TASK-12 · Stopped at its cost cap; its unfinished work waits for review/);
  assert.deepEqual(await run("[...document.querySelectorAll('#alerts .al')].map((line) => [line.classList.contains('bad'), line.classList.contains('warn'), line.lastElementChild.matches('button.al-x[aria-label]')])"), [[true, false, true], [false, true, true]]);
  await run("document.querySelector('#alerts .al.warn .al-x').click()");
  assert.equal((await run(lines)).length, 1);
  await load();
  await waitFor(async () => (await run(lines)).length === 1, { what: 'one alert after the reload' });
  assert.match((await run(lines))[0], /Console refused the key/);
  await run("document.querySelector('#alerts .al-x').click()");
  await load();
  assert.deepEqual(await run(lines), []);
});
