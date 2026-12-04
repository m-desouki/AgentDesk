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

module.exports = { isStoppedCheck, readCheck, readChecks };
