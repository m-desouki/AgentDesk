// «Remaining»: the open tasks (any status but Done) that «Live operations» does not already show, grouped by why they wait.
// A task with a pipeline row or a live agent is a row of «Live operations» and is not listed here, even when a card names it.
// Each row carries a `group`, in this order:
//   owner       a waiting card names it, or it is a task labelled needs-decision (the owner's approval, unless a decision card
//               asks it already: `asked`, lib/owner-wait.js askedByDecision; a begun one has no start card, so the hand does not count
//               it); `cards` says how many waiting cards of each kind:
//               { decision, question, action, approval }; `waitingOn` too when it also depends on an open task
//   review      a run on the owner's Console credit left work on it that nobody has looked at (`creditResults`, lib/scheduler/credit-fit.js)
//   notStarted  To Do. `waitingOn` names the open task it depends on, by the rule of lib/waiting-on.js (Done tasks and two tasks that
//               name each other are no wait; what the coordinator said on the task's newest agent row comes first); reason notStarted
//               ("no prerequisites") only when no open task is named at all, else dep, or cycle (`cycleWith`: the task that names it back);
//               an agent already ran on it and the status was never moved: ran, runFailed or runStopped, by how its last run ended;
//               checkFailed: its gate failed and nothing was built or reviewed since (`checkFailed`, server.js); beside dep, cycle or
//               mockup the row keeps that reason and carries `checkFailed`, and the page says both;
//               answered: the owner answered its decision card and the coordinator has not acted on it yet;
//               labelled `mockup`, or `visual` without `mockup-ok`: it waits for a mockup. `waitingMore`: how many other open tasks it
//               depends on
//   waiting     a begun To Do task or an In Progress one, nobody on it, that waits on something known (TASK-698): a recorded wait
//               (`recordedWait`: { on, target, why, until, held? }, from task-waits.json as server.js passes it: live, and not outdated by the
//               pipeline row's rule; held: a wait for the checks that a gate or batch holds now, lib/work-events.js holdsOf) or the open
//               task it waits on (`waitingOn`). The owner, deferred, review and merged reasons come first; a To Do task never begun stays
//               in notStarted
//   stalled     also a To Do task that was begun and has nobody on it (`begun`; see hasBegun): it keeps the reason notStarted would give it
//               In Progress, nobody on it, `waitingOn` the open task it waits on (backlog dependencies not once `ownWorkDone`: past
//               its gate, or its last run stopped, server.js); also a status of the project's own (Blocked, Review): somebody put it there, so it is not "not started"
//               merged: its merge is on the main branch and nobody updated its status (`mergedUnclosed`, server.js)
//   deferred    deferred by the owner, or labelled later, or its decision card was deferred; `byClick`: the owner's own click did it, on the
//               task or on its decision card (a label alone is no click)
// `count` is the listed tasks (the sum of the groups). The waiting cards are counted by the hand alone (state.ownerWaiting).
// A card names a task by its TASK-n in the title (decisions, user actions) or by a user action's `task` field. A decision whose card
// has a `task` field asks about those tasks only (askedTasksOf, lib/waiting-on.js). A waiting card that
// names no task is never guessed onto one.
// "Waiting" is the hand's rule (lib/owner-wait.js): open, not deferred, not settled by the owner's click.
const { settledByOwner } = require('./owner-wait');
const { tasksOf } = require('./agent-tasks');
const { isJob } = require('./job-host');
const { taskRefOf, taskRefs, askedTasksOf, waitsOf, waitFieldsOf, saysNone } = require('./waiting-on');
const { keyOf, sameTask, taskIn } = require('./task-id');

const GROUP_ORDER = ['owner', 'review', 'notStarted', 'waiting', 'stalled', 'deferred'];

const idOfNumber = (number) => `TASK-${number.split('.').map(Number).join('.')}`; // TASK-1.2 is a sub-task of TASK-1, a task like any other
const normalId = (id) => { const m = /^TASK-(\d{1,6}(?:\.\d{1,6})*)$/i.exec(String(id || '').trim()); return m ? idOfNumber(m[1]) : ''; };
const byNumber = (a, b) => a.localeCompare(b, 'en', { numeric: true });

// 'later' (deferred, or labelled later) | the backlog status
const shownStatus = (task) => (task.deferred || (task.labels || []).includes('later') ? 'later' : task.status);

