// The machine load levels: the one definition the load tile, its colours and tooltip, the alert, the "where" chip, next.room.load,
// the gate's load wait, the light test lock and the automatic intervention (lib/load-guard.js) all use. No dependencies but `os`.
//
// From the REAL core count n (os.availableParallelism, else os.cpus):
//   safe    the 1-minute load average is under n
//   high    from n up to 3n (shown only, amber; nothing acts)
//   danger  above 3n. The danger STATE (what the intervention acts on) starts only after the load stayed above 3n for ENTER_MS (20 s; one reading
//           at or under 3n does not restart the count, two in a row do) and ends only after it stayed under LEAVE_FACTOR x 3n (0.8 x 3n) for LEAVE_MS (2 min), so one spike or one dip moves nothing.
// The load is sampled on the server's machine refresh (every 5 s). scheduler.loadStart in .claude/monitor.json overrides the start of
// "high" only; danger stays 3n.
const os = require('os');

const DANGER_PER_CORE = 3;
const ENTER_MS = 20 * 1000;
const ENTER_MISSES = 2; // readings in a row at or under 3n that restart the count towards danger (TASK-697)
const LEAVE_MS = 2 * 60 * 1000;
const LEAVE_FACTOR = 0.8;
// Two readings further apart than this (the server samples every 5 s) mean the machine slept, or the server was held up: that time is
// not time in (or out of) danger. The load average is not updated asleep, so the first reading after a wake says nothing new.
const SLEEP_GAP_MS = 30 * 1000;
const LEVELS = ['safe', 'high', 'danger'];

const coreCount = () => {
  const n = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Number.isInteger(n) && n > 0 ? n : 1;
};

// { cores, high, danger, leave }: high is where "high" starts, danger the line above which it is danger, leave the line the load must
// stay under to leave the danger state.
const limitsOf = ({ cores = coreCount(), loadStart = null } = {}) => {
  const n = Number.isFinite(Number(cores)) && Number(cores) > 0 ? Number(cores) : 1;
  const danger = DANGER_PER_CORE * n;
  return { cores: n, high: Number(loadStart) > 0 ? Math.min(Number(loadStart), danger) : n, danger, leave: LEAVE_FACTOR * danger };
};

// The level of one reading, without the time rule: safe < high <= high-line ... <= 3n < danger.
const levelOf = (one, limits) => {
  const load = Number(one) || 0;
  if (load > limits.danger) return 'danger';
  return load >= limits.high ? 'high' : 'safe';
};

// The danger state over time. step({ one, at, limits }) -> { level, danger, since, change }: level is what every reader shows (a reading
// above 3n that has not lasted ENTER_MS yet shows as high), danger the state, since when it started (ms), change 'enter' | 'leave' | ''.
// A gap over SLEEP_GAP_MS moves since, aboveSince and belowSince forward by the gap (TASK-672, audit P4-F9).
const createTracker = ({ enterMs = ENTER_MS, leaveMs = LEAVE_MS, leaveFactor = LEAVE_FACTOR, sleepGapMs = SLEEP_GAP_MS } = {}) => {
  let danger = false;
  let since = null;
  let aboveSince = null;
  let belowSince = null;
  let misses = 0;
  let lastAt = null;
  const step = ({ one, at, limits }) => {
    const load = Number(one) || 0;
    let change = '';
    const gap = lastAt === null ? 0 : at - lastAt;
    lastAt = at;
    if (gap > sleepGapMs) {
      if (since !== null) since += gap;
      if (aboveSince !== null) aboveSince += gap;
      if (belowSince !== null) belowSince += gap;
    }
    if (!danger) {
      const over = load > limits.danger;
      misses = over ? 0 : misses + 1;
      if (over) aboveSince ??= at;
      else if (misses >= ENTER_MISSES) aboveSince = null;
      if (over && at - aboveSince >= enterMs) { danger = true; since = at; belowSince = null; change = 'enter'; }
    } else {
      belowSince = load < limits.danger * leaveFactor ? (belowSince ?? at) : null;
      if (belowSince !== null && at - belowSince >= leaveMs) { danger = false; since = null; aboveSince = null; belowSince = null; change = 'leave'; }
    }
    const instant = levelOf(load, limits);
    return { level: danger ? 'danger' : instant === 'danger' ? 'high' : instant, danger, since, change };
  };
  return { step, state: () => ({ danger, since, aboveSince, belowSince }) };
};

// Half the cores for a test run (at least 1): `node --test --test-concurrency=<this>`.
const testConcurrency = (cores = coreCount()) => Math.max(1, Math.floor((Number(cores) || 1) / 2));

module.exports = { coreCount, limitsOf, levelOf, createTracker, testConcurrency, LEVELS, ENTER_MS, LEAVE_MS, LEAVE_FACTOR, DANGER_PER_CORE, SLEEP_GAP_MS };
