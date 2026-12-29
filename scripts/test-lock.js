// One heavy test run at a time on this computer (`npm test`, so agents and gates): two or three suites at once made timing tests fail.
// The lock is the machine lock of plugin/monitor/lib/machine-lock.js, the same one every full gate of every project takes, so a gate
// and a direct `npm test` never run side by side. A gate gives its lane AGENTDESK_MACHINE_LOCK_TOKEN: an `npm test` inside it re-enters
// the machine lock by that token and does not wait for its own gate.
// For one release the old lock file ~/.agentdesk/test-suite.lock is taken as well, after the machine lock, also under a gate: branches
// cut earlier know only that one, so an `npm test` of such a branch waits for the tests of a full gate too. It is made and judged like a
// gate lock (plugin/monitor/lib/gate-lock.js), and handed to `node --test`.
// The holder file says when the tests started (runAt) and how long they may run (maxSeconds: the run's own limit plus a margin), so a
// waiter judges the holder by the same limit the run has (AGENTDESK_TEST_TIMEOUT_S, which may be more than the default or 0).
// The gate reads the lines printed here (lib/gate-events.js, verify.js): their beginning is fixed.
// AGENTDESK_TEST_LOCK=off skips both; AGENTDESK_TEST_LOCK_DIR keeps the old lock in another folder, for the tests of the lock itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const gateLock = require('../plugin/monitor/lib/gate-lock');
const machineLock = require('../plugin/monitor/lib/machine-lock');
const platform = require('../plugin/monitor/lib/platform');

const NAME = 'test-suite';
const SAY_EVERY_MS = 60000;
const NOT_WRITABLE = ['EACCES', 'EPERM', 'EROFS'];

const startOf = (pid) => platform.startOf(pid, { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } });
const PROBES = { startOf };

// Where the branches cut before the machine lock look: ~/.agentdesk by HOME. Under AGENTDESK_HOME (the tests) that folder instead,
// so a test never writes into the account's own folder.
const lockDir = (env = process.env) => env.AGENTDESK_TEST_LOCK_DIR || (env.AGENTDESK_HOME ? require('../plugin/monitor/lib/session-binding').homeOf(env) : path.join(os.homedir(), '.agentdesk'));

const noLock = () => Object.assign(() => {}, { handTo: () => {} });

// The old lock. Waits at most budgetMs, then goes on and says so (a lock for speed never stops a run). Returns the function that gives
// the lock back; its `handTo(pid)` makes another process the holder, so the lock stays for as long as that one runs.
const takeSuiteLock = ({ worktree, dir = lockDir(), sayEveryMs = SAY_EVERY_MS, say = console.log, budgetMs = Infinity }) => {
  const started = Date.now();
  let holderSaid = '';
  const onWait = (holder) => {
    const key = `${holder.pid} ${holder.at}`;
    if (key === holderSaid) return;
    holderSaid = key;
    say(`test lock: waiting for another full test run: pid ${holder.pid} in ${holder.worktree}, since ${holder.at}`);
  };
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (;;) {
      const left = budgetMs - (Date.now() - started);
      if (gateLock.acquire(NAME, { dir, info: { worktree }, waitMs: Math.max(0, Math.min(sayEveryMs, left)), onWait, probes: PROBES }).ok) break;
      if (Date.now() - started >= budgetMs) { say(`test lock: gave up after ${Math.round((Date.now() - started) / 1000)}s of waiting for the old lock, the tests run anyway`); return noLock(); }
      say(`test lock: still waiting (${Math.round((Date.now() - started) / 60000)} min)`);
    }
  } catch (e) {
    // a command sandbox may refuse the home folder: the tests still run, and the run says that nothing holds others back
    if (!NOT_WRITABLE.includes(e.code)) throw e;
    say(`test lock: ${dir} cannot be written (${e.code}), so this run and others do not wait for each other`);
    return noLock();
  }
  if (holderSaid) say(`test lock: taken after ${Math.round((Date.now() - started) / 1000)}s of waiting, the tests start`);
  let holderPid = process.pid;
  const handTo = (pid) => {
    const file = gateLock.lockFile(NAME, dir);
    const next = `${file}.${process.pid}`;
    fs.writeFileSync(next, `${JSON.stringify({ ...gateLock.readHolder(file).holder, pid, procStart: startOf(pid) })}\n`);
    fs.renameSync(next, file); // at once: a waiter never sees half a lock, or none
    holderPid = pid;
  };
  return Object.assign(() => { gateLock.release(NAME, { dir, pid: holderPid }); }, { handTo });
};

const minutes = (ms) => Math.round(ms / 60000);
const MARGIN_S = 300;
const NO_LIMIT_CAP_S = 4 * 3600; // a run with no limit of its own: as a gate with none
// How long a waiter lets the tests run from runAt before it takes the holder for hung.
const runCapSeconds = (limitSeconds) => (limitSeconds > 0 ? limitSeconds + MARGIN_S : NO_LIMIT_CAP_S);
const whoHolds = (view) => (view ? `${view.project || '?'} (${view.task || view.kind || '?'}${view.lane ? `, ${view.lane} lane` : ''}), since ${view.since || '?'}` : 'holder unknown');

