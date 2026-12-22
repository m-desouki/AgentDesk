// «Remaining»: the open tasks (any status but Done) that «Live operations» does not already show, grouped by why they wait.
// A task with a pipeline row or a live agent is a row of «Live operations» and is not listed here, even when a card names it.
// Each row carries a `group`, in this order:
//   owner       a waiting card names it, or it is a To Do task labelled needs-decision (the owner's approval); `cards` says how many
//               waiting cards of each kind: { decision, action, approval }; `waitingOn` too when it also depends on an open task
//   notStarted  To Do. `waitingOn` names the open task it depends on, by the rule of lib/waiting-on.js (Done tasks and two tasks that
//               name each other are no wait; what the coordinator said on the task's newest agent row comes first); reason notStarted
//               ("no prerequisites") only when no open task is named at all, else dep, or cycle (the page then gives no reason);
//               labelled `mockup`, or `visual` without `mockup-ok`: it waits for a mockup. `waitingMore`: how many other open tasks it
//               depends on
//   stalled     In Progress, nobody on it
//   deferred    deferred by the owner, or labelled later
// `count` is the listed tasks (the sum of the groups). `owner` is the waiting cards, the hand's own number when the server passes it
// (`ownerCount`, state.ownerWaiting.count): one card can name two tasks, two cards one task, and a card can name none.
// A card names a task by its TASK-n in the title (decisions, user actions) or by a user action's `task` field. A waiting card that
// names no task is never guessed onto one; it only adds to the owner count.
// "Waiting" is the hand's rule (lib/owner-wait.js): open, not deferred, not settled by the owner's click.
const { settledByOwner } = require('./owner-wait');
const { taskRefOf, waitsOf, waitFieldsOf, saysNone } = require('./waiting-on');

const TASK_REF = /\bTASK-(\d{1,6})\b/gi;
const GROUP_ORDER = ['owner', 'notStarted', 'stalled', 'deferred'];

const normalId = (id) => { const m = /^TASK-(\d{1,6})$/i.exec(String(id || '').trim()); return m ? `TASK-${Number(m[1])}` : ''; };
const taskRefs = (text) => [...String(text || '').matchAll(TASK_REF)].map((m) => `TASK-${Number(m[1])}`);
const taskNumber = (id) => Number(String(id).replace(/\D/g, '')) || 0;

// 'later' (deferred, or labelled later) | the backlog status
const shownStatus = (task) => (task.deferred || (task.labels || []).includes('later') ? 'later' : task.status);

// The cards still waiting on the owner. byTask: TASK id -> how many of each kind name it, { decision: 1, action: 2 }; total: all of them.
const ownerCards = ({ decisions, userActions, waits }) => {
  const byTask = new Map();
  let total = 0;
  const add = (ids, kind) => {
    total += 1;
    for (const id of new Set(ids)) {
      const cards = byTask.get(id) || {};
      byTask.set(id, { ...cards, [kind]: (cards[kind] || 0) + 1 });
    }
  };
  for (const d of decisions) if (d.open !== false && waits(d)) add(taskRefs(d.title), 'decision');
  for (const a of userActions) if (a.status !== 'done' && waits(a)) add([normalId(a.task), ...taskRefs(a.title)].filter(Boolean), 'action');
  return { byTask, total };
};

const dependenciesOf = (task) => (Array.isArray(task.dependencies) ? task.dependencies : String(task.dependencies || '').split(',')).map(taskRefOf).filter(Boolean);

const waitsOfTask = (task, { tasksById, saidByTask }) => {
  const id = taskRefOf(task.id);
  return waitFieldsOf(waitsOf({ row: { id, state: 'wait' }, said: saidByTask.get(id) || '', dependencies: task.dependencies, tasks: tasksById }));
};
const needsMockup = ({ labels = [] }) => labels.includes('mockup') || (labels.includes('visual') && !labels.includes('mockup-ok'));

// What a To Do task waits for before it can start.
const startReason = (task, { tasksById, saidByTask }) => {
  const id = taskRefOf(task.id);
  const said = saidByTask.get(id) || '';
  const waits = waitsOfTask(task, { tasksById, saidByTask });
  if (waits.waitingOn) return { kind: 'dep', reason: 'dep', ...waits };
  if (needsMockup(task)) return { kind: 'mock', reason: 'mockup' };
  const namesOpenTask = !saysNone(said) && dependenciesOf(task).some((ref) => ref !== id && tasksById.has(ref) && tasksById.get(ref).status !== 'Done');
  return { kind: 'idle', reason: namesOpenTask ? 'cycle' : 'notStarted' };
};

