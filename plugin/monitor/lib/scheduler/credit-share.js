// Where the next tasks start: on the owner's Console credit or on the subscription. Pure, no I/O: lib/credit-service.js asks, starts its own
// side, and says through monitor_status which tasks it leaves to the coordinator. So one place decides for both.
//
//   source 'credit'   every task that fits the credit starts there
//          'share'    ofTen of every 10 tasks started. The next one goes to the side that is behind, over the last 9 and itself
//          'plan'     the subscription first, the credit only while the plan's limit is reached. Not offered and not accepted yet, see below
//
// This chooses the side and the moment, and nothing else. The owner's yes and the limit alone permit spending: they are checked
// in credit-service.js before every start, whatever this says.
const { tasksOf } = require('../agent-tasks');
const { movesTask } = require('../task-stage');

// "The plan's limit is reached" comes from the words of a message (lib/plan-limit.js), and was only tried against a stand-in for the API.
// Until it was right at one real limit of the owner nothing here asks for it. `true` turns on 'plan' in the server and on the page, and
// lets a share go on with the credit alone while the limit is reached.
const IS_PLAN_LIMIT_TRUSTED = false;

const SOURCES = ['plan', 'share', 'credit'];
const SHARES = [1, 3, 5, 7, 9];
const WINDOW = 10;
const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;

const sourcesOffered = (isTrusted) => (isTrusted ? SOURCES : SOURCES.filter((source) => source !== 'plan'));

// The sides of the last tasks that started, the oldest first. Each task counts once, on the side that first built it: a fix, a review or a
// second try starts no other task. workers: the agents of /api/state and the archived ones. runs: those of the spend record, which know a run
// before the state does. A run that never started counts nowhere.
// A row is read only when its fields are text: a file can hold anything, and one broken row must not hide the others.
const isText = (value) => typeof value === 'string';
const isReadable = (worker) => Boolean(worker) && isText(worker.taskId) && isText(worker.startedAt) && isText(worker.name);
const lastStarts = ({ workers, runs }) => {
  const never = new Set(runs.filter((run) => run.outcome === 'not-started').map((run) => `credit-${run.id}`));
  const built = workers.filter((worker) => isReadable(worker) && worker.role === 'executor' && !worker.fromWorktree && movesTask(worker) && !never.has(worker.name))
    .flatMap((worker) => tasksOf({ task: worker.taskId, alsoTasks: Array.isArray(worker.alsoTasks) ? worker.alsoTasks.filter(isText) : [] }).map((task) => ({ task, at: Date.parse(worker.startedAt), side: worker.credit ? 'credit' : 'plan' })));
  const paid = runs.filter((run) => run.outcome !== 'not-started').map((run) => ({ task: run.task, at: Date.parse(run.at), side: 'credit' }));
  const first = new Map();
  for (const start of [...built, ...paid].filter(({ task, at }) => TASK_ID.test(task) && !Number.isNaN(at)).sort((a, b) => a.at - b.at)) if (!first.has(start.task)) first.set(start.task, start);
  return [...first.values()].slice(-WINDOW).map(({ side }) => side);
};
const countOf = (sides) => ({ credit: sides.filter((side) => side === 'credit').length, plan: sides.filter((side) => side === 'plan').length });

// With fewer than 9 before it the same share of what there is, so a new project does not begin with a row of tasks on one side.
const isCreditNext = (sides, ofTen) => {
  const recent = sides.slice(-(WINDOW - 1));
  return countOf(recent).credit * WINDOW < ofTen * (recent.length + 1);
};

// fit: the ready tasks that may run on the credit, in the order of the list. others: how many ready tasks cannot. sides: lastStarts().
// { credit, due, plan }: the tasks the credit takes, how many of them now, and the fitting ones that are the coordinator's turn.
// It goes through the next 10 starts. A turn of the subscription takes a task that cannot run on the credit while there is one, so that the
// fitting ones are kept for the credit; with none left it takes a fitting one, or both sides would wait for each other. A turn of the credit
// with no fitting task is simply not there: the subscription goes on, and no more than the last 9 starts are ever made up for.
const shareOut = ({ source, ofTen, fit, others, sides, isPlanReached = false }) => {
  if (source === 'credit' || isPlanReached) return { credit: fit, due: fit.length, plan: [] };
  if (source === 'plan') return { credit: [], due: 0, plan: [] };
  const [rest, past, credit, plan] = [[...fit], [...sides], [], []];
  let [left, due, isPlanSeen] = [others, 0, false];
  for (let step = 0; step < WINDOW && rest.length; step += 1) {
    const isCredit = isCreditNext(past, ofTen);
    past.push(isCredit ? 'credit' : 'plan');
    if (isCredit) { credit.push(rest.shift()); if (!isPlanSeen) due += 1; continue; }
    isPlanSeen = true;
    if (left > 0) left -= 1; else plan.push(rest.shift());
  }
  return { credit, due, plan };
};

module.exports = { IS_PLAN_LIMIT_TRUSTED, SOURCES, SHARES, sourcesOffered, lastStarts, countOf, isCreditNext, shareOut };
