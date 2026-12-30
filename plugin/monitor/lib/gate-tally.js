'use strict';
// The project's gate count (state/gate-tally.json): { since, passed, failed }, for the «Whole project» panel of the Agents tab.
// gate-runs.json keeps only the last 20 passes per lane and checks.json one record per gate id, so neither can tell how many gates
// ran since the start: this counter is bumped where a gate's final result is written (verify.js; lib/remote-gate.js for a gate on the
// runner) and starts at 0 the first time it is written or the server starts. `since` is that moment, and the page says so.
// Counted: a gate that really ran and passed or failed. Not counted: a pass served from the cache, a copy of a batch gate's record,
// a stopped gate, one the machine slept through, and a gate that did not run (checkout busy, no modules). A remote gate's recheck on this
// computer (one in gate.remote.recheckOneIn) counts nothing of its own (AGENTDESK_GATE_NO_TALLY): a rechecked remote gate counts once, with its final result.
// A file that does not parse starts again from 0 with a new `since`: an honest zero, never a made-up number.
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');

const TALLY_FILE = 'gate-tally.json';
const tallyFile = (stateDir) => path.join(stateDir, TALLY_FILE);
const count = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
const isTally = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Number.isFinite(Date.parse(value.since || ''));
const tallyOf = (value, now) => (isTally(value)
  ? { since: value.since, passed: count(value.passed), failed: count(value.failed) }
  : { since: new Date(now).toISOString(), passed: 0, failed: 0 });

// -> { since, passed, failed }, or null before the counter started (or when its file does not parse).
const readGateTally = (stateDir) => {
  const value = readStateJsonOr(tallyFile(stateDir), null);
  return isTally(value) ? tallyOf(value) : null;
};

// The server starts the counter, so the panel shows 0 and a date from the first day instead of nothing.
const startGateTally = (stateDir, now = Date.now()) => {
  if (readGateTally(stateDir)) return;
  updateJson(tallyFile(stateDir), (value) => tallyOf(value, now), {}, { onCorrupt: 'reset' });
};

const RESULT_KEY = { passed: 'passed', failed: 'failed' };
// result: the record's result word ('passed' / 'failed'); any other word counts nothing. -> the tally written, or null.
const bumpGateTally = (stateDir, result, now = Date.now()) => {
  const key = RESULT_KEY[result];
  if (!key) return null;
  return updateJson(tallyFile(stateDir), (value) => { const tally = tallyOf(value, now); tally[key] += 1; return tally; }, {}, { onCorrupt: 'reset' });
};

module.exports = { TALLY_FILE, tallyFile, readGateTally, startGateTally, bumpGateTally };
