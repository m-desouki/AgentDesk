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

// The server samples every 5 s; a longer gap is a machine sleep (TASK-672), so the tracker is driven at that pace.
const walk = (t, limits, from, to, one) => { let r; for (let s = from; s <= to; s += 5) r = t.step({ one, at: s * 1000, limits }); return r; };

test('tracker: danger only after 20 s above 3n; a reading above 3n before that shows as high', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  const at = (s) => s * 1000;
  assert.deepEqual(t.step({ one: 40, at: at(0), limits }), { level: 'high', danger: false, since: null, change: '' });
  assert.equal(walk(t, limits, 5, 15, 40).danger, false);
  const entered = t.step({ one: 40, at: at(20), limits });
  assert.deepEqual(entered, { level: 'danger', danger: true, since: at(20), change: 'enter' });
});

test('tracker: one reading at or under 3n does not restart the 20 s; two in a row do', () => {
  const limits = limitsOf({ cores: 10 });
  const one = createTracker();
  walk(one, limits, 0, 10, 40);
  assert.equal(one.step({ one: 30, at: 15000, limits }).change, '');
  assert.equal(one.step({ one: 40, at: 20000, limits }).change, 'enter');
  const two = createTracker();
  walk(two, limits, 0, 10, 40);
  walk(two, limits, 15, 20, 29);
  assert.equal(walk(two, limits, 25, 40, 40).danger, false);
  assert.equal(two.step({ one: 40, at: 45000, limits }).change, 'enter');
});

test('tracker: the danger starts only on a reading above 3n', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  walk(t, limits, 0, 15, 40);
  assert.equal(t.step({ one: 29, at: 20000, limits }).danger, false);
  assert.equal(t.step({ one: 40, at: 25000, limits }).change, 'enter');
});

test('tracker: leaves only after 2 min under 0.8 x 3n; between 0.8 x 3n and 3n it stays danger', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  assert.equal(walk(t, limits, 0, 20, 40).change, 'enter');
  assert.equal(walk(t, limits, 65, 400, 26).level, 'danger'); // under 3n, above 24: still danger
  assert.equal(walk(t, limits, 405, 465, 20).danger, true);
  assert.equal(walk(t, limits, 470, 475, 25).danger, true); // back above 24: the 2 min start again
  assert.equal(walk(t, limits, 480, 595, 20).danger, true);
  const left = t.step({ one: 20, at: 600000, limits });
  assert.equal(left.change, 'leave');
  assert.equal(left.level, 'high');
});

// TASK-672 (audit P4-F9): the lid closed 20 s into a high load; the load average is not updated asleep, so on wake it still reads high.
test('tracker: a machine sleep is no time above or under the line', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  walk(t, limits, 0, 10, 40);
  assert.equal(t.step({ one: 40, at: 610000, limits }).change, '', 'ten minutes asleep do not enter the danger');
  assert.equal(walk(t, limits, 615, 615, 40).danger, false, 'only awake time counts: 10 s + 5 s');
  assert.equal(walk(t, limits, 620, 620, 40).change, 'enter');
  walk(t, limits, 670, 700, 10);
  assert.equal(t.step({ one: 10, at: 1300000, limits }).change, '', 'nor do they count as time under it');
  assert.equal(walk(t, limits, 1305, 1380, 10).danger, true);
  assert.equal(walk(t, limits, 1385, 1390, 10).change, 'leave');
});

test('tracker: belowSince marks a fallen load, is cleared when it rises again and on leaving', () => {
  const limits = limitsOf({ cores: 10 });
  const t = createTracker();
  walk(t, limits, 0, 20, 40);
  assert.equal(t.state().belowSince, null, 'high reading');
  walk(t, limits, 25, 30, 8.5);
  assert.equal(t.state().belowSince, 25000, 'fallen reading');
  walk(t, limits, 35, 35, 40);
  assert.equal(t.state().belowSince, null, 'risen again');
  assert.equal(walk(t, limits, 40, 160, 8.5).change, 'leave');
  assert.equal(t.state().belowSince, null, 'released');
});

test('test runs use half the cores, at least 1', () => {
  assert.equal(testConcurrency(10), 5);
  assert.equal(testConcurrency(1), 1);
  assert.equal(testConcurrency(3), 1);
});
