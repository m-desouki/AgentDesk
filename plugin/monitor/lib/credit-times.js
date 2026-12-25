// How long a run on Console credit usually takes, from the project's own record of them (lib/credit-spend.js runs). Pure, no I/O.
//
// INTERFACE
//   creditTimes(runs) -> { byKind: { 'sonnet|build': { n, ms } }, all: { n, ms } | null }
//     Medians of the runs that ended well: of one model and one kind of run (build, review, fix), and of all of them together. A median of
//     fewer than MIN_RUNS runs is left out, so where nothing is known nothing is said.
//   A pause is in no run: each try is a run of its own. One that goes on from what a run before it had done when the service cut that off is no
//   whole run either, so it is left out like the one that was cut off.
//   A run on the credit is much shorter than an agent of the coordinator with the same model: the two never share a median (server.js readTiming).
const { WAITS } = require('./credit-wait');

const MIN_RUNS = 3; // as for the agents (server.js MIN_TIMING_SAMPLES)
const LONGEST_MS = 6 * 3600 * 1000;
const median = (values) => { const sorted = [...values].sort((a, b) => a - b); const middle = sorted.length >> 1; return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
const usualOf = (times) => (times.length >= MIN_RUNS ? { n: times.length, ms: Math.round(median(times)) } : null);

const CUT_OFF = new Set(WAITS);
const creditTimes = (runs) => {
  const cutOff = new Set(); // the tasks whose last run was cut off with something done
  const byKind = new Map();
  const all = [];
  for (const run of runs || []) {
    if (!run) continue;
    const build = run.of || run.id;
    const isRest = cutOff.has(build);
    if (CUT_OFF.has(run.outcome)) { if (run.files) cutOff.add(build); } else cutOff.delete(build);
    if (run.outcome !== 'done' || isRest) continue; // one that failed or was stopped says nothing of how long the work takes
    const ms = Date.parse(run.endedAt) - Date.parse(run.at);
    if (!(ms > 0 && ms <= LONGEST_MS)) continue;
    const key = `${run.model}|${run.kind || 'build'}`;
    byKind.set(key, [...(byKind.get(key) || []), ms]);
    all.push(ms);
  }
  return { byKind: Object.fromEntries([...byKind].map(([key, times]) => [key, usualOf(times)]).filter(([, usual]) => usual)), all: usualOf(all) };
};

module.exports = { creditTimes, MIN_RUNS };
