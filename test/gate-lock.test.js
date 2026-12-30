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
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), JSON.stringify({ space, ...(body.procStart && { startFormat: 'C UTC' }), ...body }));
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

// R10: a start time is read in C and UTC by everyone, so a holder and a waiter in different languages or zones agree; a lock of an older
// version, written in its holder's own language and zone, is not taken from a live holder.
test('a lock written in another zone or language by an older version is kept while its holder lives', () => {
  const dir = tmp();
  const file = lock.lockFile('id-OLD', dir);
  const now = { alive: () => true, startOf: () => 'Tue Dec 29 12:27:03 2026' }; // read now, C and UTC
  const write = (procStart, at = new Date().toISOString()) => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, space, procStart, task: 'OLD', at }));
  write('Tue Dec 29 14:27:03 2026'); // the same moment, read in UTC+2
  assert.equal(lock.acquire('id-OLD', { dir, probes: now }).ok, false, 'another zone');
  write('Tue 29 Dec 14:27:03 2026');
  assert.equal(lock.acquire('id-OLD', { dir, probes: now }).ok, false, 'en_GB');
  write('Di. 29 Dez. 14:27:03 2026');
  assert.equal(lock.acquire('id-OLD', { dir, probes: now }).ok, false, 'another language: not known, so alive');
  write('Di. 29 Dez. 14:27:03 2026', new Date(Date.now() - lock.MAX_UNVERIFIED_HOLD_MS - 1000).toISOString());
  const awake = (() => { let ms = 0; return () => (ms += lock.AGED_CONFIRM_MS); })(); // each look one renewal period of awake time later
  assert.equal(lock.acquire('id-OLD', { dir, waitMs: 2000, pollMs: 20, probes: { ...now, mono: awake } }).ok, true, '...until older than any gate, and not renewed while this waiter watched');
  write('Tue Dec 29 12:27:41 2026');
  assert.equal(lock.acquire('id-OLD', { dir, probes: now }).ok, true, 'another process on that pid');
});

// TASK-672 (audit P4-F5): a holder in another container cannot be judged from here; after a 4-hour sleep its lock looked stale on wake,
// before its renewal timer (which runs on awake time) had run, and a second gate started beside it.
test('a lock stale by age alone is broken only when it stayed unrenewed for a renewal period of the waiter\'s awake time', () => {
  const dir = tmp();
  const file = lock.lockFile('id-MAIN', dir);
  const body = JSON.stringify({ pid: 4242, space: 'linux-elsewhere', task: 'MAIN', at: new Date(Date.now() - 4 * 3600 * 1000).toISOString() });
  fs.writeFileSync(file, body);
  const asleepJustNow = lock.acquire('id-MAIN', { dir, waitMs: 300, pollMs: 20, probes: { mono: () => 1000 } });
  assert.equal(asleepJustNow.ok, false, 'not at once after a wake');
  assert.equal(fs.readFileSync(file, 'utf8'), body, 'the holder keeps its lock');
  let ms = 0;
  const watched = lock.acquire('id-MAIN', { dir, waitMs: 2000, pollMs: 20, probes: { mono: () => (ms += lock.AGED_CONFIRM_MS / 2) } });
  assert.equal(watched.ok, true, 'unrenewed for longer than a renewal period: left behind');
  lock.release('id-MAIN', { dir });
});

// Review of TASK-672: the watch lived inside one acquire(), so callers that only try (waitMs 0, in a loop: the machine lock, verify.js)
// started it again at every call and never broke a lock stale by age alone.
test('the watch of a lock stale by age alone goes on across tries with no wait', () => {
  const dir = tmp();
  const file = lock.lockFile('id-TRY', dir);
  fs.writeFileSync(file, JSON.stringify({ pid: 4242, space: 'linux-elsewhere', task: 'TRY', at: new Date(Date.now() - 4 * 3600 * 1000).toISOString() }));
  let ms = 0;
  const probes = { mono: () => ms };
  assert.equal(lock.acquire('id-TRY', { dir, probes }).ok, false, 'first try: the watch starts');
  ms += lock.AGED_CONFIRM_MS / 2;
  assert.equal(lock.acquire('id-TRY', { dir, probes }).ok, false, 'not yet');
  ms += lock.AGED_CONFIRM_MS / 2;
  assert.equal(lock.acquire('id-TRY', { dir, probes }).ok, true, 'a renewal period later, over three tries');
  lock.release('id-TRY', { dir });
});

