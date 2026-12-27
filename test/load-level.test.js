// The machine load levels (lib/load-level.js): one definition from the real core count, and the danger state's time rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { limitsOf, levelOf, createTracker, coreCount, testConcurrency } = require('../plugin/monitor/lib/load-level');

test('limits from the core count: n=10 -> high from 10, danger above 30; n=8 -> 8 and 24', () => {
  assert.deepEqual(limitsOf({ cores: 10 }), { cores: 10, high: 10, danger: 30, leave: 24 });
  const eight = limitsOf({ cores: 8 });
  assert.equal(eight.high, 8);
  assert.equal(eight.danger, 24);
});

test('the real core count is the default', () => {
  const real = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  assert.equal(coreCount(), real);
  assert.equal(limitsOf().danger, 3 * real);
});

test('levels: safe under n, high from n up to and with 3n, danger above 3n', () => {
  const l = limitsOf({ cores: 10 });
  assert.equal(levelOf(9.9, l), 'safe');
  assert.equal(levelOf(10, l), 'high');
  assert.equal(levelOf(30, l), 'high');
  assert.equal(levelOf(30.1, l), 'danger');
  const n8 = limitsOf({ cores: 8 });
  assert.deepEqual([7.9, 8, 24, 24.5].map((v) => levelOf(v, n8)), ['safe', 'high', 'high', 'danger']);
});

test('scheduler.loadStart moves only the start of high; danger stays 3n', () => {
  const l = limitsOf({ cores: 10, loadStart: 6 });
  assert.equal(l.high, 6);
  assert.equal(l.danger, 30);
  assert.equal(levelOf(7, l), 'high');
});

test('tracker: danger only after 60 s above 3n; a reading above 3n before that shows as high', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  const at = (s) => s * 1000;
  assert.deepEqual(t.step({ one: 40, at: at(0), limits }), { level: 'high', danger: false, since: null, change: '' });
  assert.equal(t.step({ one: 40, at: at(55), limits }).danger, false);
  const entered = t.step({ one: 40, at: at(60), limits });
  assert.deepEqual(entered, { level: 'danger', danger: true, since: at(60), change: 'enter' });
});

test('tracker: a dip under 3n restarts the 60 s', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  t.step({ one: 40, at: 0, limits });
  t.step({ one: 29, at: 30000, limits });
  t.step({ one: 40, at: 35000, limits });
  assert.equal(t.step({ one: 40, at: 90000, limits }).danger, false);
  assert.equal(t.step({ one: 40, at: 95000, limits }).change, 'enter');
});

test('tracker: leaves only after 2 min under 0.8 x 3n; between 0.8 x 3n and 3n it stays danger', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  t.step({ one: 40, at: 0, limits });
  t.step({ one: 40, at: 60000, limits });
  assert.equal(t.step({ one: 26, at: 400000, limits }).level, 'danger'); // under 3n, above 24: still danger
  assert.equal(t.step({ one: 20, at: 410000, limits }).danger, true);
  assert.equal(t.step({ one: 25, at: 470000, limits }).danger, true); // back above 24: the 2 min start again
  t.step({ one: 20, at: 480000, limits });
  assert.equal(t.step({ one: 20, at: 595000, limits }).danger, true);
  const left = t.step({ one: 20, at: 600000, limits });
  assert.equal(left.change, 'leave');
  assert.equal(left.level, 'high');
});

test('test runs use half the cores, at least 1', () => {
  assert.equal(testConcurrency(10), 5);
  assert.equal(testConcurrency(1), 1);
  assert.equal(testConcurrency(3), 1);
});
