// Summary lines of test runners other than `node --test`, for the live test view (lib/gate-live.js). Pure: no I/O.
// No dependencies (the project takes none; tap-parser and friends read TAP, which neither runner prints by default).
//
//   Vitest (default reporter)   "      Tests  4 passed | 1 failed | 2 skipped (7)"   "   Duration  1.52s (transform …)"
//                               " FAIL  src/a.test.ts > suite > name"                 (a failed test, in the closing list)
//   pytest                      "==== 2 failed, 10 passed, 1 skipped, 3 warnings in 1.23s ====", or the same without the
//                               "=" rulers (-q)                                       "FAILED tests/test_a.py::test_x - Assert…"
// Each parser returns null for a line that is not its own. A summary is { tests, pass, fail, skipped, duration_ms }.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const plain = (line) => String(line || '').replace(ANSI, '');

const COUNT_KEY = {
  passed: 'pass', xpassed: 'pass',
  failed: 'fail', error: 'fail', errors: 'fail',
  skipped: 'skipped', xfailed: 'skipped', todo: 'skipped',
};

// "4 passed", "1 failed" … into { pass, fail, skipped }; words that are not results (warnings, deselected) are left out.
const countsOf = (parts) => {
  const counts = { pass: 0, fail: 0, skipped: 0 };
  let found = false;
  for (const part of parts) {
    const m = /^\s*(\d+)\s+([a-z]+)\s*$/i.exec(part);
    if (!m) continue;
    const key = COUNT_KEY[m[2].toLowerCase()];
    if (!key) continue;
    counts[key] += Number(m[1]);
    found = true;
  }
  return found ? counts : null;
};
const summaryOf = (counts, durationMs) => ({ tests: counts.pass + counts.fail + counts.skipped, ...counts, ...(durationMs !== null ? { duration_ms: durationMs } : {}) });

const VITEST_TESTS = /^\s*Tests\s{2,}(.+?)\s*\((\d+)\)\s*$/;
const VITEST_DURATION = /^\s*Duration\s+([\d.]+)\s*(ms|s)\b/;
const VITEST_FAIL = /^\s*FAIL\s+(\S+)\s+>\s+(.+?)\s*$/;
const PYTEST_SUMMARY = /^=*\s*((?:\d+ [a-z]+(?:, )?)+) in ([\d.]+)s\b.*?=*\s*$/i;
const PYTEST_FAIL = /^(?:FAILED|ERROR) (\S+?)::(\S+)/;

// { kind: 'summary', summary } | { kind: 'duration', ms } | { kind: 'failure', name, file } | null
const parseRunnerLine = (rawLine) => {
  const line = plain(rawLine);
  let m;
  if ((m = VITEST_TESTS.exec(line))) {
    const counts = countsOf(m[1].split('|'));
    return counts ? { kind: 'summary', summary: summaryOf(counts, null) } : null;
  }
  if ((m = VITEST_DURATION.exec(line))) return { kind: 'duration', ms: Number(m[1]) * (m[2] === 's' ? 1000 : 1) };
  if ((m = VITEST_FAIL.exec(line))) return { kind: 'failure', name: m[2], file: m[1] };
  if ((m = PYTEST_SUMMARY.exec(line.trim()))) {
    const counts = countsOf(m[1].split(','));
    return counts ? { kind: 'summary', summary: summaryOf(counts, Math.round(Number(m[2]) * 1000)) } : null;
  }
  if ((m = PYTEST_FAIL.exec(line))) return { kind: 'failure', name: m[2], file: m[1] };
  return null;
};

// A line of node's closing list: "test at <file>:<line>:<column>", a failure line, an indented detail of it, or an empty one.
const inClosingList = (line) => !line.trim() || /^ {2}|^\t|^test at |^✖ .*\([\d.]+ms\)/.test(line);

module.exports = { parseRunnerLine, countsOf, inClosingList };
