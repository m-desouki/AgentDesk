'use strict';
// A gate that someone stopped (SIGTERM/SIGINT/SIGHUP, a kill, the timeout) is not a failed gate.
// verify.js records it as result "stopped"; older checks.json entries say result "failed" with a note/reason "stopped by SIGTERM" and
// no failing tests: they are read as stopped too. The file is never rewritten.
const STOP_TEXT = /^\s*(stopped|killed) by\b/i;

const failingTests = (check) => {
  const counts = [check.fail, check.failed, check.summary && check.summary.fail].filter((n) => typeof n === 'number');
  return counts.length ? Math.max(...counts) : 0;
};

const isStoppedCheck = (check) => !!check && typeof check === 'object' && (check.result === 'stopped'
  || (check.result === 'failed' && failingTests(check) === 0 && (STOP_TEXT.test(check.note || '') || STOP_TEXT.test(check.reason || ''))));

const readCheck = (check) => (isStoppedCheck(check) && check.result !== 'stopped' ? { ...check, result: 'stopped' } : check);
const readChecks = (checks) => Object.fromEntries(Object.entries(checks || {}).map(([key, check]) => [key, readCheck(check)]));

// A remote gate (lib/remote-gate.js) has no verify.js process to look for: its 'running' record names the process that waits for the
// runner (owner); it is live while that process lives.
const isLiveRemote = (check) => {
  if (!check || check.result !== 'running' || check.lane !== 'remote' || !Number.isInteger(check.owner) || check.owner <= 1) return false;
  try { process.kill(check.owner, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};

// A gate that only waits for its turn (verify.js: the machine lock or the load) records 'running' with phase 'queued': it holds its locks
// but runs nothing yet. waitingGates: those of these live gate ids.
const isQueued = (check) => !!check && check.result === 'running' && check.phase === 'queued';
const waitingGates = (ids, checks) => ids.filter((id) => isQueued(checks && checks[id]));

module.exports = { isStoppedCheck, readCheck, readChecks, isLiveRemote, isQueued, waitingGates };
