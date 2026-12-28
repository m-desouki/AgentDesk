// How long a gate usually takes, per lane: the median of the last few PASSED runs, so the estimate follows the project's
// test suite as it grows instead of a number somebody typed once (docs/KNOWN-ISSUES.md, item 7). No dependencies.
//
// The runs are kept in state/gate-runs.json: { fast: [{ seconds, at, task, commit }], full: [...] }, newest last, written by
// verify.js after every real pass. checks.json keeps only ONE record per gate id, so the full lane (MAIN) never had more than
// one sample there, and none while MAIN was running. Its records still count as samples, so the estimate works from the first
// day and for runs that predate the history file.
// With fewer than MIN_SAMPLES runs the lane's configured `usualSeconds` is used.
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');

const SAMPLE_RUNS = 5; // the median is taken over this many latest passes
const MIN_SAMPLES = 3; // fewer than this: the configured usualSeconds
const KEEP_RUNS = 20; // per lane in gate-runs.json

const runsFile = (stateDir) => path.join(stateDir, 'gate-runs.json');

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const isSample = (run) => Boolean(run) && typeof run === 'object' && Number.isFinite(run.seconds) && run.seconds > 0 && Number.isFinite(Date.parse(run.at || ''));

// Passed runs of one lane, newest first. `history` is the content of gate-runs.json, `checks` the content of checks.json.
// A checks.json record is a sample when it really ran (not served from the cache), is not a copy of another task's batch gate
// ("batchGate", lib/merge-batch.js) and is not already in the history.
// isFallbackRun(check): a gate that ran this lane only because its own lane was missing in that checkout (a TASK branch
// without the fast script ran full) tested an older suite. The history file never holds such a run; checks.json can.
const samplesOf = (lane, { history = {}, checks = {}, isFallbackRun = () => false } = {}) => {
  const fromHistory = (Array.isArray(history && history[lane]) ? history[lane] : []).filter(isSample).map((run) => ({ seconds: run.seconds, at: run.at, task: run.task || '' }));
  const known = new Set(fromHistory.map((run) => `${run.task}|${run.at}`));
  const fromChecks = Object.values(checks && typeof checks === 'object' ? checks : {})
    .filter((check) => check && check.lane === lane && check.result === 'passed' && !check.cached && !check.batchGate && !isFallbackRun(check))
    .map((check) => ({ seconds: check.seconds, at: check.finishedAt, task: check.task || '' }))
    .filter((run) => isSample(run) && !known.has(`${run.task}|${run.at}`));
  return [...fromHistory, ...fromChecks].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
};

// { seconds, source: 'runs' | 'config', samples } for one lane. samples = how many runs the median was taken over (0 for config).
const estimate = (lane, { usualSeconds, sampleRuns = SAMPLE_RUNS, minSamples = MIN_SAMPLES, ...sources } = {}) => {
  const latest = samplesOf(lane, sources).slice(0, sampleRuns);
  if (latest.length < minSamples) return { seconds: usualSeconds, source: 'config', samples: 0 };
  return { seconds: Math.max(1, Math.round(median(latest.map((run) => run.seconds)))), source: 'runs', samples: latest.length };
};

// The isFallbackRun test for a project: when task gates have their own lane, a TASK-n record on the full lane is a fallback run.
const fallbackRunTest = (taskLane) => (check) => taskLane !== 'full' && check.lane === 'full' && /^TASK-\d+(?:\.\d+)*$/i.test(check.task || '');

const readRuns = (stateDir) => {
  const value = readStateJsonOr(runsFile(stateDir), null);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
};

// Called by verify.js after a pass that really ran. `runs` is the parsed file, changed in place (safe-write's updateJson).
const addRun = (runs, lane, run, keep = KEEP_RUNS) => {
  const list = Array.isArray(runs[lane]) ? runs[lane].filter(isSample) : [];
  list.push(run);
  runs[lane] = list.slice(-keep);
  return runs;
};

module.exports = { SAMPLE_RUNS, MIN_SAMPLES, KEEP_RUNS, runsFile, median, samplesOf, estimate, fallbackRunTest, readRuns, addRun };
