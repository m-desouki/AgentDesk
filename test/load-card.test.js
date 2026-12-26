// The owner's card for a gate that waited for the load over 30 minutes (lib/load-card.js, decision-220). Fakes only: no backlog,
// no server, no clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLoadCard, answerFrom, optionOf, sweepOrphans, rememberCard, cardFile, CARD_AFTER_MS } = require('../plugin/monitor/lib/load-card');
const testRuns = require('../plugin/monitor/lib/test-runs');
const { loadBusy, projectGates } = require('../scripts/test');
const i18n = require('../plugin/monitor/i18n');

const MIN = 60 * 1000;
const setup = (answers = []) => {
  const calls = [];
  const card = createLoadCard({
    task: 'TASK-7',
    open: (facts) => { calls.push(['open', facts]); return 'decision-40'; },
    answer: (id) => { calls.push(['answer', id]); return answers.shift() || ''; },
    supersede: (id) => calls.push(['supersede', id]),
    feed: (kind, text) => calls.push(['feed', kind, text]),
  });
  return { card, calls, opened: () => calls.filter((c) => c[0] === 'open').length };
};
const over = (minutes, load = 14) => ({ over: true, waitedMs: minutes * MIN, load, limit: 10 });

test('no card before 30 minutes; one card at 30 minutes that names the gate, the wait and the load; never a second', () => {
  const { card, calls, opened } = setup();
  assert.equal(CARD_AFTER_MS, 30 * MIN);
  for (const minutes of [0, 10, 29.9]) assert.equal(card.poll(over(minutes)), false);
  assert.equal(opened(), 0);
  card.poll(over(30, 15.5));
  assert.deepEqual(calls.find((c) => c[0] === 'open')[1], { waitedMs: 30 * MIN, load: 15.5, limit: 10 });
  assert.ok(calls.some((c) => c[0] === 'feed' && c[1] === 'need' && /lguard\.feed\.cardOpen/.test(c[2])));
  for (const minutes of [31, 60, 120]) card.poll(over(minutes));
  assert.equal(opened(), 1);
});

test('start now: that gate starts at once, despite the load', () => {
  const { card } = setup(['', 'start']);
  assert.equal(card.poll(over(30)), false, 'no answer yet');
  assert.equal(card.poll(over(31)), true, 'the owner chose to start');
  assert.equal(card.poll(over(32)), true);
  card.settle();
  assert.equal(card.state().said, 'start', 'an answered card is not superseded');
});

test('wait: it keeps waiting, with no second card for this run', () => {
  const { card, calls, opened } = setup(['wait']);
  assert.equal(card.poll(over(30)), false);
  for (const minutes of [40, 90, 300]) assert.equal(card.poll(over(minutes)), false);
  assert.equal(opened(), 1);
  card.settle();
  assert.equal(calls.some((c) => c[0] === 'supersede'), false);
});

test('the load falls before an answer: the gate starts and the card closes itself as superseded, with a feed line', () => {
  const { card, calls } = setup();
  card.poll(over(30));
  assert.equal(card.poll({ over: false, waitedMs: 33 * MIN, load: 8, limit: 10 }), false, 'not over the line: nothing to decide');
  card.settle();
  assert.deepEqual(calls.filter((c) => c[0] === 'supersede'), [['supersede', 'decision-40']]);
  assert.ok(calls.some((c) => c[0] === 'feed' && /lguard\.feed\.cardSuperseded/.test(c[2])));
});

test('a gate that never waited 30 minutes opens and closes nothing', () => {
  const { card, calls } = setup();
  card.poll(over(5));
  card.settle();
  assert.deepEqual(calls, []);
});

const tempDir = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-card-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const LABELS = { start: i18n.translate('ar', 'lcard.start'), wait: i18n.translate('ar', 'lcard.wait') };
const line = (file, r) => fs.appendFileSync(file, `${JSON.stringify(r)}\n`);
// a fake server: vouches for the ids given, with its own copy of each
const server = (copies) => (ids) => ({ known: new Set(ids.filter((id) => copies[id])), requests: Object.fromEntries(ids.filter((id) => copies[id]).map((id) => [id, copies[id]])) });

