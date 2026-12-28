// Gate locks: one gate at a time per gate id and per target checkout (verify.js). No dependencies.
// Two gates in the same checkout share `.next`, the dev-server lock and fixed ports, and two gates with the same id share
// state/logs/<ID>.log and the checks.json record. Two MAIN gates in one checkout made each other's browser tests fail.
//
// A lock is a file created with O_EXCL (atomic on a local disk) that holds { pid, space, procStart, task, target, at }.
// It is stale when its pid is gone, or the pid now belongs to another process (different start time), or the file stayed
// unreadable for more than a few seconds (the holder died between create and write).
// A pid from another container or sandbox (its `space` is not ours) cannot be judged from here: such a lock goes stale by age only.
// Breaking a stale lock happens under a second short-lived file (`<lock>.break`), and the lock is re-read under it. Without that,
// two waiters that both saw the same dead holder could each unlink, and the slower one would remove the faster one's fresh lock.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { inspectPidsAsync } = require('./platform');
const { sleep, procStart, pidAlive, inspectPids, readHolder, breakStale: breakIfStale, tryCreate, pidSpace, pidIsLocal } = require('./file-lock');

// Resolved on first use, so the pure helpers (and their tests) work without a project config.
let defaultDir = '';
const defaultLocksDir = () => defaultDir || (defaultDir = path.join(require('./config').loadConfig().stateDir, 'locks'));
const UNREADABLE_GRACE_MS = 5000;
// When `ps` cannot answer (a sandbox), a live pid cannot be told from a reused one. A gate never runs this long (verify.js stops
// itself after gate.timeoutSeconds), so a lock older than this with an unverifiable holder is stale instead of blocking for ever.
const MAX_UNVERIFIED_HOLD_MS = 3 * 3600 * 1000;

// Is the process that wrote this lock still the one running? Unknown (ps blocked, another container or sandbox) counts as alive, never steal on a guess,
// until the lock is older than any gate can be.
const holderAlive = (holder, { alive = pidAlive, startOf = procStart, now = Date.now(), maxUnverifiedMs = MAX_UNVERIFIED_HOLD_MS } = {}) => {
  if (!Number.isInteger(holder.pid) || holder.pid <= 0) return false;
  if (pidIsLocal(holder)) {
    if (!alive(holder.pid)) return false;
    const startNow = startOf(holder.pid);
    if (startNow) return !holder.procStart || startNow === holder.procStart;
  }
  const heldMs = now - Date.parse(holder.at || '');
  return !(heldMs > maxUnverifiedMs);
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
  const body = `${JSON.stringify({ pid, space: pidSpace(), procStart: (probes?.startOf || procStart)(pid), at: new Date().toISOString(), ...info })}\n`;
  const started = Date.now();
  let toldFor = '';
  let limitMs = waitMs;
  let looked = started;
  for (;;) {
    if (tryCreate(file, body)) return { ok: true, file, waitedMs: Date.now() - started };
    const state = readHolder(file);
    if (state.missing) continue;
    if (isStale(state, probes)) { breakStale(file, probes); sleep(20); continue; }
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
  if (holder.procStart) return info.start === holder.procStart;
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
    if (!pidIsLocal(holder)) { if (holderAlive(holder)) elsewhere.push({ pid: holder.pid, id: idOf(holder, name), elsewhere: true }); }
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

module.exports = { liveHolders, pidSpace, pidIsLocal, inspectPids, procStart, pidAlive, MAX_UNVERIFIED_HOLD_MS, liveGateHolders, liveGateHoldersAsync, acquire, release, dirLockName, lockFile, holderAlive, readHolder, defaultLocksDir };
