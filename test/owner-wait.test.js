// The owner-waiting rule exists twice: lib/owner-wait.js (the server) and splitWaiting in index.html (the page). Same answers, or the hand
// and the bulb disagree with the state; and a click settles a card whatever status the coordinator gives its request later.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { settledByOwner, suggestionSettled, ownerWaiting } = require('../plugin/monitor/lib/owner-wait');

const html = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'monitor', 'index.html'), 'utf8');
const between = (name) => html.slice(html.indexOf(`/* ${name}:begin */`), html.indexOf(`/* ${name}:end */`));
const block = `${between('when')}\n${between('waiting-split')}`;
const page = vm.runInNewContext(`${block}; ({ settledByOwner, suggestionSettled })`);
const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-11-20T12:00:00Z');
const opts = { now: NOW, staleAfterMs: 6 * HOUR };
const iso = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();

const TYPES = ['decide', 'user_done', 'delegate_step', 'skip_step', 'accept_suggestion', 'suggestion_to_decision', 'dismiss_suggestion', 'start_task', 'cancel_task', 'to_decision', 'note'];
const STATUSES = ['pending', 'picked', 'done', 'rejected', 'superseded'];

test('server and page agree on every request type and status, fresh and stale', () => {
  for (const type of TYPES) for (const status of STATUSES) for (const hours of [0, 10]) {
    const request = { type, status, createdAt: iso(hours), updatedAt: iso(hours) };
    assert.equal(page.settledByOwner(request, opts), settledByOwner(request, opts), `${type}/${status}/${hours}h`);
  }
});

test('a decision or suggestion click that is pending, picked or done is never waiting on the owner (decisions, suggestions, steps)', () => {
  const requests = new Map();
  const decisions = [1, 2, 3].map((n) => ({ id: `decision-${n}`, open: true }));
  const suggestions = [1, 2, 3].map((n) => ({ id: `DRAFT-${n}`, created_date: '2026-11-19T10:00:00Z' }));
  const count = () => ownerWaiting({ decisions, suggestions, requestsByTarget: requests, now: NOW, staleAfterMs: 6 * HOUR });
  assert.deepEqual([count().decisions, count().ideas], [3, 3]);
  for (const status of ['pending', 'picked', 'done']) {
    requests.clear();
    requests.set('decision-1', { type: 'decide', status, createdAt: iso(1), updatedAt: iso(1) });
    requests.set('DRAFT-1', { type: 'accept_suggestion', status, createdAt: iso(1), updatedAt: iso(1) });
    requests.set('DRAFT-2', { type: 'dismiss_suggestion', status, createdAt: iso(1), updatedAt: iso(1) });
    assert.deepEqual([count().decisions, count().ideas], [2, 1], status);
  }
  assert.equal(count().count, 2, 'ideas are not in the hand count');
});

test('a step handed to the coordinator and refused waits on the owner again (server and page)', () => {
  const request = { type: 'delegate_step', status: 'rejected', createdAt: iso(1), updatedAt: iso(1) };
  for (const fn of [settledByOwner, page.settledByOwner]) {
    assert.equal(fn(request, opts), false);
    for (const status of ['pending', 'picked', 'done']) assert.equal(fn({ ...request, status }, opts), true, status);
  }
});

test('a suggestion request older than the draft belongs to an earlier draft that had the same id', () => {
  const draft = { id: 'DRAFT-4', created_date: '2026-11-20 10:00' };
  const old = { type: 'dismiss_suggestion', status: 'done', createdAt: '2026-11-19T10:00:00Z', updatedAt: '2026-11-19T10:05:00Z' };
  const fresh = { ...old, createdAt: '2026-11-20T11:00:00Z' };
  for (const fn of [suggestionSettled, page.suggestionSettled]) {
    assert.equal(fn(draft, old, opts), false);
    assert.equal(fn(draft, fresh, opts), true);
  }
});