// The cards still waiting on the owner. byTask: TASK id -> how many of each kind name it, { decision: 1, action: 2 }; total: all of them.
const ownerCards = ({ decisions, userActions, waits }) => {
  const byTask = new Map();
  const add = (ids, kind) => {
    for (const id of new Set(ids)) {
      const cards = byTask.get(id) || {};
      byTask.set(id, { ...cards, [kind]: (cards[kind] || 0) + 1 });
    }
  };
  for (const d of decisions) if (d.open !== false && waits(d)) add(askedTasksOf(d), 'decision');
  for (const a of userActions) if (a.status !== 'done' && waits(a)) add([normalId(a.task), ...taskRefs(a.title)].filter(Boolean), a.isQuestion ? 'question' : 'action');
  return byTask;
};

// liveTaskIds as the agent rows spell them: TASK-3 there is the task whose file says TASK-003 (lib/task-id.js).
const liveCheck = (liveTaskIds) => { const keys = new Set([...liveTaskIds].map(keyOf).filter(Boolean)); return (id) => liveTaskIds.has(id) || keys.has(keyOf(id)); };
const dependenciesOf = (task) => (Array.isArray(task.dependencies) ? task.dependencies : String(task.dependencies || '').split(',')).map(taskRefOf).filter(Boolean);

// stopped: name only what the coordinator said, no backlog dependency (lib/waiting-on.js).
const waitsOfTask = (task, { tasksById, saidByTask }, stopped = false) => {
  const id = taskRefOf(task.id);
  return waitFieldsOf(waitsOf({ row: { id, state: 'wait', stopped }, said: saidByTask.get(id) || '', dependencies: task.dependencies, tasks: tasksById }));
};
const needsMockup = ({ labels = [] }) => labels.includes('mockup') || (labels.includes('visual') && !labels.includes('mockup-ok'));

// A status of the project's own (Blocked, Review…). The monitor does not know what it means, only that it is not "to do".
const isOwnStatus = (task) => Boolean(task.status) && !['To Do', 'In Progress', 'Done'].includes(task.status);

const needsDecision = (task) => task.status !== 'Done' && (task.labels || []).includes('needs-decision');
// A begun task with the label waits for the owner until it is taken off, whatever was clicked. It has no start card, so the hand does not
// count it. Merged work goes on.
const heldBegun = (task) => needsDecision(task) && task.status !== 'To Do' && !task.asked && !task.deferred && !task.mergedUnclosed;

// What a To Do task waits for before it can start.
const startReason = (task, { tasksById, saidByTask }) => {
  const id = taskRefOf(task.id);
  const said = saidByTask.get(id) || '';
  const waits = waitsOfTask(task, { tasksById, saidByTask });
  if (waits.waitingOn) return { kind: 'dep', reason: 'dep', ...waits };
  if (needsMockup(task)) return { kind: 'mock', reason: 'mockup' };
  const back = saysNone(said) ? '' : dependenciesOf(task).find((ref) => !sameTask(ref, id) && taskIn(tasksById, ref) && taskIn(tasksById, ref).status !== 'Done');
  return back ? { kind: 'idle', reason: 'cycle', cycleWith: back } : { kind: 'idle', reason: 'notStarted' };
};

const classify = (task, { cardsByTask, awaitsApproval, tasksById, saidByTask, creditResults = new Set(), putOffByCard = new Set() }) => {
  const cards = { ...cardsByTask.get(normalId(task.id)), ...(awaitsApproval(task) || heldBegun(task) ? { approval: 1 } : {}) };
  if (Object.keys(cards).length) return { kind: 'owner', reason: 'owner', cards, ...waitsOfTask(task, { tasksById, saidByTask }, task.status === 'In Progress' && !!task.ownWorkDone) };
  const putOff = (byClick) => ({ kind: 'idle', reason: 'deferred', ...(byClick ? { byClick: true } : {}) });
  if (shownStatus(task) === 'later') return putOff(task.deferred);
  if (task.mergedUnclosed) return { kind: 'idle', reason: 'merged' };
  if (creditResults.has(normalId(task.id))) return { kind: 'idle', reason: 'credit' };
  // its decision card is not waiting now: answered, or set aside
  if (needsDecision(task) && task.asked) return ['answered', 'coordinator'].includes(task.asked) ? { kind: 'idle', reason: task.asked } : putOff(putOffByCard.has(normalId(task.id)));
  if (task.status === 'In Progress') return { kind: 'idle', reason: 'idle', ...waitsOfTask(task, { tasksById, saidByTask }, !!task.ownWorkDone) };
  if (isOwnStatus(task)) return { kind: 'idle', reason: 'idle', ...waitsOfTask(task, { tasksById, saidByTask }) };
  return startReason(task, { tasksById, saidByTask });
};

