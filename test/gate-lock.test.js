const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir } = require('./helpers');
const lock = require('../plugin/monitor/lib/gate-lock');

const space = lock.pidSpace(); // a lock written by a process this one can look at

const tmp = () => tmpDir('gate-lock-');
const DEAD_PID = 2 ** 22 + 12345; // above the macOS pid range: never a live process
const probes = { alive: (pid) => pid !== DEAD_PID, startOf: () => 'Wed Nov 18 22:00:00 2026' };

test('acquire, refuse a second holder, release', () => {
  const dir = tmp();
  const first = lock.acquire('id-MAIN', { dir, info: { task: 'MAIN' }, probes });
  assert.equal(first.ok, true);
  let told = 0;
  const second = lock.acquire('id-MAIN', { dir, waitMs: 120, pollMs: 30, onWait: (h) => { told++; assert.equal(h.task, 'MAIN'); }, probes });
  assert.equal(second.ok, false);
  assert.equal(second.holder.pid, process.pid);
  assert.equal(told, 1, 'the wait is announced once');
  assert.ok(second.waitedMs >= 100);
  assert.equal(lock.release('id-MAIN', { dir }), true);
  assert.equal(lock.acquire('id-MAIN', { dir, probes }).ok, true);
});

test('acquire tells the waiter again when the holder changes («waiting for browser lock (MAIN running)»)', () => {
  const dir = tmp();
  const file = lock.lockFile('lane-full', dir);
  fs.mkdirSync(dir, { recursive: true });
  const holders = [{ pid: process.pid, space, task: 'TASK-2', browserShare: true, at: '2026-11-29T10:00:00.000Z' }, { pid: process.pid, space, task: 'MAIN', at: '2026-11-29T10:00:01.000Z' }];
  fs.writeFileSync(file, JSON.stringify(holders[0]));
  const seen = [];
  let polls = 0;
  const result = lock.acquire('lane-full', {
    dir, waitMs: 400, pollMs: 20, probes,
    onWait: (holder) => {
      seen.push(holder.task);
      // the first holder leaves and MAIN takes the lock while we wait
      if (holder.task === 'TASK-2') fs.writeFileSync(file, JSON.stringify(holders[1]));
      polls++;
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(seen, ['TASK-2', 'MAIN'], 'each holder announced once');
  assert.equal(polls, 2);
});

test('a lock of a dead pid, of a recycled pid, or left unreadable is taken over; a live one is not', () => {
  const dir = tmp();
  const file = lock.lockFile('id-X', dir);
  fs.writeFileSync(file, JSON.stringify({ pid: DEAD_PID, space, task: 'X' }));
  assert.equal(lock.acquire('id-X', { dir, probes }).ok, true, 'dead pid');
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, space, procStart: 'Mon Nov 16 09:00:00 2026', task: 'X' }));
  assert.equal(lock.acquire('id-X', { dir, probes }).ok, true, 'same pid number, another process');
  fs.writeFileSync(file, '{"pid":');
  assert.equal(lock.acquire('id-X', { dir, probes }).ok, false, 'a half-written lock is fresh: its holder is still writing');
  fs.utimesSync(file, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  assert.equal(lock.acquire('id-X', { dir, probes }).ok, true, 'unreadable for a minute');
  // ps not allowed (sandbox): a live pid is trusted
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, space, procStart: 'Mon Nov 16 09:00:00 2026' }));
  assert.equal(lock.acquire('id-X', { dir, probes: { alive: () => true, startOf: () => '' } }).ok, false);
});

test('release leaves a lock that belongs to someone else', () => {
  const dir = tmp();
  fs.writeFileSync(lock.lockFile('id-Y', dir), JSON.stringify({ pid: process.pid + 1 }));
  assert.equal(lock.release('id-Y', { dir }), false);
  assert.ok(fs.existsSync(lock.lockFile('id-Y', dir)));
  assert.equal(lock.release('id-none', { dir }), false);
});

test('dirLockName: one name per real directory', () => {
  const dir = tmp();
  const link = path.join(tmp(), 'link');
  fs.symlinkSync(dir, link);
  assert.equal(lock.dirLockName(dir), lock.dirLockName(`${dir}/`));
  assert.equal(lock.dirLockName(dir), lock.dirLockName(link));
  assert.notEqual(lock.dirLockName(dir), lock.dirLockName(path.dirname(dir)));
  assert.match(lock.dirLockName(dir), /^dir-[\w.-]+-[0-9a-f]{12}$/);
});

