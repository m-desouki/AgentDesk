// The owner's card for a gate that waited for the load over 30 minutes (lib/load-card.js, decision-220). Fakes only: no backlog,
// no server, no clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLoadCard, answerFrom, CARD_AFTER_MS } = require('../plugin/monitor/lib/load-card');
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

test('the answer is the newest click on that card, by the option label', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-card-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'requests.jsonl');
  const labels = { start: i18n.translate('ar', 'lcard.start'), wait: i18n.translate('ar', 'lcard.wait') };
  assert.equal(answerFrom(file, 'decision-40', labels), '');
  const line = (r) => fs.appendFileSync(file, `${JSON.stringify(r)}\n`);
  line({ id: 'a', type: 'decide', target: 'decision-39', choice: 'accepted', note: labels.start, createdAt: '2026-12-26T10:00:00Z' });
  assert.equal(answerFrom(file, 'decision-40', labels), '', 'another card');
  line({ id: 'b', type: 'decide', target: 'decision-40', choice: 'accepted', note: labels.wait, createdAt: '2026-12-26T10:01:00Z' });
  assert.equal(answerFrom(file, 'decision-40', labels), 'wait');
  line({ id: 'c', type: 'decide', target: 'decision-40', choice: 'accepted', note: labels.start, createdAt: '2026-12-26T10:02:00Z' });
  assert.equal(answerFrom(file, 'decision-40', labels), 'start');
  assert.equal(labels.start, 'ابدأ الفحص الآن');
});
