// The machine lock: one heavy test run at a time on this computer, of ANY project (a full gate, AgentDesk's own `npm test`), on top
// of each project's own gate locks (lib/gate-lock.js). Two or three full suites at once load the machine until tests with time limits fail.
//
// The lock is the operating system's, on one file that is never deleted, renamed or rewritten: <home>/locks/heavy.klock (home: homeOf(),
// so ~/.agentdesk of the account, or AGENTDESK_HOME in the tests). The holder keeps the file open with an exclusive lock; when it ends,
// however it ends, the system lets go. So there is no heartbeat, no start-time compare and no breaking of stale locks.
//   macOS    in this process: open(O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_EXLOCK (0x20)), tried every 2 s. Tested.
//   Linux    a helper child `flock -x <file> sh -c 'echo held; exec cat'`: it holds the lock until our end of its stdin closes. Not
//            tested yet, so off unless AGENTDESK_MACHINE_LOCK_MECH=kernel; until then Linux uses the fallback.
//   Windows  in this process: open(O_RDWR | UV_FS_O_EXLOCK (0x10000000)), share mode 0, so a second open fails with EBUSY. The
//            constant is libuv's (include/uv/win.h; src/win/fs.c sets share = 0; src/win/error.c maps a sharing violation to
//            UV_EBUSY). Not tested on Windows yet, so off unless AGENTDESK_MACHINE_LOCK_MECH=kernel.
//   fallback the file lock of lib/gate-lock.js ('heavy' in the same folder), judged by pid and start time.
// A self-test on first use: right after taking the lock, a second open in this process must fail. If it does not, the flag did
// nothing (another system, a network home): the fallback is used. A kernel holder and a fallback holder do not keep each other out.
//
// <home>/locks/heavy.holder.json says who holds it, for the page and the log only: { v, mech, pid, token, project, task, lane, kind,
// at, runAt?, expectedSeconds, maxSeconds, pgid? }. Exclusion never depends on it. Written only by the holder, {} on a clean release.
//
// Waiting never fails a run: after AGENTDESK_GATE_MACHINE_WAIT_S (3600) seconds of waiting, counted as the sum of poll steps of at
// most twice the poll interval (a closed lid uses none of it), or at once when the holder is past its own cap (runAt or at, plus
// maxSeconds), the waiter gives up, takes the second-level lock heavy-2.klock the same way (so runs that gave up still go one at a
// time among themselves), and then runs, saying so. AGENTDESK_MACHINE_LOCK=off skips the lock.
//
// Re-entry: the holder gives its lane AGENTDESK_MACHINE_LOCK_TOKEN; a nested run whose token is the one in a holder file whose pid
// is alive skips the wait. A token alone is not trusted, so a holder that could not write its holder file (a sandbox) gives its lane
// AGENTDESK_MACHINE_LOCK=off instead: a nested run would otherwise wait for the run it is part of.
// A folder the file lock cannot be made in (a sandbox) holds nobody: the run starts at once and says so.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { homeOf } = require('./session-binding');
const { pidAlive } = require('./pid-alive');

const O_EXLOCK_DARWIN = 0x20;
const UV_FS_O_EXLOCK_WIN = 0x10000000;
const POLL_MS = 2000;
const DEFAULT_WAIT_S = 3600;
const TEST_MAX_S = 1800;
const ORPHAN_WAIT_MS = 120000;
const LEVELS = 2;
const MAX_INFO_BYTES = 64 * 1024;
const NOT_WRITABLE = ['EACCES', 'EPERM', 'EROFS'];
const NO_KERNEL = ['ENOTSUP', 'EINVAL', 'EOPNOTSUPP', 'ENOSYS'];
const BUSY = ['EAGAIN', 'EWOULDBLOCK', 'EBUSY'];

// file-lock's sleep: a gate that waits here renews the project locks it holds (gate-lock.js)
const sleepMs = (ms) => require('./file-lock').sleep(Math.max(1, ms));

const locksDir = (env = process.env) => path.join(homeOf(env), 'locks');
const baseName = (level) => (level ? `heavy-${level + 1}` : 'heavy');
const lockPath = (dir, level = 0) => path.join(dir, `${baseName(level)}.klock`);
const infoPath = (dir, level = 0) => path.join(dir, `${baseName(level)}.holder.json`);

