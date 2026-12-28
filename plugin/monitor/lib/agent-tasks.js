// Which tasks an agent row (agents.json) is on. One rule for the recorder, the server, the janitor and agent.js:
//   task        its main task: the row shows under it
//   alsoTasks   further TASK-n the same run works on (from its description, or `agent.js --add-task`)
//   sideOf      set on a subagent started by another subagent: `task` is its parent's, not its own. Such a row is shown under that
//               task and never moves its stage (lib/task-stage.js); once the parent has ended it no longer counts for the task.
// Pure.
const WORDS = require('./i18n-safe').match;
const { sameTask } = require('./task-id');

const TASK_ID = /^TASK-\d+(?:\.\d+)*$/;
const idOf = (ref) => String(ref || '').trim().toUpperCase();
const alsoTasksOf = (row) => {
  const main = idOf(row && row.task);
  return [...new Set((row && Array.isArray(row.alsoTasks) ? row.alsoTasks : []).map(idOf))].filter((id) => TASK_ID.test(id) && id !== main && !sameTask(id, main));
};
const tasksOf = (row) => [idOf(row && row.task), ...alsoTasksOf(row)].filter(Boolean);
const worksOn = (row, id) => tasksOf(row).some((task) => task === idOf(id) || sameTask(task, id));
// Whether an agent's name ("exec-task-1.2-page") holds the number of the task: TASK-1 is not in the name of TASK-1.2's agent. The numbers are
// read from the name and compared as text, so the id is never part of a pattern.
const namesTask = (name, id) => TASK_ID.test(id) && [...String(name).matchAll(/task-?(\d+(?:\.\d+)*)/gi)].some(([, number]) => `TASK-${number}` === id);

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

// The one task a message gives a finished agent that it wakes, or ''. Its summary decides; when that names no task, the first line of the
// message does. Only one id, by itself (not in quotes, a quoted line, a path or a branch name), that the line gives in so many words:
// at its start ("TASK-5: ...", "for TASK-5: ..."), after "recorded as", or in a line that starts "Next task:", right there or in
// parentheses. Never in a question. A mention anywhere else keeps the row on its task, and so does any doubt.
const NAMED_TASK = /(?<![\w/.-])TASK-\d+(?:\.\d+)*(?![\w/-]|\.\d)/gi;
const QUOTED = /`[^`]*(?:`|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)|«[^»]*(?:»|$)/g;
const MORE_NUMBERS = /^\s*(?:[,\u060c&+/-]|\.\.|and\b|to\b)\s*#?\d/i; // "TASK-3, 4 and 5"
const MAX_LINE = 1000;
const lineOf = (text) => (typeof text === 'string' ? text.split('\n').find((line) => line.trim()) || '' : '').slice(0, MAX_LINE).trim();
const isGiven = (text, before, after) => {
  if (WORDS.taskIsAsked.test(text) || WORDS.taskIsAsked.test(after.trim().slice(0, 1)) || WORDS.taskIsState.test(after) || MORE_NUMBERS.test(after)) return false;
  if (!before || WORDS.taskRecordedAs.test(before)) return true;
  if (WORDS.taskFor.test(before)) return /^\s*:/.test(after);
  const announced = WORDS.taskAnnounced.exec(before);
  return Boolean(announced) && (/^[\s:-]*$/.test(before.slice(announced[0].length)) || before.endsWith('('));
};

const taskGivenIn = ({ summary, message } = {}) => {
  for (const line of [lineOf(summary), lineOf(message)]) {
    if (/^(?:[>|<]|```|~~~)/.test(line)) continue;
    const text = line.replace(QUOTED, ' ').replace(/\s+/g, ' ');
    const found = [...text.matchAll(NAMED_TASK)];
    if (!found.length) continue;
    const [{ 0: id, index }] = found;
    const before = text.slice(0, index); const after = text.slice(index + id.length);
    return new Set(found.map((one) => idOf(one[0]))).size === 1 && isGiven(text, before, after) ? idOf(id) : '';
  }
  return '';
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

module.exports = { TASK_ID, tasksOf, alsoTasksOf, worksOn, namesTask, alsoTasksIn, taskGivenIn, rowOfAgent, liveView };