const classify = (task, { cardsByTask, awaitsApproval, tasksById, saidByTask }) => {
  const cards = { ...cardsByTask.get(normalId(task.id)), ...(awaitsApproval(task) ? { approval: 1 } : {}) };
  if (Object.keys(cards).length) return { kind: 'owner', reason: 'owner', cards, ...waitsOfTask(task, { tasksById, saidByTask }) };
  if (shownStatus(task) === 'later') return { kind: 'idle', reason: 'deferred' };
  if (task.status === 'In Progress') return { kind: 'idle', reason: 'idle' };
  return startReason(task, { tasksById, saidByTask });
};

// The same rule for the list «Ready now» (lib/scheduler/inputs.js), so the two never disagree: why nothing may start on an open task, or
// null. { code: 'owner' | 'deferred' | 'deps' | 'cycle' | 'mockup', on? }. on: the open tasks it waits for.
// waits(card): the card still waits on the owner.
const waitContext = ({ tasks, decisions = [], userActions = [], liveTaskIds = new Set(), saidByTask = new Map(), waits }) => {
  const { byTask, total } = ownerCards({ decisions, userActions, waits });
  return {
    cardsByTask: byTask,
    cardTotal: total,
    // the hand's triage rule: a To Do task labelled needs-decision, no live agent on it, not deferred and not settled by the owner's click
    awaitsApproval: (task) => task.status === 'To Do' && (task.labels || []).includes('needs-decision') && !liveTaskIds.has(task.id) && waits(task),
    tasksById: new Map(tasks.filter(Boolean).map((t) => [taskRefOf(t.id), t])),
    saidByTask,
  };
};
const startHold = (task, context) => {
  const { reason } = classify(task, context);
  if (reason === 'owner' || reason === 'deferred') return { code: reason };
  const start = startReason(task, context); // the dependencies hold a task that has begun too
  if (start.reason === 'mockup') return { code: 'mockup' };
  if (start.reason !== 'dep' && start.reason !== 'cycle') return null;
  const id = taskRefOf(task.id);
  const isOpen = (ref) => ref !== id && context.tasksById.has(ref) && context.tasksById.get(ref).status !== 'Done';
  const waitsBack = (ref) => dependenciesOf(context.tasksById.get(ref)).includes(id);
  const open = [...new Set(dependenciesOf(task))].filter(isOpen);
  if (start.reason === 'cycle') return { code: 'cycle', on: open };
  const others = open.filter((ref) => !waitsBack(ref));
  return { code: 'deps', on: others.includes(start.waitingOn) ? others : [start.waitingOn] };
};

const groupOf = (task, kind) => {
  if (kind === 'owner') return 'owner';
  if (shownStatus(task) === 'later') return 'deferred';
  return task.status === 'In Progress' ? 'stalled' : 'notStarted';
};

// liveTaskIds: tasks an executor is on (the hand's rule for approvals); shownTaskIds: tasks with any live agent, all rows of «Live operations»;
// saidByTask: TASK id -> what the coordinator said the task waits on ('TASK-n' or 'none').
const remainingTasks = ({ ownerCount, tasks = [], decisions = [], userActions = [], liveTaskIds = new Set(), shownTaskIds = new Set(), pipelineRows = [], saidByTask = new Map(), requestsByTarget = new Map(), now = Date.now(), staleAfterMs = Infinity }) => {
  const waits = (item) => !item.deferred && !settledByOwner(requestsByTarget.get(item.id), { now, staleAfterMs });
  const context = waitContext({ tasks, decisions, userActions, liveTaskIds, saidByTask, waits });
  const { cardTotal, awaitsApproval } = context;
  const live = new Set([...liveTaskIds, ...shownTaskIds, ...pipelineRows.map((row) => row.id)].map(normalId));
  const open = tasks.filter((t) => t && t.status !== 'Done' && normalId(t.id));
  const rows = open
    .filter((t) => !live.has(normalId(t.id)))
    .map((task) => {
      const why = classify(task, context);
      return { id: normalId(task.id), title: String(task.title || ''), status: shownStatus(task), ...why, group: groupOf(task, why.kind) };
    })
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || taskNumber(a.id) - taskNumber(b.id));
  return { count: rows.length, owner: Number.isFinite(ownerCount) ? ownerCount : cardTotal + open.filter(awaitsApproval).length, rows };
};

module.exports = { remainingTasks, waitContext, startHold, taskRefs, GROUP_ORDER };