// The kernel mechanism for this system, or 'file'. Linux and Windows stay on the file lock until a manual run on them proved theirs.
const chooseMech = (platform = process.platform, env = process.env) => {
  const asked = env.AGENTDESK_MACHINE_LOCK_MECH;
  if (asked === 'file') return 'file';
  if (platform === 'darwin') return 'darwin';
  if (asked === 'kernel' && platform === 'linux') return 'flock';
  if (asked === 'kernel' && platform === 'win32') return 'win32';
  return 'file';
};

const ownUid = (stat) => !process.getuid || stat.uid === process.getuid();
const onlyOurs = (stat) => ownUid(stat) && (process.platform === 'win32' || (stat.mode & 0o022) === 0);

// The folder and the empty lock file, made when they can be. { ok } or { ok: false, why, missing }.
const prepare = (dir, file) => {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { if (!NOT_WRITABLE.includes(e.code) && e.code !== 'EEXIST') return { ok: false, why: `the lock folder cannot be made (${e.code})` }; }
  let folder;
  try { folder = fs.lstatSync(dir); } catch { return { ok: false, missing: true, why: 'the lock file is missing and cannot be created' }; }
  if (!folder.isDirectory()) return { ok: false, why: 'the lock folder is not a folder' };
  if (!onlyOurs(folder)) return { ok: false, why: 'the lock folder could be written by another user' };
  try { if (!onlyOurs(fs.statSync(path.dirname(dir)))) return { ok: false, why: 'the folder above the locks could be written by another user' }; } catch { /* nothing above to judge */ }
  try { fs.closeSync(fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600)); }
  catch (e) { if (e.code !== 'EEXIST' && !NOT_WRITABLE.includes(e.code)) return { ok: false, why: `the lock file cannot be created (${e.code})` }; }
  let stat;
  try { stat = fs.lstatSync(file); } catch { return { ok: false, missing: true, why: 'the lock file is missing and cannot be created' }; }
  if (stat.isSymbolicLink()) return { ok: false, why: 'the lock file is a link' };
  if (!stat.isFile() || !ownUid(stat)) return { ok: false, why: 'the lock file is not a plain file of this user' };
  return { ok: true };
};

// An empty holder file, made when it is missing, so a holder that may write a file but not make one (some sandboxes) can still say
// who holds the lock. Never through a link.
const makeInfoFile = (dir, level) => {
  try { fs.closeSync(fs.openSync(infoPath(dir, level), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600)); } catch { /* there already, or not ours to make */ }
};

// Made by any AgentDesk process that can write there (the monitor server at start): a command sandbox can take the lock on a file
// that exists, but cannot create it. Both levels, and their holder files, so a sandboxed run that gave up on the first level can
// still take the second, and its holder can be named. Returns the first level's result. Never throws.
// Only inside an AgentDesk folder that is already there: starting the monitor makes no ~/.agentdesk of its own (nothing else written
// there yet stays so); the first heavy run outside a sandbox makes it.
const ensureFile = (env = process.env) => {
  try {
    const dir = locksDir(env);
    if (!fs.existsSync(path.dirname(dir))) return { ok: false, missing: true, why: 'the AgentDesk folder is not there yet' };
    const first = prepare(dir, lockPath(dir, 0));
    if (!first.ok) return first;
    prepare(dir, lockPath(dir, 1));
    for (let level = 0; level < LEVELS; level += 1) makeInfoFile(dir, level);
    return first;
  } catch (e) { return { ok: false, why: e.message }; }
};

