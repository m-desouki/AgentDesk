// Gate locks: one gate at a time per gate id and per target checkout (verify.js). No dependencies.
// Two gates in the same checkout share `.next`, the dev-server lock and fixed ports, and two gates with the same id share
// state/logs/<ID>.log and the checks.json record. Two MAIN gates in one checkout made each other's browser tests fail.
//
// A lock is a file created with O_EXCL (atomic on a local disk) that holds { pid, space, procStart, startFormat, task, target, at, seenAt }.
// It is stale when its pid is gone, or the pid now belongs to another process (different start time), or the file stayed
// unreadable for more than a few seconds (the holder died between create and write).
// A pid from another container or sandbox (its `space` is not ours) cannot be judged from here: such a lock goes stale by age only, counted
// from `seenAt`, which its holder renews while it waits and runs (`at` stays: it says since when the lock is held).
// Start times are read in one language and time zone (lib/platform startOf); a lock of an older version holds its writer's own, which
// sameStart reads where it can and otherwise counts as not known.
// Breaking a stale lock happens under a second short-lived file (`<lock>.break`), and the lock is re-read under it. Without that,
// two waiters that both saw the same dead holder could each unlink, and the slower one would remove the faster one's fresh lock.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { inspectPidsAsync, sameStart, START_FORMAT } = require('./platform');
const { sleep, onSleep, procStart, pidAlive, inspectPids, readHolder, breakStale: breakIfStale, tryCreate, pidSpace, pidIsLocal, monotonicMs } = require('./file-lock');

// Resolved on first use, so the pure helpers (and their tests) work without a project config.
let defaultDir = '';
const defaultLocksDir = () => defaultDir || (defaultDir = path.join(require('./config').loadConfig().stateDir, 'locks'));
const UNREADABLE_GRACE_MS = 5000;
// When `ps` cannot answer (a sandbox), a live pid cannot be told from a reused one. A gate never runs this long (verify.js stops
// itself after gate.timeoutSeconds), so a lock older than this with an unverifiable holder is stale instead of blocking for ever.
const MAX_UNVERIFIED_HOLD_MS = 3 * 3600 * 1000;

// Is the process that wrote this lock still the one running? Unknown (ps blocked, another container or sandbox) counts as alive, never steal on a guess,
// until the lock is older than any gate can be.
// -> 'alive' | 'dead' | 'aged' (could not be judged, and its last renewal is older than maxUnverifiedMs).
const holderVerdict = (holder, { alive = pidAlive, startOf = procStart, now = Date.now(), maxUnverifiedMs = MAX_UNVERIFIED_HOLD_MS } = {}) => {
  if (!Number.isInteger(holder.pid) || holder.pid <= 0) return 'dead';
  if (pidIsLocal(holder)) {
    if (!alive(holder.pid)) return 'dead';
    const startNow = startOf(holder.pid);
    if (startNow && !holder.procStart) return 'alive';
    const same = sameStart(holder.procStart, startNow, holder.startFormat);
    if (same !== null) return same ? 'alive' : 'dead';
  }
  const heldMs = now - Date.parse(holder.seenAt || holder.at || '');
  return heldMs > maxUnverifiedMs ? 'aged' : 'alive';
};
const holderAlive = (holder, probes) => holderVerdict(holder, probes) === 'alive';

// The locks this process holds, renewed (`seenAt`) while it waits and runs: a holder that cannot be checked from here would otherwise lose
// them MAX_UNVERIFIED_HOLD_MS after it took them, also while it only waits for another lock, the load or the machine.
const REFRESH_MS = 5 * 60 * 1000;
// How long a waiter watches a lock that is stale by age alone, in its own awake time, before it breaks it: one renewal and a minute.
const AGED_CONFIRM_MS = REFRESH_MS + 60 * 1000;
const agedSeen = new Map(); // lock file -> { key: the renewal seen, at: monotonic ms it was first seen }
const held = new Map(); // file -> the body written, as an object
let refreshedAt = 0;
let refreshTimer = null;
const isOurs = (holder, mine) => Boolean(holder) && holder.pid === mine.pid && holder.space === mine.space && holder.procStart === mine.procStart && holder.at === mine.at;
const refreshHeld = ({ force = false, now = Date.now() } = {}) => {
  if (!held.size || (!force && now - refreshedAt < REFRESH_MS)) return;
  refreshedAt = now;
  for (const [file, mine] of held) {
    try {
      const { holder } = readHolder(file);
      if (!isOurs(holder, mine)) { held.delete(file); continue; } // released, or taken over: not ours to write
      const temp = `${file}.${process.pid}.seen`;
      fs.writeFileSync(temp, `${JSON.stringify({ ...holder, seenAt: new Date(now).toISOString() })}\n`);
      fs.renameSync(temp, file);
    } catch { /* a folder that cannot be written: the lock stays as it is */ }
  }
};
// Waits that sleep (lib/file-lock sleep: the load and machine waits) renew them; while the gate runs, a timer does.
onSleep(() => refreshHeld());
const keepHeld = (file, body) => {
  held.set(file, body);
  if (!refreshTimer) { refreshTimer = setInterval(() => refreshHeld(), REFRESH_MS); refreshTimer.unref?.(); }
};

