// The ended work of Console credit among the rows of live work (/api/state pipeline.rows). Pure, no I/O.
//
// INTERFACE
//   creditRows({ rows, results, tasks, waiting }) -> rows
//     results  of lib/credit-service.js results(), the oldest first. waiting: the task ids whose result still waits (scheduler/credit-fit.js awaitingReview)
//     A result that waits is a row at the review step; one of a run that did not end well is a failed row. Taken or dropped, it is a finished row
//     for a while, like every finished task. Its `credit` is what the page says of it, the same names as in runs of /api/credit, and spentUsd is
//     null when nobody knows it. `ready`: the second model found it good, and nobody touched it afterwards: only taking it over and the release are left.
//     A task that is further on, or that an agent works on, keeps the row it has. Where it has none the result keeps its own: ended work never
//     leaves the list because the task got another status or left the backlog.
const REVIEW_STEP = 1;
const LOCAL_STEPS = 3;
const SAID = ['id', 'at', 'endedAt', 'outcome', 'review', 'answeredBy', 'verdict', 'reviewedBy', 'notReviewed', 'isFixUnreviewed'];
const viewOf = (run) => ({ ...Object.fromEntries(SAID.filter((name) => run[name]).map((name) => [name, run[name]])), model: run.model || '', spentUsd: Number.isFinite(run.spentUsd) ? run.spentUsd : null });
const emptyRow = (task, run) => ({
  id: run.task, title: String(task.title || run.title || ''), status: task.status || '', step: 0, state: 'wait', lane: '', gate: '', local: true, agent: null, lastNote: '', since: '',
  startedAt: run.at || '', lastActivity: '', commit: '', branch: '', times: Array(LOCAL_STEPS).fill(null),
});

const isReady = (run) => run.outcome === 'done' && run.verdict === 'good' && !run.notReviewed && !run.isFixUnreviewed;
const rowFor = (run, task, row, waiting) => {
  if (row && row.state !== 'done' && (row.state === 'run' || row.step > REVIEW_STEP)) return row;
  const credit = viewOf(run);
  const isGood = ['done', 'unknown'].includes(run.outcome);
  const at = run.closedAt || run.endedAt || run.at || '';
  const { ready, unreviewed, ...before } = row || emptyRow(task, run); // ready was said of the work before this run
  const own = { ...before, agent: null, since: at, lastActivity: at, credit };
  const finished = { ...own, step: LOCAL_STEPS - 1, state: 'done', local: true };
  if (!run.closedAt) return row && !waiting.has(run.task) ? row : { ...own, step: isGood ? REVIEW_STEP : 0, state: isGood ? 'wait' : 'fail', ...(isReady(run) ? { ready: true } : {}) };
  if (row?.state === 'done') return { ...row, credit };
  if (isGood || run.wasWaiting) return row && task.status === 'In Progress' ? row : finished;
  if (row) return row.state === 'fail' ? { ...row, credit } : row;
  return task.status === 'Done' ? undefined : { ...own, state: 'fail' };
};
const creditRows = ({ rows, results, tasks, waiting }) => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const last = new Map(results.map((run) => [run.task, run]));
  for (const [id, run] of last) { const row = rowFor(run, tasks.get(id) || {}, byId.get(id), waiting); if (row) byId.set(id, row); }
  return [...byId.values()];
};

module.exports = { creditRows };