test('liveGateHolders shows a gate whose lock holds a start time of an older version, in any language', () => {
  const dir = tmp();
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), JSON.stringify({ space, ...body }));
  write('id-TASK-1.lock', { pid: 101, procStart: 'Di. 29 Dez. 14:27:03 2026', task: 'TASK-1' });
  write('id-TASK-2.lock', { pid: 102, procStart: 'Tue Dec 29 14:27:03 2026', task: 'TASK-2' });
  write('id-TASK-3.lock', { pid: 103, procStart: 'Tue Dec 29 12:27:44 2026', task: 'TASK-3' });
  const table = new Map([101, 102, 103].map((pid) => [pid, { start: 'Tue Dec 29 12:27:03 2026', command: 'node verify.js x' }]));
  assert.deepEqual(lock.liveGateHolders(dir, { alive: () => true, inspect: () => table }).map((h) => h.id).sort(), ['TASK-1', 'TASK-2']);
});

const psWorks = () => require('../plugin/monitor/lib/platform').startOf(process.pid) !== '';
const LOCALES = [{ LC_ALL: 'de_DE.UTF-8', TZ: 'Asia/Tokyo' }, { LC_ALL: 'ar_EG.UTF-8', TZ: 'UTC' }, { LC_ALL: 'en_GB.UTF-8' }, { LANG: '', LC_ALL: '' }];
test('with the real ps: a holder and a waiter in different languages and zones never hold one lock together', { skip: !psWorks() && 'ps is blocked here (a sandbox)' }, async () => {
  const dir = tmp();
  const gateLock = JSON.stringify(path.join(__dirname, '..', 'plugin', 'monitor', 'lib', 'gate-lock.js'));
  const holder = spawn(process.execPath, ['-e', `
    const lock = require(${gateLock});
    if (!lock.acquire('id-ENV', { dir: ${JSON.stringify(dir)}, info: { task: 'ENV' } }).ok) process.exit(3);
    process.stdout.write('held\\n'); setTimeout(() => {}, 60000);`], { env: { ...process.env, ...LOCALES[0] }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((resolve, reject) => { holder.stdout.once('data', resolve); holder.once('exit', reject); });
    for (const env of LOCALES.slice(1)) {
      const { status, stdout } = require('child_process').spawnSync(process.execPath, ['-e', `
        const lock = require(${gateLock});
        const got = lock.acquire('id-ENV', { dir: ${JSON.stringify(dir)}, info: { task: 'W' } });
        process.stdout.write(JSON.stringify({ ok: got.ok, live: lock.liveGateHolders(${JSON.stringify(dir)}).map((h) => h.pid) }));`], { env: { ...process.env, ...env }, encoding: 'utf8' });
      assert.equal(status, 0);
      assert.deepEqual(JSON.parse(stdout), { ok: false, live: [holder.pid] }, JSON.stringify(env));
    }
  } finally { holder.kill(); }
});

// R13: a holder that cannot be checked from here (ps blocked, another sandbox) keeps its lock while it waits for another one.
test('a holder that waits keeps its own locks fresh, so they are not taken over as too old', () => {
  const dir = tmp();
  const blind = { alive: () => true, startOf: () => '' };
  assert.equal(lock.acquire('id-A', { dir, probes: blind }).ok, true);
  const file = lock.lockFile('id-A', dir);
  const taken = JSON.parse(fs.readFileSync(file, 'utf8'));
  const later = Date.now() + lock.MAX_UNVERIFIED_HOLD_MS + 60000; // the gate still waits, past the limit
  assert.equal(lock.holderAlive(taken, { ...blind, now: later }), false, 'without a refresh it would be taken');
  lock.refreshHeld({ force: true, now: later - 1000 }); // what a wait does every few minutes
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(body.at, taken.at, 'at stays: it says since when');
  assert.equal(body.seenAt, new Date(later - 1000).toISOString());
  assert.equal(lock.holderAlive(body, { ...blind, now: later }), true);
  // a lock taken over meanwhile by somebody else is not written, and is no longer ours to renew
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid + 1, space, task: 'other', at: taken.at }));
  lock.refreshHeld({ force: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).seenAt, undefined);
  // a released one neither
  assert.equal(lock.acquire('id-C', { dir, probes: blind }).ok, true);
  lock.release('id-C', { dir });
  lock.refreshHeld({ force: true });
  assert.ok(!fs.existsSync(lock.lockFile('id-C', dir)));
});