test('only a click the running server vouches for answers the card; an appended line, or no server, is no answer', (t) => {
  const file = path.join(tempDir(t), 'requests.jsonl');
  const forged = { id: 'aaaaaaaa11', type: 'decide', target: 'decision-40', choice: 'accepted', note: LABELS.start, createdAt: '2026-12-26T10:00:00Z' };
  assert.equal(answerFrom(file, 'decision-40', LABELS, server({})), '', 'no file');
  line(file, forged);
  assert.equal(answerFrom(file, 'decision-40', LABELS, server({})), '', 'a line the server never wrote');
  assert.equal(answerFrom(file, 'decision-40', LABELS, () => ({ unreachable: 'the monitor server is not running' })), '', 'no server to ask');
  const real = { id: 'bbbbbbbb22', type: 'decide', target: 'decision-40', choice: 'accepted', note: LABELS.wait, createdAt: '2026-12-26T10:01:00Z' };
  line(file, real);
  assert.equal(answerFrom(file, 'decision-40', LABELS, server({ [real.id]: real })), 'wait');
  // a later forged line does not overrule the vouched click, and a vouched id is read from the server's copy, not the file
  line(file, { ...forged, id: 'cccccccc33', createdAt: '2026-12-26T10:02:00Z' });
  line(file, { id: real.id, note: LABELS.start });
  assert.equal(answerFrom(file, 'decision-40', LABELS, server({ [real.id]: real })), 'wait');
  assert.equal(answerFrom(file, 'decision-41', LABELS, server({ [real.id]: real })), '', 'another card');
});

test('the option is matched, not the exact note: words with the label still pick it; neither label is unclear, said once in the feed', () => {
  assert.equal(optionOf({ note: LABELS.start }, LABELS), 'start');
  assert.equal(optionOf({ note: ` ${LABELS.wait} ` }, LABELS), 'wait');
  assert.equal(optionOf({ note: `${LABELS.start}; ` }, LABELS), 'start');
  assert.equal(optionOf({ note: `${LABELS.start}; ${LABELS.wait}` }, LABELS), 'unclear');
  assert.equal(optionOf({ note: 'نعم', choice: 'accepted' }, LABELS), 'unclear');
  assert.equal(optionOf({ note: '', choice: 'rejected' }, LABELS), 'wait');
  const { card, calls } = setup(['unclear', 'unclear', 'unclear']);
  for (const minutes of [30, 31, 32]) assert.equal(card.poll(over(minutes)), false);
  assert.equal(calls.filter((c) => c[0] === 'feed' && /cardUnclear/.test(c[2])).length, 1);
});

test('a gate killed while its card is open: the card is closed as superseded by the sweep, with a feed line; a live gate keeps it', (t) => {
  const dir = tempDir(t);
  const remembered = [];
  const card = createLoadCard({ task: 'TASK-7', open: () => 'decision-40', answer: () => '', supersede: () => {}, remember: (id) => remembered.push(id), forget: () => remembered.push('forgot') });
  card.poll(over(30));
  assert.deepEqual(remembered, ['decision-40'], 'the card is put on disk when it opens');
  rememberCard(dir, { card: 'decision-40', task: 'TASK-7', pid: 4242, start: 'Mon' });
  rememberCard(dir, { card: 'decision-41', task: 'MAIN', pid: 4343, start: 'Tue' });
  const closed = [];
  const feed = [];
  const sweep = (alive, only = '') => sweepOrphans({ stateDir: dir, alive, supersede: (id) => closed.push(id), feed: (kind, text) => feed.push(text), only });
  assert.deepEqual(sweep(() => true), [], 'both gates still run');
  assert.deepEqual(sweep((pid, start) => !(pid === 4242 && start === 'Mon'), 'MAIN'), [], 'only that gate id');
  assert.deepEqual(sweep((pid, start) => !(pid === 4242 && start === 'Mon')), ['decision-40']);
  assert.deepEqual(closed, ['decision-40']);
  assert.match(feed[0], /lguard\.feed\.cardOrphan/);
  assert.equal(fs.existsSync(cardFile(dir, 'TASK-7')), false);
  assert.equal(fs.existsSync(cardFile(dir, 'MAIN')), true);
  card.settle();
  assert.deepEqual(remembered, ['decision-40', 'forgot'], 'a settled card leaves no file behind');
});

test('named runs yield to a gate that runs its tests, never to one that only waits for the load', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(projectGates(dir), [], 'a gate in the load wait has no test-group record yet');
  testRuns.register(dir, { kind: 'gate', task: 'TASK-9', owner: process.pid, ownerStart: 'x', root: 99999, rootStart: 'x' });
  testRuns.register(dir, { kind: 'gate', task: 'TASK-8', owner: 2147483646, ownerStart: 'x', root: 99998, rootStart: 'x' });
  assert.deepEqual(projectGates(dir), ['TASK-9'], 'a dead owner is no running gate');
  assert.equal(loadBusy({ stateDir: dir, env: {}, cores: 8, load: () => 1, named: true })(), "this project's gate to finish (TASK-9)");
});

test('the card says that the danger level still holds a TASK gate after «start now»', () => {
  assert.match(i18n.translate('ar', 'lcard.summary', { id: 'TASK-7', waited: 'x', load: 1, limit: 10 }), /مستوى الخطر يبقى فحص المهمة \(TASK\) محجوزا/);
  assert.match(i18n.translate('en', 'lcard.summary', { id: 'TASK-7', waited: 'x', load: 1, limit: 10 }), /in danger, a TASK gate stays held/);
});