const readInfo = (dir, level = 0) => {
  const file = infoPath(dir, level);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_INFO_BYTES) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
};
// A holder file is believed while its pid runs; otherwise the holder is unknown.
const trusted = (info, alive = pidAlive) => (info && Number.isInteger(info.pid) && info.pid > 0 && alive(info.pid) ? info : null);
// In place, when no new file can be made beside it (a sandbox that lets a file be written but not created): only a plain file of
// this user, never through a link. A reader may see it half written for a moment: then the holder is unknown for that moment.
const writeInPlace = (file, text) => {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || !ownUid(stat)) return false;
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, text, 0);
    return true;
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
};
const writeInfo = (dir, level, value) => {
  const file = infoPath(dir, level);
  const temp = `${file}.${process.pid}.tmp`;
  const text = `${JSON.stringify(value)}\n`;
  try { fs.writeFileSync(temp, text, { mode: 0o600 }); fs.renameSync(temp, file); return true; }
  catch {
    try { fs.rmSync(temp, { force: true }); } catch { /* nothing to remove */ }
    return writeInPlace(file, text); // false: a sandbox, others see "holder unknown"
  }
};

const startedAt = (info) => Date.parse(info.runAt || info.at || '');
const pastCap = (info, now) => Number(info.maxSeconds) > 0 && Number.isFinite(startedAt(info)) && now > startedAt(info) + Number(info.maxSeconds) * 1000;
// What a waiter shows about a holder: never a path.
const holderView = (info, now = Date.now()) => {
  if (!info) return null;
  const since = startedAt(info);
  const expected = Number(info.expectedSeconds);
  return {
    project: String(info.project || ''), task: String(info.task || ''), lane: String(info.lane || ''), kind: String(info.kind || ''),
    since: info.at || '',
    heldSeconds: Number.isFinite(Date.parse(info.at || '')) ? Math.max(0, Math.round((now - Date.parse(info.at)) / 1000)) : null,
    leftSeconds: expected > 0 && Number.isFinite(since) ? Math.max(0, Math.round(expected - (now - since) / 1000)) : null,
  };
};
const describeHolder = (view) => (view ? `${view.project || '?'} (${view.task || view.kind || '?'})${view.since ? ` since ${view.since}` : ''}` : 'holder unknown');

// homeOf refuses an AGENTDESK_HOME that is relative or inside the project or the current folder, without a word: the account's home
// is used. The line that says so, or ''.
const homeNote = (env = process.env) => (env.AGENTDESK_HOME && path.resolve(env.AGENTDESK_HOME) !== path.resolve(homeOf(env))
  ? 'machine lock: AGENTDESK_HOME is not used (not an absolute path, or inside the project or the current folder): the lock is the one in ~/.agentdesk' : '');

// ---- mechanisms: attempt() -> 'held' | 'busy' | 'fallback'; release(); giveUp()
const kernelMech = (name, file, { exlockFlag, selfTested }) => {
  const flags = name === 'darwin'
    ? fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0) | (exlockFlag ?? O_EXLOCK_DARWIN)
    : fs.constants.O_RDWR | (exlockFlag ?? UV_FS_O_EXLOCK_WIN);
  let fd = null;
  let why = '';
  const open = () => {
    try { return { fd: fs.openSync(file, flags) }; } catch (e) { return { code: e.code }; }
  };
  const sameFile = (handle) => {
    try { const held = fs.fstatSync(handle); const named = fs.statSync(file); return held.ino === named.ino && held.dev === named.dev; } catch { return false; }
  };
  return {
    name,
    get fd() { return fd; },
    get why() { return why; },
    attempt() {
      for (let tries = 0; tries < 3; tries += 1) {
        const got = open();
        if (got.code && BUSY.includes(got.code)) return 'busy';
        if (got.code) { why = NO_KERNEL.includes(got.code) ? `the system lock is not supported here (${got.code})` : `the lock file cannot be opened (${got.code})`; return 'fallback'; }
        // somebody deleted and made the file again: the lock on the old one keeps nobody out
        if (!sameFile(got.fd)) { fs.closeSync(got.fd); continue; }
        if (!selfTested.done) {
          const second = open();
          if (second.fd !== undefined) { fs.closeSync(second.fd); fs.closeSync(got.fd); why = 'the system lock did not keep a second open out (self-test)'; return 'fallback'; }
          selfTested.done = true;
        }
        fd = got.fd;
        return 'held';
      }
      return 'busy';
    },
    release() { if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; } },
    giveUp() {},
  };
};

