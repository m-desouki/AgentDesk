// Guards around one gate run (verify.js), each for a failure seen in real use:
// - keepAwake: the Mac slept mid-gate; `caffeinate -i -s -w <pid>` keeps it awake while the gate's
//   process lives and ends by itself when it exits, however it exits. On Linux `systemd-inhibit` does the same, where it works.
// - sleepWatch: caffeinate does not stop a closed lid on battery, so a gate notices a sleep afterwards and does not call its failures the code's.
// - reflog: a reviewer ran `git checkout` in the main checkout during the MAIN gate. Comparing HEAD at the start and the
//   end misses a checkout that came back; the HEAD reflog does not.
// - waitForLoad: on a very busy machine a MAIN gate takes up to twice as long, and slow tests fail on time limits. A MAIN gate waits
//   while the 1-minute load average is above a limit, then runs anyway.
// Every probe is passed in, so the rules are tested without a Mac, a repo or a busy machine.
const os = require('os');
const { envValue } = require('./env-names');

// systemd-inhibit holds its lock while the command it was given runs. That command is `cat` on a pipe from this process: the pipe closes
// when this process ends, however it ends, so `cat` ends and the lock goes with it. Many Linux machines have no systemd (a container),
// or refuse the lock (a session over ssh may need a password), so it is tried once with `true` first. Without a terminal on stdin it
// cannot stop to ask for a password.
const INHIBIT = ['--what=idle:sleep', '--mode=block', '--who=AgentDesk', '--why=A test gate is running'];
const INHIBIT_PROBE_MS = 5000;
const keepLinuxAwake = ({ env, spawn, spawnSync }) => {
  const tried = spawnSync('systemd-inhibit', [...INHIBIT, 'true'], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: INHIBIT_PROBE_MS, env, windowsHide: true });
  if (tried.error && tried.error.code === 'ENOENT') return 'keep awake: no systemd-inhibit here, the machine may sleep during the gate';
  if (tried.error || tried.status !== 0) {
    const why = String((tried.error && tried.error.message) || tried.stderr || '').trim().split('\n')[0].slice(0, 200);
    return `keep awake: systemd-inhibit does not work here (${why || `exit ${tried.status}`}), the machine may sleep during the gate`;
  }
  const child = spawn('systemd-inhibit', [...INHIBIT, 'cat'], { stdio: ['pipe', 'ignore', 'ignore'], env, windowsHide: true });
  child.on('error', () => { /* gone since the try: the gate runs as before */ });
  child.stdin.on('error', () => { /* it ended before us */ });
  child.stdin.unref?.();
  child.unref();
  return 'keep awake: systemd-inhibit --what=idle:sleep';
};

// Keep the machine awake while `pid` (this process) lives: `caffeinate` on macOS, `systemd-inhibit` on Linux where it works. Returns a
// line for the gate log; never throws (a gate must not fail over sleep prevention). AGENTDESK_GATE_NO_CAFFEINATE turns both off.
const keepAwake = (pid, { platform = process.platform, env = process.env, spawn = require('child_process').spawn, spawnSync = require('child_process').spawnSync } = {}) => {
  if (platform !== 'darwin' && platform !== 'linux') return 'keep awake: neither macOS nor Linux, nothing to do';
  if (envValue('AGENTDESK_GATE_NO_CAFFEINATE', env)) return 'keep awake: off (AGENTDESK_GATE_NO_CAFFEINATE)';
  if (platform === 'linux') {
    try { return keepLinuxAwake({ env, spawn, spawnSync }); }
    catch (error) { return `keep awake: could not start systemd-inhibit (${error.message})`; }
  }
  try {
    const child = spawn('caffeinate', ['-i', '-s', '-w', String(pid)], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* no caffeinate: the gate runs as before */ });
    child.unref();
    return `keep awake: caffeinate -i -s -w ${pid}`;
  } catch (error) { return `keep awake: could not start caffeinate (${error.message})`; }
};

