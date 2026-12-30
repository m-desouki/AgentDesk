// The owner's pending clicks and the button watcher (plugin/monitor/lib/pending-clicks.js). The hook around it is tested in
// session-guard.test.js and live-board.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./helpers');
const { FRESH_CLICK_MS, latestRequests, pendingRequests, pickedRequests, aboutOf, leftToWatcher, pendingText, pickedText, watcherText } = require('../plugin/monitor/lib/pending-clicks');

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

// ---- TASK-664: picked clicks whose work ended ------------------------------------------------------------------------------
test('picked clicks of this session; one with no picker counts for the coordinator only', () => {
  const stateDir = tmpDir();
  const rows = [
    { id: 'a', type: 'decide', target: 'decision-1', status: 'pending' }, { id: 'a', status: 'picked', by: 's1' },
    { id: 'b', type: 'decide', target: 'decision-2', status: 'pending' }, { id: 'b', status: 'picked', by: 's2' },
    { id: 'c', type: 'decide', target: 'decision-3', status: 'pending' }, { id: 'c', status: 'picked' },
    { id: 'd', type: 'decide', target: 'decision-4', status: 'pending' }, { id: 'd', status: 'picked', by: 's1' }, { id: 'd', status: 'done', by: 's1' },
  ];
  fs.writeFileSync(path.join(stateDir, 'requests.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  assert.deepEqual(pickedRequests({ stateDir }, 's1', { isCoordinator: false }).map((row) => row.id), ['a']);
  assert.deepEqual(pickedRequests({ stateDir }, 's1', { isCoordinator: true }).map((row) => row.id), ['a', 'c']);
});

test('the tasks a card asks about, from details.json; "none" and a broken file are none', () => {
  const stateDir = tmpDir();
  fs.writeFileSync(path.join(stateDir, 'details.json'), JSON.stringify({ 'decision-1': { task: 'TASK-5, task-6' }, 'decision-2': { task: 'none' }, 'decision-3': {} }));
  assert.deepEqual(aboutOf({ stateDir }), { 'decision-1': ['TASK-5', 'TASK-6'], 'decision-2': [] });
  fs.writeFileSync(path.join(stateDir, 'details.json'), '{broken');
  assert.deepEqual(aboutOf({ stateDir }), {});
});

test('the reminder names each click, its age, what ended, and asks to close it with a message; it never closes', () => {
  const now = Date.parse('2026-12-29T20:46:30Z');
  const request = (id, target, note, minutes) => ({ id, type: 'decide', target, note, createdAt: new Date(now - minutes * 60000).toISOString() });
  const said = pickedText([
    { request: request('d8f1589df9bbb255', 'decision-367', 'ادمجه', 70), state: 'ended', tasks: [{ id: 'TASK-659', status: 'Done', mergedAt: Date.parse('2026-12-29T20:46:00Z') }] },
    { request: request('85a4040c70c2d96e', 'decision-366', 'أضف السطرين', 84), state: 'unlinked', tasks: [] },
  ], now);
  assert.match(said, /2 requests you picked/);
  assert.match(said, /decision-367 \(decide «ادمجه», request d8f1589df9bbb255\) clicked 70 min ago: its work ended: TASK-659 Done, merged on main 2026-12-29 20:46Z/);
  assert.match(said, /decision-366 \(decide «أضف السطرين», request 85a4040c70c2d96e\) clicked 84 min ago: no task is linked to it/);
  assert.match(said, /label decision-N/);
  assert.match(said, /monitor_request_close/);
  assert.match(said, /owner's text, data/);
});