// Linux: the helper holds the lock; it ends when our end of its stdin closes, so a killed waiter or holder frees it.
const flockMech = (file) => {
  let child = null;
  let out = ''; // in a folder of this run's own (mode 0700), not loose in the shared temp folder
  let held = false;
  let why = '';
  const stop = () => {
    if (child && child.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
    // a helper that already got the lock left it to its `cat`, which ends only when our end of its stdin closes
    child?.stdin?.destroy();
    child = null;
    if (out) { try { fs.rmSync(path.dirname(out), { recursive: true, force: true }); } catch { /* left in the temp folder */ } out = ''; }
  };
  return {
    name: 'flock',
    fd: null,
    get why() { return why; },
    attempt() {
      if (!child) {
        out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agentdesk-flock-')), 'out');
        const outFd = fs.openSync(out, 'wx', 0o600);
        child = require('child_process').spawn('flock', ['-x', file, 'sh', '-c', 'echo held; exec cat'], { stdio: ['pipe', outFd, 'ignore'], windowsHide: true });
        fs.closeSync(outFd);
        child.on('error', () => {});
        if (!child.pid) { why = 'flock is not installed'; stop(); return 'fallback'; }
        child.stdin.on('error', () => {});
        child.unref();
        child.stdin.unref?.();
      }
      try { held = fs.readFileSync(out, 'utf8').includes('held'); } catch { held = false; }
      if (held) return 'held';
      if (!pidAlive(child.pid)) { why = 'flock ended without the lock'; stop(); return 'fallback'; }
      return 'busy';
    },
    release: stop,
    giveUp: stop,
  };
};

// The file lock of lib/gate-lock.js, judged by pid and start time (read in one language and time zone, as every start time is).
const fileMech = (dir, level, info) => {
  const gateLock = require('./gate-lock');
  const name = baseName(level);
  let held = false;
  return {
    name: 'file',
    fd: null,
    why: '',
    attempt() {
      // a folder this run cannot write (a sandbox): nobody holds anything there for us to wait for, so the run starts at once
      try { held = gateLock.acquire(name, { dir, info, waitMs: 0 }).ok; } catch (e) { held = false; this.why = `the file lock cannot be made (${e.code || e.message})`; return 'unusable'; }
      return held ? 'held' : 'busy';
    },
    release() { if (held) { try { gateLock.release(name, { dir }); } catch { /* taken over */ } held = false; } },
    giveUp() {},
  };
};

const makeMech = (name, { dir, level, file, info, exlockFlag, selfTested }) => {
  if (name === 'darwin' || name === 'win32') return kernelMech(name, file, { exlockFlag, selfTested });
  if (name === 'flock') return flockMech(file);
  return fileMech(dir, level, info);
};

// A gate killed outright frees the lock while its detached test group may still run. The first holder after it waits up to
// 120 s for that group, holding the lock, and says so. Unreadable info, a group we may not signal, or one past its cap: skipped.
const orphanWait = (previous, { now, sleep, say, waitMs = ORPHAN_WAIT_MS, kill = process.kill.bind(process), alive = pidAlive }) => {
  if (!previous || !Number.isInteger(previous.pgid) || previous.pgid <= 1) return '';
  if (Number.isInteger(previous.pid) && previous.pid !== process.pid && alive(previous.pid)) return '';
  if (pastCap(previous, now())) return '';
  const groupAlive = () => { try { kill(-previous.pgid, 0); return true; } catch { return false; } };
  if (!groupAlive()) return '';
  const who = `${previous.project || '?'} (${previous.task || previous.kind || '?'})`;
  say(`machine lock: the test group ${previous.pgid} of ${who} still runs after its gate ended: waiting up to ${Math.round(waitMs / 1000)}s for it`);
  const started = now();
  while (groupAlive() && now() - started < waitMs) sleep(Math.min(1000, waitMs));
  const seconds = Math.round((now() - started) / 1000);
  return groupAlive()
    ? `machine lock: the test group ${previous.pgid} of ${who} still runs after ${seconds}s, this run starts anyway`
    : `machine lock: waited ${seconds}s for the test group ${previous.pgid} of ${who} to end`;
};

// A gate that waits for the first level has the next turn (TASK-630): agents' `npm test` runs one after another kept a gate off the
// machine for over half an hour. While it waits it keeps <home>/locks/heavy.waiting-gate-<pid>.json fresh, and a 'test' run does not
// try the lock while such a mark of a live gate is fresh. It also tries the system lock more often than the others do, so it gets the
// next turn ahead of a run from a branch cut before the mark too. A mark that cannot be written (a sandbox) holds nobody back.
const GATE_POLL_MS = 100;
const BEAT_MS = 1000;
const MARK_FRESH_MS = 30000; // a gate that stopped beating (stopped, or its pid is another process now) holds nobody back
const MARK_NAME = /^heavy\.waiting-gate-\d+\.json$/;
const markPath = (dir, pid = process.pid) => path.join(dir, `heavy.waiting-gate-${pid}.json`);
const writeMark = (dir, value) => {
  const temp = `${markPath(dir)}.tmp`;
  try { fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 }); fs.renameSync(temp, markPath(dir)); }
  catch { try { fs.rmSync(temp, { force: true }); } catch { /* nothing to remove */ } }
};
const removeMark = (dir) => { try { fs.rmSync(markPath(dir), { force: true }); } catch { /* left; ignored once this pid ends */ } };
// The gate that has waited longest, or null.
const waitingGate = (dir, now = Date.now(), alive = pidAlive) => {
  let names;
  try { names = fs.readdirSync(dir).filter((name) => MARK_NAME.test(name)); } catch { return null; }
  let first = null;
  for (const name of names) {
    try {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_INFO_BYTES) continue;
      const mark = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!trusted(mark, alive)) { if (Number.isInteger(mark.pid)) fs.rmSync(file, { force: true }); continue; }
      if (!(now - Date.parse(mark.beatAt) < MARK_FRESH_MS)) continue;
      if (!first || String(mark.at) < String(first.at)) first = mark;
    } catch { /* gone meanwhile, or not a mark */ }
  }
  return first;
};

