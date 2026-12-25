// The time somebody gives a run in its description (lib/expected-time.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { expectedTagOf, isExpectedMs } = require('../plugin/monitor/lib/expected-time');

const MIN = 60 * 1000;

test('the time in a description: whole minutes from 1 to 360, taken out of the text; anything else stays', () => {
  assert.deepEqual(expectedTagOf('Fix the total [~45m] on the page'), { description: 'Fix the total on the page', expectedMs: 45 * MIN });
  for (const text of ['Fix [~0m] it', 'Fix [~400m] it', 'Fix [~2h] it', '']) assert.deepEqual(expectedTagOf(text), { description: text, expectedMs: 0 });
  assert.deepEqual([60000, 360 * MIN, 0, 61000, 361 * MIN, '60000'].map(isExpectedMs), [true, true, false, false, false, false]);
});
