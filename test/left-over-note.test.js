// The note a closed request is answered with (lib/requests.js): one full stop before the reminder, whatever the note ends in.
const test = require('node:test');
const assert = require('node:assert/strict');
const { cpuMs } = require('./helpers');
const { withLeftOverNote } = require('../plugin/monitor/lib/requests');

test('the left-over reminder follows a note with exactly one full stop', () => {
  for (const note of ['request a1 marked done', 'request a1 marked done.', 'request a1 marked done. ']) {
    assert.equal(withLeftOverNote(note), 'request a1 marked done. If any part of it is still to do, join that part to an open task, drop it with the reason said, or record it as a task now', note);
  }
});

test('a very long run of spaces is trimmed fast', () => {
  const ms = cpuMs(() => assert.ok(withLeftOverNote(`${' '.repeat(200000)}x`).endsWith('x. If any part of it is still to do, join that part to an open task, drop it with the reason said, or record it as a task now')));
  assert.ok(ms < 1000, `${ms} ms`);
});