// The same rule for the list «Ready now» (lib/scheduler/inputs.js), so the two never disagree: why nothing may start on an open task, or
// null. { code: 'owner' | 'answered' | 'coordinator' | 'deferred' | 'merged' | 'deps' | 'cycle' | 'mockup' | 'status', on?, status? }. on: the open tasks it waits for; status: the
// project's own status that holds it.
// waits(card): the card still waits on the owner.
const waitContext = ({ tasks, decisions = [], userActions = [], liveTaskIds = new Set(), saidByTask = new Map(), waits }) => {
  const byTask = ownerCards({ decisions, userActions, waits });
  const isLive = liveCheck(liveTaskIds);
  return {
    cardsByTask: byTask,
    // the hand's triage rule: a To Do task labelled needs-decision, no live agent on it, not deferred and not settled by the owner's click
    awaitsApproval: (task) => task.status === 'To Do' && needsDecision(task) && !task.asked && !isLive(task.id) && waits(task),
    tasksById: new Map(tasks.filter(Boolean).map((t) => [taskRefOf(t.id), t])),
    saidByTask,
  };
};
const startHold = (task, context) => {
  const { reason } = classify(task, context);
  if (['owner', 'answered', 'coordinator', 'deferred', 'merged'].includes(reason)) return { code: reason };
  const start = startReason(task, context); // the dependencies hold a task that has begun too
  if (start.reason === 'mockup') return { code: 'mockup' };
  if (start.reason !== 'dep' && start.reason !== 'cycle') return isOwnStatus(task) ? { code: 'status', status: String(task.status) } : null;
  const id = taskRefOf(task.id);
  const isOpen = (ref) => !sameTask(ref, id) && Boolean(taskIn(context.tasksById, ref)) && taskIn(context.tasksById, ref).status !== 'Done';
  const waitsBack = (ref) => dependenciesOf(taskIn(context.tasksById, ref)).some((dep) => sameTask(dep, id));
  const open = [...new Set(dependenciesOf(task))].filter(isOpen);
  if (start.reason === 'cycle') return { code: 'cycle', on: open };
  const others = open.filter((ref) => !waitsBack(ref));
  return { code: 'deps', on: others.includes(start.waitingOn) ? others : [start.waitingOn] };
};

const RUN_REASON = { done: 'ran', failed: 'runFailed', stopped: 'runStopped' };

// How the last run on each task ended, from agent rows, live and archived: Map TASK id -> its status. Deploys, background jobs and
// helpers are no work on the task, and neither is a run on the Console credit that never began (`notStarted`, lib/credit-claims.js).
const lastRunsOf = (rows) => {
  const last = new Map();
  for (const run of rows) {
    if (!run || run.sideOf || run.notStarted || isJob(run)) continue;
    for (const id of tasksOf(run)) {
      const key = normalId(id) || id;
      if (!last.has(key) || String(run.startedAt).localeCompare(String(last.get(key).startedAt)) > 0) last.set(key, run);
    }
  }
  return new Map([...last].map(([id, run]) => [id, run.status || '']));
};

// Work on a task that is on record: a run of any kind (deploys, background jobs and helpers aside), a branch of its own, a checked
// criterion, or a sub-task that is Done.
const hasBegun = (task, { lastRunByTask, finishedParts }) => {
  const id = normalId(task.id);
  return lastRunByTask.has(id) || Boolean(task.ownBranch) || task.acDone > 0 || finishedParts.has(id);
};
// Every task id that has a finished part: TASK-1.2.1 is a part of TASK-1.2 and of TASK-1.
const partsDone = (tasks) => new Set(tasks.filter((t) => t && t.status === 'Done').flatMap((t) => {
  const numbers = normalId(t.id).slice('TASK-'.length).split('.');
  return numbers.slice(1).map((_, i) => `TASK-${numbers.slice(0, i + 1).join('.')}`);
}));

const groupOf = (task, { kind, reason, begun, waitingOn }, recordedWait) => {
  if (kind === 'owner') return 'owner';
  if (reason === 'deferred') return 'deferred';
  if (reason === 'credit') return 'review';
  if (reason !== 'merged' && (begun || task.status === 'In Progress') && (recordedWait || waitingOn)) return 'waiting';
  return begun || reason === 'merged' || task.status === 'In Progress' || isOwnStatus(task) ? 'stalled' : 'notStarted';
};

