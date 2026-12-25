// Where a task stands according to its recorded runs. One rule for the pipeline rows (server.js buildPipeline) and for the
// scheduler's tasks that have no row (lib/scheduler/inputs.js):
//   - only an executor's or a reviewer's run moves a task; planning, research and background jobs (recorded as executors) build nothing;
//   - a subagent's own helper (sideOf, lib/agent-tasks.js) moves nothing: its parent's run says where the task stands;
//   - the latest run is the one that STARTED last: a builder's row can close after the reviewer it handed over to;
//   - a finished build waits for its review, a finished review for the task gate; a stopped or failed run stays at its own step;
//   - a review whose verdict is `changes` sends the task back to the build step, as a fix; it stays a fix until an executor
//     finishes one (a fix run that was stopped, failed or went silent is still to be done);
//   - a reviewer still recorded as working that no caller counts as live (silent) leaves the task waiting at review.
// Runs are agents.json rows ({ id, updatedAt }) or the page's workers ({ name, lastActivity }). Pure.
const { isJob } = require('./job-host');
const { taskRefOf, saysNone } = require('./waiting-on');

const ms = (iso) => Date.parse(String(iso || '')) || 0;
const endOf = (run) => run.updatedAt || run.lastActivity || '';
const startOf = (run) => ms(run.startedAt) || ms(endOf(run));
const movesTask = (run) => Boolean(run) && !run.sideOf && ['executor', 'reviewer'].includes(run.role) && !isJob({ kind: run.kind, id: run.id || run.name });

// The runs that move the task, the latest first.
const stageRuns = (runs) => (runs || []).filter(movesTask).sort((a, b) => startOf(b) - startOf(a) || ms(endOf(b)) - ms(endOf(a)));

// The build was reviewed and an executor ran again after that review. A review older than every build looked at something else (a
// plan, a mockup), so it does not count. sorted: stageRuns(), the finished executor first.
const isFixAfterReview = (sorted) => {
  const review = sorted.findIndex((run, i) => i > 0 && run.role === 'reviewer' && run.status === 'done');
  return review > 0 && sorted.slice(review + 1).some((run) => run.role === 'executor');
};

// The last finished build or review is a review that asked for changes: the fix is still to be done. sorted: stageRuns().
const isFixOwed = (sorted) => {
  const settled = sorted.find((run) => run.status === 'done');
  return Boolean(settled) && settled.role === 'reviewer' && settled.verdict === 'changes';
};

// What the coordinator said the task waits on: 'TASK-n', 'none' or ''. One rule for the rows, «Remaining» and «Ready now». It is
// on the newest build or review, or on a later row that declares a wait of its own: a planner or a researcher started afterwards
// says nothing about it, a later builder or reviewer that declares none clears it. Background jobs, deploys and helpers say nothing
// (agent.js --task skips a job's row, 0.2.42).
const declaredWait = (run) => (run.waitsOnNothing || saysNone(run.waitingOn) ? 'none' : taskRefOf(run.waitingOn));
const saidWaitOf = (runs) => {
  const newest = (runs || []).filter((run) => !run.sideOf && !isJob({ kind: run.kind, id: run.id || run.name }) && (movesTask(run) || declaredWait(run)))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
  return newest ? declaredWait(newest) : '';
};

// { run, step, state, since, rereview, fix }: step 0 build, 1 review, 2 task gate; null when no run says where the task stands.
const stageFromRuns = (runs) => {
  const sorted = stageRuns(runs);
  const run = sorted[0];
  if (!run) return null;
  // Callers look for live agents first, so a reviewer that reaches this without having ended is one that went silent.
  if (run.role === 'reviewer' && ['working', 'silent'].includes(run.status)) return { run, step: 1, state: 'wait', since: endOf(run), rereview: false, fix: false };
  const own = run.role === 'reviewer' ? 1 : 0;
  // only a fix is worth saying for a builder that went silent; a silent first build says nothing
  if (own === 0 && ['working', 'silent'].includes(run.status)) return isFixOwed(sorted) ? { run, step: 0, state: 'wait', since: endOf(run), rereview: false, fix: true } : null;
  if (!['done', 'failed', 'stopped'].includes(run.status)) return null;
  const done = run.status === 'done';
  const fix = isFixOwed(sorted) && (own === 0 || done);
  const step = fix ? 0 : done ? own + 1 : own;
  return { run, step, state: run.status === 'failed' ? 'fail' : 'wait', since: endOf(run), rereview: done && own === 0 && isFixAfterReview(sorted), fix };
};

// Is only the way out left: joining the work, the full gate, the deploy? Only what is on record counts, and a review without a verdict proves
// nothing: such a task waits for its review, or for the step it stands at.
//   row         { step, state, local, stopped, staleGate } as the page gets it; runs: the task's agents
//   hasWayLeft  for a task that is Done: its merge, the full gate or its deploy is known to be missing. Done is enough there: whether a
//               review is on record as well is said apart (isReviewedWell)
const isReviewedWell = (runs) => { const [last] = stageRuns(runs); return Boolean(last) && last.role === 'reviewer' && last.status === 'done' && last.verdict === 'pass'; };
const LIVE_CHECK_STEP = 6;
const isReadyForRelease = ({ row, runs = [], hasWayLeft = false }) => {
  if (row.state === 'done') return hasWayLeft;
  if (row.state !== 'wait' || row.stopped || row.staleGate || row.step >= LIVE_CHECK_STEP) return false;
  return row.step >= (row.local ? 2 : 3) && isReviewedWell(runs);
};

module.exports = { movesTask, stageRuns, stageFromRuns, saidWaitOf, isReviewedWell, isReadyForRelease };