// Real processes racing for one lock that starts out stale: at no moment may two of them be inside.
test('8 processes racing over a stale lock never hold it together', async () => {
  const dir = tmp();
  fs.writeFileSync(lock.lockFile('race', dir), JSON.stringify({ pid: DEAD_PID, space }));
  const journal = path.join(dir, 'journal.txt');
  const worker = `
    const fs = require('fs');
    const lock = require(${JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'gate-lock.js'))});
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    for (let round = 0; round < 5; round++) {
      const got = lock.acquire('race', { dir: ${JSON.stringify(dir)}, waitMs: 30000, pollMs: 5 });
      if (!got.ok) process.exit(2);
      fs.appendFileSync(${JSON.stringify(journal)}, 'in ' + process.pid + '\\n');
      sleep(3);
      fs.appendFileSync(${JSON.stringify(journal)}, 'out ' + process.pid + '\\n');
      lock.release('race', { dir: ${JSON.stringify(dir)} });
    }`;
  const codes = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => spawn(process.execPath, ['-e', worker], { stdio: 'ignore' }).on('close', resolve))));
  assert.deepEqual(codes, Array(8).fill(0));
  const lines = fs.readFileSync(journal, 'utf8').trim().split('\n');
  assert.equal(lines.length, 80);
  for (let i = 0; i < lines.length; i += 2) {
    const [a, pidIn] = lines[i].split(' ');
    const [b, pidOut] = lines[i + 1].split(' ');
    assert.deepEqual([a, b, pidIn], ['in', 'out', pidOut], `overlap at line ${i}`);
  }
  assert.ok(!fs.existsSync(lock.lockFile('race', dir)));
});

// liveGateHolders: a live pid is not enough, the process must be the one that wrote the lock.
test('liveGateHolders ignores a lock whose pid was reused by another process', () => {
  const dir = tmp();
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), JSON.stringify({ space, ...body }));
  const START = 'Wed Nov 18 22:00:00 2026';
  write('id-TASK-1.lock', { pid: 101, procStart: START, task: 'TASK-1' }); // same process
  write('id-TASK-2.lock', { pid: 102, procStart: START, task: 'TASK-2' }); // pid reused: started later
  write('id-TASK-3.lock', { pid: 103, task: 'TASK-3' }); // old lock, runs verify.js
  write('id-TASK-4.lock', { pid: 104, task: 'TASK-4' }); // old lock, pid reused by something else
  write('id-TASK-5.lock', { pid: 105, procStart: START, task: 'TASK-5' }); // ps knows nothing: trust the pid
  write('id-TASK-6.lock', { pid: DEAD_PID, procStart: START, task: 'TASK-6' }); // dead
  write('dir-x.lock', { pid: 101, procStart: START }); // not an id lock
  const table = new Map([
    [101, { start: START, command: 'node monitor/verify.js TASK-1 x' }],
    [102, { start: 'Thu Nov 19 08:00:00 2026', command: 'node monitor/verify.js TASK-2 x' }],
    [103, { start: START, command: 'node /repo/monitor/verify.js MAIN' }],
    [104, { start: START, command: '/usr/bin/ssh host' }],
  ]);
  const asked = [];
  const live = lock.liveGateHolders(dir, { alive: (pid) => pid !== DEAD_PID, inspect: (pids) => { asked.push(pids); return table; } });
  assert.deepEqual(live.map((h) => h.id).sort(), ['TASK-1', 'TASK-3', 'TASK-5']);
  assert.equal(asked.length, 1, 'one ps call for all pids');
});

test('liveGateHoldersAsync answers as liveGateHolders does, and a gate that ended while ps looked is not listed', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'id-TASK-1.lock'), JSON.stringify({ space, pid: 101, task: 'TASK-1' }));
  assert.deepEqual(await lock.liveGateHoldersAsync(dir, { alive: () => true, inspect: async () => new Map() }), [{ pid: 101, id: 'TASK-1' }]);
  let isAlive = true;
  assert.deepEqual(await lock.liveGateHoldersAsync(dir, { alive: () => isAlive, inspect: async () => { isAlive = false; return new Map(); } }), []);
});

test('liveGateHolders with the real ps: our own start time matches, a wrong one does not', () => {
  const dir = tmp();
  const mine = lock.acquire('id-MINE', { dir, info: { task: 'TASK-9' } });
  assert.equal(mine.ok, true);
  assert.deepEqual(lock.liveGateHolders(dir).map((h) => h.id), ['TASK-9']);
  const body = JSON.parse(fs.readFileSync(mine.file, 'utf8'));
  if (!body.procStart) return; // ps blocked in this environment: pid is trusted
  fs.writeFileSync(mine.file, JSON.stringify({ ...body, procStart: 'Mon Jan  1 00:00:00 2001' }));
  assert.deepEqual(lock.liveGateHolders(dir), []);
});
