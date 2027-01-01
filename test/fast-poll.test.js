// TASK-723: while the owner waits for the coordinator, the open page reads /api/state every second, for 2 minutes at most.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const rule = between('/* poll-delay:begin */', '/* poll-delay:end */');
const NOW = Date.parse('2026-11-19T10:00:00.000Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const MINUTE = 60 * 1000;

const pollDelay = vm.runInNewContext(`const POLL_MS = 5000;\n${rule}\npollDelay`, { Date, Math });
const delay = (over = {}) => pollDelay({ notes: [], requests: [], visible: true, failures: 0, now: NOW, ...over });
const request = (status, updatedAt, createdAt = updatedAt) => ({ status, createdAt, updatedAt });

test('nothing waiting: the usual 5 s', () => {
  assert.equal(delay(), 5000);
  assert.equal(delay({ notes: [{ createdAt: ago(1000), answer: 'yes' }], requests: [request('done', ago(1000))] }), 5000);
});

test('a fresh note with no answer: every second; an old one: the usual pace', () => {
  assert.equal(delay({ notes: [{ createdAt: ago(0) }] }), 1000);
  assert.equal(delay({ notes: [{ createdAt: ago(2 * MINUTE - 1) }] }), 1000);
  assert.equal(delay({ notes: [{ createdAt: ago(2 * MINUTE) }] }), 5000);
});

test('a click: fast while pending or just picked, not long after, not once closed', () => {
  assert.equal(delay({ requests: [request('pending', ago(1000))] }), 1000);
  assert.equal(delay({ requests: [request('picked', ago(1000), ago(60 * MINUTE))] }), 1000, 'the change of status counts, not the click');
  assert.equal(delay({ requests: [request('picked', ago(10 * MINUTE), ago(11 * MINUTE))] }), 5000);
  for (const status of ['done', 'rejected', 'superseded']) assert.equal(delay({ requests: [request(status, ago(1000))] }), 5000, status);
});

test('one fresh item is enough beside old ones', () => {
  assert.equal(delay({ requests: [request('picked', ago(60 * MINUTE)), request('pending', ago(1000))] }), 1000);
});

test('a hidden page keeps the usual pace', () => {
  assert.equal(delay({ visible: false, notes: [{ createdAt: ago(1000) }], requests: [request('pending', ago(1000))] }), 5000);
});

test('after failures: the backoff as before, capped at 30 s, also while something waits', () => {
  const waiting = { notes: [{ createdAt: ago(1000) }] };
  for (const [failures, ms] of [[1, 10000], [2, 20000], [3, 30000], [9, 30000]]) {
    assert.equal(delay({ ...waiting, failures }), ms);
    assert.equal(delay({ failures }), ms);
  }
});

test('a missing, unreadable or future time: the usual pace', () => {
  for (const stamp of [undefined, '', 'soon', ago(-1000), ago(-60 * MINUTE)]) {
    assert.equal(delay({ notes: [{ createdAt: stamp }] }), 5000, `note ${stamp}`);
    assert.equal(delay({ requests: [request('pending', stamp)] }), 5000, `request ${stamp}`);
  }
});

// schedulePoll itself: what it hands to the rule.
const scheduled = ({ state = null, sent = [], clicks = [], hidden = false }) => {
  let ms = 0;
  const sentNotes = new Map(sent);
  const ctx = {
    Date, Math, clearTimeout() {}, setTimeout: (_, wait) => { ms = wait; return 1; }, tick() {},
    document: { visibilityState: hidden ? 'hidden' : 'visible' }, lastState: state, sentNotes, optimistic: new Map(clicks),
    lastNote: (target) => (state?.notes || []).find((n) => n.target === target) || sentNotes.get(target),
  };
  vm.runInNewContext(`const POLL_MS = 5000; let failures = 0, pollTimer = null;\n${between('/* poll-delay:begin */', "document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick();")}\nschedulePoll()`, ctx);
  return ms;
};

test('a note or a click just sent from this page counts before the state has it', () => {
  const now = new Date().toISOString();
  assert.equal(scheduled({}), 5000);
  assert.equal(scheduled({ sent: [['decision-9', { createdAt: now }]] }), 1000);
  assert.equal(scheduled({ clicks: [['TASK-9', { at: Date.now() }]] }), 1000);
  assert.equal(scheduled({ clicks: [['TASK-9', { at: Date.now() }]], hidden: true }), 5000);
});

test('once the state has the answer, the note this page sent no longer counts', () => {
  const createdAt = new Date().toISOString();
  const state = { notes: [{ target: 'decision-9', createdAt, answer: 'yes' }] };
  assert.equal(scheduled({ state, sent: [['decision-9', { createdAt }]] }), 5000);
});