// A sleep shows as a gap: the wall clock moved far more between two samples than the sample interval. No monotonic clock beside it:
// Node's includes the time asleep on the macOS tried (26.x), so the two move together across a sleep there.
const SLEEP_SAMPLE_MS = 3000;
const SLEEP_JUMP_MS = 20000;
const sleepWatch = ({ now = Date.now, sampleMs = SLEEP_SAMPLE_MS, jumpMs = SLEEP_JUMP_MS } = {}) => {
  let last = now();
  let slept = 0;
  const sample = () => {
    const at = now();
    const extra = at - last - sampleMs;
    if (extra > jumpMs) slept += extra;
    last = at;
  };
  return { sample, sleptMs: () => slept };
};

// '' unless this is a Mac on battery, where keepAwake cannot stop a closed lid from putting it to sleep. Never throws.
const batteryWarning = ({ platform = process.platform, spawnSync = require('child_process').spawnSync } = {}) => {
  if (platform !== 'darwin') return '';
  try {
    const out = String(spawnSync('pmset', ['-g', 'batt'], { encoding: 'utf8', timeout: 5000, windowsHide: true }).stdout || '');
    return /'Battery Power'/.test(out) ? 'warning: on battery power: closing the lid puts the Mac to sleep and interrupts this gate' : '';
  } catch { return ''; }
};

// Run the gate's test commands at background priority so the Mac stays usable while a gate runs. macOS: `taskpolicy -b`
// (background QoS: low CPU/IO priority; children, Chrome and Next included, inherit it). Elsewhere: `nice -n 10`.
// OPT-IN for now (its cost on timing tests is unmeasured): only AGENTDESK_GATE_BACKGROUND_QOS=1|true|on|yes turns it on. Returns { command, args, line }: spawn(command, args). Never throws.
const TASKPOLICY = '/usr/sbin/taskpolicy';
const backgroundPriority = (command, args, { platform = process.platform, env = process.env, exists = (file) => require('fs').existsSync(file) } = {}) => {
  if (!/^(1|true|on|yes)$/i.test(String(envValue('AGENTDESK_GATE_BACKGROUND_QOS', env) || '').trim())) return { command, args, line: 'priority: normal (background priority is opt-in: AGENTDESK_GATE_BACKGROUND_QOS=1)' };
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

// Wait while the load is above `max` (or while busy(load, waitedMs) says so), checking every pollMs, at most waitMs (Infinity: until it
// is quiet). onWait(load) is called once, when the wait starts; onStill(load, waitedMs) every remindMs after that, so a long wait is never
// silent; onPoll(load, waitedMs) after every check. Returns { load, waitedMs, waited, gaveUp }: gaveUp means the time ran out and the gate
// runs on a busy machine. canGiveUp(): false while the wait is not about the load alone (the load guard holds every new gate): then the
// limit does not end it (TASK-672, audit P4-F21). waitedMs counts awake time: a turn that took more than one poll longer than asked (the
// machine slept, and the load average is not updated asleep) counts as one poll (TASK-672, audit P4-F22).
const waitForLoad = ({ max, waitMs, pollMs, load = () => os.loadavg()[0], busy = null, canGiveUp = () => true, sleep, now = Date.now, onWait = () => {}, onStill = () => {}, onPoll = () => {}, remindMs = Infinity }) => {
  let started = now();
  const isBusy = busy || ((value) => max > 0 && value > max);
  let current = load();
  if (!isBusy(current, 0)) return { load: current, waitedMs: 0, waited: false, gaveUp: false };
  if (!(waitMs > 0) && canGiveUp()) return { load: current, waitedMs: 0, waited: false, gaveUp: true };
  onWait(current);
  let reminded = started;
  while (isBusy(current, now() - started)) {
    const left = waitMs - (now() - started);
    if (left <= 0 && canGiveUp()) return { load: current, waitedMs: now() - started, waited: true, gaveUp: true };
    const asked = left > 0 ? Math.min(pollMs, left) : pollMs;
    const before = now();
    sleep(asked);
    const slept = now() - before - asked;
    if (slept > pollMs) { started += slept; reminded += slept; }
    current = load();
    onPoll(current, now() - started);
    if (now() - reminded >= remindMs && isBusy(current, now() - started)) { reminded = now(); onStill(current, now() - started); }
  }
  return { load: current, waitedMs: now() - started, waited: true, gaveUp: false };
};

module.exports = { keepAwake, sleepWatch, SLEEP_SAMPLE_MS, batteryWarning, backgroundPriority, readReflog, reflogSince, describeReflog, waitForLoad, REFLOG_DEPTH };
