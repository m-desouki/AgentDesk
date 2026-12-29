// The owner's pending clicks and the button watcher (plugin/monitor/lib/pending-clicks.js). The hook around it is tested in
// session-guard.test.js and live-board.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const { FRESH_CLICK_MS, latestRequests, pendingRequests, leftToWatcher, pendingText, watcherText } = require('../plugin/monitor/lib/pending-clicks');

test('the latest line of each request counts, and an answered one does not come back as new', () => {
  const stateDir = tmpDir();
  const rows = [{ id: 'a', type: 'x', status: 'pending' }, { id: 'a', status: 'done' }, { id: 'b', type: 'x', status: 'pending' }, { id: 'c', status: 'pending' }];
  fs.writeFileSync(path.join(stateDir, 'requests.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\nnot json\n`);
  assert.deepEqual(latestRequests({ stateDir }).map((row) => row.id), ['a', 'b']);
  assert.deepEqual(pendingRequests({ stateDir }).map((row) => row.id), ['b']);
});

test('a fresh click is left to a live watcher only', () => {
  const now = Date.now();
  const click = (age) => ({ createdAt: new Date(now - age).toISOString() });
  assert.equal(leftToWatcher({ alive: true }, now)(click(1000)), true);
  assert.equal(leftToWatcher({ alive: true }, now)(click(FRESH_CLICK_MS + 1)), false);
  assert.equal(leftToWatcher({ alive: true }, now)(click(-1000)), false);
  assert.equal(leftToWatcher({ alive: false }, now)(click(1000)), false);
});

test('the lines said about clicks and a missing watcher', () => {
  assert.match(pendingText(['one'], 3), /clicked 3 buttons[\s\S]*\n  one\n {2}… and 2 more/);
  assert.match(watcherText({ ageMs: null }), /no heartbeat/);
  assert.match(watcherText({ ageMs: 180000 }), /3 min ago/);
});

test('lines nobody vouches for are not counted as clicks', () => {
  const one = Object.assign(['PENDING a', 'UNVERIFIED b'], { unverified: 1 });
  assert.match(pendingText(one, 2), /^The owner clicked 1 button on the monitor[^\n]*1 more line is marked UNVERIFIED/);
  const none = pendingText(Object.assign(['UNVERIFIED b', 'UNVERIFIED c'], { unverified: 2 }), 2);
  assert.match(none, /^requests\.jsonl holds 2 pending lines[^\n]*no click of the owner/);
  assert.doesNotMatch(none, /The owner clicked|Handle each/);
});
