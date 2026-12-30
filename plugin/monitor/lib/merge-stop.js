// A stop (SIGTERM, SIGINT, SIGHUP) of `merge`, whenever it comes (TASK-644, audit A4-3). Before, the signals were handled only while a gate
// child ran: one that came while the chain was built, between two gates of a bisect, or before the first, ended the process at once,
// without its `finally`, and left the temporary worktree locked for ever.
//   - while a child runs (the gate, ssh, the macOS lane) the signal goes to it; the merge goes on to its own end, which removes its worktree
//   - a child started after a stop gets the same signal at once, so no further gate runs
//   - with no child, inside guard(): every cleanup on record runs (the worktrees are removed), and the process exits 128 + the signal
// forward() alone, outside guard() (`remote-gate info`): the signals reach the child while it runs, as before.
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

const children = new Set(); // { child, group }
const cleanups = new Set();
let guards = 0;
let stopSignal = null;
let installed = false;

const send = ({ child, group }, signal) => {
  try {
    if (group && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch { /* already gone */ }
};

const exit = (code) => process.exit(code);
let exitFn = exit;

const onSignal = (signal) => {
  stopSignal = stopSignal || signal;
  if (children.size) { for (const entry of children) send(entry, signal); return; }
  if (!guards) return;
  for (const cleanup of [...cleanups]) { try { cleanup(); } catch { /* the next cleanup still runs */ } }
  exitFn(128 + SIGNALS[signal]);
};
const handlers = Object.keys(SIGNALS).map((signal) => [signal, () => onSignal(signal)]);
const sync = () => {
  const wanted = guards > 0 || children.size > 0;
  if (wanted && !installed) for (const [signal, handler] of handlers) process.on(signal, handler);
  if (!wanted && installed) for (const [signal, handler] of handlers) process.off(signal, handler);
  installed = wanted;
};

// The child gets every stop until release() is called. group: it was started detached, so the stop goes to its whole process group.
const forward = (child, { group = false } = {}) => {
  const entry = { child, group };
  children.add(entry);
  sync();
  if (stopSignal && guards) send(entry, stopSignal);
  return () => { children.delete(entry); sync(); };
};

// fn runs with the stop handled; a stop with no child running runs the cleanups and ends the process.
const guard = async (fn) => {
  guards += 1;
  sync();
  try { return await fn(); } finally {
    guards -= 1;
    if (!guards) stopSignal = null;
    sync();
  }
};

// A cleanup that must run on a stop (synchronous). -> a function that takes it off the list again.
const onStop = (cleanup) => { cleanups.add(cleanup); return () => { cleanups.delete(cleanup); }; };
const stopped = () => stopSignal;

// for tests: the exit, and the signal handler itself
const setExit = (fn) => { exitFn = fn || exit; };

module.exports = { forward, guard, onStop, stopped, onSignal, setExit, SIGNALS };
