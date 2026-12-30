// A task whose own work is finished but that waits on another task. The server decides it once per pipeline row; the page
// only draws it (an hourglass and «waiting on TASK-n» instead of the pause icon, which stays for a task that was really stopped).
// Where the awaited task comes from, in this order:
//   1. what the coordinator said on the task's newest agent row (agent.js --waiting-on TASK-n, waitingOn on monitor_agent /
//      monitor_progress); a stopped task still shows it, since the coordinator said why it waits. "none" said there means "it waits
//      on nothing": the backlog dependencies are not looked at either;
//   2. else the backlog task's own dependencies, the first one not Done; only before the task's gate (no gate result, no merge: a task
//      that passed its gate waits for the merge or the deploy, not for another task), never for a stopped task (that one keeps the
//      pause icon), and never a task whose own dependencies name this one back (a cycle would show two tasks waiting on each other).
// Only an open (not Done) task that exists in the backlog counts: once it is Done, or archived, the row goes back to its own
// pipeline state on the next build, so it never stays "waiting". A task never waits on itself. TASK-3 and TASK-003 are one task
// (lib/task-id.js): a wait said one way finds the task whose file says the other.
const { sameTask, taskIn } = require('./task-id');

const TASK_REF = /^TASK-\d+(?:\.\d+)*$/;

// 'task-9', ' TASK-9 ' → 'TASK-9'; anything else → ''.
const taskRefOf = (value) => {
  const id = String(value ?? '').trim().toUpperCase();
  return TASK_REF.test(id) ? id : '';
};

// The tasks a card's title names. TASK-1.2 is a sub-task of TASK-1, a task like any other.
const TASK_NAMED = /\bTASK-(\d{1,6}(?:\.\d{1,6})*)\b/gi;
const taskRefs = (text) => [...String(text || '').matchAll(TASK_NAMED)].map((m) => `TASK-${m[1].split('.').map(Number).join('.')}`);

// The tasks a decision asks about. `about` is what its card says (card.js "task": TASK-n, several, or "none"): a task its title
// only mentions is then not one of them. Without it, every task the title names counts.
const askedTasksOf = (decision) => (Array.isArray(decision.about) ? decision.about : taskRefs(decision.title));

const listOf = (value) => (Array.isArray(value) ? value : typeof value === 'string' && value ? value.split(',') : []);
const saysNone = (value) => /^none$/i.test(String(value ?? '').trim());

// row: { id, state, stopped, busy, beforeGate } (busy: an agent or a job works on the task right now; beforeGate: no gate result and
// no merge yet); said: the coordinator's waitingOn ('TASK-n' or 'none'); dependencies: the backlog task's list; tasks: Map id → task.
// Every open task it waits on, the one to name first in front.
const waitsOf = ({ row, said = '', dependencies = [], tasks }) => {
  if (!row || row.state !== 'wait' || row.busy) return [];
  const own = taskRefOf(row.id);
  const taskOf = (ref) => taskIn(tasks, ref) || tasks.get(ref.toLowerCase());
  const isOpen = (ref) => {
    if (!ref || sameTask(ref, own)) return false;
    const task = taskOf(ref);
    return Boolean(task) && task.status !== 'Done';
  };
  const named = [taskRefOf(said)].filter(isOpen);
  if (saysNone(said) || row.stopped || row.beforeGate === false) return named;
  const waitsBack = (ref) => listOf(taskOf(ref).dependencies).map(taskRefOf).some((dep) => sameTask(dep, own));
  return [...new Set([...named, ...listOf(dependencies).map(taskRefOf).filter((ref) => isOpen(ref) && !waitsBack(ref))])];
};
const waitingOnOf = (input) => waitsOf(input)[0] || '';
// The fields a row carries: { waitingOn, waitingMore } (waitingMore: how many other open tasks, left out when none), {} for no wait.
const waitFieldsOf = (waits) => (waits.length ? { waitingOn: waits[0], ...(waits.length > 1 ? { waitingMore: waits.length - 1 } : {}) } : {});

module.exports = { taskRefOf, taskRefs, askedTasksOf, waitsOf, waitingOnOf, waitFieldsOf, saysNone };