const isStale = (state, probes) => (state.holder ? !holderAlive(state.holder, probes) : Boolean(state.unreadable) && state.ageMs > UNREADABLE_GRACE_MS);

const breakStale = (file, probes) => breakIfStale(file, (state) => isStale(state, probes));

const lockFile = (name, dir = defaultLocksDir()) => path.join(dir, `${name.replace(/[^\w.-]/g, '_')}.lock`);

// Name of the lock for a checkout: the real path, so `my-app`, `./my-app/` and a symlink to it are the same lock.
const dirLockName = (target) => {
  let real = path.resolve(target);
  try { real = fs.realpathSync(real); } catch { /* missing dir: the gate will fail on its own */ }
  return `dir-${path.basename(real)}-${crypto.createHash('sha1').update(real).digest('hex').slice(0, 12)}`;
};

// Take the lock, waiting up to waitMs for a live holder. Returns { ok: true, file, waitedMs } or { ok: false, holder, waitedMs }.
// onWait(holder) is called the first time a live holder is seen, and again each time the holder changes (another pid or task took
// the lock while we waited), so a waiter can say who it is waiting for now.
// notCounted(holder, ms) is asked how much of the last ms, spent behind this holder, is not part of waitMs.
const acquire = (name, { dir = defaultLocksDir(), info = {}, waitMs = 0, pollMs = 1000, onWait = () => {}, notCounted = () => 0, pid = process.pid, probes = undefined } = {}) => {
  const file = lockFile(name, dir);
  fs.mkdirSync(dir, { recursive: true });
  const mine = { pid, space: pidSpace(), procStart: (probes?.startOf || procStart)(pid), startFormat: START_FORMAT, at: new Date().toISOString(), ...info };
  const body = `${JSON.stringify(mine)}\n`;
  const started = Date.now();
  let toldFor = '';
  let limitMs = waitMs;
  let looked = started;
  const mono = probes?.mono || monotonicMs;
  for (;;) {
    if (tryCreate(file, body)) {
      if (pid === process.pid) keepHeld(file, mine);
      return { ok: true, file, waitedMs: Date.now() - started };
    }
    refreshHeld();
    const state = readHolder(file);
    if (state.missing) continue;
    if (isStale(state, probes)) {
      // stale by age alone (a holder that cannot be judged from here): it may only have slept with the machine, and its renewal timer
      // runs on awake time. Broken only when the same renewal stayed for longer than one renewal period of this waiter's awake time
      // (TASK-672, audit P4-F5): a live holder renews within that.
      const aged = state.holder && holderVerdict(state.holder, probes) === 'aged';
      const renewal = aged ? `${state.holder.pid}:${state.holder.at || ''}:${state.holder.seenAt || ''}` : '';
      // kept per lock file across calls: a caller that only tries (waitMs 0, again and again) gets there too
      const seen = agedSeen.get(file);
      if (aged && (!seen || seen.key !== renewal)) agedSeen.set(file, { key: renewal, at: mono() });
      if (!aged || mono() - agedSeen.get(file).at >= AGED_CONFIRM_MS) { agedSeen.delete(file); breakStale(file, probes); sleep(20); continue; }
    }
    const holderKey = state.holder ? `${state.holder.pid}:${state.holder.procStart || ''}:${state.holder.task || ''}:${state.holder.at || ''}` : '';
    if (holderKey && holderKey !== toldFor) { toldFor = holderKey; onWait(state.holder); }
    if (state.holder) limitMs += notCounted(state.holder, Date.now() - looked);
    looked = Date.now();
    if (Date.now() - started >= limitMs) return { ok: false, holder: state.holder || null, waitedMs: Date.now() - started };
    sleep(Math.min(pollMs, Math.max(20, limitMs - (Date.now() - started))));
  }
};

