// Guards around one gate run (verify.js), from the 2026-11-28/29 failures:
// - keepAwake: the Mac slept mid-gate for an hour (pmset, 11-28 22:12); `caffeinate -i -s -w <pid>` keeps it awake while the gate's
//   process lives and ends by itself when it exits, however it exits.
// - reflog: a reviewer ran `git checkout` in the main checkout during the MAIN gate (11-29 07:55). Comparing HEAD at the start and the
//   end misses a checkout that came back; the HEAD reflog does not.
// - waitForLoad: at load 40 the MAIN gate took 800-1245 s instead of 577 s, and slow tests failed on time limits. A MAIN gate waits
//   while the 1-minute load average is above a limit, then runs anyway.
// Every probe is passed in, so the rules are tested without a Mac, a repo or a busy machine.
const os = require('os');

// Start `caffeinate` for `pid` on macOS. Returns a line for the gate log; never throws (a gate must not fail over sleep prevention).
const keepAwake = (pid, { platform = process.platform, env = process.env, spawn = require('child_process').spawn } = {}) => {
  if (platform !== 'darwin') return 'keep awake: not macOS, nothing to do';
  if (env.VERIFY_NO_CAFFEINATE) return 'keep awake: off (VERIFY_NO_CAFFEINATE)';
  try {
    const child = spawn('caffeinate', ['-i', '-s', '-w', String(pid)], { stdio: 'ignore' });
    child.on('error', () => { /* no caffeinate: the gate runs as before */ });
    child.unref();
    return `keep awake: caffeinate -i -s -w ${pid}`;
  } catch (error) { return `keep awake: could not start caffeinate (${error.message})`; }
};

// Run the gate's test commands at background priority so the Mac stays usable while a gate runs. macOS: `taskpolicy -b`
// (background QoS: low CPU/IO priority; children, Chrome and Next included, inherit it). Elsewhere: `nice -n 10`.
// OPT-IN for now (its cost on timing tests is unmeasured): only VERIFY_BACKGROUND_QOS=1|true|on|yes turns it on. Returns { command, args, line }: spawn(command, args). Never throws.
const TASKPOLICY = '/usr/sbin/taskpolicy';
const backgroundPriority = (command, args, { platform = process.platform, env = process.env, exists = (file) => require('fs').existsSync(file) } = {}) => {
  if (!/^(1|true|on|yes)$/i.test(String(env.VERIFY_BACKGROUND_QOS || '').trim())) return { command, args, line: 'priority: normal (background priority is opt-in: VERIFY_BACKGROUND_QOS=1)' };
  if (platform === 'darwin' && exists(TASKPOLICY)) return { command: TASKPOLICY, args: ['-b', command, ...args], line: 'priority: background (taskpolicy -b)' };
  if (platform !== 'win32') return { command: 'nice', args: ['-n', '10', command, ...args], line: 'priority: nice -n 10' };
  return { command, args, line: 'priority: normal (no taskpolicy or nice here)' };
};

// The newest HEAD reflog entries of a checkout, newest first, as "HEAD@{<unix time>} <sha> <subject>" lines.
const REFLOG_DEPTH = 50;
const readReflog = (git) => String(git('reflog', '-n', String(REFLOG_DEPTH), '--date=unix', '--format=%gd %H %gs', 'HEAD') || '').split('\n').map((line) => line.trim()).filter(Boolean);

// The entries written after `before` (both newest first): what moved HEAD while the gate ran. [] when nothing did.
const reflogSince = (before, after) => {
  if (!after.length) return [];
  if (!before.length) return after;
  const seen = after.indexOf(before[0]);
  return seen >= 0 ? after.slice(0, seen) : after;
};

// "checkout: moving from main to x; reset: moving to HEAD~1" from reflog lines.
const describeReflog = (entries, max = 3) => {
  const subjects = entries.map((line) => line.split(' ').slice(2).join(' ')).filter(Boolean);
  const shown = subjects.slice(0, max).reverse().join('; ');
  return subjects.length > max ? `${shown}; and ${subjects.length - max} more` : shown;
};

// Wait while the load is above `max`, checking every pollMs, at most waitMs. onWait(load) is called once, when the wait starts.
// Returns { load, waitedMs, waited, gaveUp }: gaveUp means the time ran out and the gate runs on a busy machine.
const waitForLoad = ({ max, waitMs, pollMs, load = () => os.loadavg()[0], sleep, now = Date.now, onWait = () => {} }) => {
  const started = now();
  let current = load();
  if (!(max > 0) || current <= max) return { load: current, waitedMs: 0, waited: false, gaveUp: false };
  if (!(waitMs > 0)) return { load: current, waitedMs: 0, waited: false, gaveUp: true };
  onWait(current);
  while (current > max) {
    const left = waitMs - (now() - started);
    if (left <= 0) return { load: current, waitedMs: now() - started, waited: true, gaveUp: true };
    sleep(Math.min(pollMs, left));
    current = load();
  }
  return { load: current, waitedMs: now() - started, waited: true, gaveUp: false };
};

module.exports = { keepAwake, backgroundPriority, readReflog, reflogSince, describeReflog, waitForLoad, REFLOG_DEPTH };