// The machine lock, then the old one. Returns { release, handTo(pid), fd, machine }: fd is the system lock's descriptor where it may
// go to `node --test` (macOS: tested there that the test files' processes do not get it), null elsewhere. limitSeconds: the run's own
// time limit (0 = none). handTo(pid) is called when the tests start: the holder file then says runAt and the cap from there.
const takeTestLocks = ({ worktree, say = console.log, env = process.env, sayEveryMs = SAY_EVERY_MS, limitSeconds = machineLock.TEST_MAX_S }) => {
  const started = Date.now();
  let lastSaid = started;
  let told = false;
  const waitS = Number(env.AGENTDESK_GATE_MACHINE_WAIT_S ?? machineLock.DEFAULT_WAIT_S);
  const oldLockS = Number.isFinite(waitS) && waitS >= 0 ? waitS : machineLock.DEFAULT_WAIT_S;
  const machine = machineLock.take({
    kind: 'test',
    // until the tests start, counted from taking the lock: the wait for the old lock may come first
    info: { project: path.basename(worktree), task: 'npm test', worktree, maxSeconds: oldLockS + runCapSeconds(limitSeconds) },
    env,
    onWait: (view, { next }) => { told = true; lastSaid = Date.now(); say(next ? `test lock: waiting for a gate that has the next turn on this computer: ${whoHolds(next)}` : `test lock: waiting for another heavy test run on this computer: ${whoHolds(view)}`); },
    sleep: (ms) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
      if (Date.now() - lastSaid >= sayEveryMs) { lastSaid = Date.now(); say(`test lock: still waiting (${minutes(Date.now() - started)} min)`); }
    },
  });
  for (const line of machine.lines) if (!/^machine lock: taken/.test(line)) say(`test lock: ${line.replace(/^machine lock: /, '')}`);
  const seconds = Math.round(machine.waitedMs / 1000);
  if (machine.gaveUp) say(`test lock: gave up after ${seconds}s of waiting, the tests run anyway`);
  else if (told) say(`test lock: taken after ${seconds}s of waiting, the tests start`);
  const budgetLeft = Math.max(0, oldLockS * 1000 - machine.waitedMs);
  const old = takeSuiteLock({ worktree, dir: lockDir(env), say, budgetMs: budgetLeft, sayEveryMs });
  const fd = process.platform === 'darwin' && machine.mech === 'darwin' ? machine.fd : null;
  return {
    fd,
    machine,
    // the holder file names whoever holds the descriptor now, and the start of the tests
    handTo: (pid) => { old.handTo(pid); machine.update({ ...(fd !== null ? { pid } : {}), runAt: new Date().toISOString(), maxSeconds: runCapSeconds(limitSeconds) }); },
    release: () => { old(); machine.release(); },
  };
};

// ---- The light lock (TASK-498): a run of named files (`node scripts/test.js test/a.test.js`) takes one of LIGHT_SLOTS places of this
// project instead of the machine lock, so at most two run at once, and none starts while the load is in danger. Same file locks as the
// old lock (judged by pid and start time), in the project's state folder (<stateDir>/locks), else in the old lock's folder.
const LIGHT_SLOTS = 2;
const lightName = (n) => `light-test-${n}`;
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

// Waits while busy() gives a reason ('' when free); says each new reason, and the same one again every sayEveryMs. Returns the ms waited.
const waitWhileBusy = ({ busy, say = console.log, pollMs = 2000, sayEveryMs = SAY_EVERY_MS, sleep = sleepMs }) => {
  const started = Date.now();
  let told = '';
  let saidAt = 0;
  for (let why = busy(); why; why = busy()) {
    if (why !== told || Date.now() - saidAt >= sayEveryMs) { say(`test lock: waiting for ${why}`); told = why; saidAt = Date.now(); }
    sleep(pollMs);
  }
  if (told) say(`test lock: taken after ${Math.round((Date.now() - started) / 1000)}s of waiting, the tests start`);
  return Date.now() - started;
};

// Returns release(). busy(): why no run may start now ('' when it may), asked before each try.
const takeLightLock = ({ dir, worktree = '', slots = LIGHT_SLOTS, busy = () => '', say = console.log, pollMs = 2000, sayEveryMs = SAY_EVERY_MS, sleep = sleepMs }) => {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  catch (e) { if (!NOT_WRITABLE.includes(e.code)) throw e; say(`test lock: ${dir} cannot be written (${e.code}), so this run does not wait for the others`); return () => {}; }
  let taken = 0;
  const tryTake = () => {
    for (let n = 1; n <= slots && !taken; n += 1) if (gateLock.acquire(lightName(n), { dir, info: { worktree, kind: 'light' }, waitMs: 0, probes: PROBES }).ok) taken = n;
    return taken;
  };
  try {
    waitWhileBusy({ busy: () => busy() || (tryTake() ? '' : `a place: ${slots} other test runs of this project are running`), say, pollMs, sayEveryMs, sleep });
  } catch (e) {
    if (!NOT_WRITABLE.includes(e.code)) throw e;
    say(`test lock: ${dir} cannot be written (${e.code}), so this run does not wait for the others`);
    return () => {};
  }
  return () => { gateLock.release(lightName(taken), { dir }); };
};

module.exports = { takeSuiteLock, takeTestLocks, takeLightLock, waitWhileBusy, lightName, LIGHT_SLOTS, lockDir, runCapSeconds, NAME };
