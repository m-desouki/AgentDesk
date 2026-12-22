// Which tasks an agent row (agents.json) is on. One rule for the recorder, the server, the janitor and agent.js:
//   task        its main task: the row shows under it
//   alsoTasks   further TASK-n the same run works on (from its description, or `agent.js --add-task`)
//   sideOf      set on a subagent started by another subagent: `task` is its parent's, not its own. Such a row is shown under that
//               task and never moves its stage (lib/task-stage.js); once the parent has ended it no longer counts for the task.
// Pure.
const WORDS = require('./i18n-safe').match;

const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;
const idOf = (ref) => String(ref || '').trim().toUpperCase();
const alsoTasksOf = (row) => {
  const main = idOf(row && row.task);
  return [...new Set((row && Array.isArray(row.alsoTasks) ? row.alsoTasks : []).map(idOf))].filter((id) => TASK_ID.test(id) && id !== main);
};
const tasksOf = (row) => [idOf(row && row.task), ...alsoTasksOf(row)].filter(Boolean);
const worksOn = (row, id) => tasksOf(row).includes(idOf(id));

// The further tasks a description gives the run, after the first id in it. Bound only when the words say so:
//   "TASK-1 and TASK-2 ...", "TASK-1, TASK-2: ..."      ids joined straight to one that is bound;
//   "TASK-1 fix the lock, and TASK-2 add a page"        a new part of the work: a comma with "and" (or "plus", "then", "+") before the id,
//                                                       its own work after it.
// An id named as context ("the fix from TASK-3", "after TASK-2", "(TASK-4)"), and one joined to it, binds nothing.
const MAX_ALSO = 8;
const TAGS = /\[[^\]]{0,20}\]/g;
const alsoTasksIn = (description) => {
  const text = String(description || '').slice(0, 1000).replace(TAGS, ' ').replace(/\s+/g, ' ');
  const found = [...text.matchAll(/\bTASK-\d+(?:\.\d+)*\b/gi)];
  if (found.length < 2 || WORDS.taskIsContext.test(text.slice(0, found[0].index))) return [];
  const bound = [];
  let previousIsWork = true;
  for (let i = 1; i < found.length; i += 1) {
    const between = text.slice(found[i - 1].index + found[i - 1][0].length, found[i].index);
    const after = text.slice(found[i].index + found[i][0].length);
    const isWork = !WORDS.taskIsState.test(after)
      && (WORDS.taskJoined.test(between) ? previousIsWork : WORDS.taskNewPart.test(between) && WORDS.taskHasWork.test(after));
    if (isWork) bound.push(idOf(found[i][0]));
    previousIsWork = isWork;
  }
  return [...new Set(bound)].filter((id) => id !== idOf(found[0][0])).slice(0, MAX_ALSO);
};

const rowOfAgent = (agents, agentId) => (agentId ? Object.values(agents).find((row) => row && row.agentId === agentId) || null : null);

// Is the agent that started this row still at work? isGone(row): a "working" row the caller treats as ended.
const parentWorks = (row, agents, isGone = () => false, depth = 0) => {
  const parent = rowOfAgent(agents, row.parentAgentId);
  if (!parent || parent === row || parent.status !== 'working' || isGone(parent) || depth > 8) return false;
  return !parent.sideOf || parentWorks(parent, agents, isGone, depth + 1);
};

// The rows as the page should read them (agents.json itself is not changed). Working rows only:
//   - one whose parent has ended no longer stands for the parent's task;
//   - one whose main task is finished while another of its tasks is open stands under the open one.
const liveView = (agents, { isDone = () => false, isGone } = {}) => Object.fromEntries(Object.entries(agents || {}).map(([key, row]) => {
  if (!row || typeof row !== 'object' || row.status !== 'working') return [key, row];
  if (row.sideOf && !parentWorks(row, agents, isGone)) return [key, { ...row, task: '', alsoTasks: [] }];
  const open = alsoTasksOf(row).filter((id) => !isDone(id));
  if (!open.length || !isDone(idOf(row.task))) return [key, row];
  return [key, { ...row, task: open[0], alsoTasks: tasksOf(row).filter((id) => id !== open[0]) }];
}));

module.exports = { tasksOf, alsoTasksOf, worksOn, alsoTasksIn, rowOfAgent, liveView };