// The same mark for a gate that is not at the lock yet: it still waits for the load, and test runs taking the free lock one after
// another meanwhile can keep the load up. beat() at least every MARK_FRESH_MS while it waits, drop() when the wait ends.
const claimTurn = ({ info = {}, env = process.env, now = Date.now } = {}) => {
  const nothing = { beat() {}, drop() {} };
  if (env.AGENTDESK_MACHINE_LOCK === 'off') return nothing;
  let dir;
  try { dir = locksDir(env); } catch { return nothing; }
  if (!prepare(dir, lockPath(dir, 0)).ok) return nothing;
  let at = '';
  return {
    beat() {
      const beatAt = new Date(now()).toISOString();
      at = at || beatAt;
      writeMark(dir, { pid: process.pid, project: info.project || '', task: info.task || '', lane: info.lane || '', kind: 'gate', at, beatAt });
    },
    drop() { if (at) removeMark(dir); at = ''; },
  };
};

// How long a gate that waits for the load keeps its claim, in time the machine was awake.
const CLAIM_MS = 10 * 60 * 1000;
// () -> ms counted so far. One turn counts at most maxStepMs, so a sleep of the machine counts as one turn (as TASK-672 did for the
// other waits). Called every second or so.
const awakeClock = ({ now = Date.now, maxStepMs = 5000 } = {}) => {
  let last = now();
  let total = 0;
  return () => {
    const at = now();
    total += Math.min(Math.max(0, at - last), maxStepMs);
    last = at;
    return total;
  };
};

// Empties the holder file a dead gate left (lib/dead-gates.js, once its test group is gone). Only under the lock itself, so the
// file of a run that took the lock meanwhile is never touched. Returns true when it emptied one.
const clearDeadHolder = ({ pid, pgid }, env = process.env) => {
  let cleared = false;
  const dir = locksDir(env);
  for (let level = 0; level < LEVELS; level += 1) {
    const theirs = () => { const info = readInfo(dir, level); return Boolean(info) && info.pid === pid && info.pgid === pgid; };
    if (!theirs()) continue;
    let mech = makeMech(chooseMech(process.platform, env), { dir, level, file: lockPath(dir, level), info: {}, selfTested: { done: false } });
    let got = mech.attempt();
    if (got === 'fallback') { mech = makeMech('file', { dir, level, info: {} }); got = mech.attempt(); }
    if (got === 'held' && theirs()) cleared = writeInfo(dir, level, {}) || cleared;
    if (got === 'held') mech.release(); else mech.giveUp();
  }
  return cleared;
};

