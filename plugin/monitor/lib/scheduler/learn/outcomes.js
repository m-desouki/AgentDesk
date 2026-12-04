// What happened to each task the first time through (plan: scheduler-learning, 3.3), taken from the records the monitor keeps
// anyway: agents.json (executors, reviewers and the reviewer `verdict` set with `agent.js --verdict`) and checks.json (the
// gate result). checks.json keeps one record per gate id, so the FIRST finished gate result is remembered here the first time
// it is seen; later runs never overwrite it.
//   builder     the first executor: { id, model, startedAt }
//   executors   how many executors ran on the task (more than one = a fix or a rework)
//   reviews     reviewers in order: { id, model, verdict: pass|changes|null, source: recorded|inferred }
//   gateFirst   { result: passed|failed|unknown, at, source }
//   firstPass   true when one executor only and the first gate passed; null while the gate result is unknown
const { shortModel } = require('../rules');

const MAX_TASKS = 500;
const MAX_REVIEWS = 5;
const VERDICTS = ['pass', 'changes'];
const TASK = /^TASK-\d+$/;
const ms = (iso) => Date.parse(String(iso || '')) || 0;

const outcomesOf = ({ agents = [], checks = {}, previous = {}, now = Date.now(), source = 'live' } = {}) => {
  const byTask = new Map();
  for (const a of agents) {
    if (!a || !a.startedAt) continue;
    const task = String(a.task || '').toUpperCase();
    if (!TASK.test(task) || !['executor', 'reviewer'].includes(a.role)) continue;
    if (!byTask.has(task)) byTask.set(task, []);
    byTask.get(task).push(a);
  }
  const out = { ...previous };
  for (const [task, list] of byTask) {
    const sorted = list.slice().sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    const executors = sorted.filter((a) => a.role === 'executor');
    if (!executors.length) continue;
    const firstExecutorStart = Math.min(...executors.map((a) => ms(a.startedAt)));
    const reviewers = sorted.filter((a) => a.role === 'reviewer');
    const lastExecutorStart = Math.max(...executors.map((a) => ms(a.startedAt)));
    const reviews = reviewers.slice(0, MAX_REVIEWS).map((r) => {
      if (VERDICTS.includes(r.verdict)) return { id: r.id, model: shortModel(r.model) || null, verdict: r.verdict, source: 'recorded' };
      // A reviewer that started before the first executor reviewed something older than this build (a plan, a mockup): it says
      // nothing about the build, so it is not inferred at all (and never counted as «changes»).
      if (ms(r.startedAt) < firstExecutorStart) return { id: r.id, model: shortModel(r.model) || null, verdict: null, source: 'inferred' };
      const inferred = r.status === 'done' ? (lastExecutorStart > ms(r.startedAt) ? 'changes' : 'pass') : null;
      return { id: r.id, model: shortModel(r.model) || null, verdict: inferred, source: 'inferred' };
    });
    const prev = previous[task] || {};
    let gateFirst = prev.gateFirst || null;
    const check = checks[task];
    if (!gateFirst && check && ['passed', 'failed'].includes(check.result)) {
      // With a single executor the gate record on file is the first one; after a rework the first one is gone.
      gateFirst = executors.length <= 1
        ? { result: check.result, at: check.finishedAt || null, source: 'checks' }
        : { result: 'unknown', at: check.finishedAt || null, source: 'checks-after-rework' };
    }
    const first = executors[0];
    out[task] = {
      task,
      builder: { id: first.id, model: shortModel(first.model) || null, startedAt: first.startedAt },
      executors: executors.length,
      reviews,
      gateFirst,
      firstPass: gateFirst && gateFirst.result !== 'unknown' ? executors.length === 1 && gateFirst.result === 'passed' : null,
      source: prev.source === 'live' ? 'live' : source,
      updatedAt: new Date(now).toISOString(),
    };
  }
  const keep = Object.values(out).sort((a, b) => ms(b.builder && b.builder.startedAt) - ms(a.builder && a.builder.startedAt)).slice(0, MAX_TASKS);
  return Object.fromEntries(keep.map((o) => [o.task, o]));
};

module.exports = { outcomesOf, MAX_TASKS, VERDICTS };
