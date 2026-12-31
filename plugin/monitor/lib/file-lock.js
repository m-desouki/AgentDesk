// Lock files shared by every writer of the monitor's state. No dependencies.
// A lock is a file created with O_EXCL (atomic on a local disk) that holds at least { pid, at }.
// Two users build on this: the short read-modify-write locks of safe-write.js / archive-feed.js (withFileLock), and the
// long gate locks of gate-lock.js (which add the process start time and a wait of minutes).
//
// Breaking a stale lock always happens under a second short-lived file (`<lock>.break`), and the lock is looked at again
// under it. Without that, two waiters that both saw the same stale lock could each unlink, and the slower one would
// remove the faster one's fresh lock.
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { readStateText } = require('./state-file');
const { shownPath } = require('./cli-command');
const { pidAlive } = require('./pid-alive');
const files = require('./platform/files');
const { startOf: procStart, inspectPids } = require('./platform');

const BREAK_STALE_MS = 10000;
const BUSY_WAIT_MS = 1000; // Windows: how long a file that another program holds is tried again, where a change would be lost otherwise

// A synchronous wait. Whoever must keep something fresh while this process waits (gate-lock.js: the locks it holds) adds itself with onSleep.
const sleepers = [];
const onSleep = (fn) => { sleepers.push(fn); };
const sleep = (ms) => {
  for (const fn of sleepers) { try { fn(); } catch { /* never stops the wait */ } }
  return Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Which set of process numbers this process lives in. A pid means something only there: in a container, or a Linux sandbox started
// with its own pid namespace, the pids of everybody else look dead (or belong to other programs). Linux: the pid namespace, plus the
// host name because a namespace number says nothing on another machine (hashed: only equality matters). The number of the machine's
// own namespace survives a reboot, so a lock left by a crash still counts as local. '' = cannot be read, which never equals anything.
// Other systems have no pid namespaces.
const readPidSpace = () => {
  if (process.platform !== 'linux') return process.platform;
  try { return `linux-${crypto.createHash('sha256').update(`${os.hostname()} ${fs.readlinkSync('/proc/self/ns/pid')}`).digest('hex').slice(0, 16)}`; } catch { return ''; }
};
let ownPidSpace = null;
const pidSpace = () => (ownPidSpace === null ? (ownPidSpace = readPidSpace()) : ownPidSpace);

// Can the pid in this record (a lock, a pid file) be judged from here? A record of an older version has no `space`: on Linux nobody
// knows where it was written, elsewhere there is only one place.
const pidIsLocal = (record) => {
  if (!record.space) return process.platform !== 'linux';
  return record.space === pidSpace();
};

// { holder } for a readable lock, { unreadable, ageMs } for an empty or half-written one, { missing } when it is gone (busy: or when Windows
// does not open it now). ageMs is always the age of the file.
const readHolder = (file, { waitMs } = {}) => {
  let text;
  // isBusy, here and below: on Windows a lock that was just deleted and is still open somewhere
  try { text = readStateText(file, { waitMs }); } catch (e) { if (e.code === 'ENOENT') return { missing: true }; if (files.isBusy(e)) return { missing: true, busy: true }; throw e; }
  let ageMs = 0;
  let mtimeMs = 0;
  try { ({ mtimeMs } = fs.statSync(file)); ageMs = Date.now() - mtimeMs; } catch { return { missing: true }; }
  try { const holder = JSON.parse(text); if (holder && typeof holder === 'object') return { holder, ageMs, mtimeMs }; } catch { /* half-written or garbage: handled by age */ }
  return { unreadable: true, ageMs, mtimeMs };
};
const isSameLock = (one, other) => !one.missing && !other.missing && one.mtimeMs === other.mtimeMs && JSON.stringify(one.holder) === JSON.stringify(other.holder);

// Remove the lock only if isStale(state) still says so when looked at under the break file. Returns true when it was removed.
const breakStale = (file, isStale) => {
  const guard = `${file}.break`;
  let fd;
  try { fd = fs.openSync(guard, 'wx'); } catch (e) {
    if (e.code !== 'EEXIST' && !files.isBusy(e)) throw e;
    try { if (Date.now() - fs.statSync(guard).mtimeMs > BREAK_STALE_MS) fs.unlinkSync(guard); } catch { /* someone else removed it */ }
    return false;
  }
  try {
    const state = readHolder(file);
    if (!isStale(state)) return false;
    // While its holder was looked for, a writer that was only just ending may have removed its lock, and the next one made its own. That one is
    // not to be removed: two writers would work at once and one change would be lost, without a word. The same lock again: its holder was gone
    // before this second look, so only somebody with the break file could remove it now.
    if (!isSameLock(state, readHolder(file))) return false;
    try { files.remove(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return true;
  } finally {
    fs.closeSync(fd);
    try { files.remove(guard); } catch { /* already gone */ }
  }
};

// Create the lock file with its body, or return false when it exists.
const tryCreate = (file, body) => {
  let fd;
  try { fd = fs.openSync(file, 'wx'); } catch (e) { if (e.code === 'EEXIST' || files.isBusy(e)) return false; throw e; }
  try { fs.writeSync(fd, body); } finally { fs.closeSync(fd); }
  return true;
};

// ---- Short locks: held for milliseconds around one read-modify-write. ----
// Stale when the pid in it is gone (taken over at once: a writer that was killed must not block the next one), as long as that pid
// can be judged from here (pidIsLocal). A lock from another container or sandbox is judged by age only: its holder looks dead from
// here while it is writing, and taking its lock let two writers overlap. A lock with no
// pid (empty, half-written, or left by an older version) is stale once older than staleMs. A lock whose holder is still
// alive is NOT broken after staleMs (0.2.1: a slow writer lost its lock to a waiter and two writes raced); only after
// HELD_ALIVE_MAX_MS, which covers a hung writer and a pid that the system gave to another process.
const SHORT_STALE_MS = 10000;
const HELD_ALIVE_MAX_MS = 2 * 60 * 1000;
const SHORT_WAIT_MS = 3000;
// A hook lives for one event: what it cannot write is lost, and Claude Code ends it after 10 s. It gives its locks one common end (Date.now()
// based) in place of the wait for each: longer when many write at once, and early enough to log what was not written.
let commonEnd = 0;
const waitForLocksUntil = (end) => { commonEnd = end; };

// sleptMs: how long the machine slept while this waiter waited. A live holder's age counts awake time only: it was asleep too, in the
// middle of its write, and breaking its lock on wake let both write and one change be lost (TASK-672, audit P7-L2).
const shortLockStale = (state, staleMs, alive = pidAlive, sleptMs = 0) => {
  if (state.missing) return false;
  const pid = state.holder && state.holder.pid;
  if (!(Number.isInteger(pid) && pid > 0)) return state.ageMs > staleMs;
  if (pidIsLocal(state.holder) && !alive(pid)) return true;
  return state.ageMs - sleptMs > Math.max(staleMs, HELD_ALIVE_MAX_MS);
};

// The monotonic clock, ms: it does not run while the machine sleeps (macOS and Linux), the day's clock does.
const monotonicMs = () => Number(process.hrtime.bigint() / 1000000n);

// now, mono: for tests.
const withFileLock = (lockFile, work, { waitMs, staleMs = SHORT_STALE_MS, what = lockFile, alive = pidAlive, now = Date.now, mono = monotonicMs } = {}) => {
  const mine = { pid: process.pid, space: pidSpace(), at: new Date().toISOString() };
  const body = `${JSON.stringify(mine)}\n`;
  const began = now();
  const monoBegan = mono();
  const deadline = waitMs === undefined && commonEnd ? commonEnd : began + (waitMs ?? SHORT_WAIT_MS);
  // the time this wait spent asleep: it neither ages a live holder's lock nor uses up the wait
  const sleptHere = () => Math.max(0, (now() - began) - (mono() - monoBegan));
  const isStale = (state) => shortLockStale(state, staleMs, alive, sleptHere());
  for (let wait = 5; !tryCreate(lockFile, body); wait = Math.min(wait * 2, 100)) {
    if (isStale(readHolder(lockFile)) && breakStale(lockFile, isStale)) continue;
    if (now() > deadline + sleptHere()) throw new Error(`could not lock ${shownPath(what)} (waited ${now() - began} ms)`);
    sleep(wait + Math.floor(Math.random() * wait));
  }
  try { return work(); }
  finally {
    // only our own lock: after a stale takeover the file belongs to somebody else (in another container perhaps with the same pid)
    // Patient: a lock that stays because it could not be read for a moment keeps every writer out for as long as this process lives.
    const { holder } = readHolder(lockFile, { waitMs: BUSY_WAIT_MS });
    if (holder && holder.pid === mine.pid && holder.space === mine.space && holder.at === mine.at) { try { files.remove(lockFile); } catch { /* already gone */ } }
  }
};

// For the server's event loop: waits without blocking while the lock is held, so that the write that follows finds it free. It takes
// nothing: that write locks as ever, and gives up as ever on a lock that stays held.
const lockFreed = async (lockFile, { waitMs = SHORT_WAIT_MS } = {}) => {
  const end = Date.now() + waitMs;
  const isHeld = () => fs.existsSync(lockFile) && !shortLockStale(readHolder(lockFile), SHORT_STALE_MS);
  for (let wait = 5; isHeld() && Date.now() < end; wait = Math.min(wait * 2, 100)) await new Promise((resolve) => setTimeout(resolve, wait));
};

module.exports = { lockFreed, monotonicMs, sleep, onSleep, pidSpace, pidIsLocal, procStart, pidAlive, inspectPids, readHolder, breakStale, tryCreate, withFileLock, waitForLocksUntil, shortLockStale, BUSY_WAIT_MS, SHORT_STALE_MS, HELD_ALIVE_MAX_MS };