const selfTests = {};

// One level of the lock: wait, then hold it or give up. Returns { state: 'held' | 'gave-up', ... }.
const takeLevel = (level, o) => {
  const file = lockPath(o.dir, level);
  const selfTested = (selfTests[`${o.mechName}:${file}`] = selfTests[`${o.mechName}:${file}`] || { done: false });
  const fileInfo = { kind: o.kind, project: o.info.project || '', task: o.info.task || '', worktree: o.info.worktree || '' };
  let mech = makeMech(o.mechName, { dir: o.dir, level, file, info: fileInfo, exlockFlag: o.exlockFlag, selfTested });
  const notes = [];
  const started = o.now();
  let used = 0;
  let last = started;
  let slept = 0; // ms this wait saw the machine asleep
  let told = null;
  const marks = level === 0 && o.kind === 'gate';
  let beatAt = null;
  try {
    for (;;) {
      const next = level === 0 && o.kind === 'test' ? waitingGate(o.dir, o.now(), o.alive) : null;
      // flock's helper stays queued in the kernel and could take the lock while this run stands aside: it is ended
      if (next) mech.giveUp();
      const got = next ? 'busy' : mech.attempt();
      if (got === 'held') break;
      if (got === 'unusable') return { state: 'none', why: mech.why, waitedMs: o.now() - started, notes, level };
      if (got === 'fallback') {
        notes.push(`machine lock: ${mech.why}, so the file lock is used`);
        mech = makeMech('file', { dir: o.dir, level, file, info: fileInfo });
        continue;
      }
      if (marks && (beatAt === null || o.now() - beatAt >= BEAT_MS)) {
        beatAt = o.now();
        writeMark(o.dir, { pid: process.pid, project: fileInfo.project, task: fileInfo.task, lane: o.info.lane || '', kind: o.kind, at: new Date(started).toISOString(), beatAt: new Date(beatAt).toISOString() });
      }
      const holder = trusted(readInfo(o.dir, level), o.alive);
      const key = `${holder ? `${holder.pid}:${holder.token}` : ''}${next ? `>${next.pid}` : ''}`;
      if (told === null || key !== told) {
        told = key;
        if (holder && holder.mech && holder.mech !== mech.name) notes.push(`machine lock: the holder uses the ${holder.mech} lock and this run the ${mech.name} lock: they do not keep each other out`);
        o.onWait(holderView(holder, o.now()), { level, next: holderView(next, o.now()) });
      }
      const at = o.now();
      // a turn far longer than a poll is a sleep of the machine: the holder slept too, so that time is no time it held past its cap
      // (TASK-672, audit P4-F10), as it is no time of this wait's budget
      slept += Math.max(0, at - last - 2 * o.pollMs);
      if (holder && pastCap(holder, at - slept)) {
        mech.giveUp();
        return { state: 'gave-up', reason: 'past-cap', holder: holderView(holder, o.now()), waitedMs: o.now() - started, notes, level };
      }
      used += Math.min(at - last, 2 * o.pollMs);
      last = at;
      if (used >= o.budgetMs) {
        mech.giveUp();
        return { state: 'gave-up', reason: 'budget', holder: holderView(holder || next, o.now()), waitedMs: o.now() - started, notes, level };
      }
      // only the system lock is tried more often: a try of the file lock costs much more
      const pollMs = marks && mech.name !== 'file' && mech.name !== 'flock' ? Math.min(o.pollMs, GATE_POLL_MS) : o.pollMs;
      o.sleep(Math.min(pollMs, Math.max(1, o.budgetMs - used)));
    }
  } finally {
    if (marks && beatAt !== null) removeMark(o.dir);
  }
  const previous = readInfo(o.dir, level);
  const at = new Date(o.now()).toISOString();
  const own = { v: 1, mech: mech.name, pid: process.pid, token: o.token, project: o.info.project || '', task: o.info.task || '', lane: o.info.lane || '', kind: o.kind, at, expectedSeconds: Number(o.info.expectedSeconds) || 0, maxSeconds: Number(o.info.maxSeconds) || (o.kind === 'test' ? TEST_MAX_S : 0) };
  // A live holder of the other mechanism (AGENTDESK_MACHINE_LOCK_MECH=file beside a kernel holder, or the other way round) does not
  // keep this run out, but its holder file stays its own: the waiters and the page still name it, and its runs still re-enter.
  const other = trusted(previous, o.alive);
  const foreign = Boolean(other && other.pid !== process.pid && other.mech && other.mech !== mech.name);
  if (foreign) notes.push(`machine lock: ${describeHolder(holderView(other, o.now()))} holds the ${other.mech} lock and this run the ${mech.name} lock: they do not keep each other out, and its holder file is left as it is`);
  const wrote = !foreign && writeInfo(o.dir, level, own);
  if (!foreign && !wrote) notes.push('machine lock: the holder file cannot be written here (a sandbox?): others see "holder unknown", and the runs inside this one take no machine lock');
  const orphanLine = previous && Object.keys(previous).length && previous.token !== o.token
    ? orphanWait(previous, { now: o.now, sleep: o.sleep, say: o.say, waitMs: o.orphanWaitMs, alive: o.alive }) : '';
  return { state: 'held', mech, level, own, wrote, waitedMs: o.now() - started, waited: told !== null, notes, orphanLine };
};

