'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { carriedOf, firstRunOf } = require('../plugin/monitor/lib/run-legs');

const at = (minute) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const first = { status: 'done', startedAt: at(0), endedAt: at(10), updatedAt: at(12), expectedMs: 3600000 };

test('a resume keeps the first start, the guess and every leg before it', () => {
  const carried = carriedOf(first);
  assert.deepEqual(carried, { firstStartedAt: at(0), guessMs: 3600000, legs: [{ startedAt: at(0), ms: 600000, status: 'done', resume: false }] });
  const again = carriedOf({ ...carried, status: 'failed', startedAt: at(20), endedAt: at(21), resumes: 1, expectedMs: 60000 });
  assert.deepEqual([again.firstStartedAt, again.guessMs], [at(0), 3600000]);
  assert.deepEqual(again.legs.map((leg) => [leg.ms, leg.status, leg.resume]), [[600000, 'done', false], [60000, 'failed', true]]);
});

test('a row resumed before legs were kept has no first run to learn from, and none is made up', () => {
  const old = { status: 'done', startedAt: at(20), endedAt: at(21), resumes: 1, expectedMs: 60000 };
  assert.equal(firstRunOf(old), null);
  const carried = carriedOf(old);
  assert.deepEqual(Object.keys(carried), ['legs']);
  assert.equal(firstRunOf({ ...old, ...carried, resumes: 2 }), null);
});

test('many resumes keep 20 legs: the first, and the latest ones', () => {
  let row = first;
  for (let n = 1; n <= 30; n += 1) row = { ...row, ...carriedOf(row), resumes: n, startedAt: at(n * 2), endedAt: at(n * 2 + 1) };
  assert.equal(row.legs.length, 20);
  assert.deepEqual([row.legs[0].startedAt, row.legs[0].resume, row.legs[1].startedAt, row.legs[19].startedAt], [at(0), false, at(22), at(58)]);
  assert.equal(firstRunOf(row).ms, 600000);
});