// Remove the lock, only if it is still ours (after a stale takeover it is somebody else's).
const release = (name, { dir = defaultLocksDir(), pid = process.pid } = {}) => {
  const file = lockFile(name, dir);
  const state = readHolder(file);
  if (!state.holder || state.holder.pid !== pid || state.holder.space !== pidSpace()) return false;
  held.delete(file);
  try { fs.unlinkSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};

// Gates of THIS project that are running now: the live holders of the id locks in this project's state directory.
// The process list cannot tell two projects' gates apart (both run `verify.js MAIN`); the lock directory can.
// A pid alone is not enough: a stale lock whose pid was reused by an unrelated process would show a phantom gate. So the live pids
// are checked with ONE `ps` call (start time and command line): the start time must match the one stored in the lock, and an old
// lock without a stored start time must belong to a process whose command line looks like a verify.js run.
// When ps cannot answer (sandbox), the pid is trusted: never hide a real gate on a guess.
// A gate in another container or sandbox is listed with elsewhere: true (until its lock is too old): its pid means nothing here.
const ID_LOCK = /^id-(.+)\.lock$/;
const GATE_COMMAND = /\bverify(?:\.next)?\.js\b/;
// Same pid, same process? `info` is undefined when ps gave nothing for it.
const sameProcess = (holder, info) => {
  if (!info) return true;
  if (info.unreadable && !(holder.procStart && info.start)) return true; // Windows: it runs, and nothing says that it is another one
  if (holder.procStart) return sameStart(holder.procStart, info.start, holder.startFormat) !== false; // not known (an older lock, another language): shown
  return GATE_COMMAND.test(info.command);
};

// The locks whose pid runs, and those that cannot be judged from here.
const holderCandidates = (dir, alive) => {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const candidates = [];
  const elsewhere = [];
  const idOf = (holder, name) => String(holder.task || ID_LOCK.exec(name)[1]);
  for (const name of names) {
    if (!ID_LOCK.test(name)) continue;
    const { holder } = readHolder(path.join(dir, name));
    if (!holder || !Number.isInteger(holder.pid) || holder.pid <= 0) continue;
    if (!pidIsLocal(holder)) { if (holderAlive(holder)) elsewhere.push({ pid: holder.pid, id: idOf(holder, name), elsewhere: true, file: path.join(dir, name) }); }
    else if (alive(holder.pid)) candidates.push({ holder, name });
  }
  return { candidates: candidates.map(({ holder, name }) => ({ holder, id: idOf(holder, name) })), elsewhere };
};
const pidsOf = ({ candidates }) => [...new Set(candidates.map((c) => c.holder.pid))];
// A pid that `ps` does not show is asked for again: a gate can end while `ps` looks.
const provenHolders = ({ candidates, elsewhere }, info, alive) => [...candidates
  .filter(({ holder }) => (info.has(holder.pid) ? sameProcess(holder, info.get(holder.pid)) : alive(holder.pid)))
  .map(({ holder, id }) => ({ pid: holder.pid, id })), ...elsewhere];

const liveGateHolders = (dir = defaultLocksDir(), { alive = pidAlive, inspect = inspectPids } = {}) => {
  const found = holderCandidates(dir, alive);
  return provenHolders(found, inspect(pidsOf(found)), alive);
};
// The same without waiting for `ps` in place: for the server, which must go on answering while a `ps` hangs.
const liveGateHoldersAsync = async (dir = defaultLocksDir(), { alive = pidAlive, inspect = inspectPidsAsync } = {}) => {
  const found = holderCandidates(dir, alive);
  return provenHolders(found, await inspect(pidsOf(found)), alive);
};

// Live holders of the locks whose names start with `prefix` (the browser-<id> share locks). A stale one (dead pid) is left
// for the next acquire to take over; it never counts as running.
const liveHolders = (prefix, { dir = defaultLocksDir(), probes = undefined } = {}) => {
  const wanted = path.basename(lockFile(`${prefix}x`, dir)).slice(0, -'x.lock'.length);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names
    .filter((name) => name.startsWith(wanted) && name.endsWith('.lock'))
    .map((name) => ({ name: name.slice(0, -'.lock'.length), state: readHolder(path.join(dir, name)) }))
    .filter(({ state }) => state.holder && !isStale(state, probes))
    .map(({ name, state }) => ({ name, ...state.holder }));
};

module.exports = { liveHolders, pidSpace, pidIsLocal, inspectPids, procStart, pidAlive, MAX_UNVERIFIED_HOLD_MS, AGED_CONFIRM_MS, refreshHeld, liveGateHolders, liveGateHoldersAsync, acquire, release, dirLockName, lockFile, holderAlive, readHolder, defaultLocksDir };
