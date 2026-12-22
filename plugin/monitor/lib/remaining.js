// «Remaining»: the open tasks (any status but Done) that «Live operations» does not already show, grouped by
// why they wait. No dependencies.
// Owner items are not listed (the waiting panel shows them); they are only counted in `owner`: a task an open decision or user-action
// card names ("decision" / "action"), a To Do task labelled needs-decision (the owner's approval), and every waiting card naming no task.
// `owner` is the hand's own number when the server passes it (`ownerCount`, state.ownerWaiting.count), so the chip never disagrees with the hand.
// A task an agent is on, or that has a pipeline step, is already a row of «Live operations» and is not listed here (agent, stage kinds).
// The rows that are left carry a `group`: notStarted (To Do, or waiting for a mockup), stalled (In Progress, nobody on it), deferred.
// The reason comes only from state the monitor already has, first match wins:
//   owner  (counted, never listed) as above
//   agent  a live executor agent is on the task now, or its pipeline row has an agent running a step
//   stage  the task's pipeline row: review, gate, merge, deploy, live check, or a failed step
//   mock   To Do, labelled `mockup`, nobody on it: it waits for a mockup (an In Progress task is past its mockup)
//   idle   nothing of the above: To Do "not started", In Progress "nobody on it"
// A card names a task by its TASK-n in the title (decisions, user actions) or by a user action's `task` field. A waiting card that
// names no task is never guessed onto one; it only adds to the owner count.
// "Waiting" is the hand's rule (lib/owner-wait.js): open, not deferred, not settled by the owner's click.
const { settledByOwner } = require('./owner-wait');

const TASK_REF = /\bTASK-(\d{1,6})\b/gi;
const KIND_ORDER = ['agent', 'stage', 'mock', 'idle'];
const GROUP_ORDER = ['notStarted', 'stalled', 'deferred'];
// Pipeline steps (server.js buildPipeline): 0 build, 1 review, 2 task gate, 3 merge, 4 MAIN gate, 5 deploy, 6 live check.
const STEP_REASONS = ['', 'review', 'gate', 'merge', 'gate', 'deploy', 'verify'];
const LOCAL_STEP_REASONS = ['', 'review'];

const normalId = (id) => { const m = /^TASK-(\d{1,6})$/i.exec(String(id || '').trim()); return m ? `TASK-${Number(m[1])}` : ''; };
const taskRefs = (text) => [...String(text || '').matchAll(TASK_REF)].map((m) => `TASK-${Number(m[1])}`);
const taskNumber = (id) => Number(String(id).replace(/\D/g, '')) || 0;

// byTask: TASK id -> 'decision' | 'action' for every card still waiting on the owner; untied: the waiting cards that name no task.
const ownerCards = ({ decisions, userActions, waits }) => {
  const byTask = new Map();
  const untied = [];
  const add = (card, ids, reason) => {
    if (!ids.length) { untied.push({ card, reason }); return; }
    for (const id of ids) if (!byTask.has(id)) byTask.set(id, reason);
  };
  for (const d of decisions) if (d.open !== false && waits(d)) add(d, taskRefs(d.title), 'decision');
  for (const a of userActions) if (a.status !== 'done' && waits(a)) add(a, [...new Set([normalId(a.task), ...taskRefs(a.title)].filter(Boolean))], 'action');
  return { byTask, untied };
};

const stageReason = (row) => {
  if (!row || row.state === 'done') return '';
  if (row.state === 'fail') return 'failed';
  const reason = (row.local ? LOCAL_STEP_REASONS : STEP_REASONS)[row.step] || '';
  return reason === 'gate' && row.state === 'run' ? 'gateRun' : reason;
};

const classify = (task, { cardsByTask, awaitsApproval, liveTaskIds, pipelineById }) => {
  const id = normalId(task.id);
  const labels = task.labels || [];
  if (cardsByTask.has(id)) return { kind: 'owner', reason: cardsByTask.get(id) };
  if (awaitsApproval(task)) return { kind: 'owner', reason: 'approval' };
  if (liveTaskIds.has(id)) return { kind: 'agent', reason: 'agent' };
  // a pipeline row that is not done is a row of «Live operations», whatever step it is at (a local row past review has no step name: build)
  const row = pipelineById.get(id);
  if (row && row.state !== 'done') return { kind: 'stage', reason: stageReason(row) || 'build' };
  if (task.status === 'To Do' && labels.includes('mockup')) return { kind: 'mock', reason: 'mockup' };
  return { kind: 'idle', reason: task.status === 'In Progress' ? 'idle' : 'notStarted' };
};

// 'later' (deferred, or labelled later) | the backlog status
const shownStatus = (task) => (task.deferred || (task.labels || []).includes('later') ? 'later' : task.status);

// 'deferred' (status later) | 'stalled' (In Progress, nobody on it) | 'notStarted' (everything else that is left)
const groupOf = (task, kind) => (shownStatus(task) === 'later' ? 'deferred' : kind === 'idle' && task.status === 'In Progress' ? 'stalled' : 'notStarted');

// rows: the tasks «Live operations» does not show (mock, idle), by group and then task number. count = the listed rows.
const remainingTasks = ({ ownerCount, tasks = [], decisions = [], userActions = [], liveTaskIds = new Set(), pipelineRows = [], requestsByTarget = new Map(), now = Date.now(), staleAfterMs = Infinity }) => {
  const waits = (item) => !item.deferred && !settledByOwner(requestsByTarget.get(item.id), { now, staleAfterMs });
  const { byTask: cardsByTask, untied } = ownerCards({ decisions, userActions, waits });
  // the hand's triage rule: a To Do task labelled needs-decision, no live agent on it, not deferred and not settled by the owner's click
  const awaitsApproval = (task) => task.status === 'To Do' && (task.labels || []).includes('needs-decision') && !liveTaskIds.has(task.id) && waits(task);
  const pipelineById = new Map(pipelineRows.map((r) => [normalId(r.id), r]));
  const live = new Set([...liveTaskIds].map(normalId));
  for (const row of pipelineRows) if (row.state === 'run' && row.agent) live.add(normalId(row.id));
  const classified = tasks
    .filter((t) => t && t.status !== 'Done' && normalId(t.id))
    .map((t) => ({ task: t, ...classify(t, { cardsByTask, awaitsApproval, liveTaskIds: live, pipelineById }) }));
  const ownTotal = untied.length + classified.filter(({ kind }) => kind === 'owner').length;
  const rows = classified
    .filter(({ kind }) => kind !== 'owner' && kind !== 'agent' && kind !== 'stage')
    .map(({ task, kind, reason }) => ({ id: normalId(task.id), title: String(task.title || ''), status: shownStatus(task), kind, reason, group: groupOf(task, kind) }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || taskNumber(a.id) - taskNumber(b.id));
  return { count: rows.length, owner: Number.isFinite(ownerCount) ? ownerCount : ownTotal, rows };
};

module.exports = { remainingTasks, taskRefs, KIND_ORDER, GROUP_ORDER };
