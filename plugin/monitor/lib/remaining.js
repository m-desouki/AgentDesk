// «Remaining»: the open tasks (any status but Done) that «Live operations» does not already show, grouped by why they wait.
// A task with a pipeline row or a live agent is a row of «Live operations» and is not listed here, even when a card names it.
// Each row carries a `group`, in this order:
//   owner       a waiting card names it, or it is a To Do task labelled needs-decision (the owner's approval); `cards` says how many
//               waiting cards of each kind: { decision, action, approval }
//   notStarted  To Do. `waitingOn` names the open task it depends on, by the rule of lib/waiting-on.js (Done tasks and two tasks that
//               name each other are no wait; what the coordinator said on the task's newest agent row comes first); reason notStarted
//               ("no prerequisites") only when no open task is named at all, else dep, or cycle (the page then gives no reason);
//               labelled `mockup`: it waits for a mockup
//   stalled     In Progress, nobody on it
//   deferred    deferred by the owner, or labelled later
// `count` is the listed tasks (the sum of the groups). `owner` is the waiting cards, the hand's own number when the server passes it
// (`ownerCount`, state.ownerWaiting.count): one card can name two tasks, two cards one task, and a card can name none.
// A card names a task by its TASK-n in the title (decisions, user actions) or by a user action's `task` field. A waiting card that
// names no task is never guessed onto one; it only adds to the owner count.
// "Waiting" is the hand's rule (lib/owner-wait.js): open, not deferred, not settled by the owner's click.
const { settledByOwner } = require('./owner-wait');
const { taskRefOf, waitingOnOf, saysNone } = require('./waiting-on');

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

// What a To Do task waits for before it can start.
const startReason = (task, { tasksById, saidByTask }) => {
  const id = taskRefOf(task.id);
  const said = saidByTask.get(id) || '';
  const waitingOn = waitingOnOf({ row: { id, state: 'wait' }, said, dependencies: task.dependencies, tasks: tasksById });
  if (waitingOn) return { kind: 'dep', reason: 'dep', waitingOn };
  if ((task.labels || []).includes('mockup')) return { kind: 'mock', reason: 'mockup' };
  const namesOpenTask = !saysNone(said) && dependenciesOf(task).some((ref) => ref !== id && tasksById.has(ref) && tasksById.get(ref).status !== 'Done');
  return { kind: 'idle', reason: namesOpenTask ? 'cycle' : 'notStarted' };
};

const classify = (task, { cardsByTask, awaitsApproval, tasksById, saidByTask }) => {
  const cards = { ...cardsByTask.get(normalId(task.id)), ...(awaitsApproval(task) ? { approval: 1 } : {}) };
  if (Object.keys(cards).length) return { kind: 'owner', reason: 'owner', cards };
  if (shownStatus(task) === 'later') return { kind: 'idle', reason: 'deferred' };
  if (task.status === 'In Progress') return { kind: 'idle', reason: 'idle' };
  return startReason(task, { tasksById, saidByTask });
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
  const { byTask: cardsByTask, total: cardTotal } = ownerCards({ decisions, userActions, waits });
  // the hand's triage rule: a To Do task labelled needs-decision, no live agent on it, not deferred and not settled by the owner's click
  const awaitsApproval = (task) => task.status === 'To Do' && (task.labels || []).includes('needs-decision') && !liveTaskIds.has(task.id) && waits(task);
  const live = new Set([...liveTaskIds, ...shownTaskIds, ...pipelineRows.map((row) => row.id)].map(normalId));
  const open = tasks.filter((t) => t && t.status !== 'Done' && normalId(t.id));
  const tasksById = new Map(tasks.filter(Boolean).map((t) => [taskRefOf(t.id), t]));
  const rows = open
    .filter((t) => !live.has(normalId(t.id)))
    .map((task) => {
      const why = classify(task, { cardsByTask, awaitsApproval, tasksById, saidByTask });
      return { id: normalId(task.id), title: String(task.title || ''), status: shownStatus(task), ...why, group: groupOf(task, why.kind) };
    })
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || taskNumber(a.id) - taskNumber(b.id));
  return { count: rows.length, owner: Number.isFinite(ownerCount) ? ownerCount : cardTotal + open.filter(awaitsApproval).length, rows };
};

module.exports = { remainingTasks, taskRefs, GROUP_ORDER };