// An open task is in «Live operations» or here, never in neither and never in both: only what is drawn there (shownTaskIds: a live recorded
// agent; pipelineRows) is left out. liveTaskIds, the tasks somebody works on (fresh edits in a worktree count), is the hand's rule for
// approvals and hides nothing: such a task was once in neither list.
// saidByTask: TASK id -> what the coordinator said the task waits on ('TASK-n' or 'none'); lastRunByTask: TASK id -> how its last run ended.
// taskWaits: TASK id (lib/task-id.js keyOf) -> its recorded wait, for the group waiting.
const remainingTasks = ({ taskWaits = new Map(), tasks = [], decisions = [], userActions = [], liveTaskIds = new Set(), shownTaskIds = new Set(), pipelineRows = [], saidByTask = new Map(), lastRunByTask = new Map(), requestsByTarget = new Map(), creditResults = new Set(), putAway = [], now = Date.now(), staleAfterMs = Infinity }) => {
  const waits = (item) => !item.deferred && !item.withCoordinator && !settledByOwner(requestsByTarget.get(item.id), { now, staleAfterMs });
  const putOffByCard = new Set(decisions.filter((d) => d.deferred && d.open !== false).flatMap(askedTasksOf));
  const context = { ...waitContext({ tasks, decisions, userActions, liveTaskIds, saidByTask, waits }), creditResults, putOffByCard };
  const work = { lastRunByTask, finishedParts: partsDone([...tasks, ...putAway]) };
  const isLive = liveCheck(liveTaskIds);
  const shownId = (id) => normalId(id) || String(id || '');
  const live = new Set([...shownTaskIds, ...pipelineRows.map((row) => row.id)].map(shownId));
  const open = tasks.filter((t) => t && t.status !== 'Done' && shownId(t.id));
  const rows = open
    .filter((t) => !live.has(shownId(t.id)))
    .map((task) => {
      const settled = classify(task, context);
      // `idle`: nobody is on a task that left To Do. A failed check, or a run that failed or was stopped, is the reason on record then;
      // one that merely ended says nothing about why the task stands.
      const idle = settled.reason === 'idle' && !settled.waitingOn;
      const ended = lastRunByTask.get(shownId(task.id));
      const ran = (settled.reason === 'notStarted' || (idle && ended !== 'done')) && RUN_REASON[ended];
      const failedCheck = (settled.reason === 'notStarted' || idle) && task.checkFailed && 'checkFailed';
      const said = failedCheck || ran;
      // a wait or a missing mockup keeps its reason, and the failed check is said beside it: neither hides the other
      const beside = task.checkFailed && ((task.status === 'To Do' && ['dep', 'mockup', 'cycle'].includes(settled.reason)) || (settled.reason === 'idle' && !!settled.waitingOn));
      // a To Do task that was begun and that nobody is on is not «not started»
      const begun = shownStatus(task) === 'To Do' && !isLive(task.id) && !['deferred', 'credit'].includes(settled.reason) && hasBegun(task, work);
      const why = { ...settled, ...(said ? { reason: said } : {}), ...(beside ? { checkFailed: true } : {}), ...(begun ? { begun: true } : {}) };
      const recorded = taskWaits.get(keyOf(task.id)) || null;
      const group = groupOf(task, why, recorded);
      return { id: shownId(task.id), title: String(task.title || ''), status: shownStatus(task), ...why, ...(group === 'waiting' && recorded ? { recordedWait: recorded } : {}), group };
    })
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || byNumber(a.id, b.id));
  return { count: rows.length, rows };
};

// The tasks of the live agents the page draws in «Live operations» (otherLiveAgents in index.html), whatever their role. Fresh edits in a
// worktree with no recorded agent are not drawn there, nor is an agent whose task already has a row that does not name it.
const drawnTaskIds = (workers, pipelineRows = []) => {
  const rowIds = new Set(pipelineRows.map((row) => row.id));
  const onRows = new Set(pipelineRows.flatMap((row) => [row.agent, ...(row.also || [])]).filter(Boolean).map((agent) => agent.id));
  const drawn = workers.filter((w) => w.active && !w.fromWorktree && w.taskId && (onRows.has(w.name) || !rowIds.has(String(w.taskId).toUpperCase())));
  return new Set(drawn.flatMap((w) => tasksOf({ task: w.taskId, alsoTasks: w.alsoTasks })));
};

module.exports = { remainingTasks, lastRunsOf, drawnTaskIds, waitContext, startHold, taskRefs, GROUP_ORDER };