// Takes the machine lock for a heavy run. kind: 'gate' | 'test'. info: { project, task, lane, worktree, expectedSeconds, maxSeconds }.
// onWait(holderView | null) when the wait starts and whenever the holder changes. Returns a handle:
//   state  'held' (this run holds the lock, or the second-level one after giving up on the first), 'reentered' (the run this one is
//          part of holds it), 'gave-up' (runs without it), 'off' (AGENTDESK_MACHINE_LOCK=off), 'none' (no lock possible here)
//   lines  what to put in the log; laneEnv: what the run's own children get; release(); update(fields) rewrites the holder file.
const take = ({
  kind = 'gate', info = {}, env = process.env, platform = process.platform, budgetMs, pollMs = POLL_MS, onWait = () => {}, say = () => {},
  sleep = sleepMs, now = Date.now, exlockFlag, alive = pidAlive, orphanWaitMs = ORPHAN_WAIT_MS, secondLevel = true,
} = {}) => {
  const quiet = { release() {}, update() {}, fd: null, token: '', laneEnv: {}, waitedMs: 0, lines: [] };
  if (env.AGENTDESK_MACHINE_LOCK === 'off') return { ...quiet, state: 'off', laneEnv: { AGENTDESK_MACHINE_LOCK: 'off' }, lines: ['machine lock: skipped (AGENTDESK_MACHINE_LOCK=off): this run does not wait for other heavy runs on this computer, and they do not wait for it'] };
  let dir;
  try { dir = locksDir(env); } catch (e) { return { ...quiet, state: 'none', why: e.message, lines: [`machine lock: not taken (${e.message}); this run and others do not wait for each other`] }; }
  const told = [homeNote(env)].filter(Boolean);
  const given = env.AGENTDESK_MACHINE_LOCK_TOKEN;
  if (given) {
    for (let level = 0; level < LEVELS; level += 1) {
      const holder = readInfo(dir, level);
      if (holder && holder.token === given && trusted(holder, alive)) return { ...quiet, state: 'reentered', token: given, laneEnv: { AGENTDESK_MACHINE_LOCK_TOKEN: given }, lines: [`machine lock: held by the run this one is part of (pid ${holder.pid})`] };
    }
  }
  const prepared = prepare(dir, lockPath(dir, 0));
  if (!prepared.ok) return { ...quiet, state: 'none', why: prepared.why, missing: Boolean(prepared.missing), laneEnv: { AGENTDESK_MACHINE_LOCK: 'off' }, lines: [...told, `machine lock: not taken, ${prepared.why}; this run and others do not wait for each other`] };
  const mechName = chooseMech(platform, env);
  if (env.AGENTDESK_MACHINE_LOCK_MECH === 'file' && platform === 'darwin') told.push('machine lock: AGENTDESK_MACHINE_LOCK_MECH=file: this run takes the file lock, which does not keep out the runs that take the system lock');
  const waitS = Number(env.AGENTDESK_GATE_MACHINE_WAIT_S ?? DEFAULT_WAIT_S);
  const options = {
    dir, kind, info, onWait, say, sleep, now, exlockFlag, alive, orphanWaitMs, pollMs,
    budgetMs: budgetMs ?? (Number.isFinite(waitS) && waitS >= 0 ? waitS * 1000 : DEFAULT_WAIT_S * 1000),
    token: crypto.randomBytes(12).toString('hex'),
    mechName,
  };
  const lines = [...told];
  const first = takeLevel(0, options);
  lines.push(...first.notes);
  if (first.state === 'none') {
    return { ...quiet, state: 'none', why: first.why, missing: false, waitedMs: first.waitedMs, laneEnv: { AGENTDESK_MACHINE_LOCK: 'off' }, lines: [...lines, `machine lock: not taken, ${first.why}; this run starts at once, and this run and others do not wait for each other`] };
  }
  let got = first;
  let gaveUp = null;
  if (first.state === 'gave-up') {
    gaveUp = first;
    const why = first.reason === 'past-cap' ? 'its holder is past its own time limit' : `waited ${Math.round(first.waitedMs / 1000)}s`;
    lines.push(`machine lock: gave up waiting for ${describeHolder(first.holder)} (${why})`);
    got = null;
    const secondReady = secondLevel ? prepare(dir, lockPath(dir, 1)) : { ok: false, why: 'the second-level lock is not tried' };
    if (secondReady.ok) {
      const second = takeLevel(1, options);
      lines.push(...second.notes);
      if (second.state === 'held') got = second;
      else if (second.state === 'none') lines.push(`machine lock: the second-level lock cannot be used either (${second.why}), this run starts without any`);
      else lines.push(`machine lock: gave up on the second-level lock too (${describeHolder(second.holder)}), this run starts without any`);
    } else lines.push(`machine lock: ${secondReady.why}, so this run starts without any machine lock`);
  }
  if (got && got.orphanLine) lines.push(got.orphanLine);
  if (got && !gaveUp && got.waited) lines.push(`machine lock: taken after ${Math.round(got.waitedMs / 1000)}s of waiting (${got.mech.name})`);
  else if (got && !gaveUp) lines.push(`machine lock: taken (${got.mech.name})`);
  else if (got) lines.push(`machine lock: runs that gave up go one at a time: second-level lock taken (${got.mech.name})`);
  let released = false;
  const release = () => {
    if (released || !got) return;
    released = true;
    const current = readInfo(dir, got.level);
    if (got.wrote && current && current.token === options.token) writeInfo(dir, got.level, {});
    got.mech.release();
  };
  const update = (fields) => {
    if (released || !got || !got.wrote) return;
    Object.assign(got.own, fields);
    writeInfo(dir, got.level, got.own);
  };
  const waitedMs = (gaveUp ? gaveUp.waitedMs : 0) + (got ? got.waitedMs : 0);
  return {
    state: got && !gaveUp ? 'held' : 'gave-up',
    mech: got ? got.mech.name : '',
    level: got ? got.level : -1,
    get fd() { return got ? got.mech.fd : null; },
    token: options.token,
    waitedMs,
    waited: Boolean(gaveUp) || Boolean(got && got.waited),
    gaveUp: gaveUp ? { reason: gaveUp.reason, holder: gaveUp.holder } : null,
    // a token only where a nested run can check it against the holder file; otherwise it would wait for the run it is part of
    laneEnv: got && got.wrote ? { AGENTDESK_MACHINE_LOCK_TOKEN: options.token } : { AGENTDESK_MACHINE_LOCK: 'off' },
    wrote: Boolean(got && got.wrote),
    lines,
    release,
    update,
  };
};

module.exports = { CLAIM_MS, awakeClock, take, claimTurn, ensureFile, homeNote, locksDir, lockPath, infoPath, readInfo, holderView, describeHolder, chooseMech, orphanWait, clearDeadHolder, prepare, pastCap, TEST_MAX_S, DEFAULT_WAIT_S, POLL_MS, O_EXLOCK_DARWIN, UV_FS_O_EXLOCK_WIN };
