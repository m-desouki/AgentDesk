// Which tasks may start by themselves on the owner's Console credit. Pure, no I/O: lib/credit-service.js starts them.
//
// A run there edits files and nothing else: no command, no test, nobody to ask. Whether that is enough for a task cannot be read from its text
// with any certainty, so the coordinator says it, with the label `credit-ok`. Without the label, and in every other doubt below, the task is
// left to the subscription.
const { hasLabel, LABEL } = require('./rules');
const { modelOfTask } = require('../credit-models');
const { tasksOf } = require('../agent-tasks');
const { movesTask } = require('../task-stage');
const { taskRefOf } = require('../waiting-on');
const { isEnded } = require('./unfinished');

// A task that waits for the owner, or is put off.
const isHeld = (task) => [LABEL.hold, LABEL.needsDecision, 'later', 'mockup'].some((label) => hasLabel(task, label));
// A worker row keeps its tasks from the credit, except a review, research or plan run that is done (TASK-716): it looked and left, and the
// build after it may go to the credit. An executor's row holds in any state (its task was built on the subscription), and so does any agent
// at work, or one that may be. hooks/record-agent.js (lib/credit-first.js) lets a look-only row hold only while it is truly at work: a
// stopped or failed one, which git may still show here, leaves no build work of its own.
const LOOK_ONLY = ['reviewer', 'planner', 'researcher'];
const holdsFromCredit = (worker) => !(LOOK_ONLY.includes(worker.role) && worker.status === 'done');
const refsOf = (value) => (Array.isArray(value) ? value : String(value || '').split(',')).map((ref) => String(ref).trim()).filter(Boolean);
const isNamedAfter = (branch, id) => [`task/${id}`, id].some((name) => name.toLowerCase() === String(branch).toLowerCase());

// Done, and its work is on the main branch. A task that says its work is on a branch of another name counts as not merged: nothing here can tell.
const isOnMain = (task, id) => Boolean(task) && task.status === 'Done' && task.merged === true && (!task.branch || isNamedAfter(task.branch, id));

// lines: what can start now (ready.js), in its order. state: /api/state. left: the tasks whose run on credit left work that nobody has taken in.
// unfinished: the tasks a stopped or failed agent still holds (unfinished.js); left out, nothing is known and every such record holds.
// { fit: [ids], models: { id: the model its labels ask for }, wrongLabel: [ids with an unknown model label or two: they count as Sonnet], unlabelled: how many could start here if they had the label, builds: how many tasks can start at all }
const creditTasks = ({ lines, state, left = [], unfinished = null }) => {
  const byId = new Map((state.tasks || []).map((task) => [String(task.id).toUpperCase(), task]));
  // An agent that was stopped or failed keeps its tasks from the credit only while it may have left unfinished work: the credit never builds over that.
  const holding = [...(state.workers || []), ...(state.archivedWorkers || [])].filter((worker) => worker && holdsFromCredit(worker) && (!unfinished || !isEnded(worker)));
  const workedOn = new Set([...holding.flatMap((worker) => tasksOf({ task: worker.taskId, alsoTasks: worker.alsoTasks })), ...(unfinished || [])]);
  const asked = new Set((state.requests || []).filter((request) => ['pending', 'picked'].includes(request.status)).map((request) => String(request.target).toUpperCase()));
  const isFree = (id) => {
    const task = byId.get(id);
    if (!task || task.status !== 'To Do' || task.deferred || task.asked || workedOn.has(id) || asked.has(id)) return false;
    if (isHeld(task)) return false;
    return refsOf(task.dependencies).every((ref) => { const dep = taskRefOf(ref); return dep && !left.includes(dep) && isOnMain(byId.get(dep), dep); });
  };
  // for a day after a failed build the list calls a task that was never moved a fix; it is still to be built
  const isBuild = (line) => line.action === 'start-build' || (line.action === 'start-fix' && line.failedStage === 'build');
  const builds = lines.filter(isBuild).map((line) => String(line.item).toUpperCase());
  const free = builds.filter(isFree);
  const fit = free.filter((id) => hasLabel(byId.get(id), LABEL.creditOk));
  const asks = new Map(fit.map((id) => [id, modelOfTask(byId.get(id))]));
  return { fit, models: Object.fromEntries([...asks].map(([id, { model }]) => [id, model])), wrongLabel: fit.filter((id) => asks.get(id).problem), unlabelled: free.length - fit.length, builds: builds.length };
};

// The tasks whose result on credit waits for somebody to look at it. left: the runs that left a worktree (task, at: when the run started).
// An agent that began on the task after that run took it over: from then on it goes the way of every other task.
const awaitingReview = (left, workers) => {
  const agents = workers.filter((worker) => worker && !worker.credit && movesTask(worker));
  const isTakenOver = ({ task, at }) => Boolean(at) && agents.some((worker) => tasksOf({ task: worker.taskId, alsoTasks: worker.alsoTasks }).includes(task) && Date.parse(worker.startedAt) > Date.parse(at));
  return new Set(left.filter((run) => !isTakenOver(run)).map((run) => run.task));
};

module.exports = { creditTasks, awaitingReview, isHeld, holdsFromCredit, LOOK_ONLY };
